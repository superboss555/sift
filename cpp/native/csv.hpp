#pragma once

#include <algorithm>
#include <array>
#include <cstring>
#include <string_view>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace sift {
using Row = std::vector<std::string>;

class CsvReader {
public:
    CsvReader(const std::filesystem::path& path, char delimiter)
        : input_(path, std::ios::binary), delimiter_(delimiter) {
        if (!input_) throw std::runtime_error("Cannot open CSV file");
        std::array<char, 3> bom{};
        input_.read(bom.data(), bom.size());
        if (input_.gcount() == 3 && static_cast<unsigned char>(bom[0]) == 0xef
            && static_cast<unsigned char>(bom[1]) == 0xbb
            && static_cast<unsigned char>(bom[2]) == 0xbf) {
            bytes_ = 3;
        } else {
            input_.clear();
            input_.seekg(0);
        }
    }

    void project(const std::vector<int>& columns) {
        projected_width_ = columns.size();
        selected_.fill(false);
        for (const auto column : columns) selected_[column] = true;
        projected_ = true;
    }

    bool next(Row& row) {
        row.clear();
        fields_ = 0;
        if (projected_) row.reserve(projected_width_);
        if (projected_ && peek() != eof) {
            const std::string_view remaining(buffer_.data() + cursor_, available_ - cursor_);
            const auto* newline = static_cast<const char*>(std::memchr(remaining.data(), '\n', remaining.size()));
            if (newline) {
                auto line = remaining.substr(0, newline - remaining.data());
                if (line.ends_with('\r')) line.remove_suffix(1);
                if (!line.empty() && line.find('"') == line.npos && line.find('\r') == line.npos) {
                    const auto consumed = static_cast<std::size_t>(newline - remaining.data()) + 1;
                    if (line.size() > max_record_bytes) fail("CSV record exceeds 256 KiB");
                    cursor_ += consumed;
                    bytes_ += consumed;
                    for (;;) {
                        if (fields_ == max_columns) fail("Too many columns");
                        const auto sep = line.find(delimiter_);
                        if (selected_[fields_++]) row.emplace_back(line.substr(0, sep));
                        if (sep == line.npos) return true;
                        line.remove_prefix(sep + 1);
                    }
                }
            }
        }
        std::string field;
        enum class State { start, unquoted, quoted, closed };
        auto state = State::start;
        std::size_t record_bytes = 0;
        const auto start = bytes_;

        auto finish_field = [&] {
            if (fields_ == max_columns) fail("Too many columns");
            if (keep_field(fields_++)) row.push_back(std::move(field));
            field.clear();
            state = State::start;
        };

        for (int c; (c = take()) != eof;) {
            if (++record_bytes > max_record_bytes) fail("CSV record exceeds 256 KiB");
            if (state == State::quoted) {
                if (c == '"') state = State::closed;
                else if (keep_field(fields_)) field.push_back(static_cast<char>(c));
                continue;
            }
            if (state == State::closed && c == '"') {
                if (keep_field(fields_)) field.push_back('"');
                state = State::quoted;
            } else if (c == delimiter_) {
                finish_field();
            } else if (c == '\n' || c == '\r') {
                if (c == '\r' && peek() == '\n') take();
                if (record_bytes == 1) {
                    if (bytes_ - start >= buffer_.size()) return true;
                    record_bytes = 0;
                    continue;
                }
                finish_field();
                return true;
            } else if (state == State::closed) {
                fail("Unexpected data after a closing quote");
            } else if (c == '"') {
                if (state != State::start) fail("Unexpected quote in an unquoted field");
                state = State::quoted;
            } else {
                if (keep_field(fields_)) field.push_back(static_cast<char>(c));
                state = State::unquoted;
            }
        }

        if (state == State::quoted) fail("Unterminated quoted field");
        if (record_bytes == 0) return false;
        finish_field();
        return true;
    }

    void seek(std::uintmax_t offset) {
        input_.clear();
        input_.seekg(static_cast<std::streamoff>(offset));
        if (!input_) throw std::runtime_error("Cannot seek to checkpoint");
        cursor_ = available_ = 0;
        bytes_ = offset;
    }

    [[nodiscard]] std::uintmax_t bytes() const { return bytes_; }
    [[nodiscard]] std::size_t fields() const { return fields_; }

private:
    static constexpr int eof = std::char_traits<char>::eof();
    static constexpr std::size_t max_record_bytes = 256 * 1024;
    static constexpr std::size_t max_columns = 2048;

    int peek() {
        if (cursor_ == available_) {
            input_.read(buffer_.data(), buffer_.size());
            if (input_.bad() || (input_.fail() && !input_.eof())) fail("Cannot read CSV file");
            cursor_ = 0;
            available_ = static_cast<std::size_t>(input_.gcount());
            if (available_ == 0) return eof;
        }
        return static_cast<unsigned char>(buffer_[cursor_]);
    }

    int take() {
        const int c = peek();
        if (c != eof) {
            ++cursor_;
            ++bytes_;
        }
        return c;
    }

    [[noreturn]] void fail(const char* message) const {
        throw std::runtime_error(std::string(message) + " at byte " + std::to_string(bytes_));
    }

    bool keep_field(std::size_t index) const {
        return !projected_ || (index < max_columns && selected_[index]);
    }

    std::ifstream input_;
    bool projected_{};
    std::size_t projected_width_{}, fields_{};
    std::array<bool, max_columns> selected_{};
    char delimiter_;
    std::array<char, 64 * 1024> buffer_{};
    std::size_t cursor_{}, available_{};
    std::uintmax_t bytes_{};
};

inline bool next_preview_record(CsvReader& reader, Row& row) {
    while (reader.next(row)) {
        if (reader.bytes() > 3 * 1024 * 1024) {
            throw std::runtime_error("CSV preview exceeded 3 MiB; check the first records");
        }
        if (!row.empty()) return true;
    }
    return false;
}

inline char detect_delimiter(const std::filesystem::path& path) {
    char preferred = ',';
    std::size_t best_consistency = 0;
    std::size_t best_width = 1;
    for (const char delimiter : {',', ';', '\t', '|'}) {
        try {
            CsvReader reader(path, delimiter);
            Row row;
            if (!next_preview_record(reader, row) || row.size() <= 1) continue;
            const auto width = row.size();
            std::size_t consistent = 1;
            for (int i = 0; i < 7 && next_preview_record(reader, row); ++i) {
                if (row.size() == width) ++consistent;
            }
            if (consistent > best_consistency || (consistent == best_consistency && width > best_width)) {
                preferred = delimiter;
                best_consistency = consistent;
                best_width = width;
            }
        } catch (const std::runtime_error&) {
            // Another delimiter may interpret the quotes correctly.
        }
    }
    return preferred;
}
}
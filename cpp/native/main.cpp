#include "csv.hpp"
#include "checkpoint.hpp"
#include "aggregate.hpp"
#include "picker.hpp"
#include "scatter.hpp"
#include "work-control.hpp"

#include <algorithm>
#include <charconv>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <future>
#include <iomanip>
#include <iostream>
#include <limits>
#include <locale>
#include <map>
#include <optional>
#include <string_view>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace {
using namespace std::chrono;

void quoted(std::ostream& out, std::string_view value) {
    out << '"';
    for (std::size_t i = 0; i < value.size(); ++i) {
        const auto c = static_cast<unsigned char>(value[i]);
        if (c == '"' || c == '\\') {
            out << '\\' << static_cast<char>(c);
        } else if (c < 32) {
            constexpr char hex[] = "0123456789abcdef";
            out << "\\u00" << hex[c >> 4] << hex[c & 15];
        } else if (c < 128) {
            out << static_cast<char>(c);
        } else {
            const std::size_t width = c >= 0xc2 && c <= 0xdf ? 2
                : c >= 0xe0 && c <= 0xef ? 3 : c >= 0xf0 && c <= 0xf4 ? 4 : 0;
            if (width == 0 || i + width > value.size()) {
                out << "\\ufffd";
                continue;
            }
            const auto second = static_cast<unsigned char>(value[i + 1]);
            bool valid = !(c == 0xe0 && second < 0xa0) && !(c == 0xed && second >= 0xa0)
                && !(c == 0xf0 && second < 0x90) && !(c == 0xf4 && second > 0x8f);
            for (std::size_t j = 1; j < width; ++j) {
                const auto byte = static_cast<unsigned char>(value[i + j]);
                valid = valid && byte >= 0x80 && byte <= 0xbf;
            }
            if (!valid) out << "\\ufffd";
            else {
                out << value.substr(i, width);
                i += width - 1;
            }
        }
    }
    out << '"';
}

std::optional<double> number(std::string_view raw) {
    const auto first = raw.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    raw = raw.substr(first, raw.find_last_not_of(" \t\r\n") - first + 1);
    if (raw.starts_with('+')) {
        raw.remove_prefix(1);
        if (raw.empty() || raw.starts_with('-') || raw.starts_with('+')) return {};
    }
    double result{};
    const auto end = raw.data() + raw.size();
    const auto parsed = std::from_chars(raw.data(), end, result);
    if (parsed.ec != std::errc{} || parsed.ptr != end || !std::isfinite(result)) return {};
    return result;
}

std::optional<int> integer(std::string_view raw) {
    int value{};
    const auto end = raw.data() + raw.size();
    const auto parsed = std::from_chars(raw.data(), end, value);
    if (parsed.ec != std::errc{} || parsed.ptr != end) return {};
    return value;
}

enum class Period { day, week, month };

std::optional<sys_days> day(std::string_view raw, Period period) {
    if (raw.size() < 10 || raw[4] != '-' || raw[7] != '-'
        || (raw.size() > 10 && raw[10] != 'T' && raw[10] != ' ')) return {};
    for (int i : {0, 1, 2, 3, 5, 6, 8, 9}) {
        if (raw[i] < '0' || raw[i] > '9') return {};
    }
    const auto y = integer(raw.substr(0, 4)).value();
    const auto m = static_cast<unsigned>(integer(raw.substr(5, 2)).value());
    const auto d = static_cast<unsigned>(integer(raw.substr(8, 2)).value());
    const year_month_day value = year{y} / month{m} / std::chrono::day{d};
    if (y == 0 || !value.ok()) return {};
    if (period == Period::month) return sys_days{value.year() / value.month() / 1};
    const auto date = sys_days{value};
    return period == Period::week ? date - days{weekday{date}.iso_encoding() - 1} : date;
}

struct Options {
    int histogram_column = -1;
    double low = 0;
    double high = 1;
    int bins = 20;
    int date_column = -1;
    int sum_column = -1;
    int scatter_x = -1;
    int scatter_y = -1;
    Period period = Period::month;
    sift::ChartSpec chart;
};

struct Sum {
    double value = 0;
    double error = 0;
    std::uint64_t count = 0;

    void add(double amount) {
        const double correction = amount - error;
        const double next = value + correction;
        if (!std::isfinite(next)) throw std::runtime_error("Trend sum exceeds finite range");
        error = (next - value) - correction;
        value = next;
        ++count;
    }
};

struct Results {
    explicit Results(const Options& opts)
        : options(opts), counts(opts.histogram_column < 0 ? 0 : opts.bins) {}

    void add(const sift::Row& row, std::size_t width, std::uint64_t row_index) {
        ++rows;
        if (row.size() != width) {
            ++invalid_width;
            return;
        }
        if (options.chart.kind != sift::Chart::none) extra.add(options.chart, row, row_index, number);
        if (options.histogram_column >= 0) {
            const auto value = number(row[options.histogram_column]);
            if (!value) ++histogram_missing;
            else if (*value < options.low) ++below;
            else if (*value > options.high) ++above;
            else {
                const auto slot = (*value - options.low) / (options.high - options.low) * options.bins;
                ++counts[std::min(static_cast<int>(slot), options.bins - 1)];
            }
        }
        if (options.scatter_x >= 0) {
            const auto x = number(row[options.scatter_x]);
            const auto y = number(row[options.scatter_y]);
            if (x && y) scatter.add(row_index, *x, *y);
            else ++scatter.missing;
        }
        if (options.date_column >= 0) {
            const auto date = day(row[options.date_column], options.period);
            const auto value = options.sum_column < 0 ? std::optional{1.0} : number(row[options.sum_column]);
            if (!date || !value) ++trend_missing;
            else {
                group_for(*date).add(*value);
            }
        }
    }

    void merge(const Results& other) {
        for (std::size_t i = 0; i < counts.size(); ++i) counts[i] += other.counts[i];
        if (options.chart.kind != sift::Chart::none) extra.merge(options.chart, other.extra);
        rows += other.rows;
        invalid_width += other.invalid_width;
        below += other.below;
        above += other.above;
        histogram_missing += other.histogram_missing;
        trend_missing += other.trend_missing;
        if (options.scatter_x >= 0) scatter.merge(other.scatter);
        for (const auto& [date, values] : other.periods) {
            auto& combined = group_for(date);
            combined.add(values.value);
            combined.count += values.count - 1;
        }
    }

    Sum& group_for(sys_days date) {
        if (auto found = periods.find(date); found != periods.end()) return found->second;
        if (periods.size() >= max_periods) {
            throw std::runtime_error("Too many trend periods; choose a coarser interval");
        }
        return periods.try_emplace(date).first->second;
    }

    void checkpoint(sift::Checkpoint& archive) {
        archive(rows); archive(invalid_width); archive(below); archive(above);
        archive(histogram_missing); archive(trend_missing);
        for (auto& count : counts) archive(count);
        if (options.scatter_x >= 0) scatter.checkpoint(archive);
        if (options.chart.kind != sift::Chart::none) extra.checkpoint(archive, options.chart);
        const auto size = archive.count(periods.size(), max_periods);
        if (archive.reading) {
            for (std::size_t i = 0; i < size; ++i) {
                std::int64_t stamp{};
                archive(stamp);
                if (stamp < -1'000'000 || stamp > 4'000'000) throw std::runtime_error("Invalid checkpoint date");
                auto& sum = group_for(sys_days{days{stamp}});
                archive(sum.value); archive(sum.error); archive(sum.count);
            }
        } else {
            for (auto& [date, sum] : periods) {
                auto stamp = static_cast<std::int64_t>(date.time_since_epoch().count());
                archive(stamp); archive(sum.value); archive(sum.error); archive(sum.count);
            }
        }
    }

    void write(std::uintmax_t bytes, std::uintmax_t total, bool done, const sift::WorkControl& control,
               std::uint64_t read_rows, double rate, std::int64_t elapsed, bool checkpoint_failed) const {

        std::cout << "{\"type\":\"snapshot\",\"bytes\":" << bytes
                  << ",\"fileBytes\":" << total << ",\"rows\":" << rows
                  << ",\"invalidWidth\":" << invalid_width
                  << ",\"done\":" << (done ? "true" : "false")
                  << ",\"readRows\":" << read_rows << ",\"rowsPerSecond\":" << rate
                  << ",\"elapsedMs\":" << elapsed
                  << ",\"checkpointFailed\":" << (checkpoint_failed ? "true" : "false")
                  << ",\"readingDone\":" << (bytes == total ? "true" : "false");
        control.write();
        if (!counts.empty()) {
            std::cout << ",\"histogram\":{\"min\":" << options.low << ",\"max\":" << options.high
                      << ",\"below\":" << below << ",\"above\":" << above
                      << ",\"missing\":" << histogram_missing << ",\"counts\":[";
            for (std::size_t i = 0; i < counts.size(); ++i) {
                if (i) std::cout << ',';
                std::cout << counts[i];
            }
            std::cout << "]}";
        }
        if (options.date_column >= 0) {
            std::cout << ",\"trend\":{\"missing\":" << trend_missing << ",\"points\":[";
            bool first = true;
            for (const auto& [date, values] : periods) {
                if (!first) std::cout << ',';
                first = false;
                std::cout << '[' << date.time_since_epoch().count() << ','
                          << values.value << ',' << values.count << ']';
            }
            std::cout << "]}";
        }
        if (options.scatter_x >= 0) scatter.write(std::cout);
        if (options.chart.kind != sift::Chart::none) extra.write(std::cout, quoted);
        std::cout << "}\n" << std::flush;
    }

    Options options;
    static constexpr std::size_t max_periods = 24'000;
    std::vector<std::uint64_t> counts;
    std::map<sys_days, Sum> periods;
    sift::ScatterSample scatter;
    sift::ChartResults extra;
    std::uint64_t rows{}, invalid_width{}, below{}, above{}, histogram_missing{}, trend_missing{};
};

bool option_index(int value) { return value >= -1 && value < 2048; }

void scan_rows(int width, const Options& options) {
    if (width < 1 || width > 2048) throw std::runtime_error("Invalid stream width");
    for (const auto column : {options.histogram_column, options.date_column, options.sum_column,
             options.scatter_x, options.scatter_y, options.chart.first, options.chart.second}) {
        if (column >= width) throw std::runtime_error("Selected stream column is out of range");
    }
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) throw std::runtime_error("Cannot open binary input");
#endif
    const auto started = steady_clock::now();
    auto published = started;
    std::uint64_t prior_rows = 0;
    const sift::WorkControl control(false);
    Results results(options);
    sift::Row row(width);
    const auto publish = [&](bool done, steady_clock::time_point now) {
        const auto seconds_elapsed = std::max(duration<double>(now - published).count(), 0.001);
        results.write(0, 0, done, control, results.rows, (results.rows - prior_rows) / seconds_elapsed,
            duration_cast<milliseconds>(now - started).count(), false);
        published = now;
        prior_rows = results.rows;
    };
    for (;;) {
        const auto frame = std::cin.get();
        if (frame == 0) break;
        if (frame != 1) throw std::runtime_error("Unexpected end of merged rows");
        std::uint64_t row_bytes = 0;
        for (auto& field : row) {
            std::array<unsigned char, 4> length{};
            if (!std::cin.read(reinterpret_cast<char*>(length.data()), length.size())) {
                throw std::runtime_error("Incomplete merged row");
            }
            std::uint32_t size = 0;
            for (unsigned i = 0; i < length.size(); ++i) size |= std::uint32_t{length[i]} << (8 * i);
            row_bytes += size;
            if (row_bytes > 16 * 1024 * 1024) throw std::runtime_error("Merged row exceeds 16 MiB");
            field.resize(size);
            if (size && !std::cin.read(field.data(), field.size())) throw std::runtime_error("Incomplete merged field");
        }
        results.add(row, row.size(), results.rows);
        const auto now = steady_clock::now();
        if (results.rows == 1 || now - published >= milliseconds{200}) publish(false, now);
    }
    publish(true, steady_clock::now());
}

void inspect(sift::CsvReader& reader, char delimiter, bool headers, std::uintmax_t total) {
    sift::Row first;
    if (!sift::next_preview_record(reader, first)) throw std::runtime_error("CSV file has no records");
    std::cout << "{\"type\":\"preview\",\"fileBytes\":" << total << ",\"delimiter\":";
    quoted(std::cout, std::string(1, delimiter));
    std::cout << ",\"headers\":[";
    for (std::size_t i = 0; i < first.size(); ++i) {
        if (i) std::cout << ',';
        quoted(std::cout, headers && !first[i].empty() ? first[i] : "Column " + std::to_string(i + 1));
    }
    std::cout << "],\"rows\":[";
    if (headers) sift::next_preview_record(reader, first);
    for (int count = 0; count < 8 && !first.empty(); ++count) {
        if (count) std::cout << ',';
        std::cout << '[';
        for (std::size_t i = 0; i < first.size(); ++i) {
            if (i) std::cout << ',';
            quoted(std::cout, first[i]);
        }
        std::cout << ']';
        if (count != 7) sift::next_preview_record(reader, first);
    }
    std::cout << "]}\n" << std::flush;
}

void scan(sift::CsvReader& reader, bool headers, Options options, std::uintmax_t total,
          bool controlled, const std::filesystem::path& checkpoint_path, const std::string& checkpoint_key) {
    sift::Row row;
    if (!sift::next_preview_record(reader, row)) throw std::runtime_error("CSV file has no records");
    const auto width = row.size();
    const auto indexes = {&options.histogram_column, &options.date_column, &options.sum_column,
        &options.scatter_x, &options.scatter_y, &options.chart.first, &options.chart.second};
    std::vector<int> columns;
    for (const auto index : indexes) {
        if (*index < 0) continue;
        if (static_cast<std::size_t>(*index) >= width) throw std::runtime_error("Selected CSV column is out of range");
        columns.push_back(*index);
    }
    std::sort(columns.begin(), columns.end());
    columns.erase(std::unique(columns.begin(), columns.end()), columns.end());
    for (const auto index : indexes) if (*index >= 0) {
        *index = static_cast<int>(std::lower_bound(columns.begin(), columns.end(), *index) - columns.begin());
    }
    const auto projected_width = columns.size();
    const auto row_width = reader.fields();
    if (!headers) {
        sift::Row first;
        for (const auto column : columns) first.push_back(std::move(row[column]));
        row = std::move(first);
    }
    reader.project(columns);
    sift::WorkControl control(controlled);
    Results results(options);
    std::int64_t prior_elapsed = 0;
    std::uint8_t restored_done = 0;
    bool restored = false;
    if (!checkpoint_path.empty()) {
        try {
            sift::Checkpoint archive(checkpoint_path, true);
            std::uint32_t version{};
            std::string key;
            std::uintmax_t bytes{};
            archive(version); archive(key); archive(bytes); archive(prior_elapsed); archive(restored_done);
            if (version != 1 || key != checkpoint_key || bytes < reader.bytes() || bytes > total
                || prior_elapsed < 0 || prior_elapsed > 31'536'000'000LL || restored_done > 1
                || (restored_done && bytes != total)) throw std::runtime_error("Checkpoint does not match scan");
            results.checkpoint(archive);
            archive.finish();
            reader.seek(bytes);
            restored = true;
        } catch (const std::exception&) {
            results = Results(options);
            prior_elapsed = 0;
            restored_done = 0;
        }
    }

    auto last_publish = steady_clock::now();
    const auto started = last_publish;
    auto last_checkpoint = steady_clock::time_point{};
    std::uint64_t read_rows = results.rows, last_rows = results.rows;
    bool checkpoint_failed = false;
    const auto publish = [&](bool done, bool write_checkpoint = true) {
        const auto now = steady_clock::now();
        const auto elapsed = prior_elapsed + (restored_done ? 0 : duration_cast<milliseconds>(now - started).count());
        if (write_checkpoint && !checkpoint_path.empty()
            && (done || (results.rows != 0 && now - last_checkpoint >= seconds{2}))) {
            last_checkpoint = now;
            try {
                auto temporary = checkpoint_path;
                temporary += ".tmp";
                sift::Checkpoint archive(temporary, false);
                std::uint32_t version = 1;
                auto key = checkpoint_key;
                auto bytes = reader.bytes();
                auto duration = elapsed;
                auto completed = static_cast<std::uint8_t>(done);
                archive(version); archive(key); archive(bytes); archive(duration); archive(completed);
                results.checkpoint(archive);
                archive.finish();
                std::filesystem::rename(temporary, checkpoint_path);
                checkpoint_failed = false;
            } catch (const std::exception&) {
                checkpoint_failed = true;
            }
        }
        const double seconds = std::max(0.001, duration<double>(now - last_publish).count());
        results.write(reader.bytes(), total, done, control, read_rows,
                      static_cast<double>(results.rows - last_rows) / seconds, elapsed, checkpoint_failed);
        last_publish = now;
        last_rows = results.rows;
    };
    if (restored) {
        publish(restored_done != 0, false);
        if (restored_done) return;
    }

    bool available = !restored && !headers;
    bool more = true;
    auto next_batch = steady_clock::time_point{};
    auto revision = control.revision;
    while (more) {
        control.poll();
        if (revision != control.revision) {
            revision = control.revision;
            next_batch = {};
        }
        if (control.waiting() || steady_clock::now() < next_batch) {
            if (steady_clock::now() - last_publish >= milliseconds{250}) publish(false);
            if (control.waiting()) std::this_thread::sleep_for(milliseconds{50});
            else std::this_thread::sleep_until(std::min(next_batch, steady_clock::now() + milliseconds{10}));
            continue;
        }
        std::vector<std::vector<sift::Row>> batch;
        std::size_t memory{};
        const auto chunks = static_cast<std::size_t>(control.policy.workers);
        const auto batch_started = steady_clock::now();
        const auto before_read = read_rows;
        const auto row_limit = control.rate_limit ? std::max<std::uint64_t>(1, control.rate_limit / 10)
                                                  : std::numeric_limits<std::uint64_t>::max();
        const std::size_t chunk_rows = results.rows == 0 ? std::min<std::size_t>(64, control.part_rows()) : control.part_rows();
        const auto bytes_cap = static_cast<std::size_t>(control.batch_buffer_kib()) * 1024;

        // Reserve room for the current record and container growth within the processing budget.
        bool batch_deadline = false;
        for (std::size_t i = 0; i < chunks && more && !batch_deadline && memory < bytes_cap && read_rows - before_read < row_limit; ++i) {
            auto& part = batch.emplace_back();
            part.reserve(std::min<std::size_t>({64, chunk_rows, row_limit - (read_rows - before_read)}));
            while (part.size() < chunk_rows && memory < bytes_cap && read_rows - before_read < row_limit) {
                if (!available && !reader.next(row)) { more = false; break; }
                const auto fields = available ? row_width : reader.fields();
                available = false;
                if (reader.bytes() > total) throw std::runtime_error("CSV file changed during processing");
                if (!fields) break;
                if (fields != width) row.resize(projected_width + 1);
                memory += sizeof(row) + row.capacity() * sizeof(std::string);
                for (const auto& cell : row) memory += cell.capacity() + 1;
                part.push_back(std::move(row));
                ++read_rows;
                if (control.manages_batch_time() && (read_rows - before_read) % 64 == 0
                    && steady_clock::now() - batch_started >= milliseconds{150}) {
                    batch_deadline = true;
                    break;
                }
            }
        }

        if (batch.size() == 1) {
            for (const auto& cells : batch.front()) results.add(cells, projected_width, results.rows);
        } else {
            std::vector<std::future<Results>> work;
            auto offset = results.rows;
            for (const auto& part : batch) {
                work.push_back(std::async(std::launch::async, [part = &part, &options, projected_width, offset] {
                    Results local(options);
                    for (const auto& cells : *part) local.add(cells, projected_width, offset + local.rows);
                    return local;
                }));
                offset += part.size();
            }
            for (auto& pending : work) results.merge(pending.get());
        }

        control.last_batch_rows = static_cast<std::size_t>(read_rows - before_read);
        control.last_parts = static_cast<std::size_t>(std::count_if(batch.begin(), batch.end(),
            [](const auto& part) { return !part.empty(); }));
        control.completed_batch(steady_clock::now() - batch_started);
        if (control.rate_limit) {
            next_batch = batch_started + microseconds{static_cast<long long>(
                1'000'000ULL * control.last_batch_rows / control.rate_limit)};
        }
        if ((last_rows == 0 && results.rows > 0) || steady_clock::now() - last_publish >= milliseconds{250}) {
            publish(false);
        }
        if (more && controlled) {
            const auto delay = duration_cast<steady_clock::duration>((steady_clock::now() - batch_started) * control.shared_delay());
            next_batch = std::max(next_batch, steady_clock::now() + delay + milliseconds{control.policy.delay_ms});
        }
    }
    if (reader.bytes() != total) throw std::runtime_error("CSV file changed during processing");
    publish(true);
}

#if defined(_WIN32)
using Argument = wchar_t;
#else
using Argument = char;
#endif

std::string ascii(const Argument* arg) {
    const std::basic_string_view<Argument> value(arg);
    std::string result;
    result.reserve(value.size());
    for (const auto c : value) {
        if (static_cast<unsigned int>(c) > 127) throw std::runtime_error("Expected ASCII argument");
        result.push_back(static_cast<char>(c));
    }
    return result;
}

int run(int argc, Argument** argv) {
#ifdef _WIN32
    if (argc == 2 && (ascii(argv[1]) == "pick" || ascii(argv[1]) == "pick-many" || ascii(argv[1]) == "pick-folder")) {
        const bool multiple = ascii(argv[1]) == "pick-many";
        const auto paths = sift::pick_files(multiple, ascii(argv[1]) == "pick-folder");
        const auto print_path = [](const std::filesystem::path& path) {
            const auto utf8 = path.u8string();
            quoted(std::cout, {reinterpret_cast<const char*>(utf8.data()), utf8.size()});
        };
        if (multiple) {
            std::cout << "{\"paths\":[";
            bool first = true;
            for (const auto& path : paths) {
                if (!first) std::cout << ',';
                print_path(path);
                first = false;
            }
            std::cout << "]}\n";
        } else {
            std::cout << "{\"path\":";
            print_path(paths.empty() ? std::filesystem::path{} : paths.front());
            std::cout << "}\n";
        }
        std::cout << std::flush;
        return 0;
    }
#endif
    if (argc < 5) throw std::runtime_error(
        "Usage: sift-native inspect PATH DELIMITER HEADER | rows PATH DELIMITER HEADER [COLUMN ...] | scan PATH DELIMITER HEADER HIST MIN MAX BINS DATE SUM PERIOD [SCATTER_X SCATTER_Y]");
    const auto mode = ascii(argv[1]);
    const bool streamed = mode == "scan-rows";
    const std::filesystem::path path(argv[2]);
    std::uintmax_t total = 0;
    std::optional<sift::CsvReader> reader;
    char delim{};
    if (!streamed) {
        if (!std::filesystem::is_regular_file(path)) throw std::runtime_error("Expected a regular CSV file");
        total = std::filesystem::file_size(path);
        auto requested = ascii(argv[3]);
        if (requested == "tab") requested = "\t";
        if (requested == "auto") requested = sift::detect_delimiter(path);
        if (requested.size() != 1 || std::string_view(",;\t|").find(requested.front()) == std::string_view::npos) {
            throw std::runtime_error("Unsupported CSV delimiter");
        }
        delim = requested.front();
        reader.emplace(path, delim);
    }
    const auto header = ascii(argv[4]);
    if (header != "0" && header != "1") throw std::runtime_error("HEADER must be 0 or 1");
    if (mode == "inspect" && argc == 5) {
        inspect(*reader, delim, header == "1", total);
        return 0;
    }
    if (mode == "rows") {
        std::vector<int> columns;
        for (int arg = 5; arg < argc; ++arg) {
            const auto index = integer(ascii(argv[arg]));
            if (!index || *index < 0 || *index >= 2048 || (!columns.empty() && columns.back() >= *index)) {
                throw std::runtime_error("Expected sorted, unique CSV columns from 0 to 2047");
            }
            columns.push_back(*index);
        }
        sift::Row row;
        std::uint64_t position = 0;
        if (header == "1" && sift::next_preview_record(*reader, row)) ++position;
        if (!columns.empty()) reader->project(columns);
        while (reader->next(row)) {
            ++position;
            if (reader->fields() == 0) continue;
            std::cout << '[' << position << ',' << reader->bytes() << ",[";
            for (std::size_t i = 0; i < row.size(); ++i) {
                if (i) std::cout << ',';
                quoted(std::cout, row[i]);
            }
            std::cout << "]]\n";
        }
        std::cout << "[0," << reader->bytes() << ",null]\n";
        return 0;
    }
    std::filesystem::path checkpoint_path;
    std::string checkpoint_key;
    if (argc >= 15 && ascii(argv[argc - 3]) == "--checkpoint") {
        checkpoint_path = argv[argc - 2];
        checkpoint_key = ascii(argv[argc - 1]);
        argc -= 3;
    }
    const bool controlled = ascii(argv[argc - 1]) == "controlled";
    const int scan_args = argc - static_cast<int>(controlled);
    if ((mode != "scan" && !streamed) || (scan_args != 12 && scan_args != 14 && scan_args != 15)) {
        throw std::runtime_error("Invalid scan arguments");
    }

    Options o;
    o.histogram_column = integer(ascii(argv[5])).value_or(-2);
    o.low = number(ascii(argv[6])).value_or(std::numeric_limits<double>::quiet_NaN());
    o.high = number(ascii(argv[7])).value_or(std::numeric_limits<double>::quiet_NaN());
    o.bins = integer(ascii(argv[8])).value_or(0);
    o.date_column = integer(ascii(argv[9])).value_or(-2);
    o.sum_column = integer(ascii(argv[10])).value_or(-2);
    if (scan_args >= 14) {
        o.scatter_x = integer(ascii(argv[12])).value_or(-2);
        o.scatter_y = integer(ascii(argv[13])).value_or(-2);
    }
    if (scan_args == 15) {
        std::istringstream spec(ascii(argv[14]));
        const std::map<std::string, sift::Chart> kinds{
            {"buckets", sift::Chart::buckets}, {"grouped", sift::Chart::grouped},
            {"box", sift::Chart::box}, {"pie-count", sift::Chart::pie_count},
            {"pie-sum", sift::Chart::pie_sum}, {"pie-compare", sift::Chart::pie_compare},
            {"ranking", sift::Chart::ranking}, {"summary", sift::Chart::summary},
        };
        std::string kind;
        unsigned ranges{};
        if (!(spec >> kind >> o.chart.first >> o.chart.second >> ranges) || !kinds.contains(kind)
            || !option_index(o.chart.first) || o.chart.first < 0 || !option_index(o.chart.second) || ranges > 64) {
            throw std::runtime_error("Invalid chart specification");
        }
        o.chart.kind = kinds.at(kind);
        const bool bucketed = o.chart.kind == sift::Chart::buckets || o.chart.kind == sift::Chart::grouped;
        const bool second_required = o.chart.kind == sift::Chart::grouped || o.chart.kind == sift::Chart::pie_sum
            || o.chart.kind == sift::Chart::pie_compare;
        if (bucketed != (ranges > 0) || (second_required && o.chart.second < 0)) {
            throw std::runtime_error("Missing chart settings");
        }
        for (unsigned i = 0; i < ranges; ++i) {
            sift::Range range{};
            if (!(spec >> range.op >> range.a >> range.b) || range.op < -1 || range.op > 6
                || !std::isfinite(range.a) || !std::isfinite(range.b)) throw std::runtime_error("Invalid range");
            o.chart.ranges.push_back(range);
        }
    }
    const auto period = ascii(argv[11]);
    if (period == "day") o.period = Period::day;
    else if (period == "week") o.period = Period::week;
    else if (period != "month") throw std::runtime_error("Invalid trend period");

    if (!option_index(o.histogram_column) || !option_index(o.date_column) || !option_index(o.sum_column)
        || !option_index(o.scatter_x) || !option_index(o.scatter_y)
        || ((o.scatter_x < 0) != (o.scatter_y < 0))
        || (o.histogram_column < 0 && o.date_column < 0 && o.scatter_x < 0 && o.chart.kind == sift::Chart::none)
        || (o.date_column < 0 && o.sum_column >= 0)
        || (o.histogram_column >= 0 && (!(o.low < o.high) || !std::isfinite(o.high - o.low)
                                       || o.bins < 1 || o.bins > 512))) {
        throw std::runtime_error("Invalid aggregation settings");
    }
    if (streamed) scan_rows(integer(ascii(argv[2])).value_or(0), o);
    else scan(*reader, header == "1", o, total, controlled, checkpoint_path, checkpoint_key);
    return 0;
}
}

#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
#else
int main(int argc, char** argv) {
#endif
    std::cout.imbue(std::locale::classic());
    std::cout << std::setprecision(std::numeric_limits<double>::max_digits10);
    try {
        return run(argc, argv);
    } catch (const std::exception& error) {
        std::cerr << "{\"type\":\"error\",\"message\":";
        quoted(std::cerr, error.what());
        std::cerr << "}\n";
        return 1;
    }
}

#pragma once

#include <cstdint>
#include <filesystem>
#include <fstream>
#include <limits>
#include <stdexcept>
#include <string>
#include <type_traits>

namespace sift {

class Checkpoint {
public:
    Checkpoint(const std::filesystem::path& path, bool reading)
        : stream(path, std::ios::binary | (reading ? std::ios::in : std::ios::out | std::ios::trunc)),
          reading(reading) {
        if (!stream) throw std::runtime_error("Cannot open checkpoint");
    }

    template<class T> requires std::is_arithmetic_v<T>
    void operator()(T& value) {
        auto* bytes = reinterpret_cast<char*>(&value);
        if (reading) stream.read(bytes, sizeof(value));
        else stream.write(bytes, sizeof(value));
        if (!stream) throw std::runtime_error("Invalid checkpoint");
    }

    void operator()(std::string& text) {
        const auto size = count(text.size(), 512);
        if (reading) {
            text.resize(size);
            stream.read(text.data(), static_cast<std::streamsize>(size));
        } else {
            stream.write(text.data(), static_cast<std::streamsize>(size));
        }
        if (!stream) throw std::runtime_error("Invalid checkpoint text");
    }

    [[nodiscard]] std::size_t count(std::size_t size, std::size_t limit) {
        auto value = static_cast<std::uint64_t>(size);
        (*this)(value);
        if (value > limit) throw std::runtime_error("Invalid checkpoint count");
        return static_cast<std::size_t>(value);
    }

    void finish() {
        if (reading) {
            if (stream.peek() != std::char_traits<char>::eof()) throw std::runtime_error("Invalid checkpoint length");
        } else {
            stream.close();
            if (!stream) throw std::runtime_error("Cannot save checkpoint");
        }
    }

private:
    std::fstream stream;
public:
    const bool reading;
};
}


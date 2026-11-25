#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <ostream>
#include <queue>

namespace sift {
class ScatterSample {
public:
    static constexpr std::size_t limit = 1000;
    std::uint64_t valid{}, missing{};

    void add(std::uint64_t row, double x, double y) {
        if (!valid) domain_ = {x, x, y, y};
        else extend({x, x, y, y});
        ++valid;
        // SplitMix64 permutes row numbers, so a chunk can retain only its smallest priorities.
        auto hash = row + 0x9e3779b97f4a7c15ULL;
        hash = (hash ^ (hash >> 30)) * 0xbf58476d1ce4e5b9ULL;
        hash = (hash ^ (hash >> 27)) * 0x94d049bb133111ebULL;
        keep({hash ^ (hash >> 31), x, y});
    }

    void merge(const ScatterSample& other) {
        missing += other.missing;
        if (!other.valid) return;
        if (valid) extend(other.domain_);
        else domain_ = other.domain_;
        valid += other.valid;
        auto candidates = other.points_;
        while (!candidates.empty()) {
            keep(candidates.top());
            candidates.pop();
        }
    }

    template<class Archive>
    void checkpoint(Archive& archive) {
        archive(valid);
        archive(missing);
        for (auto& bound : domain_) archive(bound);
        const auto size = archive.count(points_.size(), limit);
        if (archive.reading) {
            for (std::size_t i = 0; i < size; ++i) {
                Point point{};
                archive(point.priority); archive(point.x); archive(point.y);
                keep(point);
            }
        } else {
            auto points = points_;
            while (!points.empty()) {
                auto point = points.top();
                archive(point.priority); archive(point.x); archive(point.y);
                points.pop();
            }
        }
    }

    void write(std::ostream& out) const {
        out << ",\"scatter\":{\"valid\":" << valid << ",\"missing\":" << missing << ",\"domain\":[";
        if (valid) out << domain_[0] << ',' << domain_[1] << ',' << domain_[2] << ',' << domain_[3];
        out << "],\"points\":[";
        auto copy = points_;
        bool first = true;
        while (!copy.empty()) {
            const auto& point = copy.top();
            if (!first) out << ',';
            first = false;
            out << '[' << point.x << ',' << point.y << ']';
            copy.pop();
        }
        out << "]}";
    }

    void write_values(std::ostream& out) const {
        auto copy = points_;
        out << '[';
        bool first = true;
        while (!copy.empty()) {
            if (!first) out << ',';
            first = false;
            out << copy.top().x;
            copy.pop();
        }
        out << ']';
    }

private:
    struct Point {
        std::uint64_t priority;
        double x, y;
        bool operator<(const Point& other) const { return priority < other.priority; }
    };

    void keep(Point point) {
        if (points_.size() == limit) {
            if (!(point < points_.top())) return;
            points_.pop();
        }
        points_.push(point);
    }

    void extend(const std::array<double, 4>& domain) {
        domain_[0] = std::min(domain_[0], domain[0]);
        domain_[1] = std::max(domain_[1], domain[1]);
        domain_[2] = std::min(domain_[2], domain[2]);
        domain_[3] = std::max(domain_[3], domain[3]);
    }

    std::array<double, 4> domain_{};
    std::priority_queue<Point> points_;
};
}

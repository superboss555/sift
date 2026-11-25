#pragma once

#include "scatter.hpp"

#include <cmath>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace sift {
enum class Chart { none, buckets, grouped, box, pie_count, pie_sum, pie_compare, ranking, summary };

struct Range {
    int op;
    double a, b;
    bool matches(double x) const {
        switch (op) {
            case 0: return x < a;
            case 1: return x <= a;
            case 2: return x > a;
            case 3: return x >= a;
            case 4: return x == a;
            case 5: return x != a;
            case 6: return x >= a && x <= b;
            default: return false;
        }
    }
};

struct ChartSpec {
    Chart kind = Chart::none;
    int first = -1, second = -1;
    std::vector<Range> ranges;
};

inline std::string_view trim(std::string_view value) {
    const auto first = value.find_first_not_of(" \t\r\n");
    return first == std::string_view::npos ? std::string_view{} :
        value.substr(first, value.find_last_not_of(" \t\r\n") - first + 1);
}

struct ChartGroup {
    std::uint64_t count = 0;
    double min = 0, max = 0;
    long double sum = 0;
    std::vector<std::uint64_t> bins;
    ScatterSample sample;
};

class ChartResults {
public:
    template<class NumberParser>
    void add(const ChartSpec& spec, const std::vector<std::string>& cells,
             std::uint64_t row, NumberParser numeric) {
        const auto first = trim(cells[spec.first]);
        const auto second = spec.second < 0 ? std::string_view{} : trim(cells[spec.second]);
        const bool bucketed = spec.kind == Chart::buckets || spec.kind == Chart::grouped;
        const bool distribution = spec.kind == Chart::box || spec.kind == Chart::summary;
        const bool numeric_first = bucketed || distribution;
        const bool summing = spec.kind == Chart::pie_sum || (spec.kind == Chart::ranking && spec.second >= 0);
        const auto value = numeric_first ? numeric(first) : summing ? numeric(second) : std::optional{1.0};
        const auto group = spec.kind == Chart::pie_compare ? second : std::string_view{};
        const auto category = numeric_first ? second : first;
        if (!value || (spec.second >= 0 && second.empty()) || (!numeric_first && first.empty())
            || (spec.kind == Chart::pie_sum && *value < 0)) {
            ++missing;
            return;
        }
        auto* item = find_or_create(spec, group, category, 1);
        if (!item) return;
        if (bucketed) {
            auto bin = spec.ranges.size();
            for (std::size_t i = 0; i < spec.ranges.size(); ++i) {
                if (spec.ranges[i].matches(*value)) { bin = i; break; }
            }
            ++item->bins[bin];
        }
        if (!item->count) item->min = item->max = *value;
        else {
            item->min = std::min(item->min, *value);
            item->max = std::max(item->max, *value);
        }
        ++item->count;
        item->sum += *value;
        if (spec.kind == Chart::box) item->sample.add(row, *value, *value);
    }

    void merge(const ChartSpec& spec, const ChartResults& other) {
        missing += other.missing;
        omitted += other.omitted;
        for (const auto& [key, group] : other.groups) {
            auto* into = find_or_create(spec, key.first, key.second, group.count);
            if (!into) continue;
            if (!into->count) { *into = group; continue; }
            into->count += group.count;
            into->sum += group.sum;
            into->min = std::min(into->min, group.min);
            into->max = std::max(into->max, group.max);
            for (std::size_t i = 0; i < group.bins.size(); ++i) into->bins[i] += group.bins[i];
            into->sample.merge(group.sample);
        }
    }

    template<class Archive>
    void checkpoint(Archive& archive, const ChartSpec& spec) {
        archive(missing); archive(omitted);
        const auto size = archive.count(groups.size(), group_limit(spec));
        const auto fields = [&](ChartGroup& item) {
            archive(item.count); archive(item.min); archive(item.max); archive(item.sum);
            for (auto& bin : item.bins) archive(bin);
            if (spec.kind == Chart::box) item.sample.checkpoint(archive);
        };
        if (archive.reading) {
            for (std::size_t i = 0; i < size; ++i) {
                std::string group, name;
                archive(group); archive(name);
                fields(*find_or_create(spec, group, name, 0));
            }
        } else {
            for (auto& [key, item] : groups) {
                auto group = key.first, name = key.second;
                archive(group); archive(name);
                fields(item);
            }
        }
    }

    template<class Quote>
    void write(std::ostream& out, Quote quote) const {
        out << ",\"extra\":{\"missing\":" << missing << ",\"omitted\":" << omitted << ",\"groups\":[";
        bool first = true;
        for (const auto& [key, item] : groups) {
            if (!first) out << ',';
            first = false;
            out << '[';
            quote(out, key.first);
            out << ',';
            quote(out, key.second);
            out << ',' << item.count << ',';
            if (std::isfinite(item.sum)) out << item.sum;
            else out << "null";
            out << ',' << item.min << ',' << item.max << ",[";
            for (std::size_t i = 0; i < item.bins.size(); ++i) {
                if (i) out << ',';
                out << item.bins[i];
            }
            out << "],";
            item.sample.write_values(out);
            out << ']';
        }
        out << "]}";
    }

private:
    using Key = std::pair<std::string, std::string>;

    static std::size_t group_limit(const ChartSpec& spec) {
        return spec.kind == Chart::box || spec.kind == Chart::grouped ? 128 : 2048;
    }

    ChartGroup* find_or_create(const ChartSpec& spec, std::string_view group, std::string_view name,
                               std::uint64_t rows) {
        if (group.size() > 512 || name.size() > 512) { omitted += rows; return nullptr; }
        Key key{group, name};
        const auto pos = groups.lower_bound(key);
        if (pos != groups.end() && pos->first == key) return &pos->second;
        // shortcut: cap in-memory groups and report omitted rows, add spill-to-disk if high cardinality is required.
        if (groups.size() == group_limit(spec)) { omitted += rows; return nullptr; }
        auto& item = groups.emplace_hint(pos, std::move(key), ChartGroup{})->second;
        if (!spec.ranges.empty()) item.bins.resize(spec.ranges.size() + 1);
        return &item;
    }

    std::map<Key, ChartGroup> groups;
    std::uint64_t missing = 0, omitted = 0;
};
}

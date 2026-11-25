#pragma once

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <optional>
#include <thread>

namespace sift {
inline constexpr unsigned min_budget_mib = 16;


struct Load {
    std::optional<double> cpu;
    std::optional<unsigned long> ram;
    std::uint64_t total_kib = 0;
    std::uint64_t free_kib = 0;
};

class LoadMeter {
public:
    Load read() {
        Load result;
#ifdef _WIN32
        FILETIME idle{}, kernel{}, user{};
        if (GetSystemTimes(&idle, &kernel, &user)) {
            const auto next_idle = ticks(idle);
            const auto next_total = ticks(kernel) + ticks(user);
            if (total_ && next_total > total_ && next_idle >= idle_) {
                const auto delta = next_total - total_;
                const auto idle_delta = next_idle - idle_;
                if (idle_delta <= delta) {
                    result.cpu = 100 * (1 - static_cast<double>(idle_delta) / static_cast<double>(delta));
                }
            }
            idle_ = next_idle;
            total_ = next_total;
        }
        MEMORYSTATUSEX state{};
        state.dwLength = sizeof(state);
        if (GlobalMemoryStatusEx(&state)) {
            result.ram = state.dwMemoryLoad;
            result.total_kib = state.ullTotalPhys / 1024;
            result.free_kib = state.ullAvailPhys / 1024;
        }
#endif
        return result;
    }

private:
#ifdef _WIN32
    static unsigned long long ticks(FILETIME value) {
        return (static_cast<unsigned long long>(value.dwHighDateTime) << 32) | value.dwLowDateTime;
    }
    unsigned long long idle_{}, total_{};
#endif
};

struct Policy {
    bool automatic = true;
    unsigned requested = 1;
    unsigned workers = 1;
    std::uint64_t budget_mib = 32;
    unsigned delay_ms = 4;
    bool ram_brake = false;
    bool cpu_brake = false;
    unsigned high_cpu_ticks = 0;
    unsigned ram_clear_ticks = 0, cpu_clear_ticks = 0;
    bool recovering = false;
    const char* reason = "sampling";
    Load load;

    void update(Load current, unsigned available, bool fresh_sample = true, bool local_cpu_protection = true) {
        load = current;
        if (fresh_sample) high_cpu_ticks = load.cpu && *load.cpu > 80 ? std::min(2u, high_cpu_ticks + 1) : 0;
        const auto update_brake = [fresh_sample](auto measured, bool& brake, unsigned& clear_ticks) {
            if (measured && *measured >= 97) {
                brake = true;
                clear_ticks = 0;
            } else if (brake && fresh_sample) {
                clear_ticks = measured && *measured < 90 ? clear_ticks + 1 : 0;
                if (clear_ticks == 2) brake = false;
            }
        };
        update_brake(load.ram, ram_brake, ram_clear_ticks);
        if (local_cpu_protection) update_brake(load.cpu, cpu_brake, cpu_clear_ticks);
        else cpu_brake = false;

        const unsigned maximum = std::max(1u, automatic ? available : std::min(requested, available));
        workers = std::min(workers, maximum);
        if (ram_brake || cpu_brake || !load.cpu || !load.ram) {
            recovering = recovering || ram_brake || cpu_brake;
            workers = 1;
            delay_ms = ram_brake || cpu_brake ? 60 : 16;
            reason = ram_brake ? "ram-brake" : cpu_brake ? "cpu-brake" : "telemetry-unavailable";
        } else if (!automatic && recovering) {
            if (fresh_sample) {
                workers = std::min(maximum, workers + 1);
                delay_ms = delay_ms > 12 ? delay_ms - 12 : 0;
            }
            recovering = workers < maximum || delay_ms > 0;
            reason = recovering ? "recovering" : "manual";
        } else if (!automatic) {
            workers = maximum;
            delay_ms = 0;
            reason = "manual";
        } else if (high_cpu_ticks >= 2) {
            workers = std::max(1u, workers - 1);
            delay_ms = std::min(60u, delay_ms + 4);
            reason = "auto-reducing";
        } else if (*load.cpu < 80) {
            delay_ms = delay_ms > 4 ? delay_ms - 4 : 0;
            if (delay_ms == 0) workers = std::min(maximum, workers + 1);
            recovering = recovering && (workers < maximum || delay_ms > 0);
            reason = "auto";
        } else {
            reason = "auto";
        }
    }
};
}

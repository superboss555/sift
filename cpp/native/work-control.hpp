#pragma once

#include "steering.hpp"
#ifdef _WIN32
#include <psapi.h>
#endif
#include <cstdint>
#include <iostream>
#include <sstream>
#include <string>

namespace sift {
class WorkControl {
public:
    explicit WorkControl(bool enabled) : enabled_(enabled) {}

    void poll() {
        if (!enabled_) return;
#ifdef _WIN32
        const auto input = GetStdHandle(STD_INPUT_HANDLE);
        char bytes[512];
        DWORD available{}, received{};
        if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr)) {
            throw std::runtime_error("Control channel closed");
        }
        if (available) {
            if (!ReadFile(input, bytes, std::min<DWORD>(available, sizeof(bytes)), &received, nullptr)) {
                throw std::runtime_error("Control channel closed");
            }
            for (DWORD i = 0; i < received; ++i) {
                if (bytes[i] == '\n') {
                    command();
                    line_.clear();
                } else if (line_.size() < 256) {
                    line_.push_back(bytes[i]);
                } else {
                    throw std::runtime_error("Control message exceeds limit");
                }
            }
        }
#endif
        const auto now = std::chrono::steady_clock::now();
        if (needs_sample_ || now >= next_) {
            const bool elapsed = now >= next_;
            if (elapsed) actual_ = meter_.read();
            auto load = actual_;
            if (system_cpu >= 0) load.cpu = system_cpu / 10.0;
            const auto real_cpu = load.cpu.value_or(0);
            auto hardware_threads = part_cap ? worker_cap : std::thread::hardware_concurrency();
            if (virtual_threads) {
                hardware_threads = hardware_threads ? std::min(hardware_threads, virtual_threads) : 1;
                // Keep the real emergency protection active during a simulated run.
                const auto target = policy.automatic ? 80 : 97;
                load.cpu = std::max(static_cast<double>(virtual_cpu), real_cpu >= target ? real_cpu : 0);
                load.ram = std::max(static_cast<unsigned long>(virtual_ram), actual_.ram.value_or(0) >= 90 ? *actual_.ram : 0);
            }
            // With a server allocation, sustained CPU overload is handled once for the whole session.
            policy.update(load, worker_cap ? std::min(hardware_threads ? hardware_threads : 1u, worker_cap) : hardware_threads,
                          elapsed, !part_cap);
            if (elapsed) next_ = now + std::chrono::milliseconds(500);
            needs_sample_ = false;
        }
    }

    void write() const {
#ifdef _WIN32
        PROCESS_MEMORY_COUNTERS_EX memory{};
        if (GetProcessMemoryInfo(GetCurrentProcess(), reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&memory), sizeof(memory))) {
            std::cout << ",\"peakWorkingSet\":" << memory.PeakWorkingSetSize
                      << ",\"privateBytes\":" << memory.PrivateUsage;
        }
#endif
        if (!enabled_) return;
        std::cout << ",\"steering\":{\"mode\":\"" << (policy.automatic ? "auto" : "manual")
                  << "\",\"requested\":" << policy.requested << ",\"workers\":" << (waiting() ? 0 : policy.workers)
                  << ",\"budgetMiB\":" << static_cast<double>(effective_budget_kib()) / 1024
                  << ",\"bufferMiB\":" << static_cast<double>(batch_buffer_kib()) / 1024
                  << ",\"partRows\":" << part_rows()
                  << ",\"rateLimit\":" << rate_limit
                  << ",\"simulated\":" << (virtual_threads ? "true" : "false")
                  << ",\"parts\":" << last_parts
                  << ",\"batchRows\":" << last_batch_rows
                  << ",\"reason\":\"" << (paused_ ? "paused" : policy.ram_brake ? policy.reason
                      : batch_buffer_kib() == 0 ? "memory-headroom" : policy.reason) << "\",\"cpu\":";
        if (policy.load.cpu) std::cout << *policy.load.cpu;
        else std::cout << "null";
        std::cout << ",\"ram\":";
        if (policy.load.ram) std::cout << *policy.load.ram;
        else std::cout << "null";
        std::cout << '}';
    }

    [[nodiscard]] bool waiting() const { return paused_ || policy.ram_brake || batch_buffer_kib() == 0; }
    [[nodiscard]] std::uint64_t effective_budget_kib() const {
        auto budget = policy.budget_mib * 1024;
        if (budget_cap) return std::min(budget, *budget_cap);
        if (!enabled_) return budget;
        const auto target = policy.automatic ? 80u : 97u;
        if (actual_.total_kib) {
            const auto reserve = actual_.total_kib * (100 - target) / 100;
            budget = std::min(budget, actual_.free_kib > reserve ? actual_.free_kib - reserve : 0);
        }
        if (virtual_threads) {
            const auto headroom = target > virtual_ram ? target - virtual_ram : 0;
            budget = std::min(budget, std::uint64_t{virtual_memory} * 1024 * 1024 * headroom / 100);
        }
        return budget;
    }
    [[nodiscard]] std::uint64_t batch_buffer_kib() const { return effective_budget_kib(); }
    [[nodiscard]] std::size_t part_rows() const {
        const auto limit = std::min(requested_part, part_cap.value_or(requested_part));
        return policy.automatic || part_cap ? std::min(auto_part, limit) : limit;
    }

    void completed_batch(std::chrono::steady_clock::duration elapsed) {
        if (!enabled_ || (!policy.automatic && !part_cap) || !last_batch_rows || !policy.load.cpu) return;
        const auto limit = std::min(requested_part, part_cap.value_or(requested_part));
        auto_part = std::min(auto_part, limit);
        if (elapsed > std::chrono::milliseconds{100} || (!part_cap && policy.automatic && *policy.load.cpu > 80)) {
            auto_part = std::max<std::size_t>(1, auto_part / 2);
        } else if (elapsed < std::chrono::milliseconds{50}) {
            auto_part += std::min(auto_part, limit - auto_part);
        }
    }
    [[nodiscard]] bool manages_batch_time() const { return part_cap.has_value(); }
    [[nodiscard]] double shared_delay() const { return contention + disk_delay / 1000.0; }
    Policy policy;
    std::uint64_t rate_limit = 0;
    unsigned revision = 0;
    std::size_t last_parts = 0, last_batch_rows = 0;

private:
    void command() {
        std::istringstream request(line_);
        std::string kind;
        request >> kind;
        if (kind == "pause") paused_ = true;
        else if (kind == "resume") paused_ = false;
        else if (kind == "share") {
            unsigned workers{}, factor{}, io{};
            std::uint64_t budget{}, rate{};
            std::size_t part{};
            if (!(request >> workers >> budget >> factor >> rate) || workers == 0
                || budget > max_counter / 1024 || factor > 63 || rate > max_counter) return;
            request >> std::ws;
            if (!request.eof() && (!(request >> part >> io) || part == 0 || io > 1000)) return;
            int cpu = -1;
            request >> std::ws;
            if (!request.eof() && (!(request >> cpu) || cpu < -1 || cpu > 1000)) return;
            worker_cap = workers;
            system_cpu = cpu;
            budget_cap = budget;
            part_cap = part ? std::optional{part} : std::nullopt;
            contention = factor;
            disk_delay = io;
            if (rate_limit != rate) ++revision;
            rate_limit = rate;
            needs_sample_ = true;
        } else if (kind == "auto" || kind == "manual") {
            unsigned workers{};
            std::uint64_t budget{};
            if (request >> workers >> budget && workers >= 1 && budget >= min_budget_mib && budget <= max_counter / (1024 * 1024)) {
                std::size_t part = 1024;
                std::uint64_t rate = 0;
                unsigned cores = 0, memory = 4, cpu = 0, ram = 0;
                request >> std::ws;
                if (!request.eof()) {
                    if (!(request >> part >> rate >> cores >> memory >> cpu >> ram)
                        || part < 1 || part > max_counter || (rate && rate < 100) || rate > max_counter
                        || cores > 64 || memory < 2 || memory > 64 || cpu > 100 || ram > 100) return;
                }
                policy.automatic = kind == "auto";
                requested_part = part;
                rate_limit = policy.automatic ? 0 : rate;
                virtual_threads = cores;
                virtual_memory = memory;
                virtual_cpu = cpu;
                virtual_ram = ram;
                ++revision;
                policy.requested = workers;
                policy.budget_mib = budget;
                needs_sample_ = true;
            }
        }
    }

    bool enabled_;
    bool paused_{};
    bool needs_sample_{};
    static constexpr std::uint64_t max_counter = 9'007'199'254'740'991ULL;
    std::size_t requested_part = 1024, auto_part = 1024;
    std::optional<std::size_t> part_cap;
    std::optional<std::uint64_t> budget_cap;
    unsigned worker_cap = 0, contention = 0, disk_delay = 0;
    int system_cpu = -1;
    unsigned virtual_threads = 0, virtual_memory = 4, virtual_cpu = 0, virtual_ram = 0;
    Load actual_;
    LoadMeter meter_;
    std::chrono::steady_clock::time_point next_{};
    std::string line_;
};
}

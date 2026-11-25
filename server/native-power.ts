import type { SystemSample } from "../src/lib/system-monitor.js";

const MiB = 1024 ** 2;
export const minBudgetMiB = 16;
export const powerTargets = { auto: 80, manual: 97 } as const;
export const cpuProtectionMs = 5_000;

export interface PowerFallback {
  id: string;
  source?: "profile" | "system";
  durationMs: number;
  beforeWorkers: number;
  workers: number;
  rate: number;
}

export interface PowerSettings {
  mode: keyof typeof powerTargets;
  workers: number;
  budget: number;
  part: number;
  rate: number;
  cores: number;
  memory: number;
  cpu: number;
  ram: number;
  cpuProtection: boolean;
}

export function estimateRowBytes(rows: string[][]) {
  // Projected CSV row: vector, string storage and its UTF-8 text.
  if (!rows.length) return 128;
  const bytes = rows.reduce((total, row) => {
    const widest = row.map(cell => 32 + Buffer.byteLength(cell, "utf8")).sort((a, b) => b - a);
    return total + 24 + (widest[0] ?? 32) + (widest[1] ?? 0);
  }, 0);
  return Math.ceil(bytes / rows.length);
}

export function rowsPerPortion(budgetKiB: number, workers: number, rowBytes: number) {
  return Math.max(1, Math.floor(budgetKiB * 1024 / workers / rowBytes));
}

export function powerProfile(
  sample: SystemSample,
  settings: Pick<PowerSettings, "cores" | "memory" | "ram">,
  rowBytes: number,
  sourcePath = "",
) {
  const logical = Math.max(1, sample.cpu.threads ?? 1);
  const threads = Math.max(1, Math.min(logical, sample.cpu.availableThreads ?? logical));
  const simulated = settings.cores > 0;
  const hardware = {
    model: sample.cpu.model,
    logical,
    threads,
    totalMiB: Math.floor(sample.memory.total / MiB),
    installedMiB: Math.floor(Math.max(sample.memory.total, sample.memory.installed ?? 0) / MiB),
    availableMiB: Math.floor(Math.max(0, sample.memory.total - sample.memory.used) / MiB),
  };
  const device = simulated
    ? { threads: settings.cores, totalMiB: settings.memory * 1024, installedMiB: settings.memory * 1024,
        availableMiB: Math.floor(settings.memory * 1024 * (100 - settings.ram) / 100) }
    : hardware;
  const drive = /^[a-z]:/i.exec(sourcePath)?.[0]?.toUpperCase();
  const counter = sample.disks.counters?.find(disk => drive && disk.name.toUpperCase().split(/\s+/).includes(drive));
  const disk = counter ? {
    name: sample.disks.drives.find(disk => disk.index === counter.index)?.model ?? counter.name,
    active: counter.active,
    read: counter.read,
  } : null;
  const range = (mode: keyof typeof powerTargets) => {
    const target = powerTargets[mode];
    const budget = Math.max(minBudgetMiB, Math.floor(device.installedMiB * (mode === "auto" ? target : 100) / 100));
    const available = (capacity: { totalMiB: number; availableMiB: number }) =>
      Math.max(0, capacity.availableMiB - Math.ceil(capacity.totalMiB * (100 - target) / 100));
    const availableMiB = Math.min(budget, available(device), available(hardware));
    return { target, workers: device.threads, budget,
      part: rowsPerPortion(budget * 1024, device.threads, rowBytes), availableMiB };
  };
  return { hardware, device, disk, rowBytes, simulated, minBudget: minBudgetMiB,
    auto: range("auto"), manual: range("manual") };
}


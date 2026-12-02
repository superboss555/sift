import { reportIssue, requestJson } from "./diagnostics.js";

export interface DiskInfo {
  index: number;
  model: string;
  size: number | null;
}

export interface DiskCounters {
  index: number;
  name: string;
  active: number;
  read: number;
  write: number;
}

export interface SystemSample {
  at: number;
  windowsAt: number | null;
  cpu: { model: string | null; threads: number | null; availableThreads?: number; load: number | null };
  memory: { total: number; used: number; installed?: number | null };
  gpu: { names: string[]; load: number | null };
  disks: { drives: DiskInfo[]; counters: DiskCounters[] | null };
}

const POLL_MS = 2_000;
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });

export function percent(value: number | null) {
  return value === null ? "—" : `${number.format(value)} %`;
}

export function memoryLoad(sample: SystemSample) {
  return sample.memory.total > 0 ? sample.memory.used * 100 / sample.memory.total : null;
}

export function diskActivity(counters: DiskCounters[]) {
  return counters.length ? Math.max(...counters.map(({ active }) => active)) : null;
}

export function watchSystem(onSample: (sample: SystemSample | null) => void, enabled = () => true) {
  let timer: number | undefined;
  let fetching = false;
  let unavailable = false;

  function schedule(delay = POLL_MS) {
    window.clearTimeout(timer);
    timer = document.hidden ? undefined : window.setTimeout(poll, delay);
  }

  async function poll() {
    if (document.hidden || fetching) return;
    if (!enabled()) {
      schedule();
      return;
    }
    fetching = true;
    let sample: SystemSample | null = null;
    try {
      const candidate = await requestJson<SystemSample>("/api/system-monitor", {
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      });
      if (typeof candidate.at !== "number" || !candidate.cpu || !candidate.memory || !candidate.gpu || !candidate.disks) {
        throw new Error("Ответ сервера не содержит показаний системы.");
      }
      sample = candidate;
      unavailable = false;
    } catch (error) {
      if (!unavailable && import.meta.env.DEV) reportIssue("SIFT_MONITOR_SAMPLE", "Получение показаний системы", error, "warn");
      unavailable = true;
    }
    fetching = false;
    schedule();
    if (!document.hidden) onSample(sample);
  }

  document.addEventListener("visibilitychange", () => schedule(0));
  schedule(0);
}

import { reportIssue, requestJson, responseError, SiftError } from "./lib/diagnostics.js";
import { formatBytes } from "./lib/memory.js";
import type { PowerFallback } from "../server/native-power.js";
import type { MergePlan, MergePreview, MergeProgress } from "./lib/merge-plan.js";
import type { ParsedData } from "./lib/loader.js";
import type { VizState } from "./lib/viz-storage.js";

export interface NativePreview extends NativeImportFile {
  headers: string[];
  rows: string[][];
  delimiter: string;
  merged?: boolean;
}
type Selection = NativePreview | { id: string; name: string; workbook: true } | { cancelled: true };
export interface ExtraChart {
  kind: "buckets" | "grouped" | "box" | "pie-count" | "pie-sum" | "pie-compare" | "ranking" | "summary";
  first: number;
  second: number;
  ranges?: [number, number, number][];
}

export interface ChartRequest {
  extra?: ExtraChart;
  hist: number; min: number; max: number; bins: number; date: number; sum: number;
  period: "day" | "week" | "month"; scatterX: number; scatterY: number;
}
interface Resources {
  mode: "auto" | "manual"; workers: number; budget: number; part?: number; rate?: number;
  cores?: number; memory?: number; cpu?: number; ram?: number;
  cpuProtection: boolean;
}
export interface NativeSnapshot {
  type: "snapshot"; bytes: number; fileBytes: number; rows: number; invalidWidth: number; done: boolean;
  rowsPerSecond: number;
  workerQuota?: number;
  privateBytes?: number;
  peakWorkingSet?: number;
  elapsedMs?: number;
  checkpointFailed?: boolean;
  mergeProgress?: MergeProgress;
  steering?: { mode: "auto" | "manual"; workers: number; budgetMiB: number; bufferMiB?: number; reason: string;
    partRows: number; batchRows: number; parts: number; rateLimit: number;
    simulated: boolean; cpu: number | null; ram: number | null };
  extra?: { missing: number; omitted: number; groups: [string, string, number, number | null, number, number, number[], number[]][] };
  histogram?: { min: number; max: number; counts: number[]; below: number; above: number; missing: number };
  trend?: { points: [number, number, number][]; missing: number };
  scatter?: { points: [number, number][]; missing: number; valid: number; domain: number[] };
}
type ScanError = { type: "error"; message: string; code?: string; reference?: string; retryable?: boolean };
type Message = NativeSnapshot | { type: "starting" | "cancelled" } | ScanError | { type: "recovering"; message: string };
interface Job {
  id: string;
  scan: string;
  update(message: Message): void;
  fail(message: ScanError): void;
  requested(): boolean;
  start: Promise<unknown>;
  latest?: NativeSnapshot;
}

const base = "/api/native-stream";
const pauseButton = document.getElementById("steer-pause") as HTMLButtonElement;
const form = document.getElementById("native-power-form") as HTMLFormElement;
const applyButton = document.getElementById("native-apply-power") as HTMLButtonElement;
const powerLabel = document.getElementById("native-power-label")!;
const powerStatus = document.getElementById("native-power-status")!;
const powerReading = document.getElementById("native-power-reading")!;
const memoryReading = document.getElementById("native-memory-reading")!;
const jobs = new Map<string, Job>();
const closing = new Set<Promise<unknown>>();
const retiring = new Map<string, Promise<unknown>>();
let stream: EventSource | undefined;
let sessionId: string | undefined;
let paused = false;
let changingPause = false;
let resources: Resources = { mode: "auto", workers: 1, budget: 32, cpuProtection: true };
let lastFallbackId: string | undefined;
let fallbackRate = 0;

const number = new Intl.NumberFormat("ru-RU");
const powerKey = "sift-native-power";
const pauseKey = "sift-native-paused";

export const nativeAvailable = import.meta.env.DEV
  ? requestJson<{ available: boolean }>(base + "/available").then(value => value.available === true, error => {
    reportIssue("SIFT_NATIVE_AVAILABILITY", "Доступность локального ядра", error, "warn", false);
    return false;
  })
  : Promise.resolve(false);

async function post<T>(path: string, body: object, keepalive = false, signal?: AbortSignal): Promise<T> {
  return requestJson<T>(base + "/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive, signal,
  });
}

export async function selectNative(source: "project" | "pick" | "repreview" | "restore" | "activate-import", options: {
  delimiter: string; header: boolean; path?: string; id?: string;
}) {
  await Promise.allSettled(closing);
  const selection = await post<Selection>(source, { ...options, delimiter: options.delimiter === "\t" ? "tab" : options.delimiter });
  void refreshPowerProfile();
  return selection;
}

export interface NativeImportFile {
  id: string;
  name: string;
  fileBytes: number;
  fileKey?: string;
}

export function pickImportFiles() {
  return post<{ files: NativeImportFile[]; errors: { name: string; message: string; code: string; reference: string }[] }>("import-picker", {});
}

export function registerProjectImport(path: string) {
  return post<NativeImportFile>("import-project", { path });
}

export function inspectImportCsv(source: NativeImportFile, header: boolean, delimiter: string) {
  return post<NativePreview>("import-preview", { id: source.id, header, delimiter: delimiter === "\t" ? "tab" : delimiter });
}

export function pickMergeDirectory() {
  return post<{ id?: string; name?: string; cancelled?: boolean }>("merge-directory", {});
}

export function profileImportWorkbook(source: NativeImportFile, signal?: AbortSignal) {
  return post<{ expanded: number; sheets: string[] }>("import-workbook", { id: source.id, mode: "profile" }, false, signal);
}

export function inspectImportWorkbook(source: NativeImportFile, options: {
  mode: "initial" | "full" | "range"; directory?: string; sheet?: string; range?: string; headers?: boolean; drop?: boolean;
}, signal?: AbortSignal) {
  return post<{ sheets: string[]; tables: { sheet: string; range: string; confirmed: boolean; data: ParsedData }[]; complete: boolean }>(
    "import-workbook", { id: source.id, ...options }, false, signal);
}

export async function previewMerge(id: string, plan: MergePlan, signal: AbortSignal, progress: (value: MergeProgress) => void) {
  const timer = window.setInterval(() => {
    void requestJson<MergeProgress>(base + "/merge-progress?id=" + encodeURIComponent(id), { signal })
      .then(progress).catch(error => reportIssue("SIFT_MERGE_PROGRESS", "Прогресс предпросмотра", error, "warn", false));
  }, 350);
  try {
    return await post<MergePreview>("merge-preview", { id, plan }, false, signal);
  } finally {
    window.clearInterval(timer);
  }
}

export async function selectMerged(id: string, restore = false) {
  await Promise.allSettled(closing);
  const selection = await post<NativePreview & { plan: MergePlan; preview: MergePreview; layout?: VizState }>(restore ? "merge-restore" : "merge-activate", { id });
  void refreshPowerProfile();
  return selection;
}

export async function listSavedMerges() {
  return (await requestJson<{ items: { id: string; sources: string[]; charts: string[]; columns: number; lastUsed: number }[] }>(base + "/merge-list")).items;
}

export function saveMergedLayout(id: string, layout: VizState) {
  return post<{ ok: boolean }>("merge-layout", { id, layout });
}

export function exportMergeUrl(id: string) {
  return base + "/merge-export?id=" + encodeURIComponent(id);
}

export function renameMerge(id: string, names: string[]) {
  return post<{ ok: boolean }>("merge-labels", { id, names });
}

export async function readImportFile(source: NativeImportFile) {
  const res = await fetch(base + "/import-read?id=" + encodeURIComponent(source.id));
  if (!res.ok) throw await responseError(res);
  return new File([await res.blob()], source.name);
}

export async function loadSelectedFile(selected: { id: string; name: string }) {
  const res = await fetch(base + "/file?id=" + encodeURIComponent(selected.id));
  if (!res.ok) throw await responseError(res);
  return new File([await res.blob()], selected.name);
}

function syncButtons() {
  pauseButton.disabled = !jobs.size || changingPause;
  pauseButton.textContent = paused ? "▶" : "⏸";
  pauseButton.setAttribute("aria-label", paused ? "Продолжить обработку" : "Пауза");
  pauseButton.title = paused ? "Продолжить обработку" : "Пауза";
}

function applyControl(action: "pause" | "resume" | "settings" | "profile-test", settings = resources) {
  if (!sessionId) return Promise.resolve();
  return post<void>("control", { id: sessionId, action, ...settings });
}

function setPaused(id: string, value: boolean) {
  if (id !== sessionId) return;
  paused = value;
  try {
    if (value) localStorage.setItem(pauseKey, id);
    else localStorage.removeItem(pauseKey);
  } catch { /* Pause still applies to the active runs. */ }
}

const modeInput = form.elements.namedItem("mode") as HTMLSelectElement;
const rateInput = form.elements.namedItem("rate") as HTMLInputElement;
const protectionInput = document.getElementById("power-cpu-protection") as HTMLInputElement;
const protectionHelp = document.getElementById("power-cpu-protection-help")!;
const fallbackDialog = document.getElementById("native-power-fallback") as HTMLDialogElement;
const disableProtectionDialog = document.getElementById("native-disable-protection") as HTMLDialogElement;
let confirmedDisable = false;
disableProtectionDialog.addEventListener("close", () => {
  if (disableProtectionDialog.returnValue === "disable") {
    confirmedDisable = true;
    try { form.requestSubmit(applyButton); } finally { confirmedDisable = false; }
  } else {
    protectionInput.checked = true;
    showProtection();
  }
});
function showProtection() {
  protectionHelp.textContent = protectionInput.checked
    ? "После 5 секунд нагрузки от 97% ядро снижает мощность и включает авто."
    : "Автоматический переход при перегрузке ЦП отключён. Длительная перегрузка может вызвать зависание.";
}
protectionInput.addEventListener("change", showProtection);
rateInput.addEventListener("input", () => {
  const value = rateInput.valueAsNumber;
  rateInput.setCustomValidity(value > 0 && value < 100
    ? "Укажите 0 (без лимита) или целое число от 100 строк/с."
    : "");
});
const manual = document.getElementById("native-manual-controls")!;
const modeHelp = document.getElementById("native-mode-help")!;
const automaticFields = Object.fromEntries(
  [...manual.querySelectorAll<HTMLOutputElement>("[data-power-auto]")].map(field => [field.dataset.powerAuto, field]),
);
function showManual() {
  const editing = modeInput.value === "manual";
  form.dataset.mode = modeInput.value;
  document.getElementById("power-rate-range")!.hidden = !editing;
  for (const input of manual.querySelectorAll("input")) input.disabled = !editing;
  modeHelp.textContent = editing
    ? "Ручные пределы действуют в рамках мощности устройства."
    : "Ядро регулирует нагрузку с целью до 80%. Используются все доступные логические потоки, если позволяет нагрузка.";
}
modeInput.addEventListener("change", showManual);
showManual();
const profile = form.elements.namedItem("profile") as HTMLSelectElement;
const coresInput = form.elements.namedItem("cores") as HTMLInputElement;
const memoryInput = form.elements.namedItem("memory") as HTMLInputElement;
const cpuInput = form.elements.namedItem("cpu") as HTMLInputElement;
const ramInput = form.elements.namedItem("ram") as HTMLInputElement;
const simulation = document.getElementById("native-simulation")!;
const lab = document.getElementById("native-power-lab") as HTMLDetailsElement;
const profileSettings = document.getElementById("native-profile-power")!;
const powerSettingsPanel = document.getElementById("native-power-settings")!;
const powerTitle = document.getElementById("native-power-title")!;
const profileDossierReading = document.getElementById("native-profile-dossier")!;
const hardwareFields = ["workers", "budget", "part"] as const;
const manualDrafts = new Map<string, string[]>();
let editProfile = profile.value;
const hardwareInput = (key: typeof hardwareFields[number]) => form.elements.namedItem(key) as HTMLInputElement;

function showSimulation() {
  simulation.hidden = profile.value === "real";
  profileSettings.hidden = simulation.hidden;
  profileDossierReading.hidden = simulation.hidden;
  applyButton.textContent = simulation.hidden ? "Применить настройки" : "Запустить испытание";
  for (const input of simulation.querySelectorAll("input")) input.disabled = simulation.hidden;
  if (simulation.hidden) {
    if (powerSettingsPanel.parentElement !== form) form.prepend(powerSettingsPanel);
    powerTitle.textContent = "Мощность ядра CSV";
  } else {
    lab.open = true;
    if (powerSettingsPanel.parentElement !== profileSettings) profileSettings.append(powerSettingsPanel);
    powerTitle.textContent = "Мощность ядра в испытании";
  }
}
showSimulation();
profile.addEventListener("change", () => {
  manualDrafts.set(editProfile, hardwareFields.map(key => hardwareInput(key).value));
  editProfile = profile.value;
  const saved = manualDrafts.get(editProfile);
  if (saved) hardwareFields.forEach((key, index) => { hardwareInput(key).value = saved[index]; });
  showSimulation();
  if (profile.value !== "weak" && profile.value !== "strong") return;
  coresInput.value = profile.value === "weak" ? "1" : "32";
  memoryInput.value = profile.value === "weak" ? "2" : "64";
});
for (const input of [coresInput, memoryInput]) {
  input.addEventListener("input", () => { profile.value = editProfile = "custom"; });
}
document.getElementById("native-set-overload")!.addEventListener("click", () => {
  cpuInput.value = "98";
  cpuInput.focus();
  showPowerRanges();
});
document.getElementById("native-kernel-guide")!.hidden = !import.meta.env.DEV;


type Dossier = ReturnType<typeof import("../server/native-power.js").powerProfile>;
let dossier: Dossier | undefined;
let profileRequest = 0;
const dossierReading = document.getElementById("native-hardware-dossier")!;
const shortMemory = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const showMiB = (value: number) => value >= 1024 ? shortMemory.format(value / 1024) + " ГиБ" : number.format(value) + " МиБ";

function draftIsApplied() {
  const cores = profile.value === "real" ? 0 : coresInput.valueAsNumber;
  return modeInput.value === resources.mode && cores === (resources.cores ?? 0)
    && (!cores || (resources.memory === memoryInput.valueAsNumber
      && resources.cpu === cpuInput.valueAsNumber && resources.ram === ramInput.valueAsNumber));
}

function showPowerRanges() {
  if (!dossier) return;
  const limits = modeInput.value === "manual" ? dossier.manual : dossier.auto;
  for (const key of hardwareFields) {
    const element = hardwareInput(key);
    element.max = String(dossier.manual[key]);
    if (element.valueAsNumber > dossier.manual[key]) {
      element.value = element.max;
    }
    const minimum = key === "budget" ? dossier.minBudget : 1;
    const label = key === "budget" ? showMiB(minimum) + " – " + showMiB(limits.budget)
      : "1–" + number.format(limits[key]) + (key === "part" ? " строк" : "");
    document.getElementById("power-" + key + "-range")!.textContent = label;
  }
  const { hardware, device, disk, rowBytes } = dossier;
  const physical = [
    hardware.model,
    number.format(hardware.threads) + " доступных логических процессоров",
    showMiB(hardware.installedMiB) + " ОЗУ, свободно " + showMiB(hardware.availableMiB),
  ];
  if (dossier.simulated) {
    profileDossierReading.textContent = "Тестовый профиль · логические процессоры " + number.format(device.threads)
      + " · ОЗУ " + showMiB(device.totalMiB) + " · квота на этом ПК до " + number.format(Math.min(device.threads, hardware.threads))
      + " · доступный бюджет пакетов до " + showMiB(limits.availableMiB);
  }
  physical.push(disk
    ? "Диск CSV " + disk.name + ", " + number.format(disk.active) + "% нагрузки, чтение " + formatBytes(disk.read) + "/с"
    : "Диск CSV: показания недоступны");
  physical.push("Оценка строки " + number.format(rowBytes) + " Б");
  if (!dossier.simulated) physical.push("Бюджет при текущей нагрузке до " + showMiB(limits.availableMiB));
  dossierReading.textContent = (dossier.simulated ? "Реальный компьютер · " : "") + physical.filter(Boolean).join(" · ");
  const useLive = draftIsApplied() && [...jobs.values()].some(job => job.latest?.steering?.mode === "auto");
  if (modeInput.value === "auto" && !useLive) {
    automaticFields.workers.value = "До " + number.format(Math.min(device.threads, hardware.threads));
    automaticFields.budget.value = "До " + number.format(limits.availableMiB);
    automaticFields.part.value = "До " + number.format(limits.part);
    automaticFields.rate.value = "Без лимита";
  }
}

async function refreshPowerProfile() {
  if (!import.meta.env.DEV) return;
  const request = ++profileRequest;
  try {
    const info = await post<Dossier>("power-profile", {
      cores: profile.value === "real" ? 0 : coresInput.valueAsNumber,
      memory: profile.value === "real" ? 4 : memoryInput.valueAsNumber,
      ram: profile.value === "real" ? 0 : ramInput.valueAsNumber,
    });
    if (request !== profileRequest) return;
    dossier = info;
    showPowerRanges();
  } catch (error) {
    if (request === profileRequest && !dossier) dossierReading.textContent = "Характеристики устройства недоступны.";
    if (request === profileRequest) reportIssue("SIFT_NATIVE_PROFILE", "Чтение характеристик устройства", error, "warn", !dossier);
  }
}

modeInput.addEventListener("change", showPowerRanges);
const monitorPage = document.getElementById("page-monitor")!;
document.getElementById("system-monitor-link")?.addEventListener("click", () => void refreshPowerProfile());
profile.addEventListener("change", () => void refreshPowerProfile());
simulation.addEventListener("change", () => void refreshPowerProfile());
window.setInterval(() => {
  if (!document.hidden && monitorPage.classList.contains("active")) void refreshPowerProfile();
}, 2000);

form.addEventListener("submit", async event => {
  event.preventDefault();
  const id = sessionId;
  const testing = profile.value !== "real" && event.submitter === applyButton;
  if (testing && (!id || !jobs.size)) {
    powerStatus.textContent = "Для испытания нужна незавершённая диаграмма CSV. Добавьте диаграмму и назначьте ей данные.";
    return;
  }
  if (applyButton.disabled || (testing && changingPause)) return;
  if (resources.cpuProtection && !protectionInput.checked && !confirmedDisable) {
    disableProtectionDialog.returnValue = "";
    if (!disableProtectionDialog.open) disableProtectionDialog.showModal();
    return;
  }
  const values = new FormData(form);
  const rate = Number(values.get("rate"));
  const settings: Resources = { mode: values.get("mode") === "manual" ? "manual" : "auto",
    workers: Number(values.get("workers") ?? 1), budget: values.get("mode") === "manual" ? Number(values.get("budget")) : 32,
    part: Number(values.get("part") ?? 1024), rate: modeInput.value === "manual" ? rate : 0, cores: profile.value === "real" ? 0 : coresInput.valueAsNumber,
    memory: profile.value === "real" ? 4 : memoryInput.valueAsNumber, cpu: Number(values.get("cpu")), ram: Number(values.get("ram")),
    cpuProtection: protectionInput.checked };
  const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input[name], select[name]");
  const saved = Object.fromEntries([...controls].map(control => [control.name, control.value]));
  applyButton.disabled = true;
  if (testing) {
    changingPause = true;
    syncButtons();
  }
  try {
    await applyControl(testing ? "profile-test" : "settings", settings);
    if (testing && id) setPaused(id, false);
  } catch (error) {
    powerStatus.textContent = (error as Error).message;
    reportIssue("SIFT_NATIVE_SETTINGS", "Применение настроек мощности", error);
    return;
  } finally {
    applyButton.disabled = false;
    if (testing) {
      changingPause = false;
      syncButtons();
    }
  }
  fallbackRate = 0;
  resources = settings;
  powerLabel.textContent = resources.mode === "auto" ? "Авто" : "Ручной";
  try {
    localStorage.setItem(powerKey, JSON.stringify({ ...saved, cpuProtection: settings.cpuProtection }));
  } catch { /* The settings are still applied to the current run. */ }
  powerStatus.textContent = (testing ? "Испытание запущено · ЦП профиля " + settings.cpu + "% · ОЗУ профиля " + settings.ram + "%"
    : resources.cores ? "Параметры профиля загружены" : "Используются реальные показания")
    + (resources.cpuProtection ? "" : " · Предохранитель ЦП выключен");
});

try {
  const saved = JSON.parse(localStorage.getItem(powerKey) ?? "null");
  if (saved && typeof saved === "object") {
    for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input[name], select[name]")) {
      const value = saved[control.name];
      if (typeof value === "string" && value.length <= 32) {
        const initial = control.value;
        control.value = value;
        if (!control.value) control.value = initial;
      }
    }
    editProfile = profile.value;
    showManual();
    showSimulation();
    rateInput.dispatchEvent(new Event("input"));
    if (form.checkValidity()) {
      protectionInput.checked = resources.cpuProtection = saved.cpuProtection !== false;
      showProtection();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    }
    else {
      form.reset();
      showManual();
      showSimulation();
      rateInput.dispatchEvent(new Event("input"));
    }
  }
} catch { /* Use the form defaults when local storage is unavailable. */ }

function reportPower(workerQuota?: number) {
  const snapshots = [...jobs.values()].flatMap(job => job.latest ? [job.latest] : []);
  const meters = snapshots.flatMap(snapshot => snapshot.steering ? [snapshot.steering] : []);
  const power = meters[0];
  if (!power) {
    if (!jobs.size) {
      for (const field of manual.querySelectorAll<HTMLOutputElement>("[data-power-auto]")) field.value = "—";
      automaticFields.rate.value = "Без лимита";
      powerReading.textContent = "Нет активных расчётов.";
      memoryReading.textContent = "Замеры памяти процессов появятся при расчёте CSV.";
      showPowerRanges();
    }
    return;
  }
  const speed = snapshots.reduce((sum, snapshot) => sum + snapshot.rowsPerSecond, 0);
  const totalWorkers = meters.reduce((sum, meter) => sum + meter.workers, 0);
  const quota = workerQuota ?? snapshots[0]?.workerQuota ?? totalWorkers;
  const totalBudget = meters.reduce((sum, meter) => sum + meter.budgetMiB, 0);
  const bufferBudget = meters.reduce((sum, meter) => sum + (meter.bufferMiB ?? meter.budgetMiB / 4), 0);
  const maxPart = Math.max(power.partRows, ...meters.map(meter => meter.partRows));
  if (power.mode === "auto" && draftIsApplied() && power.simulated === Boolean(resources.cores)) {
    automaticFields.workers.value = number.format(quota);
    automaticFields.budget.value = number.format(totalBudget || power.budgetMiB);
    automaticFields.part.value = number.format(maxPart);
    automaticFields.rate.value = fallbackRate ? number.format(fallbackRate) + " строк/с" : "Без лимита";
  }
  const rate = number.format(Math.round(speed)) + " строк/с" + (jobs.size > 1 ? " суммарно" : "");
  const privateMemory = snapshots.flatMap(snapshot => snapshot.privateBytes ?? []);
  const peakMemory = Math.max(0, ...snapshots.map(snapshot => snapshot.peakWorkingSet ?? 0));
  memoryReading.textContent = privateMemory.length
    ? "Частная память процессов CSV: " + formatBytes(privateMemory.reduce((sum, bytes) => sum + bytes, 0))
      + " по замерам " + privateMemory.length + " из " + jobs.size + " расчётов. Пик в ОЗУ одного процесса: "
      + (peakMemory ? formatBytes(peakMemory) : "—") + "."
    : "Замеры памяти процессов CSV пока недоступны.";
  const states: Record<string, string> = { paused: "Пауза", "ram-brake": "Защита ОЗУ",
    "cpu-brake": "Защита ЦП", "memory-headroom": "Ожидание свободной ОЗУ", recovering: "Восстановление", "auto-reducing": "Снижение темпа",
    "telemetry-unavailable": "Щадящий режим", manual: "Ручной", auto: "Авто", merge: "Объединение таблиц",
    "merge-csv": "Объединение · прямое чтение CSV", memory: "Ожидание свободной ОЗУ" };
  const recentPortion = jobs.size === 1 && power.reason === "merge-csv" && power.batchRows
    ? " · последняя порция " + number.format(power.batchRows) + " строк" : "";
  powerReading.textContent = (power.simulated ? "Симуляция" : "Реальное устройство") + " · "
    + (states[power.reason] ?? power.reason) + " · ЦП " + (power.cpu?.toFixed(1) ?? "—")
    + "% · ОЗУ " + (power.ram ?? "—") + "% · квота " + number.format(quota)
    + " · активных расчётов " + jobs.size + " · рабочих слотов " + totalWorkers + " · "
    + number.format(totalBudget) + " МиБ бюджет · до " + number.format(bufferBudget) + " МиБ на пакеты · до "
    + number.format(maxPart) + " строк/порцию" + recentPortion + " · " + rate;
}

function release(card: string, job: Job) {
  if (jobs.get(card) !== job) return;
  jobs.delete(card);
  const stop = () => {
    if (job.requested()) return post("cancel", { id: job.id, scan: job.scan }, true)
      .catch(error => reportIssue("SIFT_NATIVE_CANCEL", "Остановка расчёта", error, "warn", false));
  };
  const request = job.start.then(stop, stop);
  closing.add(request);
  retiring.set(card, request);
  void request.finally(() => {
    closing.delete(request);
    if (retiring.get(card) === request) retiring.delete(card);
  });
  syncButtons();
  reportPower();
}

function connect(id: string) {
  if (stream && sessionId === id) return;
  stream?.close();
  sessionId = id;
  try { paused = localStorage.getItem(pauseKey) === id; }
  catch { paused = false; }
  const events = new EventSource(base + "/events?id=" + encodeURIComponent(id));
  stream = events;
  events.addEventListener("diagnostic", event => {
    if (events !== stream) return;
    const issue = JSON.parse(event.data);
    if ([...jobs.values()].some(job => issue.scans.includes(job.scan))) {
      reportIssue(issue.code, issue.operation, new SiftError(issue), "warn");
    }
  });
  events.addEventListener("power-fallback", event => {
    if (events !== stream) return;
    const fallback = JSON.parse(event.data) as PowerFallback;
    if (fallback.id === lastFallbackId) return;
    lastFallbackId = fallback.id;
    fallbackRate = fallback.rate;
    resources = { ...resources, mode: "auto" };
    modeInput.value = "auto";
    showManual();
    showPowerRanges();
    powerLabel.textContent = "Авто";
    powerStatus.textContent = "Предохранитель ЦП · квота " + fallback.workers;
    try {
      const saved = JSON.parse(localStorage.getItem(powerKey) ?? "{}");
      localStorage.setItem(powerKey, JSON.stringify({ ...saved, mode: "auto" }));
    } catch { /* The current workspace is already in automatic mode. */ }
    const seconds = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(fallback.durationMs / 1000);
    const cpuSource = fallback.source === "profile" ? "Заданная нагрузка ЦП в профиле" : "Нагрузка ЦП Windows";
    const quotaChange = fallback.beforeWorkers === fallback.workers
      ? "сохранил минимальную квоту в 1 поток"
      : "снизил квоту агрегации с " + fallback.beforeWorkers + " до " + fallback.workers;
    document.getElementById("native-power-fallback-message")!.textContent = cpuSource
      + " держалась на уровне 97% и выше " + seconds + " с. SIFT включил авторежим, "
      + quotaChange + " и добавил паузы между пакетами. Расчёты продолжаются с текущего места.";
    if (!fallbackDialog.open) fallbackDialog.showModal();
  });
  events.onmessage = event => {
    const message = JSON.parse(event.data) as Message & { scan: string };
    for (const [card, job] of jobs) {
      if (job.scan !== message.scan) continue;
      try {
        if (message.type === "error") {
          job.fail(message);
          break;
        }
        job.update(message);
        if (message.type === "snapshot") job.latest = message;
        const done = message.type === "cancelled"
          || (message.type === "snapshot" && message.done);
        if (done) release(card, job);
        if (message.type === "snapshot" && !done) reportPower(message.workerQuota);
      } catch (error) {
        reportIssue("SIFT_CHART_RENDER", "Обновление диаграммы", error);
        job.fail({ type: "error", code: "SIFT_CHART_RENDER", message: (error as Error).message });
      }
      break;
    }
  };
  events.onerror = () => {
    if (events !== stream) return;
    if (events.readyState !== EventSource.CLOSED) {
      reportIssue("SIFT_NATIVE_EVENTS", "Связь с ядром", "Соединение прервалось. Браузер подключается снова.", "warn");
      return;
    }
    stream = undefined;
    for (const job of [...jobs.values()]) {
      job.fail({ type: "error", code: "SIFT_NATIVE_EVENTS", message: "Не удалось восстановить связь с ядром. Откройте исходные данные заново." });
    }
  };
}

export function scheduleNative(
  card: string, id: string, args: ChartRequest, update: Job["update"], restart = false, merged = false,
) {
  cancelNativeCard(card);
  connect(id);
  const maxRestarts = 2;
  function launch(attempt = 0, latest?: NativeSnapshot) {
    const scan = crypto.randomUUID();
    let requested = false;
    const start = (retiring.get(card) ?? Promise.resolve()).then(async () => {
      if (attempt) await new Promise(resolve => window.setTimeout(resolve, attempt * 1000));
      if (jobs.get(card)?.scan !== scan) throw new Error("Расчёт заменён.");
      requested = true;
      return post("start", { id, scan, card, paused, restart: attempt === 0 && restart, ...args, ...resources });
    });
    const job: Job = { id, scan, update, start, latest, requested: () => requested, fail(message) {
      if (jobs.get(card) !== job) return;
      if (merged && message.retryable && attempt < maxRestarts) {
        const text = message.message + " Продолжаем с контрольной точки (" + (attempt + 1) + " из " + maxRestarts + ").";
        update({ type: "recovering", message: text });
        reportIssue("SIFT_NATIVE_RETRY", "Восстановление расчёта", new SiftError({
          code: message.code ?? "SIFT_NATIVE_RETRY", message: text, reference: message.reference,
        }), "warn");
        release(card, job);
        launch(attempt + 1, job.latest);
      } else {
        update(message);
        release(card, job);
      }
    } };
    jobs.set(card, job);
    syncButtons();
    void start.catch(error => {
      const issue = error instanceof SiftError ? error.issue : { message: (error as Error).message };
      const retryable = error instanceof SiftError &&
        (error.issue.code === "SIFT_HTTP_JSON" || error.status === 0 || [502, 503, 504].includes(error.status));
      job.fail({ type: "error", ...issue, retryable });
    });
  }
  launch();
}

export function cancelNativeCard(card: string) {
  const job = jobs.get(card);
  if (job) release(card, job);
}

export function stopNative() {
  for (const [card, job] of jobs) {
    job.update({ type: "cancelled" });
    release(card, job);
  }
  stream?.close();
  stream = undefined;
  sessionId = undefined;
  fallbackRate = 0;
  paused = false;
  syncButtons();
}

export function showNativeToolbar(enabled: boolean) {
  document.getElementById("native-work-controls")!.hidden = !enabled;
  syncButtons();
}

pauseButton.addEventListener("click", async () => {
  if (!jobs.size || !sessionId || changingPause) return;
  const id = sessionId;
  changingPause = true;
  syncButtons();
  try {
    const next = !paused;
    await applyControl(next ? "pause" : "resume");
    setPaused(id, next);
  } catch (error) {
    powerStatus.textContent = (error as Error).message;
    reportIssue("SIFT_NATIVE_PAUSE", "Пауза или возобновление расчёта", error);
  } finally {
    changingPause = false;
    syncButtons();
  }
});
// The server can save a running scan after the tab disconnects.
function disconnectNativeEvents() {
  const previous = stream;
  stream = undefined;
  previous?.close();
}
window.addEventListener("beforeunload", disconnectNativeEvents);
window.addEventListener("pagehide", disconnectNativeEvents);


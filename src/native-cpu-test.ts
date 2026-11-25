import { percent } from "./lib/system-monitor.js";

const start = document.getElementById("native-stress-start") as HTMLButtonElement;
const stop = document.getElementById("native-stress-stop") as HTMLButtonElement;
const maximum = document.getElementById("native-stress-max") as HTMLButtonElement;
const count = document.getElementById("native-stress-workers") as HTMLInputElement;
const duty = document.getElementById("native-stress-duty") as HTMLInputElement;
const duration = document.getElementById("native-stress-duration") as HTMLInputElement;
const progress = document.getElementById("native-stress-time") as HTMLProgressElement;
const status = document.getElementById("native-stress-status")!;
const reading = document.getElementById("native-stress-reading")!;
const limit = document.getElementById("native-stress-limit")!;
const controls = [count, duty, duration];
const workers: Worker[] = [];
let end = 0;
let countdown: number | undefined;
let current: number | null = null;
let before: number | null = null;
let peak: number | null = null;
let ran = false;

function showReading() {
  reading.textContent = "ЦП сейчас " + percent(current)
    + (ran ? " · до запуска " + percent(before) + " · пик за время теста " + percent(peak) : "");
}

export function updateCpuTest(load: number | null, available: number | null) {
  const capacity = Math.max(1, available ?? navigator.hardwareConcurrency ?? 1);
  if (!workers.length) {
    count.max = String(capacity);
    if (count.valueAsNumber > capacity) count.value = count.max;
    limit.textContent = "Доступно до " + capacity;
  }
  current = load;
  if (workers.length && load !== null) peak = Math.max(peak ?? 0, load);
  showReading();
}
updateCpuTest(null, null);

function setRunning(running: boolean) {
  start.disabled = maximum.disabled = running;
  stop.disabled = !running;
  for (const control of controls) control.disabled = running;
}

function finish(message: string) {
  if (!workers.length) return;
  for (const worker of workers.splice(0)) worker.terminate();
  window.clearInterval(countdown);
  progress.hidden = true;
  setRunning(false);
  status.textContent = message;
}

function tick() {
  const remaining = Math.max(0, end - Date.now());
  if (!remaining) {
    finish("Нагрузка снята автоматически.");
    return;
  }
  progress.value = progress.max - remaining / 1000;
  const message = "Работают потоки нагрузки: " + workers.length + " · осталось " + Math.ceil(remaining / 1000) + " с";
  if (status.textContent !== message) status.textContent = message;
}

maximum.addEventListener("click", () => {
  count.value = count.max;
  duty.value = "100";
  duration.value = "15";
});

start.addEventListener("click", () => {
  if (workers.length || controls.some(control => !control.reportValidity())) return;
  before = current;
  peak = null;
  ran = true;
  const seconds = duration.valueAsNumber;
  try {
    for (let index = 0; index < count.valueAsNumber; index++) {
      const worker = new Worker(new URL("./native-cpu-test.worker.ts", import.meta.url), { type: "module" });
      worker.onerror = () => finish("Не удалось запустить тест ЦП.");
      workers.push(worker);
    }
    end = Date.now() + seconds * 1000;
    for (const worker of workers) worker.postMessage({ duty: duty.valueAsNumber, deadline: end });
  } catch {
    finish("Не удалось запустить тест ЦП.");
    status.textContent = "Не удалось запустить тест ЦП.";
    return;
  }
  setRunning(true);
  progress.max = seconds;
  progress.value = 0;
  progress.hidden = false;
  countdown = window.setInterval(tick, 250);
  tick();
  showReading();
});

stop.addEventListener("click", () => finish("Нагрузка снята."));
window.addEventListener("pagehide", () => finish("Нагрузка снята."));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) finish("Нагрузка снята при уходе со вкладки.");
});

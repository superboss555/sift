import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, unlinkSync, type Stats } from "node:fs";
import { pipeline } from "node:stream/promises";
import { mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import type { Plugin } from "vite";
import { cpuProtectionMs, estimateRowBytes, minBudgetMiB, powerProfile, powerTargets, rowsPerPortion,
  type PowerFallback, type PowerSettings } from "./native-power.js";
import { readSystemSnapshot } from "./system-monitor.js";
import { BROWSER_CSV_MAX_BYTES, LARGE_CSV_BROWSER_MESSAGE, MAX_NATIVE_SCANS } from "../src/lib/csv-limits.js";
import { memoryLoad } from "../src/lib/system-monitor.js";
import type { MergeProgress } from "../src/lib/merge-plan.js";
import { headerKey } from "../src/lib/prepare-data.js";
import { checkMergeFile } from "./merge-input.js";
import { validateMergePlan } from "./merge-plan.js";
import { deliverMergedRows, describeMerge, exportMergedRows, loadMerge, mergePreview, saveMerge, type SavedMerge } from "./merge-workspace.js";
import { previewWorkbook, profileWorkbook } from "./workbook-preview.js";

const execute = promisify(execFile);
const allowedHosts = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const delimiters = new Set(["auto", ",", ";", "tab", "|"]);

interface Scan {
  id: string;
  child: ReturnType<typeof spawn>;
  latest: string;
  done: boolean;
  closed: boolean;
  session: Session;
  card?: string;
  control?: string;
  settingsCommand?: string;
  batch?: MergeBatch;
}
interface MergeBatch {
  id: string;
  scans: Set<Scan>;
  controller: AbortController;
  started: boolean;
  progress?: MergeProgress;
  timer?: ReturnType<typeof setTimeout>;
}
interface Workspace {
  id: string;
  path: string;
  delimiter: string;
  header: string;
  fingerprint: string;
}
interface ImportFile {
  id: string;
  path: string;
  fingerprint: string;
  fileBytes: number;
  fileKey: string;
}
interface Session extends Workspace {
  width: number;
  csv: boolean;
  scans: Map<string, Scan>;
  clients: Map<ServerResponse, Map<string, string>>;
  paused: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
  resources?: PowerSettings;
  rowBytes?: number;
  workerQuota?: number;
  overloadSince?: number;
  fallback?: PowerFallback;
  merge?: SavedMerge;
  batches?: Set<MergeBatch>;
  mergeLimit?: { budget: number; rate: number; pauseMs: number; waiting: boolean; part: number; cpu: number; ram: number };
}
function json(res: ServerResponse, code: number, value: object) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}
class InputError extends Error {}

function importFileKey(path: string, info: Stats) {
  const identity = info.ino > 0 && Number.isSafeInteger(info.ino)
    ? `inode:${info.dev}:${info.ino}`
    : "path:" + (process.platform === "win32" ? path.toLowerCase() : path);
  return createHash("sha256").update(identity).digest("hex");
}

function fileFingerprint(file: Stats) {
  return [file.dev, file.ino, file.size, file.mtimeMs].join(":");
}

async function fileVersion(path: string) {
  return fileFingerprint(await stat(path));
}

async function readBody(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown>> {
  if (req.headers["content-type"] !== "application/json") throw new InputError("Ожидается JSON.");
  const size = Number(req.headers["content-length"]);
  if (!Number.isInteger(size) || size < 2 || size > limit) throw new InputError("Некорректный размер запроса.");
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of req) {
    received += chunk.length;
    if (received > limit) throw new InputError("Некорректный размер запроса.");
    chunks.push(chunk);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks, received).toString("utf8")); } catch { throw new InputError("Некорректный JSON."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InputError("Некорректные параметры.");
  return value as Record<string, unknown>;
}

function sendLatest(scan: Scan, res: ServerResponse) {
  const sent = scan.session.clients.get(res);
  if (!sent || res.writableNeedDrain || res.writableEnded || sent.get(scan.id) === scan.latest) return;
  sent.set(scan.id, scan.latest);
  res.write("data: " + scan.latest + "\n\n");
}

function sendPowerFallback(session: Session, res: ServerResponse) {
  const sent = session.clients.get(res);
  if (!session.fallback || !sent || res.writableNeedDrain || res.writableEnded) return;
  const message = JSON.stringify(session.fallback);
  if (sent.get("power-fallback") === message) return;
  sent.set("power-fallback", message);
  res.write("event: power-fallback\ndata: " + message + "\n\n");
}

function publish(scan: Scan, data: object, done: boolean) {
  scan.latest = JSON.stringify({ ...data, scan: scan.id, workerQuota: scan.session.workerQuota });
  scan.done = done;
  for (const res of scan.session.clients.keys()) sendLatest(scan, res);
  if (done) redistribute(scan.session);
}

function errorMessage(error: unknown) {
  const reported = (error as { stderr?: string })?.stderr;
  if (reported) {
    try { return String(JSON.parse(reported).message); } catch { /* use generic error */ }
  }
  if ((error as { code?: string })?.code === "ENOENT") {
    return "Ядро не собрано. В папке SIFT выполните npm run native:build.";
  }
  return "Не удалось выполнить операцию ядра.";
}

function mergeError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return /^[А-ЯЁ«]/u.test(message) ? message : errorMessage(error);
}

function powerSettings(data: Record<string, unknown>): PowerSettings {
  const { mode, workers, budget, part = 1024, rate = 0, cores = 0, memory = 4, cpu = 0, ram = 0,
    cpuProtection = true } = data;
  const integer = (value: unknown, min: number, max: number) =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
  if ((mode !== "auto" && mode !== "manual") || !integer(workers, 1, Number.MAX_SAFE_INTEGER)
      || !integer(budget, minBudgetMiB, Number.MAX_SAFE_INTEGER) || !integer(part, 1, Number.MAX_SAFE_INTEGER)
      || (rate !== 0 && !integer(rate, 100, Number.MAX_SAFE_INTEGER))
      || !integer(cores, 0, 64) || !integer(memory, 2, 64) || !integer(cpu, 0, 100) || !integer(ram, 0, 100)
      || typeof cpuProtection !== "boolean") {
    throw new InputError("Проверьте настройки мощности и симуляции.");
  }
  return { mode, workers: Number(workers), budget: Number(budget), part: Number(part), rate: Number(rate),
    cores: Number(cores), memory: Number(memory), cpu: Number(cpu), ram: Number(ram), cpuProtection };
}


async function pickCsv(executable: string, signal: AbortSignal): Promise<string> {
  const result = await execute(executable, ["pick"], {
    windowsHide: true, maxBuffer: 128 * 1024, timeout: 300_000, signal,
  });
  return JSON.parse(result.stdout).path;
}

function redistribute(session: Session) {
  let resources = session.resources;
  const scans = [...session.scans.values()].filter(scan => !scan.done);
  if (!resources || !scans.length) {
    session.overloadSince = undefined;
    return;
  }
  const rowBytes = session.rowBytes ?? estimateRowBytes([]);
  const sample = readSystemSnapshot();
  const profile = powerProfile(sample, resources, rowBytes, session.path);
  const cpu = Math.max(sample.cpu.load ?? -1, resources.cores ? resources.cpu : -1);
  if (session.paused || session.fallback || !resources.cpuProtection || cpu < powerTargets.manual) {
    session.overloadSince = undefined;
  } else {
    const now = performance.now();
    session.overloadSince ??= now;
    const durationMs = Math.floor(now - session.overloadSince);
    if (durationMs >= cpuProtectionMs) {
      const beforeWorkers = Math.min(profile.hardware.threads, profile[resources.mode].workers,
        resources.mode === "manual" ? resources.workers : Infinity);
      session.fallback = {
        id: randomUUID(), durationMs, beforeWorkers, workers: Math.max(1, Math.floor(beforeWorkers / 2)),
        source: resources.cores && resources.cpu >= powerTargets.manual ? "profile" : "system",
        rate: resources.mode === "manual" ? Math.floor(resources.rate / 2) : 0,
      };
      resources = session.resources = { ...resources, mode: "auto" };
    }
  }
  const limits = profile[resources.mode];
  const automatic = resources.mode === "auto";
  const workersTotal = Math.min(profile.hardware.threads, limits.workers,
    session.fallback?.workers ?? (automatic ? limits.workers : resources.workers));
  session.workerQuota = workersTotal;
  const permittedMiB = automatic ? limits.budget : Math.min(resources.budget, limits.budget);
  const budgetTotal = Math.min(permittedMiB, limits.availableMiB) * 1024;
  const requestedPart = automatic ? limits.part : Math.min(resources.part, limits.part);
  const rateTotal = session.fallback?.rate ?? (automatic ? 0 : resources.rate);
  const diskDelay = Math.round(Math.max(0, (profile.disk?.active ?? 0) / limits.target - 1) * 1000);
  const cpuTenths = sample.cpu.load === null ? -1 : Math.round(sample.cpu.load * 10);
  if (session.merge) {
    const ram = Math.max(memoryLoad(sample) ?? 0, resources.cores ? resources.ram : 0);
    session.mergeLimit = {
      budget: Math.floor(budgetTotal * 1024),
      rate: rateTotal,
      pauseMs: Math.max(diskDelay, Math.round(Math.max(0, cpu - limits.target) * 4), Math.ceil(scans.length / workersTotal) - 1),
      waiting: budgetTotal <= 0 || ram >= 97,
      part: requestedPart,
      cpu, ram,
    };
    for (const res of session.clients.keys()) sendPowerFallback(session, res);
    return;
  }
  const requestedWorkers = automatic ? limits.workers : Math.min(resources.workers, limits.workers);
  const command = [resources.mode, requestedWorkers, permittedMiB, requestedPart, automatic ? 0 : rateTotal,
    resources.cores, resources.memory, resources.cpu, resources.ram].join(" ");
  for (const [i, scan] of scans.entries()) {
    const pipe = scan.child.stdin;
    if (!pipe?.writable) continue;
    const portion = (total: number) => Math.floor(total / scans.length) + Number(i < total % scans.length);
    const workers = Math.max(1, portion(workersTotal));
    const budget = portion(budgetTotal);
    const groups = Math.ceil(scans.length / workersTotal);
    const delay = groups * (session.fallback ? 2 : 1) - 1;
    const rate = rateTotal ? Math.max(1, portion(rateTotal)) : 0;
    const part = Math.min(requestedPart, rowsPerPortion(budget, workers, rowBytes));
    const control = "share " + [workers, budget, delay, rate, part, diskDelay, cpuTenths].join(" ") + "\n"
      + (session.paused ? "pause\n" : "resume\n");
    if (scan.control === control && scan.settingsCommand === command) continue;
    const settingsChanged = scan.settingsCommand !== command;
    scan.control = control;
    scan.settingsCommand = command;
    pipe.write((settingsChanged ? command + "\n" : "") + control);
  }
  for (const res of session.clients.keys()) sendPowerFallback(session, res);
}

const chartKinds = new Set(["buckets", "grouped", "box", "pie-count", "pie-sum", "pie-compare", "ranking", "summary"]);

function chartArgument(value: unknown, width: number) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") throw new InputError("Некорректные настройки диаграммы.");
  const { kind, first, second, ranges = [] } = value as Record<string, unknown>;
  const column = (i: unknown, min: number) => typeof i === "number" && Number.isInteger(i) && i >= min && i < width;
  const bucketed = kind === "buckets" || kind === "grouped";
  const secondRequired = kind === "grouped" || kind === "pie-compare" || kind === "pie-sum";
  if (typeof kind !== "string" || !chartKinds.has(kind) || !column(first, 0) || !column(second, secondRequired ? 0 : -1)
    || !Array.isArray(ranges) || bucketed !== (ranges.length > 0) || ranges.length > 64
    || !ranges.every(range => Array.isArray(range) && range.length === 3
      && Number.isInteger(range[0]) && range[0] >= -1 && range[0] <= 6 && range.slice(1).every(Number.isFinite))) {
    throw new InputError("Некорректные настройки диаграммы.");
  }
  return [kind, first, second, ranges.length, ...ranges.flat()].join(" ");
}

const scanId = /^[0-9a-f-]{36}$/i;
const cardId = /^viz-card-\d{1,12}$/;
export const nativeWorkspaceDir = "node_modules/.cache/sift-native/workspace";
export const isNativeWorkspacePath = (root: string, path: string) => {
  const workspace = resolve(root, nativeWorkspaceDir).toLowerCase();
  const target = resolve(path).toLowerCase();
  return target === workspace || target.startsWith(workspace + sep) ||
    target.split(sep).some(part => /^sift-(merge|xlsx)-[a-z0-9]{6}$/i.test(part));
};

export function nativeStream(selectCsv = pickCsv, storageDir = nativeWorkspaceDir): Plugin {
  return {
    name: "sift-native-stream",
    apply: "serve",
    configureServer(server) {
      const executable = join(server.config.root, "node_modules", ".cache", "sift-native", "Release",
        process.platform === "win32" ? "sift-native.exe" : "sift-native");
      const workspaceDir = resolve(server.config.root, storageDir);
      const workspaceFile = join(workspaceDir, "current.json");
      const mergeFile = join(workspaceDir, "merge.json");
      const defaultMergeDirectory = join(workspaceDir, "merge-work");
      let selected: Session | undefined;
      let chooserOpen = false;
      const importFiles = new Map<string, ImportFile>();
      const workDirectories = new Map<string, string>();
      const pendingPreviews = new Map<string, { controller: AbortController; progress?: MergeProgress; saved?: SavedMerge }>();

      async function projectPath(path: unknown) {
        if (typeof path !== "string" || isAbsolute(path)) throw new InputError("Ожидается путь в проекте.");
        const root = await realpath(server.config.root);
        const actual = await realpath(resolve(root, path)).catch(() => { throw new InputError("Файл в проекте не найден."); });
        const local = relative(root, actual);
        if (!local || local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) {
          throw new InputError("Файл должен находиться внутри проекта.");
        }
        return actual;
      }

      async function registerImport(path: string) {
        const actual = await realpath(path);
        if (isNativeWorkspacePath(server.config.root, actual)) throw new InputError("Служебная папка SIFT.");
        const extension = extname(actual).toLowerCase();
        if (![".csv", ".xlsx", ".xls"].includes(extension)) throw new InputError("Выберите CSV, XLSX или XLS.");
        const info = await stat(actual);
        if (!info.isFile()) throw new InputError("Выберите файл.");
        const fingerprint = fileFingerprint(info);
        const fileKey = importFileKey(actual, info);
        const existing = [...importFiles.values()].find(file => file.path === actual && file.fingerprint === fingerprint);
        const entry = existing ?? { id: randomUUID(), path: actual, fingerprint, fileBytes: info.size, fileKey };
        importFiles.set(entry.id, entry);
        return { id: entry.id, name: basename(actual), fileBytes: info.size, fileKey };
      }

      async function checkedImport(id: unknown) {
        let file = typeof id === "string" ? importFiles.get(id) : undefined;
        if (!file && selected?.csv && selected.id === id) {
          const { path, fingerprint, id: selectedId } = selected;
          const info = await stat(path).catch(() => undefined);
          if (info) {
            file = { id: selectedId, path, fingerprint, fileBytes: info.size, fileKey: importFileKey(path, info) };
            importFiles.set(file.id, file);
          }
        }
        if (!file) throw new InputError("Источник недоступен. Выберите файл заново.");
        if (file.fingerprint !== await fileVersion(file.path).catch(() => "")) {
          throw new InputError("Исходный файл изменился или был перемещён. Выберите его заново.");
        }
        return file;
      }

      async function activateMerge(saved: SavedMerge) {
        for (const file of saved.files) await checkMergeFile(file);
        const view = describeMerge(saved);
        closeSession();
        if (saved.plan.directory) workDirectories.set(saved.plan.directory, saved.directory);
        for (const file of saved.files) {
          const info = await stat(file.path);
          importFiles.set(file.id, { ...file, fileKey: importFileKey(file.path, info) });
        }
        selected = {
          id: saved.id, path: saved.files[0].path, delimiter: ",", header: "0", fingerprint: saved.id,
          merge: saved, batches: new Set(), csv: true, width: saved.plan.columns.length,
          rowBytes: estimateRowBytes(view.rows), scans: new Map(), clients: new Map(), paused: false,
        };
        return view;
      }

      function batchProgress(scan: Scan, progress: MergeProgress) {
        const done = progress.stage === "charts" && scan.done;
        return {
          type: "snapshot", bytes: progress.bytes, fileBytes: done ? progress.bytes : 0,
          rows: 0, invalidWidth: 0, rowsPerSecond: 0, done, mergeProgress: progress, steering: mergeSteering(scan),
        };
      }

      function mergeSteering(scan: Scan) {
        const session = scan.session;
        const limit = session.mergeLimit;
        const settings = session.resources;
        if (!limit || !settings) return;
        const cards = [...session.scans.values()].filter(item => !item.done).length;
        const budgetMiB = Math.floor(limit.budget / Math.max(1, cards) / (1024 ** 2));
        return { mode: settings.mode, workers: 1, budgetMiB, bufferMiB: budgetMiB,
          reason: session.paused ? "paused" : limit.waiting ? "memory" : "merge",
          partRows: limit.part, batchRows: 0, parts: 0, rateLimit: limit.rate,
          simulated: Boolean(settings.cores), cpu: limit.cpu < 0 ? null : limit.cpu, ram: Math.round(limit.ram),
        };
      }

      async function runBatch(session: Session, batch: MergeBatch) {
        batch.started = true;
        const outputs = new Set([...batch.scans].flatMap(scan => scan.child.stdin ? [scan.child.stdin] : []));
        const signal = batch.controller.signal;
        const saved = session.merge!;
        const begin = performance.now();
        let lastRows = 0, lastAt = begin, lastPublished = 0;
        const control = async (progress: MergeProgress) => {
          const changed = batch.progress?.stage !== progress.stage;
          batch.progress = { ...progress, batch: batch.id, charts: batch.scans.size };
          if (progress.stage !== "charts" && (changed || performance.now() - lastPublished >= 200)) {
            lastPublished = performance.now();
            for (const scan of batch.scans) if (!scan.done) publish(scan, batchProgress(scan, batch.progress), false);
          }
          while (session.paused || session.mergeLimit?.waiting) await wait(100, undefined, { signal });
          const limit = session.mergeLimit;
          const now = performance.now();
          const done = Math.max(progress.rows, progress.inputRows ?? 0);
          const rows = done - lastRows;
          lastRows = done;
          const rate = limit?.rate ? limit.rate / Math.max(1, session.batches!.size) : 0;
          const delay = Math.max(limit?.pauseMs ?? 0, rate ? rows * 1000 / rate - (now - lastAt) : 0);
          if (delay > 0) await wait(delay, undefined, { signal });
          lastAt = performance.now();
        };
        try {
          const sampling = session.mergeLimit?.budget ?? 16 * 1024 ** 2;
          await deliverMergedRows(saved, {
            directory: saved.directory, executable, signal, control, portionRows: () => session.mergeLimit?.part ?? 2048,
            memoryBytes: Math.max(16 * 1024 ** 2, Math.floor(sampling / Math.max(1, session.batches!.size))),
          }, outputs);
        } catch (error) {
          if (signal.aborted) return;
          for (const scan of batch.scans) {
            if (!scan.done) publish(scan, { type: "error", message: mergeError(error) }, true);
            scan.child.kill();
          }
        } finally {
          session.batches!.delete(batch);
        }
      }

      function removeFromBatch(scan: Scan) {
        const batch = scan.batch;
        if (!batch) return;
        batch.scans.delete(scan);
        if (!batch.scans.size) {
          clearTimeout(batch.timer);
          batch.controller.abort();
          scan.session.batches?.delete(batch);
        }
      }

      function launch(session: Session, id: string, args: string[], card?: string, restart = false) {
        const checkpointPath = card && !session.merge ? join(workspaceDir, card + ".state") : undefined;
        if (restart && checkpointPath) {
          try {
            unlinkSync(checkpointPath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
              throw new InputError("Не удалось сбросить сохранённый расчёт.");
            }
          }
        }
        const checkpoint = checkpointPath ? [
          "--checkpoint", checkpointPath,
          createHash("sha256").update(JSON.stringify([session.id, session.fingerprint, session.delimiter, session.header, args])).digest("hex"),
        ] : [];
        const command = session.merge ? ["scan-rows", String(session.width), ",", "0", ...args] :
          ["scan", session.path, session.delimiter, session.header, ...args, "controlled", ...checkpoint];
        const child = spawn(executable, command,
          { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        const scan: Scan = {
          id, child, session, card, latest: JSON.stringify({ type: "starting", scan: id }), done: false, closed: false,
        };
        session.scans.set(id, scan);
        if (session.batches) {
          let batch = [...session.batches].find(item => !item.started);
          if (!batch) {
            batch = { id: randomUUID(), scans: new Set(), controller: new AbortController(), started: false };
            const current = batch;
            batch.timer = setTimeout(() => void runBatch(session, current), 140);
            session.batches.add(batch);
          }
          scan.batch = batch;
          batch.scans.add(scan);
        }
        let stderr = "";
        child.stderr!.setEncoding("utf8").on("data", (part: string) => {
          if (stderr.length < 8192) stderr += part.slice(0, 8192 - stderr.length);
        });
        child.stdin?.on("error", () => {});
        redistribute(session);
        createInterface({ input: child.stdout! }).on("line", line => {
          if (scan.done) return;
          try {
            const data = JSON.parse(line);
            if (scan.batch?.progress) {
              const progress = scan.batch.progress;
              data.bytes = progress.bytes;
              data.fileBytes = data.done ? progress.bytes : 0;
              data.mergeProgress = progress;
              data.steering = mergeSteering(scan);
            }
            publish(scan, data, data.done === true);
          } catch {
            publish(scan, { type: "error", message: "Ядро вернуло повреждённый результат." }, true);
            child.kill();
          }
        });
        child.on("error", error => {
          if (!scan.done) publish(scan, { type: "error", message: errorMessage(error) }, true);
        });
        child.on("close", () => {
          scan.closed = true;
          if (!scan.done) publish(scan, { type: "error", message: errorMessage({ stderr }) }, true);
          removeFromBatch(scan);
        });
        return scan.id;
      }

      function closeSession() {
        clearTimeout(selected?.idleTimer);
        for (const batch of selected?.batches ?? []) {
          clearTimeout(batch.timer);
          batch.controller.abort();
        }
        for (const client of selected?.clients.keys() ?? []) client.end();
        for (const scan of selected?.scans.values() ?? []) if (!scan.closed) scan.child.kill();
      }
      const steering = setInterval(() => { if (selected) redistribute(selected); }, 750);
      steering.unref();
      const shutdown = () => {
        clearInterval(steering);
        for (const preview of pendingPreviews.values()) preview.controller.abort();
        closeSession();
      };
      server.httpServer?.once("close", shutdown);
      server.watcher.once("close", shutdown);
      server.middlewares.use("/api/native-stream", async (req, res) => {
        const host = req.headers.host ?? "";
        if (!allowedHosts.test(host) || !loopback.has(req.socket.remoteAddress ?? "")) {
          return json(res, 403, { message: "Ядро доступно только на этом компьютере." });
        }
        const origin = "http://" + host;
        if ((req.method === "POST" && req.headers.origin !== origin) ||
            (req.headers.origin && req.headers.origin !== origin) ||
            req.headers["sec-fetch-site"] === "cross-site") {
          return json(res, 403, { message: "Запрос должен исходить со страницы SIFT." });
        }
        const url = new URL(req.url ?? "/", origin);
        try {
          if (req.method === "POST" && url.pathname === "/power-profile") {
            const data = await readBody(req);
            const settings = powerSettings({ ...data, mode: "auto", workers: 1, budget: minBudgetMiB });
            return json(res, 200, powerProfile(readSystemSnapshot(), settings,
              selected?.rowBytes ?? estimateRowBytes([]), selected?.path));
          }

          if (req.method === "GET" && url.pathname === "/available") {
            const available = await stat(executable).then(file => file.isFile(), () => false);
            return json(res, 200, { available });
          }

          if (req.method === "POST" && url.pathname === "/import-picker") {
            await readBody(req);
            if (chooserOpen) return json(res, 409, { message: "Диалог выбора уже открыт." });
            chooserOpen = true;
            const chooser = new AbortController();
            res.once("close", () => { if (!res.writableEnded) chooser.abort(); });
            try {
              const answer = await execute(executable, ["pick-many"], {
                windowsHide: true, maxBuffer: 1024 ** 2, timeout: 300_000, signal: chooser.signal,
              });
              const { paths } = JSON.parse(answer.stdout) as { paths: string[] };
              const files = [];
              const errors = [];
              for (const path of paths) {
                try {
                  files.push(await registerImport(path));
                } catch (error) {
                  errors.push({ name: basename(path), message: error instanceof InputError ? error.message : "Файл недоступен." });
                }
              }
              return json(res, 200, { files, errors });
            } finally {
              chooserOpen = false;
            }
          }

          if (req.method === "POST" && url.pathname === "/import-project") {
            const data = await readBody(req);
            return json(res, 200, await registerImport(await projectPath(data.path)));
          }

          if (req.method === "POST" && url.pathname === "/import-preview") {
            const data = await readBody(req);
            const file = await checkedImport(data.id);
            if (extname(file.path).toLowerCase() !== ".csv" || typeof data.header !== "boolean"
                || typeof data.delimiter !== "string" || !delimiters.has(data.delimiter)) {
              throw new InputError("Проверьте настройки CSV.");
            }
            const inspected = await execute(executable, ["inspect", file.path, data.delimiter, data.header ? "1" : "0"],
              { windowsHide: true, maxBuffer: 16 * 1024 ** 2, timeout: 15_000 });
            await checkedImport(file.id);
            return json(res, 200, { ...JSON.parse(inspected.stdout), id: file.id, name: basename(file.path), fileKey: file.fileKey });
          }

          if (req.method === "POST" && url.pathname === "/merge-directory") {
            const data = await readBody(req);
            if (data.default === true) return json(res, 200, { name: "Служебная папка SIFT" });
            if (process.platform !== "win32") throw new InputError("Выбор папки доступен в системном диалоге Windows.");
            if (chooserOpen) return json(res, 409, { message: "Сначала закройте окно выбора файлов." });
            chooserOpen = true;
            const controller = new AbortController();
            res.once("close", () => { if (!res.writableEnded) controller.abort(); });
            try {
              const answer = await execute(executable, ["pick-folder"], {
                windowsHide: true, maxBuffer: 128 * 1024, timeout: 300_000, signal: controller.signal,
              });
              const path = JSON.parse(answer.stdout).path;
              if (!path) return json(res, 200, { cancelled: true });
              const directory = await realpath(path);
              if (!(await stat(directory)).isDirectory()) throw new InputError("Выберите папку.");
              const id = randomUUID();
              workDirectories.set(id, directory);
              return json(res, 200, { id, name: directory });
            } finally {
              chooserOpen = false;
            }
          }
          if (req.method === "POST" && url.pathname === "/import-workbook") {
            const data = await readBody(req);
            const file = await checkedImport(data.id);
            if (extname(file.path).toLowerCase() !== ".xlsx") throw new InputError("Для потокового просмотра выберите XLSX.");
            const controller = new AbortController();
            res.once("close", () => { if (!res.writableEnded) controller.abort(); });
            if (data.mode === "profile") return json(res, 200, await profileWorkbook(file.path, controller.signal));
            const directory = typeof data.directory === "string" ? workDirectories.get(data.directory) : defaultMergeDirectory;
            if (!directory) throw new InputError("Рабочая папка недоступна. Выберите её заново.");
            let explicit;
            if (data.mode === "range") {
              if (typeof data.sheet !== "string" || typeof data.range !== "string" ||
                  data.sheet.length > 255 || data.range.length > 32 ||
                  (data.headers !== undefined && typeof data.headers !== "boolean") ||
                  (data.drop !== undefined && typeof data.drop !== "boolean")) throw new InputError("Укажите лист и диапазон.");
              explicit = { sheet: data.sheet, range: data.range, options: {
                hasHeaders: data.headers as boolean | undefined, dropFirstRow: data.drop === true,
              } };
            } else if (data.mode !== "initial" && data.mode !== "full") throw new InputError("Некорректный режим просмотра XLSX.");
            const preview = await previewWorkbook(file.path, directory, controller.signal, data.mode === "full", explicit);
            await checkedImport(file.id);
            return json(res, 200, preview);
          }
          if (req.method === "POST" && url.pathname === "/merge-preview") {
            const data = await readBody(req, 4 * 1024 ** 2);
            if (typeof data.id !== "string" || !scanId.test(data.id)) throw new InputError("Некорректный запрос предпросмотра.");
            const id = data.id;
            if (pendingPreviews.has(id)) throw new InputError("Предпросмотр уже запущен.");
            let plan;
            try { plan = validateMergePlan(data.plan); }
            catch (error) { throw new InputError((error as Error).message); }
            const files = new Map<string, ImportFile>();
            for (const source of plan.sources) if (!files.has(source.file)) files.set(source.file, await checkedImport(source.file));
            const directory = plan.directory ? workDirectories.get(plan.directory) : defaultMergeDirectory;
            if (!directory) throw new InputError("Рабочая папка недоступна. Выберите её заново.");
            if (pendingPreviews.size >= 8) {
              for (const [key, entry] of pendingPreviews) if (entry.saved) pendingPreviews.delete(key);
            }
            if (pendingPreviews.size >= 8) throw new InputError("Слишком много активных предпросмотров.");
            const controller = new AbortController();
            const job: { controller: AbortController; progress?: MergeProgress; saved?: SavedMerge } = { controller };
            pendingPreviews.set(id, job);
            res.once("close", () => { if (!res.writableEnded) controller.abort(); });
            try {
              const preview = await mergePreview(plan, files, {
                directory, executable, signal: controller.signal, memoryBytes: 32 * 1024 ** 2,
                control: progress => { job.progress = progress; },
              });
              for (const file of files.values()) await checkMergeFile(file);
              job.saved = { id, name: "Итоговая таблица", plan, files: [...files.values()], directory, preview };
              return json(res, 200, preview);
            } finally {
              if (!job.saved) pendingPreviews.delete(id);
            }
          }
          if (req.method === "GET" && url.pathname === "/merge-progress") {
            const job = pendingPreviews.get(url.searchParams.get("id") ?? "");
            return json(res, 200, job?.progress ?? { stage: "reading", bytes: 0, rows: 0, workBytes: 0 });
          }
          if (req.method === "POST" && (url.pathname === "/merge-activate" || url.pathname === "/merge-restore")) {
            const data = await readBody(req);
            const restoring = url.pathname === "/merge-restore";
            if (typeof data.id !== "string" || !scanId.test(data.id)) throw new InputError("Некорректный идентификатор объединения.");
            if (!restoring && selected?.merge?.id === data.id) return json(res, 200, describeMerge(selected.merge));
            const saved = restoring ? await loadMerge(mergeFile, data.id) : pendingPreviews.get(data.id)?.saved;
            if (!saved) throw new InputError("Сначала соберите предпросмотр итоговой таблицы.");
            if (!saved.preview.rows.length) throw new InputError("В итоговой таблице нет строк для диаграмм.");
            for (const file of saved.files) await checkMergeFile(file);
            if (!restoring) {
              await mkdir(workspaceDir, { recursive: true });
              await saveMerge(mergeFile, saved);
              for (const entry of pendingPreviews.values()) if (!entry.saved) entry.controller.abort();
              pendingPreviews.clear();
            }
            return json(res, 200, await activateMerge(saved));
          }
          if (req.method === "POST" && url.pathname === "/merge-labels") {
            const data = await readBody(req, 1024 ** 2);
            const id = typeof data.id === "string" ? data.id : "";
            const active = selected?.merge?.id === id ? selected.merge : undefined;
            const saved = active ?? pendingPreviews.get(id)?.saved;
            const names = data.names;
            if (!saved || !Array.isArray(names) || names.length !== saved.plan.columns.length ||
                !names.every(name => typeof name === "string" && name.trim().length > 0 && name.length <= 32767) ||
                new Set(names.map(headerKey)).size !== names.length) throw new InputError("Проверьте итоговые названия полей.");
            const columns = saved.plan.columns.map((column, i) => ({ ...column, name: names[i].trim() }));
            if (active) await saveMerge(mergeFile, { ...saved, plan: { ...saved.plan, columns } });
            saved.plan.columns = columns;
            return json(res, 200, { ok: true });
          }
          if (req.method === "GET" && url.pathname === "/merge-export") {
            const id = url.searchParams.get("id") ?? "";
            const saved = pendingPreviews.get(id)?.saved ?? (selected?.merge?.id === id ? selected.merge : undefined);
            if (!saved) throw new InputError("Сначала соберите предпросмотр итоговой таблицы.");
            for (const file of saved.files) await checkMergeFile(file);
            const controller = new AbortController();
            res.once("close", () => { if (!res.writableEnded) controller.abort(); });
            res.setHeader("Content-Type", "text/csv; charset=utf-8");
            res.setHeader("Content-Disposition", 'attachment; filename="sift-merge.csv"');
            res.setHeader("Cache-Control", "no-store");
            try {
              await exportMergedRows(saved, { executable, directory: saved.directory, memoryBytes: 32 * 1024 ** 2,
                signal: controller.signal }, res);
            } catch (error) {
              if (!res.headersSent) {
                res.removeHeader("Content-Disposition");
                throw error;
              }
              res.destroy(error as Error);
            }
            return;
          }

          if (req.method === "GET" && url.pathname === "/import-read") {
            const file = await checkedImport(url.searchParams.get("id"));
            if (extname(file.path).toLowerCase() === ".csv" && file.fileBytes > BROWSER_CSV_MAX_BYTES) {
              return json(res, 413, { message: LARGE_CSV_BROWSER_MESSAGE });
            }
            if (extname(file.path).toLowerCase() === ".xlsx" && file.fileBytes > 64 * 1024 ** 2) {
              return json(res, 413, { message: "Большой XLSX доступен через просмотр листов и диапазонов." });
            }
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": file.fileBytes, "Cache-Control": "no-store" });
            await pipeline(createReadStream(file.path), res);
            return;
          }

          if (req.method === "GET" && url.pathname === "/file") {
            const session = selected;
            if (!session || session.merge || session.id !== url.searchParams.get("id")) {
              return json(res, 404, { message: "Файл не выбран." });
            }
            const info = await stat(session.path);
            if (session.fingerprint !== await fileVersion(session.path)) {
              return json(res, 409, { message: "Файл изменился. Выберите его заново." });
            }
            if (session.csv && info.size > BROWSER_CSV_MAX_BYTES) {
              return json(res, 413, { message: LARGE_CSV_BROWSER_MESSAGE });
            }
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": info.size, "Cache-Control": "no-store" });
            await pipeline(createReadStream(session.path), res);
            return;
          }

          if (req.method === "POST" && ["/pick", "/project", "/repreview", "/restore", "/activate-import"].includes(url.pathname)) {
            const data = await readBody(req);
            const restoring = url.pathname === "/restore";
            const delimiter = data.delimiter;
            if (typeof delimiter !== "string" || !delimiters.has(delimiter) || typeof data.header !== "boolean") {
              throw new InputError("Проверьте настройки CSV.");
            }
            if (chooserOpen || (!restoring && [...selected?.scans.values() ?? []].some(scan => !scan.done))) {
              return json(res, 409, { message: "Сначала завершите текущую операцию." });
            }
            chooserOpen = true;
            const chooser = new AbortController();
            res.once("close", () => { if (!res.writableEnded) chooser.abort(); });
            try {
              let path: string;
              let saved: Workspace | undefined;
              if (restoring) {
                if (typeof data.id !== "string" || !scanId.test(data.id)) throw new InputError("Сохранённый сеанс не найден.");
                try { saved = JSON.parse(await readFile(workspaceFile, "utf8")); }
                catch { throw new InputError("Сохранённый сеанс не найден. Откройте CSV заново."); }
                if (!saved || saved.id !== data.id || typeof saved.path !== "string"
                  || extname(saved.path).toLowerCase() !== ".csv" || !delimiters.has(saved.delimiter)
                  || (saved.header !== "0" && saved.header !== "1")) {
                  throw new InputError("Сохранённый сеанс не найден. Откройте CSV заново.");
                }
                path = saved.path;
                if (saved.fingerprint !== await fileVersion(path).catch(() => "")) {
                  throw new InputError("Исходный CSV изменён, перемещён или удалён. Откройте файл заново.");
                }
              } else if (url.pathname === "/project") {
                path = await projectPath(data.path);
              } else if (url.pathname === "/activate-import") {
                path = (await checkedImport(data.id)).path;
              } else if (url.pathname === "/repreview") {
                if (!selected?.csv || selected.id !== data.id) throw new InputError("Выберите CSV заново.");
                path = selected.path;
              } else {
                path = await selectCsv(executable, chooser.signal);
              }
              if (!path) return json(res, 200, { cancelled: true });
              if (isNativeWorkspacePath(server.config.root, await realpath(path))) throw new InputError("Служебная папка SIFT.");
              const extension = extname(path).toLowerCase();
              const csv = extension === ".csv";
              if (!csv && extension !== ".xlsx" && extension !== ".xls") throw new InputError("Выберите CSV, XLSX или XLS.");
              const fileInfo = await stat(path);
              if (!fileInfo.isFile()) throw new InputError("Выберите файл.");
              if (!csv) {
                closeSession();
                selected = { id: randomUUID(), path, delimiter, header: "", width: 0,
                  fingerprint: fileFingerprint(fileInfo), csv: false, scans: new Map(), clients: new Map(), paused: false };
                return json(res, 200, { id: selected.id, name: basename(path), workbook: true });
              }
              const header = saved?.header ?? (data.header ? "1" : "0");
              const fingerprint = fileFingerprint(fileInfo);
              const inspected = await execute(executable, ["inspect", path, saved?.delimiter ?? delimiter, header],
                { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 15_000, signal: chooser.signal });
              const preview = JSON.parse(inspected.stdout);
              if (fingerprint !== await fileVersion(path)) throw new InputError("CSV изменился. Выберите файл заново.");
              if (saved && fingerprint !== saved.fingerprint) throw new InputError("Исходный CSV изменился.");
              const closed = [...selected?.scans.values() ?? []].filter(scan => !scan.closed)
                .map(scan => once(scan.child, "close").catch(() => {}));
              closeSession();
              await Promise.all(closed);
              const workspace: Workspace = saved ?? {
                id: randomUUID(), path, delimiter: preview.delimiter === "\t" ? "tab" : preview.delimiter,
                header, fingerprint,
              };
              if (!saved) {
                await mkdir(workspaceDir, { recursive: true });
                const temporary = workspaceFile + ".tmp";
                await writeFile(temporary, JSON.stringify(workspace), { mode: 0o600 });
                await rename(temporary, workspaceFile);
                for (const file of await readdir(workspaceDir)) {
                  if (/^viz-card-\d+\.state(?:\.tmp)?$/.test(file)) {
                    await unlink(join(workspaceDir, file)).catch(() => {});
                  }
                }
              }
              selected = { ...workspace, width: preview.headers.length, csv: true,
                rowBytes: estimateRowBytes(preview.rows),
                scans: new Map(), clients: new Map(), paused: false };
              const fileKey = importFileKey(path, fileInfo);
              importFiles.set(selected.id, { id: selected.id, path, fingerprint, fileBytes: preview.fileBytes, fileKey });
              return json(res, 200, { ...preview, id: selected.id, name: basename(path), fileKey });
            } finally {
              chooserOpen = false;
            }
          }

          if (req.method === "GET" && url.pathname === "/events") {
            const session = selected;
            if (!session || session.id !== url.searchParams.get("id")) return json(res, 404, { message: "Файл не выбран." });
            if (session.clients.size >= 4) return json(res, 409, { message: "Слишком много подключений." });
            res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store" });
            res.flushHeaders();
            const send = () => {
              for (const scan of session.scans.values()) sendLatest(scan, res);
              sendPowerFallback(session, res);
            };
            res.on("drain", send);
            clearTimeout(session.idleTimer);
            res.on("close", () => {
              session.clients.delete(res);
              if (session !== selected || session.clients.size) return;
              session.idleTimer = setTimeout(() => {
                for (const scan of session.scans.values()) if (!scan.closed) scan.child.kill();
                session.scans.clear();
              }, 10_000);
              session.idleTimer.unref();
            });
            session.clients.set(res, new Map());
            send();
            return;
          }

          if (req.method === "POST" && url.pathname === "/control") {
            const data = await readBody(req);
            const session = selected;
            if (!session || session.id !== data.id) return json(res, 404, { message: "Файл не выбран." });
            const { action } = data;
            if (action === "pause" || action === "resume") session.paused = action === "pause";
            else if (action === "settings" || action === "profile-test") {
              const settings = powerSettings(data);
              if (action === "profile-test") {
                if (!settings.cores) throw new InputError("Выберите тестовый профиль.");
                if (![...session.scans.values()].some(scan => !scan.done)) {
                  return json(res, 409, { message: "Для испытания нужна незавершённая диаграмма CSV." });
                }
                session.paused = false;
              }
              session.resources = settings;
              session.overloadSince = undefined;
              session.fallback = undefined;
              for (const sent of session.clients.values()) sent.delete("power-fallback");
            }
            else throw new InputError("Некорректная команда управления.");
            redistribute(session);
            return json(res, 200, { ok: true });
          }


          if (req.method === "POST" && (url.pathname === "/start" || url.pathname === "/cancel")) {
            const data = await readBody(req);
            const session = selected;
            if (!session || session.id !== data.id) return json(res, 404, { message: "Файл не выбран." });
            if (typeof data.scan !== "string" || !scanId.test(data.scan)) throw new InputError("Некорректный идентификатор расчёта.");
            if (url.pathname === "/cancel") {
              const scan = session.scans.get(data.scan);
              session.scans.delete(data.scan);
              for (const sent of session.clients.values()) sent.delete(data.scan);
              if (scan && !scan.closed && !scan.done) {
                const closed = once(scan.child, "close").catch(() => {});
                publish(scan, { type: "cancelled" }, true);
                scan.child.kill();
                await closed;
              }
              return json(res, 200, { ok: true });
            }
            if (!session.csv) throw new InputError("Потоковое ядро принимает CSV.");
            const extra = chartArgument(data.extra, session.width);
            const { hist, min, max, bins, date, sum, period, scatterX = -1, scatterY = -1 } = data;
            const index = (value: unknown): value is number =>
              typeof value === "number" && Number.isInteger(value) && value >= -1 && value < session.width;
            if (!index(hist) || !index(date) || !index(sum) || !index(scatterX) || !index(scatterY) ||
                (scatterX < 0) !== (scatterY < 0) || (hist < 0 && date < 0 && scatterX < 0 && !extra) ||
                (date < 0 && sum !== -1) || typeof min !== "number" || typeof max !== "number" ||
                !Number.isFinite(max - min) || !(min < max) || typeof bins !== "number" ||
                !Number.isInteger(bins) || bins < 1 || bins > 512 ||
                (period !== "day" && period !== "week" && period !== "month")) {
              throw new InputError("Проверьте настройки диаграмм.");
            }
            if (session.merge) {
              for (const file of session.merge.files) await checkMergeFile(file);
            } else if (await fileVersion(session.path).catch(() => "") !== session.fingerprint) {
              throw new InputError("CSV изменился или перемещён. Выберите файл заново.");
            }
            if (selected !== session || chooserOpen || session.scans.has(data.scan)) {
              return json(res, 409, { message: "Файл сменился или расчёт уже запущен." });
            }
            const active = [...session.scans.values()].filter(scan => !scan.done);
            if (active.length >= MAX_NATIVE_SCANS) {
              return json(res, 409, { message: `Одновременно поддерживается до ${MAX_NATIVE_SCANS} расчётов.` });
            }
            const { card, restart } = data;
            if (card !== undefined && (typeof card !== "string" || !cardId.test(card))) {
              throw new InputError("Некорректная карточка.");
            }
            if ((restart !== undefined && typeof restart !== "boolean") || (restart === true && typeof card !== "string")) {
              throw new InputError("Некорректный запрос пересчёта.");
            }
            if (restart && active.some(scan => scan.card === card)) {
              return json(res, 409, { message: "Расчёт карточки ещё выполняется." });
            }
            if (!session.resources) {
              session.resources = powerSettings(data);
              session.paused = data.paused === true;
            }
            const args = [hist, min, max, bins, date, sum, period, scatterX, scatterY].map(String);
            if (extra) args.push(extra);
            const id = launch(session, data.scan, args, typeof card === "string" ? card : undefined, restart === true);
            return json(res, 200, { id });
          }
          return json(res, 404, { message: "Действие не найдено." });
        } catch (error) {
          if (res.headersSent || res.destroyed) return;
          const input = error instanceof InputError;
          const merge = url.pathname.startsWith("/merge-") || url.pathname === "/import-workbook";
          return json(res, input ? 400 : 500, { message: input ? error.message : merge ? mergeError(error) : errorMessage(error) });
        }
      });
    },
  };
}

import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Writable } from "node:stream";
import type { MergePlan, MergePreview, MergeRow } from "../src/lib/merge-plan.js";
import type { VizState } from "../src/lib/viz-storage.js";
import { checkMergeFile, type LocalMergeFile } from "./merge-input.js";
import { validateMergePlan } from "./merge-plan.js";
import { MergeRows, type CsvPacket, type MergeExecution, type MergeResume } from "./merge-rows.js";

export interface SavedMerge {
  id: string;
  name: string;
  plan: MergePlan;
  files: LocalMergeFile[];
  directory: string;
  preview: MergePreview;
  layout?: VizState;
}

function readMerge(value: string, id?: string): SavedMerge {
  const saved = JSON.parse(value) as SavedMerge;
  if (!/^[0-9a-f-]{36}$/i.test(saved?.id) || (id !== undefined && saved.id !== id) ||
      !Array.isArray(saved.files) || typeof saved.directory !== "string" || !saved.preview) throw new Error("Invalid workspace");
  validateMergePlan(saved.plan);
  return saved;
}

export const MERGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export class MergeArchive {
  private readonly directory: string;
  private readonly legacy: string;
  private pending: Promise<unknown> = Promise.resolve();
  private migrated = false;

  constructor(workspace: string) {
    this.directory = join(workspace, "merges");
    this.legacy = join(workspace, "merge.json");
  }

  private async run<T>(action: () => Promise<T>): Promise<T> {
    const next = this.pending.then(async () => {
      if (!this.migrated) {
        let legacy: SavedMerge | undefined;
        try { legacy = readMerge(await readFile(this.legacy, "utf-8")); }
        catch { /* A missing or unreadable legacy workspace can be left alone. */ }
        if (legacy) {
          await mkdir(this.directory, { recursive: true });
          const destination = this.path(legacy.id);
          if (!await stat(destination).catch(() => undefined)) {
            await rename(this.legacy, destination).catch(error => {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            });
          }
        }
        this.migrated = true;
      }
      return action();
    });
    this.pending = next.catch(() => {});
    return next;
  }

  private path(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Некорректный идентификатор сборки.");
    return join(this.directory, id + ".json");
  }

  checkpointPath(id: string, card: string) {
    if (!/^viz-card-\d{1,12}$/.test(card)) throw new Error("Некорректная карточка.");
    return this.path(id).slice(0, -5) + "." + card + ".state";
  }

  private async remove(id: string) {
    const entries = await readdir(this.directory);
    await unlink(this.path(id));
    for (const name of entries) {
      if (name.startsWith(id + ".") && /^viz-card-\d{1,12}\.state(?:\.tmp)?$/.test(name.slice(id.length + 1))) {
        await unlink(join(this.directory, name)).catch(() => {});
      }
    }
  }

  save(saved: SavedMerge) {
    return this.run(() => this.write(saved));
  }

  update(id: string, change: (saved: SavedMerge) => void) {
    return this.run(async () => {
      const saved = readMerge(await readFile(this.path(id), "utf-8"), id);
      change(saved);
      await this.write(saved);
      return saved;
    });
  }

  private async write(saved: SavedMerge) {
    const path = this.path(saved.id);
    await mkdir(dirname(path), { recursive: true });
    const temporary = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(saved), { mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  private async checkExpiry(path: string) {
    const info = await stat(path).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs >= MERGE_RETENTION_MS) {
      await this.remove(basename(path, ".json"));
      throw new Error("Сборка удалена после семи дней без использования.");
    }
  }

  touch(id: string, active = false) {
    return this.run(async () => {
      const path = this.path(id);
      if (!active) await this.checkExpiry(path);
      await utimes(path, new Date(), new Date());
    });
  }

  load(id: string) {
    return this.run(async () => {
      const path = this.path(id);
      await this.checkExpiry(path);
      const saved = await loadMerge(path, id);
      await utimes(path, new Date(), new Date());
      return saved;
    });
  }

  list(activeId?: string) {
    return this.run(async () => {
      const entries = await readdir(this.directory, { withFileTypes: true }).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
      const items = [];
      const now = Date.now();
      for (const entry of entries) {
        if (!entry.isFile() || !/^[0-9a-f-]{36}\.json$/i.test(entry.name)) continue;
        const id = entry.name.slice(0, -5);
        const path = this.path(id);
        const info = await stat(path).catch(() => undefined);
        if (!info) continue;
        if (now - info.mtimeMs >= MERGE_RETENTION_MS && id !== activeId) {
          await this.remove(id);
          continue;
        }
        try {
          const saved = readMerge(await readFile(path, "utf-8"), id);
          const charts = (saved.layout?.cards ?? []).map(card => card?.settings?.title)
            .filter((title): title is string => typeof title === "string" && Boolean(title)).slice(0, 4);
          items.push({ id, sources: saved.files.map(file => basename(file.path)), charts,
            columns: saved.plan.columns.length, lastUsed: info.mtimeMs });
        } catch { /* Unreadable items are omitted from the list. */ }
      }
      return items.sort((a, b) => b.lastUsed - a.lastUsed);
    });
  }
}

async function loadMerge(path: string, id: string): Promise<SavedMerge> {
  let saved: SavedMerge;
  try {
    saved = readMerge(await readFile(path, "utf-8"), id);
  } catch {
    throw new Error("Сохранённая схема объединения недоступна. Откройте исходники заново.");
  }
  await Promise.all(saved.files.map(checkMergeFile));
  return saved;
}

export function describeMerge(saved: SavedMerge) {
  return {
    id: saved.id, name: saved.name, fileBytes: saved.files.reduce((sum, file) => sum + file.fileBytes, 0), fileKey: saved.id,
    merged: true,
    delimiter: ",", headers: saved.plan.columns.map(column => column.name),
    rows: saved.preview.rows.map(row => row.values.map(value => String(value ?? ""))),
    plan: saved.plan, preview: saved.preview, layout: saved.layout,
  };
}

export async function mergePreview(plan: MergePlan, files: Map<string, LocalMergeFile>, options: MergeExecution) {
  const merge = await MergeRows.open(plan, files, options);
  const result: MergePreview = { rows: [], joins: merge.joins, removed: merge.removed, complete: true, bytes: 0, workBytes: 0 };
  let retained = 0;
  try {
    for await (const row of merge.rows()) {
      retained += Buffer.byteLength(JSON.stringify(row));
      if (result.rows.length >= 30 || (result.rows.length && retained > 2 * 1024 ** 2)) {
        result.complete = false;
        break;
      }
      result.rows.push(row);
    }
    await merge.checkpoint(true);
    result.bytes = merge.progress.bytes;
    result.workBytes = merge.progress.workBytes;
    return result;
  } finally {
    await merge.close();
  }
}

function chartFrame(values: MergeRow["values"], columns: MergePlan["columns"]) {
  const parts = values.map((value, i) => {
    let text = value == null ? "" : value instanceof Date ? value.toISOString() : String(value);
    if (columns[i].type === "numeric" && /^[+-]?\d+,\d+(?:e[+-]?\d+)?$/i.test(text.trim())) {
      text = text.trim().replace(",", ".");
    }
    return Buffer.from(text);
  });
  const size = parts.reduce((bytes, part) => bytes + part.length + 4, 1);
  if (size > 16 * 1024 ** 2) throw new Error("Итоговая строка превышает 16 МиБ. Уберите широкие поля.");
  const frame = Buffer.allocUnsafe(size);
  frame[0] = 1;
  let offset = 1;
  for (const part of parts) {
    frame.writeUInt32LE(part.length, offset);
    offset += 4;
    part.copy(frame, offset);
    offset += part.length;
  }
  return frame;
}

async function write(output: Writable, data: Uint8Array | string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!output.writable || output.write(data)) return;
  const listeners = new AbortController();
  const combined = AbortSignal.any([signal, listeners.signal]);
  try {
    await Promise.race([once(output, "drain", { signal: combined }), once(output, "close", { signal: combined })]);
  } finally {
    listeners.abort();
  }
}

export async function deliverMergedRows(saved: SavedMerge, options: MergeExecution, outputs: ReadonlyMap<Writable, readonly number[]>,
    checkpoints?: ReadonlyMap<Writable, MergeResume>, requestCsv?: (command: Buffer) => Promise<CsvPacket>) {
  const original = saved.plan;
  const requested = [...new Set([...outputs.values()].flat())].sort((a, b) => a - b);
  const filter = !original.sort && !original.edits.length && !Object.values(original.clean).some(Boolean);
  const plan = filter ? { ...original, columns: requested.map(i => original.columns[i]),
    recipe: { ...original.recipe, fields: requested.map(i => original.recipe.fields[i]),
      append: original.recipe.append.map(item => ({ ...item, columns: requested.map(i => item.columns[i]) })) },
  } : original;
  const resume = [...outputs.keys()].map(output => checkpoints?.get(output) ?? { rows: 0 })
    .reduce<MergeResume | undefined>((first, current) => !first || current.rows < first.rows ? current : first, undefined);
  const groups = new Map<string, {
    outputs: Writable[]; positions: number[]; columns: MergePlan["columns"]; frames: Buffer[]; bytes: number;
    before: number; checkpoint: boolean;
  }>();
  for (const [output, columns] of outputs) {
    const checkpoint = checkpoints?.get(output);
    const before = checkpoint?.rows ?? 0;
    const key = columns.join(",") + ":" + before + ":" + Boolean(checkpoint);
    let group = groups.get(key);
    if (!group) {
      group = { outputs: [], positions: columns.map(i => filter ? requested.indexOf(i) : i),
        columns: columns.map(i => original.columns[i]), frames: [], bytes: 0, before, checkpoint: Boolean(checkpoint) };
      groups.set(key, group);
    }
    group.outputs.push(output);
  }
  let nextCheckpoint = 0;
  const flush = async (final = false, csvPacket = false) => {
    const now = performance.now();
    let marker: Buffer | undefined;
    if (checkpoints?.size && (final || now >= nextCheckpoint)) {
      nextCheckpoint = now + 2_000;
      const { bytes, processedInput: input, totalInput: total } = merge.progress;
      const value = Buffer.from(JSON.stringify({ bytes, input, total, cursor: merge.position }));
      marker = Buffer.allocUnsafe(5 + value.length);
      marker[0] = 2;
      marker.writeUInt32LE(value.length, 1);
      value.copy(marker, 5);
    }
    for (const group of groups.values()) {
      if (merge.progress.rows < group.before || (!group.frames.length && !final && !csvPacket)) continue;
      if (marker && group.checkpoint) {
        group.frames.push(marker);
        group.bytes += marker.length;
      }
      if (!group.frames.length) continue;
      const buffer = Buffer.concat(group.frames, group.bytes);
      group.frames = [];
      group.bytes = 0;
      await Promise.all(group.outputs.map(async output => {
        try { await write(output, buffer, options.signal); }
        catch (error) { if (output.writable) throw error; }
      }));
    }
  };
  const output = outputs.keys().next().value;
  const directCsv: MergeExecution["directCsv"] = requestCsv && output && outputs.size === 1 && filter &&
    !original.groups.length && original.recipe.mode !== "join" ? {
      async open(source, file, mapping, position) {
        // Drain preceding workbook rows before opening the next CSV.
        await flush();
        const path = Buffer.from(file.path);
        const frame = Buffer.alloc(23 + path.length + mapping.length * 5);
        frame[0] = 3;
        frame.writeUInt32LE(path.length, 1);
        path.copy(frame, 5);
        let offset = path.length + 5;
        frame[offset++] = Number(source.hasHeaders || source.dropFirstRow);
        frame[offset++] = source.delimiter === "auto" ? 0 : source.delimiter === "tab" ? 9 : source.delimiter.charCodeAt(0);
        frame.writeBigUInt64LE(BigInt(position?.offset ?? 0), offset);
        frame.writeBigUInt64LE(BigInt(position?.position ?? 0), offset + 8);
        offset += 16;
        for (const [index, column] of mapping.entries()) {
          frame.writeUInt32LE(column + 1, offset);
          frame[offset + 4] = Number(plan.columns[index].type === "numeric");
          offset += 5;
        }
        await write(output, frame, options.signal);
      },
      read() {
        const frame = Buffer.alloc(5);
        frame[0] = 4;
        frame.writeUInt32LE(Math.min(65_536, Math.max(1, options.portionRows?.() ?? 2048)), 1);
        return requestCsv(frame);
      },
      async checkpoint() { if (performance.now() >= nextCheckpoint && checkpoints?.size) await flush(false, true); },
    } : undefined;
  const merge = await MergeRows.open(plan, new Map(saved.files.map(file => [file.id, file])), { ...options, resume, directCsv });
  try {
    let count = 0, bytes = 0;
    for await (const row of merge.rows()) {
      for (const group of groups.values()) {
        if (merge.progress.rows <= group.before) continue;
        const frame = chartFrame(group.positions.map(i => row.values[i]), group.columns);
        group.frames.push(frame);
        group.bytes += frame.length;
        bytes += frame.length;
      }
      if (++count >= Math.min(2048, options.portionRows?.() ?? 2048) || bytes >= 256 * 1024 || merge.progress.rows === 1) {
        await flush();
        count = bytes = 0;
      }
    }
    if ([...groups.values()].some(group => group.before > merge.progress.rows)) {
      throw new Error("Контрольная точка не совпала с итоговой таблицей. Пересчитайте диаграмму.");
    }
    await flush(true);
    for (const output of outputs.keys()) if (output.writable) output.end(Buffer.of(0));
    return { rows: merge.progress.rows, bytes: merge.progress.bytes };
  } finally {
    await merge.close();
  }
}

export async function exportMergedRows(saved: SavedMerge, options: MergeExecution, output: Writable) {
  const merge = await MergeRows.open(saved.plan, new Map(saved.files.map(file => [file.id, file])), options);
  const csv = (row: unknown[]) => row.map(value => {
    const text = value == null ? "" : value instanceof Date ? value.toISOString() : String(value);
    return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  }).join(",") + "\r\n";
  try {
    await write(output, csv(saved.plan.columns.map(column => column.name)), options.signal);
    for await (const row of merge.rows()) await write(output, csv(row.values), options.signal);
    output.end();
  } finally {
    await merge.close();
  }
}

import { once } from "node:events";
import { readFile, rename, writeFile } from "node:fs/promises";
import type { Writable } from "node:stream";
import type { MergePlan, MergePreview, MergeRow } from "../src/lib/merge-plan.js";
import { checkMergeFile, type LocalMergeFile } from "./merge-input.js";
import { validateMergePlan } from "./merge-plan.js";
import { MergeRows, type MergeExecution } from "./merge-rows.js";

export interface SavedMerge {
  id: string;
  name: string;
  plan: MergePlan;
  files: LocalMergeFile[];
  directory: string;
  preview: MergePreview;
}

export async function saveMerge(path: string, workspace: SavedMerge) {
  const temporary = path + ".tmp";
  await writeFile(temporary, JSON.stringify(workspace), { mode: 0o600 });
  await rename(temporary, path);
}

export async function loadMerge(path: string, id: unknown): Promise<SavedMerge> {
  let saved: SavedMerge;
  try {
    saved = JSON.parse(await readFile(path, "utf-8"));
    if (typeof id !== "string" || saved.id !== id || !Array.isArray(saved.files) ||
        typeof saved.directory !== "string" || !saved.preview) throw new Error("Invalid workspace");
    validateMergePlan(saved.plan);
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
    plan: saved.plan, preview: saved.preview,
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

export async function deliverMergedRows(saved: SavedMerge, options: MergeExecution, outputs: Set<Writable>) {
  const merge = await MergeRows.open(saved.plan, new Map(saved.files.map(file => [file.id, file])), options);
  let batch: Buffer[] = [], bytes = 0;
  const flush = async () => {
    const buffer = Buffer.concat(batch, bytes);
    batch = [];
    bytes = 0;
    await Promise.all([...outputs].map(async output => {
      try { await write(output, buffer, options.signal); }
      catch (error) { if (output.writable) throw error; }
    }));
  };
  try {
    for await (const row of merge.rows()) {
      if (!outputs.size) return;
      const frame = chartFrame(row.values, saved.plan.columns);
      batch.push(frame);
      bytes += frame.length;
      if (merge.progress.rows === 1 || bytes >= 64 * 1024 || batch.length >= Math.min(1024, options.portionRows?.() ?? 1024)) await flush();
    }
    if (batch.length) await flush();
    for (const output of outputs) if (output.writable) output.end(Buffer.of(0));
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

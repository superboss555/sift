import { mkdir, mkdtemp, rm, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { buildParsedData, type LoadOptions, type ParsedData } from "../src/lib/loader.js";
import { parseRange, rangeLabel, type Cell, type Range } from "../src/lib/import-tables.js";
import { XlsxStream } from "./xlsx-stream.js";

const MiB = 1024 ** 2;
const INITIAL_ROWS = 256;
const SAMPLE_ROWS = 30;
const MAX_RANGES = 512;
const MIN_WORK_BYTES = 16 * MiB;

type TableRange = { sheet: string; range: string; confirmed: boolean };
type ExcelOptions = { sheet: string; range: string; options?: LoadOptions };

export async function profileWorkbook(path: string, signal: AbortSignal) {
  const book = await XlsxStream.open(path, signal);
  try {
    return { expanded: book.expandedBytes, sheets: [...book.sheets.keys()] };
  } finally {
    book.close();
  }
}

async function discover(book: XlsxStream, sheet: string, complete: boolean, signal: AbortSignal, tick: () => Promise<void>) {
  let last = -1, count = 0, atEnd = true;
  const ranges: Range[] = [];
  const occupied = new Map<number, { first: number; last: number }>();
  function flush() {
    let previous = -2;
    let current: Range | undefined;
    for (const column of [...occupied.keys()].sort((a, b) => a - b)) {
      const span = occupied.get(column)!;
      if (column > previous + 1 || !current) {
        current = { s: { r: span.first, c: column }, e: { r: span.last, c: column } };
        ranges.push(current);
      } else {
        current.s.r = Math.min(current.s.r, span.first);
        current.e.r = Math.max(current.e.r, span.last);
        current.e.c = column;
      }
      if (ranges.length > MAX_RANGES) throw new Error("Обнаружено слишком много диапазонов. Укажите нужный диапазон вручную.");
      previous = column;
    }
    occupied.clear();
  }
  for await (const { position, cells } of book.rows(sheet, signal, tick, () => true, undefined, false)) {
    if (!cells.size) continue;
    if (!complete && count++ >= INITIAL_ROWS) { atEnd = false; break; }
    if (position > last + 2) flush();
    for (const column of cells.keys()) {
      const here = occupied.get(column);
      if (here) here.last = position;
      else occupied.set(column, { first: position, last: position });
    }
    last = position;
  }
  flush();
  return ranges.sort((a, b) => a.s.r - b.s.r || a.s.c - b.s.c).map(range => ({ sheet, range: rangeLabel(range), confirmed: atEnd }));
}

async function sampleRows(book: XlsxStream, source: ExcelOptions, name: string, signal: AbortSignal, tick: () => Promise<void>, budget: number) {
  const range = parseRange(source.range);
  const width = range.e.c - range.s.c + 1;
  if (width > 2048) throw new Error("Выберите диапазон шириной не более 2 048 столбцов.");
  const rows: Cell[][] = [];
  const first = range.s.r, last = Math.min(range.e.r, first + SAMPLE_ROWS);
  let position = first, bytes = 0;
  for await (const row of book.rows(source.sheet, signal, tick,
    (r, c) => r >= first && c >= range.s.c && c <= range.e.c, last)) {
    if (row.position < first) continue;
    while (position < row.position) { rows.push(Array(width).fill(null)); position++; }
    const values = Array.from({ length: width }, (_, i) => row.cells.get(range.s.c + i) ?? null);
    bytes += Buffer.byteLength(JSON.stringify(values));
    if (bytes > budget && rows.length >= 2) break;
    rows.push(values);
    position++;
  }
  const data = buildParsedData(rows, source.options ?? {}, name, "", false, "xlsx");
  return { ...data, rowCount: Math.max(0, range.e.r - first + 1 - Number(data.hasHeaders || data.dropFirstRow)) };
}

export async function previewWorkbook(path: string, directory: string, signal: AbortSignal, full: boolean, explicit?: ExcelOptions) {
  signal.throwIfAborted();
  await mkdir(directory, { recursive: true });
  const temp = await mkdtemp(join(directory, "sift-xlsx-"));
  let book: XlsxStream | undefined;
  let db: import("node:sqlite").DatabaseSync | undefined;
  let last = 0;
  async function tick() {
    signal.throwIfAborted();
    const now = Date.now();
    if (now - last < 200) return;
    last = now;
    const { bavail, bsize } = await statfs(temp);
    if (bavail * bsize <= MIN_WORK_BYTES) throw new Error("На рабочем диске осталось слишком мало места для чтения XLSX.");
    await setImmediate(undefined, { signal });
  }
  try {
    book = await XlsxStream.open(path, signal);
    const sheets = [...book.sheets.keys()];
    let structures: TableRange[] = [];
    if (explicit) structures.push({ sheet: explicit.sheet, range: explicit.range, confirmed: true });
    else {
      for (const sheet of sheets) structures.push(...await discover(book, sheet, full, signal, tick));
      if (structures.length > MAX_RANGES) throw new Error("В книге слишком много диапазонов. Укажите нужный диапазон вручную.");
    }
    if (structures.length && book.hasSharedStrings) {
      const needed = new Set<number>();
      for (const item of structures) {
        const { s, e } = parseRange(item.range);
        if (e.c - s.c + 1 > 2048) throw new Error("Выберите диапазон шириной не более 2 048 столбцов.");
        for await (const _ of book.rows(item.sheet, signal, tick,
          (r, c) => r >= s.r && c >= s.c && c <= e.c, Math.min(e.r, s.r + SAMPLE_ROWS), true, needed)) { /* gather cells */ }
      }
      const { DatabaseSync } = await import("node:sqlite");
      db = new DatabaseSync(join(temp, "strings.sqlite"));
      db.exec("PRAGMA journal_mode=OFF; PRAGMA cache_size=-2048");
      await book.loadStrings(db, 0, signal, tick, tick, needed);
    }
    const tables: { sheet: string; range: string; confirmed: boolean; data: ParsedData }[] = [];
    for (const structure of structures) {
      const data = await sampleRows(book, { ...structure, options: explicit?.options }, basename(path), signal, tick,
        Math.max(8192, Math.floor(4 * MiB / structures.length)));
      if (data.columnCount) tables.push({ ...structure, data });
    }
    return { sheets, tables, complete: full || tables.every(table => table.confirmed) };
  } catch (error) {
    if (/(?:SQLITE_FULL|ENOSPC|database or disk is full)/i.test((error as Error).message)) {
      throw new Error("На рабочем диске недостаточно места для словаря XLSX. Выберите другой диск.");
    }
    throw error;
  } finally {
    book?.close();
    db?.close();
    await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

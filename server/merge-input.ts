import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import { parseRange, readRange, readWorkbook, type Cell, type WorkbookSource } from "../src/lib/import-tables.js";
import type { MergeSource } from "../src/lib/merge-plan.js";
import { XlsxStream } from "./xlsx-stream.js";

export interface LocalMergeFile {
  id: string;
  path: string;
  fingerprint: string;
  fileBytes: number;
}

export type SelectedRow = { id: string; cells: Record<number, Cell> };
type Walk = (bytes: number) => void | Promise<void>;

export const mergeFingerprint = ({ dev, ino, size, mtimeMs }: { dev: number; ino: number; size: number; mtimeMs: number }) =>
  [dev, ino, size, mtimeMs].join(":");

export async function checkMergeFile(file: LocalMergeFile) {
  const info = await stat(file.path).catch(() => undefined);
  if (!info?.isFile() || mergeFingerprint(info) !== file.fingerprint) {
    throw new Error("«" + basename(file.path) + "» изменился или был перемещён. Откройте исходники заново.");
  }
}

async function* csvRows(exe: string, source: MergeSource, path: string, columns: number[], signal: AbortSignal, walked: Walk) {
  const args = ["rows", path, source.delimiter, source.hasHeaders || source.dropFirstRow ? "1" : "0", ...columns.map(String)];
  const child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], signal });
  let stderr = "";
  const ended = new Promise<{ code: number | null; error?: Error }>(resolve => {
    child.on("error", error => resolve({ code: null, error }));
    child.on("close", code => resolve({ code }));
  });
  child.stderr.setEncoding("utf-8").on("data", (part: string) => { stderr = (stderr + part).slice(0, 3000); });
  const lines = createInterface({ input: child.stdout });
  let bytes = 0;
  try {
    for await (const line of lines) {
      signal.throwIfAborted();
      const [position, consumed, values] = JSON.parse(line) as [number, number, string[] | null];
      const delta = consumed - bytes;
      bytes = consumed;
      await walked(delta);
      if (!values) continue;
      const cells: Record<number, Cell> = {};
      for (let i = 0; i < columns.length; i++) cells[columns[i]] = values[i] ?? null;
      yield { id: source.table + ":" + position, cells };
    }
    const exit = await ended;
    signal.throwIfAborted();
    if (exit.code !== 0) {
      let detail = exit.error?.message ?? "";
      try { detail = JSON.parse(stderr).message ?? detail; } catch { /* The launch error remains available. */ }
      throw new Error("Не удалось прочитать CSV «" + basename(path) + "»." + (detail ? " " + detail : ""));
    }
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
    await ended;
  }
}

export class MergeInputs {
  private readonly workbooks = new Map<string, XlsxStream>();
  private readonly legacy = new Map<string, WorkbookSource>();
  private readonly memoryLimit: number;
  private legacyUsed = 0;

  constructor(private readonly executable: string, private readonly files: Map<string, LocalMergeFile>,
      private readonly db: () => Promise<DatabaseSync>, private readonly signal: AbortSignal,
      private readonly checkpoint: () => Promise<void>, memoryBytes: number) {
    this.memoryLimit = Math.min(64 * 1024 ** 2, Math.floor(memoryBytes / 8));
  }

  async *rows(source: MergeSource, columns: number[], walked: Walk): AsyncGenerator<SelectedRow> {
    this.signal.throwIfAborted();
    const file = this.files.get(source.file)!;
    if ("." + source.format !== extname(file.path).toLowerCase()) throw new Error("Формат источника изменился.");
    await checkMergeFile(file);
    if (source.format === "csv") {
      yield* csvRows(this.executable, source, file.path, columns, this.signal, walked);
    } else if (source.format === "xlsx") {
      let book = this.workbooks.get(file.id);
      if (!book) {
        book = await XlsxStream.open(file.path, this.signal);
        this.workbooks.set(file.id, book);
        await book.loadStrings(await this.db(), this.workbooks.size, this.signal, walked, this.checkpoint);
      }
      const bounds = parseRange(source.range!);
      const start = bounds.s.r + Number(source.hasHeaders || source.dropFirstRow);
      const selected = new Set(columns.map(column => column + bounds.s.c));
      let row = start;
      const project = (cells?: Map<number, Cell>) =>
        Object.fromEntries(columns.map(column => [column, cells?.get(column + bounds.s.c) ?? null]));
      for await (const values of book.rows(source.sheet!, this.signal, walked,
        (position, column) => position >= start && selected.has(column), bounds.e.r)) {
        if (values.position < start) continue;
        if (values.position < row) throw new Error("Нарушен порядок строк листа XLSX.");
        while (row < values.position) {
          yield { id: source.table + ":" + (row + 1), cells: project() };
          row++;
        }
        yield { id: source.table + ":" + (row + 1), cells: project(values.cells) };
        row++;
      }
      for (; row <= bounds.e.r; row++) yield { id: source.table + ":" + (row + 1), cells: project() };
    } else {
      let book = this.legacy.get(file.id);
      if (!book) {
        if (file.fileBytes + this.legacyUsed > this.memoryLimit) {
          throw new Error("Формат XLS требует загрузки книги в память. Сохраните большую книгу как XLSX.");
        }
        const buffer = await readFile(file.path, { signal: this.signal });
        book = await readWorkbook(new File([new Uint8Array(buffer)], basename(file.path)));
        this.legacyUsed += file.fileBytes;
        this.legacy.set(file.id, book);
        await walked(file.fileBytes);
      }
      const bounds = parseRange(source.range!);
      const data = readRange(book, basename(file.path), source.sheet!, bounds,
        { hasHeaders: source.hasHeaders, dropFirstRow: source.dropFirstRow });
      const start = bounds.s.r + Number(source.hasHeaders || source.dropFirstRow) + 1;
      let position = start;
      for (const values of data.rows) {
        yield { id: source.table + ":" + position++, cells: Object.fromEntries(columns.map(column => [column, values[column] ?? null])) };
      }
    }
    await checkMergeFile(file);
  }

  close() {
    for (const book of this.workbooks.values()) book.close();
  }
}

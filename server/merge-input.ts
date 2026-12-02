import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseRange, readRange, readWorkbook, type Cell, type WorkbookSource } from "../src/lib/import-tables.js";
import type { MergeSource } from "../src/lib/merge-plan.js";
import { XlsxStream } from "./xlsx-stream.js";
import { logIssue } from "./diagnostics.js";

export interface LocalMergeFile {
  id: string;
  path: string;
  fingerprint: string;
  fileBytes: number;
}

export type InputPosition = { position: number; offset?: number };
export type SelectedRow = InputPosition & { id: string; cells: Record<number, Cell> };
type Walk = (bytes: number) => void | Promise<void>;

export const mergeFingerprint = ({ dev, ino, size, mtimeMs }: { dev: number; ino: number; size: number; mtimeMs: number }) =>
  [dev, ino, size, mtimeMs].join(":");

export async function checkMergeFile(file: LocalMergeFile) {
  const info = await stat(file.path).catch(() => undefined);
  if (!info?.isFile() || mergeFingerprint(info) !== file.fingerprint) {
    throw new Error("«" + basename(file.path) + "» изменился или был перемещён. Откройте исходники заново.");
  }
}

export class CsvStreamInterrupted extends Error {
  readonly code = "SIFT_MERGE_CSV_STREAM";
}
type Retry = (issue: ReturnType<typeof logIssue>) => void;

async function* csvPass(exe: string, source: MergeSource, file: LocalMergeFile, columns: number[], signal: AbortSignal,
    walked: Walk, cursor: Required<InputPosition>): AsyncGenerator<SelectedRow> {
  const seek = cursor.offset ? ["--offset", String(cursor.offset), String(cursor.position)] : [];
  const args = ["rows", file.path, source.delimiter, source.hasHeaders || source.dropFirstRow ? "1" : "0", ...seek, ...columns.map(String)];
  const child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], signal });
  let stderr = "";
  const ended = new Promise<{ code: number | null; signal?: string | null; error?: Error }>(resolve => {
    child.on("error", error => resolve({ code: null, error }));
    child.on("close", (code, exitSignal) => resolve({ code, signal: exitSignal }));
  });
  child.stderr.setEncoding("utf-8").on("data", (part: string) => { stderr = (stderr + part).slice(0, 3000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const label = "CSV «" + basename(file.path) + "»";
  let finished = false;
  let defect: string | undefined;
  try {
    for await (const line of lines) {
      signal.throwIfAborted();
      let frame: [number, number, string[] | null];
      try { frame = JSON.parse(line); }
      catch (error) {
        defect = "Некорректный JSON (" + Buffer.byteLength(line) + " байт): " + (error as SyntaxError).message;
        break;
      }
      if (!Array.isArray(frame) || frame.length !== 3 || finished) {
        defect = "Нарушена структура сообщения CSV.";
        break;
      }
      const [position, consumed, values] = frame;
      if (!Number.isSafeInteger(consumed) || consumed < cursor.offset || consumed > file.fileBytes ||
          (values === null ? position !== 0 || consumed !== file.fileBytes :
            !Array.isArray(values) || !Number.isSafeInteger(position) || position <= cursor.position || consumed === cursor.offset)) {
        defect = "Нарушена последовательность записей или байтов CSV.";
        break;
      }
      if (values === null) {
        finished = true;
        continue;
      }
      const delta = consumed - cursor.offset;
      cursor.offset = consumed;
      cursor.position = position;
      await walked(delta);
      const cells: Record<number, Cell> = {};
      for (let i = 0; i < columns.length; i++) cells[columns[i]] = values[i] ?? null;
      yield { id: source.table + ":" + position, cells, position, offset: consumed };
    }
    const exit = defect ? await Promise.race([ended, wait(100).then(() => undefined)]) : await ended;
    signal.throwIfAborted();
    if (exit?.code === 0 && finished && !defect) {
      await walked(file.fileBytes - cursor.offset);
      return;
    }
    let reported: string | undefined;
    try { reported = JSON.parse(stderr).message; } catch { /* An abnormal process exit may leave stderr empty or incomplete. */ }
    if (exit?.error || reported) {
      throw new Error("Не удалось прочитать " + label + ". " + (reported ?? exit?.error?.message), { cause: exit?.error });
    }
    const location = cursor.position.toLocaleString("ru-RU") + ", байт " + cursor.offset.toLocaleString("ru-RU");
    const status = exit ? "Завершение процесса: " + (exit.signal ?? "код " + exit.code) + "." : "Поток остановлен на некорректной записи.";
    throw new CsvStreamInterrupted(label + ": обрыв после записи " + location + ".",
      { cause: new Error([defect ?? "Нет подтверждения конца файла.", status, stderr.trim()].filter(Boolean).join(" ")) });
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
    await ended;
  }
}

async function* csvRows(exe: string, source: MergeSource, file: LocalMergeFile, columns: number[], signal: AbortSignal, walked: Walk,
    start?: InputPosition, onRetry?: Retry): AsyncGenerator<SelectedRow> {
  const cursor = { position: start?.position ?? 0, offset: start?.offset ?? 0 };
  const delays = [250, 1000, 3000];
  for (let attempt = 0; ; attempt++) {
    try {
      yield* csvPass(exe, source, file, columns, signal, walked, cursor);
      return;
    } catch (error) {
      if (!(error instanceof CsvStreamInterrupted) || attempt >= delays.length) throw error;
      signal.throwIfAborted();
      await checkMergeFile(file);
      const issue = logIssue(error.code, error.message + " Повторяем чтение (" + (attempt + 1) + " из " + delays.length + ").",
        "Чтение объединённого CSV", error.cause, true);
      onRetry?.(issue);
      await wait(delays[attempt], undefined, { signal });
    }
  }
}

export class MergeInputs {
  private readonly workbooks = new Map<string, XlsxStream>();
  private readonly legacy = new Map<string, WorkbookSource>();
  private readonly memoryLimit: number;
  private legacyUsed = 0;

  constructor(private readonly executable: string, private readonly files: Map<string, LocalMergeFile>,
      private readonly db: () => Promise<DatabaseSync>, private readonly signal: AbortSignal,
      private readonly checkpoint: () => Promise<void>, memoryBytes: number, private readonly onRetry?: Retry) {
    this.memoryLimit = Math.min(64 * 1024 ** 2, Math.floor(memoryBytes / 8));
  }

  async *rows(source: MergeSource, columns: number[], walked: Walk, resume?: InputPosition): AsyncGenerator<SelectedRow> {
    this.signal.throwIfAborted();
    const file = this.files.get(source.file)!;
    if ("." + source.format !== extname(file.path).toLowerCase()) throw new Error("Формат источника изменился.");
    await checkMergeFile(file);
    if (source.format === "csv") {
      yield* csvRows(this.executable, source, file, columns, this.signal, walked, resume, this.onRetry);
    } else if (source.format === "xlsx") {
      let book = this.workbooks.get(file.id);
      if (!book) {
        book = await XlsxStream.open(file.path, this.signal);
        this.workbooks.set(file.id, book);
        await book.loadStrings(await this.db(), this.workbooks.size, this.signal, walked, this.checkpoint);
      }
      const bounds = parseRange(source.range!);
      const start = Math.max(bounds.s.r + Number(source.hasHeaders || source.dropFirstRow), resume?.position ?? 0);
      const selected = new Set(columns.map(column => column + bounds.s.c));
      let row = start;
      const project = (cells?: Map<number, Cell>) =>
        Object.fromEntries(columns.map(column => [column, cells?.get(column + bounds.s.c) ?? null]));
      for await (const values of book.rows(source.sheet!, this.signal, walked,
        (position, column) => position >= start && selected.has(column), bounds.e.r)) {
        if (values.position < start) continue;
        if (values.position < row) throw new Error("Нарушен порядок строк листа XLSX.");
        while (row < values.position) {
          yield { id: source.table + ":" + (row + 1), cells: project(), position: row + 1 };
          row++;
        }
        yield { id: source.table + ":" + (row + 1), cells: project(values.cells), position: row + 1 };
        row++;
      }
      for (; row <= bounds.e.r; row++) yield { id: source.table + ":" + (row + 1), cells: project(), position: row + 1 };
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
      for (let index = Math.max(0, (resume?.position ?? 0) - start + 1); index < data.rows.length; index++) {
        const position = start + index;
        yield { id: source.table + ":" + position, position, cells: Object.fromEntries(columns.map(column => [column, data.rows[index][column] ?? null])) };
      }
    }
    await checkMergeFile(file);
  }

  close() {
    for (const book of this.workbooks.values()) book.close();
  }
}

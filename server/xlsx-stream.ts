import type { DatabaseSync, StatementSync } from "node:sqlite";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { SaxesParser, type SaxesTagPlain } from "saxes";
import { openPromise, type Entry, type ZipFile } from "yauzl";
import * as XLSX from "xlsx";
import { excelDate, type Cell } from "../src/lib/import-tables.js";

type Walk = (bytes: number) => void | Promise<void>;
type Rel = { kind: string; path: string };
export interface ExcelRow {
  position: number;
  cells: Map<number, Cell>;
}

const localName = (name: string) => name.slice(name.lastIndexOf(":") + 1);
const excelFormats: typeof XLSX.SSF = createRequire(import.meta.url)("xlsx").SSF;
const errors: Record<string, string> = {
  "0": "#NULL!", "7": "#DIV/0!", "15": "#VALUE!", "23": "#REF!",
  "29": "#NAME?", "36": "#NUM!", "42": "#N/A", "43": "#GETTING_DATA",
};

function partPath(from: string, target: string) {
  const path = target.startsWith("/") ? posix.normalize(target.slice(1)) : posix.join(posix.dirname(from), target);
  if (!path || path.startsWith("../") || path.includes("\\") || path.includes(":")) throw new Error("Некорректный путь внутри XLSX.");
  return path;
}

function xmlParser() {
  const parser = new SaxesParser();
  parser.on("doctype", () => { throw new Error("DTD в XLSX не поддерживается."); });
  parser.on("error", error => { throw error; });
  return parser;
}

async function* xml<T>(zip: ZipFile, entry: Entry, parser: SaxesParser, ready: T[], signal: AbortSignal, walked: Walk) {
  signal.throwIfAborted();
  const stream = await zip.openReadStreamPromise(entry);
  const stop = () => { stream.destroy(); };
  signal.addEventListener("abort", stop, { once: true });
  let decoder: TextDecoder | undefined;
  try {
    for await (const piece of stream) {
      const chunk = piece as Buffer;
      signal.throwIfAborted();
      decoder ??= new TextDecoder(chunk[0] === 0xff && chunk[1] === 0xfe ? "utf-16le" :
        chunk[0] === 0xfe && chunk[1] === 0xff ? "utf-16be" : "utf-8");
      parser.write(decoder.decode(chunk, { stream: true }));
      await walked(chunk.length);
      yield* ready.splice(0);
    }
    signal.throwIfAborted();
    if (decoder) parser.write(decoder.decode());
    parser.close();
    yield* ready;
  } finally {
    signal.removeEventListener("abort", stop);
    stream.destroy();
  }
}

export class XlsxStream {
  readonly sheets = new Map<string, string>();
  private readonly formatCodes = new Map<number, string>();
  private readonly styles: number[] = [];
  private readonly dateFormats = new Map<number, string | null>();
  private date1904 = false;
  private strings?: StatementSync;
  private sharedPath?: string;
  private readonly cache = new Map<number, string>();
  private cacheBytes = 0;

  private constructor(private readonly zip: ZipFile, private readonly entries: Map<string, Entry>) {}

  static async open(path: string, signal: AbortSignal) {
    const zip = await openPromise(path, { autoClose: false });
    const entries = new Map<string, Entry>();
    try {
      for await (const entry of zip.eachEntry()) {
        signal.throwIfAborted();
        if (entries.has(entry.fileName)) throw new Error("В XLSX повторяется имя компонента.");
        if (entries.size >= 65_536) throw new Error("В XLSX слишком много компонентов.");
        entries.set(entry.fileName, entry);
      }
      const book = new XlsxStream(zip, entries);
      await book.metadata(signal);
      return book;
    } catch (error) {
      zip.close();
      throw error;
    }
  }

  close() { this.zip.close(); }

  get expandedBytes() {
    let count = 0;
    for (const entry of this.entries.values()) count += entry.uncompressedSize;
    return count;
  }

  get hasSharedStrings() { return this.sharedPath !== undefined; }

  private async tags(part: string, signal: AbortSignal, open: (tag: SaxesTagPlain) => void, close?: (name: string) => void) {
    const entry = this.entries.get(part);
    if (!entry) return;
    const parser = xmlParser();
    parser.on("opentag", open);
    if (close) parser.on("closetag", tag => close(localName(tag.name)));
    for await (const _ of xml(this.zip, entry, parser, [], signal, () => {})) { /* metadata callbacks */ }
  }

  private async relationships(part: string, rels: string, signal: AbortSignal) {
    const links = new Map<string, Rel>();
    await this.tags(rels, signal, tag => {
      const { Id, Target, Type, TargetMode } = tag.attributes;
      if (localName(tag.name) === "Relationship" && Id && Type && Target && TargetMode !== "External") {
        links.set(Id, { kind: Type.split("/").at(-1)!, path: partPath(part, Target) });
      }
    });
    return links;
  }

  private async metadata(signal: AbortSignal) {
    const root = await this.relationships("", "_rels/.rels", signal);
    const workbook = [...root.values()].find(rel => rel.kind === "officeDocument")?.path ?? "xl/workbook.xml";
    const relations = await this.relationships(workbook, posix.join(posix.dirname(workbook), "_rels", posix.basename(workbook) + ".rels"), signal);
    await this.tags(workbook, signal, ({ name, attributes }) => {
      if (localName(name) === "workbookPr") this.date1904 = /^(?:1|true)$/.test(attributes.date1904);
      if (localName(name) === "sheet") {
        const relationship = attributes["r:id"] ?? Object.entries(attributes).find(([key]) => key.endsWith(":id"))?.[1];
        const target = relationship && relations.get(relationship);
        if (target && target.kind === "worksheet" && attributes.name) this.sheets.set(attributes.name, target.path);
      }
    });
    if (!this.sheets.size) throw new Error("В XLSX не найдены листы с ячейками.");
    this.sharedPath = [...relations.values()].find(rel => rel.kind === "sharedStrings")?.path;
    const styleFile = [...relations.values()].find(rel => rel.kind === "styles")?.path;
    if (!styleFile) return;
    let cellStyles = false;
    await this.tags(styleFile, signal, ({ name, attributes }) => {
      switch (localName(name)) {
        case "numFmt": this.formatCodes.set(Number(attributes.numFmtId), attributes.formatCode); break;
        case "cellXfs": cellStyles = true; break;
        case "xf": if (cellStyles) this.styles.push(Number(attributes.numFmtId)); break;
      }
    }, name => { if (name === "cellXfs") cellStyles = false; });
  }

  async loadStrings(db: DatabaseSync, slot: number, signal: AbortSignal, walked: Walk, checkpoint: () => Promise<void>,
      needed?: ReadonlySet<number>) {
    const entry = this.sharedPath && this.entries.get(this.sharedPath);
    if (!entry || this.strings || needed?.size === 0) return;
    const table = "strings_" + slot;
    db.exec("CREATE TABLE " + table + "(i INTEGER PRIMARY KEY, value TEXT NOT NULL)");
    const insert = db.prepare("INSERT INTO " + table + "(i,value) VALUES (?,?)");
    const parser = xmlParser();
    const ready: string[] = [];
    let value = "", capture = false, phonetic = 0;
    parser.on("opentag", tag => {
      const name = localName(tag.name);
      if (name === "si") value = "";
      if (name === "rPh") phonetic++;
      if (name === "t" && !phonetic) capture = true;
    });
    const append = (text: string) => {
      if (capture) value += text;
      if (value.length > 32767) throw new Error("Слишком длинная строка в словаре XLSX.");
    };
    parser.on("text", append);
    parser.on("cdata", append);
    parser.on("closetag", tag => {
      const name = localName(tag.name);
      if (name === "si") ready.push(value);
      if (name === "t") capture = false;
      if (name === "rPh") phonetic--;
    });
    let index = 0, remaining = needed?.size ?? 0;
    db.exec("BEGIN");
    try {
      for await (const text of xml(this.zip, entry, parser, ready, signal, walked)) {
        if (!needed || needed.has(index)) {
          insert.run(index, text);
          if (needed && --remaining === 0) break;
        }
        index++;
        if (index % 4096 === 0) {
          db.exec("COMMIT");
          await checkpoint();
          db.exec("BEGIN");
        }
      }
      db.exec("COMMIT");
      if (remaining) throw new Error("В XLSX отсутствуют общие строки из образца.");
      this.strings = db.prepare("SELECT value FROM " + table + " WHERE i=?");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* The preceding batch may already have committed. */ }
      throw error;
    }
  }

  private shared(index: number) {
    if (this.cache.has(index)) return this.cache.get(index)!;
    const text = this.strings?.get(index)?.value;
    if (typeof text !== "string") throw new Error("Ячейка XLSX ссылается на отсутствующую общую строку.");
    const size = 64 + 2 * text.length;
    while (this.cacheBytes + size > 1024 * 1024) {
      const old = this.cache.keys().next().value!;
      this.cacheBytes -= 64 + 2 * this.cache.get(old)!.length;
      this.cache.delete(old);
    }
    this.cacheBytes += size;
    this.cache.set(index, text);
    return text;
  }

  private cell(type: string, style: number, raw: string): Cell {
    if (type === "s") return this.shared(Number(raw));
    if (type === "inlineStr" || type === "str" || type === "d") return raw;
    if (type === "b") return raw === "1" ? "true" : "false";
    if (type === "e") return errors[raw] ?? raw;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) return raw;
    if (!this.dateFormats.has(style)) {
      const format = this.styles[style];
      const code = this.formatCodes.get(format) ?? excelFormats.get_table()[format];
      this.dateFormats.set(style, code && excelFormats.is_date(code) ? code : null);
    }
    const code = this.dateFormats.get(style);
    return code ? excelDate({ t: "n", v: numeric, z: code, w: excelFormats.format(code, numeric) }, this.date1904, excelFormats) ?? numeric : numeric;
  }

  async *rows(sheet: string, signal: AbortSignal, walked: Walk, select: (row: number, column: number) => boolean,
      end = 1_048_575, values = true, sharedIndices?: Set<number>): AsyncGenerator<ExcelRow> {
    const name = this.sheets.get(sheet);
    const entry = name && this.entries.get(name);
    if (!entry) throw new Error("Лист «" + sheet + "» не найден.");
    const parser = xmlParser();
    const ready: ExcelRow[] = [];
    let row = -1, column = -1, style = 0, type = "", raw = "", reading = false, capture = false, found = false, phonetic = 0;
    let populated = false, rowBytes = 0;
    let cells = new Map<number, Cell>();
    parser.on("opentag", ({ name, attributes }) => {
      switch (localName(name)) {
        case "row":
          row = attributes.r ? Number(attributes.r) - 1 : row + 1;
          if (!Number.isInteger(row) || row < 0 || row >= 1_048_576) throw new Error("Некорректный номер строки XLSX.");
          column = -1;
          rowBytes = 0;
          cells = new Map();
          break;
        case "c":
          column = attributes.r ? XLSX.utils.decode_cell(attributes.r).c : column + 1;
          if (!Number.isInteger(column) || column < 0 || column >= 16_384) throw new Error("Некорректная колонка XLSX.");
          style = Number(attributes.s ?? 0);
          type = attributes.t ?? "n";
          reading = row <= end && select(row, column) && (!sharedIndices || type === "s");
          raw = "";
          found = false;
          populated = false;
          break;
        case "rPh": phonetic++; break;
        case "v": case "t":
          capture = reading && !phonetic;
          if (capture) found = true;
          break;
      }
    });
    const append = (text: string) => {
      if (!capture) return;
      populated ||= text.length > 0;
      if (!values) return;
      raw += text;
      rowBytes += text.length * 2;
      if (raw.length > 32767) throw new Error("Слишком длинное значение ячейки XLSX.");
      if (rowBytes > 16 * 1024 ** 2) throw new Error("Выбранные поля в строке XLSX занимают больше 16 МиБ.");
    };
    parser.on("text", append);
    parser.on("cdata", append);
    parser.on("closetag", tag => {
      switch (localName(tag.name)) {
        case "v": case "t": capture = false; break;
        case "rPh": phonetic--; break;
        case "c":
          if (found && (populated || type === "inlineStr" || type === "str")) {
            if (sharedIndices && type === "s") sharedIndices.add(Number(raw));
            else if (!sharedIndices) cells.set(column, values ? this.cell(type, style, raw) : 1);
          }
          reading = false;
          break;
        case "row": ready.push({ position: row, cells }); break;
      }
    });
    for await (const value of xml(this.zip, entry, parser, ready, signal, walked)) {
      if (value.position > end) break;
      yield value;
    }
  }
}

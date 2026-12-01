import { isBooleanValue, type ColumnType, type ParsedData } from "./loader.js";
import type { Cell } from "./import-tables.js";

export type Clean = { empty?: boolean; invalid?: boolean; duplicates?: boolean };
export type CleanupReading = { empty: number; invalid: number; duplicates: number };
export type Sort = { column: number; descending: boolean };
export type Edit = { row: number; column: number; value: Cell };
export type Field = { table: string; column: number };
export type Match = { table: string; left: number; right: number; keyType?: "text" | "numeric" | "date" | "datetime" | "boolean" };
export type JoinReading = { table: string; matched: number; unmatched: number; empty: number; multiple: number };
export interface Recipe {
  base: string;
  mode: "single" | "append" | "join";
  fields: Field[];
  append: { table: string; columns: number[] }[];
  joins: Match[];
  keepUnmatched: boolean;
  allowMultiple: boolean;
}

export const empty = (value: Cell | undefined) => value == null || (typeof value === "string" && !value.trim());
const number = (value: Cell) => Number(String(value).trim().replace(",", "."));
const decimal = /^[+-]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[+-]?\d+)?$/i;
const spreadsheetError = /^#(?:DIV\/0!|VALUE!|REF!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA)$/i;
const dateText = /^\d{4}-\d{2}-\d{2}$/;
const dateTimeText = /^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

export const numericCode = (value: string) => /^[+-]?0\d+$/.test(value) ||
  (/^[+-]?\d+$/.test(value) && !Number.isSafeInteger(Number(value)));

export function keyFor(value: Cell, type: ColumnType["type"] | "text"): string {
  if (value instanceof Date) {
    if (!Number.isFinite(+value)) return String(value);
    return type === "date" ? value.toISOString().slice(0, 10) : value.toISOString();
  }
  const str = String(value).trim();
  if (type === "boolean") {
    if (/^(?:true|yes|да)$/i.test(str)) return "true";
    if (/^(?:false|no|нет)$/i.test(str)) return "false";
  }
  if (type === "numeric" && Number.isFinite(number(value)) && !numericCode(str)) return String(number(value));
  if (type === "date" || type === "datetime") {
    const date = Date.parse(str);
    if (Number.isFinite(date)) {
      const iso = new Date(date).toISOString();
      return type === "date" ? iso.slice(0, 10) : iso;
    }
  }
  return str;
}

export function typeMatches(value: Cell, type: ColumnType["type"]): boolean {
  if (empty(value)) return true;
  const text = String(value).trim();
  if (spreadsheetError.test(text)) return false;
  if (type === "mixed" || type === "empty") return true;
  if (type === "string" || type === "ordinal") return typeof value === "string";
  if (type === "numeric") return (typeof value === "number" || decimal.test(text)) && Number.isFinite(number(value));
  if (type === "date" || type === "datetime") {
    if (value instanceof Date) return Number.isFinite(+value) &&
      (type === "datetime" || !(value.getHours() || value.getMinutes() || value.getSeconds() || value.getMilliseconds()));
    if (!dateText.test(text) && (type !== "datetime" || !dateTimeText.test(text))) return false;
    const day = text.slice(0, 10);
    const calendarDate = new Date(day + "T00:00:00Z");
    return Number.isFinite(+calendarDate) && calendarDate.toISOString().slice(0, 10) === day && Number.isFinite(Date.parse(text));
  }
  return isBooleanValue(value);
}

export function editValue(text: string, type: ColumnType["type"]): Cell {
  if (empty(text)) return null;
  if (type === "numeric" && decimal.test(text.trim()) && Number.isFinite(number(text)) && !numericCode(text.trim())) return number(text);
  return text;
}

const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

export function duplicateKey(columns: readonly ColumnType[], row: readonly Cell[]): string {
  return JSON.stringify(columns.map(({ type }, i) => {
    const value = row[i] ?? null;
    if (empty(value)) return null;
    if (!typeMatches(value, type)) return value;
    if (type === "numeric" && !numericCode(String(value).trim())) return number(value);
    if (type === "date" || type === "datetime" || type === "boolean") return keyFor(value, type);
    return value;
  }));
}

export function compareCells(x: Cell, y: Cell, type: ColumnType["type"], descending: boolean) {
  if (empty(x) || empty(y)) return Number(empty(x)) - Number(empty(y));
  const xValid = typeMatches(x, type), yValid = typeMatches(y, type);
  if (xValid !== yValid) return Number(yValid) - Number(xValid);
  const order = type === "numeric" && xValid && !numericCode(String(x).trim()) && !numericCode(String(y).trim())
    ? number(x) - number(y) : collator.compare(keyFor(x, type), keyFor(y, type));
  return descending ? -order : order;
}

export function workRows(
  data: ParsedData, clean: Clean, sort?: Sort, edits: readonly Edit[] = [], removed?: CleanupReading,
): Cell[][] {
  if (!clean.empty && !clean.invalid && !clean.duplicates && !sort && !edits.length) return data.rows;
  const copies = new Map<number, Cell[]>();
  for (const edit of edits) {
    const original = data.rows[edit.row];
    if (!original) continue;
    const row = copies.get(edit.row) ?? [...original];
    row[edit.column] = edit.value;
    copies.set(edit.row, row);
  }
  const seen = new Set<string>();
  const rows: Cell[][] = [];
  for (const [index, original] of data.rows.entries()) {
    const row = copies.get(index) ?? original;
    if (clean.empty && row.every(empty)) {
      if (removed) removed.empty++;
      continue;
    }
    if (clean.invalid && data.columnTypes.some((column, i) => !typeMatches(row[i], column.type))) {
      if (removed) removed.invalid++;
      continue;
    }
    if (clean.duplicates) {
      const key = duplicateKey(data.columnTypes, row);
      if (seen.has(key)) {
        if (removed) removed.duplicates++;
        continue;
      }
      seen.add(key);
    }
    rows.push(row);
  }
  if (sort) {
    const { column, descending } = sort;
    const type = data.columnTypes[column]?.type ?? "mixed";
    rows.sort((a, b) => compareCells(a[column], b[column], type, descending));
  }
  return rows;
}

export const headerKey = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");

export function uniqueHeaders(headers: readonly string[]): string[] {
  const labels = headers.map((header, i) => header.trim() || "Колонка " + (i + 1));
  const reserved = new Set(labels.map(headerKey));
  const used = new Set<string>();
  return labels.map(original => {
    let name = original;
    let index = 2;
    if (used.has(headerKey(name))) {
      do name = original + " (" + index++ + ")";
      while (reserved.has(headerKey(name)) || used.has(headerKey(name)));
    }
    used.add(headerKey(name));
    return name;
  });
}

export function resultHeaders(recipe: Recipe, tables: Map<string, ParsedData>): string[] {
  return uniqueHeaders(recipe.fields.map(({ table, column }) => tables.get(table)?.headers[column]?.trim() || "Колонка " + (column + 1)));
}

export function withUniqueHeaders(data: ParsedData): ParsedData {
  const headers = uniqueHeaders(data.headers);
  return { ...data, headers, columnTypes: data.columnTypes.map((column, i) => ({ ...column, name: headers[i] })) };
}

export type OutputColumnNames = Partial<Record<number, string>>;

export function withOutputColumnNames(data: ParsedData, names?: OutputColumnNames): ParsedData {
  if (!names || !Object.keys(names).length) return data;
  const headers = data.headers.map((header, index) => names[index] ?? header);
  return { ...data, headers, columnTypes: data.columnTypes.map((column, index) => ({ ...column, name: headers[index] })) };
}

export function* composeRows(recipe: Recipe, tables: Map<string, ParsedData>, readings: JoinReading[] = []): Generator<Cell[]> {
  const base = tables.get(recipe.base);
  if (!base) throw new Error("Выберите основную таблицу.");
  const project = (row: Cell[]) => recipe.fields.map(field => field.table === recipe.base ? row[field.column] ?? null : null);
  if (recipe.mode !== "join") {
    for (const row of base.rows) yield project(row);
    if (recipe.mode === "append") {
      for (const item of recipe.append) {
        const table = tables.get(item.table)!;
        for (const row of table.rows) yield item.columns.map(column => row[column] ?? null);
      }
    }
    return;
  }

  const joins = recipe.joins.map(match => {
    const right = tables.get(match.table)!;
    const type = match.keyType ?? "text";
    const index = new Map<string, Cell[][]>();
    for (const row of right.rows) {
      const value = row[match.right];
      if (empty(value)) continue;
      const key = keyFor(value, type);
      const bucket = index.get(key);
      if (bucket) bucket.push(row);
      else index.set(key, [row]);
    }
    const reading = { table: match.table, matched: 0, unmatched: 0, empty: 0, multiple: 0 };
    readings.push(reading);
    return { ...match, type, index, reading, name: right.fileName };
  });
  const values = new Map<string, Cell[]>();
  function* expand(i: number, matches: (Cell[][] | undefined)[]): Generator<Cell[]> {
    const join = joins[i];
    if (!join) {
      yield recipe.fields.map(field => values.get(field.table)?.[field.column] ?? null);
      return;
    }
    const rows = matches[i];
    if (rows) {
      for (const match of rows) {
        values.set(join.table, match);
        yield* expand(i + 1, matches);
      }
    } else {
      values.delete(join.table);
      yield* expand(i + 1, matches);
    }
  }
  for (const row of base.rows) {
    const matches = joins.map(join => {
      const value = row[join.left];
      if (empty(value)) {
        join.reading.empty++;
        return undefined;
      }
      const found = join.index.get(keyFor(value, join.type));
      if (!found) join.reading.unmatched++;
      else {
        join.reading.matched++;
        if (found.length > 1) join.reading.multiple++;
      }
      return found;
    });
    if (!recipe.keepUnmatched && matches.some(found => !found)) continue;
    const repeat = matches.findIndex(found => (found?.length ?? 0) > 1);
    if (!recipe.allowMultiple && repeat >= 0) {
      const join = joins[repeat];
      throw new Error(`В «${join.name}» ключ «${String(row[join.left]).slice(0, 72)}» найден ${matches[repeat]!.length} раз. Выберите уникальный ключ или разрешите несколько совпадений.`);
    }
    values.set(recipe.base, row);
    yield* expand(0, matches);
  }
}

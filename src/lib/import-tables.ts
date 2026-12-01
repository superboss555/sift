import * as XLSX from "xlsx";
import { inferColumnTypes, type LoadOptions, type ParsedData, buildParsedData, loadFile } from "./loader.js";
import { BROWSER_CSV_MAX_BYTES, LARGE_CSV_BROWSER_MESSAGE } from "./csv-limits.js";

export type Cell = ParsedData["rows"][number][number];
export type Range = XLSX.Range;
type Point = XLSX.CellAddress;

export interface WorkbookSource {
  workbook: XLSX.WorkBook;
  format: "xlsx" | "xls";
}

export async function readWorkbook(file: File): Promise<WorkbookSource> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellNF: true, cellStyles: true });
  return { workbook, format: file.name.toLowerCase().endsWith(".xls") ? "xls" : "xlsx" };
}

export const rangeLabel = XLSX.utils.encode_range;

export function parseRange(value: string): Range {
  if (!/^\$?[a-z]{1,3}\$?[1-9]\d{0,6}(?::\$?[a-z]{1,3}\$?[1-9]\d{0,6})?$/i.test(value.trim())) {
    throw new Error("Укажите диапазон в формате A1:D25.");
  }
  const range = XLSX.utils.decode_range(value.trim().toUpperCase());
  if (range.s.r > range.e.r || range.s.c > range.e.c || range.e.r >= 1_048_576 || range.e.c >= 16_384) {
    throw new Error("Проверьте порядок ячеек и границы листа Excel.");
  }
  return range;
}

type PositionedCell = Point & { value: Cell };
function sheetCells(sheet: XLSX.WorkSheet): PositionedCell[] {
  const cells: PositionedCell[] = [];
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith("!") || cell.v === undefined || cell.v === null) continue;
    const value = cell.t === "e" ? cell.w || "#VALUE!" : typeof cell.v === "boolean" ? String(cell.v) : cell.v as Cell;
    if (typeof value === "string" && !value.trim()) continue;
    cells.push({ ...XLSX.utils.decode_cell(address), value });
  }
  return cells;
}

function rowSignature(cells: PositionedCell[]): string {
  return [...cells].sort((a, b) => a.c - b.c).map(cell => {
    const { value } = cell;
    const type = typeof value === "string" && !Number.isNaN(Number(value)) ? "number" : typeof value;
    return cell.c + ":" + type;
  }).join(",");
}

function splitBlocks(cells: PositionedCell[]): Range[] {
  const range: Range = { s: { r: Infinity, c: Infinity }, e: { r: -1, c: -1 } };
  const occupiedRows = new Set<number>();
  const occupiedColumns = new Set<number>();
  const byRow = new Map<number, PositionedCell[]>();
  for (const cell of cells) {
    occupiedRows.add(cell.r);
    occupiedColumns.add(cell.c);
    const row = byRow.get(cell.r);
    if (row) row.push(cell);
    else byRow.set(cell.r, [cell]);
    range.s.r = Math.min(range.s.r, cell.r);
    range.s.c = Math.min(range.s.c, cell.c);
    range.e.r = Math.max(range.e.r, cell.r);
    range.e.c = Math.max(range.e.c, cell.c);
  }

  const rowBreaks: number[] = [];
  let previous = -1;
  for (const row of [...occupiedRows].sort((a, b) => a - b)) {
    if (previous >= 0 && row - previous > 1) {
      const before = rowSignature(byRow.get(previous)!);
      const after = rowSignature(byRow.get(row)!);
      // A single gap inside a run of similarly typed data rows can be an empty record.
      if (row - previous > 2 || before !== after || !/:(number|object)/.test(after)) rowBreaks.push(row);
    }
    previous = row;
  }
  const columnBreaks: number[] = [];
  previous = -1;
  for (const column of [...occupiedColumns].sort((a, b) => a - b)) {
    if (previous >= 0 && column - previous > 1) columnBreaks.push(column);
    previous = column;
  }
  const axis = columnBreaks.length ? "c" : "r";
  const breaks = axis === "r" ? rowBreaks : columnBreaks;
  if (!breaks.length) return [range];

  const groups: PositionedCell[][] = Array.from({ length: breaks.length + 1 }, () => []);
  for (const cell of cells) {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (cell[axis] < breaks[mid]) high = mid;
      else low = mid + 1;
    }
    groups[low].push(cell);
  }
  return groups.filter(group => group.length).flatMap(splitBlocks);
}

export function detectWorkbookTables(source: WorkbookSource): { sheet: string; range: Range }[] {
  return source.workbook.SheetNames.flatMap(sheet => {
    const cells = sheetCells(source.workbook.Sheets[sheet]);
    return cells.length ? splitBlocks(cells)
      .sort((a, b) => a.s.r - b.s.r || a.s.c - b.s.c)
      .map(range => ({ sheet, range })) : [];
  });
}

const formattedCells = new WeakMap<XLSX.WorkSheet, { row: number; column: number; text: string }[]>();
export function excelDate(cell: XLSX.CellObject, date1904: boolean, excelFormats = XLSX.SSF) {
  if (cell.t !== "n" || typeof cell.v !== "number" || typeof cell.z !== "string" || !excelFormats.is_date(cell.z)) return;
  const format = cell.z.replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, "");
  const hasTime = /h|s|am\/pm|\[m+\]/i.test(format);
  if (hasTime && !/y|d|m{3,}/i.test(format)) return cell.w;
  const date = excelFormats.parse_date_code(cell.v, { date1904 });
  if (!date) return cell.w;
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = String(date.y).padStart(4, "0") + "-" + pad(date.m) + "-" + pad(date.d);
  const fraction = Math.min(999, Math.round(date.u * 1000));
  if (hasTime) return day + "T" + pad(date.H) + ":" + pad(date.M) + ":" + pad(date.S) +
    (fraction ? "." + String(fraction).padStart(3, "0") : "");
  return day;
}

function restoreFormattedCells(sheet: XLSX.WorkSheet, range: Range, values: Cell[][], date1904: boolean) {
  let overrides = formattedCells.get(sheet);
  if (!overrides) {
    overrides = [];
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!")) continue;
      const text = cell.t === "e" ? cell.w || "#VALUE!" : excelDate(cell, date1904);
      if (text === undefined) continue;
      const { r, c } = XLSX.utils.decode_cell(address);
      overrides.push({ row: r, column: c, text });
    }
    formattedCells.set(sheet, overrides);
  }
  for (const { row, column, text } of overrides) {
    if (row < range.s.r || row > range.e.r || column < range.s.c || column > range.e.c) continue;
    values[row - range.s.r][column - range.s.c] = text;
  }
}

function solidFill(cell: XLSX.CellObject | undefined): string | undefined {
  const style = cell?.s;
  const color = style?.fgColor;
  if (style?.patternType !== "solid" || !color) return;
  if (typeof color.rgb === "string") return color.rgb;
  if (typeof color.theme === "number") return `theme:${color.theme}:${color.tint ?? 0}`;
  if (typeof color.indexed === "number") return `indexed:${color.indexed}`;
}

function hasFormattedHeader(sheet: XLSX.WorkSheet, range: Range, values: Cell[][]): boolean {
  if (values.length < 2) return false;
  const at = (row: number, column: number) => sheet[XLSX.utils.encode_cell({ r: range.s.r + row, c: range.s.c + column })] as XLSX.CellObject | undefined;
  const columns: number[] = [];
  let headerFill: string | undefined;
  for (const [column, value] of values[0].entries()) {
    if (value == null || value === "") continue;
    if (typeof value !== "string" || !/\p{L}/u.test(value)) return false;
    const fill = solidFill(at(0, column));
    if (!fill || (headerFill && headerFill !== fill)) return false;
    headerFill = fill;
    columns.push(column);
  }
  if (columns.length < 2) return false;
  // A header fill must stand out from the body, including banded Excel rows.
  const sample = values.slice(1, 9);
  const hasBody = sample.some(row => columns.some(column => row[column] != null && row[column] !== ""));
  return hasBody && sample.every((_, index) => columns.every(column => solidFill(at(index + 1, column)) !== headerFill));
}

export function readRange(source: WorkbookSource, name: string, sheet: string, range: Range, options: LoadOptions = {}): ParsedData {
  // Ranges with very large empty areas would allocate a dense grid in SheetJS.
  if ((range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1) > 16_000_000) {
    throw new Error("Диапазон Excel слишком широк для обработки в браузере. Разделите его на таблицы.");
  }
  const worksheet = source.workbook.Sheets[sheet];
  const values = XLSX.utils.sheet_to_json<Cell[]>(worksheet, {
    header: 1, range, raw: true, defval: null, blankrows: true,
  }).map(row => row.map(cell => typeof cell === "boolean" ? String(cell) : cell));
  restoreFormattedCells(worksheet, range, values, Boolean(source.workbook.Workbook?.WBProps?.date1904));
  return buildParsedData(values, options, name, "", false, source.format, hasFormattedHeader(worksheet, range, values));
}

export async function readBrowserCsv(file: File, options: LoadOptions): Promise<ParsedData> {
  if (file.size > BROWSER_CSV_MAX_BYTES) throw new Error(LARGE_CSV_BROWSER_MESSAGE);
  return loadFile(file, options);
}

export function withRows(data: ParsedData, rows: Cell[][]): ParsedData {
  return { ...data, rows, rowCount: rows.length, columnTypes: inferColumnTypes(data.headers, rows) };
}

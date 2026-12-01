import type { MergePlan } from "../src/lib/merge-plan.js";
import { parseRange } from "../src/lib/import-tables.js";
import { headerKey } from "../src/lib/prepare-data.js";

const formats = new Set(["csv", "xlsx", "xls"]);
const types = new Set(["numeric", "string", "mixed", "empty", "date", "datetime", "boolean", "ordinal"]);
const keyTypes = new Set(["numeric", "text", "date", "datetime", "boolean"]);
const id = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]{1,90}$/.test(value);
const bool = (value: unknown): value is boolean => typeof value === "boolean";
const index = (value: unknown, width: number, skip = false): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= (skip ? -1 : 0) && value < width;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const column = (value: MergePlan["columns"][number]) => value && typeof value.name === "string" && value.name.length <= 32767 &&
  types.has(value.type) && typeof value.numericRatio === "number" && value.numericRatio >= 0 && value.numericRatio <= 1;
const invalid = () => { throw new Error("Некорректная схема объединения таблиц."); };

/** The browser sends source IDs. Only the server can resolve them to local paths. */
export function validateMergePlan(input: unknown): MergePlan {
  const plan = input as MergePlan;
  if (!plan || plan.version !== 1 || !Array.isArray(plan.sources) || !plan.sources.length ||
      !Array.isArray(plan.groups) || !Array.isArray(plan.columns) || !plan.columns.length ||
      plan.columns.length > 2048 || !plan.columns.every(col => column(col) && col.name.trim()) ||
      new Set(plan.columns.map(col => headerKey(col.name))).size !== plan.columns.length || !Array.isArray(plan.edits) ||
      !plan.clean || !plan.recipe || (plan.directory !== undefined && !id(plan.directory))) invalid();

  const physical = new Map<string, number>();
  for (const source of plan.sources) {
    if (!source || !id(source.table) || physical.has(source.table) || !id(source.file) ||
        !formats.has(source.format) || !bool(source.hasHeaders) || !bool(source.dropFirstRow) ||
        (source.hasHeaders && source.dropFirstRow) || !Array.isArray(source.columns) ||
        !source.columns.length || source.columns.length > 2048 || !source.columns.every(column)) invalid();
    if (source.format === "csv") {
      if (!["auto", ",", ";", "\t", "tab", "|"].includes(source.delimiter) || source.sheet || source.range) invalid();
    } else {
      if (!text(source.sheet, 255) || !text(source.range, 32)) invalid();
      const bounds = parseRange(source.range!);
      if (bounds.e.c - bounds.s.c + 1 !== source.columns.length) invalid();
    }
    physical.set(source.table, source.columns.length);
  }

  const width = new Map(physical);
  const groupIDs = new Set<string>();
  for (const group of plan.groups) {
    if (!group || !id(group.table) || groupIDs.has(group.table) ||
        !Array.isArray(group.parts) || !group.parts.length) invalid();
    const parts = new Set<string>();
    const length = group.parts[0]?.columns?.length;
    if (!length) invalid();
    for (const part of group.parts) {
      const fields = part && physical.get(part.table);
      if (!fields || parts.has(part.table) || !Array.isArray(part.columns) || part.columns.length !== length ||
          !part.columns.every(field => index(field, fields))) invalid();
      parts.add(part.table);
    }
    groupIDs.add(group.table);
    width.set(group.table, length);
  }

  const recipe = plan.recipe;
  const baseWidth = width.get(recipe.base);
  if (!baseWidth || !["single", "append", "join"].includes(recipe.mode) ||
      !bool(recipe.keepUnmatched) || !bool(recipe.allowMultiple) ||
      !Array.isArray(recipe.fields) || recipe.fields.length !== plan.columns.length ||
      !Array.isArray(recipe.append) || !Array.isArray(recipe.joins) ||
      (recipe.mode === "append") !== Boolean(recipe.append.length) ||
      (recipe.mode === "join") !== Boolean(recipe.joins.length)) invalid();
  const joined = new Set([recipe.base]);
  const appended = new Set([recipe.base]);
  for (const join of recipe.joins) {
    const right = join && width.get(join.table);
    if (!right || joined.has(join.table) || !index(join.left, baseWidth!) ||
        !index(join.right, right) || !join.keyType || !keyTypes.has(join.keyType)) invalid();
    joined.add(join.table);
  }
  for (const append of recipe.append) {
    const right = append && width.get(append.table);
    if (!right || appended.has(append.table) || !Array.isArray(append.columns) ||
        append.columns.length !== plan.columns.length || !append.columns.some(field => field >= 0) ||
        !append.columns.every(field => index(field, right, true))) invalid();
    appended.add(append.table);
  }
  for (const field of recipe.fields) {
    const fields = field && width.get(field.table);
    if (!fields || !index(field.column, fields) || !joined.has(field.table) && !appended.has(field.table)) invalid();
  }
  for (const key of ["empty", "invalid", "duplicates"] as const) {
    if (plan.clean[key] !== undefined && !bool(plan.clean[key])) invalid();
  }
  if (plan.sort !== undefined && (!plan.sort || !index(plan.sort.column, plan.columns.length) || !bool(plan.sort.descending))) invalid();
  for (const edit of plan.edits) {
    if (!edit || !text(edit.row, 32_768) || !/^[\w:|.-]+$/.test(edit.row) ||
        !index(edit.column, plan.columns.length) ||
        !(edit.value === null || typeof edit.value === "string" && edit.value.length <= 262144 ||
        typeof edit.value === "number" && Number.isFinite(edit.value))) invalid();
  }
  return plan;
}

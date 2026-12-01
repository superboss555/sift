import type { Cell } from "./import-tables.js";
import type { ParsedData } from "./loader.js";
import { columnProfile, joinKeyType } from "./column-alignment.js";
import { headerKey, keyFor, type Match, type Recipe } from "./prepare-data.js";

type Group = { tables: string[]; headers: string[]; rowCount: number };
export type GroupedImport = {
  main: Group;
  extra: Group;
  match: Match & { keyType: NonNullable<Match["keyType"]> };
  matched: number;
};

export const MAX_PREPARED_CELLS = 8_000_000;

function columnByName(data: ParsedData, name: string) {
  return data.headers.findIndex(header => headerKey(header) === headerKey(name));
}

function rowKey(value: Cell | undefined, type: NonNullable<Match["keyType"]>) {
  return value == null || (typeof value === "string" && !value.trim()) ? undefined : keyFor(value, type);
}

/** A recommendation covers every loaded table and keeps all rows from the main group. */
export function suggestGroupedImport(data: Map<string, ParsedData>): GroupedImport | undefined {
  if (data.size < 3) return;
  const groups = new Map<string, Group>();
  for (const [id, table] of data) {
    const names = table.headers.map(headerKey);
    if (!table.hasHeaders || !table.rows.length || names.includes("") || new Set(names).size !== names.length) return;
    const types = names.map((name, column) => {
      const kind = columnProfile(table, column).kind;
      return [name, kind];
    });
    if (types.some(([, kind]) => kind === "mixed" || kind === "empty")) return;
    const signature = JSON.stringify(types.sort(([a], [b]) => a.localeCompare(b, "ru")));
    const group = groups.get(signature) ?? { tables: [], headers: table.headers, rowCount: 0 };
    group.tables.push(id);
    group.rowCount += table.rows.length;
    if (group.rowCount * group.headers.length > MAX_PREPARED_CELLS) return;
    groups.set(signature, group);
    if (groups.size > 2) return;
  }
  if (groups.size !== 2) return;
  const [main, extra] = [...groups.values()].sort((a, b) => b.rowCount - a.rowCount);
  if (main.rowCount * (main.headers.length + extra.headers.length - 1) > MAX_PREPARED_CELLS) return;
  const mainData = data.get(main.tables[0])!;
  const extraData = data.get(extra.tables[0])!;
  const candidates: GroupedImport[] = [];
  for (const [left, name] of main.headers.entries()) {
    const right = columnByName(extraData, name);
    if (right < 0) continue;
    const pair = { table: extra.tables[0], left, right };
    const keyType = joinKeyType(mainData, extraData, pair);
    if (!keyType) continue;
    const keys = new Set<string>();
    let unique = true;
    for (const id of extra.tables) {
      const table = data.get(id)!;
      const column = columnByName(table, name);
      for (const row of table.rows) {
        const key = rowKey(row[column], keyType);
        if (!key || keys.has(key)) { unique = false; break; }
        keys.add(key);
      }
      if (!unique) break;
    }
    if (!unique || keys.size < 2) continue;
    const found = new Set<string>();
    let matched = 0;
    for (const id of main.tables) {
      const table = data.get(id)!;
      const column = columnByName(table, name);
      for (const row of table.rows) {
        const key = rowKey(row[column], keyType);
        if (key !== undefined && keys.has(key)) {
          found.add(key);
          matched++;
        }
      }
    }
    if (found.size === keys.size) candidates.push({ main, extra, match: { ...pair, keyType }, matched });
  }
  if (candidates.length === 1) return candidates[0];
}

export function groupInputs(plan: GroupedImport, input: Map<string, ParsedData>, keepUnmatched: boolean) {
  const data = new Map<string, ParsedData>();
  for (const group of [plan.main, plan.extra]) {
    const first = input.get(group.tables[0])!;
    const identity = group.tables[0];
    if (group.rowCount * group.headers.length > MAX_PREPARED_CELLS) {
      throw new Error("В группе слишком много ячеек. Уберите часть таблиц или полей при ручной сборке.");
    }
    const rows: Cell[][] = [];
    for (const id of group.tables) {
      const table = input.get(id)!;
      const columns = group.headers.map(name => columnByName(table, name));
      for (const row of table.rows) rows.push(columns.map(column => row[column] ?? null));
    }
    data.set(identity, { ...first, headers: group.headers, rows, rowCount: rows.length });
  }
  const base = plan.main.tables[0];
  const extra = plan.extra.tables[0];
  const fields = plan.main.headers.map((_, column) => ({ table: base, column }));
  fields.push(...plan.extra.headers.flatMap((_, column) => column === plan.match.right ? [] : [{ table: extra, column }]));
  const recipe: Recipe = { base, mode: "join", fields, append: [], joins: [plan.match], keepUnmatched, allowMultiple: false };
  return { recipe, data };
}

export function suggestGroupedImportWithUnrelated(data: Map<string, ParsedData>): GroupedImport | undefined {
  const full = suggestGroupedImport(data);
  if (full || data.size < 4) return full;

  const namesByTable = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const [id, table] of data) {
    const names = new Set(table.headers.map(headerKey).filter(Boolean));
    namesByTable.set(id, names);
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // Exclude only tables with no shared named field. Keep ambiguous links for manual review.
  const related = new Map([...data].filter(([id]) => [...namesByTable.get(id)!].some(name => counts.get(name)! > 1)));
  if (related.size < data.size) return suggestGroupedImport(related);
}

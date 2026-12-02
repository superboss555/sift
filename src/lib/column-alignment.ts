import type { ParsedData } from "./loader.js";
import type { Cell } from "./import-tables.js";
import { headerKey, keyFor, numericCode, type Field, type Match } from "./prepare-data.js";

type Kind = "numeric" | "code" | "string" | "date" | "datetime" | "boolean" | "mixed" | "empty";
type Profile = { kind: Kind; count: number; values: Set<string>; examples: string[] };
export const kinds: Record<Kind, string> = {
  numeric: "число", code: "код", string: "текст", date: "дата", datetime: "дата и время",
  boolean: "логический", mixed: "смешанный", empty: "пустой",
};

const SAMPLE = 256;
const profiles = new WeakMap<ParsedData, Profile[]>();
function valueKind(cell: Exclude<Cell, null>, value: string): Kind {
  if (cell instanceof Date) return cell.getHours() || cell.getMinutes() || cell.getSeconds() ? "datetime" : "date";
  if (typeof cell === "number") return Number.isSafeInteger(cell) || !Number.isInteger(cell) ? "numeric" : "code";
  if (/^(?:true|false|yes|no|да|нет)$/i.test(value)) return "boolean";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))) return "date";
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value))) return "datetime";
  if (numericCode(value)) return "code";
  if (/^[+-]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[+-]?\d+)?$/i.test(value) &&
      Number.isFinite(Number(value.replace(",", ".")))) return "numeric";
  return "string";
}

export function columnProfile(data: ParsedData, column: number): Profile {
  let columns = profiles.get(data);
  if (!columns) profiles.set(data, columns = []);
  if (columns[column]) return columns[column];
  const rows = Math.min(SAMPLE, data.rows.length);
  const sample: { cell: Exclude<Cell, null>; text: string }[] = [];
  const found = new Set<Kind>();
  for (let i = 0; i < rows; i++) {
    const index = rows === 1 ? 0 : Math.round(i * (data.rows.length - 1) / (rows - 1));
    const cell = data.rows[index][column];
    if (cell == null) continue;
    const text = cell instanceof Date && Number.isFinite(+cell) ? cell.toISOString() : String(cell).trim();
    if (!text) continue;
    found.add(valueKind(cell, text));
    sample.push({ cell, text });
  }
  let kind: Kind = "empty";
  if (found.size === 1) kind = [...found][0];
  else if (found.size > 1) {
    kind = found.size === 2 && found.has("code") && found.has("numeric") ? "code" : "mixed";
  }
  const inferred = data.columnTypes[column]?.type;
  if (inferred === "mixed" || (kind === "numeric" && inferred !== "numeric")) kind = "mixed";
  const examples = [...new Set(sample.map(value => value.text))].slice(0, 3);
  const values = new Set(sample.map(({ cell, text }) => {
    if (cell instanceof Date && !Number.isFinite(+cell)) return text;
    return keyFor(cell, kind === "numeric" || kind === "datetime" || kind === "date" || kind === "boolean" ? kind : "text");
  }));
  return columns[column] = { kind, count: sample.length, values, examples };
}

function compatible(first: Profile, second: Profile) {
  return first.kind === second.kind || first.kind === "empty" || second.kind === "empty";
}

function overlap(first: Profile, second: Profile) {
  let shared = 0;
  for (const value of first.values) if (second.values.has(value)) shared++;
  return shared;
}

function confident(first: Profile, second: Profile) {
  if (first.kind !== second.kind || first.kind === "mixed" || first.kind === "empty") return false;
  const shared = overlap(first, second);
  return first.count >= 3 && second.count >= 3 && shared >= 2 &&
    shared >= 0.8 * Math.max(first.values.size, second.values.size);
}

export function sameAppendSchema(base: ParsedData, source: ParsedData) {
  if (!base.hasHeaders || !source.hasHeaders || base.headers.length !== source.headers.length ||
      !base.rows.length || !source.rows.length) return false;
  const columns = new Map(base.headers.map((name, column) => [headerKey(name), column]));
  if (columns.size !== base.headers.length) return false;
  const names = source.headers.map(headerKey);
  if (new Set(names).size !== names.length) return false;
  return names.every((name, column) => {
    const left = columns.get(name);
    if (!name || /^col_\d+$/.test(name) || left === undefined) return false;
    const kind = columnProfile(base, left).kind;
    return kind !== "mixed" && kind !== "empty" && kind === columnProfile(source, column).kind;
  });
}

export const fieldId = ({ table, column }: Field) => table + ":" + column;

type Target = { field: Field; profiles: Profile[]; label: string };
export type AppendChoice = "auto" | "new" | "omit" | string;
export interface AppendReview {
  column: number;
  decision: AppendChoice;
  effective: Field | "omit";
  targetChoices: Field[];
  related?: Field;
  reason: string;
}

/** All unassigned columns become new fields. Deliberately skipped columns and missing cells stay absent. */
export function planAppend(
  base: string, sources: string[], data: Map<string, ParsedData>, visible: (field: Field) => boolean,
  decisions: ReadonlyMap<string, AppendChoice>,
) {
  const targets: Target[] = [];
  const rules = new Map<string, AppendReview[]>();
  const matches = new Map<string, Map<string, number>>();
  const headers = (table: string) => data.get(table)!.headers;

  for (const table of [base, ...sources]) {
    const origin = data.get(table)!;
    const sameSchema = table !== base && sameAppendSchema(data.get(base)!, origin);
    const existing = [...targets];
    const arranged = new Map<string, number>();
    const controls: AppendReview[] = [];
    const columns = origin.headers.flatMap((_, column) => visible({ table, column }) ? [column] : []);
    const manual = new Map<string, number>();
    for (const column of columns) {
      const decision = decisions.get(fieldId({ table, column }));
      if (!decision || decision === "auto" || decision === "new" || decision === "omit") continue;
      const target = existing.find(item => fieldId(item.field) === decision);
      if (target && !manual.has(decision) && target.profiles.every(profile => compatible(profile, columnProfile(origin, column)))) {
        manual.set(decision, column);
      }
    }
    for (const column of columns) {
      const field = { table, column };
      const profile = columnProfile(origin, column);
      const label = headerKey(headers(table)[column]);
      const matching = label ? existing.filter(item => item.label === label) : [];
      const decision = table === base ? "new" : decisions.get(fieldId(field)) ?? "auto";
      const available = existing.filter(target => target.profiles.every(other => compatible(profile, other)));
      const schemaTarget = sameSchema ? matching.find(item => item.field.table === base) : undefined;
      const related = schemaTarget ?? matching.find(item => available.includes(item)) ?? matching[0];
      let target: Target | undefined;
      let reason = "";
      if (decision === "omit") {
        controls.push({ column, decision, effective: "omit", targetChoices: available.map(item => item.field), reason: "Столбец пропущен по вашему выбору." });
        continue;
      }
      if (decision === "auto") {
        if (!schemaTarget && (matching.length > 1 || (matching.length && columns.some(i => i !== column && headerKey(headers(table)[i]) === label)))) {
          reason = "Есть несколько одноимённых полей. Проверьте, куда относятся значения.";
        } else if (related && !available.includes(related)) {
          reason = "Одноимённый столбец имеет другой тип. Значения вынесены отдельно.";
        } else if (related && (schemaTarget || related.profiles.every(other => confident(profile, other)))) {
          const id = fieldId(related.field);
          if (!arranged.has(id) && !manual.has(id)) {
            target = related;
            reason = schemaTarget ? "Совпали названия и типы во всей таблице." : "Совпали название, тип и большинство примеров.";
          } else reason = "Поле уже занято другим столбцом этой таблицы.";
        } else if (related) {
          reason = "Одного названия мало. Проверьте примеры и выберите, объединять ли столбцы.";
        } else reason = "Столбец добавится в результат со своим названием.";
      } else if (decision === "new") {
        reason = "Значения останутся в отдельном столбце.";
      } else {
        target = available.find(item => fieldId(item.field) === decision && manual.get(decision) === column);
        reason = target ? "Столбцы сопоставлены вручную." : "Выбранное поле занято или недоступно. Значения сохранены отдельно.";
      }
      if (target) target.profiles.push(profile);
      else {
        target = { field, profiles: [profile], label };
        targets.push(target);
      }
      arranged.set(fieldId(target.field), column);
      controls.push({ column, decision, effective: target.field, related: related?.field,
        targetChoices: available.map(item => item.field), reason });
    }
    rules.set(table, controls);
    matches.set(table, arranged);
  }

  const fields = targets.map(target => target.field);
  const append = sources.map(table => ({
    table, columns: fields.map(field => matches.get(table)!.get(fieldId(field)) ?? -1),
  }));
  return { fields, append, rules };
}

export function suggestJoin(base: ParsedData, right: ParsedData): Pick<Match, "left" | "right"> {
  let best = { left: -1, right: -1, evidence: 0 };
  let tied = false;
  for (const [left, name] of base.headers.entries()) {
    const key = headerKey(name);
    if (!key || base.headers.some((other, index) => index !== left && headerKey(other) === key)) continue;
    const candidates = right.headers.flatMap((header, index) => headerKey(header) === key ? [index] : []);
    if (candidates.length !== 1) continue;
    const rightColumn = candidates[0];
    const first = columnProfile(base, left);
    const second = columnProfile(right, rightColumn);
    if (first.kind !== second.kind || first.kind === "mixed" || second.values.size !== second.count) continue;
    const evidence = overlap(first, second);
    if (evidence > best.evidence) {
      best = { left, right: rightColumn, evidence };
      tied = false;
    } else if (evidence && evidence === best.evidence) tied = true;
  }
  return tied ? { left: -1, right: -1 } : { left: best.left, right: best.right };
}

export function joinKeyType(base: ParsedData, right: ParsedData, match: Match): Match["keyType"] {
  const first = columnProfile(base, match.left);
  const second = columnProfile(right, match.right);
  if (!compatible(first, second)) return undefined;
  if (first.kind === "numeric" && second.kind === "numeric") return "numeric";
  if (first.kind === "date" || first.kind === "datetime" || first.kind === "boolean") return first.kind;
  return "text";
}

import type { Cell } from "./import-tables.js";
import type { ColumnType } from "./loader.js";
import type { Clean, CleanupReading, JoinReading, Recipe, Sort } from "./prepare-data.js";

export interface MergeSource {
  table: string;
  file: string;
  format: "csv" | "xlsx" | "xls";
  sheet?: string;
  range?: string;
  delimiter: string;
  hasHeaders: boolean;
  dropFirstRow: boolean;
  columns: ColumnType[];
}

export interface MergeGroup {
  table: string;
  parts: { table: string; columns: number[] }[];
}

export interface MergeEdit {
  row: string;
  column: number;
  value: Exclude<Cell, Date>;
}

export interface MergePlan {
  version: 1;
  sources: MergeSource[];
  groups: MergeGroup[];
  recipe: Recipe;
  columns: ColumnType[];
  clean: Clean;
  sort?: Sort;
  edits: MergeEdit[];
  directory?: string;
}

export interface MergeRow {
  id: string;
  values: Cell[];
}

export interface MergeProgress {
  stage: "reading" | "indexing" | "sorting" | "charts" | "export";
  bytes: number;
  rows: number;
  workBytes: number;
  processedInput?: number;
  totalInput?: number;
  resumedRows?: number;
  batch?: string;
  charts?: number;
  inputRows?: number;
  directCsv?: boolean;
  packetRows?: number;
  final?: { joins: JoinReading[]; removed: CleanupReading };
}

export interface MergePreview {
  rows: MergeRow[];
  joins: JoinReading[];
  removed: CleanupReading;
  complete: boolean;
  bytes: number;
  workBytes: number;
}

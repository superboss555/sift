import { mkdir, mkdtemp, readdir, realpath, rm, stat, statfs } from "node:fs/promises";
import { join, sep } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { setImmediate as yieldEventLoop } from "node:timers/promises";
import type { MergePlan, MergeProgress, MergeRow } from "../src/lib/merge-plan.js";
import { compareCells, duplicateKey, empty, keyFor, typeMatches, type CleanupReading, type JoinReading } from "../src/lib/prepare-data.js";
import { checkMergeFile, MergeInputs, type LocalMergeFile, type SelectedRow } from "./merge-input.js";
import { externalSort } from "./merge-sort.js";

const MiB = 1024 ** 2;
export interface MergeExecution {
  directory: string;
  executable: string;
  memoryBytes: number;
  maxWorkBytes?: number;
  signal: AbortSignal;
  portionRows?: () => number;
  control?: (progress: MergeProgress) => void | Promise<void>;
}

interface Lookup {
  count(key: string): number;
  find(key: string): Iterable<SelectedRow>;
}

export class MergeRows {
  readonly joins: JoinReading[] = [];
  readonly removed: CleanupReading = { empty: 0, invalid: 0, duplicates: 0 };
  readonly progress: MergeProgress & { inputRows: number } = { stage: "reading", bytes: 0, rows: 0, workBytes: 0, inputRows: 0 };
  private pending = 0;
  private last = 0;
  private readonly needed = new Map<string, Set<number>>();
  private readonly databasePath: string;
  private database?: DatabaseSync;
  private opened?: Promise<DatabaseSync>;
  private strings?: DatabaseSync;
  private openedStrings?: Promise<DatabaseSync>;
  private readonly inputs: MergeInputs;
  private memoryIndexBytes = 0;

  private constructor(private readonly plan: MergePlan, private readonly files: Map<string, LocalMergeFile>,
      private readonly options: MergeExecution, private readonly temp: string) {
    this.databasePath = join(temp, "index.sqlite");
    const recipe = plan.recipe;
    for (const field of recipe.fields) this.need(field.table, field.column);
    for (const append of recipe.append) for (const i of append.columns) if (i >= 0) this.need(append.table, i);
    for (const match of recipe.joins) {
      this.need(recipe.base, match.left);
      this.need(match.table, match.right);
    }
    this.inputs = new MergeInputs(options.executable, files, () => this.dictionary(),
      options.signal, () => this.checkpoint(true), options.memoryBytes);
  }

  static async open(plan: MergePlan, files: Map<string, LocalMergeFile>, options: MergeExecution) {
    if (!Number.isFinite(options.memoryBytes) || options.memoryBytes < 16 * MiB) {
      throw new Error("Для объединения нужно не менее 16 МиБ рабочего бюджета.");
    }
    const used = new Set(plan.sources.map(source => source.file));
    for (const id of used) {
      const file = files.get(id);
      if (!file) throw new Error("Источник схемы недоступен. Откройте файлы заново.");
      await checkMergeFile(file);
    }
    options.signal.throwIfAborted();
    await mkdir(options.directory, { recursive: true });
    const directory = await realpath(options.directory);
    const volume = await statfs(directory);
    if (volume.bavail * volume.bsize < 16 * MiB) throw new Error("На рабочем диске недостаточно свободного места.");
    const temp = await mkdtemp(join(directory, "sift-merge-"));
    return new MergeRows(plan, files, options, temp);
  }

  private need(table: string, index: number) {
    let set = this.needed.get(table);
    if (!set) this.needed.set(table, set = new Set());
    set.add(index);
  }

  private openDB(path: string) {
    return import("node:sqlite").then(({ DatabaseSync }) => {
      const db = new DatabaseSync(path);
      db.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=FILE; PRAGMA cache_size=-" +
        Math.floor(Math.min(this.options.memoryBytes / 8, 32 * MiB) / 1024));
      if (this.options.maxWorkBytes !== undefined) db.exec("PRAGMA max_page_count=" +
        Math.max(1, Math.floor(this.options.maxWorkBytes / 4096)));
      return db;
    });
  }

  private db() {
    return this.opened ??= this.openDB(this.databasePath).then(db => this.database = db);
  }

  private dictionary() {
    return this.openedStrings ??= this.openDB(join(this.temp, "strings.sqlite")).then(db => this.strings = db);
  }

  async checkpoint(force = false) {
    this.options.signal.throwIfAborted();
    if (!force && ++this.pending < Math.min(2048, this.options.portionRows?.() || 2048)) return;
    this.pending = 0;
    await yieldEventLoop(undefined, { signal: this.options.signal });
    const now = Date.now();
    if (force || now - this.last >= 200) {
      this.last = now;
      const room = await statfs(this.temp);
      if (room.bavail * room.bsize < 16 * MiB) throw new Error("На рабочем диске осталось слишком мало места.");
      const names = await readdir(this.temp);
      let bytes = 0;
      for (const name of names) bytes += (await stat(join(this.temp, name)).catch(() => undefined))?.size ?? 0;
      this.progress.workBytes = bytes;
      if (this.options.maxWorkBytes !== undefined && bytes > this.options.maxWorkBytes) {
        throw new Error("Исчерпан предел места для рабочего объединения.");
      }
    }
    await this.options.control?.({ ...this.progress });
  }

  private walked = (bytes: number) => {
    this.progress.bytes += bytes;
    return this.checkpoint();
  };

  async close() {
    this.inputs.close();
    this.database?.close();
    this.strings?.close();
    if (this.temp.split(sep).at(-1)?.startsWith("sift-merge-")) {
      await rm(this.temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }

  private async *table(table: string): AsyncGenerator<SelectedRow> {
    const group = this.plan.groups.find(value => value.table === table);
    const needed = [...(this.needed.get(table) ?? [])].sort((a, b) => a - b);
    for (const part of group?.parts ?? [{ table, columns: undefined }]) {
      const source = this.plan.sources.find(value => value.table === part.table)!;
      const projection = part.columns;
      const columns = projection ? [...new Set(needed.map(index => projection[index]))].sort((a, b) => a - b) : needed;
      for await (const row of this.inputs.rows(source, columns, this.walked)) {
        this.progress.inputRows++;
        if (!projection) yield row;
        else yield { id: row.id, cells: Object.fromEntries(needed.map(i => [i, row.cells[projection[i]]])) };
      }
    }
  }

  private async lookup(slot: number, table: string, column: number,
      type: NonNullable<MergePlan["recipe"]["joins"][number]["keyType"]>): Promise<Lookup> {
    const memory = new Map<string, SelectedRow[]>();
    const prefix = "join_" + slot;
    const limit = Math.min(this.options.memoryBytes / 4, 128 * MiB);
    let db: DatabaseSync | undefined, insert: StatementSync | undefined, increment: StatementSync | undefined;
    let sequence = 0;
    const put = (key: string, row: SelectedRow, serialized = JSON.stringify(row)) => {
      insert!.run(key, sequence++, serialized);
      increment!.run(key);
    };
    const spill = async () => {
      db = await this.db();
      db.exec("CREATE TABLE " + prefix + "(key TEXT, sequence INTEGER, row TEXT, PRIMARY KEY(key, sequence)) WITHOUT ROWID;" +
        "CREATE TABLE " + prefix + "_counts(key TEXT PRIMARY KEY, n INTEGER) WITHOUT ROWID;");
      insert = db.prepare("INSERT INTO " + prefix + " VALUES (?,?,?)");
      increment = db.prepare("INSERT INTO " + prefix + "_counts VALUES (?,1) ON CONFLICT DO UPDATE SET n=n+1");
      db.exec("BEGIN");
      for (const [key, rows] of memory) {
        for (const row of rows) {
          put(key, row);
          if (sequence % 4096 === 0) await flush();
        }
        memory.delete(key);
      }
    };
    const flush = async () => {
      db!.exec("COMMIT");
      await this.checkpoint(true);
      db!.exec("BEGIN");
    };
    let memoryBytes = 0;
    try {
      for await (const row of this.table(table)) {
        await this.checkpoint();
        const value = row.cells[column];
        if (empty(value)) continue;
        const key = keyFor(value, type);
        const serialized = JSON.stringify(row);
        const size = 192 + 2 * key.length + 3 * Buffer.byteLength(serialized);
        if (!db && this.memoryIndexBytes + memoryBytes + size > limit) await spill();
        if (db) {
          put(key, row, serialized);
          if (sequence % 4096 === 0) await flush();
        } else {
          let bucket = memory.get(key);
          if (!bucket) memory.set(key, bucket = []);
          bucket.push(row);
          memoryBytes += size;
        }
      }
      if (db) db.exec("COMMIT");
      else this.memoryIndexBytes += memoryBytes;
    } catch (error) {
      try { db?.exec("ROLLBACK"); } catch { /* A previous batch may already have committed. */ }
      throw error;
    }
    if (!db) return { count: key => memory.get(key)?.length ?? 0, find: key => memory.get(key) ?? [] };
    const count = db.prepare("SELECT n FROM " + prefix + "_counts WHERE key=?");
    const find = db.prepare("SELECT row FROM " + prefix + " WHERE key=? ORDER BY sequence");
    return {
      count: key => Number(count.get(key)?.n ?? 0),
      *find(key) { for (const record of find.iterate(key)) yield JSON.parse(String(record.row)) as SelectedRow; },
    };
  }

  private async *compose(): AsyncGenerator<MergeRow> {
    const recipe = this.plan.recipe;
    const indexes: Lookup[] = [];
    if (recipe.joins.length) {
      this.progress.stage = "indexing";
      await this.checkpoint(true);
      for (const [i, match] of recipe.joins.entries()) {
        this.joins.push({ table: match.table, matched: 0, unmatched: 0, empty: 0, multiple: 0 });
        indexes.push(await this.lookup(i, match.table, match.right, match.keyType!));
      }
    }
    this.progress.stage = this.plan.sort ? "sorting" : "reading";
    await this.checkpoint(true);
    const chosen = new Map<string, SelectedRow>();
    const project = () => ({
      id: [...chosen.values()].map(row => row.id).join("|"),
      values: recipe.fields.map(field => chosen.get(field.table)?.cells[field.column] ?? null),
    });
    const expand = function* (keys: (string | undefined)[], i: number): Generator<MergeRow> {
      if (i === indexes.length) {
        yield project();
        return;
      }
      const { table } = recipe.joins[i];
      const key = keys[i];
      if (key === undefined) {
        chosen.delete(table);
        yield* expand(keys, i + 1);
      } else {
        for (const row of indexes[i].find(key)) {
          chosen.set(table, row);
          yield* expand(keys, i + 1);
        }
      }
    };
    for await (const base of this.table(recipe.base)) {
      await this.checkpoint();
      const keys: (string | undefined)[] = [];
      let repeated = -1, repetitions = 0;
      for (const [i, match] of recipe.joins.entries()) {
        const value = base.cells[match.left];
        const key = empty(value) ? undefined : keyFor(value, match.keyType!);
        const count = key === undefined ? 0 : indexes[i].count(key);
        const reading = this.joins[i];
        if (key === undefined) reading.empty++;
        else if (!count) reading.unmatched++;
        else reading.matched++;
        if (count > 1) {
          reading.multiple++;
          if (repeated < 0) { repeated = i; repetitions = count; }
        }
        keys.push(count > 0 ? key : undefined);
      }
      if (!recipe.keepUnmatched && keys.includes(undefined)) continue;
      if (!recipe.allowMultiple && repeated >= 0) {
        const match = recipe.joins[repeated];
        const name = this.plan.sources.find(source => source.table === match.table)?.columns[match.right]?.name ?? match.table;
        throw new Error("В «" + name + "» ключ «" + String(base.cells[match.left]).slice(0, 72) +
          "» найден " + repetitions + " раз. Выберите уникальный ключ или разрешите несколько совпадений.");
      }
      chosen.clear();
      chosen.set(recipe.base, base);
      yield* expand(keys, 0);
    }
    for (const item of recipe.append) {
      for await (const row of this.table(item.table)) {
        await this.checkpoint();
        yield { id: row.id, values: item.columns.map(column => row.cells[column] ?? null) };
      }
    }
  }

  private async *cleaned(): AsyncGenerator<MergeRow> {
    const { clean, edits, columns } = this.plan;
    const changes = new Map<string, typeof edits>();
    for (const edit of edits) {
      let cells = changes.get(edit.row);
      if (!cells) changes.set(edit.row, cells = []);
      cells.push(edit);
    }
    let db: DatabaseSync | undefined, seen: StatementSync | undefined;
    if (clean.duplicates) {
      db = await this.db();
      db.exec("CREATE TABLE seen(key TEXT PRIMARY KEY) WITHOUT ROWID");
      seen = db.prepare("INSERT OR IGNORE INTO seen VALUES (?)");
    }
    let size = 0;
    try {
      for await (const row of this.compose()) {
        await this.checkpoint();
        for (const edit of changes.get(row.id) ?? []) row.values[edit.column] = edit.value;
        if (clean.empty && row.values.every(empty)) { this.removed.empty++; continue; }
        if (clean.invalid && columns.some((column, i) => !typeMatches(row.values[i], column.type))) {
          this.removed.invalid++; continue;
        }
        if (seen) {
          if (size++ % 4096 === 0) {
            if (size > 1) db!.exec("COMMIT");
            db!.exec("BEGIN");
          }
          if (seen.run(duplicateKey(columns, row.values)).changes === 0) { this.removed.duplicates++; continue; }
        }
        yield row;
      }
    } finally {
      if (size) db!.exec("COMMIT");
    }
  }

  async *rows(): AsyncGenerator<MergeRow> {
    const { sort, columns } = this.plan;
    try {
      const rows = sort ? externalSort(this.cleaned(), this.temp, this.options.memoryBytes / 2,
        (a, b) => compareCells(a.values[sort.column], b.values[sort.column], columns[sort.column].type, sort.descending),
        () => this.checkpoint(true)) : this.cleaned();
      for await (const row of rows) {
        if (this.progress.stage !== "charts") {
          this.progress.stage = "charts";
          await this.checkpoint(true);
        }
        this.progress.rows++;
        await this.checkpoint();
        yield row;
      }
      for (const id of new Set(this.plan.sources.map(source => source.file))) await checkMergeFile(this.files.get(id)!);
      this.progress.final = { joins: this.joins.map(join => ({ ...join })), removed: { ...this.removed } };
      await this.checkpoint(true);
    } catch (error) {
      const message = (error as Error).message || "";
      if (/(?:ENOSPC|SQLITE_FULL|database or disk is full)/i.test(message)) {
        throw new Error("На рабочем диске закончилась память для объединения. Выберите другую папку.");
      }
      throw error;
    }
  }
}

import { reportIssue, responseError, SiftError } from "./lib/diagnostics.js";
import { collectMemoryStats, formatBytes, type MemoryStats } from "./lib/memory.js";
import { BROWSER_CSV_MAX_BYTES } from "./lib/csv-limits.js";
import { inferColumnTypes, type LoadOptions, type ParsedData } from "./lib/loader.js";
import type { PreparedFileIdentity } from "./lib/storage.js";
import {
  detectWorkbookTables, parseRange, rangeLabel, readBrowserCsv, readRange, readWorkbook, withRows,
  type Cell, type Range, type WorkbookSource,
} from "./lib/import-tables.js";
import { composeRows, editValue, headerKey, resultHeaders, uniqueHeaders, withOutputColumnNames, withUniqueHeaders, workRows,
  type Clean, type CleanupReading, type Edit, type Field, type JoinReading, type OutputColumnNames, type Recipe, type Sort } from "./lib/prepare-data.js";
import { columnProfile, fieldId, joinKeyType, kinds, planAppend, sameAppendSchema, suggestJoin, type AppendChoice } from "./lib/column-alignment.js";
import { groupInputs, MAX_PREPARED_CELLS, suggestGroupedImportWithUnrelated, suggestLargeGroupedImport, type GroupedImport } from "./lib/grouped-import.js";
import type { MergeEdit, MergeGroup, MergePlan, MergePreview } from "./lib/merge-plan.js";
import { inspectImportCsv, nativeAvailable, pickImportFiles, readImportFile,
  registerProjectImport, exportMergeUrl, inspectImportWorkbook, pickMergeDirectory, previewMerge, profileImportWorkbook, renameMerge,
  type NativeImportFile, type NativePreview } from "./native-stream.js";

type InputFile = File | NativeImportFile;
interface Source {
  id: string;
  name: string;
  size: number;
  projectPath?: string;
  workbook?: WorkbookSource;
  streamed?: { sheets: string[]; complete: boolean };
  file?: File;
  native?: NativeImportFile;
  active?: NativePreview;
  identity?: PreparedFileIdentity;
  tables: Table[];
  memory?: MemoryStats;
}
interface Table {
  id: string;
  source: Source;
  sheet?: string;
  range?: Range;
  data: ParsedData;
  full?: ParsedData;
  options: LoadOptions;
  provisional?: boolean;
  sampleOnly?: boolean;
}

export type PreparedSelection = {
  key: string;
  data: ParsedData;
  fileIdentity?: PreparedFileIdentity;
  joins?: JoinReading[];
  columnNames?: OutputColumnNames;
  native?: { id: string; active: boolean; header: boolean; delimiter: string; columns: number[] };
  merge?: { id: string; plan: MergePlan; preview: MergePreview; restored?: boolean };
};
export const nativeData = (preview: NativePreview, header: boolean, delimiter: string): ParsedData => ({
  headers: preview.headers,
  rows: preview.rows,
  columnTypes: inferColumnTypes(preview.headers, preview.rows),
  rowCount: preview.rows.length,
  columnCount: preview.headers.length,
  fileName: preview.name,
  hasHeaders: header,
  detectedHeaders: header,
  dropFirstRow: false,
  delimiter: preview.delimiter,
  delimiterAuto: delimiter === "auto",
  sourceFormat: "csv",
});

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const safe = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!
));
const showValue = (value: Cell | undefined) => value instanceof Date && Number.isFinite(+value) ? value.toISOString() : value ?? "";
const fmt = new Intl.NumberFormat("ru-RU");
const PAGE = 20;
const PREVIEW_ROWS = 30;
const PREVIEW_COLS = 64;
const XLSX_FULL_PREVIEW_MAX_BYTES = 16 * 1024 ** 2;
const XLSX_BROWSER_MAX_EXPANDED_BYTES = 128 * 1024 ** 2;
const typeLabel = { numeric: "число", date: "дата", datetime: "дата и время", boolean: "логический",
  ordinal: "порядковый", string: "текст", mixed: "смешанный", empty: "пустой" };
const delimiterOptions = [["auto", "Авто"], [",", "Запятая"], [";", "Точка с запятой"], ["\t", "Табуляция"], ["|", "Вертикальная черта"]];
const FILE_CHUNK_BYTES = 1024 ** 2;

async function sameContents(first: File, second: File) {
  if (first === second) return true;
  if (first.size !== second.size) return false;
  for (let offset = 0; offset < first.size; offset += FILE_CHUNK_BYTES) {
    const end = offset + FILE_CHUNK_BYTES;
    const [a, b] = await Promise.all([first.slice(offset, end).arrayBuffer(), second.slice(offset, end).arrayBuffer()]);
    const left = new Uint8Array(a);
    const right = new Uint8Array(b);
    if (!left.every((byte, i) => byte === right[i])) return false;
  }
  return true;
}

async function fileDigest(file: File) {
  // Hash fixed-size parts to record the original file without keeping another copy in IndexedDB.
  const parts = new Uint8Array(Math.ceil(file.size / FILE_CHUNK_BYTES) * 32);
  for (let index = 0; index * FILE_CHUNK_BYTES < file.size; index++) {
    const chunk = await file.slice(index * FILE_CHUNK_BYTES, (index + 1) * FILE_CHUNK_BYTES).arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", chunk);
    parts.set(new Uint8Array(hash), index * 32);
  }
  const digest = await crypto.subtle.digest("SHA-256", parts);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function options(items: [string | number, string][], selected: string | number) {
  return items.map(([value, label]) => `<option value="${safe(value)}"${value === selected ? " selected" : ""}>${safe(label)}</option>`).join("");
}

function importHelp(label: string, message: string) {
  return `<button type="button" class="info-icon import-help" data-tooltip="${safe(message)}" aria-label="${safe(label)}. ${safe(message)}">?</button>`;
}

function guidedSelect(id: string, label: string, message: string, attributes: string, choices: string) {
  return `<div class="import-control">
    <div class="import-caption"><label for="${id}">${safe(label)}</label>${importHelp(label, message)}</div>
    <select id="${id}" ${attributes}>${choices}</select>
  </div>`;
}

const rangeHelp = "Укажите верхнюю левую и нижнюю правую ячейки, например A1:D25. Включите строку заголовков, если она есть.";

function rangeField(id: string, value?: string) {
  return `<div class="import-control">
    <div class="import-caption"><label for="${id}">Диапазон</label>${importHelp("Диапазон Excel", rangeHelp)}</div>
    <input id="${id}" data-range aria-describedby="${id}-error" placeholder="A1:D25"${value === undefined ? "" : ` value="${safe(value)}"`}>
  </div>`;
}

function rangeError(input: HTMLInputElement, message = "") {
  const note = document.getElementById(input.id + "-error");
  if (!note) return;
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
  note.textContent = message;
  return note;
}

function grid(data: ParsedData, rows: Cell[][], offset = 0, edit = false) {
  const headers = data.headers.slice(0, edit ? data.headers.length : PREVIEW_COLS);
  return `<div class="table-wrapper import-grid" tabindex="0" role="region" aria-label="Данные таблицы"><table>
    <thead><tr>${edit ? '<th scope="col">Строка</th>' : ""}${headers.map(name => `<th scope="col">${safe(name)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((row, i) => `<tr>${edit ? `<th scope="row">${fmt.format(offset + i + 1)}</th>` : ""}${headers.map((name, column) => {
      const value = safe(showValue(row[column]));
      return edit
        ? `<td><input class="import-cell" data-cell="result" data-row="${offset + i}" data-column="${column}"
             aria-label="${safe(name)}, строка ${offset + i + 1}" value="${value}"></td>`
        : `<td>${value}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>
    ${headers.length < data.headers.length ? `<p class="import-note">Первые ${headers.length} из ${data.headers.length} колонок</p>` : ""}`;
}

function tableFields(data: ParsedData): [number, string][] {
  return uniqueHeaders(data.headers).map((name, i) => [i, name]);
}

function metric(value: string, label: string, tone = "") {
  return `<div class="metric ${tone}"><span class="value">${safe(value)}</span><span class="label">${safe(label)}</span></div>`;
}

const modeCards = [
  { id: "single", title: "Одна таблица", description: "Взять данные из одной таблицы", help: "Укажите нужную таблицу и выберите столбцы, которые появятся в диаграммах." },
  { id: "append", title: "Добавить строки", description: "Сложить похожие таблицы друг под другом", help: "Подходит, когда в таблицах одинаковые по смыслу поля, но разные записи. Например, списки заказов за два месяца." },
  { id: "join", title: "Соединить по ключу", description: "Добавить сведения к тем же записям", help: "Подходит, когда в другой таблице есть дополнительные сведения о тех же объектах. Например, заказ и его доставка соединяются по ID заказа." },
] as const;

function modeDrawing(mode: Recipe["mode"]) {
  const block = (className: string) => `<span class="import-mini-table ${className}"><i></i><i></i><i></i><i></i></span>`;
  const first = block("start");
  const second = block("added");
  return `<span aria-hidden="true" class="import-mode-drawing import-mode-${mode}">
    ${first}${mode === "single" ? "" : '<span class="import-mini-plus">+</span>' + second}
    <span class="import-mini-arrow">→</span><span class="import-mini-output">${first}${mode === "single" ? "" : second}</span></span>`;
}

function cleanControls(data: ParsedData, clean: Clean, sort?: Sort) {
  return `<fieldset class="import-options"><legend>Очистка и сортировка
    ${importHelp("Очистка и сортировка", "Пустая строка не имеет ни одного значения. Ошибка типа — например, текст в числовом столбце. Полные дубликаты совпадают во всех итоговых столбцах. При сортировке пустые значения идут в конец.")}</legend>
    <label><input type="checkbox" data-action="result-empty" ${clean.empty ? "checked" : ""}> Удалить пустые строки</label>
    <label><input type="checkbox" data-action="result-invalid" ${clean.invalid ? "checked" : ""}> Удалить строки с неверным типом</label>
    <label><input type="checkbox" data-action="result-duplicates" ${clean.duplicates ? "checked" : ""}> Удалить полные дубликаты</label>
    <label>Сортировать <select data-action="result-sort">${options([[-1, "Без сортировки"], ...tableFields(data)], sort?.column ?? -1)}</select></label>
    ${sort ? `<label>Порядок <select data-action="result-order">${options([["asc", "По возрастанию"], ["desc", "По убыванию"]], sort.descending ? "desc" : "asc")}</select></label>` : ""}
    </fieldset>`;
}

export class ImportWorkspace {
  private sources: Source[] = [];
  private base = "";
  private editing = "";
  private mode: Recipe["mode"] = "single";
  private selected = new Set<string>();
  private hidden = new Set<string>();
  private joins = new Map<string, { left: number; right: number }>();
  private mapping = new Map<string, AppendChoice>();
  private keepUnmatched = true;
  private allowMultiple = false;
  private suggested = false;
  private suggestionCache?: { entries: [string, ParsedData][]; plan?: GroupedImport };
  private result?: PreparedSelection;
  private resultEditing = false;
  private resultEdits: Edit[] = [];
  private resultClean: Clean = {};
  private resultSort?: Sort;
  private resultPage = 0;
  private sourcePage = 0;
  private batchBusy = false;
  private prepareBusy = false;
  private revision = 0;
  private useDisk = false;
  private mergeDirty = false;
  private mergeEdits: MergeEdit[] = [];
  private mergeDirectory?: { id?: string; name: string };
  private mergeRequest?: AbortController;
  private pickerOpen = false;
  private readonly upload = el("page-upload");
  private readonly prepare = el("page-prepare");
  private readonly editor = el("prepare-editor");
  private readonly preview = el("result");
  private readonly input = el<HTMLInputElement>("file-input");
  private readonly next = el<HTMLButtonElement>("next-btn");
  private readonly finish = el<HTMLButtonElement>("prepare-next");
  private readonly status = el("prepare-status");
  private readonly drop = el("drop-zone");

  constructor(private readonly apply: (result: PreparedSelection) => Promise<void>) {
    this.drop.addEventListener("click", event => { if (event.target !== this.input) void this.pick(); });
    this.input.addEventListener("change", () => {
      const files = Array.from(this.input.files ?? []);
      this.input.value = "";
      void this.add(files.map(file => ({ name: file.name, open: async () => file })));
    });
    this.drop.addEventListener("dragover", event => {
      event.preventDefault();
      this.drop.classList.add("dragover");
    });
    this.drop.addEventListener("dragleave", () => this.drop.classList.remove("dragover"));
    this.drop.addEventListener("drop", event => {
      event.preventDefault();
      this.drop.classList.remove("dragover");
      void this.add(Array.from(event.dataTransfer?.files ?? []).map(file => ({ name: file.name, open: async () => file })));
    });
    document.addEventListener("paste", event => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!this.upload.classList.contains("active") || !files.length) return;
      event.preventDefault();
      void this.add(files.map(file => ({ name: file.name, open: async () => file })));
    });
    this.next.addEventListener("click", () => this.openPrepare());
    el("prepare-back").addEventListener("click", () => {
      if (this.prepareBusy) return;
      this.prepare.classList.remove("active");
      this.upload.classList.add("active");
      this.refreshPreviews();
      window.scrollTo(0, 0);
    });
    this.finish.addEventListener("click", () => void this.build(true));
    el("prepare-cancel-merge").addEventListener("click", () => this.mergeRequest?.abort());
    this.preview.addEventListener("click", event => void this.previewClick(event.target as HTMLElement));
    this.preview.addEventListener("input", event => {
      const input = event.target as HTMLInputElement;
      if (input.matches("input[data-range][aria-invalid]")) rangeError(input);
    });
    el("prepare-sources").addEventListener("click", event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-table]");
      if (!button || this.prepareBusy) return;
      this.editing = button.dataset.table!;
      this.sourcePage = 0;
      this.renderEditor();
      const source = el<HTMLDetailsElement>("source-table-editor");
      source.open = true;
      source.scrollIntoView({ block: "nearest" });
    });
    this.editor.addEventListener("click", event => this.editorClick(event.target as HTMLElement));
    this.editor.addEventListener("change", event => this.editorChange(event.target as HTMLInputElement));
    this.refreshPreviews();
  }

  async addProject(items: { path: string; name: string }[]) {
    const useNative = await nativeAvailable;
    await this.add(items.map(({ path, name }) => ({ name, projectPath: path, open: async () => {
      if (useNative) return registerProjectImport(path);
      const response = await fetch("/api/read-file?path=" + encodeURIComponent(path));
      if (!response.ok) throw await responseError(response);
      return new File([await response.blob()], name);
    } })));
  }

  isProjectFileLoaded(path: string, fileKey?: string) {
    return this.sources.some(source => source.projectPath === path ||
      Boolean(fileKey && [source.native?.fileKey, source.active?.fileKey, source.identity?.fileKey].includes(fileKey)));
  }

  private async pick() {
    if (this.pickerOpen || this.batchBusy) return;
    this.pickerOpen = true;
    try {
      if (!await nativeAvailable) {
        this.input.click();
        return;
      }
      try {
        const { files, errors } = await pickImportFiles();
        for (const issue of errors) reportIssue(issue.code, "Открытие «" + issue.name + "»", new SiftError(issue));
        await this.add(files.map(file => ({ name: file.name, open: async () => file })), errors.map(error => error.name + " — " + error.message));
      } catch (error) {
        this.input.click();
        this.showError("Выбор через ядро недоступен. Для больших CSV можно выбрать файл из проекта после сборки ядра.", error, "Выбор файлов");
      }
    } finally {
      this.pickerOpen = false;
    }
  }

  showError(message: string, cause: unknown = message, operation = "Импорт данных") {
    const block = el("error");
    block.style.display = message ? "block" : "none";
    block.textContent = message;
    if (message && cause !== null) reportIssue("SIFT_IMPORT", operation, cause);
  }

  private async alreadyLoaded(file: File | undefined, native: NativeImportFile | undefined, readFile: () => Promise<File>) {
    const name = file?.name ?? native!.name;
    const size = file?.size ?? native!.fileBytes;
    let incomingDigest: string | undefined;
    for (const source of this.sources) {
      const registered = source.native ?? source.active;
      if (native?.fileKey && native.fileKey === source.identity?.fileKey) return true;
      if (native && registered) {
        if (native.id === registered.id || (native.fileKey && native.fileKey === registered.fileKey)) return true;
        continue;
      }
      if (source.name !== name || source.size !== size) continue;
      if (source.identity?.digest) {
        incomingDigest ??= await fileDigest(await readFile());
        if (source.identity.digest === incomingDigest) return true;
        continue;
      }
      const other = source.file ?? (registered ? await readImportFile(registered).catch(() => undefined) : undefined);
      if (other && await sameContents(await readFile(), other).catch(() => false)) return true;
    }
    return false;
  }

  private async rememberFileIdentity(source: Source) {
    if (source.identity) return source.identity;
    const registered = source.native ?? source.active;
    const file = source.file ?? (registered ? await readImportFile(registered).catch(() => undefined) : undefined);
    const digest = file && await fileDigest(file).catch(() => undefined);
    if (digest || registered?.fileKey) {
      source.identity = { size: source.size, digest, fileKey: registered?.fileKey };
    }
    return source.identity;
  }

  private async add(tasks: { name: string; projectPath?: string; open: () => Promise<InputFile> }[], errors: string[] = []) {
    if (this.batchBusy || !tasks.length && !errors.length) return;
    this.batchBusy = true;
    this.showError("");
    this.next.disabled = true;
    try {
      for (const task of tasks) {
        el("status-line").textContent = "Читаем " + task.name + "…";
        const started = performance.now();
        const stagesMs: Record<string, number> = {};
        const time = async <T>(stage: string, read: () => T | Promise<T>) => {
          const start = performance.now();
          try { return await read(); }
          finally { stagesMs[stage] = Math.round(performance.now() - start); }
        };
        try {
          const opened = await time("open", task.open);
          if (!/\.(csv|xlsx|xls)$/i.test(opened.name)) throw new Error("Поддерживаются CSV, XLSX и XLS.");
          const file = opened instanceof File ? opened : undefined;
          const native = opened instanceof File ? undefined : opened;
          let contents = file ? Promise.resolve(file) : undefined;
          const readFile = () => contents ??= time("transferFullFile", () => readImportFile(native!));
          if (await time("checkDuplicate", () => this.alreadyLoaded(file, native, readFile))) {
            const message = "«" + opened.name + "» уже загружен. Чтобы открыть файл заново, сначала уберите его из списка.";
            errors.push(message);
            reportIssue("SIFT_IMPORT_DUPLICATE", "Открытие файлов", message, "warn");
            continue;
          }
          const id = native?.id ?? crypto.randomUUID();
          const source: Source = {
            id, name: opened.name, projectPath: task.projectPath, size: file?.size ?? native!.fileBytes, file, native, tables: [],
          };
          if (/\.csv$/i.test(source.name)) {
            const settings = { delimiter: "auto" };
            const data = native
              ? nativeData(await time("nativeCsvSample", () => inspectImportCsv(native, true, "auto")), true, "auto")
              : await time("parseFullCsv", () => readBrowserCsv(file!, settings));
            const table = this.makeTable(source, data, { ...settings, hasHeaders: data.hasHeaders });
            source.tables.push(table);
            if (native && source.size <= BROWSER_CSV_MAX_BYTES) {
              try { await time("fullCsv", () => this.fullData(table, readFile)); }
              catch (error) {
                errors.push(source.name + " — доступны сведения только по образцу CSV.");
                reportIssue("SIFT_IMPORT_CSV_SAMPLE", "Чтение CSV «" + source.name + "»", error, "warn");
              }
            }
          } else if (native && /\.xlsx$/i.test(source.name) &&
            (source.size > XLSX_FULL_PREVIEW_MAX_BYTES ||
              (await time("xlsxProfile", () => profileImportWorkbook(native))).expanded > XLSX_FULL_PREVIEW_MAX_BYTES)) {
            await time("streamXlsxSample", () => this.streamWorkbook(source, "initial"));
          } else {
            if (file && /\.xlsx$/i.test(file.name) && file.size > BROWSER_CSV_MAX_BYTES) {
              throw new Error("Большой XLSX откройте через кнопку Проводника или из проекта для чтения диапазонов.");
            }
            try {
              const workbookFile = await readFile();
              source.workbook = await time("parseFullWorkbook", () => readWorkbook(workbookFile));
            } catch (error) {
              if (!native || !/\.xlsx$/i.test(source.name)) throw error;
              reportIssue("SIFT_IMPORT_XLSX_FALLBACK", "Чтение книги «" + source.name + "»", error, "warn", false);
              await time("streamXlsxSample", () => this.streamWorkbook(source, "initial"));
            }
            if (source.workbook) {
              const problems: string[] = [];
              const ranges = await time("detectWorkbookTables", () => detectWorkbookTables(source.workbook!));
              const tableStart = performance.now();
              for (const { sheet, range } of ranges) {
                try { source.tables.push(this.readSheet(source, sheet, range)); }
                catch (error) {
                  problems.push(sheet + " — " + (error as Error).message);
                  reportIssue("SIFT_IMPORT_XLSX_SHEET", "Чтение листа «" + sheet + "»", error);
                }
              }
              stagesMs.prepareWorkbookTables = Math.round(performance.now() - tableStart);
              errors.push(...problems.map(problem => source.name + " / " + problem));
            }
          }
          this.sources.push(source);
          await time("renderPreview", () => this.refreshPreviews());
          const rows = source.tables.reduce((sum, table) => sum + (table.full ?? table.data).rows.length, 0);
          const elapsed = performance.now() - started;
          console.info("[SIFT] [IMPORT_TIMING]", {
            file: source.name, fileBytes: source.size, durationMs: Math.round(elapsed), stagesMs,
            mode: source.streamed ? "Образцы диапазонов XLSX" :
              native && (/\.csv$/i).test(source.name) && !source.tables[0]?.full ? "Образец CSV" : "Разбор файла целиком",
            rowsPrepared: rows, rowsPerSecond: Math.round(rows * 1000 / Math.max(elapsed, 1)),
          });
        } catch (error) {
          errors.push(task.name + " — " + (error as Error).message);
          reportIssue("SIFT_IMPORT_FILE", "Открытие «" + task.name + "»", error);
        }
      }
    } finally {
      this.batchBusy = false;
      el("status-line").textContent = "";
      this.showError(errors.join("\n"), null);
      this.refreshPreviews();
    }
  }

  private makeTable(source: Source, data: ParsedData, settings: LoadOptions, sheet?: string, range?: Range): Table {
    return { id: crypto.randomUUID(), source, data, options: { ...settings, hasHeaders: data.hasHeaders }, sheet, range };
  }

  private readSheet(source: Source, sheet: string, range: Range, settings: LoadOptions = {}): Table {
    const data = readRange(source.workbook!, source.name, sheet, range, settings);
    return this.makeTable(source, data, settings, sheet, range);
  }

  private async streamWorkbook(source: Source, mode: "initial" | "full") {
    const response = await inspectImportWorkbook(source.native!, { mode, directory: this.mergeDirectory?.id });
    const previous = source.tables;
    source.streamed = { sheets: response.sheets, complete: response.complete };
    source.tables = response.tables.map(table => {
      const prior = previous.find(item => item.sheet === table.sheet && item.range && rangeLabel(item.range) === table.range);
      if (prior && !prior.provisional) return prior;
      return { ...this.makeTable(source, table.data, {}, table.sheet, parseRange(table.range)), provisional: !table.confirmed };
    });
    source.memory = undefined;
  }

  private async streamRange(source: Source, sheet: string, range: Range, options: LoadOptions = {}) {
    const result = await inspectImportWorkbook(source.native!, { mode: "range", sheet, range: rangeLabel(range),
      directory: this.mergeDirectory?.id, headers: options.hasHeaders, drop: options.dropFirstRow });
    const table = result.tables[0];
    if (!table) throw new Error("В начале диапазона нет заголовков или строк для образца. Проверьте его границы.");
    return this.makeTable(source, table.data, options, sheet, range);
  }

  restore(data: ParsedData, file?: File, active?: NativePreview, key?: string, columns?: number[], identity?: PreparedFileIdentity,
    columnNames?: OutputColumnNames, sampleOnly = false) {
    const source: Source = {
      id: crypto.randomUUID(), name: data.fileName, size: file?.size ?? active?.fileBytes ?? identity?.size ?? 0,
      file, active, identity, tables: [],
    };
    const settings = { hasHeaders: data.hasHeaders, dropFirstRow: data.dropFirstRow, delimiter: data.delimiterAuto ? "auto" : data.delimiter };
    const table = this.makeTable(source, data, settings);
    table.sampleOnly = sampleOnly;
    source.tables.push(table);
    this.sources = [source];
    this.base = this.editing = table.id;
    this.result = { data, key: key ?? "restored", columnNames, fileIdentity: identity };
    if (active) this.result.native = {
      id: active.id, active: true, header: data.hasHeaders, delimiter: settings.delimiter || "auto", columns: columns ?? data.headers.map((_, i) => i),
    };
    if (columns) this.hidden = new Set(data.headers.flatMap((_, i) => columns.includes(i) ? [] : [table.id + ":" + i]));
    this.refreshPreviews();
  }

  restoreMerge(data: ParsedData, key: string, id: string, plan: MergePlan, preview: MergePreview) {
    this.restore(data, undefined, undefined, key, undefined, undefined, undefined, !preview.complete);
    this.result = { data, key, merge: { id, plan, preview, restored: true } };
    this.resultClean = { ...plan.clean };
    this.resultSort = plan.sort && { ...plan.sort };
    this.mergeEdits = [...plan.edits];
    this.mergeDirty = false;
  }

  private tables() {
    return this.sources.flatMap(source => source.tables);
  }

  private tableName(table: Table) {
    return "Таблица " + (this.tables().indexOf(table) + 1) + (table.sheet ? " · " + table.sheet : "");
  }

  private isNative(table: Table) {
    return table.data.sourceFormat === "csv" && Boolean(table.source.native || table.source.active);
  }

  private isSample(table: Table) {
    return !table.full && Boolean(table.sampleOnly || this.isNative(table) ||
      (table.source.streamed && (table.provisional || table.data.rows.length < table.data.rowCount)));
  }

  private previewRowCount(table: Table) {
    const data = table.full ?? table.data;
    return this.isSample(table) ? data.rows.length : data.rowCount;
  }

  private tableRowLabel(table: Table) {
    return fmt.format(this.previewRowCount(table)) + (this.isSample(table) ? " строк в образце" : " строк");
  }

  private fileOverview(source: Source) {
    const tables = source.tables.map(table => table.full ?? table.data);
    const partial = source.tables.some(table => this.isSample(table));
    const stats = source.memory ??= collectMemoryStats(source.size, tables);
    const originalSizeKnown = Boolean(source.size || source.file || source.native || source.active || source.identity);
    const rows = source.tables.reduce((total, table) => total + this.previewRowCount(table), 0);
    const columns = tables.reduce((total, table) => total + table.columnCount, 0);
    const ratio = !partial && stats.fileSize ? " ×" + (stats.parsedSize / stats.fileSize).toFixed(1) : "";
    return `<div class="import-overview">
      <section class="card"><h3 class="card-title">Файл</h3>
        <div class="file-row">
          ${metric(fmt.format(rows), partial ? "Строк в образце" : "Строк данных")}
          ${metric(fmt.format(columns), tables.length > 1 ? "Колонок во всех таблицах" : "Колонок")}
          ${metric(fmt.format(tables.length), "Таблиц")}</div></section>
      <section class="card"><h3 class="card-title">Память</h3>
        <div class="memory-row">
          ${metric(originalSizeKnown ? formatBytes(stats.fileSize) : "—", "Размер файла", "info")}
          ${metric(formatBytes(stats.parsedSize), partial ? "Оценка для образца" : "Оценка в памяти" + ratio, "warn")}
          ${metric(formatBytes(stats.numericCompactSize), partial ? "Числа образца в Float64Array" : "Числа в Float64Array")}
          ${stats.heapUsed ? metric(formatBytes(stats.heapUsed), "Память JS всей вкладки") : ""}
        </div></section>
    </div>`;
  }

  private refreshPreviews() {
    let number = 0;
    this.preview.innerHTML = this.sources.map(source => `<section class="import-file">
      <header class="import-file-head"><div><h2>${safe(source.name)}</h2>
      <p class="import-note">${source.size ? safe(formatBytes(source.size)) + " · " : ""}${fmt.format(source.tables.length)} табл.</p></div>
      <button type="button" class="toolbar-btn" data-remove-file="${source.id}" aria-label="Убрать ${safe(source.name)}">Убрать файл</button></header>
      ${source.streamed && !source.streamed.complete ? `<div class="import-base-choice" data-source="${source.id}">
        <p class="import-note">Проверено начало листов. Можно найти все таблицы или указать нужный диапазон.</p>
        <button type="button" class="toolbar-btn" data-find-ranges>Найти все таблицы</button>
        <button type="button" class="toolbar-btn" data-find-directory>Рабочая папка</button></div>` : ""}
      ${this.fileOverview(source)}
      ${source.tables.map(table => {
        const data = table.full ?? table.data;
        const display = withUniqueHeaders(data);
        const rows = data.rows.slice(0, PREVIEW_ROWS);
        const partial = this.isSample(table);
        const displayedCount = fmt.format(this.previewRowCount(table));
        const count = (partial ? "Образец · " : "") + displayedCount + " строк";
        const codes = new Set(data.columnTypes.flatMap((column, i) =>
          column.type === "numeric" && columnProfile(data, i).kind === "code" ? [i] : []));
        const numeric = data.columnTypes.filter(column => column.type === "numeric").length - codes.size;
        const delimiter = data.sourceFormat === "csv" && data.delimiter
          ? "Разделитель " + safe(data.delimiter === "\t" ? "табуляция" : "«" + data.delimiter + "»") : "";
        return `<article class="card import-table" data-table="${table.id}">
          <header class="import-table-head"><div><h3>Таблица ${++number}</h3><p class="import-note">
            ${table.sheet ? "Лист «" + safe(table.sheet) + "» · " : ""}${count} · ${fmt.format(data.columnCount)} колонок</p></div>
          ${table.sheet || (source.file && data.sourceFormat === "csv") || source.native || source.active ? `<details class="import-table-options"><summary>Настройки таблицы</summary>
            <div class="import-controls">
              ${table.range ? rangeField("range-" + table.id, rangeLabel(table.range)) : ""}
              <div class="import-control"><div class="import-caption"><label for="headers-${table.id}">Первая строка</label>${importHelp("Первая строка", "Если в первой строке названия столбцов, выберите «Заголовки». Если там уже запись, выберите «Данные»." + (this.isNative(table) ? "" : " «Пропустить» исключает первую строку."))}</div>
                <select id="headers-${table.id}" data-headers>${options([[1, "Заголовки"], [0, "Данные"], ...(this.isNative(table) ? [] : [[-1, "Пропустить"]] as [number, string][])], data.hasHeaders ? 1 : data.dropFirstRow ? -1 : 0)}</select></div>
              ${data.sourceFormat === "csv" ? `<div class="import-control"><div class="import-caption"><label for="delimiter-${table.id}">Разделитель</label>${importHelp("Разделитель CSV", "Символ между полями записи. Если в предпросмотре все значения оказались в одном столбце, попробуйте выбрать разделитель вручную.")}</div>
                <select id="delimiter-${table.id}" data-delimiter>${options(delimiterOptions as [string, string][], table.options.delimiter ?? "auto")}</select></div>` : ""}
              <button type="button" class="toolbar-btn" data-update-table>Применить</button>
              ${table.sheet ? '<button type="button" class="toolbar-btn" data-remove-table>Убрать таблицу</button>' : ""}
              ${table.range ? `<p class="import-form-error" id="range-${table.id}-error" role="alert"></p>` : ""}
            </div></details>` : ""}</header>
          <div class="import-preview-status">
            <span class="status-chip ${data.hasHeaders ? "good" : "warn"}">${data.hasHeaders ? "Первая строка — заголовки" : data.dropFirstRow ? "Первая строка пропущена" : "Первая строка — данные"}</span>
            ${delimiter ? `<span class="status-chip info">${delimiter}${table.options.delimiter === "auto" ? " (авто)" : ""}</span>` : ""}
            <span class="status-chip info">Числовых колонок ${fmt.format(numeric)} из ${fmt.format(data.columnCount)}</span>
            <span class="status-chip info">${displayedCount} строк ${partial ? "в образце" : "данных"}</span>
            ${table.provisional ? '<span class="status-chip warn">Границы требуют проверки</span>' : ""}
          </div>
          <h4 class="card-title import-preview-title">Типы колонок</h4>
          <div class="columns import-types">${display.columnTypes.map((type, i) => codes.has(i)
            ? `<span class="column-badge string" title="Значения сравниваются как коды">${safe(type.name)} · код</span>`
            : `<span class="column-badge ${type.type}" title="Числовых значений ${Math.round(type.numericRatio * 100)}%">${safe(type.name)} · ${typeLabel[type.type]}</span>`).join("")}</div>
          <h4 class="card-title import-preview-title">Предпросмотр${rows.length < data.rowCount ? " · первые " + fmt.format(rows.length) + " строк" : ""}</h4>
          ${rows.length ? grid(display, rows) : '<p class="import-note">В образце нет строк данных.</p>'}
        </article>`;
      }).join("")}
      ${source.workbook || source.streamed ? `<details class="import-add-range" data-source="${source.id}"><summary>Добавить диапазон Excel</summary>
        <div class="import-controls"><div class="import-control"><div class="import-caption"><label for="sheet-${source.id}">Лист</label>${importHelp("Лист Excel", "Выберите лист, на котором находятся нужные ячейки. Один и тот же адрес на разных листах указывает на разные данные.")}</div>
          <select id="sheet-${source.id}" data-sheet>${options((source.workbook?.workbook.SheetNames ?? source.streamed!.sheets).map(name => [name, name]), "")}</select></div>
        ${rangeField("add-range-" + source.id)}<button type="button" class="toolbar-btn" data-add-range>Добавить таблицу</button>
        <p class="import-form-error" id="add-range-${source.id}-error" role="alert"></p></div>
      </details>` : ""}
    </section>`).join("");
    this.next.style.display = this.tables().some(table => table.data.columnCount) ? "inline-flex" : "none";
    this.next.disabled = this.batchBusy;
  }

  private async previewClick(target: HTMLElement) {
    const button = target.closest<HTMLButtonElement>("button");
    if (!button || button.classList.contains("import-help") || this.batchBusy) return;
    this.showError("");
    const changesResult = button.dataset.removeFile || button.hasAttribute("data-remove-table") ||
      button.hasAttribute("data-update-table") || button.hasAttribute("data-add-range") || button.hasAttribute("data-find-ranges");
    if (changesResult && !this.mayRebuild()) return;
    if (button.hasAttribute("data-find-directory")) {
      try {
        const directory = await pickMergeDirectory();
        if (directory.name) {
          this.mergeDirectory = { id: directory.id, name: directory.name };
          el("status-line").textContent = "Рабочая папка: " + directory.name;
        }
      } catch (error) { this.showError((error as Error).message, error, "Выбор рабочей папки"); }
      return;
    }
    if (button.hasAttribute("data-find-ranges")) {
      const source = this.sources.find(item => item.id === button.closest<HTMLElement>("[data-source]")?.dataset.source)!;
      this.batchBusy = this.next.disabled = button.disabled = true;
      el("status-line").textContent = "Читаем листы " + source.name + "…";
      try {
        await this.streamWorkbook(source, "full");
        this.invalidate();
      } catch (error) {
        this.showError((error as Error).message, error, "Чтение листов Excel");
      } finally {
        this.batchBusy = false;
        el("status-line").textContent = "";
        this.refreshPreviews();
      }
      return;
    }
    if (button.dataset.removeFile) {
      this.sources = this.sources.filter(source => source.id !== button.dataset.removeFile);
      this.invalidate();
      this.refreshPreviews();
      return;
    }
    if (button.hasAttribute("data-remove-table")) {
      const id = button.closest<HTMLElement>("[data-table]")!.dataset.table;
      const table = this.tables().find(item => item.id === id)!;
      table.source.tables = table.source.tables.filter(item => item !== table);
      table.source.memory = undefined;
      this.selected.delete(table.id);
      this.invalidate();
      this.refreshPreviews();
      return;
    }
    if (!button.hasAttribute("data-update-table") && !button.hasAttribute("data-add-range")) return;
    const rangeInput = button.closest(".import-controls")?.querySelector<HTMLInputElement>("input[data-range]");
    if (rangeInput) rangeError(rangeInput);
    button.disabled = true;
    this.batchBusy = this.next.disabled = true;
    try {
      if (button.hasAttribute("data-add-range")) {
        const form = button.closest<HTMLElement>("[data-source]")!;
        const source = this.sources.find(item => item.id === form.dataset.source)!;
        const sheet = form.querySelector<HTMLSelectElement>("[data-sheet]")!.value;
        const range = parseRange(rangeInput!.value);
        const table = source.streamed ? await this.streamRange(source, sheet, range) : this.readSheet(source, sheet, range);
        if (!table.data.rows.some(row => row.some(value => value !== null && value !== "")) && !table.data.hasHeaders) {
          throw new Error("В этом диапазоне нет данных.");
        }
        source.tables.push(table);
        source.memory = undefined;
      } else {
        const card = button.closest<HTMLElement>("[data-table]")!;
        const table = this.tables().find(item => item.id === card.dataset.table)!;
        const headers = Number(card.querySelector<HTMLSelectElement>("[data-headers]")!.value);
        const settings = { hasHeaders: headers === 1, dropFirstRow: headers === -1,
          delimiter: card.querySelector<HTMLSelectElement>("[data-delimiter]")?.value ?? "auto" };
        const range = rangeInput ? parseRange(rangeInput.value) : undefined;
        if (range) {
          table.data = table.source.streamed ? (await this.streamRange(table.source, table.sheet!, range, settings)).data
            : readRange(table.source.workbook!, table.source.name, table.sheet!, range, settings);
          table.provisional = false;
        }
        else if (table.source.native || table.source.active) {
          const source = (table.source.native ?? table.source.active)!;
          table.data = nativeData(await inspectImportCsv(source, settings.hasHeaders, settings.delimiter), settings.hasHeaders, settings.delimiter);
          table.source.native = source;
          table.source.active = undefined;
        }
        else if (table.source.file) table.data = await readBrowserCsv(table.source.file, settings);
        table.range = range;
        table.options = settings;
        table.full = undefined;
        table.source.memory = undefined;
        this.hidden = new Set([...this.hidden].filter(key => !key.startsWith(table.id + ":")));
        this.joins.clear();
        this.mapping.clear();
        if (this.isNative(table) && table.source.size <= BROWSER_CSV_MAX_BYTES) {
          try { await this.fullData(table); } catch { /* the raw sample remains available */ }
        }
      }
      this.invalidate();
    } catch (error) {
      if (rangeInput) {
        reportIssue("SIFT_IMPORT_RANGE", "Изменение диапазона Excel", error);
        const note = rangeError(rangeInput, (error as Error).message);
        rangeInput.focus({ preventScroll: true });
        note?.scrollIntoView({ block: "nearest" });
      } else this.showError((error as Error).message, error);
      button.disabled = false;
      return;
    } finally {
      this.batchBusy = this.next.disabled = false;
    }
    this.refreshPreviews();
  }

  private invalidate() {
    this.revision++;
    this.result = undefined;
    this.status.textContent = "";
    this.resultEditing = false;
    this.resultEdits = [];
    this.mergeEdits = [];
    this.mergeDirty = false;
    this.resultClean = {};
    this.resultSort = undefined;
    this.resultPage = 0;
  }

  private mayRebuild() {
    return (!this.resultEdits.length && !this.mergeEdits.length && !Object.keys(this.result?.columnNames ?? {}).length) ||
      window.confirm("Изменение сборки может сбросить правки и новые названия столбцов. Продолжить?");
  }

  openPrepare() {
    if (this.batchBusy) return;
    const tables = this.tables().filter(table => table.data.columnCount);
    if (!tables.length) return;
    if (!tables.some(table => table.id === this.base)) this.base = tables[0].id;
    if (!tables.some(table => table.id === this.editing)) this.editing = this.base;
    if (tables.length < 2) this.mode = "single";
    this.upload.classList.remove("active");
    this.prepare.classList.add("active");
    this.renderEditor();
    if (!this.result && (this.suggested || (this.mode === "single" && !this.recommendAppend(tables) && !this.recommendation(tables)))) void this.build(false);
    window.scrollTo(0, 0);
  }

  private recommendation(tables: Table[]) {
    if (tables.length < 3 || tables.some(table => table.provisional)) return;
    const entries = tables.map(table => [table.id, table.full ?? table.data] as [string, ParsedData]);
    const cached = this.suggestionCache;
    if (cached?.entries.length === entries.length && entries.every(([id, data], i) =>
      id === cached.entries[i][0] && data === cached.entries[i][1])) return cached.plan;
    const large = new Map(tables.filter(table => this.needsDisk(table)).map(table => [table.id, table.source.size]));
    const plan = large.size ? suggestLargeGroupedImport(new Map(entries), large)
      : tables.some(table => this.isNative(table) && !table.full) ? undefined : suggestGroupedImportWithUnrelated(new Map(entries));
    this.suggestionCache = { entries, plan };
    return plan;
  }

  private recommendAppend(tables: Table[]) {
    if (tables.length < 2 || tables.some(table => table.provisional)) return false;
    const base = tables[0].full ?? tables[0].data;
    return tables.slice(1).every(table => sameAppendSchema(base, table.full ?? table.data));
  }

  private makeRecipe(tables: Table[]) {
    const base = tables.find(table => table.id === this.base)!;
    const others = tables.filter(table => table.id !== base.id && this.selected.has(table.id));
    const data = new Map([base, ...others].map(table => [table.id, table.full ?? table.data]));
    const visible = (field: Field) => (this.mode === "append" && field.table !== base.id) || !this.hidden.has(fieldId(field));
    const additions = this.mode === "append" ? planAppend(base.id, others.map(table => table.id), data, visible, this.mapping) : undefined;
    const inputs = this.mode === "single" ? [base] : [base, ...others];
    const fields = additions?.fields ?? inputs.flatMap(table => table.data.headers.flatMap((_, column) =>
      visible({ table: table.id, column }) ? [{ table: table.id, column }] : []));
    const recipe: Recipe = {
      base: base.id,
      mode: this.mode,
      fields,
      append: additions?.append ?? [],
      joins: this.mode === "join" ? others.map(table => ({ table: table.id, ...this.match(base, table) })) : [],
      keepUnmatched: this.keepUnmatched,
      allowMultiple: this.allowMultiple,
    };
    return { recipe, additions, inputs, data };
  }

  private match(base: Table, other: Table) {
    if (this.joins.has(other.id)) return this.joins.get(other.id)!;
    return suggestJoin(base.full ?? base.data, other.full ?? other.data);
  }

  private needsDisk(table: Table) {
    return Boolean(table.source.streamed) || this.isNative(table) && table.source.size > BROWSER_CSV_MAX_BYTES;
  }

  private requiresMergePlan(inputs: Table[], mode: Recipe["mode"]) {
    const canStreamAll = inputs.every(table => table.data.sourceFormat !== "xls" && (table.source.native || table.source.active));
    return (inputs.length > 1 && canStreamAll) || inputs.some(table => this.needsDisk(table) &&
      (table.source.streamed ? canStreamAll || table.source.size > BROWSER_CSV_MAX_BYTES : mode !== "single"));
  }

  private diskPlan(recipe: Recipe, inputs: Table[], grouped?: GroupedImport): MergePlan {
    const data = new Map(inputs.map(table => [table.id, table.full ?? table.data]));
    let groups: MergeGroup[] = [];
    if (grouped) {
      groups = [grouped.main, grouped.extra].map(group => ({
        table: group.tables[0],
        parts: group.tables.map(table => ({ table, columns: group.headers.map(name =>
          data.get(table)!.headers.findIndex(header => headerKey(header) === headerKey(name))) })),
      }));
      const base = grouped.main.tables[0], extra = grouped.extra.tables[0];
      recipe = { base, mode: "join", append: [], joins: [grouped.match], keepUnmatched: this.keepUnmatched,
        allowMultiple: false, fields: [
          ...grouped.main.headers.map((_, column) => ({ table: base, column })),
          ...grouped.extra.headers.flatMap((_, column) => column === grouped.match.right ? [] : [{ table: extra, column }]),
        ] };
      recipe.fields = recipe.fields.filter(field => !this.hidden.has(fieldId(field)));
    }
    if (!recipe.fields.length) throw new Error("Выберите хотя бы одну колонку результата.");
    const headers = resultHeaders(recipe, data);
    const columns = recipe.fields.map((field, i) => ({
      ...data.get(field.table)!.columnTypes[field.column],
      name: this.result?.columnNames?.[i] ?? headers[i],
    }));
    for (const match of recipe.joins) {
      if (match.left < 0 || match.right < 0) throw new Error("Выберите оба ключа каждой связи.");
      if (!grouped) match.keyType = joinKeyType(data.get(recipe.base)!, data.get(match.table)!, match);
      if (!match.keyType) throw new Error("Выберите два совместимых ключа для связи.");
    }
    return {
      version: 1, recipe, groups, columns,
      sources: inputs.map(table => {
        const native = table.source.native ?? table.source.active;
        if (!native) throw new Error("Для работы через диск откройте все источники из проекта или через Проводник.");
        return { table: table.id, file: native.id, format: table.data.sourceFormat as "csv" | "xlsx" | "xls",
          sheet: table.sheet, range: table.range && rangeLabel(table.range),
          delimiter: table.data.delimiter || "auto", hasHeaders: table.data.hasHeaders, dropFirstRow: table.data.dropFirstRow,
          columns: table.data.columnTypes };
      }),
      clean: { ...this.resultClean }, sort: this.resultSort && { ...this.resultSort }, edits: [...this.mergeEdits],
      directory: this.mergeDirectory?.id,
    };
  }

  private async buildDisk(plan: MergePlan, prototype: ParsedData) {
    const id = crypto.randomUUID();
    const controller = this.mergeRequest = new AbortController();
    const cancel = el<HTMLButtonElement>("prepare-cancel-merge");
    cancel.hidden = false;
    try {
      const preview = await previewMerge(id, plan, controller.signal, progress => {
        if (this.mergeRequest !== controller) return;
        const stages = { reading: "Чтение источников", indexing: "Подготовка соединения", sorting: "Сортировка", charts: "Итоговые строки", export: "Экспорт" };
        this.status.textContent = stages[progress.stage] + " · прочитано " + formatBytes(progress.bytes) +
          " · строк " + fmt.format(progress.rows) + " · на рабочем диске " + formatBytes(progress.workBytes);
      });
      const data: ParsedData = { ...prototype, fileName: "Итоговая таблица", headers: plan.columns.map(column => column.name),
        columnCount: plan.columns.length, columnTypes: plan.columns, rows: preview.rows.map(row => row.values),
        rowCount: preview.rows.length, hasHeaders: true, dropFirstRow: false };
      this.result = { data, key: "merge:" + id, merge: { id, plan, preview, restored: this.result?.merge?.restored },
        joins: preview.joins };
      this.mergeDirty = false;
    } finally {
      this.mergeRequest = undefined;
      cancel.hidden = true;
    }
  }

  private async fullData(table: Table, readFile = () => readImportFile((table.source.native ?? table.source.active)!)) {
    if (table.full) return table.full;
    const source = table.source;
    if (source.streamed && table.sheet && table.range) {
      if (!source.workbook) {
        const { expanded } = await profileImportWorkbook(source.native!);
        if (expanded > XLSX_BROWSER_MAX_EXPANDED_BYTES) {
          throw new Error("«" + source.name + "» слишком велик для сборки в браузере. Для работы через диск откройте все источники из проекта или через Проводник.");
        }
        source.workbook = await readWorkbook(await readFile());
      }
      table.full = readRange(source.workbook, source.name, table.sheet, table.range, table.options);
      source.memory = undefined;
      return table.full;
    }
    if (!this.isNative(table)) return table.data;
    if (table.source.size > BROWSER_CSV_MAX_BYTES) {
      throw new Error("«" + table.source.name + "» превышает предел браузерной подготовки CSV в 64 МиБ. Выберите его как одну таблицу для потокового анализа.");
    }
    const file = await readFile();
    table.full = await readBrowserCsv(file, { ...table.options, delimiter: table.data.delimiter });
    table.source.memory = undefined;
    return table.full;
  }

  private async build(continueToCharts: boolean) {
    if (this.prepareBusy) return;
    const tables = this.tables().filter(table => table.data.columnCount);
    const base = tables.find(table => table.id === this.base);
    if (!base) return;
    this.setPrepareBusy(true);
    this.status.textContent = "Готовим итоговую таблицу…";
    try {
      const grouped = this.suggested ? this.recommendation(tables) : undefined;
      if (this.suggested && !grouped) throw new Error("Проверьте исходные таблицы или выберите способ сборки вручную.");
      let { recipe, inputs } = this.makeRecipe(tables);
      if (grouped) {
        const ids = new Set([...grouped.main.tables, ...grouped.extra.tables]);
        inputs = tables.filter(table => ids.has(table.id));
      } else {
        if (!recipe.fields.length) throw new Error("Выберите хотя бы одну колонку результата.");
        if (recipe.mode !== "single" && inputs.length === 1) throw new Error("Выберите хотя бы одну дополнительную таблицу.");
        if (recipe.mode === "append" && !recipe.fields.some(field => field.table === base.id)) {
          throw new Error("Выберите хотя бы одну колонку основной таблицы.");
        }
      }
      const provisional = inputs.find(table => table.provisional);
      if (provisional) throw new Error("Проверьте границы таблицы на листе «" + provisional.sheet + "» или запустите поиск всех таблиц.");
      const inputKey = "import:" + base.id + ":" + this.revision;
      const restore = this.result?.merge?.restored && this.result.merge;
      const useDisk = Boolean(restore) || this.useDisk || this.requiresMergePlan(inputs, grouped ? "join" : recipe.mode);
      if (useDisk && (!this.result?.merge || this.mergeDirty)) {
        const plan = restore ? { ...restore.plan,
          clean: { ...this.resultClean }, sort: this.resultSort, edits: [...this.mergeEdits],
          columns: restore.plan.columns.map((column, i) => ({ ...column, name: this.result?.columnNames?.[i] ?? column.name })),
          directory: this.mergeDirectory?.id ?? restore.plan.directory,
        } : this.diskPlan(recipe, inputs, grouped);
        await this.buildDisk(plan, base.data);
      } else if (!this.result) {
        if (!grouped && recipe.mode === "single" && this.isNative(base)) {
          this.result = { data: withUniqueHeaders(base.data), key: inputKey, native: {
            id: (base.source.native ?? base.source.active)!.id, active: Boolean(base.source.active),
            header: base.data.hasHeaders, delimiter: base.options.delimiter ?? "auto", columns: recipe.fields.map(field => field.column),
          } };
        } else {
          let data = new Map<string, ParsedData>();
          let loadedMore = false;
          for (const table of inputs) {
            const previous = table.full;
            const original = await this.fullData(table);
            loadedMore ||= table.full !== previous;
            data.set(table.id, original);
          }
          if (grouped) {
            ({ recipe, data } = groupInputs(grouped, data, this.keepUnmatched));
            recipe.fields = recipe.fields.filter(field => !this.hidden.has(fieldId(field)));
            if (!recipe.fields.length) throw new Error("Выберите хотя бы одну колонку результата.");
          } else if (loadedMore && recipe.mode !== "single") {
            recipe = this.makeRecipe(tables).recipe;
            this.renderEditor();
          }
          for (const item of recipe.append) {
            if (item.columns.every(column => column < 0)) {
              const table = inputs.find(table => table.id === item.table)!;
              throw new Error(`У «${this.tableName(table)}» нет полей для добавления. Включите хотя бы один столбец или уберите таблицу из сборки.`);
            }
          }
          for (const match of recipe.joins) {
            const table = inputs.find(table => table.id === match.table)!;
            if (match.left < 0 || match.right < 0) throw new Error(`Выберите оба ключа связи для «${this.tableName(table)}».`);
            if (!grouped) match.keyType = joinKeyType(data.get(base.id)!, data.get(table.id)!, match);
            if (!match.keyType) throw new Error(`Ключи связи для «${this.tableName(table)}» имеют разные типы. Выберите другую пару.`);
          }
          const headers = resultHeaders(recipe, data);
          const rows: Cell[][] = [];
          const joins: JoinReading[] = [];
          // Multiple occurrences of a key can create a result larger than either source.
          for (const row of composeRows(recipe, data, joins)) {
            if ((rows.length + 1) * headers.length > MAX_PREPARED_CELLS) {
              if (inputs.every(table => table.source.native || table.source.active)) {
                rows.length = 0;
                this.useDisk = true;
                await this.buildDisk(this.diskPlan(recipe, inputs, grouped), base.data);
                break;
              }
              throw new Error("Результат слишком велик для памяти браузера. Проверьте повторы в ключах или выберите меньше полей.");
            }
            rows.push(row);
          }
          const name = recipe.mode === "single" ? base.source.name : "Итоговая таблица";
          this.result ??= { data: withRows({ ...base.data, fileName: name, headers, columnCount: headers.length }, rows), key: inputKey, joins };
        }
      }
      this.renderResult();
      if (continueToCharts) {
        const result = this.result;
        if (!result) throw new Error("Сначала соберите предпросмотр.");
        const rows = result.native || result.merge ? result.data.rows : workRows(result.data, this.resultClean, this.resultSort, this.resultEdits);
        if (!result.native && !rows.length) throw new Error("В итоговой таблице нет строк для диаграмм. Проверьте ключи, режим совпадения и очистку.");
        const prepared = rows === result.data.rows ? result.data : withRows(result.data, rows);
        const applied = { ...result, data: withOutputColumnNames(prepared, result.columnNames) };
        if (!grouped && !result.native && !result.merge && recipe.mode === "single") applied.fileIdentity = await this.rememberFileIdentity(base.source);
        await this.apply(applied);
      }
      this.status.textContent = "";
    } catch (error) {
      this.status.textContent = (error as Error).name === "AbortError" ? "Предпросмотр отменён." : (error as Error).message;
      reportIssue("SIFT_MERGE_PREVIEW", continueToCharts ? "Переход к диаграммам" : "Сборка предпросмотра", error);
    } finally {
      this.setPrepareBusy(false);
    }
  }

  private setPrepareBusy(busy: boolean) {
    this.prepareBusy = this.editor.inert = busy;
    const tables = this.tables().filter(table => table.data.columnCount);
    this.updateFinish(this.recommendAppend(tables) || Boolean(this.recommendation(tables)));
    el<HTMLButtonElement>("prepare-back").disabled = busy;
  }

  private updateFinish(hasRecommendation: boolean) {
    const needsPreview = !this.result && hasRecommendation;
    this.finish.disabled = this.prepareBusy || needsPreview;
    if (needsPreview && !this.prepareBusy && !this.status.textContent) {
      this.status.textContent = "Собери предпросмотр перед переходом к диаграммам.";
    }
  }

  private renderEditor() {
    const tables = this.tables().filter(table => table.data.columnCount);
    const base = tables.find(table => table.id === this.base)!;
    const editing = tables.find(table => table.id === this.editing) ?? base;
    const { recipe, additions, inputs, data } = this.makeRecipe(tables);
    const others = inputs.slice(1);
    const aliases = new Map(resultHeaders(recipe, data).map((name, i) => [fieldId(recipe.fields[i]), name]));
    const appendRecommended = this.recommendAppend(tables);
    const recommended = appendRecommended ? undefined : this.recommendation(tables);
    if (!recommended) this.suggested = false;
    const grouped = this.suggested ? recommended : undefined;
    const diskInputs = grouped ? tables.filter(table => grouped.main.tables.includes(table.id) || grouped.extra.tables.includes(table.id)) : inputs;
    const diskRequired = this.requiresMergePlan(diskInputs, grouped ? "join" : recipe.mode) || Boolean(this.result?.merge?.restored);
    const diskAvailable = diskRequired || diskInputs.every(table => table.source.native || table.source.active);
    const used = new Set(grouped ? [...grouped.main.tables, ...grouped.extra.tables] : inputs.map(table => table.id));
    const titles = new Map(tables.map(table => [table.id, this.tableName(table)]));
    const outsidePlan = recommended ? tables.filter(table =>
      !recommended.main.tables.includes(table.id) && !recommended.extra.tables.includes(table.id)) : [];
    const related = (group: GroupedImport["main"]) => group.tables.map(id => titles.get(id)!).join(", ");
    const showSource = this.editor.querySelector<HTMLDetailsElement>("#source-table-editor")?.open;
    const showColumns = this.editor.querySelector<HTMLDetailsElement>("#prepare-columns")?.open;
    const openMappings = new Set([...this.editor.querySelectorAll<HTMLElement>("details[data-mapping][open]")].map(item => item.dataset.mapping));

    el("prepare-sources").innerHTML = `<header class="prepare-list-head"><h2>Таблицы</h2><span>${fmt.format(tables.length)}</span></header>
      ${this.sources.map(source => `<div class="prepare-source-group"><h3 title="${safe(source.name)}">${safe(source.name)}</h3>
      ${source.tables.filter(table => tables.includes(table)).map(table =>
        `<button type="button" class="prepare-source" data-table="${table.id}" aria-pressed="${table.id === editing.id}" data-used="${used.has(table.id)}">
         <strong>${safe(titles.get(table.id))}</strong>
        <span>${table.range ? safe(rangeLabel(table.range)) + " · " : ""}${this.tableRowLabel(table)}${used.has(table.id) ? " · В сборке" : grouped ? " · Вне сборки" : ""}</span>
         <small title="${safe(table.data.headers.join(", "))}">${safe(table.data.headers.join(" · "))}</small>
         </button>`).join("")}</div>`).join("")}`;
    const config = (table: Table) => {
      if (this.mode === "join") {
        const item = this.match(base, table);
        const selected = item.left >= 0 && item.right >= 0;
        const sameType = selected && joinKeyType(data.get(base.id)!, data.get(table.id)!, { table: table.id, ...item });
        return `<div class="import-controls">
          ${guidedSelect("left-" + table.id, "Ключ основной таблицы", "Поле, по которому SIFT ищет пару для каждой основной строки. Для заказов это может быть ID заказа.", `data-action="left" data-id="${table.id}"`, options([[-1, "Выберите ключ"], ...tableFields(base.data)], item.left))}
          ${guidedSelect("right-" + table.id, "Ключ присоединяемой таблицы", "Поле с такими же значениями во второй таблице. Названия полей могут различаться, если оба поля содержат один и тот же идентификатор.", `data-action="right" data-id="${table.id}"`, options([[-1, "Выберите ключ"], ...tableFields(table.data)], item.right))}
          </div>
          ${!selected ? '<p class="import-note import-attention">Выберите поля с одинаковыми идентификаторами. Если таблица не относится к этим записям, снимите её флажок в списке дополнительных таблиц.</p>'
            : !sameType ? '<p class="import-note import-attention">Типы ключей различаются. Выберите другую пару.</p>'
            : !this.joins.has(table.id) ? '<p class="import-note">Ключ предложен по совпадению названий и значений. Проверьте, что поля обозначают один и тот же объект.</p>' : ""}`;
      }
      const sourceData = data.get(table.id)!;
      const sourceFields = tableFields(table.data);
      const reviews = additions?.rules.get(table.id) ?? [];
      return `<p class="import-note import-caption">Куда попадёт каждый столбец
        ${importHelp("Сопоставление столбцов", "Выберите общий столбец, если в обеих таблицах он означает одно и то же. «Отдельный столбец» сохраняет значения отдельно. «Пропустить» исключает поле из результата. Справа показан итог выбора.")}</p>
        <div class="import-mapping import-alignment">${reviews.map(review => {
        const { column, decision, effective, related, targetChoices, reason } = review;
        const field = { table: table.id, column };
        const actual = effective === "omit" ? "Пропущен" : aliases.get(fieldId(effective))!;
        const separate = effective !== "omit" && fieldId(effective) === fieldId(field);
        const profile = columnProfile(sourceData, column);
        const comparison = related && columnProfile(data.get(related.table)!, related.column);
        const sample = profile.examples.map(example => example.slice(0, 55)).join(", ") || "нет заполненных значений";
        const candidates: [string, string][] = [
          ["auto", decision === "auto" ? (separate ? "Авто · отдельный столбец" : "Авто · в «" + actual + "»") : "Авто"],
          ["new", "Отдельный столбец"],
          ["omit", "Пропустить"],
          ...targetChoices.map(target => {
            const id = fieldId(target);
            const outcome = id === decision && separate ? "Занято · «" : "В столбец «";
            return [id, outcome + aliases.get(id) + "»"] as [string, string];
          }),
        ];
        if (!candidates.some(([value]) => value === decision)) candidates.push([decision, "Выбранное поле недоступно"]);
        const attention = separate && (Boolean(related) || !["auto", "new"].includes(decision));
        return `<div class="import-align-row">
          <label><strong>${safe(sourceFields[column][1])}</strong>
            <span class="import-note import-align-example">${safe(kinds[profile.kind])} · ${safe(sample)}</span>
            <select data-action="map" data-id="${table.id}" data-col="${column}" aria-label="Куда добавить ${safe(sourceFields[column][1])}">${options(candidates, decision)}</select>
          </label>
          <div class="import-align-result ${attention ? "import-attention" : ""}">
            <strong>${safe(actual)}</strong><span>${safe(reason)}</span>
            ${comparison ? `<small>В одноимённом поле · ${safe(kinds[comparison.kind])} · ${safe(comparison.examples.map(example => example.slice(0, 55)).join(", ") || "пусто")}</small>` : ""}
          </div>
        </div>`;
      }).join("")}</div>`;
    };
    const unmatched = (label: string) => guidedSelect("prepare-unmatched", label,
      "«Все строки» сохраняет и записи без пары, оставляя добавленные поля пустыми. «Только с совпадениями» исключает записи, для которых нет пары.",
      'data-action="unmatched"', options([[1, "Все строки основной группы"], [0, "Только с совпадениями"]], Number(this.keepUnmatched)));
    const columnSelection = `<details class="import-extra-options" id="prepare-columns" ${showColumns ? "open" : ""}>
      <summary>Выбрать столбцы результата</summary>
      <p class="import-note import-caption">Отмеченные поля будут доступны в диаграммах.
        ${importHelp("Столбцы результата", "Снимите флажок с поля, которое не нужно выводить. Ключ может использоваться для связи, даже если его нет среди выходных столбцов.")}</p>
      <div class="import-fields">${(this.mode === "join" ? inputs : [base]).map(table => `<div><h3>${safe(titles.get(table.id))}</h3><div class="import-field-list">
        ${tableFields(table.data).map(([column, name]) => `<label><input type="checkbox" data-action="field" data-id="${table.id}" data-col="${column}"
         ${this.hidden.has(table.id + ":" + column) ? "" : "checked"}> ${safe(name)}</label>`).join("")}</div></div>`).join("")}</div>
      </details>`;
    const showPlan = recommended && `<section class="import-panel import-recommendation">
      <div class="import-table-head"><h2 class="import-caption">${grouped ? "Выбран рекомендованный вариант" : "Рекомендованный вариант"}
        ${importHelp("Рекомендованный вариант", "SIFT добавляет строки внутри групп с одинаковыми столбцами и соединяет эти группы по ключу. Таблицы вне рекомендации остаются доступными для ручной сборки.")}</h2>
        ${grouped ? '<button type="button" class="toolbar-btn" data-command="manual">Настроить вручную</button>'
          : '<button type="button" class="toolbar-btn import-primary" data-command="recommend">Собрать рекомендованный вариант</button>'}</div>
      <div class="import-group-flow">
        <div class="import-group"><span>Основные строки</span><strong>${recommended.provisional ? "" : fmt.format(recommended.main.rowCount) + " строк из "}${fmt.format(recommended.main.tables.length)} таблиц</strong>
          <small>${safe(related(recommended.main))}</small><small>${safe(recommended.main.headers.join(" · "))}</small></div>
        <div class="import-group-link"><span aria-hidden="true">+</span><strong>${safe(recommended.main.headers[recommended.match.left])}</strong></div>
        <div class="import-group"><span>Дополнительные поля</span><strong>${recommended.provisional ? "" : fmt.format(recommended.extra.rowCount) + " строк из "}${fmt.format(recommended.extra.tables.length)} таблиц</strong>
          <small>${safe(related(recommended.extra))}</small><small>${safe(recommended.extra.headers.filter((_, i) => i !== recommended.match.right).join(" · "))}</small></div>
      </div>
      <p class="import-note">Внутри каждой группы строки складываются. ${recommended.provisional
        ? "Связь предложена по образцам и схеме. Проверьте ключ перед запуском. Количество совпадений известно только после чтения."
        : "Дополнительные поля заполняются для " + fmt.format(recommended.matched) + " совпавших строк."}</p>
      ${outsidePlan.length ? `<p class="import-plan-excluded"><strong>Вне рекомендации:</strong> ${safe(outsidePlan.map(table => titles.get(table.id)).join(", "))}. Общих названий столбцов с другими таблицами не найдено.</p>` : ""}
      <div class="import-expected"><strong>${recommended.provisional ? "Число строк уточняется" : fmt.format(grouped && !this.keepUnmatched ? recommended.matched : recommended.main.rowCount) + " строк"}</strong>
        <strong>${fmt.format(recommended.main.headers.length + recommended.extra.headers.length - 1)} столбцов</strong></div>
      ${grouped ? `<div class="import-match-choice">
        ${unmatched("Какие строки оставить")}
        <p class="import-note">${this.keepUnmatched ? "Записи без пары останутся с пустыми дополнительными полями." : "В итоговую таблицу войдут только записи с найденной парой."} После изменения выбора соберите предпросмотр.</p>
      </div>${grouped.provisional || this.useDisk ? `<details class="import-extra-options" id="prepare-columns" ${showColumns ? "open" : ""}>
        <summary>Выбрать столбцы результата</summary>
        <div class="import-fields">${[grouped.main, grouped.extra].map(group => `<div><div class="import-field-list">${group.headers.map((name, column) =>
          group === grouped.extra && column === grouped.match.right ? "" : `<label><input type="checkbox" data-action="field"
          data-id="${group.tables[0]}" data-col="${column}" ${this.hidden.has(group.tables[0] + ":" + column) ? "" : "checked"}> ${safe(name)}</label>`).join("")}</div></div>`).join("")}</div>
        </details>` : ""}` : ""}
    </section>`;
    const showAppend = appendRecommended && `<section class="import-panel import-recommendation">
      <div class="import-table-head"><h2>Рекомендовано добавить строки</h2>
        <button type="button" class="toolbar-btn import-primary" data-command="recommend-append">Собрать рекомендованный вариант</button></div>
      <p class="import-note">У всех таблиц совпадают названия и типы столбцов. SIFT сложит строки друг под другом. Повторяющиеся записи сохранятся; при необходимости полные дубликаты можно убрать в настройках итоговой таблицы.</p>
      <div class="import-expected"><strong>Таблиц — ${fmt.format(tables.length)}</strong><strong>Общих столбцов — ${fmt.format(tables[0].data.columnCount)}</strong></div>
    </section>`;
    this.editor.innerHTML = `${showAppend || showPlan || ""}
    ${grouped ? "" : `<section class="import-panel import-recipe">
      <h2>Как собрать данные?</h2>
      ${!appendRecommended && !recommended && tables.length > 1 ? `<div class="import-start-guide">
        <h3>С чего начать</h3>
        <p>Однозначной схемы для этих таблиц нет. Выберите нужный результат: взять один набор данных, добавить строки из похожих таблиц или дополнить записи сведениями по общему ключу. Таблицы, которые не нужны в результате, можно оставить без флажка.</p>
      </div>` : ""}
      <fieldset class="import-mode-cards" aria-label="Способ сборки">${modeCards.map(mode => `
        <div class="import-mode-option"><label class="import-mode-card" data-recipe-mode="${mode.id}">
          <input type="radio" name="import-mode" data-action="mode" value="${mode.id}" ${mode.id === this.mode ? "checked" : ""}
            ${tables.length < 2 && mode.id !== "single" ? "disabled" : ""}>
          ${modeDrawing(mode.id)}<strong>${safe(mode.title)}</strong><small>${safe(mode.description)}</small>
        </label>${importHelp(mode.title, mode.help)}</div>`).join("")}</fieldset>
      <div class="import-choose">
        <h3>${this.mode === "single" ? "Какую таблицу использовать?" : "Какие таблицы входят в сборку?"}</h3>
        <div class="import-base-choice">
          ${guidedSelect("prepare-base", "Основная таблица", "Её строки идут первыми. При соединении SIFT ищет в дополнительных таблицах пару для каждой её записи.", 'data-action="base"', options(tables.map(table => [
            table.id, titles.get(table.id) + (table.range ? " · " + rangeLabel(table.range) : "") +
              (this.sources.length > 1 ? " · " + table.source.name : ""),
          ]), base.id))}
          <p class="import-note">${base.range ? "Диапазон " + safe(rangeLabel(base.range)) + " · " : ""}
            ${this.tableRowLabel(base)}</p>
          ${this.mode === "join" ? unmatched("Если совпадения нет") : ""}
        </div>
        ${this.mode === "single" ? "" : `<fieldset class="import-options import-table-choices"><legend>Дополнительные таблицы
          ${importHelp("Дополнительные таблицы", "Отметьте только таблицы, которые нужно добавить к основной. Снятый флажок исключает таблицу из этой сборки; она остаётся в списке источников.")}</legend>
          <div class="import-table-choice-grid">${tables.filter(table => table !== base).map(table => `<label>
          <input type="checkbox" data-action="include" data-id="${table.id}" ${this.selected.has(table.id) ? "checked" : ""}>
          <span><strong>${safe(titles.get(table.id))}</strong>
          <small>${table.range ? safe(rangeLabel(table.range)) + " · " : ""}${this.tableRowLabel(table)}</small>
          <small class="import-choice-columns" title="${safe(table.data.headers.join(" · "))}">${safe(table.data.headers.join(" · "))}</small>
          ${this.sources.length > 1 ? `<small>${safe(table.source.name)}</small>` : ""}</span></label>`).join("")}</div></fieldset>`}
        ${this.mode === "join" && others.length ? `<div class="import-caption import-join-repeat"><label><input type="checkbox" data-action="allow-multiple" ${recipe.allowMultiple ? "checked" : ""}>
         Разрешить несколько совпадений ключа и повторять основную строку</label>
         ${importHelp("Несколько совпадений", "Включайте, если повтор ожидается. Например, две доставки с одним ID дадут две строки заказа в результате. При суммировании это может увеличить итог.")}</div>` : ""}
      </div>
      ${others.map(table => {
        const label = titles.get(table.id) + " · " + table.source.name;
        if (this.mode === "join") return `<div class="import-relation"><h3>${safe(label)}</h3>${config(table)}</div>`;
        const reviews = additions?.rules.get(table.id) ?? [];
        const mapped = reviews.filter(review => review.effective !== "omit" && review.effective.table !== table.id).length;
        const separate = reviews.filter(review => review.effective !== "omit" && review.effective.table === table.id).length;
        const needsReview = reviews.filter(review => review.effective !== "omit" && review.effective.table === table.id && review.related && review.decision === "auto").length;
        return `<details class="import-extra-options import-relation" data-mapping="${table.id}" ${openMappings.has(table.id) ? "open" : ""}>
          <summary><span>${safe(label)}</span><small>${mapped} в общие поля · ${separate} отдельно${needsReview ? " · проверить " + needsReview : ""}</small></summary>
          ${config(table)}
        </details>`;
      }).join("")}
      ${columnSelection}
    </section>`}
    <section class="import-panel import-result-panel" id="prepare-result" tabindex="-1">
      <header class="import-table-head"><h2 class="import-caption">Итоговая таблица
        ${importHelp("Итоговая таблица", "Предпросмотр показывает, какие данные получатся с выбранными настройками. Из этой таблицы берутся поля для диаграмм. Правки и очистка выполняются в итоговой таблице.")}</h2>
        <button type="button" class="toolbar-btn" data-command="build">Собрать предпросмотр</button></header>
      ${diskAvailable ? `<div class="import-base-choice import-merge-controls">
        <div>${diskRequired ? '<strong>Чтение из исходных файлов</strong>' : `<label class="import-caption"><input type="checkbox" data-action="merge-disk" ${this.useDisk ? "checked" : ""}> Читать из исходного файла при расчёте</label>`}
          <p class="import-note">${this.useDisk || diskRequired ? "SIFT сохраняет схему со ссылками на источники и читает строки порциями. Отдельный CSV создаётся по команде «Экспорт CSV»." : "При включении SIFT сохранит схему и будет читать строки с диска порциями."}</p></div>
        ${this.useDisk || diskRequired ? `<details><summary>Временные данные</summary>
          <p class="import-note">Папка используется для словарей Excel, индексов соединения, сортировки и удаления дублей.</p>
          <button type="button" class="toolbar-btn" data-command="merge-directory">Изменить временную папку</button>
          <small class="import-note">${safe(this.mergeDirectory?.name ?? "Служебная папка SIFT")}</small></details>` : ""}
      </div>` : ""}
      <div id="prepared-table-body"></div>
    </section>
    <details class="import-panel import-source-editor" id="source-table-editor" ${showSource ? "open" : ""}>
      <summary>Просмотр источника · ${safe(titles.get(editing.id))}</summary>
      <div id="source-table-body"></div>
    </details>`;
    this.renderSourceRows();
    this.renderResult();
    this.updateFinish(appendRecommended || Boolean(recommended));
  }

  private paged(data: ParsedData, page: number, action: "source" | "result", editable = true, sample = false) {
    const start = page * PAGE;
    return (data.rows.length ? grid(data, data.rows.slice(start, start + PAGE), start, editable) : '<p class="import-note">Таблица пуста.</p>') +
      (data.rows.length > PAGE ? `<div class="import-pages">
        <button type="button" class="toolbar-btn" data-command="${action}-prev" ${page === 0 ? "disabled" : ""}>←</button>
        <span>${fmt.format(start + 1)}–${fmt.format(Math.min(start + PAGE, data.rows.length))} из ${fmt.format(data.rows.length)}${sample ? " в образце" : ""}</span>
        <button type="button" class="toolbar-btn" data-command="${action}-next" ${start + PAGE >= data.rows.length ? "disabled" : ""}>→</button></div>` : "");
  }

  private renderSourceRows() {
    const table = this.tables().find(item => item.id === this.editing)!;
    const body = el("source-table-body");
    const data = table.full ?? table.data;
    const partial = this.isSample(table);
    body.innerHTML = `<p class="import-note">${partial ? "Показан образец. Полный набор обрабатывается при расчёте диаграммы. " : ""}Правки и очистка доступны в итоговой таблице.</p>` +
      this.paged(withUniqueHeaders(data), this.sourcePage, "source", false, partial);
  }

  private renderResult() {
    const body = el("prepared-table-body");
    if (!this.result) {
      const tables = this.tables().filter(table => table.data.columnCount);
      const grouped = this.suggested ? this.recommendation(tables) : undefined;
      const { recipe, inputs, data } = this.makeRecipe(tables);
      const headers = grouped
        ? uniqueHeaders([...grouped.main.headers, ...grouped.extra.headers.filter((_, i) => i !== grouped.match.right)])
        : resultHeaders(recipe, data);
      const canCount = !grouped && recipe.mode === "append" && inputs.length > 1 &&
        inputs.every(table => !table.source.streamed && (!this.isNative(table) || table.full));
      const summary = canCount ? fmt.format(inputs.reduce((sum, table) => sum + data.get(table.id)!.rows.length, 0)) + " строк · " : "";
      body.innerHTML = `<div class="import-result-placeholder"><p>Собери предпросмотр, чтобы увидеть строки, которые пойдут в диаграммы.</p>
        ${(grouped || recipe.mode === "single" || inputs.length > 1) && headers.length
          ? `<strong>${summary}${fmt.format(headers.length)} столбцов в выбранной схеме</strong>
            <div class="import-output-fields">${headers.map(header => `<span>${safe(header)}</span>`).join("")}</div>` : ""}</div>`;
      return;
    }
    const { native, joins, columnNames, merge } = this.result;
    const data = withOutputColumnNames(this.result.data, columnNames);
    const rename = '<button type="button" class="toolbar-btn" data-command="rename-columns">Переименовать столбцы</button>';
    if (merge) {
      const { preview } = merge;
      let rows = data.rows;
      if (this.resultEditing && this.mergeEdits.length) {
        rows = rows.map((row, i) => {
          const changed = [...row];
          for (const edit of this.mergeEdits) if (edit.row === preview.rows[i].id) changed[edit.column] = edit.value;
          return changed;
        });
      }
      body.innerHTML = `<div class="import-result-tools"><p id="prepared-size" class="import-note">
        ${preview.complete ? fmt.format(rows.length) + " строк для диаграмм" : "Образец: " + fmt.format(rows.length) + " строк"} · ${fmt.format(data.columnCount)} колонок</p>
        <div class="import-result-actions">${rename}<button type="button" class="toolbar-btn" data-command="result-edit" aria-pressed="${this.resultEditing}">
          ${this.resultEditing ? "К предпросмотру" : "Редактировать и очистить"}</button>
          ${!this.mergeDirty && rows.length ? `<a class="toolbar-btn" href="${exportMergeUrl(merge.id)}" download>Экспорт CSV</a>` : ""}</div></div>
        <p class="import-note">${this.mergeDirty ? "Чтобы обновить образец после настройки, соберите предпросмотр заново."
          : preview.complete ? "Показан полный результат." : "Итоговые числа уточняются при полном расчёте."}</p>
        ${preview.joins.length ? `<ul class="import-join-report">${preview.joins.map((reading, i) =>
          `<li>Связь ${i + 1} · совпали ${fmt.format(reading.matched)} · без пары ${fmt.format(reading.unmatched)} · пустой ключ ${fmt.format(reading.empty)}${reading.multiple ? " · несколько пар " + fmt.format(reading.multiple) : ""}</li>`).join("")}</ul>` : ""}
        ${this.resultEditing ? cleanControls(data, this.resultClean, this.resultSort) : ""}
        ${Object.values(this.resultClean).some(Boolean) ? `<p class="import-note">Удалено при предпросмотре: пустых ${preview.removed.empty}, по типу ${preview.removed.invalid}, дублей ${preview.removed.duplicates}.</p>` : ""}
        ${this.paged({ ...data, rows }, this.resultPage, "result", this.resultEditing, !preview.complete)}`;
      return;
    }
    if (native) {
      const columns = native.columns;
      const projected = { ...data, headers: columns.map(i => data.headers[i]), rows: data.rows.map(row => columns.map(i => row[i])) };
      const table = this.tables().find(item => item.id === this.base);
      body.innerHTML = '<div class="import-result-tools"><p class="import-note">Образец CSV. SIFT прочитает полный файл при построении диаграмм.</p>' + rename + '</div>' +
        grid(projected, projected.rows.slice(0, PREVIEW_ROWS)) +
        (table && table.source.size <= BROWSER_CSV_MAX_BYTES
          ? '<button type="button" class="toolbar-btn import-result-edit" data-command="materialize">Редактировать рабочую копию CSV</button>' : "");
      return;
    }
    const removed: CleanupReading = { empty: 0, invalid: 0, duplicates: 0 };
    const effective = workRows(data, this.resultClean, this.resultSort, this.resultEdits, removed);
    const rows = this.resultEditing ? workRows(data, {}, undefined, this.resultEdits) : effective;
    const tools = `<div class="import-result-tools"><p id="prepared-size" class="import-note"></p>
      <div class="import-result-actions">${rename}<button type="button" class="toolbar-btn" data-command="result-edit" aria-pressed="${this.resultEditing}">
        ${this.resultEditing ? "К предпросмотру" : "Редактировать и очистить"}</button></div></div>`;
    body.innerHTML = tools +
      (joins?.length ? `<ul class="import-join-report">${joins.map(reading => {
        const table = this.tables().find(item => item.id === reading.table);
        const details = [
          "Совпали " + fmt.format(reading.matched),
          "без пары " + fmt.format(reading.unmatched),
          "пустой ключ " + fmt.format(reading.empty),
        ];
        if (reading.multiple) details.push("несколько пар " + fmt.format(reading.multiple));
        return `<li><strong>${safe(this.suggested ? "Соединение групп" : table ? this.tableName(table) : "Связь")}</strong> · ${details.join(" · ")}</li>`;
      }).join("")}</ul>` : "") +
      (this.resultEditing ? cleanControls(data, this.resultClean, this.resultSort) : "") +
      '<p class="import-note" id="prepared-cleanup" role="status"></p>' +
      this.paged({ ...data, rows }, this.resultPage, "result", this.resultEditing) +
      '<div id="prepared-filtered"></div>';
    this.renderResultFilter(data, effective, removed);
  }

  private renderResultFilter(data: ParsedData, effective?: Cell[][], removed: CleanupReading = { empty: 0, invalid: 0, duplicates: 0 }) {
    const filtered = this.resultSort || Object.values(this.resultClean).some(Boolean);
    const rows = effective ?? workRows(data, this.resultClean, this.resultSort, this.resultEdits, removed);
    el("prepared-size").textContent = fmt.format(rows.length) + " строк для диаграмм · " + fmt.format(data.columnCount) + " колонок";
    el("prepared-cleanup").textContent = Object.values(this.resultClean).some(Boolean)
      ? `Из ${fmt.format(data.rowCount)} строк удалено ${fmt.format(data.rowCount - rows.length)}. Пустых ${fmt.format(removed.empty)} · с ошибками типа ${fmt.format(removed.invalid)} · дубликатов ${fmt.format(removed.duplicates)}.` : "";
    el("prepared-filtered").innerHTML = filtered && this.resultEditing
      ? '<h3 class="import-output-label">После очистки и сортировки</h3>' + grid(data, rows.slice(0, PREVIEW_ROWS)) : "";
  }

  private editorClick(target: HTMLElement) {
    const command = target.closest<HTMLButtonElement>("button[data-command]")?.dataset.command;
    if (!command || this.prepareBusy) return;
    if (command === "recommend-append" || command === "recommend" || command === "manual") {
      if (!this.mayRebuild()) return;
      this.suggested = command === "recommend";
      if (this.suggested) this.keepUnmatched = true;
      if (command === "recommend-append") {
        this.mode = "append";
        this.selected = new Set(this.tables().filter(table => table.id !== this.base && table.data.columnCount).map(table => table.id));
        this.mapping.clear();
      }
      this.invalidate();
      this.renderEditor();
      if (command !== "manual") void this.build(false).then(() => {
        const result = el("prepare-result");
        result.focus({ preventScroll: true });
        result.scrollIntoView({ block: "nearest" });
      });
    }
    else if (command === "build") void this.build(false);
    else if (command === "merge-directory") {
      void pickMergeDirectory().then(directory => {
        if (directory.cancelled || !directory.name) return;
        this.mergeDirectory = { id: directory.id, name: directory.name };
        this.mergeDirty = true;
        this.renderEditor();
      }).catch(error => {
        this.status.textContent = (error as Error).message;
        reportIssue("SIFT_MERGE_DIRECTORY", "Выбор рабочей папки", error);
      });
    }
    else if (command === "materialize") void this.materialize();
    else if (command === "rename-columns") this.openRenameDialog();
    else if (command === "result-edit") {
      this.resultEditing = !this.resultEditing;
      this.resultPage = 0;
      this.renderResult();
      this.editor.querySelector<HTMLButtonElement>('[data-command="result-edit"]')?.focus({ preventScroll: true });
    }
    else if (command.startsWith("source-")) {
      this.sourcePage += command.endsWith("next") ? 1 : -1;
      this.renderSourceRows();
    } else if (command.startsWith("result-")) {
      this.resultPage += command.endsWith("next") ? 1 : -1;
      this.renderResult();
    }
  }

  private openRenameDialog() {
    const result = this.result!;
    const columns = result.native?.columns ?? result.data.headers.map((_, index) => index);
    const dialog = document.createElement("dialog");
    dialog.className = "import-rename-dialog";
    dialog.setAttribute("aria-labelledby", "import-rename-title");
    dialog.innerHTML = `<h2 id="import-rename-title">Переименовать столбцы</h2>
      <p class="import-note">Новые названия появятся в итоговой таблице и диаграммах. Связи и чтение данных сохранят привязку к выбранным столбцам.</p>
      <form><div class="import-rename-fields">${columns.map(index => {
        const source = result.data.headers[index];
        return `<label><span>${safe(source)}</span><input type="text" data-output-column="${index}"
          aria-describedby="import-rename-error" value="${safe(result.columnNames?.[index] ?? source)}"></label>`;
      }).join("")}</div>
      <p class="import-form-error" id="import-rename-error" role="alert"></p>
      <div class="import-rename-actions"><button type="button" class="toolbar-btn" data-rename-cancel>Отмена</button>
        <button type="submit" class="toolbar-btn import-primary">Применить названия</button></div></form>`;
    const form = dialog.querySelector("form")!;
    const error = dialog.querySelector<HTMLElement>("#import-rename-error")!;
    form.addEventListener("input", () => {
      error.textContent = "";
      form.querySelector("[aria-invalid]")?.removeAttribute("aria-invalid");
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const used = new Set<string>();
      const names: OutputColumnNames = {};
      for (const input of form.querySelectorAll<HTMLInputElement>("[data-output-column]")) {
        const index = Number(input.dataset.outputColumn);
        const value = input.value.trim();
        const normalized = headerKey(value);
        if (!normalized || used.has(normalized)) {
          error.textContent = normalized ? "Названия итоговых столбцов должны быть уникальными." : "Введите название столбца.";
          input.setAttribute("aria-invalid", "true");
          input.focus();
          return;
        }
        used.add(normalized);
        if (value !== result.data.headers[index]) names[index] = value;
      }
      if (result.merge) {
        const apply = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        apply.disabled = true;
        try {
          const headers = result.data.headers.map((name, i) => names[i] ?? name);
          await renameMerge(result.merge.id, headers);
          result.merge.plan.columns = result.merge.plan.columns.map((column, i) => ({ ...column, name: headers[i] }));
        } catch (failure) {
          error.textContent = (failure as Error).message;
          reportIssue("SIFT_MERGE_RENAME", "Переименование столбцов", failure);
          return;
        } finally { apply.disabled = false; }
      }
      result.columnNames = names;
      dialog.close();
      this.renderResult();
    });
    dialog.querySelector("[data-rename-cancel]")!.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      this.editor.querySelector<HTMLButtonElement>('[data-command="rename-columns"]')?.focus({ preventScroll: true });
    });
    this.editor.append(dialog);
    dialog.showModal();
  }

  private async materialize() {
    const current = this.result;
    const base = this.tables().find(item => item.id === this.base);
    if (!current?.native || !base) return;
    this.setPrepareBusy(true);
    this.status.textContent = "Читаем CSV для редактирования…";
    try {
      const data = await this.fullData(base);
      const columns = current.native.columns;
      const headers = uniqueHeaders(columns.map(i => data.headers[i]));
      const columnNames: OutputColumnNames = {};
      for (const [index, physicalIndex] of columns.entries()) {
        const name = current.columnNames?.[physicalIndex];
        if (name !== undefined) columnNames[index] = name;
      }
      this.invalidate();
      this.result = { key: "import:" + base.id + ":" + this.revision, data: withRows({
        ...data, headers, columnCount: headers.length,
      }, data.rows.map(row => columns.map(i => row[i] ?? null))), columnNames };
      this.resultEditing = true;
      this.renderResult();
      this.status.textContent = "";
    } catch (error) {
      this.status.textContent = (error as Error).message;
      reportIssue("SIFT_MERGE_EDIT", "Подготовка таблицы к редактированию", error);
    } finally {
      this.setPrepareBusy(false);
    }
  }

  private editorChange(input: HTMLInputElement) {
    if (this.prepareBusy) return;
    const { action, id, col, cell, row, column } = input.dataset;
    if (cell) {
      if (!this.result || !this.resultEditing) return;
      const data = this.result.data;
      const edits = this.resultEdits;
      const entry = { row: Number(row), column: Number(column), value: editValue(input.value, data.columnTypes[Number(column)].type) };
      if (this.result.merge) {
        const key = this.result.merge.preview.rows[entry.row]?.id;
        if (!key) return;
        const edit: MergeEdit = { row: key, column: entry.column, value: entry.value instanceof Date ? entry.value.toISOString() : entry.value };
        const i = this.mergeEdits.findIndex(item => item.row === edit.row && item.column === edit.column);
        if (i < 0) this.mergeEdits.push(edit); else this.mergeEdits[i] = edit;
        this.mergeDirty = true;
        this.renderResult();
        return;
      }
      const i = edits.findIndex(item => item.row === entry.row && item.column === entry.column);
      if (i < 0) edits.push(entry); else edits[i] = entry;
      this.result.key = "import:" + this.base + ":" + ++this.revision;
      this.renderResultFilter(withOutputColumnNames(data, this.result.columnNames));
      return;
    }
    if (!action) return;
    if (action === "merge-disk") {
      if (!this.mayRebuild()) { this.renderEditor(); return; }
      this.useDisk = input.checked;
      this.invalidate();
      this.renderEditor();
      return;
    }
    if (!action.startsWith("result-") && !this.mayRebuild()) {
      this.renderEditor();
      return;
    }
    if (["base", "mode", "include", "left", "right"].includes(action)) this.allowMultiple = false;
    if (action.startsWith("result-")) {
      if (!this.result || !this.resultEditing) return;
      const setting = action.split("-")[1];
      let sort = this.resultSort;
      if (setting === "sort") sort = Number(input.value) < 0 ? undefined : { column: Number(input.value), descending: sort?.descending ?? false };
      else if (setting === "order" && sort) sort.descending = input.value === "desc";
      else if (setting === "empty" || setting === "invalid" || setting === "duplicates") {
        this.resultClean[setting] = input.checked;
      }
      this.resultSort = sort;
      if (this.result.merge) {
        this.mergeDirty = true;
        this.renderResult();
        return;
      }
      this.result.key = "import:" + this.base + ":" + ++this.revision;
      this.renderResult();
      return;
    }
    if (action === "base") {
      this.base = input.value;
      this.selected.delete(this.base);
      this.joins.clear();
      this.mapping.clear();
    } else if (action === "mode") this.mode = input.value as Recipe["mode"];
    else if (action === "unmatched") this.keepUnmatched = input.value === "1";
    else if (action === "allow-multiple") this.allowMultiple = input.checked;
    else if (action === "include") {
      if (input.checked) this.selected.add(id!); else this.selected.delete(id!);
    } else if (action === "field") {
      const key = id + ":" + col;
      if (input.checked) this.hidden.delete(key); else this.hidden.add(key);
    } else if (action === "left" || action === "right") {
      const tables = this.tables();
      const match = this.match(tables.find(item => item.id === this.base)!, tables.find(item => item.id === id)!);
      this.joins.set(id!, { ...match, [action]: Number(input.value) });
    } else if (action === "map") this.mapping.set(id + ":" + col, input.value);
    this.invalidate();
    this.renderEditor();
    const control = [...this.editor.querySelectorAll<HTMLElement>("[data-action]")].find(item =>
      item.dataset.action === action && item.dataset.id === id && item.dataset.col === col &&
      (action !== "mode" || (item as HTMLInputElement).value === this.mode));
    control?.focus({ preventScroll: true });
  }
}

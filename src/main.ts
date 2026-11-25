import "./styles.css";
import "./monitor.js";
import {
  nativeAvailable, selectNative, loadSelectedFile, scheduleNative, cancelNativeCard,
  stopNative, showNativeToolbar, type NativePreview, type NativeSnapshot, type ChartRequest,
} from "./native-stream.js";
import {
  BusinessChartRenderer,
  BusinessData,
  type Aggregation,
  type BusinessMode,
  type BusinessSettings,
  isRankingMode,
  type Period,
} from "./lib/renderers/business-chart-renderer.js";
import { accumulatePie, pieGroupNames, pieSeries, PieChartRenderer, type PieData, type PieLabels, type PieMode } from "./lib/renderers/pie-chart-renderer.js";

import {
  loadFile,
  inferColumnTypes,
  orderOrdinalValues,
  type ParsedData,
  type ColumnType,
} from "./lib/loader.js";
import { collectMemoryStats, formatBytes } from "./lib/memory.js";
import { BROWSER_CSV_MAX_BYTES, LARGE_CSV_BROWSER_MESSAGE, MAX_NATIVE_SCANS } from "./lib/csv-limits.js";
import {
  saveSession,
  saveNativeSession,
  loadSession,
  clearSession,
  sessionToFile,
} from "./lib/storage.js";

import {
  runProgressiveHistogram,
  runProgressiveBarChart,
  runProgressiveBucketedHistogram,
  runProgressiveGroupedHistogram,
    runProgressiveBoxPlot,
  type BoxPlotHandle,
  type BoxPlotChunkResult,
  type HistogramHandle,
  type HistogramChunkResult,
  type BarChartHandle,
  type BarChartChunkResult,
  type BucketedHistogramHandle,
  type BucketedHistogramChunkResult,
  type GroupedHistogramHandle,
  type GroupedHistogramChunkResult,
} from "./lib/sift-core.js";

import {
  HistogramRenderer,
  formatNumberPrecise,
} from "./lib/renderers/histogram-renderer.js";

import {
  BarChartRenderer,
  type BarChartCategory,
  type BarChartData,
} from "./lib/renderers/barchart-renderer.js";

import { GroupedHistogramRenderer } from "./lib/renderers/grouped-histogram-renderer.js";
import { GroupedBarChartRenderer } from "./lib/renderers/grouped-barchart-renderer.js";

import { BoxPlotRenderer } from "./lib/renderers/box-plot-renderer.js";
import { GroupedBoxPlotRenderer } from "./lib/renderers/grouped-box-plot-renderer.js";

import {
  saveVizState,
  rememberVizState,
  loadVizState,
  clearVizState,
  type VizState,
  type SerializedDataSlot,
} from "./lib/viz-storage.js";

// ============================================================
// УТИЛИТЫ И ВАЛИДАЦИЯ
// ============================================================

const ALLOWED_EXTENSIONS = ["csv", "xlsx", "xls"] as const;

function getExtension(filename: string): string {
  return filename.toLowerCase().split(".").pop() ?? "";
}

function isAllowedFile(file: File): boolean {
  return (ALLOWED_EXTENSIONS as readonly string[]).includes(
    getExtension(file.name),
  );
}

function showError(message: string) {
  errorDiv.textContent = message;
  errorDiv.style.display = "block";
  window.setTimeout(() => {
    errorDiv.style.display = "none";
  }, 5000);
}

function rejectAnimation() {
  dropZone.classList.add("reject");
  window.setTimeout(() => dropZone.classList.remove("reject"), 500);
}

// ============================================================
// DOM-ЭЛЕМЕНТЫ
// ============================================================

const dropZone = document.getElementById("drop-zone") as HTMLDivElement;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const hasHeadersCheckbox = document.getElementById(
  "has-headers",
) as HTMLInputElement;
const resultDiv = document.getElementById("result") as HTMLDivElement;
const errorDiv = document.getElementById("error") as HTMLDivElement;
const currentFileBar = document.getElementById(
  "current-file-bar",
) as HTMLDivElement;
const currentFileNameEl = document.getElementById(
  "current-file-name",
) as HTMLSpanElement;
const newFileBtn = document.getElementById("new-file-btn") as HTMLButtonElement;
const headerModal = document.getElementById(
  "header-mode-modal",
) as HTMLDivElement;
const modalDrop = document.getElementById("modal-drop") as HTMLButtonElement;
const modalKeep = document.getElementById("modal-keep") as HTMLButtonElement;
const modalCancel = document.getElementById(
  "modal-cancel",
) as HTMLButtonElement;
const promoteModal = document.getElementById(
  "promote-headers-modal",
) as HTMLDivElement;
const promoteConfirm = document.getElementById(
  "promote-confirm",
) as HTMLButtonElement;
const promoteCancel = document.getElementById(
  "promote-cancel",
) as HTMLButtonElement;
const delimiterLabel = document.getElementById(
  "delimiter-label",
) as HTMLLabelElement;
const delimiterSelect = document.getElementById(
  "delimiter-select",
) as HTMLSelectElement;
const delimiterDetected = document.getElementById(
  "delimiter-detected",
) as HTMLSpanElement;

const pageUpload = document.getElementById("page-upload") as HTMLDivElement;
const pageVisualize = document.getElementById(
  "page-visualize",
) as HTMLDivElement;
const nextBtn = document.getElementById("next-btn") as HTMLButtonElement;
const backBtn = document.getElementById("back-btn") as HTMLButtonElement;
const vizFileName = document.getElementById("viz-file-name") as HTMLSpanElement;
const togglePanelsBtn = document.getElementById(
  "toggle-panels-btn",
) as HTMLButtonElement;
const vizLayout = document.getElementById("viz-layout") as HTMLDivElement;
const columnsList = document.getElementById("columns-list") as HTMLUListElement;

// Прогресс в тулбаре
const toolbarProgress = document.getElementById(
  "toolbar-progress",
) as HTMLDivElement;
const toolbarProgressCount = document.getElementById(
  "toolbar-progress-count",
) as HTMLSpanElement;
const toolbarProgressBar = document.getElementById(
  "toolbar-progress-bar",
) as HTMLProgressElement;
const toolbarProgressPct = document.getElementById(
  "toolbar-progress-pct",
) as HTMLSpanElement;

const settingsPanel = document.getElementById("settings-panel") as HTMLElement;
const settingsContent = document.getElementById(
  "settings-content",
) as HTMLElement;
const settingsPanelTitle = document.getElementById(
  "settings-panel-title",
) as HTMLElement;
const settingsCloseBtn = document.getElementById(
  "settings-close-btn",
) as HTMLButtonElement;

const vizCanvas = document.getElementById("viz-canvas") as HTMLDivElement;
const vizEmptyState = document.getElementById(
  "viz-empty-state",
) as HTMLDivElement;

// Кнопка и модалка «Открыть из проекта»
const loadFromProjectBtn = document.getElementById(
  "load-from-project-btn",
) as HTMLButtonElement;
const datasetModal = document.getElementById("dataset-modal") as HTMLDivElement;
const datasetModalList = document.getElementById(
  "dataset-modal-list",
) as HTMLDivElement;
const datasetModalCancel = document.getElementById(
  "dataset-modal-cancel",
) as HTMLButtonElement;
const datasetBrowserUp = document.getElementById(
  "dataset-browser-up",
) as HTMLButtonElement;
const datasetBrowserPath = document.getElementById(
  "dataset-browser-path",
) as HTMLElement;

const badRowsModal = document.getElementById(
  "bad-rows-modal",
) as HTMLDivElement;
const badRowsErrorsCount = document.getElementById(
  "bad-rows-errors-count",
) as HTMLSpanElement;
const badRowsWarningsCount = document.getElementById(
  "bad-rows-warnings-count",
) as HTMLSpanElement;
const badRowsErrorsTbody = document.getElementById(
  "bad-rows-tbody-errors",
) as HTMLTableSectionElement;
const badRowsWarningsTbody = document.getElementById(
  "bad-rows-tbody-warnings",
) as HTMLTableSectionElement;
const badRowsCancel = document.getElementById(
  "bad-rows-cancel",
) as HTMLButtonElement;

// Глобальный тултип для значков «?»
const infoTooltip = document.createElement("div");
infoTooltip.className = "info-tooltip hidden";
document.body.appendChild(infoTooltip);

function showInfoTooltip(target: HTMLElement) {
  const text = target.getAttribute("data-tooltip");
  if (!text) return;
  infoTooltip.textContent = text;
  infoTooltip.classList.remove("hidden");

  // Позиционируем: по умолчанию над значком, по центру
  const rect = target.getBoundingClientRect();
  const tipRect = infoTooltip.getBoundingClientRect();

  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  let top = rect.top - tipRect.height - 10;

  // Не вылезаем за края окна
  if (left < 8) left = 8;
  if (left + tipRect.width > window.innerWidth - 8) {
    left = window.innerWidth - tipRect.width - 8;
  }
  // Если сверху нет места — показываем снизу
  if (top < 8) {
    top = rect.bottom + 10;
  }

  infoTooltip.style.left = `${left}px`;
  infoTooltip.style.top = `${top}px`;
}

function hideInfoTooltip() {
  infoTooltip.classList.add("hidden");
}

for (const icon of document.querySelectorAll<HTMLButtonElement>(".system-setting-help")) {
  icon.setAttribute("aria-label", icon.dataset.tooltip!);
  icon.addEventListener("mouseenter", () => showInfoTooltip(icon));
  icon.addEventListener("mouseleave", hideInfoTooltip);
  icon.addEventListener("focus", () => showInfoTooltip(icon));
  icon.addEventListener("blur", hideInfoTooltip);
  icon.addEventListener("click", () => showInfoTooltip(icon));
  icon.addEventListener("keydown", event => {
    if (event.key === "Escape") hideInfoTooltip();
  });
}

// ============================================================
// СОСТОЯНИЕ ПРИЛОЖЕНИЯ
// ============================================================

let currentData: ParsedData | null = null;
let currentFileName = "";
let selectedColumnIndex: number | null = null;
let vizScreenInitialized = false;

// ---- Сортировка списка колонок ----
//
// "original"   — в порядке файла (по умолчанию)
// "az" / "za"  — по имени
// "type-asc"   — по группе типа, внутри группы A-Z
// "type-desc"  — по группе типа в обратном порядке, внутри группы Z-A
type ColumnsSortMode = "original" | "az" | "za" | "type-asc" | "type-desc";

const COLUMNS_SORT_STORAGE_KEY = "sift.columnsSortMode";

function loadColumnsSortMode(): ColumnsSortMode {
  try {
    const raw = localStorage.getItem(COLUMNS_SORT_STORAGE_KEY);
    if (
      raw === "original" ||
      raw === "az" ||
      raw === "za" ||
      raw === "type-asc" ||
      raw === "type-desc"
    ) {
      return raw;
    }
  } catch {
    /* localStorage может быть недоступен */
  }
  return "original";
}

function saveColumnsSortMode(mode: ColumnsSortMode): void {
  try {
    localStorage.setItem(COLUMNS_SORT_STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
}

let columnsSortMode: ColumnsSortMode = loadColumnsSortMode();

/** Канонический порядок типов для режима "по типу". */
const COLUMN_TYPE_ORDER: ColumnType["type"][] = [
  "numeric",
  "ordinal",
  "boolean",
  "date",
  "datetime",
  "string",
  "mixed",
  "empty",
];

// ============================================================
// ЗАГРУЗКА ФАЙЛА
// ============================================================

let nativePreview: NativePreview | undefined;
let openingNative = false;
const statusLineEl = document.getElementById("status-line")!;
const nativeRedraw = new Map<string, { redraw(): void; stop(): void }>();

async function openNative(source: "project" | "pick" | "repreview", path?: string) {
  if (openingNative) return;
  openingNative = true;
  errorDiv.style.display = "none";
  statusLineEl.textContent = "Читаем предпросмотр…";
  try {
    const selected = await selectNative(source, {
      header: hasHeadersCheckbox.checked, delimiter: delimiterSelect.value, path, id: nativePreview?.id,
    });
    if ("cancelled" in selected) {
      statusLineEl.textContent = "";
      return;
    }
    if ("workbook" in selected) {
      await handleFile(await loadSelectedFile(selected));
      return;
    }
    const layout = !currentData ? await loadVizState() : null;
    const recoverLayout = layout && !layout.workspaceId && layout.fileName === selected.name;
    await saveNativeSession(selected.id, selected.name, selected.fileBytes, hasHeadersCheckbox.checked, delimiterSelect.value);
    if (!recoverLayout) await clearVizState();
    resetVizOptions();
    useNativePreview(selected);
    if (recoverLayout) reopenWorkspace(layout);
  } catch (error) {
    statusLineEl.textContent = "";
    showError("Не удалось открыть файл: " + (error as Error).message);
  } finally {
    openingNative = false;
  }
}

function useNativePreview(selected: NativePreview) {
    nativePreview = selected;
    vizScreenInitialized = false;
    currentFileName = selected.name;
    currentData = {
      headers: selected.headers, rows: selected.rows, columnTypes: inferColumnTypes(selected.headers, selected.rows),
      rowCount: selected.rows.length, columnCount: selected.headers.length, fileName: selected.name,
      hasHeaders: hasHeadersCheckbox.checked, detectedHeaders: hasHeadersCheckbox.checked, dropFirstRow: false,
      delimiter: selected.delimiter, delimiterAuto: delimiterSelect.value === "auto", sourceFormat: "csv",
    };
    dropZone.style.display = "none";
    loadFromProjectBtn.style.display = "none";
    currentFileBar.style.display = "flex";
    currentFileNameEl.textContent = selected.name;
    delimiterLabel.classList.remove("hidden");
    delimiterDetected.textContent = visualizeDelimiter(selected.delimiter);
    renderResult(currentData, new File([], selected.name), selected.fileBytes);
    nextBtn.style.display = "inline-flex";
}

dropZone.addEventListener("click", async event => {
  if (event.target === fileInput) return;
  if (await nativeAvailable) { stopNative(); await openNative("pick"); }
  else fileInput.click();
});

fileInput.addEventListener("change", () => {
  if (fileInput.files?.length) handleFile(fileInput.files[0]);
});

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("dragover");
});
dropZone.addEventListener("dragleave", () =>
  dropZone.classList.remove("dragover"),
);
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");

  if (e.dataTransfer?.files?.length) {
    handleFile(e.dataTransfer.files[0]);
    return;
  }

  showError(
    "Chrome блокирует drag из панели VS Code. Используйте кнопку «Открыть датасет из проекта» выше или перетащите файл из проводника Windows.",
  );
});

document.addEventListener("paste", (e) => {
  if (dropZone.style.display === "none") return;

  const items = e.clipboardData?.items;
  if (!items) return;

  let foundFile: File | null = null;
  for (const item of items) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file) {
        foundFile = file;
        break;
      }
    }
  }

  if (foundFile) {
    e.preventDefault();
    handleFile(foundFile);
    return;
  }

  const text = e.clipboardData?.getData("text/plain");
  if (text && text.trim().length > 0) {
    e.preventDefault();
    showError(
      "Вставка текста не поддерживается. Скопируйте файл (.csv, .xlsx, .xls) в проводнике и вставьте через Ctrl+V.",
    );
    rejectAnimation();
  }
});

newFileBtn.addEventListener("click", async () => {
  stopNative();
  nativePreview = undefined;
  showNativeToolbar(false);
  await clearSession();
  await clearVizState();
  resetVizOptions();
  vizScreenInitialized = false;

  // Сортировку колонок НЕ сбрасываем: это пользовательское
  // предпочтение, оно живёт в localStorage и переносится между файлами.

  currentFileBar.style.display = "none";
  dropZone.style.display = "";
  loadFromProjectBtn.style.display = "";
  resultDiv.innerHTML = "";
  fileInput.value = "";
  delimiterSelect.value = "auto";
  delimiterDetected.textContent = "";

  nextBtn.style.display = "none";
  currentData = null;
  currentFileName = "";
});

hasHeadersCheckbox.addEventListener("change", async () => {
  if (nativePreview) { stopNative(); await openNative("repreview"); return; }
  const session = await loadSession();
  if (!session) return;

  const file = sessionToFile(session);
  const nowChecked = hasHeadersCheckbox.checked;

  if (nowChecked) {
    const mode = await askPromoteToHeaders();
    if (mode === "cancel") {
      hasHeadersCheckbox.checked = false;
      return;
    }
    await handleFile(file, true, false);
  } else {
    const mode = await askHeaderMode();
    if (mode === "cancel") {
      hasHeadersCheckbox.checked = true;
      return;
    }
    await handleFile(file, false, mode === "drop");
  }
});

delimiterSelect.addEventListener("change", async () => {
  if (nativePreview) { stopNative(); await openNative("repreview"); return; }
  const session = await loadSession();
  if (!session) return;

  const file = sessionToFile(session);
  await handleFile(
    file,
    hasHeadersCheckbox.checked,
    session.dropFirstRow,
    delimiterSelect.value,
  );
});

async function handleFile(
  file: File,
  overrideHeaders?: boolean,
  dropFirstRow: boolean = false,
  overrideDelimiter?: string,
) {
  if (!isAllowedFile(file)) {
    const ext = getExtension(file.name) || "(без расширения)";
    showError(
      `Формат «${ext}» не поддерживается. Разрешены: ${ALLOWED_EXTENSIONS.map((e) => "." + e).join(", ")}`,
    );
    rejectAnimation();
    return;
  }

  if (getExtension(file.name) === "csv" && file.size > BROWSER_CSV_MAX_BYTES) {
    showError(LARGE_CSV_BROWSER_MESSAGE);
    return;
  }

  errorDiv.style.display = "none";

  const isFirstLoad = resultDiv.innerHTML.trim() === "";
  if (isFirstLoad) {
    resultDiv.innerHTML =
      '<p style="padding: 20px; color: #666;">Загрузка и парсинг…</p>';
  } else {
    resultDiv.classList.add("loading");
  }

  try {
    const delimiter = overrideDelimiter ?? (delimiterSelect.value as string);

    const data = await loadFile(file, {
      hasHeaders: overrideHeaders,
      dropFirstRow,
      delimiter,
    });

    hasHeadersCheckbox.checked = data.hasHeaders;

    if (data.sourceFormat === "csv") {
      delimiterLabel.classList.remove("hidden");
      delimiterSelect.value = data.delimiterAuto ? "auto" : data.delimiter;
      if (data.delimiterAuto && data.delimiter) {
        delimiterDetected.textContent = `→ "${visualizeDelimiter(data.delimiter)}"`;
      } else {
        delimiterDetected.textContent = "";
      }
    } else {
      delimiterLabel.classList.add("hidden");
      delimiterDetected.textContent = "";
    }

    await saveSession(
      file,
      data.hasHeaders,
      data.dropFirstRow,
      delimiterSelect.value,
    );

    dropZone.style.display = "none";
    loadFromProjectBtn.style.display = "none";
    currentFileBar.style.display = "flex";
    currentFileNameEl.textContent = file.name;

    if (nativePreview) {
      stopNative();
      resetVizOptions();
      vizScreenInitialized = false;
      nativePreview = undefined;
    }
    showNativeToolbar(false);
    renderResult(data, file);

    currentData = data;
    currentFileName = file.name;
    nextBtn.style.display = "inline-flex";
  } catch (err) {
    showError(`Ошибка: ${(err as Error).message}`);
    if (isFirstLoad) resultDiv.innerHTML = "";
  } finally {
    resultDiv.classList.remove("loading");
  }
}

// ============================================================
// ЗАГРУЗКА ФАЙЛА ИЗ ПРОЕКТА (dev-режим, файловый браузер)
// ============================================================

interface BrowserItem {
  name: string;
  type: "dir" | "file";
  path: string;
}
interface BrowserResponse {
  path: string;
  items: BrowserItem[];
}

let browserCurrentPath = "";

loadFromProjectBtn.addEventListener("click", () => {
  void navigateBrowser("public/datasets");
  openDatasetModal();
});

datasetModalCancel.addEventListener("click", closeDatasetModal);

datasetBrowserUp.addEventListener("click", () => {
  if (!browserCurrentPath) return;
  const parent = browserCurrentPath.split("/").slice(0, -1).join("/");
  void navigateBrowser(parent);
});

async function navigateBrowser(dir: string) {
  datasetModalList.innerHTML = `<div class="dataset-modal-empty">Загрузка…</div>`;
  datasetBrowserPath.textContent = "/" + dir;
  datasetBrowserUp.disabled = dir === "";

  let data: BrowserResponse;
  try {
    const res = await fetch(`/api/list-files?dir=${encodeURIComponent(dir)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as BrowserResponse;
  } catch (err) {
    datasetModalList.innerHTML = `
      <div class="dataset-modal-empty">
        Не удалось открыть папку: ${escapeHtml((err as Error).message)}
      </div>`;
    return;
  }

  browserCurrentPath = data.path;

  if (data.items.length === 0) {
    datasetModalList.innerHTML = `<div class="dataset-modal-empty">Папка пуста</div>`;
    return;
  }

  const allowedExt = /\.(csv|xlsx|xls)$/i;

  datasetModalList.innerHTML = data.items
    .map((it) => {
      if (it.type === "dir") {
        return `
          <div class="dataset-modal-item dir"
               data-type="dir"
               data-path="${escapeHtml(it.path)}">
            <span class="dataset-modal-name">${escapeHtml(it.name)}</span>
          </div>`;
      }
      const ok = allowedExt.test(it.name);
      return `
        <div class="dataset-modal-item file ${ok ? "" : "disabled"}"
             data-type="file"
             data-path="${escapeHtml(it.path)}"
             data-name="${escapeHtml(it.name)}"
             ${ok ? "" : 'title="Формат не поддерживается"'}>
          <span class="dataset-modal-name">${escapeHtml(it.name)}</span>
        </div>`;
    })
    .join("");

  datasetModalList
    .querySelectorAll<HTMLElement>(".dataset-modal-item")
    .forEach((el) => {
      el.addEventListener("click", () => {
        const type = el.getAttribute("data-type");
        const p = el.getAttribute("data-path") ?? "";

        if (type === "dir") {
          void navigateBrowser(p);
          return;
        }
        if (el.classList.contains("disabled")) return;

        const name =
          el.getAttribute("data-name") ?? p.split("/").pop() ?? "file";
        void loadFileFromProject(p, name);
      });
    });
}

async function loadFileFromProject(path: string, name: string) {
  closeDatasetModal();
  if (name.toLowerCase().endsWith(".csv") && await nativeAvailable) {
    stopNative();
    await openNative("project", path);
    return;
  }
  try {
    const res = await fetch(`/api/read-file?path=${encodeURIComponent(path)}`);
    if (res.status === 413) throw new Error(await res.text());
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const file = new File([blob], name, {
      type: blob.type || "application/octet-stream",
    });
    await handleFile(file);
  } catch (err) {
    showError(`Не удалось открыть ${name}: ${(err as Error).message}`);
  }
}

function openDatasetModal() {
  const scrollbarWidth =
    window.innerWidth - document.documentElement.clientWidth;
  document.body.style.setProperty("--scrollbar-width", `${scrollbarWidth}px`);
  document.body.classList.add("modal-open");
  datasetModal.classList.add("open");
}

function closeDatasetModal() {
  datasetModal.classList.remove("open");
  document.body.classList.remove("modal-open");
}

// ============================================================
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// ============================================================

function visualizeDelimiter(d: string): string {
  if (d === "\t") return "\\t";
  if (d === ",") return ",";
  if (d === ";") return ";";
  if (d === "|") return "|";
  return d;
}

function askHeaderMode(): Promise<"drop" | "keep" | "cancel"> {
  return new Promise((resolve) => {
    const scrollbarWidth =
      window.innerWidth - document.documentElement.clientWidth;
    document.body.style.setProperty("--scrollbar-width", `${scrollbarWidth}px`);

    const savedScrollY = window.scrollY;

    document.body.classList.add("modal-open");
    headerModal.classList.add("open");

    const cleanup = () => {
      headerModal.classList.remove("open");
      document.body.classList.remove("modal-open");
      window.scrollTo({
        top: savedScrollY,
        behavior: "instant" as ScrollBehavior,
      });
      modalDrop.removeEventListener("click", onDrop);
      modalKeep.removeEventListener("click", onKeep);
      modalCancel.removeEventListener("click", onCancel);
    };

    const onDrop = () => {
      cleanup();
      resolve("drop");
    };
    const onKeep = () => {
      cleanup();
      resolve("keep");
    };
    const onCancel = () => {
      cleanup();
      resolve("cancel");
    };

    modalDrop.addEventListener("click", onDrop);
    modalKeep.addEventListener("click", onKeep);
    modalCancel.addEventListener("click", onCancel);
  });
}

function askPromoteToHeaders(): Promise<"promote" | "cancel"> {
  return new Promise((resolve) => {
    const scrollbarWidth =
      window.innerWidth - document.documentElement.clientWidth;
    document.body.style.setProperty("--scrollbar-width", `${scrollbarWidth}px`);
    const savedScrollY = window.scrollY;

    document.body.classList.add("modal-open");
    promoteModal.classList.add("open");

    const cleanup = () => {
      promoteModal.classList.remove("open");
      document.body.classList.remove("modal-open");
      window.scrollTo({
        top: savedScrollY,
        behavior: "instant" as ScrollBehavior,
      });
      promoteConfirm.removeEventListener("click", onConfirm);
      promoteCancel.removeEventListener("click", onCancel);
    };

    const onConfirm = () => {
      cleanup();
      resolve("promote");
    };
    const onCancel = () => {
      cleanup();
      resolve("cancel");
    };

    promoteConfirm.addEventListener("click", onConfirm);
    promoteCancel.addEventListener("click", onCancel);
  });
}

async function restoreSession() {
  try {
    const session = await loadSession();
    if (!session) {
      const previous = await loadVizState();
      if (previous?.cards.length && !previous.workspaceId) {
        statusLineEl.textContent = `Чтобы восстановить рабочее поле, откройте прежний файл «${previous.fileName}».`;
      }
      return;
    }

    hasHeadersCheckbox.checked = session.hasHeaders;
    delimiterSelect.value = session.delimiter || "auto";

    const vizState = await loadVizState();
    const layout = vizState?.fileName === session.fileName && vizState.workspaceId === session.nativeId ? vizState : null;
    if (session.nativeId) {
      statusLineEl.textContent = "Восстанавливаем рабочее поле…";
      const selected = await selectNative("restore", {
        id: session.nativeId, header: session.hasHeaders, delimiter: session.delimiter,
      });
      if ("cancelled" in selected || "workbook" in selected) throw new Error("Сохранённый CSV недоступен.");
      useNativePreview(selected);
    } else {
      await handleFile(sessionToFile(session), session.hasHeaders, session.dropFirstRow, session.delimiter);
    }
    if (currentData && layout && (layout.workspaceOpen !== undefined || layout.cards.length)) reopenWorkspace(layout);
  } catch (err) {
    statusLineEl.textContent = "";
    showError("Не удалось восстановить сеанс: " + (err as Error).message);
  }
}

function reopenWorkspace(layout: VizState) {
  const show = layout.workspaceOpen !== false;
  pageUpload.classList.toggle("active", !show);
  pageVisualize.classList.toggle("active", show);
  vizFileName.textContent = currentFileName;
  showNativeToolbar(Boolean(nativePreview));
  renderColumnsList();
  renderVizOptions();
  restoreVizState(layout);
  updateColumnsAvailability();
  vizScreenInitialized = true;
  scheduleSaveVizState();
}

// ============================================================
// РЕНДЕР СТРАНИЦЫ ЗАГРУЗКИ
// ============================================================

function renderResult(data: ParsedData, file: File, streamFileBytes?: number) {
  const previewRows = data.rows.slice(0, 50);
  const mem = collectMemoryStats(file, data);
  const memoryRatio =
    mem.fileSize > 0 ? (mem.parsedSize / mem.fileSize).toFixed(1) : "—";

  const headersChip = data.hasHeaders
    ? `<span class="status-chip good"><span class="chip-label">заголовки:</span> первая строка</span>`
    : data.dropFirstRow
      ? `<span class="status-chip warn"><span class="chip-label">заголовки:</span> первая строка удалена</span>`
      : `<span class="status-chip warn"><span class="chip-label">заголовки:</span> первая строка в данных</span>`;

  const delimiterChip =
    data.sourceFormat === "csv"
      ? `<span class="status-chip info"><span class="chip-label">разделитель:</span> "${visualizeDelimiter(data.delimiter)}"${data.delimiterAuto ? " (авто)" : ""}</span>`
      : "";

  const numericCount = data.columnTypes.filter(
    (c) => c.type === "numeric",
  ).length;
  const typesChip = `<span class="status-chip info"><span class="chip-label">числовых колонок:</span> ${numericCount} из ${data.columnCount}</span>`;
  const rowsChip = `<span class="status-chip info"><span class="chip-label">строк данных:</span> ${data.rowCount.toLocaleString("ru-RU")}</span>`;

  const statusLine = document.getElementById("status-line") as HTMLDivElement;
  if (statusLine) {
    const streamChip = streamFileBytes === undefined ? rowsChip
      : `<span class="status-chip info">Предпросмотр: ${data.rows.length} строк · ${formatBytes(streamFileBytes)}</span>`;
    statusLine.innerHTML = headersChip + delimiterChip + typesChip + streamChip;
  }

  const html = `
        <div class="card">
            <h3 class="card-title">Файл</h3>
            <div class="file-row">
                <div class="metric">
                    <span class="value">${data.rowCount.toLocaleString("ru-RU")}</span>
                    <span class="label">Строк</span>
                </div>
                <div class="metric">
                    <span class="value">${data.columnCount}</span>
                    <span class="label">Колонок</span>
                </div>
            </div>
        </div>

        <div class="card">
            <h3 class="card-title">Память</h3>
            <div class="memory-row">
                <div class="metric info">
                    <span class="value">${formatBytes(mem.fileSize)}</span>
                    <span class="label">Размер файла</span>
                </div>
                <div class="metric warn">
                    <span class="value">${formatBytes(mem.parsedSize)}</span>
                    <span class="label">Оценка в памяти ×${memoryRatio}</span>
                </div>
                <div class="metric">
                    <span class="value">${formatBytes(mem.numericCompactSize)}</span>
                    <span class="label">Числа в Float64Array</span>
                </div>
                ${
                  mem.heapUsed > 0
                    ? `
                    <div class="metric">
                        <span class="value">${formatBytes(mem.heapUsed)}</span>
                        <span class="label">JS Heap Used</span>
                    </div>
                `
                    : ""
                }
            </div>
        </div>

        <div class="card">
            <h3 class="card-title">Типы колонок</h3>
            <div class="columns">
                ${data.columnTypes
                  .map(
                    (ct) => `
                    <span class="column-badge ${ct.type}" title="Числовых значений: ${Math.round(ct.numericRatio * 100)}%">
                        ${escapeHtml(ct.name)} · ${ct.type}
                    </span>
                `,
                  )
                  .join("")}
            </div>
        </div>

        <div class="card">
            <h3 class="card-title">Предпросмотр ${previewRows.length < data.rowCount ? `— первые ${previewRows.length} из ${data.rowCount}` : ""}</h3>
            <div class="table-wrapper">
                <table>
                    <thead>
                        <tr>${data.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>
                    </thead>
                    <tbody>
                        ${previewRows
                          .map(
                            (row) => `
                            <tr>${row.map((cell) => `<td>${cell == null ? "" : escapeHtml(String(cell))}</td>`).join("")}</tr>
                        `,
                          )
                          .join("")}
                    </tbody>
                </table>
            </div>
        </div>
    `;

  resultDiv.innerHTML = html;
  if (streamFileBytes !== undefined) {
    for (const card of [...resultDiv.querySelectorAll(".card")].slice(0, 2)) card.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c]!,
  );
}

function formatNumberRu(x: number): string {
  if (!isFinite(x)) return String(x);
  const a = Math.abs(x);
  if (a >= 1e6 || (a > 0 && a < 1e-3)) return x.toExponential(2);
  if (Number.isInteger(x)) return x.toLocaleString("ru-RU");
  if (a >= 100) return x.toFixed(1);
  return x.toFixed(2);
}

// ============================================================
// НАВИГАЦИЯ МЕЖДУ СТРАНИЦАМИ
// ============================================================

nextBtn.addEventListener("click", () => {
  if (!currentData) return;

  pageUpload.classList.remove("active");
  pageVisualize.classList.add("active");

  vizFileName.textContent = currentFileName;
  showNativeToolbar(Boolean(nativePreview));

  renderColumnsList();

  if (!vizScreenInitialized) {
    // Первый переход на страницу 2 — сбрасываем состояние и создаём лист
    resetVizOptions();
    vizScreenInitialized = true;
  } else {
    // Уже были здесь — обновляем доступность колонок
    updateColumnsAvailability();
  }

  // Если по какой-то причине листов нет — создаём первый
  if (sheets.length === 0) {
    createSheet();
  }

  scheduleSaveVizState();
  window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
});
backBtn.addEventListener("click", () => {
  pageVisualize.classList.remove("active");
  pageUpload.classList.add("active");
  scheduleSaveVizState();
});

togglePanelsBtn.addEventListener("click", () => {
  const hidden = vizLayout.classList.toggle("panels-hidden");
  togglePanelsBtn.textContent = hidden ? "Показать панели" : "Скрыть панели";
  scheduleSaveVizState();
});

// ============================================================
// СПИСОК КОЛОНОК
// ============================================================

function renderColumnsList() {
  if (!currentData) return;

  ensureColumnsToolbar();

  const sorted = sortColumnEntries(currentData.columnTypes);

  columnsList.innerHTML = sorted
    .map(
      ({ ct, idx }) => `
        <li data-index="${idx}" class="${ct.type}">
            ${escapeHtml(ct.name)}
        </li>
    `,
    )
    .join("");

  columnsList.querySelectorAll("li").forEach((li) => {
    const idx = Number(li.getAttribute("data-index"));

    li.setAttribute("draggable", "true");
    li.addEventListener("dragstart", (e) => {
      if (e.dataTransfer) {
        e.dataTransfer.setData("application/x-sift-column", String(idx));
        e.dataTransfer.effectAllowed = "copy";
      }
    });

    li.addEventListener("click", () => {
      selectColumn(idx);
    });

    li.addEventListener("dblclick", () => {
      assignColumnOnDoubleClick(idx);
    });

    // Восстанавливаем выделение после пересортировки
    if (selectedColumnIndex !== null && idx === selectedColumnIndex) {
      li.classList.add("selected");
    }
  });

  updateColumnsAvailability();
}

/**
 * Возвращает массив { ct, idx } в порядке, заданном columnsSortMode.
 * idx — исходный индекс в currentData.columnTypes, нужен для
 * drag-and-drop и валидации совместимости.
 */
function sortColumnEntries(
  columnTypes: ColumnType[],
): { ct: ColumnType; idx: number }[] {
  const items = columnTypes.map((ct, idx) => ({ ct, idx }));
  if (columnsSortMode === "original") return items;

  const cmpRu = (a: string, b: string) => a.localeCompare(b, "ru");
  const arr = [...items];

  switch (columnsSortMode) {
    case "az":
      arr.sort((a, b) => cmpRu(a.ct.name, b.ct.name));
      break;

    case "za":
      arr.sort((a, b) => cmpRu(b.ct.name, a.ct.name));
      break;

    case "type-asc":
    case "type-desc": {
      // Порядок ГРУПП типов всегда одинаковый (numeric → ordinal → ...).
      // Меняется только направление сортировки имён ВНУТРИ группы.
      const nameDir = columnsSortMode === "type-asc" ? 1 : -1;
      arr.sort((a, b) => {
        const ai = COLUMN_TYPE_ORDER.indexOf(a.ct.type);
        const bi = COLUMN_TYPE_ORDER.indexOf(b.ct.type);
        if (ai !== bi) return ai - bi; // порядок групп фиксирован
        return cmpRu(a.ct.name, b.ct.name) * nameDir; // направление имён
      });
      break;
    }
  }

  return arr;
}

// ------------------------------------------------------------
// ТУЛБАР СОРТИРОВКИ НАД СПИСКОМ КОЛОНОК
// ------------------------------------------------------------

function ensureColumnsToolbar(): void {
  if (document.getElementById("columns-toolbar")) return;

  const toolbar = document.createElement("div");
  toolbar.id = "columns-toolbar";
  toolbar.className = "columns-toolbar";
  toolbar.innerHTML = `
    <select class="columns-sort-select" id="columns-sort-select"
            title="Сортировка списка колонок">
      <option value="original">Исходный</option>
      <option value="az">A → Я</option>
      <option value="za">Я → A</option>
      <option value="type-asc">По типу ↑</option>
      <option value="type-desc">По типу ↓</option>
    </select>
  `;

  columnsList.parentElement?.insertBefore(toolbar, columnsList);

  const select = toolbar.querySelector(
    "#columns-sort-select",
  ) as HTMLSelectElement;
  select.value = columnsSortMode;

  select.addEventListener("change", () => {
    columnsSortMode = select.value as ColumnsSortMode;
    saveColumnsSortMode(columnsSortMode);
    renderColumnsList();
  });
}

function selectColumn(index: number) {
  if (!currentData) return;

  if (!activeCardId) return;

  if (!isColumnCompatible(index)) {
    const li = columnsList.querySelector(`li[data-index="${index}"]`);
    if (li) {
      li.classList.add("reject");
      setTimeout(() => li.classList.remove("reject"), 400);
    }
    return;
  }

  selectedColumnIndex = index;

  columnsList.querySelectorAll("li").forEach((li) => {
    li.classList.toggle(
      "selected",
      Number(li.getAttribute("data-index")) === index,
    );
  });
}

function isColumnCompatible(columnIndex: number): boolean {
  if (!currentData || !activeCardId) return true;

  const card = vizCards.find((c) => c.id === activeCardId);
  if (!card) return true;

  const viz = VIZ_OPTIONS.find((v) => v.id === card.vizId);
  if (!viz) return true;

  const colType = currentData.columnTypes[columnIndex].type;
  return viz.types.includes(colType);
}

function updateColumnsAvailability() {
  if (!currentData) return;

  if (!activeCardId) {
    columnsList.querySelectorAll("li").forEach((li) => {
      li.classList.remove("incompatible");
    });
    return;
  }

  columnsList.querySelectorAll("li").forEach((li) => {
    const idx = Number(li.getAttribute("data-index"));
    const compatible = isColumnCompatible(idx);
    li.classList.toggle("incompatible", !compatible);
  });
}

// ============================================================
// ПАНЕЛЬ ВИЗУАЛИЗАЦИЙ
// ============================================================

interface VizOption {
  id: string;
  label: string;
  types: string[];
  section: "histogram" | "barchart" | "boxplot" | "pie" | "business" | "other";
  enabled: boolean;
  icon: string;
  defaultTitle?: string;
}

const PIE_CATEGORIES = ["string", "mixed", "boolean", "date", "datetime", "ordinal"];

function pieMode(id: string): PieMode | undefined {
  if (id === "piechart") return "count";
  if (id === "piechart-sum") return "sum";
  if (id === "piechart-compare") return "compare";
}

function businessMode(id: string): BusinessMode | undefined {
  if (id === "business-trend") return "trend";
  if (id === "business-ranking") return "ranking";
  if (id === "business-ranking-columns") return "ranking-columns";
  if (id === "business-scatter") return "scatter";
}

const VIZ_OPTIONS: VizOption[] = [
  // ============ ГИСТОГРАММЫ ============
  {
    id: "histogram",
    label: "С бинами",
    types: ["numeric"],
    section: "histogram",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="20" x2="4" y2="14"/>
            <line x1="9" y1="20" x2="9" y2="8"/>
            <line x1="14" y1="20" x2="14" y2="4"/>
            <line x1="19" y1="20" x2="19" y2="12"/>
            <line x1="2" y1="21" x2="22" y2="21"/>
        </svg>`,
  },
  {
    id: "histogram-buckets",
    label: "С диапазонами",
    defaultTitle: "Гистограмма с диапазонами",
    types: ["numeric"],
    section: "histogram",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="14" width="5" height="6"/>
            <rect x="9" y="8" width="5" height="12"/>
            <rect x="15" y="4" width="6" height="16"/>
            <line x1="2" y1="21" x2="22" y2="21"/>
        </svg>`,
  },
  {
    id: "histogram-grouped",
    label: "С накоплением",
    defaultTitle: "Гистограмма с группировкой",
    // Карточке нужны оба типа: numeric (значения) + категориальный (группировка).
    types: [
      "numeric",
      "string",
      "mixed",
      "boolean",
      "date",
      "datetime",
      "ordinal",
    ],
    section: "histogram",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="20" x2="4" y2="12"/>
            <line x1="6" y1="20" x2="6" y2="16"/>
            <line x1="11" y1="20" x2="11" y2="8"/>
            <line x1="13" y1="20" x2="13" y2="13"/>
            <line x1="18" y1="20" x2="18" y2="5"/>
            <line x1="20" y1="20" x2="20" y2="10"/>
            <line x1="2" y1="21" x2="22" y2="21"/>
        </svg>`,
  },

  // ============ ЛИНЕЙЧАТЫЕ ============
  {
    id: "barchart",
    label: "С бинами",
    types: ["numeric"],
    section: "barchart",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="6" x2="14" y2="6"/>
            <line x1="4" y1="12" x2="20" y2="12"/>
            <line x1="4" y1="18" x2="10" y2="18"/>
        </svg>`,
  },
  {
    id: "barchart-buckets",
    label: "С диапазонами",
    defaultTitle: "Линейчатая с диапазонами",
    types: ["numeric"],
    section: "barchart",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="5" x2="18" y2="5"/>
            <line x1="4" y1="10" x2="12" y2="10"/>
            <line x1="4" y1="15" x2="20" y2="15"/>
            <line x1="4" y1="20" x2="15" y2="20"/>
        </svg>`,
  },
  {
    id: "barchart-grouped",
    label: "С накоплением",
    defaultTitle: "Линейчатая с группировкой",
    types: [
      "numeric",
      "string",
      "mixed",
      "boolean",
      "date",
      "datetime",
      "ordinal",
    ],
    section: "barchart",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="5" x2="20" y2="5"/>
            <line x1="4" y1="6.5" x2="14" y2="6.5"/>
            <line x1="4" y1="11" x2="20" y2="11"/>
            <line x1="4" y1="12.5" x2="10" y2="12.5"/>
            <line x1="4" y1="17" x2="20" y2="17"/>
            <line x1="4" y1="18.5" x2="16" y2="18.5"/>
        </svg>`,
  },

  // ============ БОКСПЛОТЫ ============
  {
    id: "boxplot",
    label: "Вертикальный",
    defaultTitle: "Box Plot",
    types: ["numeric"],
    section: "boxplot",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="3" x2="12" y2="7"/>
            <line x1="12" y1="17" x2="12" y2="21"/>
            <rect x="7" y="7" width="10" height="10" rx="1"/>
            <line x1="8" y1="12" x2="16" y2="12"/>
        </svg>`,
  },
  {
    id: "boxplot-horizontal",
    label: "Горизонтальный",
    defaultTitle: "Box Plot (гориз.)",
    types: ["numeric"],
    section: "boxplot",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="3" y1="12" x2="7" y2="12"/>
            <line x1="17" y1="12" x2="21" y2="12"/>
            <rect x="7" y="7" width="10" height="10" rx="1"/>
            <line x1="12" y1="8" x2="12" y2="16"/>
        </svg>`,
  },
  {
    id: "boxplot-grouped",
    label: "С группировкой",
    defaultTitle: "Box Plot с группировкой",
    // Нужны оба типа: numeric (значения) + категориальный (группировка).
    types: [
      "numeric",
      "string",
      "mixed",
      "boolean",
      "date",
      "datetime",
      "ordinal",
    ],
    section: "boxplot",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="6" y1="4" x2="6" y2="20"/>
            <rect x="3" y="8" width="6" height="8" rx="1"/>
            <line x1="3" y1="12" x2="9" y2="12"/>
            <line x1="14" y1="4" x2="14" y2="20"/>
            <rect x="11" y="7" width="6" height="10" rx="1"/>
            <line x1="11" y1="12" x2="17" y2="12"/>
            <line x1="21" y1="6" x2="21" y2="18"/>
            <rect x="19" y="9" width="4" height="6" rx="1"/>
            <line x1="19" y1="12" x2="23" y2="12"/>
        </svg>`,
  },
  // ============ КРУГОВЫЕ ДИАГРАММЫ ============
  {
    id: "piechart",
    label: "Доля записей",
    types: PIE_CATEGORIES,
    section: "pie",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21.21 15.89A10 10 0 1 1 8 2.83"/>
            <path d="M22 12A10 10 0 0 0 12 2v10z"/>
        </svg>`,
  },
  {
    id: "piechart-sum",
    label: "Доля суммы",
    types: [...PIE_CATEGORIES, "numeric"],
    section: "pie",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v5m8 8-4-2M5 18l4-3"/></svg>`,
  },
  {
    id: "piechart-compare",
    label: "Сравнение двух групп",
    types: PIE_CATEGORIES,
    section: "pie",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="6" cy="12" r="4.5"/><circle cx="18" cy="12" r="4.5"/><path d="M6 7.5V12l4 2m8-6.5V12l-4 2"/></svg>`,
  },
  // ============ БИЗНЕС-АНАЛИТИКА ============
  {
    id: "business-trend",
    label: "Динамика во времени",
    types: ["date", "datetime", "numeric"],
    section: "business",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16h16M7 15l4-5 4 2 5-7"/></svg>`,
  },
  {
    id: "business-ranking",
    label: "Рейтинг категорий",
    defaultTitle: "Рейтинг категорий · линейчатый",
    types: [...PIE_CATEGORIES, "numeric"],
    section: "barchart",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4v16M7 6h13M7 12h9M7 18h5"/></svg>`,
  },
  {
    id: "business-ranking-columns",
    label: "Рейтинг категорий",
    defaultTitle: "Рейтинг категорий · столбчатый",
    types: [...PIE_CATEGORIES, "numeric"],
    section: "histogram",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4v16h16M8 16V5m5 11V9m5 7v-3"/></svg>`,
  },
  {
    id: "business-scatter",
    label: "Точечная диаграмма",
    types: ["numeric"],
    section: "business",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4v16h16"/><circle cx="8" cy="15" r="1"/><circle cx="12" cy="10" r="1"/><circle cx="17" cy="6" r="1"/><circle cx="18" cy="12" r="1"/></svg>`,
  },
  // ============ ДРУГОЕ ============
  {
    id: "summary",
    label: "Сводка",
    types: ["numeric"],
    section: "other",
    enabled: true,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="8" y1="6" x2="21" y2="6"/>
            <line x1="8" y1="12" x2="21" y2="12"/>
            <line x1="8" y1="18" x2="21" y2="18"/>
            <line x1="3" y1="6" x2="3.01" y2="6"/>
            <line x1="3" y1="12" x2="3.01" y2="12"/>
            <line x1="3" y1="18" x2="3.01" y2="18"/>
        </svg>`,
  },

  // Фиктивный элемент — реальная карточка-легенда, но создаётся не через
  // панель визуализаций, а по клику на бейдж «Легенда N» в шапке grouped-
  // диаграммы. В панели иконок не отображается.
  {
    id: "legend",
    label: "Легенда",
    types: [],
    section: "other",
    enabled: false,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
    defaultTitle: "Легенда",
  },
];

const VIZ_TEMPLATES: Record<string, string> = {
  boxplot: `
        <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
            <line x1="200" y1="30" x2="200" y2="230" stroke="#c8cfd8" stroke-width="2"/>
            <line x1="160" y1="60" x2="240" y2="60" stroke="#4a9eff" stroke-width="2"/>
            <line x1="160" y1="200" x2="240" y2="200" stroke="#4a9eff" stroke-width="2"/>
            <rect x="140" y="90" width="120" height="80" fill="#e6f2ff" stroke="#4a9eff" stroke-width="2" stroke-dasharray="6 4"/>
            <line x1="140" y1="130" x2="260" y2="130" stroke="#4a9eff" stroke-width="2"/>
            <text x="200" y="250" text-anchor="middle" font-size="12" fill="#94a3b8">Распределение</text>
        </svg>
    `,
  "boxplot-horizontal": `
        <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
            <line x1="40" y1="130" x2="360" y2="130" stroke="#c8cfd8" stroke-width="2"/>
            <line x1="80" y1="90" x2="80" y2="170" stroke="#4a9eff" stroke-width="2"/>
            <line x1="320" y1="90" x2="320" y2="170" stroke="#4a9eff" stroke-width="2"/>
            <rect x="140" y="90" width="120" height="80" fill="#e6f2ff" stroke="#4a9eff" stroke-width="2" stroke-dasharray="6 4"/>
            <line x1="200" y1="90" x2="200" y2="170" stroke="#4a9eff" stroke-width="2"/>
            <text x="200" y="230" text-anchor="middle" font-size="12" fill="#94a3b8">Распределение</text>
        </svg>
    `,
  "boxplot-grouped": `
        <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
            <line x1="40" y1="30" x2="40" y2="220" stroke="#c8cfd8" stroke-width="2"/>
            <line x1="40" y1="220" x2="380" y2="220" stroke="#c8cfd8" stroke-width="2"/>
            <g stroke-width="2">
                <line x1="100" y1="70" x2="100" y2="200" stroke="#4a9eff"/>
                <rect x="80" y="100" width="40" height="70" fill="#e6f2ff" stroke="#4a9eff" stroke-dasharray="6 4"/>
                <line x1="80" y1="135" x2="120" y2="135" stroke="#4a9eff"/>
                <line x1="190" y1="50" x2="190" y2="190" stroke="#f59e0b"/>
                <rect x="170" y="90" width="40" height="60" fill="#fef3c7" stroke="#f59e0b" stroke-dasharray="6 4"/>
                <line x1="170" y1="120" x2="210" y2="120" stroke="#f59e0b"/>
                <line x1="280" y1="90" x2="280" y2="210" stroke="#10b981"/>
                <rect x="260" y="110" width="40" height="80" fill="#d1fae5" stroke="#10b981" stroke-dasharray="6 4"/>
                <line x1="260" y1="150" x2="300" y2="150" stroke="#10b981"/>
            </g>
            <text x="100" y="245" text-anchor="middle" font-size="11" fill="#94a3b8">A</text>
            <text x="190" y="245" text-anchor="middle" font-size="11" fill="#94a3b8">B</text>
            <text x="280" y="245" text-anchor="middle" font-size="11" fill="#94a3b8">C</text>
        </svg>
    `,
  piechart: `
        <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
            <circle cx="200" cy="130" r="90" fill="none" stroke="#4a9eff" stroke-width="2" stroke-dasharray="6 4"/>
            <line x1="200" y1="130" x2="200" y2="40" stroke="#c8cfd8" stroke-width="1.5"/>
            <line x1="200" y1="130" x2="270" y2="190" stroke="#c8cfd8" stroke-width="1.5"/>
        </svg>
    `,
  summary: `
        <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
            <text x="60" y="50" font-size="13" fill="#94a3b8">Среднее:</text>
            <line x1="150" y1="44" x2="340" y2="44" stroke="#c8cfd8" stroke-width="1.5" stroke-dasharray="4 3"/>
            <text x="60" y="100" font-size="13" fill="#94a3b8">Медиана:</text>
            <line x1="150" y1="94" x2="340" y2="94" stroke="#c8cfd8" stroke-width="1.5" stroke-dasharray="4 3"/>
            <text x="60" y="150" font-size="13" fill="#94a3b8">Ст. откл.:</text>
            <line x1="150" y1="144" x2="340" y2="144" stroke="#c8cfd8" stroke-width="1.5" stroke-dasharray="4 3"/>
            <text x="60" y="200" font-size="13" fill="#94a3b8">Мин / Макс:</text>
            <line x1="150" y1="194" x2="340" y2="194" stroke="#c8cfd8" stroke-width="1.5" stroke-dasharray="4 3"/>
        </svg>
    `,
};

// ============================================================
// ТИПЫ НАСТРОЕК КАРТОЧКИ
// ============================================================

interface DataSlot {
  columnIndex: number;
  name: string;
  legendText: string;
}

type BucketOperator =
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "eq"
  | "neq"
  | "range"
  | "other";

interface Bucket {
  id: string;
  name: string;
  operator: BucketOperator;
  value1: number | null;
  value2: number | null;
}

interface CardSettings {
  nativeRange?: [number, number];
  business?: BusinessSettings;
  pie?: { topN: number; labels: PieLabels; groups: [string, string] };
  title: string;
  showLegend: boolean;
  showAxisLabels: boolean;
  legendText: string;
  slots: [DataSlot | null, DataSlot | null];
  bins: number;
  yLabelOverride: string;
  topN: number;
  showGrid: boolean;
  /** Знаков после запятой в подписях осей. 0 = целые. */
  precision: number;
  /** Группы для гистограммы/линейчатой с диапазонами. */
  buckets: Bucket[];
  /** Показывать на оси название группы или её условие. */
  bucketsShowName: boolean;

  /** Режим отрисовки для группированной гистограммы. */
  renderMode: "grouped" | "stacked";

  // ---- Box Plot ----
  /** Ромбик среднего на уровне mean. */
  showMean: boolean;
  /** Сырые точки под ящиком. */
  showRawPoints: boolean;
  /** Талия (notch) на уровне медианы. */
  notch: boolean;
  /** Шкала значений; "auto" — прежняя эвристика рендерера. */
  scaleMode: "auto" | "linear" | "log";
}

// ============================================================
// ДИНАМИЧЕСКИЙ РЕНДЕР ТЕЛА КАРТОЧКИ (SVG-заглушки)
// ============================================================

const DEFAULT_AXIS_LABELS: Record<string, [string, string]> = {
  histogram: ["Значения", "Частота"],
  barchart: ["", ""],
  boxplot: ["Значения", ""],
};

function getAxisLabel(
  slot: DataSlot | null,
  placeholder: string,
  showLegend: boolean,
): string {
  if (!slot) return placeholder;
  if (!showLegend) return "";
  return slot.legendText.trim();
}

function buildVizSVG(card: VizCard): string {
  const [slot0, slot1] = card.settings.slots;
  const showLegend = card.settings.showLegend;
  const defaults = DEFAULT_AXIS_LABELS[card.vizId] ?? ["", ""];

  if (card.vizId === "histogram") {
    const xLabel = getAxisLabel(slot0, defaults[0], showLegend);
    const yLabel = getAxisLabel(slot0, defaults[1], showLegend);
    return buildHistogramSVG(xLabel, yLabel);
  }
  if (card.vizId === "barchart") {
    const showAxis = card.settings.showAxisLabels;
    const xLabel = showAxis ? card.settings.yLabelOverride.trim() : "";
    const yLabel = showAxis ? slot0?.legendText || "" : "";
    return buildBarchartSVG(xLabel, yLabel);
  }

  return VIZ_TEMPLATES[card.vizId] ?? "";
}

function buildHistogramSVG(xLabel: string, yLabel: string): string {
  const xText = xLabel
    ? `<text x="210" y="250" text-anchor="middle" font-size="12" fill="#94a3b8">${escapeHtml(xLabel)}</text>`
    : "";
  const yText = yLabel
    ? `<text x="20" y="130" text-anchor="middle" font-size="12" fill="#94a3b8" transform="rotate(-90 20 130)">${escapeHtml(yLabel)}</text>`
    : "";

  return `
    <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
      <line x1="40" y1="220" x2="380" y2="220" stroke="#c8cfd8" stroke-width="2"/>
      <line x1="40" y1="40" x2="40" y2="220" stroke="#c8cfd8" stroke-width="2"/>
      ${xText}
      ${yText}
    </svg>
  `;
}

function buildBarchartSVG(xLabel: string, yLabel: string): string {
  const xText = xLabel
    ? `<text x="250" y="252" text-anchor="middle" font-size="12" fill="#94a3b8">${escapeHtml(xLabel)}</text>`
    : "";
  const yText = yLabel
    ? `<text x="105" y="135" text-anchor="middle" font-size="12" fill="#94a3b8" transform="rotate(-90 105 135)">${escapeHtml(yLabel)}</text>`
    : "";

  return `
    <svg viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet">
      <line x1="120" y1="30" x2="120" y2="240" stroke="#c8cfd8" stroke-width="2"/>
      <line x1="120" y1="240" x2="380" y2="240" stroke="#c8cfd8" stroke-width="2"/>
      ${xText}
      ${yText}
    </svg>
  `;
}

function refreshCardBody(card: VizCard) {
  const el = document.getElementById(card.id);
  if (!el) return;
  const body = el.querySelector(".viz-card-body");
  if (!body) return;
  body.innerHTML = buildVizSVG(card);
}

function updateCardTitle(card: VizCard) {
  const el = document.getElementById(card.id);
  if (!el) return;
  const viz = VIZ_OPTIONS.find((v) => v.id === card.vizId);
  const titleEl = el.querySelector(".viz-card-title");
  if (titleEl) {
    titleEl.textContent = card.settings.title.trim() || (viz?.label ?? "");
  }
}

// ============================================================
// ТИПЫ И СОСТОЯНИЕ КАРТОЧЕК / ЛИСТОВ
// ============================================================
//
// Объявления перенесены выше collectVizState / restoreVizState,
// чтобы эти функции могли ссылаться на переменные до их фактического
// места определения в файле.

interface VizCard {
  id: string;
  vizId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  settings: CardSettings;
  /** Только для vizId === "legend": id диаграммы, к которой привязана легенда. */
  linkedCardId?: string;
}

interface Sheet {
  id: string;
  name: string;
  cards: VizCard[];
  activeCardId: string | null;
}

interface SerializedSheet {
  id: string;
  name: string;
  cards: any[]; // SerializedCard[]
  activeCardId: string | null;
}

let vizCards: VizCard[] = [];
let activeCardId: string | null = null;
let cardCounter = 0;

const legendBadges = new Map<string, LegendBadgeHandle>();
const businessRuns = new Map<string, { stop(): void; redraw(): void }>();
const pieRuns = new Map<string, { stop: () => void; redraw: () => void; groups: string[] }>();

let sheets: Sheet[] = [];
let activeSheetId = "";
const sheetLayers = new Map<string, HTMLElement>();
let sheetCounter = 0;

function getCurrentSheet(): Sheet | null {
  return sheets.find((s) => s.id === activeSheetId) ?? null;
}

function ensureSheetLayer(sheetId: string): HTMLElement {
  let layer = sheetLayers.get(sheetId);
  if (layer && vizCanvas.contains(layer)) return layer;

  layer = document.createElement("div");
  layer.className = "viz-sheet-layer";
  layer.dataset.sheetId = sheetId;
  vizCanvas.appendChild(layer);
  sheetLayers.set(sheetId, layer);
  return layer;
}

function showSheetLayer(sheetId: string): void {
  for (const [id, layer] of sheetLayers) {
    layer.style.display = id === sheetId ? "" : "none";
  }
}

// ============================================================
// СЕРИАЛИЗАЦИЯ КАРТОЧКИ
// ============================================================

function serializeCard(c: VizCard): any {
  return {
    id: c.id,
    vizId: c.vizId,
    x: c.x,
    y: c.y,
    width: c.width,
    height: c.height,
    settings: {
      title: c.settings.title,
      pie: c.settings.pie,
      business: c.settings.business,
      nativeRange: c.settings.nativeRange,
      showLegend: c.settings.showLegend,
      showAxisLabels: c.settings.showAxisLabels,
      legendText: c.settings.legendText,
      slots: [
        c.settings.slots[0] ? { ...c.settings.slots[0] } : null,
        c.settings.slots[1] ? { ...c.settings.slots[1] } : null,
      ],
      bins: c.settings.bins,
      yLabelOverride: c.settings.yLabelOverride,
      topN: c.settings.topN,
      showGrid: c.settings.showGrid,
      precision: c.settings.precision,
      buckets: c.settings.buckets.map((b: Bucket) => ({ ...b })),
      bucketsShowName: c.settings.bucketsShowName,
      renderMode: c.settings.renderMode,
      showMean: c.settings.showMean,
      showRawPoints: c.settings.showRawPoints,
      notch: c.settings.notch,
      scaleMode: c.settings.scaleMode,
      ...(c.linkedCardId !== undefined && { linkedCardId: c.linkedCardId }),
    },
  };
}

function collectVizState(): VizState | null {
  if (!currentFileName) return null;

  // Синхронизируем activeCardId текущего листа
  const currentSheet = getCurrentSheet();
  if (currentSheet) currentSheet.activeCardId = activeCardId;

  const serializedSheets: SerializedSheet[] = sheets.map((sheet) => ({
    id: sheet.id,
    name: sheet.name,
    activeCardId: sheet.activeCardId,
    cards: sheet.cards.map(serializeCard),
  }));

  return {
    fileName: currentFileName,
    workspaceId: nativePreview?.id,
    workspaceOpen: !pageUpload.classList.contains("active"),
    savedAt: Date.now(),
    // legacy-поле для обратной совместимости
    cards: serializedSheets.flatMap((s) => s.cards),
    activeCardId,
    cardCounter,
    // новые поля
    sheets: serializedSheets,
    activeSheetId,
    sheetCounter,
    panelsHidden: vizLayout.classList.contains("panels-hidden"),
    settingsPanelOpen: settingsPanel.classList.contains("open"),
  } as any;
}

let saveVizTimer: number | null = null;

/** Дебаунс: сохраняем не чаще, чем раз в 400 мс. */
function scheduleSaveVizState() {
  const state = collectVizState();
  if (state) rememberVizState(state);
  if (saveVizTimer !== null) window.clearTimeout(saveVizTimer);
  saveVizTimer = window.setTimeout(() => {
    saveVizTimer = null;
    void persistVizState();
  }, 400);
}

async function persistVizState() {
  const state = collectVizState();
  if (!state) return;
  try {
    await saveVizState(state);
  } catch (err) {
    console.warn("[viz] не удалось сохранить состояние:", err);
  }
}

/** Восстанавливает карточки из сохранённого состояния. */
function restoreVizState(state: VizState) {
  const extended = state as any;

  for (const id of pieRuns.keys()) stopPieForCard(id);
  for (const id of businessRuns.keys()) stopBusinessForCard(id);
  // Чистим текущее
    for (const id of [...runningBoxPlots.keys()]) stopBoxPlotForCard(id);
  for (const id of [...runningGroupedBoxPlots.keys()])
    stopGroupedBoxPlotForCard(id);
  for (const id of [...runningHistograms.keys()]) stopHistogramForCard(id);
  for (const id of [...runningBars.keys()]) stopBarChartForCard(id);
  for (const id of [...runningBucketedHistograms.keys()])
    stopBucketedHistogramForCard(id);
  for (const id of [...runningBucketedBars.keys()])
    stopBucketedBarChartForCard(id);

  for (const layer of sheetLayers.values()) layer.remove();
  sheetLayers.clear();


  vizCards = [];
  sheets = [];
  activeCardId = null;
  activeSheetId = "";
  sheetCounter = 0;
  legendBadges.clear();
  vizCanvas.querySelectorAll(".viz-card").forEach((el) => el.remove());
  clearGuides();
  vizEmptyState.style.display = "";

  // Формат: новый (sheets) или legacy (cards в одном листе)
  const serializedSheets: SerializedSheet[] = extended.sheets
    ? extended.sheets
    : [
        {
          id: "sheet-1",
          name: "Лист 1",
          cards: state.cards || [],
          activeCardId: state.activeCardId ?? null,
        },
      ];

  sheetCounter = extended.sheetCounter || serializedSheets.length;

  // Создаём записи листов + их DOM-слои
  for (const ss of serializedSheets) {
    const sheet: Sheet = {
      id: ss.id,
      name: ss.name,
      cards: [],
      activeCardId: ss.activeCardId,
    };
    sheets.push(sheet);
    ensureSheetLayer(ss.id);

    const m = ss.id.match(/^sheet-(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (n > sheetCounter) sheetCounter = n;
    }
  }

  // Определяем активный лист
  const targetActiveSheetId =
    extended.activeSheetId &&
    sheets.some((s) => s.id === extended.activeSheetId)
      ? extended.activeSheetId
      : sheets[0].id;
  activeSheetId = targetActiveSheetId;
  const activeSheet = sheets.find((s) => s.id === targetActiveSheetId)!;
  vizCards = activeSheet.cards; // ссылка

  // Восстанавливаем счётчик id карточек
  cardCounter = state.cardCounter || 0;
  for (const sc of state.cards) {
    const m = sc.id.match(/^viz-card-(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (n > cardCounter) cardCounter = n;
    }
  }

  // Восстанавливаем карточки по листам. Для каждого листа — два прохода:
  //   1) обычные диаграммы,
  //   2) карточки-легенды (ссылаются на диаграммы по linkedCardId).
  const restoreCardInto = (sc: any, sheet: Sheet): void => {
    // Проверяем, что колонки в слотах существуют в текущем датасете
    const fixedSlots: [SerializedDataSlot | null, SerializedDataSlot | null] = [
      null,
      null,
    ];
    for (let i = 0; i < 2; ++i) {
      const slot = sc.settings.slots[i];
      if (!slot) continue;
      if (!currentData) continue;
      const columnIndex = currentData.columnTypes[slot.columnIndex]?.name === slot.name
        ? slot.columnIndex : currentData.columnTypes.findIndex(column => column.name === slot.name);
      const ct = currentData.columnTypes[columnIndex];
      if (!ct) continue;
      fixedSlots[i] = {
        columnIndex,
        name: ct.name,
        legendText: slot.legendText,
      };
    }

    const linkedCardId =
      sc.vizId === "legend"
        ? ((sc.settings as any).linkedCardId as string | undefined)
        : undefined;

    const card: VizCard = {
      id: sc.id,
      vizId: sc.vizId,
      x: sc.x,
      y: sc.y,
      width: sc.width,
      height: sc.height,
      linkedCardId,
      settings: {
        title: sc.settings.title,
        pie: sc.settings.pie,
        business: sc.settings.business,
        nativeRange: sc.settings.nativeRange,
        showLegend: sc.settings.showLegend ?? false,
        showAxisLabels: sc.settings.showAxisLabels ?? true,
        legendText: sc.settings.legendText ?? "",
        slots: fixedSlots,
        bins: sc.settings.bins,
        yLabelOverride: sc.settings.yLabelOverride,
        topN: sc.settings.topN,
        showGrid: sc.settings.showGrid ?? true,
        precision: sc.settings.precision ?? 0,
        buckets:
          sc.settings.buckets && sc.settings.buckets.length > 0
            ? (sc.settings.buckets as Bucket[]).map((b: Bucket) => ({
                id: b.id,
                name: b.name,
                operator: b.operator,
                value1: b.value1,
                value2: b.value2,
              }))
            : [makeDefaultBucket(0)],
        bucketsShowName: sc.settings.bucketsShowName ?? true,
        renderMode:
          (sc.settings as { renderMode?: "grouped" | "stacked" }).renderMode ??
          "grouped",
        // Новые поля Box Plot: старые сессии читаются с фолбэком.
        showMean: sc.settings.showMean ?? false,
        showRawPoints: sc.settings.showRawPoints ?? false,
        notch: sc.settings.notch ?? false,
        scaleMode:
          (sc.settings as { scaleMode?: "auto" | "linear" | "log" })
            .scaleMode ?? "auto",
      },
    };
    sheet.cards.push(card);
    createCardElement(card, sheet.id);
    if (sheet.id === activeSheetId) {
      vizEmptyState.style.display = "none";
    }
    syncCardVisual(card);
  };

  // Восстанавливаем каждый лист
  for (const ss of serializedSheets) {
    const sheet = sheets.find((s) => s.id === ss.id);
    if (!sheet) continue;

    // Проход 1: обычные диаграммы
    for (const sc of ss.cards) {
      if (sc.vizId === "legend") continue;
      restoreCardInto(sc, sheet);
    }
    // Проход 2: карточки-легенды
    for (const sc of ss.cards) {
      if (sc.vizId !== "legend") continue;
      const link = sc.settings?.linkedCardId as string | undefined;
      if (!link || !sheet.cards.some((c) => c.id === link)) continue;
      restoreCardInto(sc, sheet);
    }
  }

  // Принудительно перерисовываем тела легенд — исходные диаграммы
  // могли ещё не успеть посчитать себя.
  for (const sheet of sheets) {
    for (const c of sheet.cards) {
      if (c.vizId === "legend") renderLegendCardBody(c);
    }
  }

  // Показываем активный лист
  showSheetLayer(activeSheetId);

  // Восстанавливаем панели
  if (extended.panelsHidden) {
    vizLayout.classList.add("panels-hidden");
    togglePanelsBtn.textContent = "Показать панели";
  } else {
    vizLayout.classList.remove("panels-hidden");
    togglePanelsBtn.textContent = "Скрыть панели";
  }

  // Активная карточка текущего листа
  const currentSheet = sheets.find((s) => s.id === activeSheetId);
  if (currentSheet?.activeCardId) {
    activeCardId = currentSheet.activeCardId;
    vizCanvas.querySelectorAll(".viz-card").forEach((el) => {
      el.classList.toggle("active", el.id === activeCardId);
    });
    if (extended.settingsPanelOpen) {
      settingsPanel.classList.add("open");
      renderSettingsContent(activeCardId);
    }
  }

  // Empty state для активного листа
  if (currentSheet) {
    vizEmptyState.style.display = currentSheet.cards.length === 0 ? "" : "none";
  }

  renderSheetTabs();
  updateColumnsAvailability();
  updateProgressUI();
}

// ============================================================
// СИСТЕМА КАРТОЧЕК В РАБОЧЕМ ПРОСТРАНСТВЕ
// ============================================================

interface SnapCandidate {
  value: number;
  guideAt: number;
  refCard?: VizCard;
  type: "position" | "size";
}

interface GuideSegment {
  orientation: "v" | "h";
  at: number;
  from: number;
  to: number;
  kind: "position" | "size";
}

const MIN_CARD_WIDTH = 280;
const MIN_CARD_HEIGHT = 200;
const CARD_GAP = 12;
const WORKSPACE_PADDING = 10;
const SNAP_THRESHOLD = 6;
const GUIDE_PADDING = 8;

// ============================================================
// ТРЕКЕР ПРОГРЕССА ОБРАБОТКИ
// ============================================================
//
// Один run на карточку. Индикатор в тулбаре переключается так:
//   1) Если активная карточка имеет run — её прогресс и её время.
//   2) Иначе, если есть активные обработки — суммарный прогресс
//      и время с начала самой ранней обработки.
//   3) Иначе — время последней завершённой, 100%.
//   4) Когда runs пусты — тулбар скрыт.


interface ProgressRun {
  processed: number;
  total: number;
  startedAt: number;
  finishedAt: number | null;
  state: "running" | "done" | "error" | "cancelled";
  footer: HTMLElement;
  reading: HTMLElement;
  track: HTMLProgressElement;
}

const progressRuns = new Map<string, ProgressRun>();
const recalculateButton = document.getElementById("recalculate-finished") as HTMLButtonElement;
const recalculationQueue = new Map<string, VizCard>();
let recalculationScheduled = false;

recalculateButton.addEventListener("click", () => {
  for (const sheet of sheets) {
    for (const card of sheet.cards) {
      if (progressRuns.get(card.id)?.state === "done") recalculationQueue.set(card.id, card);
    }
  }
  startQueuedRecalculations();
});

function startQueuedRecalculations() {
  let slots = nativePreview
    ? MAX_NATIVE_SCANS - [...progressRuns.values()].filter(run => run.state === "running").length
    : Infinity;
  for (const [id, card] of recalculationQueue) {
    if (slots <= 0) break;
    recalculationQueue.delete(id);
    if (progressRuns.get(id)?.state !== "done") continue;
    syncCardVisual(card, true);
    if (progressRuns.get(id)?.state === "running") slots--;
  }
  updateProgressUI();
}

function scheduleQueuedRecalculations() {
  if (!recalculationQueue.size || recalculationScheduled) return;
  recalculationScheduled = true;
  queueMicrotask(() => {
    recalculationScheduled = false;
    startQueuedRecalculations();
  });
}
let progressTimer: ReturnType<typeof setTimeout> | undefined;
const progressPercent = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

function registerProgressRun(runId: string, total: number, details?: HTMLElement) {
  const card = document.getElementById(runId);
  if (!card) return;
  progressRuns.get(runId)?.footer.remove();
  const footer = document.createElement("footer");
  footer.className = "chart-progress";
  const reading = document.createElement("p");
  reading.className = "chart-progress-reading";
  const track = document.createElement("progress");
  track.className = "chart-progress-track";
  track.max = 100;
  track.setAttribute("aria-label", "Обработка данных карточки");
  footer.append(reading, track);
  if (details) {
    details.classList.add("chart-progress-details");
    footer.append(details);
  }
  card.append(footer);
  progressRuns.set(runId, {
    processed: 0, total, startedAt: performance.now(), finishedAt: null,
    state: "running", footer, reading, track,
  });
  ensureProgressTick();
  updateProgressUI();
}

function updateProgressRun(runId: string, processed: number, total?: number) {
  const run = progressRuns.get(runId);
  if (!run) return;
  run.processed = processed;
  if (total !== undefined) run.total = total;
}

function finishProgressRun(runId: string, state: "done" | "error" | "cancelled" = "done") {
  const run = progressRuns.get(runId);
  if (!run || run.finishedAt !== null) return;
  if (state === "done") run.processed = run.total;
  run.state = state;
  run.finishedAt = performance.now();
  updateProgressUI();
  scheduleQueuedRecalculations();
}

function unregisterProgressRun(runId: string) {
  progressRuns.get(runId)?.footer.remove();
  recalculationQueue.delete(runId);
  if (progressRuns.delete(runId)) {
    updateProgressUI();
    scheduleQueuedRecalculations();
  }
}

function resetProgress() {
  for (const run of progressRuns.values()) run.footer.remove();
  progressRuns.clear();
  recalculationQueue.clear();
  clearTimeout(progressTimer);
  progressTimer = undefined;
  updateProgressUI();
}

function ensureProgressTick() {
  if (progressTimer !== undefined) return;
  progressTimer = setTimeout(() => {
    progressTimer = undefined;
    updateProgressUI();
    if ([...progressRuns.values()].some(run => run.state === "running")) ensureProgressTick();
  }, 250);
}

function percentage(processed: number, total: number, done: boolean) {
  if (done) return 100;
  return total > 0 ? Math.max(0, Math.min(99.9, Math.floor(processed / total * 1000) / 10)) : 0;
}

function updateProgressUI() {
  const now = performance.now();
  const runs = [...progressRuns.values()];
  let total = 0, processed = 0, done = 0, errors = 0, stopped = 0;
  for (const run of runs) {
    total += run.total;
    processed += Math.min(run.processed, run.total);
    done += Number(run.state === "done");
    errors += Number(run.state === "error");
    stopped += Number(run.state === "cancelled");
    const pct = percentage(run.processed, run.total, run.state === "done");
    const phase = { running: "Обработано", done: "Готово", error: "Ошибка", cancelled: "Остановлено" }[run.state];
    run.track.value = pct;
    run.footer.dataset.state = run.state;
    const text = `${phase} ${progressPercent.format(pct)}% · ${run.state === "running" ? "Прошло" : "Время"} ${formatDuration((run.finishedAt ?? now) - run.startedAt)}`;
    if (run.reading.textContent !== text) run.reading.textContent = text;
  }

  recalculateButton.disabled = done <= recalculationQueue.size;
  toolbarProgress.style.display = runs.length ? "grid" : "none";
  if (!runs.length) return;
  const overall = percentage(processed, total, done === runs.length);
  toolbarProgressBar.value = overall;
  toolbarProgressPct.textContent = progressPercent.format(overall) + "%";
  toolbarProgressCount.textContent = `Готово ${done} из ${runs.length}`
    + (errors ? ` · Ошибок ${errors}` : "") + (stopped ? ` · Остановлено ${stopped}` : "")
    + (recalculationQueue.size ? ` · В очереди на пересчёт ${recalculationQueue.size}` : "");
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} мс`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} с`;
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, "0")}`;
}

// ---------- Слой направляющих ----------

let guidesLayer: HTMLDivElement | null = null;

function ensureGuidesLayer(): HTMLDivElement {
  if (guidesLayer && vizCanvas.contains(guidesLayer)) return guidesLayer;

  guidesLayer = document.createElement("div");
  guidesLayer.className = "viz-guides-layer";
  Object.assign(guidesLayer.style, {
    position: "absolute",
    inset: "0",
    pointerEvents: "none",
    zIndex: "9999",
    overflow: "visible",
  });

  vizCanvas.appendChild(guidesLayer);
  return guidesLayer;
}

function clearGuides() {
  if (guidesLayer && vizCanvas.contains(guidesLayer)) {
    guidesLayer.replaceChildren();
  }
}

function getCardRect(
  card: VizCard,
): { left: number; top: number; right: number; bottom: number } | null {
  const el = document.getElementById(card.id);
  if (!el) return null;

  const elRect = el.getBoundingClientRect();
  const canvasRect = vizCanvas.getBoundingClientRect();

  return {
    left: elRect.left - canvasRect.left,
    top: elRect.top - canvasRect.top,
    right: elRect.right - canvasRect.left,
    bottom: elRect.bottom - canvasRect.top,
  };
}

function renderGuides(segments: GuideSegment[]) {
  const layer = ensureGuidesLayer();
  layer.replaceChildren();

  const COLOR = "#e63946";
  const TICK = 7;
  const ARROW = 9;

  segments.forEach((seg) => {
    if (seg.kind === "position") {
      const el = document.createElement("div");
      el.className = `viz-guide viz-guide-${seg.orientation} viz-guide-position`;

      if (seg.orientation === "v") {
        el.style.left = `${seg.at}px`;
        el.style.top = `${seg.from}px`;
        el.style.height = `${Math.max(0, seg.to - seg.from)}px`;
      } else {
        el.style.top = `${seg.at}px`;
        el.style.left = `${seg.from}px`;
        el.style.width = `${Math.max(0, seg.to - seg.from)}px`;
      }

      layer.appendChild(el);
      return;
    }

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    Object.assign(svg.style, {
      position: "absolute",
      pointerEvents: "none",
      overflow: "visible",
      display: "block",
    });

    if (seg.orientation === "v") {
      const len = seg.to - seg.from;
      svg.setAttribute("width", "1");
      svg.setAttribute("height", `${len}`);
      svg.style.left = `${seg.at}px`;
      svg.style.top = `${seg.from}px`;

      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", "0");
      line.setAttribute("y1", "0");
      line.setAttribute("x2", "0");
      line.setAttribute("y2", `${len}`);
      line.setAttribute("stroke", COLOR);
      line.setAttribute("stroke-width", "1.5");
      line.setAttribute("stroke-dasharray", "4 3");
      svg.appendChild(line);

      const ext1 = document.createElementNS(svgNS, "line");
      ext1.setAttribute("x1", `${-TICK}`);
      ext1.setAttribute("y1", "0");
      ext1.setAttribute("x2", `${TICK}`);
      ext1.setAttribute("y2", "0");
      ext1.setAttribute("stroke", COLOR);
      ext1.setAttribute("stroke-width", "1.5");
      svg.appendChild(ext1);

      const ext2 = document.createElementNS(svgNS, "line");
      ext2.setAttribute("x1", `${-TICK}`);
      ext2.setAttribute("y1", `${len}`);
      ext2.setAttribute("x2", `${TICK}`);
      ext2.setAttribute("y2", `${len}`);
      ext2.setAttribute("stroke", COLOR);
      ext2.setAttribute("stroke-width", "1.5");
      svg.appendChild(ext2);

      const arrowTop = document.createElementNS(svgNS, "polygon");
      arrowTop.setAttribute(
        "points",
        `0,0 ${-ARROW / 2},${ARROW} ${ARROW / 2},${ARROW}`,
      );
      arrowTop.setAttribute("fill", COLOR);
      svg.appendChild(arrowTop);

      const arrowBottom = document.createElementNS(svgNS, "polygon");
      arrowBottom.setAttribute(
        "points",
        `0,${len} ${-ARROW / 2},${len - ARROW} ${ARROW / 2},${len - ARROW}`,
      );
      arrowBottom.setAttribute("fill", COLOR);
      svg.appendChild(arrowBottom);
    } else {
      const len = seg.to - seg.from;
      svg.setAttribute("width", `${len}`);
      svg.setAttribute("height", "1");
      svg.style.left = `${seg.from}px`;
      svg.style.top = `${seg.at}px`;

      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", "0");
      line.setAttribute("y1", "0");
      line.setAttribute("x2", `${len}`);
      line.setAttribute("y2", "0");
      line.setAttribute("stroke", COLOR);
      line.setAttribute("stroke-width", "1.5");
      line.setAttribute("stroke-dasharray", "4 3");
      svg.appendChild(line);

      const ext1 = document.createElementNS(svgNS, "line");
      ext1.setAttribute("x1", "0");
      ext1.setAttribute("y1", `${-TICK}`);
      ext1.setAttribute("x2", "0");
      ext1.setAttribute("y2", `${TICK}`);
      ext1.setAttribute("stroke", COLOR);
      ext1.setAttribute("stroke-width", "1.5");
      svg.appendChild(ext1);

      const ext2 = document.createElementNS(svgNS, "line");
      ext2.setAttribute("x1", `${len}`);
      ext2.setAttribute("y1", `${-TICK}`);
      ext2.setAttribute("x2", `${len}`);
      ext2.setAttribute("y2", `${TICK}`);
      ext2.setAttribute("stroke", COLOR);
      ext2.setAttribute("stroke-width", "1.5");
      svg.appendChild(ext2);

      const arrowLeft = document.createElementNS(svgNS, "polygon");
      arrowLeft.setAttribute(
        "points",
        `0,0 ${ARROW},${-ARROW / 2} ${ARROW},${ARROW / 2}`,
      );
      arrowLeft.setAttribute("fill", COLOR);
      svg.appendChild(arrowLeft);

      const arrowRight = document.createElementNS(svgNS, "polygon");
      arrowRight.setAttribute(
        "points",
        `${len},0 ${len - ARROW},${-ARROW / 2} ${len - ARROW},${ARROW / 2}`,
      );
      arrowRight.setAttribute("fill", COLOR);
      svg.appendChild(arrowRight);
    }

    layer.appendChild(svg);
  });
}

function buildVerticalSegment(
  card: VizCard,
  snap: SnapCandidate,
): GuideSegment[] {
  if (snap.type === "size" && snap.refCard) {
    const cardRect = getCardRect(card);
    const refRect = getCardRect(snap.refCard);
    if (!cardRect || !refRect) return [];

    const OFFSET = 10;

    return [
      {
        orientation: "v",
        at: cardRect.right + OFFSET,
        from: cardRect.top,
        to: cardRect.bottom,
        kind: "size",
      },
      {
        orientation: "v",
        at: refRect.right + OFFSET,
        from: refRect.top,
        to: refRect.bottom,
        kind: "size",
      },
    ];
  }

  if (snap.refCard) {
    const cardRect = getCardRect(card);
    const refRect = getCardRect(snap.refCard);
    if (!cardRect || !refRect) return [];

    const from = Math.min(cardRect.top, refRect.top) - GUIDE_PADDING;
    const to = Math.max(cardRect.bottom, refRect.bottom) + GUIDE_PADDING;

    return [{ orientation: "v", at: snap.guideAt, from, to, kind: "position" }];
  }

  return [
    {
      orientation: "v",
      at: snap.guideAt,
      from: 0,
      to: vizCanvas.clientHeight,
      kind: "position",
    },
  ];
}

function buildHorizontalSegment(
  card: VizCard,
  snap: SnapCandidate,
): GuideSegment[] {
  if (snap.type === "size" && snap.refCard) {
    const cardRect = getCardRect(card);
    const refRect = getCardRect(snap.refCard);
    if (!cardRect || !refRect) return [];

    const OFFSET = 10;

    return [
      {
        orientation: "h",
        at: cardRect.bottom + OFFSET,
        from: cardRect.left,
        to: cardRect.right,
        kind: "size",
      },
      {
        orientation: "h",
        at: refRect.bottom + OFFSET,
        from: refRect.left,
        to: refRect.right,
        kind: "size",
      },
    ];
  }

  if (snap.refCard) {
    const cardRect = getCardRect(card);
    const refRect = getCardRect(snap.refCard);
    if (!cardRect || !refRect) return [];

    const from = Math.min(cardRect.left, refRect.left) - GUIDE_PADDING;
    const to = Math.max(cardRect.right, refRect.right) + GUIDE_PADDING;

    return [{ orientation: "h", at: snap.guideAt, from, to, kind: "position" }];
  }

  return [
    {
      orientation: "h",
      at: snap.guideAt,
      from: 0,
      to: vizCanvas.clientWidth,
      kind: "position",
    },
  ];
}

function findSnapX(
  proposedX: number,
  width: number,
  excludeId: string,
): SnapCandidate | null {
  const boundsW = vizCanvas.clientWidth;
  const candidates: SnapCandidate[] = [
    { value: 0, guideAt: 0, type: "position" },
    { value: boundsW - width, guideAt: boundsW, type: "position" },
    { value: (boundsW - width) / 2, guideAt: boundsW / 2, type: "position" },
  ];

  for (const c of vizCards) {
    if (c.id === excludeId) continue;
    candidates.push({ value: c.x, guideAt: c.x, refCard: c, type: "position" });
    candidates.push({
      value: c.x + c.width - width,
      guideAt: c.x + c.width,
      refCard: c,
      type: "position",
    });
    candidates.push({
      value: c.x + c.width / 2 - width / 2,
      guideAt: c.x + c.width / 2,
      refCard: c,
      type: "position",
    });
    candidates.push({
      value: c.x - width,
      guideAt: c.x,
      refCard: c,
      type: "position",
    });
    candidates.push({
      value: c.x + c.width,
      guideAt: c.x + c.width,
      refCard: c,
      type: "position",
    });
  }

  let best: SnapCandidate | null = null;
  let bestD = SNAP_THRESHOLD + 1;
  for (const cand of candidates) {
    const d = Math.abs(proposedX - cand.value);
    if (d < bestD) {
      bestD = d;
      best = cand;
    }
  }
  return best;
}

function findSnapY(
  proposedY: number,
  height: number,
  excludeId: string,
): SnapCandidate | null {
  const boundsH = vizCanvas.clientHeight;
  const candidates: SnapCandidate[] = [
    { value: 0, guideAt: 0, type: "position" },
    { value: boundsH - height, guideAt: boundsH, type: "position" },
    { value: (boundsH - height) / 2, guideAt: boundsH / 2, type: "position" },
  ];

  for (const c of vizCards) {
    if (c.id === excludeId) continue;
    candidates.push({ value: c.y, guideAt: c.y, refCard: c, type: "position" });
    candidates.push({
      value: c.y + c.height - height,
      guideAt: c.y + c.height,
      refCard: c,
      type: "position",
    });
    candidates.push({
      value: c.y + c.height / 2 - height / 2,
      guideAt: c.y + c.height / 2,
      refCard: c,
      type: "position",
    });
    candidates.push({
      value: c.y - height,
      guideAt: c.y,
      refCard: c,
      type: "position",
    });
    candidates.push({
      value: c.y + c.height,
      guideAt: c.y + c.height,
      refCard: c,
      type: "position",
    });
  }

  let best: SnapCandidate | null = null;
  let bestD = SNAP_THRESHOLD + 1;
  for (const cand of candidates) {
    const d = Math.abs(proposedY - cand.value);
    if (d < bestD) {
      bestD = d;
      best = cand;
    }
  }
  return best;
}

function findBestMatch(
  size: number,
  dim: "width" | "height",
  excludeId: string,
): VizCard | null {
  let best: VizCard | null = null;
  let bestDiff = SNAP_THRESHOLD;
  for (const c of vizCards) {
    if (c.id === excludeId) continue;
    const d = Math.abs(size - c[dim]);
    if (d <= bestDiff) {
      bestDiff = d;
      best = c;
    }
  }
  return best;
}

// ---------- Размеры и размещение ----------

function getDefaultSize(vizId: string): { width: number; height: number } {
  if (vizId === "piechart-compare") return { width: 620, height: 400 };
  if (pieMode(vizId)) return { width: 420, height: 380 };
  if (businessMode(vizId)) return { width: 500, height: 350 };
  if (vizId === "summary") return { width: 340, height: 260 };
  if (vizId === "boxplot-grouped") return { width: 620, height: 340 };
  if (vizId === "boxplot-horizontal") return { width: 460, height: 300 };
  return { width: 420, height: 320 };
}

function findPlacement(
  width: number,
  height: number,
): { x: number; y: number } {
  const boundsW = vizCanvas.clientWidth;
  const boundsH = vizCanvas.clientHeight;

  if (vizCards.length === 0) {
    return { x: WORKSPACE_PADDING, y: WORKSPACE_PADDING };
  }

  const last = vizCards[vizCards.length - 1];

  const rightX = last.x + last.width + CARD_GAP;
  if (rightX + width + WORKSPACE_PADDING <= boundsW) {
    return { x: rightX, y: last.y };
  }

  const belowY = last.y + last.height + CARD_GAP;
  if (belowY + height + WORKSPACE_PADDING <= boundsH) {
    return { x: WORKSPACE_PADDING, y: belowY };
  }

  return {
    x: WORKSPACE_PADDING + 30,
    y: WORKSPACE_PADDING + 30,
  };
}

function makeDefaultBucket(index: number): Bucket {
  return {
    id: `bucket-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
    name: `Группа ${index + 1}`,
    operator: "lt",
    value1: null,
    value2: null,
  };
}

function addVizCard(vizId: string): VizCard | null {
  const viz = VIZ_OPTIONS.find((v) => v.id === vizId);
  if (!viz) return null;

  const id = `viz-card-${++cardCounter}`;
  const size = getDefaultSize(vizId);
  const pos = findPlacement(size.width, size.height);

  const isBuckets =
    vizId === "histogram-buckets" ||
    vizId === "barchart-buckets" ||
    vizId === "histogram-grouped" ||
    vizId === "barchart-grouped";

  const card: VizCard = {
    id,
    vizId,
    x: pos.x,
    y: pos.y,
    width: size.width,
    height: size.height,
    settings: {
      title: viz.defaultTitle ?? viz.label,
      showLegend: Boolean(pieMode(vizId) || businessMode(vizId)),
      showAxisLabels: true,
      legendText: "",
      slots: [null, null],
      bins: 30,
      yLabelOverride:
        vizId === "histogram" ||
        vizId === "barchart" ||
        vizId === "histogram-buckets" ||
        vizId === "barchart-buckets" ||
        vizId === "histogram-grouped" ||
        vizId === "barchart-grouped"
          ? "Частота"
          : "",
      topN: 0,
      showGrid: true,
      precision: 0,
      buckets: isBuckets ? [makeDefaultBucket(0)] : [],
      bucketsShowName: true,
      renderMode: "grouped",
      showMean: false,
      showRawPoints: false,
      notch: false,
      scaleMode: "auto",
    },
  };

  vizCards.push(card);
  createCardElement(card);
  vizEmptyState.style.display = "none";

  scheduleSaveVizState();

  return card;
}

function createCardElement(card: VizCard, sheetId?: string) {
  const viz = VIZ_OPTIONS.find((v) => v.id === card.vizId);
  if (!viz) return;

  const targetSheetId = sheetId ?? activeSheetId;
  const isLegend = card.vizId === "legend";

  const el = document.createElement("div");
  el.className = isLegend ? "viz-card viz-card-legend" : "viz-card";
  el.id = card.id;
  el.style.left = `${card.x}px`;
  el.style.top = `${card.y}px`;
  el.style.width = `${card.width}px`;
  el.style.height = `${card.height}px`;

  el.innerHTML = `
        <div class="viz-card-header">
            <span class="viz-card-title">${escapeHtml(card.settings.title)}</span>
            <button class="viz-card-close" title="Удалить">×</button>
        </div>
        <div class="viz-card-body ${isLegend ? "legend-card-body" : ""}">
            ${isLegend ? "" : buildVizSVG(card)}
        </div>
        <div class="viz-card-resize" title="Изменить размер"></div>
    `;

  const layer = ensureSheetLayer(targetSheetId);
  layer.appendChild(el);

  const closeBtn = el.querySelector(".viz-card-close") as HTMLButtonElement;
  closeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    removeVizCard(card.id);
  });

  el.addEventListener("pointerdown", () => {
    setActiveCard(card.id);
  });

  el.addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    if (
      target.closest(".viz-card-close") ||
      target.closest(".viz-card-resize") ||
      target.closest(".viz-card-issues-badge") ||
      target.closest(".viz-card-legend-badge")
    ) {
      return;
    }
    openSettingsPanel();
  });

  makeDraggable(el, card);
  makeResizable(el, card);

  if (isLegend) {
    renderLegendCardBody(card);
  }
  if (pieMode(card.vizId)) showPiePrompt(card);
  if (businessMode(card.vizId)) showBusinessPrompt(card);

  // Бейдж легенды — только для grouped-визуализаций
  if (card.vizId === "histogram-grouped" || card.vizId === "barchart-grouped" || card.vizId === "boxplot-grouped") {
    const badge = createLegendBadge(el);
    if (badge) legendBadges.set(card.id, badge);
  }
}

// ---------- Перетаскивание ----------

function makeDraggable(el: HTMLElement, card: VizCard) {
  const header = el.querySelector(".viz-card-header") as HTMLElement;

  header.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest(".viz-card-close")) return;
    if ((e.target as HTMLElement).closest(".viz-card-issues-badge")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = card.x;
    const origY = card.y;

    el.classList.add("dragging");

    const onMove = (ev: PointerEvent) => {
      const boundsW = vizCanvas.clientWidth;
      const boundsH = vizCanvas.clientHeight;

      let newX = origX + (ev.clientX - startX);
      let newY = origY + (ev.clientY - startY);

      newX = Math.max(0, Math.min(newX, boundsW - card.width));
      newY = Math.max(0, Math.min(newY, boundsH - card.height));

      const snapX = findSnapX(newX, card.width, card.id);
      const snapY = findSnapY(newY, card.height, card.id);

      if (snapX) newX = snapX.value;
      if (snapY) newY = snapY.value;

      newX = Math.max(0, Math.min(newX, boundsW - card.width));
      newY = Math.max(0, Math.min(newY, boundsH - card.height));

      card.x = newX;
      card.y = newY;
      el.style.left = `${newX}px`;
      el.style.top = `${newY}px`;

      const segments: GuideSegment[] = [];
      if (snapX) segments.push(...buildVerticalSegment(card, snapX));
      if (snapY) segments.push(...buildHorizontalSegment(card, snapY));
      renderGuides(segments);
    };

    const onStop = () => {
      el.classList.remove("dragging");
      clearGuides();
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onStop);
      document.removeEventListener("pointercancel", onStop);
      scheduleSaveVizState();
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onStop);
    document.addEventListener("pointercancel", onStop);
  });
}

// ---------- Ресайз ----------

function makeResizable(el: HTMLElement, card: VizCard) {
  const handle = el.querySelector(".viz-card-resize") as HTMLElement;
  if (!handle) return;

  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startWidth = card.width;
    const startHeight = card.height;

    el.classList.add("resizing");

    const onMove = (ev: PointerEvent) => {
      const boundsW = vizCanvas.clientWidth;
      const boundsH = vizCanvas.clientHeight;

      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;

      let rawW = startWidth + dx;
      let rawH = startHeight + dy;

      rawW = Math.max(MIN_CARD_WIDTH, Math.min(rawW, boundsW - card.x));
      rawH = Math.max(MIN_CARD_HEIGHT, Math.min(rawH, boundsH - card.y));

      clearGuides();

      const matchW = findBestMatch(rawW, "width", card.id);
      const matchH = findBestMatch(rawH, "height", card.id);

      const finalW = matchW ? matchW.width : rawW;
      const finalH = matchH ? matchH.height : rawH;

      card.width = finalW;
      card.height = finalH;
      el.style.width = `${finalW}px`;
      el.style.height = `${finalH}px`;

      if (!matchW && !matchH) return;

      const segments: GuideSegment[] = [];
      const OFFSET = 10;

      if (matchW) {
        segments.push({
          orientation: "h",
          at: card.y + card.height + OFFSET,
          from: card.x,
          to: card.x + card.width,
          kind: "size",
        });
        segments.push({
          orientation: "h",
          at: matchW.y + matchW.height + OFFSET,
          from: matchW.x,
          to: matchW.x + matchW.width,
          kind: "size",
        });
      }

      if (matchH) {
        segments.push({
          orientation: "v",
          at: card.x + card.width + OFFSET,
          from: card.y,
          to: card.y + card.height,
          kind: "size",
        });
        segments.push({
          orientation: "v",
          at: matchH.x + matchH.width + OFFSET,
          from: matchH.y,
          to: matchH.y + matchH.height,
          kind: "size",
        });
      }

      renderGuides(segments);
    };

    const onStop = () => {
      el.classList.remove("resizing");
      clearGuides();
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onStop);
      document.removeEventListener("pointercancel", onStop);
      scheduleSaveVizState();
    };

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onStop);
    document.addEventListener("pointercancel", onStop);
  });
}

// ---------- Удаление и активация ----------

function removeVizCard(cardId: string) {
  clearNativeCard(cardId);
  stopPieForCard(cardId);
  stopBusinessForCard(cardId);
  // Если это диаграмма — сначала удаляем связанные с ней карточки-легенды
  const linkedLegendIds = vizCards
    .filter((c) => c.vizId === "legend" && c.linkedCardId === cardId)
    .map((c) => c.id);
  for (const id of linkedLegendIds) removeVizCard(id);

  stopHistogramForCard(cardId);
  stopBarChartForCard(cardId);
  stopBucketedHistogramForCard(cardId);
  stopBucketedBarChartForCard(cardId);
  stopGroupedHistogramForCard(cardId);
  stopGroupedBarChartForCard(cardId);
  stopBoxPlotForCard(cardId);
  stopGroupedBoxPlotForCard(cardId);

  const idx = vizCards.findIndex((c) => c.id === cardId);
  if (idx >= 0) vizCards.splice(idx, 1);
  legendBadges.delete(cardId);
  const el = document.getElementById(cardId);
  if (el) el.remove();

  if (activeCardId === cardId) {
    activeCardId = null;
    updateColumnsAvailability();
    if (settingsPanel.classList.contains("open")) closeSettingsPanel();
  }

  if (vizCards.length === 0) {
    vizEmptyState.style.display = "";
  }
  scheduleSaveVizState();
}

function setActiveCard(cardId: string | null) {
  activeCardId = cardId;

  vizCanvas.querySelectorAll(".viz-card").forEach((el) => {
    el.classList.toggle("active", el.id === cardId);
  });

  updateColumnsAvailability();

  if (settingsPanel.classList.contains("open")) {
    if (cardId) {
      renderSettingsContent(cardId);
    } else {
      closeSettingsPanel();
    }
  }

  // Индикатор прогресса зависит от активной карточки — пересчитываем
  updateProgressUI();
  scheduleSaveVizState();
}

// Клик по пустому месту рабочего поля — снять выделение.
// Это переключает индикатор в тулбаре в режим «суммарный».
vizCanvas.addEventListener("pointerdown", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest(".viz-card")) return;
  if (target.closest(".viz-guides-layer")) return;

  if (activeCardId !== null) {
    setActiveCard(null);
  }
});

// ---------- Панель иконок ----------

function renderVizOptions() {
  const histogramList = document.getElementById(
    "viz-options-histogram",
  ) as HTMLUListElement;
  const barchartList = document.getElementById(
    "viz-options-barchart",
  ) as HTMLUListElement;
  const boxplotList = document.getElementById(
    "viz-options-boxplot",
  ) as HTMLUListElement;
  const otherList = document.getElementById(
    "viz-options-other",
  ) as HTMLUListElement;

  const listsBySection: Record<string, HTMLUListElement> = {
    histogram: histogramList,
    barchart: barchartList,
    boxplot: boxplotList,
    pie: document.getElementById("viz-options-pie") as HTMLUListElement,
    business: document.getElementById("viz-options-business") as HTMLUListElement,
    other: otherList,
  };

  const renderItem = (opt: VizOption) => `
    <li
      class="viz-option${opt.enabled ? "" : " disabled"}"
      data-option-id="${opt.id}"
      data-option-label="${opt.label}"
      title="${opt.label}${opt.enabled ? "" : " — в разработке"}"
    >
      ${opt.icon}
    </li>
  `;

  for (const key of Object.keys(listsBySection)) {
    const list = listsBySection[key];
    if (!list) continue;
    const items = VIZ_OPTIONS.filter(
      (o) => o.section === key && o.id !== "legend",
    );
    list.innerHTML = items.map(renderItem).join("");

    list.querySelectorAll<HTMLLIElement>("li").forEach((li) => {
      li.addEventListener("click", () => {
        const id = li.getAttribute("data-option-id");
        if (!id) return;
        const opt = VIZ_OPTIONS.find((o) => o.id === id);
        if (!opt) return;
        if (!opt.enabled) {
          // Заглушка — показываем всплывающую подсказку «в разработке»
          infoTooltip.textContent = `«${opt.label}» — в разработке`;
          infoTooltip.classList.remove("hidden");

          const rect = li.getBoundingClientRect();
          const tipRect = infoTooltip.getBoundingClientRect();
          let left = rect.right + 10;
          let top = rect.top + rect.height / 2 - tipRect.height / 2;

          if (left + tipRect.width > window.innerWidth - 8) {
            left = rect.left - tipRect.width - 10;
          }
          if (top < 8) top = 8;
          if (top + tipRect.height > window.innerHeight - 8) {
            top = window.innerHeight - tipRect.height - 8;
          }

          infoTooltip.style.left = `${left}px`;
          infoTooltip.style.top = `${top}px`;
          window.setTimeout(hideInfoTooltip, 1800);
          return;
        }
        selectVisualization(id);
      });
    });
  }
}

function selectVisualization(vizId: string) {
  const viz = VIZ_OPTIONS.find((v) => v.id === vizId);
  if (!viz) return;

  const card = addVizCard(vizId);
  if (card && (pieMode(vizId) || businessMode(vizId))) {
    setActiveCard(card.id);
    openSettingsPanel();
  }
}

// ============================================================
// ЛИСТЫ РАБОЧЕГО ПРОСТРАНСТВА — УПРАВЛЕНИЕ
// ============================================================
// (getCurrentSheet объявлена выше — здесь её нет.)

function renderSheetTabs(): void {
  const scroll = document.getElementById("sheet-tabs-scroll");
  if (!scroll) return;

  scroll.innerHTML = sheets
    .map(
      (sheet) => `
      <div class="sheet-tab${sheet.id === activeSheetId ? " active" : ""}"
           data-sheet-id="${escapeHtml(sheet.id)}"
           title="${escapeHtml(sheet.name)}">
        <span class="sheet-tab-name">${escapeHtml(sheet.name)}</span>
        ${
          sheets.length > 1
            ? `<button class="sheet-tab-close" data-close-sheet="${escapeHtml(sheet.id)}" title="Удалить лист">×</button>`
            : ""
        }
      </div>
    `,
    )
    .join("");

  scroll.querySelectorAll<HTMLElement>(".sheet-tab").forEach((tab) => {
    const sheetId = tab.getAttribute("data-sheet-id");
    if (!sheetId) return;

    tab.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".sheet-tab-close")) return;
      switchSheet(sheetId);
    });

    tab.addEventListener("dblclick", (e) => {
      if ((e.target as HTMLElement).closest(".sheet-tab-close")) return;
      startRenameSheet(sheetId);
    });
  });

  scroll
    .querySelectorAll<HTMLButtonElement>(".sheet-tab-close")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sheetId = btn.getAttribute("data-close-sheet");
        if (sheetId) deleteSheet(sheetId);
      });
    });
}

function switchSheet(newSheetId: string): void {
  if (newSheetId === activeSheetId) return;

  const newSheet = sheets.find((s) => s.id === newSheetId);
  if (!newSheet) return;

  // Сохраняем активную карточку текущего листа
  const oldSheet = sheets.find((s) => s.id === activeSheetId);
  if (oldSheet) oldSheet.activeCardId = activeCardId;

  // Переключаем состояние
  activeSheetId = newSheetId;
  // ⚠️ Переприсваиваем ссылку — mutations в vizCards теперь
  // изменяют newSheet.cards (тот же объект массива)
  vizCards = newSheet.cards;
  activeCardId = newSheet.activeCardId;

  // DOM: показываем слой нового листа
  ensureSheetLayer(newSheetId);
  showSheetLayer(newSheetId);

  // Empty state
  vizEmptyState.style.display = vizCards.length === 0 ? "" : "none";

  // Активная карточка
  vizCanvas.querySelectorAll(".viz-card").forEach((el) => {
    el.classList.toggle("active", el.id === activeCardId);
  });

  // Панель настроек
  if (activeCardId) {
    renderSettingsContent(activeCardId);
    settingsPanel.classList.add("open");
  } else {
    closeSettingsPanel();
  }

  updateColumnsAvailability();
  updateProgressUI();
  renderSheetTabs();

  // Скроллим вкладку в видимую зону
  requestAnimationFrame(() => {
    const tab = document.querySelector<HTMLElement>(
      `.sheet-tab[data-sheet-id="${newSheetId}"]`,
    );
    if (tab) {
      tab.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "nearest",
      });
    }
  });

  scheduleSaveVizState();
}

function createSheet(): Sheet {
  // id — технический, для внутреннего map'а слоёв и persistence.
  // Он должен быть всегда уникален, даже после удаления листов,
  // поэтому используем монотонный счётчик.
  const id = `sheet-${++sheetCounter}`;

  // Имя — видимое, генерируется как «первое свободное Лист N».
  // Если пользователь удалил Лист 2 из Лист 1 / Лист 2 / Лист 3,
  // следующий созданный лист снова станет Листом 2, а не Листом 4.
  const usedNumbers = new Set<number>();
  for (const s of sheets) {
    const m = s.name.match(/^Лист\s+(\d+)$/);
    if (m) usedNumbers.add(Number(m[1]));
  }
  let visibleNum = 1;
  while (usedNumbers.has(visibleNum)) visibleNum++;

  const sheet: Sheet = {
    id,
    name: `Лист ${visibleNum}`,
    cards: [],
    activeCardId: null,
  };
  sheets.push(sheet);
  ensureSheetLayer(id);
  switchSheet(id);

  // Автоматически отматываем панель в правый край — новый лист виден
  requestAnimationFrame(() => {
    const scroll = document.getElementById("sheet-tabs-scroll");
    if (scroll) scroll.scrollLeft = scroll.scrollWidth;
  });

  return sheet;
}

function startRenameSheet(sheetId: string): void {
  const sheet = sheets.find((s) => s.id === sheetId);
  if (!sheet) return;

  const tab = document.querySelector<HTMLElement>(
    `.sheet-tab[data-sheet-id="${sheetId}"]`,
  );
  if (!tab) return;

  const nameEl = tab.querySelector(".sheet-tab-name");
  if (!nameEl) return;

  const input = document.createElement("input");
  input.type = "text";
  input.className = "sheet-tab-input";
  input.value = sheet.name;

  tab.replaceChild(input, nameEl);
  input.focus();
  input.select();

  let committed = false;

  const commit = () => {
    if (committed) return;
    committed = true;
    const trimmed = input.value.trim();
    if (trimmed) {
      sheet.name = trimmed;
      scheduleSaveVizState();
    }
    renderSheetTabs();
  };

  const cancel = () => {
    if (committed) return;
    committed = true;
    renderSheetTabs();
  };

  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });
}

function deleteSheet(sheetId: string): void {
  if (sheets.length <= 1) return;

  const sheet = sheets.find((s) => s.id === sheetId);
  if (!sheet) return;

  // Останавливаем все runs на этом листе
  for (const card of sheet.cards) {
    clearNativeCard(card.id);
    stopPieForCard(card.id);
    stopBusinessForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    stopHistogramForCard(card.id);
    stopBarChartForCard(card.id);
    stopBucketedHistogramForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopGroupedHistogramForCard(card.id);
    stopGroupedBarChartForCard(card.id);
    legendBadges.delete(card.id);
  }

  // Удаляем слой
  const layer = sheetLayers.get(sheetId);
  if (layer) layer.remove();
  sheetLayers.delete(sheetId);

  // Удаляем из массива
  const idx = sheets.findIndex((s) => s.id === sheetId);
  sheets.splice(idx, 1);

  // Если удалили активный — переключаемся на соседний
  if (activeSheetId === sheetId) {
    const target = sheets[Math.min(idx, sheets.length - 1)];
    activeSheetId = ""; // force switch
    switchSheet(target.id);
  } else {
    renderSheetTabs();
  }

  scheduleSaveVizState();
}

// Обработчик кнопки «+»
document.getElementById("sheet-tabs-add")?.addEventListener("click", () => {
  createSheet();
});

function resetVizOptions() {
  for (const id of nativeRedraw.keys()) clearNativeCard(id);
  for (const id of pieRuns.keys()) stopPieForCard(id);
  for (const id of businessRuns.keys()) stopBusinessForCard(id);
  // Останавливаем все runs
  for (const sheet of sheets) {
    for (const card of sheet.cards) {
      stopHistogramForCard(card.id);
      stopBarChartForCard(card.id);
      stopBucketedHistogramForCard(card.id);
      stopBucketedBarChartForCard(card.id);
      stopGroupedHistogramForCard(card.id);
      stopGroupedBarChartForCard(card.id);
            stopBoxPlotForCard(card.id);
      stopGroupedBoxPlotForCard(card.id);
    }
  }

  // Очищаем листы
  for (const layer of sheetLayers.values()) layer.remove();
  sheetLayers.clear();
  sheets = [];
  sheetCounter = 0;
  vizCards = [];
  activeSheetId = "";
  activeCardId = null;
  selectedColumnIndex = null;
  legendBadges.clear();

  vizCanvas.querySelectorAll(".viz-card").forEach((el) => el.remove());
  clearGuides();
  vizEmptyState.style.display = "";

  if (settingsPanel.classList.contains("open")) closeSettingsPanel();

  resetProgress();

  // Создаём первый пустой лист
  createSheet();

  renderVizOptions();
  updateColumnsAvailability();
  renderSheetTabs();
}

// ============================================================
// ПАНЕЛЬ НАСТРОЕК КАРТОЧКИ
// ============================================================

settingsCloseBtn.addEventListener("click", () => closeSettingsPanel());
settingsContent.addEventListener("scroll", hideInfoTooltip, { passive: true });

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && settingsPanel.classList.contains("open")) {
    closeSettingsPanel();
  }
});

function openSettingsPanel() {
  if (!activeCardId) return;
  settingsPanel.classList.add("open");
  renderSettingsContent(activeCardId);

  requestAnimationFrame(() => {
    const rect = settingsPanel.getBoundingClientRect();
    // Если панель целиком влезает — не скроллим
    if (rect.right > window.innerWidth + 1) {
      settingsPanel.scrollIntoView({
        behavior: "smooth",
        inline: "end",
        block: "nearest",
      });
    }
  });
}

function closeSettingsPanel() {
  settingsPanel.classList.remove("open");
}

const BUCKET_OPERATOR_OPTIONS: { value: BucketOperator; label: string }[] = [
  { value: "lt", label: "Меньше" },
  { value: "lte", label: "Меньше или равно" },
  { value: "gt", label: "Больше" },
  { value: "gte", label: "Больше или равно" },
  { value: "eq", label: "Равно" },
  { value: "neq", label: "Не равно" },
  { value: "range", label: "Диапазон (от–до)" },
  { value: "other", label: "Другое (все не попавшие)" },
];

function bucketOperatorSymbol(op: BucketOperator): string {
  switch (op) {
    case "lt":
      return "<";
    case "lte":
      return "≤";
    case "gt":
      return ">";
    case "gte":
      return "≥";
    case "eq":
      return "=";
    case "neq":
      return "≠";
    case "range":
      return "↔";
    case "other":
      return "…";
  }
}

function matchesBucket(value: number, b: Bucket): boolean {
  const v1 = b.value1;
  const v2 = b.value2;
  switch (b.operator) {
    case "lt":
      return v1 != null && value < v1;
    case "lte":
      return v1 != null && value <= v1;
    case "gt":
      return v1 != null && value > v1;
    case "gte":
      return v1 != null && value >= v1;
    case "eq":
      return v1 != null && value === v1;
    case "neq":
      return v1 != null && value !== v1;
    case "range":
      return v1 != null && v2 != null && value >= v1 && value <= v2;
    case "other":
      // "other" ловит всё, что не попало в остальные бакеты.
      // Здесь всегда false — реальный подсчёт делается отдельно.
      return false;
  }
}

function formatBucketCondition(b: Bucket): string {
  if (b.operator === "other") return "другое";
  const v1 = b.value1 != null ? b.value1 : "—";
  const v2 = b.value2 != null ? b.value2 : "—";
  if (b.operator === "range") {
    return `${v1}–${v2}`;
  }
  return `${bucketOperatorSymbol(b.operator)} ${v1}`;
}

function renderBucketCard(b: Bucket, index: number, total: number): string {
  const canRemove = total > 1;
  const isRange = b.operator === "range";
  const isOther = b.operator === "other";

  const opSelectHtml = `
    <select class="settings-select bucket-op" data-bucket-op>
      ${BUCKET_OPERATOR_OPTIONS.map(
        (opt) =>
          `<option value="${opt.value}" ${opt.value === b.operator ? "selected" : ""}>${opt.label}</option>`,
      ).join("")}
    </select>
  `;

  let conditionHtml: string;
  if (isOther) {
    conditionHtml = `
      <div class="bucket-condition other">
        ${opSelectHtml}
        <p class="bucket-other-hint">
          Соберёт все значения, не попавшие ни в одну из остальных групп.
        </p>
      </div>
    `;
  } else if (isRange) {
    conditionHtml = `
      <div class="bucket-condition range">
        ${opSelectHtml}
        <div class="bucket-range-row">
          <input type="number" class="settings-input bucket-v1"
                 data-bucket-v1
                 value="${b.value1 ?? ""}"
                 placeholder="от"
                 step="any" />
          <input type="number" class="settings-input bucket-v2"
                 data-bucket-v2
                 value="${b.value2 ?? ""}"
                 placeholder="до"
                 step="any" />
        </div>
      </div>
    `;
  } else {
    conditionHtml = `
      <div class="bucket-condition">
        ${opSelectHtml}
        <input type="number" class="settings-input bucket-v1"
               data-bucket-v1
               value="${b.value1 ?? ""}"
               placeholder="знач."
               step="any" />
      </div>
    `;
  }

  return `
    <div class="bucket-card${isOther ? " bucket-card-other" : ""}" data-bucket-id="${escapeHtml(b.id)}">
      <div class="bucket-card-header">
        <span class="bucket-card-num">${index + 1}</span>
        <button
          class="bucket-card-remove"
          data-remove-bucket
          title="${canRemove ? "Удалить группу" : "Нельзя удалить единственную группу"}"
          ${canRemove ? "" : "disabled"}
        >×</button>
      </div>

      <div class="settings-field">
        <label class="settings-label">Название</label>
        <input type="text" class="settings-input"
               data-bucket-name
               value="${escapeHtml(b.name)}"
               placeholder="Empty" />
      </div>

      <div class="settings-field">
        <label class="settings-label">Условие</label>
        ${conditionHtml}
      </div>
    </div>
  `;
}

function renderSettingsContent(cardId: string) {
  const card = vizCards.find((c) => c.id === cardId);
  if (!card) {
    closeSettingsPanel();
    return;
  }

  // Легенда не имеет настроек — закрываем панель.
  if (card.vizId === "legend") {
    closeSettingsPanel();
    return;
  }

  const viz = VIZ_OPTIONS.find((v) => v.id === card.vizId);
  if (!viz) {
    closeSettingsPanel();
    return;
  }

  settingsPanelTitle.textContent = `Настройки · ${viz.label}`;

  const s = card.settings;
  const [slot0, slot1] = s.slots;
  const pie = pieMode(card.vizId);
  const business = businessMode(card.vizId);
  const isHistogram = card.vizId === "histogram";
  const isHistogramBuckets = card.vizId === "histogram-buckets";
  const isHistogramGrouped = card.vizId === "histogram-grouped";
  const isBarChart = card.vizId === "barchart";
  const isBarChartBuckets = card.vizId === "barchart-buckets";
  const isBarChartGrouped = card.vizId === "barchart-grouped";
  const isBuckets = isHistogramBuckets || isBarChartBuckets;
  const hasBuckets = isBuckets || isHistogramGrouped || isBarChartGrouped;
  /** Любая grouped/stacked-визуализация (гисто или линейчатая). */
  const isGrouped = isHistogramGrouped || isBarChartGrouped;
  /** Box plot с группировкой по категориям. */
  const isBoxGrouped = card.vizId === "boxplot-grouped";
  /** Горизонтальный box plot: оси X и Y меняются местами. */
  const isBoxHorizontal = card.vizId === "boxplot-horizontal";
  /** Оба одиночных боксплота — один общий блок «Параметры». */
  const isBoxSingle = card.vizId === "boxplot" || isBoxHorizontal;

  // ---------- Легенда ----------
  let legendFieldsHtml = "";
  if (isGrouped) {
    // В grouped-гистограммах/линейчатых легенда строится по категориям
    // группировки (seriesNames). Показываем подсказку и поле ввода.
    legendFieldsHtml = `
      <p class="settings-hint">
        Легенда строится автоматически по категориям колонки «Группировка».
        ${slot1 ? `Сейчас серии — значения из <b>${escapeHtml(slot1.name)}</b>.` : ""}
      </p>
      <div class="settings-field">
        <label class="settings-label">Текст легенды</label>
        <input type="text" class="settings-input"
               data-legend-text
               value="${escapeHtml(s.legendText)}"
               placeholder="${escapeHtml(slot1?.name ?? "")}" />
      </div>`;
  } else if (pie || business || isBoxGrouped) {
    // Групповой box plot: легенда — список категорий с цветами.
    // Поле ввода текста не нужно — оставляем только чекбокс showLegend.
    legendFieldsHtml = "";
  } else if (slot0) {
    legendFieldsHtml = `
      <div class="settings-field">
        <label class="settings-label">Текст легенды</label>
        <input type="text" class="settings-input"
               data-legend-text
               value="${escapeHtml(s.legendText)}"
               placeholder="${escapeHtml(slot0.name)}"
               ${s.showLegend ? "" : "disabled"} />
      </div>`;
  } else {
    legendFieldsHtml = `<p class="settings-hint">Перетащите колонку в «Данные» — легенда появится здесь.</p>`;
  }

  // ---------- Подписи на осях ----------
  let axisFieldsHtml = "";
  if (slot0) {
    if (isHistogram || isHistogramBuckets || isHistogramGrouped) {
      axisFieldsHtml = `
        <div class="settings-field">
          <label class="settings-label">Подпись оси X (значения)</label>
          <input type="text" class="settings-input"
                 data-axis-x
                 value="${escapeHtml(slot0.legendText)}"
                 placeholder="${escapeHtml(slot0.name)}"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>
        <div class="settings-field">
          <label class="settings-label">Подпись оси Y (частота)</label>
          <input type="text" class="settings-input"
                 data-axis-y
                 value="${escapeHtml(s.yLabelOverride)}"
                 placeholder="Частота"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>`;
    } else if (isBoxHorizontal) {
      // Горизонтальный box plot: значения по X, категория по Y.
      axisFieldsHtml = `
        <div class="settings-field">
          <label class="settings-label">Подпись оси X (значения)</label>
          <input type="text" class="settings-input"
                 data-axis-x
                 value="${escapeHtml(slot0.legendText)}"
                 placeholder="${escapeHtml(slot0.name)}"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>
        <div class="settings-field">
          <label class="settings-label">Подпись оси Y (категория)</label>
          <input type="text" class="settings-input"
                 data-axis-y
                 value="${escapeHtml(s.yLabelOverride)}"
                 placeholder="Категория"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>`;
    } else if (isBoxGrouped) {
      // Групповой box plot: категории по X, значения по Y.
      axisFieldsHtml = `
        <div class="settings-field">
          <label class="settings-label">Подпись оси X (категории)</label>
          <input type="text" class="settings-input"
                 data-axis-y
                 value="${escapeHtml(s.yLabelOverride)}"
                 placeholder="Категории"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>
        <div class="settings-field">
          <label class="settings-label">Подпись оси Y (значения)</label>
          <input type="text" class="settings-input"
                 data-axis-x
                 value="${escapeHtml(slot0.legendText)}"
                 placeholder="${escapeHtml(slot0.name)}"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>`;
    } else {
      axisFieldsHtml = `
        <div class="settings-field">
          <label class="settings-label">Подпись оси X (частота)</label>
          <input type="text" class="settings-input"
                 data-axis-y
                 value="${escapeHtml(s.yLabelOverride)}"
                 placeholder="Частота"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>
        <div class="settings-field">
          <label class="settings-label">Подпись оси Y (значения)</label>
          <input type="text" class="settings-input"
                 data-axis-x
                 value="${escapeHtml(slot0.legendText)}"
                 placeholder="${escapeHtml(slot0.name)}"
                 ${s.showAxisLabels ? "" : "disabled"} />
        </div>`;
    }
  } else {
    axisFieldsHtml = `<p class="settings-hint">Перетащите колонку в «Данные» — подписи появятся здесь.</p>`;
  }

  // ---------- Данные ----------
  let dataSlotsHtml = "";
  if (business) {
    dataSlotsHtml = businessSlotsHtml(card, business);
  } else if (isBoxGrouped) {
    dataSlotsHtml = `
        <div class="settings-slot">
          <label class="settings-label">Значения (числовая колонка)</label>
          <div class="settings-dropzone"
               data-dropzone="0"
               data-expected-type="numeric">
            ${renderSlotContent(slot0, 0)}
          </div>
        </div>
        <div class="settings-slot">
          <label class="settings-label">Группировка (категориальная колонка)</label>
          <div class="settings-dropzone"
               data-dropzone="1"
               data-expected-type="categorical">
            ${renderSlotContent(slot1, 1)}
          </div>
        </div>
        <p class="settings-hint">Один ящик на категорию, общая шкала значений.</p>
      `;
  } else if (isGrouped) {
    dataSlotsHtml = `
        <div class="settings-slot">
          <label class="settings-label">Значения (числовая колонка)</label>
          <div class="settings-dropzone"
               data-dropzone="0"
               data-expected-type="numeric">
            ${renderSlotContent(slot0, 0)}
          </div>
        </div>
        <div class="settings-slot">
          <label class="settings-label">Группировка (категориальная колонка)</label>
          <div class="settings-dropzone"
               data-dropzone="1"
               data-expected-type="categorical">
            ${renderSlotContent(slot1, 1)}
          </div>
        </div>
        <p class="settings-hint">Ось Y — частота. Цвета соответствуют категориям.</p>
      `;
  } else if (
    isHistogram ||
    isHistogramBuckets ||
    isBarChart ||
    isBarChartBuckets ||
    card.vizId === "boxplot" ||
    card.vizId === "boxplot-horizontal" ||
    card.vizId === "summary"
  ) {
    dataSlotsHtml = `
        <div class="settings-slot">
          <label class="settings-label">Значения (числовая колонка)</label>
          <div class="settings-dropzone"
               data-dropzone="0"
               data-expected-type="numeric">
            ${renderSlotContent(slot0, 0)}
          </div>
        </div>
        <p class="settings-hint">Ось Y (частота) рассчитывается автоматически.</p>
      `;
  } else if (pie) {
    const secondLabel = pie === "sum" ? "Значения для суммы" : "Разбиение на группы";
    dataSlotsHtml = `
      <div class="settings-slot">
        <label class="settings-label">Категории</label>
        <div class="settings-dropzone" data-dropzone="0" data-expected-type="categorical">
          ${renderSlotContent(slot0, 0)}
        </div>
        ${pieColumnSelect(card, pie, 0)}
      </div>
      ${pie === "count" ? "" : `
        <div class="settings-slot">
          <label class="settings-label">${secondLabel}</label>
          <div class="settings-dropzone" data-dropzone="1" data-expected-type="${pie === "sum" ? "numeric" : "categorical"}">
            ${renderSlotContent(slot1, 1)}
          </div>
          ${pieColumnSelect(card, pie, 1)}
        </div>`}
      ${pie === "sum" ? '<p class="settings-hint">Суммируются неотрицательные числа. Пустые и некорректные строки пропускаются.</p>' : ""}
    `;
  } else {
    dataSlotsHtml = `
        <div class="settings-slot">
          <label class="settings-label">Значения</label>
          <div class="settings-dropzone" data-dropzone="0">
            ${renderSlotContent(slot0, 0)}
          </div>
        </div>
        <p class="settings-hint">Показывается количество записей для каждого уникального значения.</p>
      `;
  }

  // ---------- Диапазоны данных ----------
  let bucketsHtml = "";
  if (hasBuckets) {
    bucketsHtml = `
      <div class="settings-block">
        <div class="buckets-header">
          <h5 class="settings-block-title">
            Диапазоны данных — <b>${s.buckets.length}</b><span
              class="info-icon"
data-tooltip="Крайние значения диапазона входят в группу.
Если условия групп пересекаются, значение попадёт в ту группу, которая расположена выше в списке.">?</span
            >
          </h5>
          <button class="buckets-add-btn" data-add-bucket title="Добавить группу">+</button>
        </div>
        <div class="buckets-list">
          ${s.buckets.map((b, i) => renderBucketCard(b, i, s.buckets.length)).join("")}
        </div>
        <label class="settings-checkbox">
          <input type="checkbox" data-buckets-show-name ${s.bucketsShowName ? "checked" : ""} />
          <span>Показывать на оси название группы</span>
        </label>
      </div>`;
  }

  // ---------- Параметры ----------
  //
  // Общие контролы Box Plot: одинаковы для вертикального, горизонтального
  // и группового варианта — выношены в один фрагмент, чтобы не дублировать
  // разметку и data-setting-имена.
  const boxPlotParamsHtml = `
        <div class="settings-field">
          <label class="settings-label">Масштаб</label>
          <select class="settings-select" data-setting="scaleMode">
            <option value="auto" ${s.scaleMode === "auto" ? "selected" : ""}>Авто</option>
            <option value="linear" ${s.scaleMode === "linear" ? "selected" : ""}>Линейный</option>
            <option value="log" ${s.scaleMode === "log" ? "selected" : ""}>Логарифмический</option>
          </select>
        </div>
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showMean" ${s.showMean ? "checked" : ""} />
          <span>Показывать среднее</span>
        </label>
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showRawPoints" ${s.showRawPoints ? "checked" : ""} />
          <span>Показывать сырые точки</span>
        </label>
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="notch" ${s.notch ? "checked" : ""} />
          <span>С эффектом Notch</span>
        </label>`;

  let paramsHtml = "";
  if (isBoxGrouped) {
    paramsHtml = `
      <div class="settings-block">
        <h5 class="settings-block-title">Параметры</h5>
        <div class="settings-field">
          <label class="settings-label">Топ-N категорий (0 = все)</label>
          <input type="number" class="settings-input" min="0" max="24" data-setting="topN" value="${s.topN}" />
        </div>
        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label">
              Точность<span
                class="info-icon"
                data-tooltip="Количество знаков после запятой в подписях осей. 0 – округление до целых чисел."
                >?</span
              >
            </span>
            <span class="settings-value" data-precision-value>${s.precision}</span>
          </div>
          <input type="range" class="settings-range"
                 data-setting="precision"
                 min="0" max="5" step="1"
                 value="${s.precision}" />
        </div>
        ${boxPlotParamsHtml}
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showGrid" ${s.showGrid ? "checked" : ""} />
          <span>Показывать сетку</span>
        </label>
      </div>`;
  } else if (isBoxSingle) {
    paramsHtml = `
      <div class="settings-block">
        <h5 class="settings-block-title">Параметры</h5>
        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label">
              Точность<span
                class="info-icon"
                data-tooltip="Количество знаков после запятой в подписях осей. 0 – округление до целых чисел."
                >?</span
              >
            </span>
            <span class="settings-value" data-precision-value>${s.precision}</span>
          </div>
          <input type="range" class="settings-range"
                 data-setting="precision"
                 min="0" max="5" step="1"
                 value="${s.precision}" />
        </div>
        ${boxPlotParamsHtml}
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showGrid" ${s.showGrid ? "checked" : ""} />
          <span>Показывать сетку</span>
        </label>
      </div>`;
  } else if (isGrouped) {
    paramsHtml = `
      <div class="settings-block">
        <h5 class="settings-block-title">Параметры</h5>
        <div class="settings-field">
          <label class="settings-label">Режим отрисовки</label>
          <select class="settings-select" data-setting="renderMode">
            <option value="grouped" ${s.renderMode === "grouped" ? "selected" : ""}>Рядом (Grouped)</option>
            <option value="stacked" ${s.renderMode === "stacked" ? "selected" : ""}>Стопкой (Stacked)</option>
          </select>
        </div>
        <div class="settings-field">
          <label class="settings-label">Топ-N категорий (0 = все)</label>
          <input type="number" class="settings-input" min="0" max="50" data-setting="topN" value="${s.topN}" />
        </div>
        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label">
              Точность<span
                class="info-icon"
                data-tooltip="Количество знаков после запятой в подписях осей. 0 – округление до целых чисел."
                >?</span
              >
            </span>
            <span class="settings-value" data-precision-value>${s.precision}</span>
          </div>
          <input type="range" class="settings-range"
                 data-setting="precision"
                 min="0" max="5" step="1"
                 value="${s.precision}" />
        </div>
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showGrid" ${s.showGrid ? "checked" : ""} />
          <span>Показывать сетку</span>
        </label>
      </div>`;
  } else if (isHistogram || isBarChart) {
    paramsHtml = `
      <div class="settings-block">
        <h5 class="settings-block-title">Параметры</h5>
        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label">
              Количество бинов<span
                class="info-icon"
                data-tooltip="Бины – интервалы, на которые делится диапазон значений. Больше бинов – детальнее гистограмма, но заметнее шум. Для распределений с длинным хвостом (выручка, цены) попробуйте 80–150 бинов или «С диапазонами»."
                >?</span
              >
            </span>
            <input type="number" class="settings-number-inline"
                   data-bins-number
                   min="5" max="200" step="1"
                   value="${s.bins}" />
          </div>
          <input type="range" class="settings-range"
                 data-bins-range
                 min="5" max="200" step="1"
                 value="${s.bins}" />
        </div>
        <div class="settings-field">
          <label class="settings-label">Топ-N бинов (0 = все)</label>
          <input type="number" class="settings-input" min="0" max="1000"
                 data-setting="topN" value="${s.topN}" />
        </div>
        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label">
              Точность<span
                class="info-icon"
                data-tooltip="Количество знаков после запятой в подписях осей. 0 – округление до целых чисел."
                >?</span
              >
            </span>
            <input type="number" class="settings-number-inline"
                   data-precision-number
                   min="0" max="5" step="1"
                   value="${s.precision}" />
          </div>
          <input type="range" class="settings-range"
                 data-precision-range
                 min="0" max="5" step="1"
                 value="${s.precision}" />
        </div>
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showGrid" ${s.showGrid ? "checked" : ""} />
          <span>Показывать сетку</span>
        </label>
      </div>`;
  } else if (hasBuckets) {
    paramsHtml = `
      <div class="settings-block">
        <h5 class="settings-block-title">Параметры</h5>
        <div class="settings-field">
          <div class="settings-label-row">
            <span class="settings-label">
              Точность<span
                class="info-icon"
                data-tooltip="Количество знаков после запятой в подписях осей. 0 – округление до целых чисел."
                >?</span
              >
            </span>
            <span class="settings-value" data-precision-value>${s.precision}</span>
          </div>
          <input type="range" class="settings-range"
                 data-setting="precision"
                 min="0" max="5" step="1"
                 value="${s.precision}" />
        </div>
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showGrid" ${s.showGrid ? "checked" : ""} />
          <span>Показывать сетку</span>
        </label>
      </div>`;
  }

  if (pie) paramsHtml = pieParamsHtml(card, pie);
  if (business) paramsHtml = businessParamsHtml(card, business);

  settingsContent.innerHTML = `
    <div class="settings-block">
      <h5 class="settings-block-title">Заголовок</h5>
      <input type="text" class="settings-input" data-setting="title"
             value="${escapeHtml(s.title)}"
             placeholder="Название диаграммы" />
    </div>

    <div class="settings-block">
      <h5 class="settings-block-title">Легенда</h5>
      <label class="settings-checkbox">
        <input type="checkbox" data-setting="showLegend" ${s.showLegend ? "checked" : ""} />
        <span>Вывести легенду на диаграмму</span>
      </label>
      ${legendFieldsHtml}
    </div>

    ${bucketsHtml}

    ${paramsHtml}

    ${pie ? "" : `<div class="settings-block">
      <h5 class="settings-block-title">Подписи на осях</h5>
      <label class="settings-checkbox">
        <input type="checkbox" data-setting="showAxisLabels" ${s.showAxisLabels ? "checked" : ""} />
        <span>Показывать подписи на осях</span>
      </label>
      ${business ? businessAxisFields(card, business) : axisFieldsHtml}
    </div>`}

    <div class="settings-block">
      <h5 class="settings-block-title">Данные</h5>
      ${dataSlotsHtml}
      <p class="settings-hint">Чтобы заменить колонку, нажмите на её поле, затем дважды нажмите на новую колонку слева.</p>
    </div>
  `;

  if (nativePreview && (card.vizId === "histogram" || card.vizId === "barchart")) {
    const [min, max] = nativeRange(card);
    const range = document.createElement("div");
    range.className = "settings-block";
    range.innerHTML = `<h5 class="settings-block-title">Интервалы CSV</h5>
      <label>От <input class="settings-input" type="number" step="any" value="${min}" /></label>
      <label>До <input class="settings-input" type="number" step="any" value="${max}" /></label>
      <p class="settings-hint">Начальный диапазон оценён по предпросмотру.</p>`;
    const [low, high] = [...range.querySelectorAll("input")];
    const apply = () => {
      if (!(high.valueAsNumber > low.valueAsNumber) || !Number.isFinite(high.valueAsNumber - low.valueAsNumber)) return;
      card.settings.nativeRange = [low.valueAsNumber, high.valueAsNumber];
      syncCardVisual(card);
      scheduleSaveVizState();
    };
    low.addEventListener("change", apply);
    high.addEventListener("change", apply);
    settingsContent.append(range);
  }


  // ---------- Заголовок ----------
  const titleInput = settingsContent.querySelector(
    '[data-setting="title"]',
  ) as HTMLInputElement;
  titleInput.addEventListener("input", () => {
    s.title = titleInput.value;
    updateCardTitle(card);
    scheduleSaveVizState();
  });

  // ---------- Легенда: чекбокс ----------
  const legendCheck = settingsContent.querySelector(
    '[data-setting="showLegend"]',
  ) as HTMLInputElement;
  legendCheck?.addEventListener("change", () => {
    s.showLegend = legendCheck.checked;
    console.log(
      `[GroupedBoxPlot DEBUG] legendCheck: card=${card.id} viz=${card.vizId} checked=${legendCheck.checked}`,
    );

    // Снятая галочка «Легенда» удаляет привязанные карточки-легенды:
    // они больше не нужны и не должны оставаться «сиротами» на поле.
    if (!legendCheck.checked) {
      const linkedLegendIds = vizCards
        .filter((c) => c.vizId === "legend" && c.linkedCardId === card.id)
        .map((c) => c.id);
      console.log(
        `[GroupedBoxPlot DEBUG] legendCheck: карточек-легенд к удалению=${linkedLegendIds.length}`,
        linkedLegendIds,
      );
      for (const id of linkedLegendIds) {
        console.log(`[GroupedBoxPlot DEBUG] legendCheck: removeVizCard(${id})`);
        removeVizCard(id);
      }
    }

    // Обновляем бейдж сразу — иначе он появится только при следующем
    // пересчёте (onProgress), а при уже посчитанной диаграмме это
    // может быть надолго.
    if (isGrouped || isBoxGrouped) {
      const activeCount = vizCards.find((c) => c.id === cardId)?.settings
        ? (runningGroupedHistograms.get(cardId)?.getSeriesNames().length ??
          runningGroupedBars.get(cardId)?.getSeriesNames().length ??
          runningGroupedBoxPlots.get(cardId)?.getSeriesNames().length ??
          0)
        : 0;
      if (legendCheck.checked) {
        legendBadges.get(cardId)?.update(activeCount);
      } else {
        // Скрываем бейдж, если галочку убрали
        legendBadges.get(cardId)?.update(0);
      }
    }

    renderSettingsContent(cardId);
    try { redrawActive(card); } catch (e) { console.error("Redraw error:", e); }
    scheduleSaveVizState();
  });

  // ---------- Легенда: текст ----------
  const legendTextInput = settingsContent.querySelector(
    "[data-legend-text]",
  ) as HTMLInputElement | null;
  if (legendTextInput) {
    legendTextInput.addEventListener("input", () => {
      s.legendText = legendTextInput.value;
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Подписи на осях ----------
  const axisCheck = settingsContent.querySelector(
    '[data-setting="showAxisLabels"]',
  ) as HTMLInputElement | null;
  if (axisCheck) {
    axisCheck.addEventListener("change", () => {
      s.showAxisLabels = axisCheck.checked;
      renderSettingsContent(cardId);
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Подпись оси X ----------
  const axisXInput = settingsContent.querySelector(
    "[data-axis-x]",
  ) as HTMLInputElement | null;
  if (axisXInput) {
    axisXInput.addEventListener("input", () => {
      const slot = s.slots[0];
      if (!slot) return;
      slot.legendText = axisXInput.value;
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Подпись оси Y ----------
  const axisYInput = settingsContent.querySelector(
    "[data-axis-y]",
  ) as HTMLInputElement | null;
  if (axisYInput) {
    axisYInput.addEventListener("input", () => {
      s.yLabelOverride = axisYInput.value;
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Бины (slider + number) ----------
  //
  // Диапазон 5..200. Пока пользователь печатает, не клэмпим —
  // иначе нельзя набрать «150» (после «1» поле бы обрезалось до 5).
  // Клэмпинг происходит на blur/Enter.
  const BINS_MIN = 5;
  const BINS_MAX = 200;

  const binsRange =
    settingsContent.querySelector<HTMLInputElement>("[data-bins-range]");
  const binsNumber =
    settingsContent.querySelector<HTMLInputElement>("[data-bins-number]");

  const clampBins = (n: number): number => {
    if (!Number.isFinite(n)) return s.bins;
    return Math.max(BINS_MIN, Math.min(BINS_MAX, Math.round(n)));
  };
  const syncBinsInputs = (n: number) => {
    if (binsRange) binsRange.value = String(n);
    if (binsNumber) binsNumber.value = String(n);
  };

  if (binsRange) {
    binsRange.addEventListener("input", () => {
      const n = clampBins(Number(binsRange.value));
      s.bins = n;
      if (binsNumber) binsNumber.value = String(n);
    });
    binsRange.addEventListener("change", () => {
      syncCardVisual(card);
    });
  }

  if (binsNumber) {
    binsNumber.addEventListener("input", () => {
      const raw = binsNumber.value.trim();
      if (raw === "") return; // пусто — ждём, пока пользователь допечатает
      const n = Number(raw);
      if (Number.isFinite(n) && n >= BINS_MIN && n <= BINS_MAX) {
        s.bins = Math.round(n);
        if (binsRange) binsRange.value = String(s.bins);
      }
    });
    const commitBins = () => {
      const n = clampBins(Number(binsNumber.value));
      s.bins = n;
      syncBinsInputs(n);
      syncCardVisual(card);
    };
    binsNumber.addEventListener("blur", commitBins);
    binsNumber.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        binsNumber.blur();
      }
    });
  }

  // ---------- Точность (slider + number) ----------
  const PRECISION_MIN = 0;
  const PRECISION_MAX = 5;

  const precisionRange = settingsContent.querySelector<HTMLInputElement>(
    "[data-precision-range]",
  );
  const precisionNumber = settingsContent.querySelector<HTMLInputElement>(
    "[data-precision-number]",
  );

  const clampPrecision = (n: number): number => {
    if (!Number.isFinite(n)) return s.precision;
    return Math.max(PRECISION_MIN, Math.min(PRECISION_MAX, Math.round(n)));
  };
  const syncPrecisionInputs = (n: number) => {
    if (precisionRange) precisionRange.value = String(n);
    if (precisionNumber) precisionNumber.value = String(n);
  };

  if (precisionRange) {
    precisionRange.addEventListener("input", () => {
      const n = clampPrecision(Number(precisionRange.value));
      s.precision = n;
      if (precisionNumber) precisionNumber.value = String(n);
      redrawActive(card);
    });
    precisionRange.addEventListener("change", () => {
      scheduleSaveVizState();
    });
  }

  if (precisionNumber) {
    precisionNumber.addEventListener("input", () => {
      const raw = precisionNumber.value.trim();
      if (raw === "") return;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= PRECISION_MIN && n <= PRECISION_MAX) {
        s.precision = Math.round(n);
        if (precisionRange) precisionRange.value = String(s.precision);
        redrawActive(card);
      }
    });
    const commitPrecision = () => {
      const n = clampPrecision(Number(precisionNumber.value));
      s.precision = n;
      syncPrecisionInputs(n);
      redrawActive(card);
      scheduleSaveVizState();
    };
    precisionNumber.addEventListener("blur", commitPrecision);
    precisionNumber.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        precisionNumber.blur();
      }
    });
  }

  // ---------- Сетка ----------
  const gridCheck = settingsContent.querySelector(
    '[data-setting="showGrid"]',
  ) as HTMLInputElement | null;
  if (gridCheck) {
    gridCheck.addEventListener("change", () => {
      s.showGrid = gridCheck.checked;
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Box Plot: масштаб, среднее, сырые точки, notch ----------
  // Все четыре настройки влияют только на отрисовку — перезапуск
  // прогрессивного расчёта (и WASM-память) не нужен, достаточно redraw().
  const boxScaleSelect = settingsContent.querySelector(
    '[data-setting="scaleMode"]',
  ) as HTMLSelectElement | null;
  if (boxScaleSelect) {
    boxScaleSelect.addEventListener("change", () => {
      s.scaleMode = boxScaleSelect.value as "auto" | "linear" | "log";
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  const bindBoxToggle = (key: "showMean" | "showRawPoints" | "notch") => {
    const input = settingsContent.querySelector(
      `[data-setting="${key}"]`,
    ) as HTMLInputElement | null;
    if (!input) return;
    input.addEventListener("change", () => {
      s[key] = input.checked;
      redrawActive(card);
      scheduleSaveVizState();
    });
  };
  bindBoxToggle("showMean");
  bindBoxToggle("showRawPoints");
  bindBoxToggle("notch");

  // ---------- Режим отрисовки (Grouped / Stacked) ----------
  const renderModeSelect = settingsContent.querySelector(
    '[data-setting="renderMode"]',
  ) as HTMLSelectElement | null;
  if (renderModeSelect) {
    renderModeSelect.addEventListener("change", () => {
      s.renderMode = renderModeSelect.value as "grouped" | "stacked";
      redrawActive(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Top-N ----------
  const topNInput = settingsContent.querySelector(
    '[data-setting="topN"]',
  ) as HTMLInputElement | null;
  if (topNInput) {
    topNInput.addEventListener("change", () => {
      s.topN = Math.max(0, Number(topNInput.value) || 0);
      syncCardVisual(card);
      scheduleSaveVizState();
    });
  }

  // ---------- Удаление слота ----------
  settingsContent
    .querySelectorAll<HTMLButtonElement>("[data-remove-slot]")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = Number(btn.getAttribute("data-remove-slot")) as 0 | 1;
        card.settings.slots[i] = null;
        if (pie && i === 1) pieSettings(card).groups = ["", ""];
        renderSettingsContent(cardId);
        syncCardVisual(card);
        scheduleSaveVizState();
      });
    });

  // ---------- Drop-зоны ----------
  settingsContent
    .querySelectorAll<HTMLElement>("[data-dropzone]")
    .forEach((zone) => {
      const i = Number(zone.getAttribute("data-dropzone")) as 0 | 1;
      setupDropzone(zone, card, i);
    });

  if (pie) bindPieSettings(card, pie);
  if (business) bindBusinessSettings(card, business);

  // ---------- Информационные значки «?» ----------
  settingsContent
    .querySelectorAll<HTMLElement>(".info-icon")
    .forEach((icon) => {
      icon.addEventListener("mouseenter", () => showInfoTooltip(icon));
      icon.addEventListener("mouseleave", hideInfoTooltip);
    });

  // ---------- Диапазоны данных ----------
  if (hasBuckets) {
    const addBtn = settingsContent.querySelector(
      "[data-add-bucket]",
    ) as HTMLButtonElement | null;
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        s.buckets.push(makeDefaultBucket(s.buckets.length));
        renderSettingsContent(cardId);
        scheduleSaveVizState();
      });
    }

    settingsContent
      .querySelectorAll<HTMLButtonElement>("[data-remove-bucket]")
      .forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (s.buckets.length <= 1) return;
          const cardEl = btn.closest(".bucket-card");
          const bucketId = cardEl?.getAttribute("data-bucket-id");
          if (!bucketId) return;
          const idx = s.buckets.findIndex((b) => b.id === bucketId);
          if (idx < 0) return;
          s.buckets.splice(idx, 1);
          renderSettingsContent(cardId);
          scheduleSaveVizState();
          if (nativePreview) syncCardVisual(card);
        });
      });

    settingsContent
      .querySelectorAll<HTMLElement>(".bucket-card")
      .forEach((cardEl) => {
        const bucketId = cardEl.getAttribute("data-bucket-id");
        if (!bucketId) return;
        const bucket = s.buckets.find((b) => b.id === bucketId);
        if (!bucket) return;

        const nameInput = cardEl.querySelector(
          "[data-bucket-name]",
        ) as HTMLInputElement | null;
        if (nameInput) {
          nameInput.addEventListener("input", () => {
            bucket.name = nameInput.value;
            redrawActive(card);
            scheduleSaveVizState();
          });
        }

        const opSelect = cardEl.querySelector(
          "[data-bucket-op]",
        ) as HTMLSelectElement | null;
        if (opSelect) {
          opSelect.addEventListener("change", () => {
            const nextOp = opSelect.value as BucketOperator;
            if (nextOp !== bucket.operator) {
              // "other" может быть только один. Если пользователь
              // выбрал "other" — сбрасываем его в остальных бакетах.
              if (nextOp === "other") {
                for (const other of s.buckets) {
                  if (other !== bucket && other.operator === "other") {
                    other.operator = "lt";
                    other.value1 = null;
                    other.value2 = null;
                  }
                }
              }
              bucket.operator = nextOp;
              if (nextOp === "range" && bucket.value2 == null) {
                bucket.value2 = bucket.value1;
              }
              // Очищаем ненужные значения при переключении на "other"
              if (nextOp === "other") {
                bucket.value1 = null;
                bucket.value2 = null;
              }
              renderSettingsContent(cardId);
              scheduleSaveVizState();
              syncCardVisual(card);
            }
          });
        }

        const v1Input = cardEl.querySelector(
          "[data-bucket-v1]",
        ) as HTMLInputElement | null;
        if (v1Input) {
          v1Input.addEventListener("input", () => {
            const raw = v1Input.value.trim();
            bucket.value1 = raw === "" ? null : Number(raw);
            if (Number.isNaN(bucket.value1)) bucket.value1 = null;
            scheduleSaveVizState();
          });
          v1Input.addEventListener("change", () => {
            syncCardVisual(card); // ← пересчёт на blur/enter
          });
        }

        const v2Input = cardEl.querySelector(
          "[data-bucket-v2]",
        ) as HTMLInputElement | null;
        if (v2Input) {
          v2Input.addEventListener("input", () => {
            const raw = v2Input.value.trim();
            bucket.value2 = raw === "" ? null : Number(raw);
            if (Number.isNaN(bucket.value2)) bucket.value2 = null;
            scheduleSaveVizState();
          });
          v2Input.addEventListener("change", () => {
            syncCardVisual(card); // ← пересчёт на blur/enter
          });
        }
      });

    const showNameCheck = settingsContent.querySelector(
      "[data-buckets-show-name]",
    ) as HTMLInputElement | null;
    if (showNameCheck) {
      showNameCheck.addEventListener("change", () => {
        s.bucketsShowName = showNameCheck.checked;
        redrawActive(card);
        scheduleSaveVizState();
      });
    }
  }
}

function renderSlotContent(slot: DataSlot | null, slotIndex: 0 | 1): string {
  if (!slot)
    return `<p class="settings-dropzone-empty">Перетащите колонку или дважды нажмите на неё слева</p>`;
  return `
    <div class="dropped-column">
      <div class="dropped-column-header">
        <span class="dropped-column-name">${escapeHtml(slot.name)}</span>
        <button class="dropped-column-remove"
                data-remove-slot="${slotIndex}"
                title="Убрать">×</button>
      </div>
    </div>
  `;
}

function assignColumnOnDoubleClick(index: number) {
  if (!activeCardId || !settingsPanel.classList.contains("open")) return;

  const card = vizCards.find(({ id }) => id === activeCardId);
  const type = currentData?.columnTypes[index]?.type;
  if (!card || !type || card.settings.slots.some((slot) => slot?.columnIndex === index)) return;

  const zones = [...settingsContent.querySelectorAll<HTMLElement>("[data-dropzone]")];
  const selected = zones.find((zone) => zone.classList.contains("column-target"));
  const target = selected ?? zones.find((zone) => {
    const slot = Number(zone.dataset.dropzone) as 0 | 1;
    const expected = zone.dataset.expectedType;
    if (card.settings.slots[slot]) return false;
    if (expected === "categorical") return PIE_CATEGORIES.includes(type);
    if (expected === "calendar") return type === "date" || type === "datetime";
    return !expected || type === expected;
  });
  if (!target) return;

  const expected = target.dataset.expectedType;
  const compatible = expected === "categorical"
    ? PIE_CATEGORIES.includes(type)
    : expected === "calendar"
      ? type === "date" || type === "datetime"
      : !expected || type === expected;
  if (!compatible || !assignColumnToSlot(card, Number(target.dataset.dropzone) as 0 | 1, index)) {
    rejectColumnDrop(target);
  }
}

function rejectColumnDrop(zone: HTMLElement) {
  zone.classList.add("reject");
  setTimeout(() => zone.classList.remove("reject"), 400);
}

function setupDropzone(dropzone: HTMLElement, card: VizCard, slotIndex: 0 | 1) {
  dropzone.title = "Нажмите, чтобы выбрать поле для двойного щелчка по колонке слева";
  dropzone.addEventListener("click", () => {
    settingsContent.querySelector(".column-target")?.classList.remove("column-target");
    dropzone.classList.add("column-target");
  });

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    dropzone.classList.add("dragover");
  });

  dropzone.addEventListener("dragleave", (e) => {
    if (e.target === dropzone) dropzone.classList.remove("dragover");
  });

  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");

    const raw = e.dataTransfer?.getData("application/x-sift-column");
    if (!raw || !currentData || !currentData.columnTypes[Number(raw)]) return;
    if (!assignColumnToSlot(card, slotIndex, Number(raw))) rejectColumnDrop(dropzone);
  });
}

function assignColumnToSlot(card: VizCard, slotIndex: 0 | 1, idx: number) {
  const ct = currentData?.columnTypes[idx];
  if (!ct) return false;

  // ---- Проверка типа колонки под слот ----
  if (
    (card.vizId === "histogram" ||
      card.vizId === "histogram-buckets" ||
      card.vizId === "barchart" ||
      card.vizId === "barchart-buckets") &&
    slotIndex === 0 &&
    ct.type !== "numeric"
  ) {
    return false;
  }

  if (
    card.vizId === "histogram-grouped" ||
    card.vizId === "barchart-grouped" ||
    card.vizId === "boxplot-grouped"
  ) {
    if (slotIndex === 0 && ct.type !== "numeric") {
      return false;
    }
    if (
      slotIndex === 1 &&
      ct.type !== "string" &&
      ct.type !== "mixed" &&
      ct.type !== "boolean" &&
      ct.type !== "date" &&
      ct.type !== "datetime" &&
      ct.type !== "ordinal"
    ) {
      return false;
    }
  }

  const pie = pieMode(card.vizId);
  if (pie) {
    return assignPieColumn(card, pie, slotIndex, idx);
  }

  const business = businessMode(card.vizId);
  if (business && !isBusinessColumnCompatible(business, slotIndex, ct.type)) return false;

  // ---- Запрет дубликата ----
  const other = (slotIndex === 0 ? 1 : 0) as 0 | 1;
  if (card.settings.slots[other]?.columnIndex === idx) {
    return false;
  }

  card.settings.slots[slotIndex] = {
    columnIndex: idx,
    name: ct.name,
    legendText: ct.name,
  };

  renderSettingsContent(card.id);
  syncCardVisual(card);
  scheduleSaveVizState();
  return true;
}

// ============================================================
// СИНХРОНИЗАЦИЯ ВИЗУАЛИЗАЦИИ КАРТОЧКИ
// ============================================================

function syncCardVisual(card: VizCard, restart = false) {
  clearNativeCard(card.id);
  stopPieForCard(card.id);
  stopBusinessForCard(card.id);
  if (card.vizId === "legend") {
    renderLegendCardBody(card);
    return;
  }

  if (startNativeCard(card, restart)) return;
  const slot0 = card.settings.slots[0];
  const pie = pieMode(card.vizId);
  if (pie) {
    runPieForCard(card, pie);
    return;
  }

  const business = businessMode(card.vizId);
  if (business) {
    runBusinessForCard(card, business);
    return;
  }

  // Оба одиночных боксплота (вертикальный и горизонтальный) используют
  // один и тот же run — отличается только ориентация при отрисовке.
  const isSingleBoxPlot =
    card.vizId === "boxplot" || card.vizId === "boxplot-horizontal";

  if (isSingleBoxPlot && slot0 && currentData) {
    stopHistogramForCard(card.id);
    stopBarChartForCard(card.id);
    stopBucketedHistogramForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopGroupedHistogramForCard(card.id);
    stopGroupedBarChartForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runBoxPlotForCard(card);
    return;
  }

  if (
    card.vizId === "boxplot-grouped" &&
    slot0 &&
    card.settings.slots[1] &&
    currentData
  ) {
    stopHistogramForCard(card.id);
    stopBarChartForCard(card.id);
    stopBucketedHistogramForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopGroupedHistogramForCard(card.id);
    stopGroupedBarChartForCard(card.id);
    stopBoxPlotForCard(card.id);
    runGroupedBoxPlotForCard(card);
    return;
  }

  if (card.vizId === "histogram" && slot0 && currentData) {
    stopBarChartForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runHistogramForCard(card);
    return;
  }
  if (card.vizId === "histogram-buckets" && currentData) {
    stopBarChartForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runBucketedHistogramForCard(card);
    return;
  }

  if (card.vizId === "histogram-grouped" && currentData) {
    stopBarChartForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopBucketedHistogramForCard(card.id);
    stopGroupedBarChartForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runGroupedHistogramForCard(card);
    return;
  }

  if (card.vizId === "barchart-grouped" && currentData) {
    stopHistogramForCard(card.id);
    stopBarChartForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopBucketedHistogramForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runGroupedBarChartForCard(card);
    return;
  }
  if (card.vizId === "barchart" && slot0 && currentData) {
    stopHistogramForCard(card.id);
    stopBucketedBarChartForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runBarChartForCard(card);
    return;
  }

  if (card.vizId === "barchart-buckets" && currentData) {
    stopHistogramForCard(card.id);
    stopBoxPlotForCard(card.id);
    stopGroupedBoxPlotForCard(card.id);
    runBucketedBarChartForCard(card);
    return;
  }

  stopHistogramForCard(card.id);
  stopBarChartForCard(card.id);
  stopBucketedBarChartForCard(card.id);
  stopBoxPlotForCard(card.id);
  stopGroupedBoxPlotForCard(card.id);
  refreshCardBody(card);
}

function isPieSlotCompatible(mode: PieMode, slot: 0 | 1, type: string) {
  return mode === "sum" && slot === 1 ? type === "numeric" : PIE_CATEGORIES.includes(type);
}

function pieColumnSelect(card: VizCard, mode: PieMode, slot: 0 | 1) {
  const current = card.settings.slots[slot]?.columnIndex;
  const other = card.settings.slots[1 - slot]?.columnIndex;
  const options = currentData?.columnTypes.map(({ name, type }, index) => {
    if (index === other || !isPieSlotCompatible(mode, slot, type)) return "";
    return `<option value="${index}" ${current === index ? "selected" : ""}>${escapeHtml(name)}</option>`;
  }).join("") ?? "";
  const label = slot === 0 ? "Выбрать столбец категорий"
    : mode === "sum" ? "Выбрать столбец суммы" : "Выбрать столбец группировки";
  return `<select class="settings-select" data-pie-column="${slot}" aria-label="${label}">
    <option value="" disabled ${current === undefined ? "selected" : ""}>Выбрать столбец…</option>
    ${options}
  </select>`;
}

function assignPieColumn(card: VizCard, mode: PieMode, slot: 0 | 1, index: number) {
  const column = currentData?.columnTypes[index];
  const other = card.settings.slots[1 - slot];
  if (!column || other?.columnIndex === index || !isPieSlotCompatible(mode, slot, column.type)) return false;
  if (slot === 1 && card.settings.slots[1]?.columnIndex !== index) pieSettings(card).groups = ["", ""];
  card.settings.slots[slot] = { columnIndex: index, name: column.name, legendText: column.name };
  syncCardVisual(card);
  renderSettingsContent(card.id);
  scheduleSaveVizState();
  return true;
}

function pieSettings(card: VizCard) {
  return card.settings.pie ??= { topN: 6, labels: "percent", groups: ["", ""] };
}

function pieParamsHtml(card: VizCard, mode: PieMode) {
  const { topN, labels } = pieSettings(card);
  const options = [
    ["percent", "Проценты"], ["value", "Значения"], ["none", "Скрыть"],
  ];
  return `
    <div class="settings-block">
      <h5 class="settings-block-title">Параметры</h5>
      <label class="settings-field">Категорий отдельно
        <input class="settings-input" data-pie-top type="number" min="1" max="12" value="${topN}" />
      </label>
      <p class="settings-hint">Оставшиеся категории объединяются в один сектор.</p>
      <label class="settings-field">Подписи секторов
        <select class="settings-select" data-pie-label>
          ${options.map(([key, label]) => `<option value="${key}" ${labels === key ? "selected" : ""}>${label}</option>`).join("")}
        </select>
      </label>
      <label class="settings-field">Знаков после запятой
        <input class="settings-input" data-pie-precision type="number" min="0" max="5" value="${card.settings.precision}" />
      </label>
      ${mode === "compare" ? [0, 1].map((i) => `
        <label class="settings-field">Группа ${i + 1}
          <select class="settings-select" data-pie-group="${i}"></select>
        </label>`).join("") : ""}
    </div>`;
}

function selectedPieGroups(card: VizCard, available: string[]) {
  const [first, second] = pieSettings(card).groups;
  const firstGroup = available.includes(first)
    ? first : available.find((group) => group !== second);
  const secondGroup = available.includes(second) && second !== firstGroup
    ? second : available.find((group) => group !== firstGroup);
  return [firstGroup, secondGroup].filter((group): group is string => group !== undefined);
}

function updatePieGroupOptions(card: VizCard) {
  const groups = pieRuns.get(card.id)?.groups ?? [];
  const selected = selectedPieGroups(card, groups);
  settingsContent.querySelectorAll<HTMLSelectElement>("[data-pie-group]").forEach((select, index) => {
    select.replaceChildren();
    select.disabled = groups.length < 2;
    if (groups.length === 0) select.add(new Option("Выберите столбец группировки", ""));
    for (const group of groups) {
      const option = new Option(group, group);
      option.disabled = group === selected[1 - index];
      select.add(option);
    }
    if (selected[index] !== undefined) select.value = selected[index];
    else if (groups.length === 1) select.selectedIndex = -1;
  });
}

function bindPieSettings(card: VizCard, mode: PieMode) {
  const settings = pieSettings(card);
  settingsContent.querySelectorAll<HTMLSelectElement>("[data-pie-column]").forEach((select) => {
    select.addEventListener("change", () => {
      const slot = Number(select.dataset.pieColumn) as 0 | 1;
      assignPieColumn(card, mode, slot, Number(select.value));
    });
  });
  const commit = () => {
    redrawActive(card);
    scheduleSaveVizState();
  };
  const top = settingsContent.querySelector<HTMLInputElement>("[data-pie-top]")!;
  top.addEventListener("change", () => {
    settings.topN = Math.min(12, Math.max(1, Math.round(top.valueAsNumber || 6)));
    top.value = String(settings.topN);
    commit();
  });
  const precision = settingsContent.querySelector<HTMLInputElement>("[data-pie-precision]")!;
  precision.addEventListener("change", () => {
    card.settings.precision = Math.min(5, Math.max(0, Math.round(precision.valueAsNumber || 0)));
    precision.value = String(card.settings.precision);
    commit();
  });
  const labels = settingsContent.querySelector<HTMLSelectElement>("[data-pie-label]")!;
  labels.addEventListener("change", () => {
    settings.labels = labels.value as PieLabels;
    commit();
  });
  updatePieGroupOptions(card);
  settingsContent.querySelectorAll<HTMLSelectElement>("[data-pie-group]").forEach((select, index) => {
    select.addEventListener("change", () => {
      const available = pieRuns.get(card.id)?.groups ?? [];
      const [first, second] = selectedPieGroups(card, available);
      settings.groups = [first ?? "", second ?? ""];
      settings.groups[index as 0 | 1] = select.value;
      updatePieGroupOptions(card);
      commit();
    });
  });
}

function showPiePrompt(card: VizCard) {
  const body = document.getElementById(card.id)?.querySelector(".viz-card-body");
  if (body) body.innerHTML = '<p class="sift-pie-status">Добавьте столбцы в разделе «Данные».</p>';
}

function stopPieForCard(id: string) {
  const run = pieRuns.get(id);
  if (!run) return;
  run.stop();
  pieRuns.delete(id);
  unregisterProgressRun(id);
}

function runPieForCard(card: VizCard, mode: PieMode) {
  const rows = currentData?.rows;
  const [category, second] = card.settings.slots;
  const body = document.getElementById(card.id)?.querySelector<HTMLElement>(".viz-card-body");
  if (!body) return;
  if (!rows || !category || (mode !== "count" && !second)) {
    showPiePrompt(card);
    if (card.id === activeCardId) updatePieGroupOptions(card);
    return;
  }

  const content = document.createElement("div");
  content.className = "sift-pie-content";
  const plot = document.createElement("div");
  const status = document.createElement("p");
  content.append(plot);
  body.replaceChildren(content);
  const renderer = new PieChartRenderer(plot);
  const data: PieData = { groups: new Map(), skipped: 0 };
  const format = new Intl.NumberFormat("ru-RU");
  let processed = 0;
  let frame = 0;
  let series: ReturnType<typeof pieSeries> = [];
  let settingsKey = "";
  const redraw = () => {
    if (processed < rows.length) return;
    const settings = pieSettings(card);
    const groups = mode === "compare" ? selectedPieGroups(card, run.groups) : [""];
    const key = JSON.stringify([settings.topN, groups]);
    if (key !== settingsKey) {
      series = pieSeries(data, groups, settings.topN);
      settingsKey = key;
    }
    renderer.draw(series, {
      hole: mode === "sum", labels: settings.labels,
      showLegend: card.settings.showLegend, precision: card.settings.precision,
    });
    const message = mode === "compare" && groups.length < 2 ? "Для сравнения нужны две группы." : "";
    const skipped = data.skipped ? `Пропущено строк: ${format.format(data.skipped)}.` : "";
    status.textContent = [message, skipped].filter(Boolean).join(" ");
  };
  const observer = new ResizeObserver(redraw);
  const run = {
    groups: [] as string[],
    redraw,
    stop() {
      cancelAnimationFrame(frame);
      observer.disconnect();
    },
  };
  const step = () => {
    const end = Math.min(processed + 10_000, rows.length);
    accumulatePie(data, rows, processed, end, mode, category.columnIndex, second?.columnIndex ?? -1);
    processed = end;
    updateProgressRun(card.id, processed);
    if (processed < rows.length) {
      frame = requestAnimationFrame(step);
      return;
    }
    if (mode === "compare") {
      run.groups = pieGroupNames(data);
      if (card.id === activeCardId) updatePieGroupOptions(card);
    }
    redraw();
    finishProgressRun(card.id);
  };
  pieRuns.set(card.id, run);
  registerProgressRun(card.id, rows.length, status);
  if (card.id === activeCardId) updatePieGroupOptions(card);
  observer.observe(body);
  frame = requestAnimationFrame(step);
}

function businessSettings(card: VizCard) {
  return card.settings.business ??= {
    aggregation: "sum", period: "month", limit: 10, ascending: false, pointLimit: 10_000,
  };
}

function isBusinessColumnCompatible(mode: BusinessMode, slot: 0 | 1, type: string) {
  if (slot === 1 || mode === "scatter") return type === "numeric";
  return mode === "trend" ? type === "date" || type === "datetime" : PIE_CATEGORIES.includes(type);
}

function businessSlotsHtml(card: VizCard, mode: BusinessMode) {
  const first = mode === "trend" ? ["Дата или время", "calendar"]
    : isRankingMode(mode) ? ["Категории", "categorical"] : ["Ось X", "numeric"];
  const second = mode === "scatter" ? ["Ось Y", "numeric"] : ["Показатель", "numeric"];
  const fields = mode !== "scatter" && businessSettings(card).aggregation === "count"
    ? [first] : [first, second];
  return fields.map(([label, type], index) => `
    <div class="settings-slot">
      <label class="settings-label">${label}</label>
      <div class="settings-dropzone" data-dropzone="${index}" data-expected-type="${type}">
        ${renderSlotContent(card.settings.slots[index], index as 0 | 1)}
      </div>
    </div>`).join("");
}

function businessParamsHtml(card: VizCard, mode: BusinessMode) {
  const s = businessSettings(card);
  const select = (label: string, key: string, selected: string, values: [string, string][]) => `
    <label class="settings-field">${label}
      <select class="settings-select" data-business="${key}">
        ${values.map(([value, text]) => `<option value="${value}" ${selected === value ? "selected" : ""}>${text}</option>`).join("")}
      </select>
    </label>`;

  return `
    <div class="settings-block">
      <h5 class="settings-block-title">Параметры</h5>
      ${mode !== "scatter" ? select("Расчёт", "aggregation", s.aggregation, [
        ["sum", "Сумма"], ["average", "Среднее"], ["count", "Количество строк"],
      ]) : ""}
      ${mode === "trend" ? select("Период", "period", s.period, [
        ["day", "День"], ["week", "Неделя с понедельника"], ["month", "Месяц"],
      ]) : ""}
      ${isRankingMode(mode) ? `
        ${select("Порядок", "order", s.ascending ? "ascending" : "descending", [
          ["descending", "От большего к меньшему"], ["ascending", "От меньшего к большему"],
        ])}
        <label class="settings-field">Категорий в рейтинге
          <input class="settings-input" data-business="limit" type="number" min="1" max="30" value="${s.limit}" />
        </label>` : ""}
      ${mode === "scatter" ? select("Максимум точек", "points", String(s.pointLimit), [
        ["1000", "1 000"], ["5000", "5 000"], ["10000", "10 000"], ["20000", "20 000"],
      ]) : ""}
      <label class="settings-field">Знаков после запятой
        <input class="settings-input" data-business="precision" type="number" min="0" max="5" value="${card.settings.precision}" />
      </label>
      ${mode === "ranking" ? "" : `
        <label class="settings-checkbox">
          <input type="checkbox" data-setting="showGrid" ${card.settings.showGrid ? "checked" : ""} />
          <span>Показывать сетку</span>
        </label>`}
    </div>`;
}

function businessMetric(card: VizCard) {
  const aggregation = businessSettings(card).aggregation;
  const column = card.settings.slots[1]?.name;
  if (aggregation === "count") return "Количество строк";
  const operation = aggregation === "average" ? "Среднее" : "Сумма";
  return column ? `${operation} · ${column}` : operation;
}

function businessAxisNames(card: VizCard, mode: BusinessMode): [string, string] {
  const [first, second] = card.settings.slots;
  if (mode === "trend") return [first?.name ?? "Период", businessMetric(card)];
  if (mode === "ranking") return [businessMetric(card), first?.name ?? "Категории"];
  if (mode === "ranking-columns") return [first?.name ?? "Категории", businessMetric(card)];
  return [first?.name ?? "Ось X", second?.name ?? "Ось Y"];
}

function businessAxisFields(card: VizCard, mode: BusinessMode) {
  const s = businessSettings(card);
  const [x, y] = businessAxisNames(card, mode);
  return ([
    ["axisX", "Подпись оси X", x],
    ["axisY", "Подпись оси Y", y],
  ] as const).map(([key, label, fallback]) => `
    <label class="settings-field">${label}
      <input class="settings-input" data-business="${key}" type="text" maxlength="100"
             value="${escapeHtml(s[key] ?? "")}" placeholder="${escapeHtml(fallback)}"
             ${card.settings.showAxisLabels ? "" : "disabled"} />
    </label>`).join("");
}

function bindBusinessSettings(card: VizCard, mode: BusinessMode) {
  const s = businessSettings(card);
  settingsContent.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-business]").forEach((input) => {
    const axis = input.dataset.business;
    if (axis === "axisX" || axis === "axisY") {
      input.addEventListener("input", () => {
        s[axis] = input.value;
        redrawActive(card);
        scheduleSaveVizState();
      });
      return;
    }
    input.addEventListener("change", () => {
      const key = input.dataset.business;
      switch (key) {
        case "aggregation":
          s.aggregation = input.value as Aggregation;
          renderSettingsContent(card.id);
          break;
        case "period":
          s.period = input.value as Period;
          break;
        case "order":
          s.ascending = input.value === "ascending";
          break;
        case "limit":
          s.limit = Math.max(1, Math.min(30, Math.round(Number(input.value)) || 10));
          input.value = String(s.limit);
          break;
        case "points":
          s.pointLimit = Number(input.value);
          break;
        case "precision":
          card.settings.precision = Math.max(0, Math.min(5, Math.round(Number(input.value)) || 0));
          input.value = String(card.settings.precision);
          break;
      }
      if (key === "aggregation" || key === "period" || (mode === "scatter" && key === "points")) {
        syncCardVisual(card);
      } else {
        redrawActive(card);
      }
      scheduleSaveVizState();
    });
  });
}

function showBusinessPrompt(card: VizCard) {
  const body = document.getElementById(card.id)?.querySelector(".viz-card-body");
  if (body) body.innerHTML = '<p class="sift-pie-status">Добавьте столбцы в разделе «Данные».</p>';
}

function stopBusinessForCard(id: string) {
  const run = businessRuns.get(id);
  if (!run) return;
  run.stop();
  businessRuns.delete(id);
  unregisterProgressRun(id);
}

function runBusinessForCard(card: VizCard, mode: BusinessMode) {
  const rows = currentData?.rows;
  const [first, second] = card.settings.slots;
  const settings = businessSettings(card);
  const body = document.getElementById(card.id)?.querySelector<HTMLElement>(".viz-card-body");
  if (!body) return;
  if (!rows || !first || (!second && (mode === "scatter" || settings.aggregation !== "count"))) {
    showBusinessPrompt(card);
    return;
  }

  const content = document.createElement("div");
  content.className = `business-chart business-chart-${mode}`;
  body.replaceChildren(content);
  const details = document.createElement("div");
  const renderer = new BusinessChartRenderer(content, mode, details);
  const data = new BusinessData();
  const metric = mode === "scatter" ? "Строки данных" : businessMetric(card);

  let processed = 0;
  let frame = 0;
  let lastDraw = -Infinity;
  const redraw = () => {
    const [x, y] = businessAxisNames(card, mode);
    renderer.draw(data, mode, settings, {
      axes: [settings.axisX?.trim() || x, settings.axisY?.trim() || y],
      metric,
      precision: card.settings.precision,
      showGrid: card.settings.showGrid,
      showLegend: card.settings.showLegend,
      showAxisLabels: card.settings.showAxisLabels,
    });
  };
  const observer = new ResizeObserver(redraw);
  businessRuns.set(card.id, {
    redraw,
    stop() {
      observer.disconnect();
      cancelAnimationFrame(frame);
    },
  });
  registerProgressRun(card.id, rows.length, details);
  observer.observe(body);
  const step = (now: number) => {
    const deadline = performance.now() + 6;
    do {
      const end = Math.min(processed + 256, rows.length);
      for (; processed < end; processed++) {
        const row = rows[processed];
        data.add(mode, settings, row[first.columnIndex], second ? row[second.columnIndex] : undefined);
      }
    } while (processed < rows.length && performance.now() < deadline);
    updateProgressRun(card.id, processed);
    if (processed === rows.length || now - lastDraw >= 120) {
      lastDraw = now;
      redraw();
    }
    if (processed < rows.length) frame = requestAnimationFrame(step);
    else finishProgressRun(card.id);
  };
  frame = requestAnimationFrame(step);
}

const compactBinBoundary = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumSignificantDigits: 3 });


function nativeBoxState(group: NonNullable<NativeSnapshot["extra"]>["groups"][number]): BoxPlotChunkResult | null {
  const [, , count, total, min, max, , sample] = group;
  if (count < 5 || !sample.length) return null;
  const sorted = [...sample].sort((a, b) => a - b);
  const quantile = (p: number) => {
    const index = (sorted.length - 1) * p;
    const low = sorted[Math.floor(index)];
    return low * (1 - index % 1) + sorted[Math.ceil(index)] * (index % 1);
  };
  const q1 = quantile(0.25), median = quantile(0.5), q3 = quantile(0.75);
  const iqr = q3 - q1;
  const lowerFence = q1 - 1.5 * iqr, upperFence = q3 + 1.5 * iqr;
  const lowerOutliers = sorted.filter(value => value < lowerFence);
  const upperOutliers = sorted.filter(value => value > upperFence);
  return { processed: count, total: count, count, done: true, q1, median, q3, iqr, min, max,
    mean: total === null ? 0 : total / count, lowerFence, upperFence,
    lowerOutliers, upperOutliers, lowerOutlierCount: lowerOutliers.length, upperOutlierCount: upperOutliers.length };
}

function nativeExtraDrawer(card: VizCard, spec: NonNullable<ChartRequest["extra"]>, content: HTMLElement, details: HTMLElement) {
  const settings = card.settings;
  const kind = spec.kind;
  const [x, y] = settings.slots;
  const mode = businessMode(card.vizId);
  const pie = pieMode(card.vizId);
  const pieRenderer = pie ? new PieChartRenderer(content) : undefined;
  const ranking = mode && isRankingMode(mode) ? new BusinessChartRenderer(content, mode, details) : undefined;
  if (ranking) content.classList.add("business-chart");
  if (pie) content.classList.add("sift-pie-content");
  let pieGroups: string[] = [];
  if (pie === "compare") {
    pieRuns.set(card.id, { groups: pieGroups, redraw: () => {}, stop: () => {} });
  }
  const canvas = document.createElement("canvas");
  const horizontal = card.vizId.startsWith("barchart");
  const rangeBar = kind === "buckets" && horizontal ? new BarChartRenderer(canvas) : undefined;
  const rangeHistogram = kind === "buckets" && !horizontal ? new HistogramRenderer(canvas) : undefined;
  const grouped = kind === "grouped" ? (horizontal
    ? new GroupedBarChartRenderer(canvas) : new GroupedHistogramRenderer(canvas)) : undefined;
  const box = kind === "box" && !y ? new BoxPlotRenderer(canvas) : undefined;
  const groupedBox = kind === "box" && y ? new GroupedBoxPlotRenderer(canvas) : undefined;
  if (rangeBar || rangeHistogram || grouped || box || groupedBox) content.append(canvas);
  const format = new Intl.NumberFormat("ru-RU");
  let boxSnapshot: NativeSnapshot | undefined;
  let boxStates: (BoxPlotChunkResult | null)[] = [];
  return (snapshot: NativeSnapshot) => {
    const aggregate = snapshot.extra;
    if (!aggregate) return "";
    const groups = aggregate.groups;
    const valid = groups.reduce((count, group) => count + group[2], 0);
    const skipped = aggregate.missing + snapshot.invalidWidth;
    const note = (aggregate.omitted ? " · Сверх лимита категорий: " + format.format(aggregate.omitted) : "")
      + (skipped ? " · Пропущено " + format.format(skipped) : "");
    if (pie && pieRenderer) {
      const data: PieData = { groups: new Map(), skipped };
      for (const [name, category, , value] of groups) {
        if (value === null) continue;
        let categories = data.groups.get(name);
        if (!categories) data.groups.set(name, categories = new Map());
        categories.set(category, value);
      }
      const config = pieSettings(card);
      if (pie === "compare") {
        const names = pieGroupNames(data);
        if (names.length !== pieGroups.length || names.some((name, i) => name !== pieGroups[i])) {
          pieGroups.splice(0, pieGroups.length, ...names);
          if (card.id === activeCardId) updatePieGroupOptions(card);
        }
      }
      const selected = pie === "compare" ? selectedPieGroups(card, pieGroups) : [""];
      pieRenderer.draw(pieSeries(data, selected, config.topN), {
        hole: pie === "sum", labels: config.labels, showLegend: settings.showLegend, precision: settings.precision,
      });
      return note + (pie === "compare" && selected.length < 2 ? " · Для сравнения нужны две группы" : "");
    }
    if (ranking && mode) {
      const data = new BusinessData();
      data.valid = valid; data.skipped = skipped;
      for (const [, name, count, total] of groups) if (total !== null) data.groups.set(name, { total, count });
      const bs = businessSettings(card);
      const axes = businessAxisNames(card, mode);
      ranking.draw(data, mode, bs, { axes: [bs.axisX?.trim() || axes[0], bs.axisY?.trim() || axes[1]],
        metric: businessMetric(card), precision: settings.precision, showGrid: settings.showGrid,
        showLegend: settings.showLegend, showAxisLabels: settings.showAxisLabels });
      return note;
    }
    if (kind === "summary") {
      const group = groups[0];
      if (!group) { content.textContent = "Нет числовых значений"; return note; }
      const [, , count, total, min, max] = group;
      const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: settings.precision });
      const items = [["Числовых значений", format.format(count)], ["Минимум", decimal.format(min)],
        ["Максимум", decimal.format(max)], ["Среднее", total === null ? "—" : decimal.format(total / count)]];
      content.replaceChildren();
      const list = document.createElement("dl");
      list.className = "native-summary";
      for (const [label, value] of items) {
        const term = document.createElement("dt"), metric = document.createElement("dd");
        term.textContent = label; metric.textContent = value;
        list.append(term, metric);
      }
      content.append(list);
      return note;
    }
    const opts = {
      showGrid: settings.showGrid, showAxisLabels: settings.showAxisLabels, precision: settings.precision, showProgress: false,
      legendText: settings.showLegend ? settings.legendText.trim() || x?.name : undefined,
    };
    const a = settings.showAxisLabels ? x?.legendText.trim() || x?.name || "" : "";
    const b = settings.showAxisLabels ? settings.yLabelOverride.trim() : "";
    const w = content.clientWidth, h = content.clientHeight;
    if (rangeBar || rangeHistogram || grouped) {
      const labels = settings.buckets.map(bucket => getBucketLabel(bucket, settings.bucketsShowName));
      const other = settings.buckets.findIndex(bucket => bucket.operator === "other");
      const outside = groups.reduce((count, group) => count + (group[6][labels.length] ?? 0), 0);
      const values = (group: typeof groups[number] | undefined, i: number) =>
        group?.[6][i === other ? labels.length : i] ?? 0;
      const totals = labels.map((_, i) => values(groups[0], i));
      if (rangeBar) {
        rangeBar.resize(w, h);
        rangeBar.draw({ categories: labels.map((label, i) => ({ label, value: totals[i] })), metricLabel: "Частота" },
          { ...opts, xLabel: b, yLabel: a, showProgress: false, preserveOrder: true });
      }
      if (rangeHistogram) {
        rangeHistogram.resize(w, h);
        rangeHistogram.draw({ bins: labels.length, counts: totals, min: 0, max: labels.length,
          processed: snapshot.rows, total: snapshot.rows, underflow: 0, overflow: 0, done: snapshot.done },
          { ...opts, xLabel: a, yLabel: b, binLabels: labels, showProgress: false });
      }
      if (grouped) {
        const sorted = [...groups].sort((left, right) => right[2] - left[2]);
        const ordinal = y && currentData?.columnTypes[y.columnIndex]?.type === "ordinal"
          ? orderOrdinalValues(sorted.map(group => group[1])) : undefined;
        if (ordinal) sorted.sort((left, right) => ordinal.indexOf(left[1]) - ordinal.indexOf(right[1]));
        const selected = settings.topN > 0 ? sorted.slice(0, settings.topN) : sorted;
        grouped.resize(w, h);
        grouped.draw({ counts: labels.flatMap((_, i) => selected.map(group => values(group, i))),
          numBuckets: labels.length, numCategories: selected.length, outOfBuckets: other < 0 ? outside : 0,
          processed: snapshot.rows, total: snapshot.rows, done: snapshot.done },
          { ...opts, xLabel: horizontal ? b : a, yLabel: horizontal ? a : b,
            renderMode: settings.renderMode, showLegend: settings.showLegend, binLabels: labels,
            seriesNames: selected.map(group => group[1]) });
      }
      return note + (outside && other < 0 ? " · Вне диапазонов " + format.format(outside) : "");
    }
    if (box || groupedBox) {
      const selected = [...groups].filter(group => group[2] >= 5).sort((l, r) => r[2] - l[2]).slice(0, 24);
      if (boxSnapshot !== snapshot) {
        boxStates = selected.map(nativeBoxState);
        boxSnapshot = snapshot;
      }
      const bo = { ...opts, scaleMode: settings.scaleMode, showMean: settings.showMean,
        showRawPoints: settings.showRawPoints, notch: settings.notch };
      if (box) {
        const orientation = card.vizId === "boxplot-horizontal" ? "horizontal" : "vertical";
        box.resize(w, h);
        box.draw(boxStates[0] ?? null, { ...bo, orientation, xLabel: orientation === "horizontal" ? a : b,
          yLabel: orientation === "horizontal" ? b : a, rawData: new Float64Array(selected[0]?.[7] ?? []) });
      }
      if (groupedBox) {
        groupedBox.resize(w, h);
        groupedBox.draw(boxStates, { ...bo, categoryNames: selected.map(group => group[1]),
          hiddenGroupCount: groups.filter(group => group[2] >= 5).length - selected.length,
          xLabel: b, yLabel: a, showLegend: settings.showLegend,
          rawDataByGroup: selected.map(group => new Float64Array(group[7])) });
      }
      if (!selected.length) return note + " · Нужно не менее 5 значений на группу";
      if (selected.some(group => group[2] > group[7].length)) return note + " · Квартили и выбросы по выборке";
    }
    return note;
  };
}

function startNativeCard(card: VizCard, restart: boolean): boolean {
  if (!nativePreview) return false;
  const id = nativePreview.id;
  const [x, y] = card.settings.slots;
  const mode = businessMode(card.vizId);
  const histogram = card.vizId === "histogram";
  const bars = card.vizId === "barchart";
  const body = document.getElementById(card.id)?.querySelector<HTMLElement>(".viz-card-body");
  if (!body) return true;
  const settings = card.settings;
  const pie = pieMode(card.vizId);
  const grouped = card.vizId === "histogram-grouped" || card.vizId === "barchart-grouped";
  const ranges = grouped || card.vizId.endsWith("-buckets");
  const box = card.vizId.startsWith("boxplot");
  const ranking = mode && isRankingMode(mode);
  const secondRequired = grouped || card.vizId === "boxplot-grouped" || mode === "scatter"
    || (pie && pie !== "count") || ((mode === "trend" || ranking) && businessSettings(card).aggregation !== "count");
  if (!x || (secondRequired && !y)) {
    body.innerHTML = buildVizSVG(card);
    return true;
  }
  const args: ChartRequest = {
    hist: -1, min: 0, max: 1, bins: 20, date: -1, sum: -1, period: "month", scatterX: -1, scatterY: -1,
  };
  if (histogram || bars) {
    const [min, max] = nativeRange(card);
    args.hist = x.columnIndex; args.min = min; args.max = max; args.bins = settings.bins;
  } else if (mode === "trend") {
    const options = businessSettings(card);
    args.date = x.columnIndex; args.period = options.period;
    args.sum = options.aggregation === "count" ? -1 : y!.columnIndex;
  } else if (mode === "scatter") {
    args.scatterX = x.columnIndex; args.scatterY = y!.columnIndex;
  } else {
    const kind = grouped ? "grouped" : ranges ? "buckets" : box ? "box"
      : pie === "compare" ? "pie-compare" : pie === "sum" ? "pie-sum"
      : pie === "count" ? "pie-count" : ranking ? "ranking" : "summary";
    const second = (pie === "count" || (ranking && businessSettings(card).aggregation === "count"))
      ? -1 : y?.columnIndex ?? -1;
    args.extra = { kind, first: x.columnIndex, second };
    if (ranges) {
      const specs: [number, number, number][] = settings.buckets.map(bucket =>
        [bucket.value1 === null || (bucket.operator === "range" && bucket.value2 === null)
          ? -1 : opToCode(bucket.operator), bucket.value1 ?? 0, bucket.value2 ?? 0]);
      if (!settings.buckets.some(bucket => bucket.operator === "other" ||
        (bucket.value1 !== null && (bucket.operator !== "range" || bucket.value2 !== null)))) {
        body.textContent = "Задайте хотя бы один диапазон в настройках карточки.";
        return true;
      }
      args.extra.ranges = specs;
    }
  }

  const details = document.createElement("div");
  const info = document.createElement("p");
  info.className = "native-card-status";
  info.textContent = "Ожидает расчёта…";
  details.append(info);
  const content = document.createElement("div");
  content.className = "native-card-plot" + (mode === "trend" || mode === "scatter" ? " business-chart" : "");
  body.replaceChildren(content);
  registerProgressRun(card.id, nativePreview.fileBytes, details);
  let latest: NativeSnapshot | undefined;
  let histogramRenderer: HistogramRenderer | undefined;
  let barRenderer: BarChartRenderer | undefined;
  let businessRenderer: BusinessChartRenderer | undefined;
  const drawExtra = args.extra ? nativeExtraDrawer(card, args.extra, content, details) : undefined;
  if (histogram || bars) {
    const canvas = document.createElement("canvas");
    content.append(canvas);
    if (histogram) {
      histogramRenderer = new HistogramRenderer(canvas);
    } else {
      const renderer = new BarChartRenderer(canvas);
      barRenderer = renderer;
      canvas.addEventListener("mousemove", event => {
        const rect = canvas.getBoundingClientRect();
        const hit = renderer.hitTest(event.clientX - rect.left, event.clientY - rect.top);
        canvas.title = hit ? `${hit.label} · ${hit.value.toLocaleString("ru-RU")} строк` : "";
      });
    }
  } else if (mode === "trend" || mode === "scatter") {
    businessRenderer = new BusinessChartRenderer(content, mode, details);
  }
  const redraw = () => {
    if (!latest || !content.clientWidth || !content.clientHeight) return;
    if (drawExtra) {
      const note = drawExtra(latest);
      info.textContent = nativeCardProgress(latest) + note;
      return;
    }
    const h = latest.histogram;
    if (h && (histogramRenderer || barRenderer)) {
      const opts = { xLabel: x.legendText.trim() || x.name, yLabel: settings.yLabelOverride.trim() || "Частота",
        legendText: settings.showLegend ? settings.legendText.trim() || x.name : undefined,
        precision: settings.precision, showGrid: settings.showGrid, showAxisLabels: settings.showAxisLabels };
      if (histogramRenderer) {
        histogramRenderer.resize(content.clientWidth, content.clientHeight);
        histogramRenderer.draw({ bins: h.counts.length, counts: h.counts, min: h.min, max: h.max,
          processed: latest.rows, total: latest.done ? latest.rows : 0, underflow: h.below, overflow: h.above, done: latest.done },
          { ...opts, showProgress: false });
      } else if (barRenderer) {
        const width = (h.max - h.min) / h.counts.length;
        barRenderer.resize(content.clientWidth, content.clientHeight);
        const boundary = new Intl.NumberFormat("ru-RU", {
          minimumFractionDigits: settings.precision, maximumFractionDigits: settings.precision,
        });
        const categories = h.counts.map((value, i) => {
          const lo = h.min + width * i;
          const hi = i === h.counts.length - 1 ? h.max : h.min + width * (i + 1);
          const shortLo = compactBinBoundary.format(lo);
          const shortHi = compactBinBoundary.format(hi);
          const suffix = compactBinBoundary.formatToParts(hi).find(part => part.type === "compact")?.value;
          const start = suffix && shortLo.endsWith(suffix)
            ? shortLo.slice(0, -suffix.length).trimEnd()
            : shortLo;
          return {
            label: `${boundary.format(lo)} – ${boundary.format(hi)}`,
            shortLabel: shortLo !== shortHi ? `${start}–${shortHi}` : undefined,
            value,
          };
        });
        barRenderer.draw({ categories, metricLabel: "Частота" }, {
          ...opts,
          xLabel: settings.showAxisLabels ? opts.yLabel : "",
          yLabel: settings.showAxisLabels ? opts.xLabel : "",
          preserveOrder: true,
          showProgress: false,
        });
      }
      return;
    }
    if (!businessRenderer || (mode !== "trend" && mode !== "scatter")) return;
    const data = new BusinessData();
    if (latest.trend) {
      data.skipped = latest.trend.missing + latest.invalidWidth;
      for (const [day, total, count] of latest.trend.points) {
        data.groups.set(day * 86_400_000, { total, count });
        data.valid += count;
      }
    }
    if (latest.scatter) {
      data.valid = latest.scatter.valid;
      data.skipped = latest.scatter.missing + latest.invalidWidth;
      const { domain } = latest.scatter;
      if (domain.length === 4) [data.minX, data.maxX, data.minY, data.maxY] = domain;
      for (const [px, py] of latest.scatter.points) data.points.push({ x: px, y: py });
    }
    const bs = businessSettings(card);
    const axes = businessAxisNames(card, mode);
    businessRenderer.draw(data, mode, bs, {
      axes: [bs.axisX?.trim() || axes[0], bs.axisY?.trim() || axes[1]],
      metric: mode === "scatter" ? "Выборка пар" : businessMetric(card),
      precision: settings.precision, showGrid: settings.showGrid,
      showLegend: settings.showLegend, showAxisLabels: settings.showAxisLabels,
    });
  };
  const observer = new ResizeObserver(redraw);
  observer.observe(content);
  nativeRedraw.set(card.id, { redraw, stop: () => observer.disconnect() });
  scheduleNative(card.id, id, args, message => {
    if (message.type === "snapshot") {
      latest = message;
      updateProgressRun(card.id, message.bytes, message.fileBytes);
      const run = progressRuns.get(card.id);
      if (run && message.elapsedMs !== undefined) run.startedAt = performance.now() - message.elapsedMs;
      if (message.done) finishProgressRun(card.id);
      info.textContent = nativeCardProgress(message)
        + (message.histogram ? " · Вне диапазона " + (message.histogram.above + message.histogram.below).toLocaleString("ru-RU")
          + " · Без числа " + message.histogram.missing.toLocaleString("ru-RU") : "");
      redraw();
    } else if (message.type === "error") {
      info.textContent = message.message;
      finishProgressRun(card.id, "error");
    } else if (message.type === "cancelled") {
      info.textContent = "Измените поле или параметры для нового расчёта.";
      finishProgressRun(card.id, "cancelled");
    }
  }, restart);
  return true;
}

function nativeCardProgress(message: NativeSnapshot) {
  return message.rows.toLocaleString("ru-RU") + " строк"
    + (message.checkpointFailed ? " · Не удалось сохранить ход расчёта" : "");
}

function nativeRange(card: VizCard): [number, number] {
  if (card.settings.nativeRange) return card.settings.nativeRange;
  const index = card.settings.slots[0]?.columnIndex ?? -1;
  const values = (nativePreview?.rows ?? []).map(row => row[index]?.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
  if (!values.length) return [0, 100];
  const lo = Math.min(...values), hi = Math.max(...values);
  const width = hi - lo || Math.abs(hi) || 1;
  const bounds: [number, number] = [Math.min(0, lo - width), Math.max(1, hi + width)];
  return Number.isFinite(bounds[1] - bounds[0]) ? bounds : [0, 100];
}

function clearNativeCard(id: string) {
  cancelNativeCard(id);
  const run = nativeRedraw.get(id);
  if (!run) return;
  run.stop();
  nativeRedraw.delete(id);
  unregisterProgressRun(id);
}

function redrawActive(card: VizCard) {
  const streamed = nativeRedraw.get(card.id);
  if (streamed) { streamed.redraw(); return; }

  if (businessMode(card.vizId)) {
    businessRuns.get(card.id)?.redraw();
    return;
  }
  if (pieMode(card.vizId)) {
    pieRuns.get(card.id)?.redraw();
    return;
  }

    const boxPlot = runningBoxPlots.get(card.id);
  if (boxPlot) {
    boxPlot.redraw();
    return;
  }

  const groupedBox = runningGroupedBoxPlots.get(card.id);
  if (groupedBox) {
    groupedBox.redraw();
    return;
  }


  const groupedBar = runningGroupedBars.get(card.id);
  if (groupedBar) {
    groupedBar.redraw();
    return;
  }
  const grouped = runningGroupedHistograms.get(card.id);
  if (grouped) {
    grouped.redraw();
    return;
  }
  const bucketedBar = runningBucketedBars.get(card.id);
  if (bucketedBar) {
    bucketedBar.redraw();
    return;
  }
  const bucketed = runningBucketedHistograms.get(card.id);
  if (bucketed) {
    bucketed.redraw();
    return;
  }
  const hist = runningHistograms.get(card.id);
  if (hist) {
    hist.redraw();
    return;
  }
  const bar = runningBars.get(card.id);
  if (bar) {
    bar.redraw();
    return;
  }
  refreshCardBody(card);
}

// ============================================================
// ГИСТОГРАММА С ДИАПАЗОНАМИ
// ============================================================

interface BucketedHistogramRun {
  handle: BucketedHistogramHandle;
  canvas: HTMLCanvasElement;
  renderer: HistogramRenderer;
  lastState: BucketedHistogramChunkResult | null;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  getLegendText: () => string;
  getBucketLabels: () => string[];
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  redraw: () => void;
}

const runningBucketedHistograms = new Map<string, BucketedHistogramRun>();

function opToCode(op: BucketOperator): number {
  switch (op) {
    case "lt":
      return 0;
    case "lte":
      return 1;
    case "gt":
      return 2;
    case "gte":
      return 3;
    case "eq":
      return 4;
    case "neq":
      return 5;
    case "range":
      return 6;
    case "other":
      // Не отправляем в WASM — учтём отдельно через state.outOfBuckets.
      return -1;
  }
}

function getBucketLabel(b: Bucket, showName: boolean): string {
  if (showName && b.name.trim()) return b.name.trim();
  return formatBucketCondition(b);
}

/** Обёртка вокруг BucketedHistogramChunkResult — рисуем через HistogramRenderer. */
function toHistogramState(
  state: BucketedHistogramChunkResult,
): HistogramChunkResult {
  return {
    processed: state.processed,
    total: state.total,
    bins: state.buckets,
    counts: state.counts,
    min: 0,
    max: state.buckets,
    underflow: 0,
    overflow: state.outOfBuckets,
    done: state.done,
  };
}

function runBucketedHistogramForCard(card: VizCard) {
  stopBucketedHistogramForCard(card.id);
  stopHistogramForCard(card.id);
  stopBarChartForCard(card.id);

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  if (!currentData) return;
  const slot = card.settings.slots[0];
  if (!slot) {
    body.innerHTML = `
      <div class="viz-stub">
        <div class="viz-stub-title">Выберите колонку</div>
        <div class="viz-stub-sub">Перетащите числовую колонку в блок «Данные» справа</div>
      </div>
    `;
    return;
  }

  const t0 = performance.now();
  const { values: data, stats } = extractNumericColumn(
    currentData,
    slot.columnIndex,
  );

  const buckets = card.settings.buckets;
  if (data.length === 0 || buckets.length === 0) return;

  const nB = buckets.length;

  const otherIdx = buckets.findIndex((b) => b.operator === "other");

  const ops = new Int32Array(nB);
  const v1s = new Float64Array(nB);
  const v2s = new Float64Array(nB);
  for (let i = 0; i < nB; ++i) {
    const b = buckets[i];
    if (b.operator === "other") {
      ops[i] = -1;
      continue;
    }
    const valid =
      b.value1 != null && (b.operator !== "range" || b.value2 != null);
    if (!valid) {
      ops[i] = -1;
      continue;
    }
    ops[i] = opToCode(b.operator);
    v1s[i] = b.value1!;
    v2s[i] = b.operator === "range" ? b.value2! : 0;
  }

  // Подставляет state.outOfBuckets в слот "other", если он есть.
  const processState = (
    state: BucketedHistogramChunkResult,
  ): BucketedHistogramChunkResult => {
    if (otherIdx < 0) return state;
    const countsCopy = [...state.counts];
    countsCopy[otherIdx] = state.outOfBuckets;
    return { ...state, counts: countsCopy, outOfBuckets: 0 };
  };

  // ---- Canvas ----
  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new HistogramRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  const getXLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return slot.legendText.trim();
  };
  const getYLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return card.settings.yLabelOverride.trim();
  };
  const getLegendText = () => {
    if (!card.settings.showLegend) return "";
    return card.settings.legendText.trim() || slot.name;
  };
  const getBucketLabels = (): string[] => {
    return card.settings.buckets.map((b) =>
      getBucketLabel(b, card.settings.bucketsShowName),
    );
  };

  const redraw = () => {
    const run = runningBucketedHistograms.get(card.id);
    const state = run?.lastState ?? null;
    const labels = getBucketLabels();

    if (!state) {
      renderer.draw(null, {
        showProgress: false,
        xLabel: getXLabel(),
        yLabel: getYLabel(),
        legendText: getLegendText(),
        showGrid: card.settings.showGrid,
        showAxisLabels: card.settings.showAxisLabels,
        precision: card.settings.precision,
        binLabels: labels,
        placeholder: "Готовим первую порцию…",
      });
      return;
    }

    renderer.draw(toHistogramState(state), {
      showProgress: false,
      xLabel: getXLabel(),
      yLabel: getYLabel(),
      legendText: getLegendText(),
      showGrid: card.settings.showGrid,
      showAxisLabels: card.settings.showAxisLabels,
      binLabels: labels,
      precision: card.settings.precision,
    });
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    const labels = getBucketLabels();
    const label =
      hit.binIndex >= 0 && hit.binIndex < labels.length
        ? labels[hit.binIndex]
        : "—";
    tooltip.innerHTML = `
      <div class="viz-tooltip-title">группа</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">название</span>
        <span class="viz-tooltip-value">${escapeHtml(label)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">кол-во</span>
        <span class="viz-tooltip-value">${hit.count.toLocaleString("ru-RU")}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">доля</span>
        <span class="viz-tooltip-value">${(hit.frequency * 100).toFixed(2)}%</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  // ---------- Значок проблемных строк ----------
  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  const issuesBadge: HTMLElement | null = issuesHandle?.el ?? null;

  // Инициально — только ошибки (warnings появятся по мере обработки)
  issuesHandle?.update(errorsCount, 0);

  const run: BucketedHistogramRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    lastState: null,
    observer,
    getXLabel,
    getYLabel,
    getLegendText,
    getBucketLabels,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge,
    redraw,
  };
  runningBucketedHistograms.set(card.id, run);

  redraw();
  registerProgressRun(card.id, data.length);

  console.group(
    `%c[Bucketed histogram ${card.id}] колонка «${slot.name}»`,
    "color:#4a9eff;font-weight:bold",
  );
  console.log(`Групп: ${nB}`);
  console.log(`Числовых значений: ${data.length.toLocaleString("ru-RU")}`);
  console.groupEnd();

  const handle = runProgressiveBucketedHistogram({
    data,
    ops,
    v1s,
    v2s,
    numBuckets: nB,
    onProgress: (rawState) => {
      const state = processState(rawState);
      run.lastState = state;
      updateProgressRun(card.id, state.processed, state.total);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      redraw();
    },
    onDone: (rawState) => {
      const state = processState(rawState);
      run.lastState = state;
      finishProgressRun(card.id);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      redraw();

      const sum = state.counts.reduce((a, b) => a + b, 0);
      const elapsed = Math.round(performance.now() - t0);
      console.group(
        `%c[Bucketed histogram ${card.id}] готово за ${elapsed} мс`,
        "color:#16a34a;font-weight:bold",
      );
      console.log(`Обработано: ${state.total.toLocaleString("ru-RU")}`);
      console.log(`Сумма по группам: ${sum.toLocaleString("ru-RU")}`);
      console.log(`Вне групп: ${state.outOfBuckets.toLocaleString("ru-RU")}`);
      console.groupEnd();
    },
  });

  run.handle = handle;
}

function stopBucketedHistogramForCard(cardId: string) {
  const run = runningBucketedHistograms.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningBucketedHistograms.delete(cardId);
  unregisterProgressRun(cardId);
}

function pluralizeBuckets(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "группа";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "группы";
  return "групп";
}

// ============================================================
// ПРОГРЕССИВНАЯ ГИСТОГРАММА — ИНТЕГРАЦИЯ
// ============================================================

interface BadRow {
  rowNumber: number;
  reason: "null" | "nan" | "nonNumeric";
  rawValue: string;
}

interface ExtractionStats {
  totalRows: number;
  valid: number;
  nulls: number;
  nans: number;
  nonNumeric: number;
  badRows: BadRow[];
}

// ============================================================
// ЛИНЕЙЧАТАЯ С ДИАПАЗОНАМИ
// ============================================================

interface BucketedBarChartRun {
  handle: BucketedHistogramHandle;
  canvas: HTMLCanvasElement;
  renderer: BarChartRenderer;
  lastState: BucketedHistogramChunkResult | null;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  getLegendText: () => string;
  getBucketLabels: () => string[];
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  redraw: () => void;
}

const runningBucketedBars = new Map<string, BucketedBarChartRun>();

function runBucketedBarChartForCard(card: VizCard) {
  stopBucketedBarChartForCard(card.id);
  stopHistogramForCard(card.id);
  stopBarChartForCard(card.id);
  stopBucketedHistogramForCard(card.id);

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  if (!currentData) return;
  const slot = card.settings.slots[0];
  if (!slot) {
    body.innerHTML = `
      <div class="viz-stub">
        <div class="viz-stub-title">Выберите колонку</div>
        <div class="viz-stub-sub">Перетащите числовую колонку в блок «Данные» справа</div>
      </div>
    `;
    return;
  }

  const t0 = performance.now();
  const { values: data, stats } = extractNumericColumn(
    currentData,
    slot.columnIndex,
  );

  const buckets = card.settings.buckets;
  if (data.length === 0 || buckets.length === 0) return;

  const nB = buckets.length;

  const otherIdx = buckets.findIndex((b) => b.operator === "other");

  // --- ops, v1s, v2s из buckets ---
  const ops = new Int32Array(nB);
  const v1s = new Float64Array(nB);
  const v2s = new Float64Array(nB);
  for (let i = 0; i < nB; ++i) {
    const b = buckets[i];
    if (b.operator === "other") {
      ops[i] = -1;
      continue;
    }
    const valid =
      b.value1 != null && (b.operator !== "range" || b.value2 != null);
    if (!valid) {
      ops[i] = -1;
      continue;
    }
    ops[i] = opToCode(b.operator);
    v1s[i] = b.value1!;
    v2s[i] = b.operator === "range" ? b.value2! : 0;
  }

  const processState = (
    state: BucketedHistogramChunkResult,
  ): BucketedHistogramChunkResult => {
    if (otherIdx < 0) return state;
    const countsCopy = [...state.counts];
    countsCopy[otherIdx] = state.outOfBuckets;
    return { ...state, counts: countsCopy, outOfBuckets: 0 };
  };

  // ---- Canvas ----
  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new BarChartRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  // Для bar chart: ось X — частоты (yLabelOverride),
  // ось Y — значения (legendText слота).
  const getXLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return card.settings.yLabelOverride.trim();
  };
  const getYLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return slot.legendText.trim();
  };
  const getLegendText = () => {
    if (!card.settings.showLegend) return "";
    return card.settings.legendText.trim() || slot.name;
  };
  const getBucketLabels = (): string[] => {
    return card.settings.buckets.map((b) =>
      getBucketLabel(b, card.settings.bucketsShowName),
    );
  };

  const redraw = () => {
    const run = runningBucketedBars.get(card.id);
    const state = run?.lastState ?? null;
    const labels = getBucketLabels();

    if (!state) {
      renderer.draw(null, {
        showProgress: false,
        xLabel: getXLabel(),
        yLabel: getYLabel(),
        legendText: getLegendText(),
        showGrid: card.settings.showGrid,
        showAxisLabels: card.settings.showAxisLabels,
        preserveOrder: true,
        precision: card.settings.precision,
        placeholder: "Готовим первую порцию…",
      });
      return;
    }

    const categories: BarChartCategory[] = labels.map((label, i) => ({
      label,
      value: state.counts[i] ?? 0,
    }));

    renderer.draw(
      { categories, metricLabel: "Частота" },
      {
        showProgress: false,
        xLabel: getXLabel(),
        yLabel: getYLabel(),
        legendText: getLegendText(),
        showGrid: card.settings.showGrid,
        showAxisLabels: card.settings.showAxisLabels,
        preserveOrder: true,
        precision: card.settings.precision,
        processed: state.processed,
        total: state.total,
        outOfBuckets: state.outOfBuckets,
      },
    );
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    tooltip.innerHTML = `
      <div class="viz-tooltip-title">группа</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">название</span>
        <span class="viz-tooltip-value">${escapeHtml(hit.label)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">кол-во</span>
        <span class="viz-tooltip-value">${hit.value.toLocaleString("ru-RU")}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">доля</span>
        <span class="viz-tooltip-value">${(hit.percentage * 100).toFixed(2)}%</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  // ---------- Значок проблемных строк ----------
  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  const issuesBadge: HTMLElement | null = issuesHandle?.el ?? null;
  issuesHandle?.update(errorsCount, 0);

  const run: BucketedBarChartRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    lastState: null,
    observer,
    getXLabel,
    getYLabel,
    getLegendText,
    getBucketLabels,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge,
    redraw,
  };
  runningBucketedBars.set(card.id, run);

  redraw();
  registerProgressRun(card.id, data.length);

  console.group(
    `%c[Bucketed bar ${card.id}] колонка «${slot.name}»`,
    "color:#4a9eff;font-weight:bold",
  );
  console.log(`Групп: ${nB}`);
  console.log(`Числовых значений: ${data.length.toLocaleString("ru-RU")}`);
  console.groupEnd();

  const handle = runProgressiveBucketedHistogram({
    data,
    ops,
    v1s,
    v2s,
    numBuckets: nB,
    onProgress: (rawState) => {
      const state = processState(rawState);
      run.lastState = state;
      updateProgressRun(card.id, state.processed, state.total);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      redraw();
    },
    onDone: (rawState) => {
      const state = processState(rawState);
      run.lastState = state;
      finishProgressRun(card.id);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      redraw();

      const sum = state.counts.reduce((a, b) => a + b, 0);
      const elapsed = Math.round(performance.now() - t0);
      console.group(
        `%c[Bucketed bar ${card.id}] готово за ${elapsed} мс`,
        "color:#16a34a;font-weight:bold",
      );
      console.log(`Обработано: ${state.total.toLocaleString("ru-RU")}`);
      console.log(`Сумма по группам: ${sum.toLocaleString("ru-RU")}`);
      console.log(`Вне групп: ${state.outOfBuckets.toLocaleString("ru-RU")}`);
      console.groupEnd();
    },
  });

  run.handle = handle;
}

function stopBucketedBarChartForCard(cardId: string) {
  const run = runningBucketedBars.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningBucketedBars.delete(cardId);
  unregisterProgressRun(cardId);
}

interface HistogramRun {
  handle: HistogramHandle;
  canvas: HTMLCanvasElement;
  renderer: HistogramRenderer;
  lastState: HistogramChunkResult | null;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  /** Перерисовка с текущими настройками (включая top-N). */
  redraw: () => void;
}

const runningHistograms = new Map<string, HistogramRun>();

const MAX_BAD_ROWS = 1000;

// Если серий больше, чем это число — встроенная легенда не рисуется,
// вместо неё показывается бейдж «Легенда (N)» с модалкой.
const MAX_INLINE_LEGEND_ITEMS = 6;

function extractNumericColumn(
  data: ParsedData,
  columnIndex: number,
): { values: Float64Array; stats: ExtractionStats } {
  const rows = data.rows;
  const tmp = new Float64Array(rows.length);
  let n = 0;

  const stats: ExtractionStats = {
    totalRows: rows.length,
    valid: 0,
    nulls: 0,
    nans: 0,
    nonNumeric: 0,
    badRows: [],
  };

  const pushBad = (
    rowNumber: number,
    reason: BadRow["reason"],
    rawValue: string,
  ) => {
    if (stats.badRows.length < MAX_BAD_ROWS) {
      stats.badRows.push({ rowNumber, reason, rawValue });
    }
  };

  for (let i = 0; i < rows.length; ++i) {
    const v = rows[i][columnIndex];
    const rowNumber = i + 1;

    // null / undefined
    if (v == null) {
      stats.nulls++;
      pushBad(rowNumber, "null", "");
      continue;
    }

    // number
    if (typeof v === "number") {
      if (!Number.isFinite(v)) {
        stats.nans++;
        pushBad(rowNumber, "nan", String(v));
        continue;
      }
      tmp[n++] = v;
      stats.valid++;
      continue;
    }

    // string
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (trimmed === "") {
        stats.nulls++;
        pushBad(rowNumber, "null", "");
        continue;
      }
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        stats.nonNumeric++;
        pushBad(rowNumber, "nonNumeric", trimmed);
        continue;
      }
      tmp[n++] = num;
      stats.valid++;
      continue;
    }

    // boolean / object / прочее
    const num = Number(v);
    if (!Number.isFinite(num)) {
      stats.nonNumeric++;
      pushBad(rowNumber, "nonNumeric", String(v));
      continue;
    }
    tmp[n++] = num;
    stats.valid++;
  }

  return { values: tmp.slice(0, n), stats };
}

// ============================================================
// ЗНАЧОК ПРОБЛЕМНЫХ СТРОК (общий для всех визуализаций)
// ============================================================

interface IssuesBadgeHandle {
  el: HTMLElement;
  update: (errors: number, warnings: number) => void;
}

function createIssuesBadge(
  cardEl: HTMLElement,
  cardId: string,
): IssuesBadgeHandle | null {
  const header = cardEl.querySelector(".viz-card-header");
  const closeBtn = header?.querySelector(".viz-card-close");
  if (!header || !closeBtn) return null;

  const badge = document.createElement("div");
  badge.className = "viz-card-issues-badge hidden";
  badge.title = "Проблемные строки — нажмите, чтобы посмотреть";
  badge.innerHTML = `
    <span class="issues-part errors hidden">
      <span class="issues-triangle errors">⚠</span>
      <span class="issues-count" data-errors-count>0</span>
    </span>
    <span class="issues-part warnings hidden">
      <span class="issues-triangle warnings">⚠</span>
      <span class="issues-count" data-warnings-count>0</span>
    </span>
  `;
  badge.addEventListener("click", (e) => {
    e.stopPropagation();
    openBadRowsModal(cardId);
  });
  badge.addEventListener("dblclick", (e) => e.stopPropagation());

  header.insertBefore(badge, closeBtn);

  const errorsPart = badge.querySelector(".issues-part.errors") as HTMLElement;
  const warningsPart = badge.querySelector(
    ".issues-part.warnings",
  ) as HTMLElement;
  const errorsCountEl = badge.querySelector(
    "[data-errors-count]",
  ) as HTMLElement;
  const warningsCountEl = badge.querySelector(
    "[data-warnings-count]",
  ) as HTMLElement;

  return {
    el: badge,
    update(errors: number, warnings: number) {
      if (errors === 0 && warnings === 0) {
        badge.classList.add("hidden");
        return;
      }
      badge.classList.remove("hidden");

      if (errors > 0) {
        errorsPart.classList.remove("hidden");
        errorsCountEl.textContent = errors.toLocaleString("ru-RU");
      } else {
        errorsPart.classList.add("hidden");
      }

      if (warnings > 0) {
        warningsPart.classList.remove("hidden");
        warningsCountEl.textContent = warnings.toLocaleString("ru-RU");
      } else {
        warningsPart.classList.add("hidden");
      }
    },
  };
}

/**
 * Компактный бейдж «Легенда (N)» в шапке карточки.
 * Видим, только если:
 *   - это grouped-визуализация,
 *   - задан слот группировки,
 *   - серий больше, чем MAX_INLINE_LEGEND_ITEMS.
 */
interface LegendBadgeHandle {
  el: HTMLElement;
  update: (seriesCount: number) => void;
}

function createLegendBadge(cardEl: HTMLElement): LegendBadgeHandle | null {
  const header = cardEl.querySelector(".viz-card-header");
  const closeBtn = header?.querySelector(".viz-card-close");
  if (!header || !closeBtn) return null;

  const badge = document.createElement("button");
  badge.type = "button";
  badge.className = "viz-card-legend-badge hidden";
  badge.title = "Открыть полную легенду";
  badge.innerHTML = `Легенда <span class="legend-badge-count">0</span>`;
  badge.addEventListener("pointerdown", (e) => e.stopPropagation());
  badge.addEventListener("dblclick", (e) => e.stopPropagation());
  badge.addEventListener("click", (e) => {
    e.stopPropagation();
    openOrFocusLegendCard(cardEl.id);
  });

  // Вставляем слева от close
  header.insertBefore(badge, closeBtn);

  const countEl = badge.querySelector(".legend-badge-count") as HTMLElement;

  return {
    el: badge,
    update(seriesCount: number) {
      if (seriesCount > MAX_INLINE_LEGEND_ITEMS) {
        countEl.textContent = String(seriesCount);
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    },
  };
}

function runHistogramForCard(card: VizCard) {
  stopHistogramForCard(card.id);

  if (!currentData) return;
  const slot = card.settings.slots[0];
  if (!slot) return;

  const t0 = performance.now();
  const { values: data, stats } = extractNumericColumn(
    currentData,
    slot.columnIndex,
  );

  if (data.length === 0) {
    console.warn(
      `[Гистограмма ${card.id}] нет числовых значений в колонке «${slot.name}»`,
    );
    return;
  }

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new HistogramRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  const getXLabel = () => {
    const s = card.settings.slots[0];
    if (!s || !card.settings.showAxisLabels) return "";
    return s.legendText.trim();
  };
  const getYLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return card.settings.yLabelOverride.trim();
  };
  const getLegendText = () => {
    if (!card.settings.showLegend) return "";
    const s = card.settings.slots[0];
    if (!s) return "";
    return card.settings.legendText.trim() || s.name;
  };

  // Актуальные метки для tooltip (закрытие — чтобы tooltip видел их свежими)
  let currentLabels: string[] = [];

  const applyTopN = (
    state: HistogramChunkResult,
  ): { filtered: HistogramChunkResult; labels: string[] } => {
    const topN = card.settings.topN;
    const totalBins = state.counts.length;
    if (totalBins === 0) return { filtered: state, labels: [] };

    const binWidth = (state.max - state.min) / totalBins;
    const prec = card.settings.precision;

    const allLabels: string[] = [];
    for (let i = 0; i < totalBins; ++i) {
      const lo = state.min + i * binWidth;
      const hi = lo + binWidth;
      allLabels.push(
        `${formatNumberPrecise(lo, prec)}–${formatNumberPrecise(hi, prec)}`,
      );
    }

    if (topN <= 0 || topN >= totalBins) {
      return { filtered: state, labels: allLabels };
    }

    const indexed = state.counts.map((c, i) => ({ c, i }));
    indexed.sort((a, b) => b.c - a.c);
    const topSet = new Set(indexed.slice(0, topN).map((x) => x.i));
    const keptIdx = Array.from(topSet).sort((a, b) => a - b);

    const newCounts = keptIdx.map((i) => state.counts[i]);
    const newLabels = keptIdx.map((i) => allLabels[i]);

    return {
      filtered: { ...state, counts: newCounts, bins: newCounts.length },
      labels: newLabels,
    };
  };

  const redraw = () => {
    const run = runningHistograms.get(card.id);
    const state = run?.lastState ?? null;

    if (!state) {
      currentLabels = [];
      renderer.draw(null, {
        showProgress: false,
        xLabel: getXLabel(),
        yLabel: getYLabel(),
        legendText: getLegendText(),
        showGrid: card.settings.showGrid,
        showAxisLabels: card.settings.showAxisLabels,
        precision: card.settings.precision,
        placeholder: "Готовим первую порцию…",
      });
      return;
    }

    const { filtered, labels } = applyTopN(state);
    currentLabels = labels;
    renderer.draw(filtered, {
      showProgress: false,
      xLabel: getXLabel(),
      yLabel: getYLabel(),
      legendText: getLegendText(),
      showGrid: card.settings.showGrid,
      showAxisLabels: card.settings.showAxisLabels,
      binLabels: labels,
      precision: card.settings.precision,
    });
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    const label =
      hit.binIndex >= 0 && hit.binIndex < currentLabels.length
        ? currentLabels[hit.binIndex]
        : "—";
    tooltip.innerHTML = `
      <div class="viz-tooltip-title">диапазон</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">значения</span>
        <span class="viz-tooltip-value">${escapeHtml(label)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">кол-во</span>
        <span class="viz-tooltip-value">${hit.count.toLocaleString("ru-RU")}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">доля</span>
        <span class="viz-tooltip-value">${(hit.frequency * 100).toFixed(2)}%</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  // ---------- Значок bad rows ----------
  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  issuesHandle?.update(errorsCount, 0);
  const issuesBadge: HTMLElement | null = issuesHandle?.el ?? null;

  const run: HistogramRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    lastState: null,
    observer,
    getXLabel,
    getYLabel,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge,
    redraw,
  };
  runningHistograms.set(card.id, run);

  redraw();
  registerProgressRun(card.id, data.length);

  const handle = runProgressiveHistogram({
    data,
    bins: card.settings.bins,
    onProgress: (state) => {
      run.lastState = state;
      updateProgressRun(card.id, state.processed, state.total);
      redraw();
    },
    onDone: (state) => {
      run.lastState = state;
      finishProgressRun(card.id);
      redraw();

      const sum = state.counts.reduce((a, b) => a + b, 0);
      const elapsed = Math.round(performance.now() - t0);
      console.group(
        `%c[Гистограмма ${card.id}] готово за ${elapsed} мс`,
        "color:#16a34a;font-weight:bold",
      );
      console.log(`Обработано: ${state.total.toLocaleString("ru-RU")}`);
      console.log(`Сумма по бинам: ${sum.toLocaleString("ru-RU")}`);
      console.log(`Бинов всего: ${state.counts.length}`);
      if (card.settings.topN > 0)
        console.log(`Показано топ-${card.settings.topN}`);
      console.groupEnd();
    },
  });

  run.handle = handle;
}

// ============================================================
// ГРУППИРОВАННАЯ ГИСТОГРАММА — ИНТЕГРАЦИЯ
// ============================================================

interface GroupedHistogramRun {
  handle: GroupedHistogramHandle;
  canvas: HTMLCanvasElement;
  renderer: GroupedHistogramRenderer;
  lastState: GroupedHistogramChunkResult | null;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  getBinLabels: () => string[];
  getSeriesNames: () => string[];
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  redraw: () => void;
}

const runningGroupedHistograms = new Map<string, GroupedHistogramRun>();

// ============================================================
// ЛИНЕЙЧАТАЯ С НАКОПЛЕНИЕМ — ИНТЕГРАЦИЯ
// ============================================================

interface GroupedBarChartRun {
  handle: GroupedHistogramHandle;
  canvas: HTMLCanvasElement;
  renderer: GroupedBarChartRenderer;
  lastState: GroupedHistogramChunkResult | null;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  getBinLabels: () => string[];
  getSeriesNames: () => string[];
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  redraw: () => void;
}

const runningGroupedBars = new Map<string, GroupedBarChartRun>();

function runGroupedBarChartForCard(card: VizCard) {
  stopGroupedBarChartForCard(card.id);

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  if (!currentData) return;
  const slotNum = card.settings.slots[0];
  const slotCat = card.settings.slots[1];

  if (!slotNum || !slotCat) {
    body.innerHTML = `
      <div class="viz-stub">
        <div class="viz-stub-title">Выберите колонки</div>
        <div class="viz-stub-sub">Перетащите числовую и категориальную колонки в настройки</div>
      </div>
    `;
    return;
  }

  const buckets = card.settings.buckets;
  if (buckets.length === 0) return;
  const nB = buckets.length;

  const rows = currentData.rows;
  const tmpData = new Float64Array(rows.length);
  const tmpCatStrings = new Array<string>(rows.length);
  let n = 0;

  const stats: ExtractionStats = {
    totalRows: rows.length,
    valid: 0,
    nulls: 0,
    nans: 0,
    nonNumeric: 0,
    badRows: [],
  };
  const pushBad = (
    rowNumber: number,
    reason: BadRow["reason"],
    rawValue: string,
  ) => {
    if (stats.badRows.length < MAX_BAD_ROWS) {
      stats.badRows.push({ rowNumber, reason, rawValue });
    }
  };

  for (let i = 0; i < rows.length; ++i) {
    const rawNum = rows[i][slotNum.columnIndex];
    const rawCat = rows[i][slotCat.columnIndex];
    const rowNumber = i + 1;

    let num: number;
    if (rawNum == null) {
      stats.nulls++;
      pushBad(rowNumber, "null", "");
      continue;
    }
    if (typeof rawNum === "number") {
      if (!Number.isFinite(rawNum)) {
        stats.nans++;
        pushBad(rowNumber, "nan", String(rawNum));
        continue;
      }
      num = rawNum;
    } else {
      const s = String(rawNum).trim();
      if (s === "") {
        stats.nulls++;
        pushBad(rowNumber, "null", "");
        continue;
      }
      const parsed = Number(s);
      if (!Number.isFinite(parsed)) {
        stats.nonNumeric++;
        pushBad(rowNumber, "nonNumeric", s);
        continue;
      }
      num = parsed;
    }

    if (rawCat == null) continue;
    const catStr = String(rawCat).trim();
    if (catStr === "") continue;

    tmpData[n] = num;
    tmpCatStrings[n] = catStr;
    n++;
    stats.valid++;
  }

  if (n === 0) return;

  const finalData = tmpData.slice(0, n);
  const catsList = tmpCatStrings.slice(0, n);

  const catCounts = new Map<string, number>();
  for (const c of catsList) catCounts.set(c, (catCounts.get(c) ?? 0) + 1);

  // Ordinal — порядок по словарю шкалы, остальное — по частоте.
  const catColType = currentData.columnTypes[slotCat.columnIndex]?.type;
  let sortedCats: string[];
  if (catColType === "ordinal") {
    const ordered = orderOrdinalValues(Array.from(catCounts.keys()));
    sortedCats =
      ordered ??
      Array.from(catCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
  } else {
    sortedCats = Array.from(catCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
  }

  const topN = card.settings.topN;
  const activeCats = topN > 0 ? sortedCats.slice(0, topN) : sortedCats;
  const activeIdx = new Map(
    activeCats.map((name, idx) => [name, idx] as const),
  );

  const finalCatIndices = new Int32Array(n);
  for (let i = 0; i < n; ++i) {
    const idx = activeIdx.get(catsList[i]);
    finalCatIndices[i] = idx === undefined ? -1 : idx;
  }

  if (activeCats.length === 0) return;

  const otherIdx = buckets.findIndex((b) => b.operator === "other");

  const ops = new Int32Array(nB);
  const v1s = new Float64Array(nB);
  const v2s = new Float64Array(nB);
  for (let i = 0; i < nB; ++i) {
    const b = buckets[i];
    if (b.operator === "other") {
      ops[i] = -1;
      continue;
    }
    const valid =
      b.value1 != null && (b.operator !== "range" || b.value2 != null);
    if (!valid) {
      ops[i] = -1;
      continue;
    }
    ops[i] = opToCode(b.operator);
    v1s[i] = b.value1!;
    v2s[i] = b.operator === "range" ? b.value2! : 0;
  }

  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new GroupedBarChartRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  // Для bar chart: ось X — частоты (yLabelOverride),
  // ось Y — диапазоны (legendText слота 0).
  const getXLabel = () =>
    card.settings.showAxisLabels ? card.settings.yLabelOverride.trim() : "";
  const getYLabel = () =>
    card.settings.showAxisLabels
      ? (slotNum.legendText || slotNum.name).trim()
      : "";

  const getBinLabels = (): string[] =>
    card.settings.buckets.map((b) =>
      getBucketLabel(b, card.settings.bucketsShowName),
    );

  // Имена серий нужны не только для легенды, но и для tooltip.
  // Поэтому всегда возвращаем полный список, а видимость легенды
  // контролируется отдельным флагом `showLegend` в draw-опциях.
  const getSeriesNames = (): string[] => activeCats;

  const redraw = () => {
    const run = runningGroupedHistograms.get(card.id);
    const state = run?.lastState ?? null;
    const names = getSeriesNames();

    // Если серий больше порога — inline-легенда отключается,
    // вместо неё показывается бейдж + модалка.
    const inlineLegend =
      card.settings.showLegend && names.length <= MAX_INLINE_LEGEND_ITEMS;

    renderer.draw(state, {
      showProgress: false,
      xLabel: getXLabel(),
      yLabel: getYLabel(),
      showGrid: card.settings.showGrid,
      showAxisLabels: card.settings.showAxisLabels,
      showLegend: inlineLegend,
      precision: card.settings.precision,
      renderMode: card.settings.renderMode,
      seriesNames: names,
      binLabels: getBinLabels(),
      placeholder: "Готовим первую порцию…",
    });
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---- Расчёт «other» в JS ---- (та же логика, что и в grouped histogram)
  const computeOtherCounts = (): number[] | null => {
    if (otherIdx < 0) return null;
    const counts = new Array<number>(activeCats.length).fill(0);

    for (let i = 0; i < finalData.length; i++) {
      const v = finalData[i];
      let matched = false;
      for (let bi = 0; bi < nB; bi++) {
        if (bi === otherIdx) continue;
        if (ops[bi] === -1) continue;
        const op = buckets[bi];
        if (matchesBucket(v, op)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        const ci = finalCatIndices[i];
        if (ci >= 0 && ci < counts.length) counts[ci]++;
      }
    }
    return counts;
  };

  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  issuesHandle?.update(errorsCount, 0);

  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    tooltip.innerHTML = `
      <div class="viz-tooltip-title">сегмент</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">диапазон</span>
        <span class="viz-tooltip-value">${escapeHtml(hit.bucketLabel)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">серия</span>
        <span class="viz-tooltip-value">${escapeHtml(hit.seriesName)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">кол-во</span>
        <span class="viz-tooltip-value">${hit.value.toLocaleString("ru-RU")}</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  const run: GroupedBarChartRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    lastState: null,
    observer,
    getXLabel,
    getYLabel,
    getBinLabels,
    getSeriesNames,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge: issuesHandle?.el ?? null,
    redraw,
  };
  runningGroupedBars.set(card.id, run);

  redraw();
  registerProgressRun(card.id, finalData.length);

  const handle = runProgressiveGroupedHistogram({
    data: finalData,
    catIndices: finalCatIndices,
    numCategories: activeCats.length,
    ops,
    v1s,
    v2s,
    numBuckets: nB,
    onProgress: (state) => {
      run.lastState = state;
      updateProgressRun(card.id, state.processed, state.total);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      legendBadges.get(card.id)?.update(activeCats.length);
      refreshLinkedLegends(card.id);
      redraw();
    },
    onDone: (rawState) => {
      let state = rawState;

      // Досчитываем "other" — общий outOfBuckets раскладываем
      // по категориям вручную.
      const otherCounts = computeOtherCounts();
      if (otherCounts && otherIdx >= 0) {
        const countsCopy = [...state.counts];
        for (let ci = 0; ci < otherCounts.length; ci++) {
          countsCopy[otherIdx * activeCats.length + ci] = otherCounts[ci];
        }
        state = { ...state, counts: countsCopy, outOfBuckets: 0 };
      }

      run.lastState = state;
      finishProgressRun(card.id);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      legendBadges.get(card.id)?.update(activeCats.length);
      refreshLinkedLegends(card.id);
      redraw();
    },
  });

  run.handle = handle;
}

function stopGroupedBarChartForCard(cardId: string) {
  const run = runningGroupedBars.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningGroupedBars.delete(cardId);
  unregisterProgressRun(cardId);
}

function runGroupedHistogramForCard(card: VizCard) {
  stopGroupedHistogramForCard(card.id);

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  if (!currentData) return;
  const slotNum = card.settings.slots[0];
  const slotCat = card.settings.slots[1];

  if (!slotNum || !slotCat) {
    body.innerHTML = `
      <div class="viz-stub">
        <div class="viz-stub-title">Выберите колонки</div>
        <div class="viz-stub-sub">Перетащите числовую и категориальную колонки в настройки</div>
      </div>
    `;
    return;
  }

  const buckets = card.settings.buckets;
  if (buckets.length === 0) return;
  const nB = buckets.length;

  // Параллельно собираем числовые значения и категории — только те строки,
  // где ОБА поля валидны. Это гарантирует, что data[i] ↔ cat[i].
  const rows = currentData.rows;
  const tmpData = new Float64Array(rows.length);
  const tmpCatStrings = new Array<string>(rows.length);
  let n = 0;

  const stats: ExtractionStats = {
    totalRows: rows.length,
    valid: 0,
    nulls: 0,
    nans: 0,
    nonNumeric: 0,
    badRows: [],
  };
  const pushBad = (
    rowNumber: number,
    reason: BadRow["reason"],
    rawValue: string,
  ) => {
    if (stats.badRows.length < MAX_BAD_ROWS) {
      stats.badRows.push({ rowNumber, reason, rawValue });
    }
  };

  for (let i = 0; i < rows.length; ++i) {
    const rawNum = rows[i][slotNum.columnIndex];
    const rawCat = rows[i][slotCat.columnIndex];
    const rowNumber = i + 1;

    // --- числовая колонка ---
    let num: number;
    if (rawNum == null) {
      stats.nulls++;
      pushBad(rowNumber, "null", "");
      continue;
    }
    if (typeof rawNum === "number") {
      if (!Number.isFinite(rawNum)) {
        stats.nans++;
        pushBad(rowNumber, "nan", String(rawNum));
        continue;
      }
      num = rawNum;
    } else {
      const s = String(rawNum).trim();
      if (s === "") {
        stats.nulls++;
        pushBad(rowNumber, "null", "");
        continue;
      }
      const parsed = Number(s);
      if (!Number.isFinite(parsed)) {
        stats.nonNumeric++;
        pushBad(rowNumber, "nonNumeric", s);
        continue;
      }
      num = parsed;
    }

    // --- категориальная колонка ---
    if (rawCat == null) continue;
    const catStr = String(rawCat).trim();
    if (catStr === "") continue;

    tmpData[n] = num;
    tmpCatStrings[n] = catStr;
    n++;
    stats.valid++;
  }

  if (n === 0) return;

  const finalData = tmpData.slice(0, n);
  const catsList = tmpCatStrings.slice(0, n);

  // Уникальные категории.
  const catCounts = new Map<string, number>();
  for (const c of catsList) {
    catCounts.set(c, (catCounts.get(c) ?? 0) + 1);
  }

  // Для ordinal-колонок порядок задаётся словарём шкалы
  // (Bronze → Silver → Gold → Platinum), а не частотой.
  // Для остальных — по частоте убыв., как раньше.
  const catColType = currentData.columnTypes[slotCat.columnIndex]?.type;
  let sortedCats: string[];
  if (catColType === "ordinal") {
    const ordered = orderOrdinalValues(Array.from(catCounts.keys()));
    sortedCats =
      ordered ??
      Array.from(catCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
  } else {
    sortedCats = Array.from(catCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
  }

  const topN = card.settings.topN;
  const activeCats = topN > 0 ? sortedCats.slice(0, topN) : sortedCats;
  const activeIdx = new Map(
    activeCats.map((name, idx) => [name, idx] as const),
  );

  const finalCatIndices = new Int32Array(n);
  for (let i = 0; i < n; ++i) {
    const idx = activeIdx.get(catsList[i]);
    finalCatIndices[i] = idx === undefined ? -1 : idx;
  }

  if (activeCats.length === 0) return;

  const otherIdx = buckets.findIndex((b) => b.operator === "other");

  // --- ops, v1s, v2s из buckets ---
  const ops = new Int32Array(nB);
  const v1s = new Float64Array(nB);
  const v2s = new Float64Array(nB);
  for (let i = 0; i < nB; ++i) {
    const b = buckets[i];
    if (b.operator === "other") {
      ops[i] = -1;
      continue;
    }
    const valid =
      b.value1 != null && (b.operator !== "range" || b.value2 != null);
    if (!valid) {
      ops[i] = -1;
      continue;
    }
    ops[i] = opToCode(b.operator);
    v1s[i] = b.value1!;
    v2s[i] = b.operator === "range" ? b.value2! : 0;
  }

  // Canvas
  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new GroupedHistogramRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  const getXLabel = () =>
    card.settings.showAxisLabels ? slotNum.legendText.trim() : "";
  const getYLabel = () =>
    card.settings.showAxisLabels ? card.settings.yLabelOverride.trim() : "";

  const getBinLabels = (): string[] =>
    card.settings.buckets.map((b) =>
      getBucketLabel(b, card.settings.bucketsShowName),
    );

  // Имена серий нужны и для легенды, и для tooltip. Список всегда полный,
  // видимость легенды — через флаг `showLegend`.
  const getSeriesNames = (): string[] => activeCats;

  const redraw = () => {
    const run = runningGroupedHistograms.get(card.id);
    const state = run?.lastState ?? null;
    const names = getSeriesNames();

    // Если серий больше порога — inline-легенда отключается,
    // вместо неё показывается бейдж + модалка.
    const inlineLegend =
      card.settings.showLegend && names.length <= MAX_INLINE_LEGEND_ITEMS;

    renderer.draw(state, {
      showProgress: false,
      xLabel: getXLabel(),
      yLabel: getYLabel(),
      showGrid: card.settings.showGrid,
      showAxisLabels: card.settings.showAxisLabels,
      showLegend: inlineLegend,
      precision: card.settings.precision,
      renderMode: card.settings.renderMode,
      seriesNames: names,
      binLabels: getBinLabels(),
      placeholder: "Готовим первую порцию…",
    });
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---- Расчёт «other» в JS ----
  //
  // state.outOfBuckets в WASM не разбит по категориям, поэтому
  // "другое" считаем вручную: пробегаем по finalData, отбираем
  // значения, не попавшие ни в один валидный бакет, и раскладываем
  // их по категориям через finalCatIndices.
  const computeOtherCounts = (): number[] | null => {
    if (otherIdx < 0) return null;
    const counts = new Array<number>(activeCats.length).fill(0);

    for (let i = 0; i < finalData.length; i++) {
      const v = finalData[i];
      let matched = false;
      for (let bi = 0; bi < nB; bi++) {
        if (bi === otherIdx) continue;
        if (ops[bi] === -1) continue;
        const op = buckets[bi];
        if (matchesBucket(v, op)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        const ci = finalCatIndices[i];
        if (ci >= 0 && ci < counts.length) counts[ci]++;
      }
    }
    return counts;
  };

  // ---------- Значок ошибок ----------
  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  issuesHandle?.update(errorsCount, 0);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    tooltip.innerHTML = `
      <div class="viz-tooltip-title">сегмент</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">диапазон</span>
        <span class="viz-tooltip-value">${escapeHtml(hit.bucketLabel)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">серия</span>
        <span class="viz-tooltip-value">${escapeHtml(hit.seriesName)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">кол-во</span>
        <span class="viz-tooltip-value">${hit.value.toLocaleString("ru-RU")}</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  const run: GroupedHistogramRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    lastState: null,
    observer,
    getXLabel,
    getYLabel,
    getBinLabels,
    getSeriesNames,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge: issuesHandle?.el ?? null,
    redraw,
  };
  runningGroupedHistograms.set(card.id, run);

  redraw();
  registerProgressRun(card.id, finalData.length);

  const handle = runProgressiveGroupedHistogram({
    data: finalData,
    catIndices: finalCatIndices,
    numCategories: activeCats.length,
    ops,
    v1s,
    v2s,
    numBuckets: nB,
    onProgress: (state) => {
      run.lastState = state;
      updateProgressRun(card.id, state.processed, state.total);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      legendBadges.get(card.id)?.update(activeCats.length);
      refreshLinkedLegends(card.id);
      redraw();
    },
    onDone: (rawState) => {
      let state = rawState;

      const otherCounts = computeOtherCounts();
      if (otherCounts && otherIdx >= 0) {
        const countsCopy = [...state.counts];
        for (let ci = 0; ci < otherCounts.length; ci++) {
          countsCopy[otherIdx * activeCats.length + ci] = otherCounts[ci];
        }
        state = { ...state, counts: countsCopy, outOfBuckets: 0 };
      }

      run.lastState = state;
      finishProgressRun(card.id);
      issuesHandle?.update(errorsCount, state.outOfBuckets);
      legendBadges.get(card.id)?.update(activeCats.length);
      refreshLinkedLegends(card.id);
      redraw();
    },
  });

  run.handle = handle;
}

function stopGroupedHistogramForCard(cardId: string) {
  const run = runningGroupedHistograms.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningGroupedHistograms.delete(cardId);
  unregisterProgressRun(cardId);
}

function stopHistogramForCard(cardId: string) {
  const run = runningHistograms.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningHistograms.delete(cardId);
  unregisterProgressRun(cardId);
}

// ---------- Модалка со списком исключённых строк ----------

interface OutOfBucketRow {
  rowNumber: number;
  value: number;
}

const MAX_OUT_OF_BUCKET_ROWS = 500;

/**
 * Проходит по исходным строкам, определяет значения, не попавшие
 * ни в одну группу, и возвращает счётчик и (ограниченный) список строк.
 */
function computeOutOfBucketsRows(card: VizCard): {
  count: number;
  rows: OutOfBucketRow[];
} {
  if (!currentData) return { count: 0, rows: [] };

  const isGrouped =
    card.vizId === "histogram-grouped" || card.vizId === "barchart-grouped";
  if (
    card.vizId !== "histogram-buckets" &&
    card.vizId !== "barchart-buckets" &&
    !isGrouped
  ) {
    return { count: 0, rows: [] };
  }

  // Если в настройках есть бакет "other" — он забирает все
  // out-of-bucket строки себе, значит warnings-строк нет.
  if (card.settings.buckets.some((b) => b.operator === "other")) {
    return { count: 0, rows: [] };
  }

  const slot = card.settings.slots[0];
  if (!slot) return { count: 0, rows: [] };

  // Для grouped-гистограммы нужно также проверять валидность
  // категориальной колонки: в WASM-ядре такие строки не считаются
  // «out of buckets» — они вообще пропускаются.
  const catSlot = isGrouped ? card.settings.slots[1] : null;
  if (isGrouped && !catSlot) return { count: 0, rows: [] };
  const catColIdx = catSlot?.columnIndex ?? -1;

  const buckets = card.settings.buckets;
  if (buckets.length === 0) return { count: 0, rows: [] };

  const colIdx = slot.columnIndex;
  const rows = currentData.rows;

  let count = 0;
  const outRows: OutOfBucketRow[] = [];

  for (let i = 0; i < rows.length; ++i) {
    // Для grouped — сначала проверяем категориальную колонку.
    if (isGrouped) {
      const cv = rows[i][catColIdx];
      if (cv == null) continue;
      const cs = String(cv).trim();
      if (cs === "") continue;
    }

    const v = rows[i][colIdx];
    if (v == null) continue;
    const num = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(num)) continue;

    let matched = false;
    for (const b of buckets) {
      if (matchesBucket(num, b)) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      count++;
      if (outRows.length < MAX_OUT_OF_BUCKET_ROWS) {
        outRows.push({ rowNumber: i + 1, value: num });
      }
    }
  }

  return { count, rows: outRows };
}

function setActiveBadRowsTab(tab: "errors" | "warnings") {
  badRowsModal
    .querySelectorAll<HTMLButtonElement>(".bad-rows-tab")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tab);
    });
  badRowsModal
    .querySelectorAll<HTMLElement>("[data-tab-content]")
    .forEach((el) => {
      el.classList.toggle(
        "hidden",
        el.getAttribute("data-tab-content") !== tab,
      );
    });
}

badRowsModal
  .querySelectorAll<HTMLButtonElement>(".bad-rows-tab")
  .forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-tab");
      if (tab === "errors" || tab === "warnings") {
        setActiveBadRowsTab(tab);
      }
    });
  });

badRowsCancel.addEventListener("click", closeBadRowsModal);

function openBadRowsModal(cardId: string) {
  const groupedBar = runningGroupedBars.get(cardId);
  const grouped = runningGroupedHistograms.get(cardId);
  const bucketedBar = runningBucketedBars.get(cardId);
  const bucketed = runningBucketedHistograms.get(cardId);
  const hist = runningHistograms.get(cardId);
  const bar = runningBars.get(cardId);
  const boxPlot = runningBoxPlots.get(cardId);
  const groupedBox = runningGroupedBoxPlots.get(cardId);
  const stats =
    groupedBar?.extractionStats ??
    grouped?.extractionStats ??
    bucketedBar?.extractionStats ??
    bucketed?.extractionStats ??
    hist?.extractionStats ??
    bar?.extractionStats ??
    boxPlot?.extractionStats ??
    groupedBox?.extractionStats;
  if (!stats) return;

  const card = vizCards.find((c) => c.id === cardId);
  if (!card) return;

  const totalErrors = stats.nulls + stats.nans + stats.nonNumeric;

  // Out-of-buckets считаем лениво для всех bucketed-визуализаций,
  // включая grouped histogram.
  const outInfo =
    card.vizId === "histogram-buckets" ||
    card.vizId === "barchart-buckets" ||
    card.vizId === "histogram-grouped" ||
    card.vizId === "barchart-grouped"
      ? computeOutOfBucketsRows(card)
      : { count: 0, rows: [] as OutOfBucketRow[] };

  if (totalErrors === 0 && outInfo.count === 0) return;

  // ---- Счётчики в табах ----
  badRowsErrorsCount.textContent = String(totalErrors);
  badRowsWarningsCount.textContent = String(outInfo.count);

  // ---- Таб «Ошибки» ----
  const reasonLabel: Record<BadRow["reason"], string> = {
    null: "пусто",
    nan: "NaN / Inf",
    nonNumeric: "не число",
  };
  const renderLimit = 500;

  if (totalErrors === 0) {
    badRowsErrorsTbody.innerHTML = `<tr><td colspan="3" class="bad-rows-more">Ошибок нет</td></tr>`;
  } else {
    const shown = stats.badRows.slice(0, renderLimit);
    badRowsErrorsTbody.innerHTML = shown
      .map(
        (b) => `
        <tr>
          <td>${b.rowNumber.toLocaleString("ru-RU")}</td>
          <td>${b.rawValue ? escapeHtml(b.rawValue) : "<пусто>"}</td>
          <td><span class="bad-rows-reason ${b.reason}">${reasonLabel[b.reason]}</span></td>
        </tr>
      `,
      )
      .join("");

    if (totalErrors > renderLimit) {
      const row = document.createElement("tr");
      row.innerHTML = `<td colspan="3" class="bad-rows-more">Показано ${renderLimit.toLocaleString("ru-RU")} из ${totalErrors.toLocaleString("ru-RU")}</td>`;
      badRowsErrorsTbody.appendChild(row);
    }
  }

  // ---- Таб «Предупреждения» ----
  if (outInfo.count === 0) {
    badRowsWarningsTbody.innerHTML = `<tr><td colspan="3" class="bad-rows-more">Предупреждений нет</td></tr>`;
  } else {
    badRowsWarningsTbody.innerHTML = outInfo.rows
      .map(
        (r) => `
        <tr>
          <td>${r.rowNumber.toLocaleString("ru-RU")}</td>
          <td>${escapeHtml(formatNumberRu(r.value))}</td>
          <td><span class="bad-rows-reason warn">не попало ни в один диапазон</span></td>
        </tr>
      `,
      )
      .join("");

    if (outInfo.count > outInfo.rows.length) {
      const row = document.createElement("tr");
      row.innerHTML = `<td colspan="3" class="bad-rows-more">Показано ${outInfo.rows.length.toLocaleString("ru-RU")} из ${outInfo.count.toLocaleString("ru-RU")}</td>`;
      badRowsWarningsTbody.appendChild(row);
    }
  }

  // ---- Активный таб по умолчанию ----
  setActiveBadRowsTab(totalErrors > 0 ? "errors" : "warnings");

  // ---- Открыть модалку ----
  const scrollbarWidth =
    window.innerWidth - document.documentElement.clientWidth;
  document.body.style.setProperty("--scrollbar-width", `${scrollbarWidth}px`);
  document.body.classList.add("modal-open");
  badRowsModal.classList.add("open");
}

function closeBadRowsModal() {
  badRowsModal.classList.remove("open");
  document.body.classList.remove("modal-open");
}

// ------------------------------------------------------------
// МОДАЛКА РАСШИРЕННОЙ ЛЕГЕНДЫ
// ------------------------------------------------------------

interface LegendRow {
  color: string;
  name: string;
  count: number;
  share: number;
}

/**
 * Открывает существующую карточку-легенду для указанной диаграммы
 * или создаёт новую, если её ещё нет.
 */
function openOrFocusLegendCard(sourceCardId: string): void {
  const sourceCard = vizCards.find((c) => c.id === sourceCardId);
  if (!sourceCard) return;

  const existing = vizCards.find(
    (c) => c.vizId === "legend" && c.linkedCardId === sourceCardId,
  );
  if (existing) {
    setActiveCard(existing.id);
    return;
  }

  createLegendCard(sourceCard);
}

function createLegendCard(sourceCard: VizCard): VizCard {
  const id = `viz-card-${++cardCounter}`;
  const width = 320;
  const height = 380;
  const pos = findPlacement(width, height);

  const card: VizCard = {
    id,
    vizId: "legend",
    x: pos.x,
    y: pos.y,
    width,
    height,
    linkedCardId: sourceCard.id,
    settings: {
      title: `Легенда · ${sourceCard.settings.title}`,
      showLegend: false,
      showAxisLabels: false,
      legendText: "",
      slots: [null, null],
      bins: 30,
      yLabelOverride: "",
      topN: 0,
      showGrid: false,
      precision: 0,
      buckets: [],
      bucketsShowName: false,
      renderMode: "grouped",
      showMean: false,
      showRawPoints: false,
      notch: false,
      scaleMode: "auto",
    },
  };

  vizCards.push(card);
  createCardElement(card);
  vizEmptyState.style.display = "none";
  setActiveCard(card.id);
  scheduleSaveVizState();
  return card;
}

/**
 * Отрисовывает содержимое карточки-легенды: заголовок с Σ, таблицу серий.
 * Вызывается при создании карточки и при обновлениях исходной диаграммы.
 */
function renderLegendCardBody(card: VizCard): void {
  if (card.vizId !== "legend") return;
  const el = document.getElementById(card.id);
  if (!el) return;
  const body = el.querySelector<HTMLElement>(".legend-card-body");
  if (!body) return;

  const sourceCard = card.linkedCardId
    ? vizCards.find((c) => c.id === card.linkedCardId)
    : null;

  if (!sourceCard) {
    body.innerHTML = `<p class="legend-empty">Исходная диаграмма удалена.</p>`;
    return;
  }

  const rows = collectLegendRows(sourceCard);
  if (rows.length === 0) {
    body.innerHTML = `<p class="legend-empty">Нет данных для отображения.</p>`;
    return;
  }

  const total = rows.reduce((s, r) => s + r.count, 0);

  body.innerHTML = `
    <div class="legend-card-summary">
      <span class="legend-card-summary-label">Серий:</span>
      <span class="legend-card-summary-value">${rows.length}</span>
      <span class="legend-card-summary-sep">·</span>
      <span class="legend-card-summary-label">Σ</span>
      <span class="legend-card-summary-value">${total.toLocaleString("ru-RU")}</span>
    </div>
    <div class="legend-card-table-wrap">
      <table class="legend-table">
        <thead>
          <tr>
            <th style="width: 26px"></th>
            <th>Серия</th>
            <th style="text-align: right">Кол-во</th>
            <th style="text-align: right">Доля</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr>
              <td><span class="legend-swatch" style="background:${r.color}"></span></td>
              <td class="legend-name">${escapeHtml(r.name)}</td>
              <td class="legend-count">${r.count.toLocaleString("ru-RU")}</td>
              <td class="legend-share">${(r.share * 100).toFixed(1)}%</td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

/**
 * Перерисовывает все карточки-легенды, привязанные к указанной диаграмме.
 * Вызывается из onProgress/onDone диаграммы, когда данные обновились.
 */
function refreshLinkedLegends(sourceCardId: string): void {
  for (const lc of vizCards) {
    if (lc.vizId === "legend" && lc.linkedCardId === sourceCardId) {
      renderLegendCardBody(lc);
    }
  }
}

/**
 * Собирает строки легенды из последнего состояния run-объекта:
 * имя серии, общее количество, доля, цвет из палитры рендерера.
 */
function collectLegendRows(card: VizCard): LegendRow[] {
  const groupedHist = runningGroupedHistograms.get(card.id);
  const groupedBar = runningGroupedBars.get(card.id);
  const groupedBox = runningGroupedBoxPlots.get(card.id);

  // Групповой боксплот: count = BoxPlotChunkResult.count (число значений в группе).
  if (groupedBox) {
    const boxNames = groupedBox.getSeriesNames();
    if (boxNames.length === 0) return [];

    const PALETTE = [
      "#4a9eff", "#f59e0b", "#10b981", "#ef4444",
      "#8b5cf6", "#ec4899", "#14b8a6", "#f97316",
    ];
    const counts = boxNames.map((_, i) => groupedBox.states[i]?.count ?? 0);
    const grand = counts.reduce((s, v) => s + v, 0);
    console.log(
      `[GroupedBoxPlot DEBUG] collectLegendRows: card=${card.id} групп=${boxNames.length} Σ=${grand}`,
      boxNames.map((name, i) => `${name}: ${counts[i]}`),
    );
    return boxNames.map((name, i) => ({
      color: PALETTE[i % PALETTE.length],
      name,
      count: counts[i],
      share: grand > 0 ? counts[i] / grand : 0,
    }));
  }

  const state = groupedHist?.lastState ?? groupedBar?.lastState ?? null;
  const seriesNames =
    groupedHist?.getSeriesNames() ?? groupedBar?.getSeriesNames() ?? [];

  if (!state || seriesNames.length === 0) return [];

  const nCats = state.numCategories;
  const nB = state.numBuckets;

  // Сумма по каждому столбцу (каждая категория)
  const totals = new Array<number>(nCats).fill(0);
  for (let b = 0; b < nB; b++) {
    for (let c = 0; c < nCats; c++) {
      totals[c] += state.counts[b * nCats + c];
    }
  }

  const grandTotal = totals.reduce((s, v) => s + v, 0);

  const PALETTE = [
    "#4a9eff",
    "#f59e0b",
    "#10b981",
    "#ef4444",
    "#8b5cf6",
    "#ec4899",
    "#14b8a6",
    "#f97316",
  ];

  return seriesNames.map((name, i) => ({
    color: PALETTE[i % PALETTE.length],
    name,
    count: totals[i] ?? 0,
    share: grandTotal > 0 ? (totals[i] ?? 0) / grandTotal : 0,
  }));
}

// Esc закрывает модалку
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && badRowsModal.classList.contains("open")) {
    closeBadRowsModal();
  }
});

// ============================================================
// ЛИНЕЙЧАТАЯ ДИАГРАММА — ИНТЕГРАЦИЯ
// ============================================================

interface BarChartRun {
  handle: BarChartHandle;
  canvas: HTMLCanvasElement;
  renderer: BarChartRenderer;
  observer: ResizeObserver;
  lastData: BarChartData | null;
  lastValues: number[] | null;
  /** Сколько обработано на текущий момент (обновляется из onProgress). */
  processed: number;
  /** Сколько всего значений. */
  total: number;
  getXLabel: () => string;
  getYLabel: () => string;
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  /** Перерисовка с текущими настройками. */
  redraw: () => void;
}

// ============================================================
// BOX PLOT — ИНТЕГРАЦИЯ
// ============================================================

interface BoxPlotRun {
  handle: BoxPlotHandle;
  canvas: HTMLCanvasElement;
  renderer: BoxPlotRenderer;
  lastState: BoxPlotChunkResult | null;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  redraw: () => void;
}

const runningBoxPlots = new Map<string, BoxPlotRun>();

function runBoxPlotForCard(card: VizCard) {
  stopBoxPlotForCard(card.id);

  if (!currentData) return;
  const slot = card.settings.slots[0];
  if (!slot) return;

  const t0 = performance.now();
  const { values: data, stats } = extractNumericColumn(
    currentData,
    slot.columnIndex,
  );

  if (data.length < 5) {
    console.warn(
      `[Box plot ${card.id}] нужно минимум 5 значений в колонке «${slot.name}»`,
    );
    return;
  }

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new BoxPlotRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  // Горизонтальный вариант: оси меняются местами, поэтому подписи тоже.
  //   вертикальный:   X — категория (yLabelOverride), Y — значения (legendText)
  //   горизонтальный: X — значения (legendText),    Y — категория (yLabelOverride)
  const isHorizontal = card.vizId === "boxplot-horizontal";

  const getXLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return isHorizontal
      ? (slot.legendText ?? "").trim()
      : card.settings.yLabelOverride.trim();
  };
  const getYLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return isHorizontal
      ? card.settings.yLabelOverride.trim()
      : (slot.legendText ?? "").trim();
  };
  const getLegendText = () => {
    if (!card.settings.showLegend) return "";
    return (card.settings.legendText ?? "").trim() || slot.name;
  };

  const redraw = () => {
    const run = runningBoxPlots.get(card.id);
    const state = run?.lastState ?? null;

    try {
      renderer.draw(state, {
        showProgress: false,
        xLabel: getXLabel(),
        yLabel: getYLabel(),
        legendText: getLegendText(),
        showGrid: card.settings.showGrid,
        showAxisLabels: card.settings.showAxisLabels,
        precision: card.settings.precision,
        processed: state?.processed,
        total: state?.total,
        placeholder: "Готовим первую порцию…",
        orientation: isHorizontal ? "horizontal" : "vertical",
        scaleMode: card.settings.scaleMode,
        showMean: card.settings.showMean,
        showRawPoints: card.settings.showRawPoints,
        // Сырые данные живут в замыкании run-объекта: перезапуск
        // расчёта при переключении чекбокса не нужен.
        rawData: data,
        notch: card.settings.notch,
      });
    } catch (e) {
      console.error(`[BoxPlot ${card.id}] redraw draw():`, e);
    }
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(
      e.clientX - rect.left,
      e.clientY - rect.top,
    );
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    const p = card.settings.precision;
    const st = runningBoxPlots.get(card.id)?.lastState;
    const upOut = st?.upperOutlierCount ?? 0;
    const loOut = st?.lowerOutlierCount ?? 0;
    const totalOut = upOut + loOut;

    tooltip.innerHTML = `
      <div class="viz-tooltip-title">box plot</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">max</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.max, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">Q3</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.q3, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">median</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.median, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">mean</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.mean, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">Q1</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.q1, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">min</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.min, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">IQR</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.iqr, p)}</span>
      </div>
      ${totalOut > 0 ? `
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">выбросов</span>
        <span class="viz-tooltip-value">${totalOut.toLocaleString("ru-RU")}</span>
      </div>
      ` : ""}
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">n</span>
        <span class="viz-tooltip-value">${hit.count.toLocaleString("ru-RU")}</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  issuesHandle?.update(errorsCount, 0);
  const issuesBadge: HTMLElement | null = issuesHandle?.el ?? null;

  const run: BoxPlotRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    lastState: null,
    observer,
    getXLabel,
    getYLabel,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge,
    redraw,
  };
  runningBoxPlots.set(card.id, run);

  redraw();
  registerProgressRun(card.id, data.length);

  const handle = runProgressiveBoxPlot({
    data,
    onProgress: (state) => {
      run.lastState = state;
      updateProgressRun(card.id, state.processed, state.total);
      redraw();
    },
    onDone: (state) => {
      run.lastState = state;
      finishProgressRun(card.id);
      redraw();

      const elapsed = Math.round(performance.now() - t0);
      console.group(
        `%c[Box plot ${card.id}] готово за ${elapsed} мс`,
        "color:#16a34a;font-weight:bold",
      );
      console.log(`Обработано: ${state.total.toLocaleString("ru-RU")}`);
      console.log(
        `Q1=${state.q1.toFixed(2)} median=${state.median.toFixed(2)} Q3=${state.q3.toFixed(2)}`,
      );
      console.groupEnd();
    },
  });

  run.handle = handle;
}

function stopBoxPlotForCard(cardId: string) {
  const run = runningBoxPlots.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningBoxPlots.delete(cardId);
  unregisterProgressRun(cardId);
}

// ============================================================
// ГРУППОВОЙ BOX PLOT — ИНТЕГРАЦИЯ
// ============================================================
//
// C++ не меняется: каждая категория — отдельный runProgressiveBoxPlot
// со своим P²-состоянием. Рендерер рисует N ящиков на общей шкале,
// чтобы распределения можно было сравнивать между собой.

/** Предохранитель: больше 24 групп не рисуем (остальные — «+K ещё»). */
const MAX_BOX_GROUPS = 24;

interface GroupedBoxPlotRun {
  handles: BoxPlotHandle[];
  states: (BoxPlotChunkResult | null)[];
  canvas: HTMLCanvasElement;
  renderer: GroupedBoxPlotRenderer;
  observer: ResizeObserver;
  getXLabel: () => string;
  getYLabel: () => string;
  getSeriesNames: () => string[];
  tooltip: HTMLDivElement;
  onMove: (e: MouseEvent) => void;
  onLeave: () => void;
  extractionStats: ExtractionStats;
  issuesBadge: HTMLElement | null;
  redraw: () => void;
}

const runningGroupedBoxPlots = new Map<string, GroupedBoxPlotRun>();

function runGroupedBoxPlotForCard(card: VizCard) {
  stopGroupedBoxPlotForCard(card.id);

  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  if (!currentData) return;
  const slotNum = card.settings.slots[0];
  const slotCat = card.settings.slots[1];

  if (!slotNum || !slotCat) {
    body.innerHTML = `
      <div class="viz-stub">
        <div class="viz-stub-title">Выберите колонки</div>
        <div class="viz-stub-sub">Перетащите числовую и категориальную колонки в настройки</div>
      </div>
    `;
    return;
  }

  const t0 = performance.now();
  const rows = currentData.rows;

  console.log(
    `[GroupedBoxPlot DEBUG] start: card=${card.id} viz=${card.vizId} ` +
    `num="${slotNum.name}" cat="${slotCat.name}" rows=${rows.length}`,
  );

  // ---- Один проход: число + категория + статистика ошибок ----
  const tmpData = new Float64Array(rows.length);
  const tmpCat = new Array<string>(rows.length);
  let n = 0;

  const stats: ExtractionStats = {
    totalRows: rows.length,
    valid: 0,
    nulls: 0,
    nans: 0,
    nonNumeric: 0,
    badRows: [],
  };
  const pushBad = (
    rowNumber: number,
    reason: BadRow["reason"],
    rawValue: string,
  ) => {
    if (stats.badRows.length < MAX_BAD_ROWS) {
      stats.badRows.push({ rowNumber, reason, rawValue });
    }
  };

  for (let i = 0; i < rows.length; ++i) {
    const rawNum = rows[i][slotNum.columnIndex];
    const rawCat = rows[i][slotCat.columnIndex];
    const rowNumber = i + 1;

    let num: number;
    if (rawNum == null) {
      stats.nulls++;
      pushBad(rowNumber, "null", "");
      continue;
    }
    if (typeof rawNum === "number") {
      if (!Number.isFinite(rawNum)) {
        stats.nans++;
        pushBad(rowNumber, "nan", String(rawNum));
        continue;
      }
      num = rawNum;
    } else {
      const s = String(rawNum).trim();
      if (s === "") {
        stats.nulls++;
        pushBad(rowNumber, "null", "");
        continue;
      }
      const parsed = Number(s);
      if (!Number.isFinite(parsed)) {
        stats.nonNumeric++;
        pushBad(rowNumber, "nonNumeric", s);
        continue;
      }
      num = parsed;
    }

    if (rawCat == null) continue;
    const catStr = String(rawCat).trim();
    if (catStr === "") continue;

    tmpData[n] = num;
    tmpCat[n] = catStr;
    n++;
    stats.valid++;
  }

  if (n === 0) return;

  // ---- Порядок категорий: ordinal по словарю, иначе по частоте ----
  const catCounts = new Map<string, number>();
  for (let i = 0; i < n; ++i) {
    const c = tmpCat[i];
    catCounts.set(c, (catCounts.get(c) ?? 0) + 1);
  }

  const catColType = currentData.columnTypes[slotCat.columnIndex]?.type;
  let sortedCats: string[];
  if (catColType === "ordinal") {
    const ordered = orderOrdinalValues(Array.from(catCounts.keys()));
    sortedCats =
      ordered ??
      Array.from(catCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
  } else {
    sortedCats = Array.from(catCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
  }

  const topN = card.settings.topN;
  const byTopN = topN > 0 ? sortedCats.slice(0, topN) : sortedCats;
  const categoryNames = byTopN.slice(0, MAX_BOX_GROUPS);
  const hiddenGroupCount = Math.max(0, sortedCats.length - categoryNames.length);

  if (categoryNames.length === 0) return;

  console.log(
    `[GroupedBoxPlot DEBUG] groups: категорий=${sortedCats.length} topN=${topN} ` +
      `рисуем=${categoryNames.length} скрыто=${hiddenGroupCount}`,
    categoryNames,
  );

  // ---- Разбиение на группы (два прохода: счётчики, затем заполнение) ----
  const idxByName = new Map(
    categoryNames.map((name, idx) => [name, idx] as const),
  );
  const perGroupCounts = new Array<number>(categoryNames.length).fill(0);
  const groupIndices = new Int32Array(n);

  for (let i = 0; i < n; ++i) {
    const gi = idxByName.get(tmpCat[i]);
    groupIndices[i] = gi === undefined ? -1 : gi;
    if (gi !== undefined) perGroupCounts[gi]++;
  }

  // P² требует минимум 5 значений — группы меньше пропускаем.
  const groupData: Float64Array[] = [];
  const groupNames: string[] = [];
  for (let g = 0; g < categoryNames.length; ++g) {
    if (perGroupCounts[g] < 5) continue;
    groupData.push(new Float64Array(perGroupCounts[g]));
    groupNames.push(categoryNames[g]);
  }

  if (groupData.length === 0) {
    body.innerHTML = `
      <div class="viz-stub">
        <div class="viz-stub-title">Мало данных</div>
        <div class="viz-stub-sub">Нужно минимум 5 числовых значений в каждой категории</div>
      </div>
    `;
    return;
  }

  console.log(
    `[GroupedBoxPlot DEBUG] groups: после фильтра (<5 значений) групп=${groupNames.length} ` +
      `totalValid=${groupData.reduce((sum, arr) => sum + arr.length, 0)}`,
    groupNames.map((name, i) => `${name}: ${groupData[i].length}`),
  );

  const keptIdx = new Map(groupNames.map((name, idx) => [name, idx] as const));
  const fillPos = new Array<number>(groupData.length).fill(0);

  for (let i = 0; i < n; ++i) {
    const gi = groupIndices[i];
    if (gi < 0) continue;
    const k = keptIdx.get(categoryNames[gi]);
    if (k === undefined) continue;
    groupData[k][fillPos[k]++] = tmpData[i];
  }

  const totalValid = groupData.reduce((sum, arr) => sum + arr.length, 0);

  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new GroupedBoxPlotRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  // Подписи как в renderSettingsContent для boxplot-grouped:
  //   X — категории (yLabelOverride), Y — значения (slotNum.legendText)
  const getXLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return card.settings.yLabelOverride.trim();
  };
  const getYLabel = () => {
    if (!card.settings.showAxisLabels) return "";
    return (slotNum.legendText ?? "").trim();
  };
  const getSeriesNames = (): string[] => groupNames;

  const states: (BoxPlotChunkResult | null)[] = groupData.map(() => null);

  const redraw = () => {
    const run = runningGroupedBoxPlots.get(card.id);
    if (!run) return;

    let processed = 0;
    for (const st of run.states) {
      processed += st?.processed ?? 0;
    }

    console.log(
      `[GroupedBoxPlot DEBUG] redraw: card=${card.id} групп=${run.states.length} ` +
        `processed=${processed}/${totalValid}`,
    );

    try {
      renderer.draw(run.states, {
        categoryNames: groupNames,
        hiddenGroupCount,
        showProgress: false,
        xLabel: getXLabel(),
        yLabel: getYLabel(),
        showLegend: card.settings.showLegend && groupNames.length <= MAX_INLINE_LEGEND_ITEMS,
        seriesNames: groupNames,
        showGrid: card.settings.showGrid,
        showAxisLabels: card.settings.showAxisLabels,
        precision: card.settings.precision,
        processed,
        total: totalValid,
        placeholder: "Готовим первую порцию…",
        scaleMode: card.settings.scaleMode,
        showMean: card.settings.showMean,
        showRawPoints: card.settings.showRawPoints,
        // Сырые данные по группам: groupData[i] ↔ groupNames[i] ↔ states[i].
        rawDataByGroup: groupData,
        notch: card.settings.notch,
      });
    } catch (e) {
      console.error(`[GroupedBoxPlot ${card.id}] redraw draw():`, e);
    }
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(
      e.clientX - rect.left,
      e.clientY - rect.top,
    );
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }

    const p = card.settings.precision;
    const st = runningGroupedBoxPlots.get(card.id)?.states[hit.categoryIndex];
    const upOut = st?.upperOutlierCount ?? 0;
    const loOut = st?.lowerOutlierCount ?? 0;
    const totalOut = upOut + loOut;

    tooltip.innerHTML = `
      <div class="viz-tooltip-title">${escapeHtml(hit.categoryName)}</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">max</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.max, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">Q3</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.q3, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">median</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.median, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">mean</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.mean, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">Q1</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.q1, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">min</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.min, p)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">IQR</span>
        <span class="viz-tooltip-value">${formatNumberPrecise(hit.iqr, p)}</span>
      </div>
      ${totalOut > 0 ? `
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">выбросов</span>
        <span class="viz-tooltip-value">${totalOut.toLocaleString("ru-RU")}</span>
      </div>
      ` : ""}
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">n</span>
        <span class="viz-tooltip-value">${hit.count.toLocaleString("ru-RU")}</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  issuesHandle?.update(errorsCount, 0);
  const issuesBadge: HTMLElement | null = issuesHandle?.el ?? null;

  const run: GroupedBoxPlotRun = {
    handles: [],
    states,
    canvas,
    renderer,
    observer,
    getXLabel,
    getYLabel,
    getSeriesNames,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge,
    redraw,
  };
  runningGroupedBoxPlots.set(card.id, run);

  redraw();
  registerProgressRun(card.id, totalValid);

  // N параллельных rAF-циклов: уменьшаем чанк, чтобы кадр не «толстел».
  const chunkPerFrame = Math.max(
    2000,
    Math.ceil(totalValid / (groupData.length * 100)),
  );

  let doneGroups = 0;

  groupData.forEach((data, g) => {
    const handle = runProgressiveBoxPlot({
      data,
      chunkPerFrame,
      onProgress: (state) => {
        states[g] = state;
        let processed = 0;
        for (const st of states) processed += st?.processed ?? 0;
        console.log(
          `[GroupedBoxPlot DEBUG] onProgress: группа ${g} (${groupNames[g]}) ` +
            `processed=${state.processed}/${state.total} count=${state.count} done=${state.done} ` +
            `итого=${processed}/${totalValid}`,
        );
        updateProgressRun(card.id, processed, totalValid);
        legendBadges.get(card.id)?.update(groupNames.length);
        refreshLinkedLegends(card.id);
        redraw();
      },
      onDone: (state) => {
        states[g] = state;
        doneGroups++;
        console.log(
          `[GroupedBoxPlot DEBUG] onDone: группа ${g} (${groupNames[g]}) ` +
            `count=${state.count} готово=${doneGroups}/${groupData.length}`,
        );
        if (doneGroups >= groupData.length) finishProgressRun(card.id);
        legendBadges.get(card.id)?.update(groupNames.length);
        refreshLinkedLegends(card.id);
        redraw();
      },
    });
    run.handles.push(handle);
  });

  const elapsed = Math.round(performance.now() - t0);
  console.group(
    `%c[Grouped box plot ${card.id}] запущено за ${elapsed} мс`,
    "color:#16a34a;font-weight:bold",
  );
  console.log(`Групп: ${groupData.length} из ${sortedCats.length}`);
  console.log(`Значений: ${totalValid.toLocaleString("ru-RU")}`);
  console.groupEnd();
}

function stopGroupedBoxPlotForCard(cardId: string) {
  const run = runningGroupedBoxPlots.get(cardId);
  if (!run) return;
  for (const h of run.handles) h.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningGroupedBoxPlots.delete(cardId);
  unregisterProgressRun(cardId);
}


const runningBars = new Map<string, BarChartRun>();

function runBarChartForCard(card: VizCard) {
  stopBarChartForCard(card.id);

  if (!currentData) return;
  const slot = card.settings.slots[0];
  if (!slot) return;

  const t0 = performance.now();
  const { values: nums, stats } = extractNumericColumn(
    currentData,
    slot.columnIndex,
  );

  if (nums.length === 0) {
    console.warn(
      `[Bar chart ${card.id}] нет числовых значений в колонке «${slot.name}»`,
    );
    return;
  }

  // ---- Диапазон ----
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < nums.length; ++i) {
    const v = nums[i];
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  if (!isFinite(minV) || !isFinite(maxV)) return;
  if (maxV <= minV) maxV = minV + 1;

  // ---- Бины ----
  const bins = Math.max(1, card.settings.bins);
  const binWidth = (maxV - minV) / bins;

  const catIndices = new Int32Array(nums.length);
  for (let i = 0; i < nums.length; ++i) {
    let b = Math.floor((nums[i] - minV) / binWidth);
    if (b < 0) b = 0;
    if (b >= bins) b = bins - 1;
    catIndices[i] = b;
  }

  console.group(
    `%c[Bar chart ${card.id}] колонка «${slot.name}»`,
    "color:#4a9eff;font-weight:bold",
  );
  console.log(`Числовых значений: ${stats.valid.toLocaleString("ru-RU")}`);
  console.log(`Диапазон: [${formatNumberRu(minV)} … ${formatNumberRu(maxV)}]`);
  console.log(`Бинов: ${bins}`);
  if (card.settings.topN > 0) console.log(`Топ-N: ${card.settings.topN}`);
  console.groupEnd();

  // ---- Canvas ----
  const el = document.getElementById(card.id);
  const body = el?.querySelector(".viz-card-body") as HTMLElement | null;
  if (!body) return;

  body.innerHTML = '<canvas class="viz-canvas-2d"></canvas>';
  const canvas = body.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new BarChartRenderer(canvas);

  const resizeCanvas = () => {
    const r = body.getBoundingClientRect();
    renderer.resize(r.width - 16, r.height - 16);
  };
  resizeCanvas();

  const getXLabel = () => {
    // Ось X — частоты. Подпись хранится в yLabelOverride.
    if (!card.settings.showAxisLabels) return "";
    return card.settings.yLabelOverride.trim();
  };
  const getYLabel = () => {
    // Ось Y — категории (диапазоны). Подпись = legendText слота.
    if (!card.settings.showAxisLabels) return "";
    return (slot.legendText || slot.name).trim();
  };
  const getLegendText = () => {
    if (!card.settings.showLegend) return "";
    return card.settings.legendText.trim() || slot.name;
  };

  /**
   * Пересобирает BarChartData из сырых values.
   * Метки категорий формируются здесь, поэтому всегда
   * используют актуальную точность (card.settings.precision).
   */
  const applyTopN = (valuesArr: number[]): BarChartData => {
    const prec = card.settings.precision;

    // Метки диапазонов — формируем на каждом вызове
    const labels: string[] = [];
    for (let i = 0; i < bins; ++i) {
      const lo = minV + i * binWidth;
      const hi = lo + binWidth;
      labels.push(
        `${formatNumberPrecise(lo, prec)}–${formatNumberPrecise(hi, prec)}`,
      );
    }

    const topN = card.settings.topN;

    if (topN <= 0 || topN >= bins) {
      const cats: BarChartCategory[] = [];
      for (let i = 0; i < bins; ++i) {
        cats.push({ label: labels[i], value: valuesArr[i] });
      }
      return { categories: cats, metricLabel: "Частота" };
    }

    const indexed = valuesArr.map((v, i) => ({ v, i }));
    indexed.sort((a, b) => b.v - a.v);
    const topSet = new Set(indexed.slice(0, topN).map((x) => x.i));
    const keptIdx = Array.from(topSet).sort((a, b) => a - b);

    const cats: BarChartCategory[] = [];
    for (const i of keptIdx) {
      cats.push({ label: labels[i], value: valuesArr[i] });
    }
    return { categories: cats, metricLabel: "Частота" };
  };

  const redraw = () => {
    const run = runningBars.get(card.id);
    if (!run) return;

    const values = run.lastValues ?? new Array(bins).fill(0);
    const data = applyTopN(values);
    run.lastData = data;

    renderer.draw(data, {
      showProgress: false,
      xLabel: getXLabel(),
      yLabel: getYLabel(),
      legendText: getLegendText(),
      showGrid: card.settings.showGrid,
      showAxisLabels: card.settings.showAxisLabels,
      preserveOrder: true,
      precision: card.settings.precision,
      processed: run.processed,
      total: run.total,
    });
  };

  const observer = new ResizeObserver(() => {
    resizeCanvas();
    redraw();
  });
  observer.observe(body);

  // ---------- Tooltip ----------
  const tooltip = document.createElement("div");
  tooltip.className = "viz-tooltip hidden";
  document.body.appendChild(tooltip);

  const onMove = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      tooltip.classList.add("hidden");
      return;
    }
    tooltip.innerHTML = `
      <div class="viz-tooltip-title">диапазон</div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">значения</span>
        <span class="viz-tooltip-value">${escapeHtml(hit.label)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">кол-во</span>
        <span class="viz-tooltip-value">${formatNumberRu(hit.value)}</span>
      </div>
      <div class="viz-tooltip-row">
        <span class="viz-tooltip-label">доля</span>
        <span class="viz-tooltip-value">${(hit.percentage * 100).toFixed(2)}%</span>
      </div>
    `;
    tooltip.style.left = `${e.clientX}px`;
    tooltip.style.top = `${e.clientY}px`;
    tooltip.classList.remove("hidden");
  };

  const onLeave = () => tooltip.classList.add("hidden");

  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseleave", onLeave);

  // ---------- Значок bad rows ----------
  const errorsCount = stats.nulls + stats.nans + stats.nonNumeric;
  const issuesHandle = el ? createIssuesBadge(el, card.id) : null;
  issuesHandle?.update(errorsCount, 0);
  const issuesBadge: HTMLElement | null = issuesHandle?.el ?? null;

  const run: BarChartRun = {
    handle: { cancel: () => {} },
    canvas,
    renderer,
    observer,
    lastData: null,
    lastValues: null,
    processed: 0,
    total: nums.length,
    getXLabel,
    getYLabel,
    tooltip,
    onMove,
    onLeave,
    extractionStats: stats,
    issuesBadge,
    redraw,
  };
  runningBars.set(card.id, run);

  redraw();
  registerProgressRun(card.id, nums.length);

  const handle = runProgressiveBarChart({
    catIndices,
    values: null,
    numCategories: bins,
    onProgress: (state) => {
      run.lastValues = state.values;
      run.processed = state.processed;
      run.total = state.total;
      updateProgressRun(card.id, state.processed, state.total);
      redraw();
    },
    onDone: (state) => {
      run.lastValues = state.values;
      run.processed = state.processed;
      run.total = state.total;
      finishProgressRun(card.id);
      redraw();

      const sum = state.values.reduce((a, b) => a + b, 0);
      const elapsed = Math.round(performance.now() - t0);
      console.group(
        `%c[Bar chart ${card.id}] готово за ${elapsed} мс`,
        "color:#16a34a;font-weight:bold",
      );
      console.log(`Обработано: ${state.total.toLocaleString("ru-RU")}`);
      console.log(`Сумма частот: ${sum.toLocaleString("ru-RU")}`);
      console.log(`Бинов всего: ${state.categories}`);
      if (card.settings.topN > 0)
        console.log(`Показано топ-${card.settings.topN}`);
      console.groupEnd();
    },
  });

  run.handle = handle;
}

function stopBarChartForCard(cardId: string) {
  const run = runningBars.get(cardId);
  if (!run) return;
  run.handle.cancel();
  run.observer.disconnect();
  run.canvas.removeEventListener("mousemove", run.onMove);
  run.canvas.removeEventListener("mouseleave", run.onLeave);
  run.tooltip.remove();
  if (run.issuesBadge) run.issuesBadge.remove();
  runningBars.delete(cardId);
  unregisterProgressRun(cardId);
}

// ============================================================
// СВОРАЧИВАНИЕ ПАНЕЛЕЙ
// ============================================================

document.querySelectorAll(".panel-collapse-btn").forEach((btn) => {
  if (btn.id === "settings-close-btn") return;

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const panelId = btn.getAttribute("data-panel");
    if (!panelId) return;

    const panel = document.getElementById(panelId);
    if (!panel) return;

    panel.classList.toggle("collapsed");
    const isCollapsed = panel.classList.contains("collapsed");
    btn.setAttribute("title", isCollapsed ? "Развернуть" : "Свернуть");
  });
});

// ============================================================
// ГЛОБАЛЬНЫЙ ПЕРЕХВАТ DRAG'А
// ============================================================
//
// Нативный HTML5 drag нужен только элементам списка колонок
// (для переноса в drop-зоны настроек). Всё остальное — тулбар,
// прогресс-бары, карточки, панели — должно игнорировать drag.
//
// CSS уже делает это через -webkit-user-drag: none, но добавляем
// JS-страховку: на случай платформ, где CSS не срабатывает
// (старые браузеры, WebKit-вариации) — принудительно отменяем
// dragstart для всех элементов, кроме колонок.

document.addEventListener(
  "dragstart",
  (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Разрешаем drag только для элементов списка колонок
    if (target.closest('.columns-list li[draggable="true"]')) return;

    e.preventDefault();
  },
  true, // capture-фаза: срабатывает раньше любых пользовательских
  // обработчиков, поэтому никакой drag из тулбара/карточек
  // уже не проскочит
);

// ============================================================
// HMR: ЖИВОЕ ОБНОВЛЕНИЕ РЕНДЕРЕРОВ
// ============================================================
//
// Модули рендереров принимают сами себя (import.meta.hot.accept)
// и присылают сюда свежий модуль через CustomEvent. Мы не перезапускаем
// обработку данных: подменяем только экземпляр рендерера на живых
// карточках и перерисовываем их текущим состоянием.
//
// Это избавляет от full reload, из-за которого Windows выводит
// свёрнутое окно браузера на передний план.

interface RendererHotUpdateDetail {
  type: string;
  /** Свежий ES-модуль рендерера после HMR. */
  module: Record<string, unknown>;
}

function applyRendererHotUpdate(detail: RendererHotUpdateDetail) {
  const mod = detail.module;
  if (!mod) return;

  /** Подменяет рендерер в наборе runs и перерисовывает их. */
  const swap = (
    runs: Iterable<{
      canvas: HTMLCanvasElement;
      redraw: () => void;
      renderer: unknown;
    }>,
    ctor: unknown,
  ) => {
    if (typeof ctor !== "function") return;
    for (const run of runs) {
      run.renderer = new (ctor as new (c: HTMLCanvasElement) => unknown)(
        run.canvas,
      );
      run.redraw();
    }
  };

  switch (detail.type) {
    case "histogram":
      swap(runningHistograms.values(), mod.HistogramRenderer);
      return;
    case "barchart":
      swap(runningBars.values(), mod.BarChartRenderer);
      return;
    case "grouped-histogram":
      swap(runningGroupedHistograms.values(), mod.GroupedHistogramRenderer);
      return;
    case "grouped-barchart":
      swap(runningGroupedBars.values(), mod.GroupedBarChartRenderer);
      return;
    case "boxplot":
      swap(runningBoxPlots.values(), mod.BoxPlotRenderer);
      return;
    case "grouped-boxplot":
      swap(runningGroupedBoxPlots.values(), mod.GroupedBoxPlotRenderer);
      return;
    default:
      return;
  }
}

window.addEventListener("sift:renderer-updated", (e) => {
  const detail = (e as CustomEvent<RendererHotUpdateDetail>).detail;
  if (!detail) return;
  applyRendererHotUpdate(detail);
});

// ============================================================
// СТАРТ
// ============================================================

restoreSession();

// Сохраняем состояние визуализаций при закрытии вкладки.
// IndexedDB-операции могут не успеть завершиться, но дебаунс обычно
// уже сохранил всё заранее — это лишь подстраховка.
window.addEventListener("beforeunload", () => {
  if (saveVizTimer !== null) {
    window.clearTimeout(saveVizTimer);
    saveVizTimer = null;
  }
  void persistVizState();
});

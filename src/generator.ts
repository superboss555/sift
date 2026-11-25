import * as XLSX from "xlsx";

import { generateRows, salesCsvChunks, salesRows, type SaleRow, type GenOptions } from "./lib/sales-data.js";

function rowsToSheet(rows: SaleRow[]): XLSX.WorkSheet {
  const serialized = rows.map((r) => {
    const copy: Record<string, unknown> = { ...r };
    for (const k of Object.keys(copy)) {
      if (typeof copy[k] === "boolean") {
        // Превращаем true/false в Yes/No, чтобы парсер мог определить тип boolean
        copy[k] = copy[k] ? "Yes" : "No";
      }
    }
    return copy;
  });
  return XLSX.utils.json_to_sheet(serialized);
}

function buildXlsxBuffer(rows: SaleRow[]): ArrayBuffer {
  const ws = rowsToSheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Продажи");
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

function downloadBlob(buffer: ArrayBuffer, filename: string, mime: string) {
  const blob = new Blob([buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} ТиБ`;
  if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(2)} ГиБ`;
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

// ============================================================
// DOM
// ============================================================

const rowsInput = document.getElementById("rows") as HTMLInputElement;
const seedInput = document.getElementById("seed") as HTMLInputElement;
const missingSelect = document.getElementById("missing") as HTMLSelectElement;
const seasonalitySelect = document.getElementById(
  "seasonality",
) as HTMLSelectElement;
const btnXlsx = document.getElementById("btn-xlsx") as HTMLButtonElement;
const btnCsv = document.getElementById("btn-csv") as HTMLButtonElement;
const btnSave = document.getElementById("btn-save") as HTMLButtonElement;
const autosaveCheck = document.getElementById("autosave") as HTMLInputElement;
const statsEl = document.getElementById("stats") as HTMLDivElement;
const previewEl = document.getElementById("preview") as HTMLDivElement;
const previewHint = document.getElementById("preview-hint") as HTMLSpanElement;
const errorEl = document.getElementById("error") as HTMLDivElement;

function readOptions(): GenOptions | null {
  const rows = Number(rowsInput.value);
  const seed = Number(seedInput.value);
  const missingRate = Number(missingSelect.value);
  const seasonality = Number(seasonalitySelect.value) === 1;

  if (!Number.isInteger(rows) || rows < 10 || rows > MAX_ROWS) {
    showError("Количество строк должно быть от 10 до " + MAX_ROWS.toLocaleString("ru-RU"));
    return null;
  }
  if (!Number.isFinite(seed)) {
    showError("Seed должен быть числом");
    return null;
  }
  hideError();
  return { rows, seed, missingRate, seasonality };
}

function showError(msg: string) {
  errorEl.textContent = msg;
  errorEl.style.display = "block";
}
function hideError() {
  errorEl.style.display = "none";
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

const PREVIEW_ROWS = 10;

function renderPreview(rows: SaleRow[]) {
  const sample = rows.slice(0, PREVIEW_ROWS);
  const headers = Object.keys(sample[0] ?? {}) as (keyof SaleRow)[];

  const html = `
    <table>
      <thead>
        <tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>
      </thead>
      <tbody>
        ${sample
          .map(
            (row) => `
          <tr>${headers
            .map((h) => {
              const v = row[h];
              if (v == null) return `<td class="empty">—</td>`;
              return `<td>${escapeHtml(String(v))}</td>`;
            })
            .join("")}</tr>
        `,
          )
          .join("")}
      </tbody>
    </table>
  `;
  previewEl.innerHTML = html;
  previewHint.textContent = `Первые ${sample.length} из ${rows.length.toLocaleString("ru-RU")}`;
}

async function saveDatasetToProject(
  buffer: ArrayBuffer,
  filename: string,
): Promise<void> {
  try {
    const res = await fetch("/api/save-dataset", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Filename": filename,
      },
      body: buffer,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Сервер ответил ${res.status}: ${text}`);
    }
    const json = (await res.json()) as { path: string; size: number };
    showSaved(json.path, json.size);
  } catch (err) {
    throw new Error(`Не удалось сохранить: ${(err as Error).message}`);
  }
}

function showSaved(path: string, size: number) {
  errorEl.style.display = "none";
  let saved = document.getElementById("saved-message");
  if (!saved) {
    saved = document.createElement("div");
    saved.id = "saved-message";
    saved.className = "gen-saved";
    statsEl.parentElement?.appendChild(saved);
  }
  saved.innerHTML = `Файл сохранён: <code>${escapeHtml(path)}</code> · ${formatBytes(size)}`;
}

const MAX_ROWS = 100_000_000_000;
rowsInput.max = String(MAX_ROWS);
document.getElementById("rows-limit")!.textContent = "От 10 до " + MAX_ROWS.toLocaleString("ru-RU") + " строк в CSV";
const EXCEL_ROWS = 1_048_575;
const progress = document.getElementById("export-progress") as HTMLProgressElement;
const exportStatus = document.getElementById("export-status")!;
const cancel = document.getElementById("cancel-export") as HTMLButtonElement;
let task: AbortController | undefined;

function setBusy(busy: boolean) {
  for (const input of [rowsInput, seedInput, missingSelect, seasonalitySelect, btnCsv]) input.disabled = busy;
  btnXlsx.disabled = btnSave.disabled = busy || Number(rowsInput.value) > EXCEL_ROWS;
}

function regenerate() {
  const options = readOptions();
  if (!options) return;
  const sample: SaleRow[] = [];
  for (const row of salesRows(options, true)) {
    sample.push(row);
    if (sample.length === PREVIEW_ROWS) break;
  }
  renderPreview(sample);
  previewHint.textContent = "Первые 10 строк CSV";
  statsEl.textContent = options.rows.toLocaleString("ru-RU") + " строк · " + Object.keys(sample[0]).length + " столбца"
    + (options.rows > EXCEL_ROWS ? " · Только CSV" : "");
  if (options.rows > EXCEL_ROWS) {
    const sampleRows = 128;
    const sampleChunk = salesCsvChunks({ ...options, rows: sampleRows }).next().value;
    if (sampleChunk) {
      const headerBytes = sampleChunk.bytes.indexOf(10) + 1;
      const averageRowBytes = (sampleChunk.bytes.byteLength - headerBytes) / sampleRows;
      const extraIdDigits = Math.max(0, String(options.rows).length - 6);
      const estimatedBytes = headerBytes + (averageRowBytes + extraIdDigits) * options.rows;
      statsEl.textContent += " · Оценка размера CSV: " + formatBytes(estimatedBytes);
    }
  }
  setBusy(false);
  exportStatus.textContent = "";
  document.getElementById("saved-message")?.remove();
  if (autosaveCheck.checked && options.rows <= EXCEL_ROWS) void exportExcel(true);
}

function runWhenPainted() {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

async function exportExcel(save: boolean) {
  const options = readOptions();
  if (!options || task || options.rows > EXCEL_ROWS) return;
  setBusy(true);
  exportStatus.textContent = "Подготовка XLSX…";
  await runWhenPainted();
  try {
    const filename = "sift-sales-" + options.rows + "-seed" + options.seed + ".xlsx";
    const buffer = buildXlsxBuffer(generateRows(options));
    if (save) await saveDatasetToProject(buffer, filename);
    else downloadBlob(buffer, filename, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    exportStatus.textContent = "XLSX подготовлен · " + formatBytes(buffer.byteLength);
  } catch (error) {
    showError("Не удалось подготовить XLSX. Для большого набора выберите CSV. " + (error as Error).message);
    exportStatus.textContent = "";
  } finally {
    setBusy(false);
  }
}

type SavePicker = (options: {
  id: string;
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

async function exportCsv() {
  const options = readOptions();
  if (!options || task) return;
  const filename = "sift-sales-" + options.rows + "-seed" + options.seed + ".csv";
  const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (!picker && options.rows > 50_000) {
    showError("Для больших CSV откройте генератор в Edge на localhost. Там можно указать папку записи.");
    return;
  }
  const controller = new AbortController();
  task = controller;
  setBusy(true);
  let stream: FileSystemWritableFileStream | undefined;
  try {
    if (picker) {
      const handle = await picker.call(window, {
        id: "sift-sales-csv", suggestedName: filename,
        types: [{ description: "CSV", accept: { "text/csv": [".csv"] } }],
      });
      stream = await handle.createWritable();
    }
    progress.hidden = false;
    progress.max = options.rows;
    progress.value = 0;
    cancel.hidden = false;
    let bytesWritten = 0;
    const fallback: BlobPart[] = [];
    for (const chunk of salesCsvChunks(options)) {
      controller.signal.throwIfAborted();
      if (stream) await stream.write(chunk.bytes);
      else fallback.push(chunk.bytes);
      bytesWritten += chunk.bytes.byteLength;
      progress.value = chunk.rows;
      exportStatus.textContent = chunk.rows.toLocaleString("ru-RU") + " из "
        + options.rows.toLocaleString("ru-RU") + " · " + formatBytes(bytesWritten);
      if (!stream) await runWhenPainted();
    }
    controller.signal.throwIfAborted();
    cancel.hidden = true;
    if (stream) await stream.close();
    else downloadBlob(await new Blob(fallback, { type: "text/csv" }).arrayBuffer(), filename, "text/csv");
    exportStatus.textContent = "CSV сохранён · " + formatBytes(bytesWritten);
  } catch (error) {
    await stream?.abort().catch(() => {});
    if ((error as Error).name === "AbortError") exportStatus.textContent = "Сохранение CSV отменено";
    else {
      exportStatus.textContent = "";
      showError("Не удалось сохранить CSV: " + (error as Error).message);
    }
  } finally {
    task = undefined;
    progress.hidden = true;
    cancel.hidden = true;
    setBusy(false);
  }
}

btnXlsx.addEventListener("click", () => void exportExcel(false));
btnSave.addEventListener("click", () => void exportExcel(true));
btnCsv.addEventListener("click", () => void exportCsv());
cancel.addEventListener("click", () => task?.abort());
for (const field of [rowsInput, seedInput, missingSelect, seasonalitySelect]) {
  field.addEventListener("change", regenerate);
}
regenerate();

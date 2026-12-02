import * as XLSX from "xlsx";
import { reportIssue } from "./lib/diagnostics.js";

const salesTab = document.querySelector<HTMLButtonElement>("#gen-sales-tab")!;
const workbookTab = document.querySelector<HTMLButtonElement>("#gen-workbook-tab")!;
const tabs = [salesTab, workbookTab];

function showTab(active: HTMLButtonElement) {
  document.getElementById("gen-sales-tagline")!.hidden = active !== salesTab;
  document.getElementById("gen-workbook-tagline")!.hidden = active !== workbookTab;
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")!)!.hidden = !selected;
  }
}

for (const tab of tabs) {
  tab.addEventListener("click", () => showTab(tab));
  tab.addEventListener("keydown", event => {
    let target: HTMLButtonElement;
    if (event.key === "Home") target = salesTab;
    else if (event.key === "End") target = workbookTab;
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") target = tab === salesTab ? workbookTab : salesTab;
    else return;
    event.preventDefault();
    showTab(target);
    target.focus();
  });
}

const regions = ["Москва", "Казань", "Самара", "Воронеж", "Пермь"];
const carriers = ["СДЭК", "Почта России", "Самовывоз"];
const randomInt = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1));

function makeTable(kind: "orders" | "delivery", count: number, firstId: number) {
  const rows: (string | number)[][] = kind === "orders"
    ? [["ID заказа", "Регион", "Сумма"]]
    : [["ID заказа", "Служба доставки", "Дней в пути"]];
  for (let row = 0; row < count; row++) {
    const id = "ЗК-" + (firstId + row);
    if (kind === "orders") rows.push([id, regions[randomInt(0, regions.length - 1)], randomInt(250, 25000)]);
    else rows.push([id, carriers[randomInt(0, carriers.length - 1)], randomInt(1, 14)]);
  }
  return rows;
}

const form = document.querySelector<HTMLFormElement>("#workbook-form")!;
const status = document.getElementById("workbook-status")!;
const summary = document.getElementById("workbook-summary")!;
const readNumber = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!.valueAsNumber;

form.addEventListener("submit", event => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const sheets = readNumber("workbook-sheets");
  const tables = readNumber("workbook-tables");
  const min = readNumber("workbook-min-rows");
  const max = readNumber("workbook-max-rows");
  if (min > max) {
    status.textContent = "Минимум строк должен быть меньше максимума или равен ему.";
    reportIssue("SIFT_GENERATOR_RANGE", "Параметры книги Excel", status.textContent);
    return;
  }
  const equal = document.querySelector<HTMLInputElement>("#workbook-equal-rows")!.checked;
  const matchedCount = equal ? randomInt(min, max) : undefined;
  const book = XLSX.utils.book_new();
  const counts: { sheet: string; table: number; kind: string; rows: number }[] = [];

  try {
    for (let sheetIndex = 0; sheetIndex < sheets; sheetIndex++) {
      const sheet = XLSX.utils.aoa_to_sheet([]);
      const name = "Месяц " + (sheetIndex + 1);
      let top = 0;
      let pairHeight = 0;
      for (let tableIndex = 0; tableIndex < tables; tableIndex++) {
        const side = tableIndex % 2;
        const kind = side ? "delivery" : "orders";
        const rows = sheetIndex === 0 && tableIndex < 2 && matchedCount !== undefined
          ? matchedCount : randomInt(min, max);
        const firstId = (sheetIndex + 1) * 10000 + Math.floor(tableIndex / 2) * 1000;
        const data = makeTable(kind, rows, firstId);
        XLSX.utils.sheet_add_aoa(sheet, data, { origin: { r: top, c: side * 5 } });
        counts.push({ sheet: name, table: tableIndex + 1, kind: side ? "Доставки" : "Заказы", rows });
        pairHeight = Math.max(pairHeight, data.length);
        if (side) {
          top += pairHeight + 2;
          pairHeight = 0;
        }
      }
      XLSX.utils.book_append_sheet(book, sheet, name);
    }
    const name = `sift-tables-${sheets}x${tables}.xlsx`;
    XLSX.writeFile(book, name, { compression: true });
    summary.innerHTML = `<table>
      <thead><tr><th scope="col">Лист</th><th scope="col">Таблица</th><th scope="col">Данные</th><th scope="col">Строк</th></tr></thead>
      <tbody>${counts.map(entry => `<tr><td>${entry.sheet}</td><td>${entry.table}</td><td>${entry.kind}</td><td>${entry.rows}</td></tr>`).join("")}</tbody>
    </table>`;
    summary.hidden = false;
    status.textContent = "Подготовлен файл " + name;
  } catch (error) {
    status.textContent = "Не удалось создать книгу. " + (error as Error).message;
    reportIssue("SIFT_GENERATOR_WORKBOOK", "Генерация книги Excel", error);
  }
});

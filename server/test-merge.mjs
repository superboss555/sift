import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createServer } from "vite";
import * as XLSX from "xlsx";

const cache = resolve("node_modules/.cache");
await mkdir(cache, { recursive: true });
const directory = await mkdtemp(join(cache, "merge-test-"));
const executable = resolve(process.argv[2] ?? join(cache, "sift-native/Release", process.platform === "win32" ? "sift-native.exe" : "sift-native"));
const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: "custom", ssr: { noExternal: ["xlsx"] } });

try {
  const { MergeRows } = await vite.ssrLoadModule("/server/merge-rows.ts");
  const { mergeFingerprint } = await vite.ssrLoadModule("/server/merge-input.ts");
  const { validateMergePlan } = await vite.ssrLoadModule("/server/merge-plan.ts");
  const { previewWorkbook } = await vite.ssrLoadModule("/server/workbook-preview.ts");
  const id = "id", amount = "amount", days = "days", region = "region";
  const column = (name, type) => ({ name, type, numericRatio: type === "numeric" ? 1 : 0 });
  const leftColumns = [column(id, "string"), column(region, "string"), column(amount, "numeric")];
  const rightColumns = [column(id, "string"), column(days, "numeric")];
  const leftPath = join(directory, "orders.csv");
  const rightPath = join(directory, "delivery.xlsx");
  const source = (table, file, format, columns, sheet, range) => ({
    table, file, format, columns, sheet, range, delimiter: format === "csv" ? "," : "", hasHeaders: true, dropFirstRow: false,
  });
  await writeFile(leftPath, "id,region,amount\n001,РФ,100\n1,UA,200\nX,РФ,300\n");
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["id", "days"], ["1", 3], [], [], ["001", 0],
  ]), "Delivery");
  const typed = XLSX.utils.aoa_to_sheet([
    ["ID", "Date", "Paid", "Amount"],
    ["T1", new Date("2026-11-01T00:00:00.000Z"), true, null],
  ]);
  typed.B2.z = "yyyy-mm-dd";
  typed.D2 = { t: "e", v: 7 };
  typed["!ref"] = "A1:D2";
  XLSX.utils.book_append_sheet(book, typed, "Typed");
  await writeFile(rightPath, XLSX.write(book, { bookType: "xlsx", type: "buffer", bookSST: true }));
  const files = new Map();
  for (const [key, path] of [["left-file", leftPath], ["right-file", rightPath]]) {
    const info = await stat(path);
    files.set(key, { id: key, path, fileBytes: info.size, fingerprint: mergeFingerprint(info) });
  }
  const base = {
    version: 1,
    sources: [
      source("orders", "left-file", "csv", leftColumns),
      source("deliveries", "right-file", "xlsx", rightColumns, "Delivery", "A1:B5"),
    ],
    groups: [],
    recipe: { base: "orders", mode: "join", fields: [
      { table: "orders", column: 0 }, { table: "orders", column: 1 },
      { table: "orders", column: 2 }, { table: "deliveries", column: 1 },
    ], append: [], joins: [{ table: "deliveries", left: 0, right: 0, keyType: "text" }], keepUnmatched: true, allowMultiple: false },
    columns: [...leftColumns, rightColumns[1]],
    clean: {},
    edits: [],
  };
  async function collect(plan, options = {}) {
    const execution = await MergeRows.open(validateMergePlan(plan), files, {
      directory, executable, memoryBytes: 16 * 1024 ** 2, signal: new AbortController().signal, ...options,
    });
    try {
      const rows = [];
      for await (const row of execution.rows()) rows.push(row);
      return { rows, joins: execution.joins, removed: execution.removed, progress: { ...execution.progress } };
    } finally {
      await execution.close();
    }
  }
  const stitched = await collect(base);
  const typedPreview = await previewWorkbook(rightPath, directory, new AbortController().signal, false,
    { sheet: "Typed", range: "A1:D2", options: { hasHeaders: true } });
  assert.deepEqual(typedPreview.tables[0].data.rows, [["T1", "2026-11-01", "true", "#DIV/0!"]]);
  assert.deepEqual(stitched.rows.map(row => row.values), [
    ["001", "РФ", "100", 0], ["1", "UA", "200", 3], ["X", "РФ", "300", null],
  ]);
  assert.equal(stitched.rows[0].id, "orders:2|deliveries:5");
  assert.deepEqual(stitched.joins, [{ table: "deliveries", matched: 2, unmatched: 1, empty: 0, multiple: 0 }]);
  const changed = await collect({ ...base, recipe: { ...base.recipe, keepUnmatched: false },
    clean: { invalid: true, duplicates: true }, sort: { column: 2, descending: false },
    edits: [{ row: stitched.rows[1].id, column: 2, value: 50 }] });
  assert.deepEqual(changed.rows.map(row => row.values), [["1", "UA", 50, 3], ["001", "РФ", "100", 0]]);
  await assert.rejects(collect({ ...base, sources: [{ ...base.sources[0], file: ".." }, base.sources[1]] }), /Некорректная схема/);

  const diskPath = join(directory, "disk.csv");
  const diskRows = Array.from({ length: 70000 }, (_, i) => ["Q-" + i, String((i * 31) % 99)]);
  await writeFile(diskPath, "id,days\n" + diskRows.map(row => row.join(",")).join("\n") + "\n001,0\n");
  const diskInfo = await stat(diskPath);
  files.set("disk-file", { id: "disk-file", path: diskPath, fileBytes: diskInfo.size, fingerprint: mergeFingerprint(diskInfo) });
  const diskSource = source("deliveries", "disk-file", "csv", rightColumns);
  const spillPlan = { ...base, sources: [base.sources[0], diskSource] };
  let peakWork = 0;
  const spill = await collect(spillPlan, { control: report => { peakWork = Math.max(peakWork, report.workBytes); } });
  assert.ok(peakWork > 0);
  assert.equal(spill.rows[0].values[3], "0");
  await assert.rejects(collect(spillPlan, { maxWorkBytes: 4096 }), /рабочем диске|предел места/);
  const manyPath = join(directory, "many.csv");
  await writeFile(manyPath, "id,days\n" + Array.from({ length: 250 }, (_, day) => "001," + day).join("\n") + "\n");
  const manyInfo = await stat(manyPath);
  files.set("many-file", { id: "many-file", path: manyPath, fileBytes: manyInfo.size, fingerprint: mergeFingerprint(manyInfo) });
  const manyPlan = { ...base, sources: [base.sources[0], { ...diskSource, file: "many-file" }],
    recipe: { ...base.recipe, keepUnmatched: false } };
  await assert.rejects(collect(manyPlan), /ключ «001» найден 250/);
  manyPlan.recipe.allowMultiple = true;
  const repeated = await collect({ ...manyPlan, edits: [{ row: "orders:2|deliveries:3", column: 3, value: 250 }] });
  assert.equal(repeated.rows.length, 250);
  assert.deepEqual(repeated.rows.slice(0, 3).map(row => row.values[3]), ["0", 250, "2"]);
  assert.equal(repeated.rows.at(-1).values[3], "249");
  const sortPlan = {
    ...base, sources: [diskSource], columns: rightColumns, clean: { duplicates: true },
    recipe: { base: "deliveries", mode: "single", fields: [0, 1].map(column => ({ table: "deliveries", column })),
      append: [], joins: [], keepUnmatched: true, allowMultiple: false },
    sort: { column: 1, descending: true },
  };
  const sorted = await collect(sortPlan);
  assert.deepEqual(sorted.rows.map(row => row.values), [...diskRows, ["001", "0"]].sort((a, b) => Number(b[1]) - Number(a[1])));
  const cancelled = new AbortController();
  await assert.rejects(collect(spillPlan, { signal: cancelled.signal, control: () => cancelled.abort() }), { name: "AbortError" });
  assert.deepEqual((await readdir(directory)).sort(), [basename(rightPath), basename(leftPath), basename(diskPath), basename(manyPath)].sort());

  const child = spawn(executable, ["scan-rows", "4", ",", "0", "2", "0", "400", "4", "-1", "-1", "month", "-1", "-1",
    "ranking 1 2 0"], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const ended = new Promise(resolve => child.once("close", resolve));
  for (const { values } of stitched.rows) {
    child.stdin.write(Buffer.of(1));
    for (const cell of values) {
      const data = Buffer.from(String(cell ?? ""));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(data.length);
      child.stdin.write(size);
      child.stdin.write(data);
    }
  }
  child.stdin.end(Buffer.of(0));
  const snapshots = [];
  for await (const line of createInterface({ input: child.stdout })) snapshots.push(JSON.parse(line));
  assert.equal(await ended, 0);
  const final = snapshots.at(-1);
  assert.equal(final.done, true);
  assert.deepEqual(final.histogram.counts, [0, 1, 1, 1]);
  assert.equal(final.rows, 3);
  assert.equal(snapshots[0].rows, 1);
  await writeFile(leftPath, "id,region,amount\nX,РФ,160\n");
  await assert.rejects(collect(base), /изменился или был перемещён/);
  console.log("Native merge: shared strings, late key, zero, code identity, edits, external sort, disk index, low disk, cancellation, versioning and C++ snapshots verified");
} finally {
  await vite.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

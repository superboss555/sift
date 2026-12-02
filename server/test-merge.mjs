import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { createServer } from "vite";
import * as XLSX from "xlsx";

const cache = resolve("node_modules/.cache");
await mkdir(cache, { recursive: true });
const directory = await mkdtemp(join(cache, "merge-test-"));
const executable = resolve(process.argv[2] ?? join(cache, "sift-native/Release", process.platform === "win32" ? "sift-native.exe" : "sift-native"));
const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: "custom", ssr: { noExternal: ["xlsx"] } });

try {
  const { MergeRows, mergeDiskFull } = await vite.ssrLoadModule("/server/merge-rows.ts");
  const { mergeFingerprint } = await vite.ssrLoadModule("/server/merge-input.ts");
  const { validateMergePlan } = await vite.ssrLoadModule("/server/merge-plan.ts");
  const { deliverMergedRows, MergeArchive, mergePreview, MERGE_RETENTION_MS } = await vite.ssrLoadModule("/server/merge-workspace.ts");
  const { previewWorkbook } = await vite.ssrLoadModule("/server/workbook-preview.ts");
  const { planAppend, sameAppendSchema } = await vite.ssrLoadModule("/src/lib/column-alignment.ts");
  const { inferColumnTypes } = await vite.ssrLoadModule("/src/lib/loader.ts");
  const table = (headers, rows) => ({ headers, rows, hasHeaders: true, columnTypes: inferColumnTypes(headers, rows) });
  const january = table(["id", "amount", "date"], [["A", 5, "2026-01-01"]]);
  const february = table(["date", "ID", "amount"], [["2026-02-02", "B", "20"]]);
  const unrelated = table(["date", "ID", "amount"], [["2026-03-03", "C", "paid"]]);
  assert.equal(sameAppendSchema(january, february), true);
  assert.equal(sameAppendSchema(january, unrelated), false);
  assert.equal(sameAppendSchema(january, { ...february, hasHeaders: false }), false);
  assert.equal(sameAppendSchema(january, { ...february, headers: ["date", "ID", "id"] }), false);
  const appendTables = new Map([["jan", january], ["feb", february], ["unrelated", unrelated]]);
  const appended = planAppend("jan", ["feb"], appendTables, () => true, new Map());
  assert.equal(appended.fields.length, 3);
  assert.deepEqual(appended.append[0].columns, [1, 2, 0]);
  const separate = planAppend("jan", ["feb"], appendTables, () => true, new Map([["feb:2", "new"]]));
  assert.equal(separate.fields.length, 4);
  const conflicts = planAppend("jan", ["unrelated", "feb"], appendTables, () => true, new Map());
  assert.equal(conflicts.append[0].columns[1], -1);
  assert.equal(conflicts.append[1].columns[1], 2);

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
  const readings = [];
  const stitched = await collect(base, { control: report => { readings.push(report); } });
  const totalInput = [...files.values()].reduce((total, file) => total + file.fileBytes, 0);
  assert.ok(readings.some(report => report.processedInput > 0 && report.processedInput < totalInput));
  for (const [i, report] of readings.entries()) {
    assert.equal(report.totalInput, totalInput);
    assert.ok(report.processedInput >= (readings[i - 1]?.processedInput ?? 0) && report.processedInput <= totalInput);
  }
  assert.equal(stitched.progress.processedInput, totalInput);
  const archiveDirectory = join(directory, "archive");
  await mkdir(archiveDirectory);
  const firstId = randomUUID();
  const secondId = randomUUID();
  const archived = { id: firstId, name: "Итоговая таблица", plan: base, files: [...files.values()], directory,
    preview: { rows: stitched.rows, joins: stitched.joins, removed: stitched.removed, complete: true, bytes: totalInput, workBytes: 0 } };
  await writeFile(join(archiveDirectory, "merge.json"), JSON.stringify(archived));
  const archive = new MergeArchive(archiveDirectory);
  assert.equal((await archive.load(firstId)).id, firstId);
  await archive.save({ ...archived, id: secondId });
  await archive.update(firstId, saved => { saved.layout = { workspaceId: firstId, cards: [], savedAt: Date.now() }; });
  assert.equal((await archive.load(firstId)).layout.workspaceId, firstId);
  assert.deepEqual(new Set((await archive.list()).map(saved => saved.id)), new Set([firstId, secondId]));
  const old = new Date(Date.now() - MERGE_RETENTION_MS - 3600 * 1000);
  const secondPath = join(archiveDirectory, "merges", secondId + ".json");
  await utimes(secondPath, old, old);
  assert.equal((await archive.list(secondId)).length, 2);
  await archive.touch(secondId, true);
  assert.equal((await archive.list()).length, 2);
  await utimes(secondPath, old, old);
  const expiredCheckpoint = archive.checkpointPath(secondId, "viz-card-1");
  await writeFile(expiredCheckpoint, "expired");
  assert.deepEqual((await archive.list()).map(saved => saved.id), [firstId]);
  await assert.rejects(stat(secondPath), { code: "ENOENT" });
  await assert.rejects(stat(expiredCheckpoint), { code: "ENOENT" });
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
  assert.deepEqual((await readdir(directory)).sort(), ["archive", basename(rightPath), basename(leftPath), basename(diskPath), basename(manyPath)].sort());

  const duplicatesPath = join(directory, "duplicates.csv");
  const longValue = "x".repeat(1024);
  const uniqueRows = Array.from({ length: 200 }, (_, i) => [String(i + 1), longValue]);
  const duplicateRows = [uniqueRows[0], ["1.0", longValue], ...uniqueRows.slice(1)];
  await writeFile(duplicatesPath, "amount,region\n" + duplicateRows.map(row => row.join(",")).join("\n") + "\n");
  const duplicatesInfo = await stat(duplicatesPath);
  files.set("duplicates-file", { id: "duplicates-file", path: duplicatesPath,
    fileBytes: duplicatesInfo.size, fingerprint: mergeFingerprint(duplicatesInfo) });
  const duplicateColumns = [leftColumns[2], leftColumns[1]];
  const duplicatesPlan = validateMergePlan({ ...sortPlan, sort: undefined, columns: duplicateColumns,
    sources: [source("deliveries", "duplicates-file", "csv", duplicateColumns)] });
  const beforeDeduplication = (await readdir(directory)).sort();
  await assert.rejects(collect(duplicatesPlan, { maxWorkBytes: 64 * 1024 }), error => {
    assert.match(error.message, /Освободите место или выберите другую рабочую папку/);
    assert.ok(mergeDiskFull(error.cause), "The original SQLite disk-full error should be preserved");
    return true;
  });
  assert.deepEqual((await readdir(directory)).sort(), beforeDeduplication);
  const preview = await mergePreview(duplicatesPlan, files, {
    directory, executable, memoryBytes: 16 * 1024 ** 2, signal: new AbortController().signal,
  });
  assert.equal(preview.complete, false);
  assert.deepEqual(preview.rows.map(row => row.values), uniqueRows.slice(0, 30));
  assert.deepEqual((await readdir(directory)).sort(), beforeDeduplication);
  const cancelledDeduplication = new AbortController();
  await assert.rejects(collect(duplicatesPlan, { signal: cancelledDeduplication.signal, control: report => {
    if (report.stage === "charts") cancelledDeduplication.abort();
  } }), { name: "AbortError" });
  assert.deepEqual((await readdir(directory)).sort(), beforeDeduplication);
  const retried = await collect(duplicatesPlan, { maxWorkBytes: 4 * 1024 ** 2 });
  assert.deepEqual(retried.rows.map(row => row.values), uniqueRows);
  assert.equal(retried.rows[0].id, "deliveries:2");
  assert.equal(retried.removed.duplicates, 1);
  assert.deepEqual((await readdir(directory)).sort(), beforeDeduplication);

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

  const appendedPlan = validateMergePlan({
    ...base, sources: [base.sources[0], { ...diskSource, file: "many-file" }], columns: [leftColumns[2]],
    recipe: { ...base.recipe, mode: "append", fields: [{ table: "orders", column: 2 }],
      append: [{ table: "deliveries", columns: [1] }], joins: [] },
  });
  function worker(path, key) {
    const scan = spawn(executable, ["scan-rows", "1", ",", "0", "0", "0", "400", "4",
      "-1", "-1", "month", "-1", "-1", "--merge-checkpoint", path, key], { windowsHide: true });
    const closed = new Promise(resolve => scan.once("close", resolve));
    const lines = createInterface({ input: scan.stdout, crlfDelay: Infinity });
    const readings = [];
    let onPacket;
    const ready = Promise.race([
      new Promise(resolve => lines.once("line", line => resolve(JSON.parse(line)))),
      closed.then(() => { throw new Error("Merged worker closed before announcing its checkpoint"); }),
    ]);
    lines.on("line", line => {
      const reading = JSON.parse(line);
      if (reading.type === "merge-csv") onPacket?.(reading);
      else readings.push(reading);
    });
    scan.stdin.on("error", () => {});
    return { scan, closed, ready, readings, request(frame) {
      return new Promise((resolve, reject) => {
        onPacket = resolve;
        scan.stdin.write(frame, error => { if (error) reject(error); });
      });
    } };
  }
  function packet(kind, value) {
    const bytes = Buffer.from(value);
    const head = Buffer.alloc(5);
    head[0] = kind;
    head.writeUInt32LE(bytes.length, 1);
    return Buffer.concat([head, bytes]);
  }
  async function interrupt(path, key, values, cursor) {
    const prior = worker(path, key);
    assert.equal((await prior.ready).rows, 0);
    prior.scan.stdin.write(Buffer.concat([...values.map(value => packet(1, String(value))), packet(2, cursor)]));
    try {
      for (let i = 0; i < 100 && !await stat(path).catch(() => undefined); i++) await wait(10);
      assert.ok((await stat(path)).size > 0);
    } finally {
      prior.scan.kill();
      await prior.closed;
    }
  }
  const signal = new AbortController().signal;
  const execution = { directory, executable, memoryBytes: 16 * 1024 ** 2, signal };
  const append = await MergeRows.open(appendedPlan, files, execution);
  const physical = append.rows();
  const prefix = [];
  let savedCursor;
  try {
    for (let i = 0; i < 4; i++) prefix.push((await physical.next()).value.values[0]);
    assert.equal(append.position.pass, 1);
    assert.equal(append.position.position, 2);
    assert.ok(append.position.offset > 0);
    savedCursor = JSON.stringify({ cursor: append.position, bytes: append.progress.bytes,
      input: append.progress.processedInput, total: append.progress.totalInput });
  } finally {
    await physical.return();
    await append.close();
  }
  const checkpoint = archive.checkpointPath(firstId, "viz-card-1");
  await interrupt(checkpoint, "append", prefix, savedCursor);
  const next = worker(checkpoint, "append");
  const restored = await next.ready;
  assert.equal(restored.rows, 4);
  assert.equal(restored.cursor, savedCursor);
  assert.equal(restored.directCsv, true);
  let firstInput;
  let directRows = 0;
  await deliverMergedRows({ ...archived, plan: appendedPlan, files: [...files.values()] },
    { ...execution, portionRows: () => 13, control: progress => {
      firstInput ??= progress.inputRows;
      if (progress.directCsv) directRows = progress.rows;
    } },
    new Map([[next.scan.stdin, [0]]]),
    new Map([[next.scan.stdin, { ...JSON.parse(restored.cursor), rows: restored.rows }]]), next.request);
  assert.equal(await next.closed, 0);
  assert.equal(firstInput, 4);
  assert.equal(directRows, 253);
  assert.equal(next.readings.at(-1).rows, 253);
  assert.deepEqual(next.readings.at(-1).histogram.counts, [100, 101, 51, 1]);
  const finished = worker(checkpoint, "append");
  assert.equal((await finished.ready).done, true);
  assert.equal(await finished.closed, 0);
  assert.equal(finished.readings.at(-1).rows, 253);
  const joinCheckpoint = archive.checkpointPath(firstId, "viz-card-2");
  await interrupt(joinCheckpoint, "sorted-join", [300], "{}");
  const joined = worker(joinCheckpoint, "sorted-join");
  assert.equal((await joined.ready).rows, 1);
  await deliverMergedRows({ ...archived, plan: { ...base, sort: { column: 2, descending: true } } }, execution,
    new Map([[joined.scan.stdin, [2]]]), new Map([[joined.scan.stdin, { rows: 1 }]]));
  assert.equal(await joined.closed, 0);
  assert.equal(joined.readings.at(-1).rows, 3);
  assert.deepEqual(joined.readings.at(-1).histogram.counts, [0, 1, 1, 1]);

  const commaPath = join(directory, "кириллица.csv");
  const commaText = 'id;amount\r\nА;"\u00a0+1,25e2\u202f"\r\nB;"\n2,50\n"\r\nC\r\nD;3,0\r\n';
  await writeFile(commaPath, commaText);
  const commaInfo = await stat(commaPath);
  files.set("comma-file", { id: "comma-file", path: commaPath, fileBytes: commaInfo.size, fingerprint: mergeFingerprint(commaInfo) });
  const commaSource = { ...source("decimal", "comma-file", "csv", rightColumns), delimiter: ";" };
  const hybridPlan = validateMergePlan({ ...appendedPlan,
    sources: [base.sources[1], commaSource],
    recipe: { ...appendedPlan.recipe, base: "deliveries", fields: [{ table: "deliveries", column: 1 }],
      append: [{ table: "decimal", columns: [1] }] },
  });
  const hybrid = { ...archived, plan: hybridPlan, files: [...files.values()] };
  async function aggregateHybrid(direct) {
    const job = worker(join(directory, "hybrid-" + direct), "hybrid");
    await job.ready;
    await deliverMergedRows(hybrid, { ...execution, portionRows: () => 2 }, new Map([[job.scan.stdin, [0]]]),
      new Map([[job.scan.stdin, { rows: 0 }]]), direct ? job.request : undefined);
    assert.equal(await job.closed, 0);
    const { rows, histogram } = job.readings.at(-1);
    return { rows, histogram };
  }
  const direct = await aggregateHybrid(true);
  assert.deepEqual(direct, await aggregateHybrid(false));
  assert.equal(direct.rows, 8);
  assert.equal(direct.histogram.counts[1], 1);
  assert.equal(direct.histogram.missing, 3);

  const interruptedPath = join(directory, "interrupted.csv");
  const fakeReader = join(directory, "reader.cjs");
  await writeFile(interruptedPath, "amount\n10\n20\n30\n");
  await writeFile(fakeReader, `
    const assert = require("node:assert/strict");
    const { writeSync } = require("node:fs");
    const args = process.argv.slice(1);
    if (args[4] === "--offset") {
      assert.deepEqual(args.slice(4, 7), ["--offset", "13", "3"]);
      writeSync(1, '[4,16,["30"]]\\n[0,16,null]\\n');
      process.exit(0);
    }
    writeSync(1, '[2,10,["10"]]\\r');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 175);
    writeSync(1, '\\n[3,13,["20"]]\\r\\n[4,16,["');
    process.exit(1);
  `);
  const interruptedInfo = await stat(interruptedPath);
  files.set("interrupted-file", { id: "interrupted-file", path: interruptedPath, fileBytes: interruptedInfo.size,
    fingerprint: mergeFingerprint(interruptedInfo) });
  const interruptedPlan = { ...appendedPlan, sources: [source("orders", "interrupted-file", "csv", [leftColumns[2]])],
    recipe: { ...appendedPlan.recipe, mode: "single", fields: [{ table: "orders", column: 0 }], append: [] } };
  const previousOptions = process.env.NODE_OPTIONS;
  try {
    process.env.NODE_OPTIONS = '--require "' + fakeReader.replaceAll("\\", "/") + '"';
    const notices = [];
    const recovered = await collect(interruptedPlan, { executable: process.execPath, onRetry: issue => notices.push(issue) });
    assert.deepEqual(recovered.rows.map(row => row.values), [["10"], ["20"], ["30"]]);
    assert.equal(recovered.progress.bytes, interruptedInfo.size);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].code, "SIFT_MERGE_CSV_STREAM");
    assert.match(notices[0].message, /записи 3, байт 13/);
  } finally {
    if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousOptions;
  }

  await writeFile(leftPath, "id,region,amount\nX,РФ,160\n");
  await assert.rejects(collect(base), /изменился или был перемещён/);
  console.log("Native merge: shared strings, join, cleanup, external sort, disk limits, cancellation, versioning and checkpoint recovery verified");
} finally {
  await vite.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

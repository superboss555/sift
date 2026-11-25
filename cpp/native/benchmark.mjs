import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { statfsSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";

const exe = resolve(process.argv[2]);
const cases = process.argv.slice(3);
const dir = mkdtempSync(join(tmpdir(), "sift-benchmark-"));
const large = cases.includes("larger-than-ram");
const sizes = cases.length ? cases : ["10000", "1000000", "10000000"];
const path = join(dir, "data.csv");
const control = process.env.SIFT_BENCH_CONTROL ?? "auto 1 32";
assert.match(control, /^(auto|manual) [1-8] (?:1[6-9]|[2-9]\d|[1-4]\d\d|50\d|51[0-2])$/);
const header = "date,amount,note\n";

function generate(rows, descriptionSize) {
  const note = "x".repeat(descriptionSize);
  const a = "2024-01-15,10," + note + "\n";
  const b = "2024-02-15,90," + note + "\n";
  assert.equal(rows % 2, 0);
  const pairs = rows / 2;
  const pairBytes = Buffer.byteLength(a + b);
  const pairsInBlock = Math.max(1, Math.floor(2 * 1024 * 1024 / pairBytes));
  const block = Buffer.from((a + b).repeat(pairsInBlock));
  const stat = statfsSync(dir, { bigint: true });
  const total = pairs * pairBytes + Buffer.byteLength(header);
  const reserve = 1024n * 1024n * 1024n;
  assert.ok(stat.bavail * stat.bsize - reserve > BigInt(total), "Insufficient disk space for benchmark");
  writeFileSync(path, header);
  const fd = openSync(path, "a");
  try {
    for (let next = 0; next < pairs; next += pairsInBlock) {
      const amount = Math.min(pairsInBlock, pairs - next) * pairBytes;
      let written = 0;
      while (written < amount) written += writeSync(fd, block, written, amount - written);
    }
  } finally {
    closeSync(fd);
  }
  return total;
}

async function measure(rows, expectedBytes) {
  const started = performance.now();
  const settings = ["scan", path, ",", "1", "1", "0", "100", "10", "0", "1", "month"];
  if (process.platform === "win32") settings.push("controlled");
  const child = spawn(exe, settings, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const closed = once(child, "close");
  child.stdin.on("error", () => {});
  if (process.platform === "win32") child.stdin.write(control + "\n");
  let stderr = "";
  child.stderr.on("data", bytes => { stderr += bytes; });
  let first, final, previous, snapshotCount = 0, maxGapMs = 0;
  for await (const line of createInterface({ input: child.stdout })) {
    const message = JSON.parse(line);
    const time = performance.now();
    if (!first && message.rows > 0 && !message.done) first = time;
    if (previous) maxGapMs = Math.max(maxGapMs, time - previous);
    if (!message.done) snapshotCount++;
    previous = time;
    if (message.done) final = message;
  }
  const [code] = await closed;
  assert.equal(code, 0, stderr);
  assert.ok(final);
  assert.ok(first, "No nonempty preliminary snapshot");
  assert.equal(final.rows, rows);
  assert.equal(final.readRows, rows);
  assert.equal(final.invalidWidth, 0);
  assert.equal(final.bytes, expectedBytes);
  const counts = Array.from({ length: 10 }, (_, i) => i === 1 || i === 9 ? rows / 2 : 0);
  assert.deepEqual(final.histogram.counts, counts);
  assert.deepEqual(final.trend.points.map(([, sum, n]) => [sum, n]), [
    [5 * rows, rows / 2], [45 * rows, rows / 2],
  ]);
  const elapsedMs = previous - started;
  return {
    control, rows, bytes: final.bytes, firstMs: Math.round(first - started), elapsedMs: Math.round(elapsedMs),
    rowsPerSecond: Math.round(rows / (elapsedMs / 1000)), snapshots: snapshotCount,
    maxGapMs: Math.round(maxGapMs), peakWorkingSet: final.peakWorkingSet, privateBytes: final.privateBytes,
  };
}

try {
  if (large) console.log(JSON.stringify({ installedMemory: totalmem() }));
  for (const size of sizes) {
    const descriptionSize = size === "larger-than-ram" ? 4096 : 64;
    const rows = size === "larger-than-ram"
      ? 2 * Math.ceil(totalmem() * 1.03 / (2 * (descriptionSize + 15)))
      : Number(size);
    assert.ok(Number.isSafeInteger(rows) && rows >= 100 && rows % 2 === 0);
    console.log(JSON.stringify({ stage: "writing", rows, descriptionSize, case: size }));
    const bytes = generate(rows, descriptionSize);
    if (size === "larger-than-ram") assert.ok(bytes > totalmem());
    console.log(JSON.stringify({ stage: "scanning", rows, bytes }));
    console.log(JSON.stringify({ case: size, ...await measure(rows, bytes) }));
  }
} finally {
  rmSync(path, { force: true });
  rmSync(dir, { recursive: true, force: true });
}

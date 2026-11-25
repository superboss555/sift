import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const exe = resolve(process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), "sift-native-"));
const path = join(dir, "продажи.csv");
function run(mode, ...args) {
  const result = spawnSync(exe, [mode, path, ...args], { encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}
function messages(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").map(line => JSON.parse(line));
}

try {
  const text = "a".repeat(65_530) + '\r\n"товар",text';
  const quoted = '"' + text.replaceAll('"', '""') + '"';
  const record = [
    "2024-01-01,0,plain",
    "2024-01-30,10,plain",
    "2024-02-29,20,plain",
    "2024-02-30,30,invalid date",
    "2024-03-01,-1,outside",
    "2024-03-01,,missing",
    "wrong,width",
  ].join("\r\n") + "\r\n";
  writeFileSync(path, "\uFEFFdate,value,label\r\n2024-01-15,5," + quoted + "\r\n" + record.repeat(3_000));
  const [preview] = messages(run("inspect", "auto", "1"));
  assert.deepEqual(preview.headers, ["date", "value", "label"]);
  assert.deepEqual(preview.rows[0], ["2024-01-15", "5", text]);
  assert.equal(preview.rows.length, 8);
  assert.equal(preview.delimiter, ",");

  const snapshots = messages(run("scan", ",", "1", "1", "0", "20", "2", "0", "1", "month", "1", "1"));
  const first = snapshots[0];
  const final = snapshots.at(-1);
  assert.equal(first.rows, 64);
  assert.equal(first.done, false);
  assert.ok(first.bytes < final.bytes);
  assert.equal(final.done, true);
  assert.equal(final.rows, 21_001);
  assert.equal(final.invalidWidth, 3_000);
  assert.equal(final.bytes, preview.fileBytes);
  assert.deepEqual(final.histogram, {
    min: 0, max: 20, counts: [3_001, 6_000], below: 3_000, above: 3_000, missing: 3_000,
  });
  const days = (iso) => Date.parse(iso) / 86_400_000;
  assert.deepEqual(final.trend.points, [
    [days("2024-01-01"), 30_005, 6_001],
    [days("2024-02-01"), 60_000, 3_000],
    [days("2024-03-01"), -3_000, 3_000],
  ]);
  assert.equal(final.trend.missing, 6_000);
  assert.equal(final.scatter.valid, 15_001);
  assert.equal(final.scatter.missing, 3_000);
  assert.equal(final.scatter.points.length, 1_000);
  assert.deepEqual(final.scatter.domain, [-1, 30, -1, 30]);
  for (const [x, y] of final.scatter.points) assert.equal(x, y);

  const extra = (spec) => messages(run("scan", ",", "1", "-1", "0", "1", "2",
    "-1", "-1", "month", "-1", "-1", spec)).at(-1).extra;
  const ranges = "3 0 0 0 6 0 20 2 20 0";
  assert.deepEqual(extra("buckets 1 -1 " + ranges).groups[0][6], [3_000, 9_001, 3_000, 0]);
  const grouped = extra("grouped 1 2 " + ranges);
  assert.deepEqual(grouped.groups.find(group => group[1] === "plain")[6], [0, 9_000, 0, 0]);
  assert.equal(grouped.omitted, 1);
  assert.deepEqual(extra("summary 1 -1 0").groups[0].slice(2, 6), [15_001, 177_005, -1, 30]);
  assert.equal(extra("box 1 -1 0").groups[0][7].length, 1_000);
  assert.deepEqual(extra("pie-count 2 -1 0").groups.find(group => group[1] === "plain").slice(2, 4), [9_000, 9_000]);
  assert.deepEqual(extra("pie-sum 2 1 0").groups.find(group => group[1] === "plain").slice(2, 4), [9_000, 90_000]);
  assert.ok(extra("pie-compare 2 0 0").groups.some(group => group[0] === "2024-01-01" && group[1] === "plain"));
  assert.deepEqual(extra("ranking 2 1 0").groups.find(group => group[1] === "outside").slice(2, 4), [3_000, -3_000]);


  if (process.platform === "win32") {
    const checkpoint = join(dir, "рабочее-поле.state");
    const scan = [",", "1", "1", "0", "20", "2", "0", "1", "month", "1", "1", "box 1 -1 0"];
    const suffix = ["--checkpoint", checkpoint, "valid"];
    const pending = spawn(exe, ["scan", path, ...scan, "controlled", ...suffix],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const stopped = once(pending, "close");
    const timeLimit = setTimeout(() => pending.kill(), 10_000);
    pending.stdin.on("error", () => {});
    pending.stdin.write("manual 1 16 60 1600 0 4 0 0\n");
    let saved;
    for await (const line of createInterface({ input: pending.stdout })) {
      const snapshot = JSON.parse(line);
      if (!snapshot.done && snapshot.rows > 0) {
        saved = snapshot;
        pending.kill();
        break;
      }
    }
    await stopped;
    clearTimeout(timeLimit);
    assert.ok(saved?.bytes > 0);
    assert.equal(saved.checkpointFailed, false);
    const resumed = messages(run("scan", ...scan, ...suffix));
    assert.equal(resumed[0].bytes, saved.bytes);
    assert.equal(resumed[0].rows, saved.rows);
    assert.equal(resumed[0].elapsedMs, saved.elapsedMs);
    const baseline = messages(run("scan", ...scan)).at(-1);
    const complete = resumed.at(-1);
    for (const property of ["rows", "bytes", "histogram", "trend", "scatter", "extra"]) {
      assert.deepEqual(complete[property], baseline[property], property);
    }
    const reopened = messages(run("scan", ...scan, ...suffix));
    assert.equal(reopened.length, 1);
    assert.equal(reopened[0].done, true);
    assert.equal(reopened[0].elapsedMs, complete.elapsedMs);
    const changed = messages(run("scan", ...scan, "--checkpoint", checkpoint, "new-key"));
    assert.equal(changed[0].rows, 64);
    assert.equal(changed[0].done, false);

    const maximum = spawn(exe, ["scan", path, ",", "1", "1", "0", "20", "2", "-1", "-1", "month", "controlled"],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const maximumClosed = once(maximum, "close");
    const maximumTimeout = setTimeout(() => maximum.kill(), 10_000);
    maximum.stdin.on("error", () => {});
    maximum.stdin.write("manual 48 32768 131072 0 0 4 0 0\nshare 48 16777216 0 0\n");
    let maximumResult;
    for await (const line of createInterface({ input: maximum.stdout })) maximumResult = JSON.parse(line);
    clearTimeout(maximumTimeout);
    assert.deepEqual(await maximumClosed, [0, null]);
    assert.equal(maximumResult.steering.mode, "manual");
    assert.equal(maximumResult.steering.requested, 48);
    assert.equal(maximumResult.steering.partRows, 131072);
    assert.equal(maximumResult.steering.budgetMiB, 16384);
    assert.equal(maximumResult.steering.bufferMiB, 16384);
    assert.equal(maximumResult.rows, final.rows);

    const child = spawn(exe, [
      "scan", path, ",", "1", "1", "0", "20", "2", "0", "1", "month", "1", "1", "controlled",
    ], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const closed = once(child, "close");
    const records = createInterface({ input: child.stdout });
    let stderr = "";
    child.stderr.on("data", part => { stderr += part; });
    child.stdin.on("error", () => {});
    child.stdin.write("auto 1 32\n");
    const timeout = setTimeout(() => child.kill(), 10_000);
    let stoppedAt;
    let openedAt;
    let pauseMs;
    let phase = "started";
    try {
      for await (const line of records) {
        const snapshot = JSON.parse(line);
        const { mode, reason, budgetMiB, workers } = snapshot.steering;
        if (phase === "started" && snapshot.rows > 0 && !snapshot.done) {
          assert.equal(mode, "auto");
          openedAt = snapshot.rows;
          pauseMs = performance.now();
          phase = "pausing";
          child.stdin.write("pause\nmanual 2 16\n");
        } else if (phase === "pausing" && reason === "paused") {
          assert.ok(snapshot.rows >= openedAt);
          assert.ok(snapshot.rows < final.rows);
          assert.equal(mode, "manual");
          assert.equal(budgetMiB, 16);
          assert.equal(workers, 0);
          stoppedAt = snapshot.rows;
          phase = "paused";
          console.log("Pause acknowledged in " + Math.round(performance.now() - pauseMs) + " ms.");
        } else if (phase === "paused") {
          assert.equal(reason, "paused");
          assert.equal(snapshot.rows, stoppedAt, "Paused scan continued processing");
          child.stdin.write("auto 1 32\n");
          phase = "switching";
        } else if (phase === "switching" && mode === "auto") {
          assert.equal(reason, "paused");
          assert.equal(snapshot.rows, stoppedAt);
          assert.ok(budgetMiB >= 0 && budgetMiB <= 32);
          child.stdin.write("resume\nmanual 8 128 60 1600 2 4 40 98\n");
          phase = "ram-test";
        } else if (phase === "ram-test" && reason === "ram-brake") {
          assert.equal(snapshot.rows, stoppedAt);
          assert.equal(snapshot.steering.simulated, true);
          assert.equal(snapshot.steering.ram, 98);
          assert.equal(budgetMiB, 0);
          assert.equal(workers, 0);
          child.stdin.write("manual 8 128 60 1600 2 4 40 55\nshare 2 512 0 1600\n");
          phase = "limited";
        } else if (phase === "limited" && snapshot.rows > stoppedAt) {
          assert.equal(snapshot.steering.partRows, 60);
          assert.equal(snapshot.steering.rateLimit, 1600);
          assert.equal(snapshot.steering.budgetMiB, 0.5);
          assert.ok(workers <= 2);
          assert.ok(snapshot.steering.parts > 0 && snapshot.steering.parts <= 2);
          assert.ok(snapshot.steering.batchRows > 0 && snapshot.steering.batchRows <= 120);
          child.stdin.write("share 2 512 0 1600 60 0 980\n");
          phase = "server-protection";
        } else if (phase === "server-protection" && snapshot.steering.cpu === 98) {
          assert.equal(mode, "manual");
          assert.notEqual(reason, "cpu-brake");
          assert.ok(snapshot.steering.partRows > 1);
          if (workers < 2) continue; // The preceding RAM test can still be recovering.
          child.stdin.write("auto 1 32\nshare 1 32768 0 0\n");
          phase = "continuing";
        }
        if (snapshot.done) {
          assert.equal(reason === "paused", false);
          assert.deepEqual(snapshot.histogram, final.histogram);
          assert.deepEqual(snapshot.trend, final.trend);
          assert.deepEqual(snapshot.scatter, final.scatter);
          phase = "done";
        }
      }
      const [code] = await closed;
      assert.equal(code, 0, stderr);
      assert.equal(phase, "done");

    } finally {
      clearTimeout(timeout);
      if (!child.killed && child.exitCode === null) child.kill();
    }
  }


  writeFileSync(path, "date,amount,label\n" + "\r\n".repeat(45_000) + "2024-01-01,+-2,invalid\n2024-01-01,+2,valid\n");
  const [withBlanks] = messages(run("scan", ",", "1", "1", "0", "10", "1", "-1", "-1", "month"));
  assert.equal(withBlanks.rows, 2);
  assert.deepEqual(withBlanks.histogram.counts, [1]);
  assert.equal(withBlanks.histogram.missing, 1);

  writeFileSync(path, 'x;y\r\n1;"unclosed');
  const invalid = run("inspect", ";", "1");
  assert.equal(invalid.status, 1);
  assert.equal(JSON.parse(invalid.stderr).type, "error");
  console.log("Native CSV regression checks passed.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";
import type { MergeRow } from "../src/lib/merge-plan.js";

type Ordered = { order: number; row: MergeRow };
type Compare = (left: MergeRow, right: MergeRow) => number;
const FAN_IN = 16;
const BATCH_ROWS = 32_768;

async function* read(path: string) {
  const input = createReadStream(path, { highWaterMark: 16 * 1024 });
  const lines = createInterface({ input });
  try {
    for await (const line of lines) yield JSON.parse(line) as Ordered;
  } finally {
    lines.close();
    input.destroy();
  }
}

async function write(path: string, rows: AsyncIterable<Ordered> | Iterable<Ordered>, checkpoint: () => Promise<void>) {
  const output = createWriteStream(path, { flags: "wx" });
  const complete = finished(output);
  void complete.catch(() => {});
  try {
    for await (const item of rows) {
      if (!output.write(JSON.stringify(item) + "\n")) {
        await once(output, "drain");
        await checkpoint();
      }
    }
    output.end();
    await complete;
  } finally {
    output.destroy();
    await complete.catch(() => {});
  }
}

export async function* externalSort(rows: AsyncIterable<MergeRow>, directory: string,
    memoryBytes: number, compare: Compare, checkpoint: () => Promise<void>): AsyncGenerator<MergeRow> {
  let files: string[] = [];
  let block: Ordered[] = [];
  let bytes = 0, next = 0, order = 0;
  const byOrder = (a: Ordered, b: Ordered) => compare(a.row, b.row) || a.order - b.order;
  const newPath = () => join(directory, "sort-" + next++ + ".jsonl");
  const flush = async () => {
    const path = newPath();
    await write(path, block.sort(byOrder), checkpoint);
    files.push(path);
    block = [];
    bytes = 0;
  };
  for await (const row of rows) {
    const size = 256 + 3 * Buffer.byteLength(JSON.stringify(row));
    if (size > memoryBytes / (FAN_IN * 2)) throw new Error("Строка слишком широка для сортировки при текущем бюджете ОЗУ.");
    if (bytes + size > memoryBytes / 2 || block.length === BATCH_ROWS) await flush();
    bytes += size;
    block.push({ order: order++, row });
  }
  if (!files.length) {
    for (const { row } of block.sort(byOrder)) yield row;
    return;
  }
  if (block.length) await flush();

  async function* combine(paths: string[]) {
    const readers = paths.map(read);
    try {
      const heads = await Promise.all(readers.map(reader => reader.next()));
      for (;;) {
        let best = -1;
        for (let i = 0; i < heads.length; i++) {
          if (!heads[i].done && (best < 0 || byOrder(heads[i].value!, heads[best].value!) < 0)) best = i;
        }
        if (best < 0) return;
        yield heads[best].value!;
        heads[best] = await readers[best].next();
      }
    } finally {
      await Promise.allSettled(readers.map(reader => reader.return(undefined)));
    }
  }
  while (files.length > FAN_IN) {
    const merged: string[] = [];
    for (let i = 0; i < files.length; i += FAN_IN) {
      const paths = files.slice(i, i + FAN_IN);
      if (paths.length === 1) {
        merged.push(paths[0]);
        continue;
      }
      const path = newPath();
      await write(path, combine(paths), checkpoint);
      await Promise.all(paths.map(file => unlink(file)));
      merged.push(path);
    }
    files = merged;
  }
  for await (const { row } of combine(files)) yield row;
}

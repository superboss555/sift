import { reportIssue } from "./diagnostics.js";
import createSiftCore, {
  type SiftCoreModule,
  type HistogramChunkResult,
  type BarChartChunkResult,
  type BucketedHistogramChunkResult,
  type GroupedHistogramChunkResult,
} from "../wasm/sift_core.js";

export type {
  HistogramChunkResult,
  BarChartChunkResult,
  BucketedHistogramChunkResult,
  GroupedHistogramChunkResult,
};

// ============================================================
// РАСШИРЕНИЕ ТИПА WASM-МОДУЛЯ
// ============================================================
//
// Методы Box Plot (P²) уже экспортированы из C++ через
// EMSCRIPTEN_BINDINGS, но в сгенерированном sift_core.d.ts их
// ещё нет, потому что модуль был собран до правок C++. Чтобы не
// редактировать генерируемый файл (он перезапишется при следующей
// сборке), расширяем тип SiftCoreModule здесь.
//
// Альтернатива: пересобрать WASM (тогда .d.ts сгенерируется заново
// и этот блок можно удалить).

declare module "../wasm/sift_core.js" {
  interface SiftCoreModule {
    initBoxPlot(dataPtr: number, length: number): number;
    processBoxPlotChunk(
      handle: number,
      elements: number,
    ): {
      processed: number;
      total: number;
      q1: number;
      median: number;
      q3: number;
      iqr: number;
      min: number;
      max: number;
      count: number;
      mean: number;
      done: boolean;
    };
    freeBoxPlot(handle: number): void;
  }
}

let corePromise: Promise<SiftCoreModule> | null = null;

/** Один экземпляр WASM-модуля на всё приложение. */
export function getCore(): Promise<SiftCoreModule> {
  if (!corePromise) corePromise = createSiftCore();
  return corePromise;
}

// ============================================================
// ПРОГРЕССИВНАЯ ГИСТОГРАММА
// ============================================================

export interface HistogramHandle {
  cancel(): void;
}

export interface ProgressiveHistogramOptions {
  data: Float64Array;
  bins: number;
  chunkPerFrame?: number;
  onProgress: (state: HistogramChunkResult) => void;
  onDone?: (state: HistogramChunkResult) => void;
}

export function runProgressiveHistogram(
  opts: ProgressiveHistogramOptions,
): HistogramHandle {
  let cancelled = false;
  let rafId = 0;
  let cleanupFn: (() => void) | null = null;

  void (async () => {
    try {
      const core = await getCore();
      if (cancelled) return;

      const { data, bins, onProgress, onDone } = opts;
      const chunkPerFrame =
        opts.chunkPerFrame ?? Math.max(10_000, Math.ceil(data.length / 100));

      const dataPtr = core.allocF64(data.length);
      core.HEAPF64.set(data, dataPtr / 8);

      const handle = core.initHistogram(dataPtr, data.length, bins);

      cleanupFn = () => {
        core.freeHistogram(handle);
        core.freeF64(dataPtr);
      };

      const step = () => {
        if (cancelled) return;
        const state = core.processNextChunk(handle, chunkPerFrame);
        onProgress(state);

        if (state.done) {
          cleanupFn?.();
          cleanupFn = null;
          onDone?.(state);
        } else {
          rafId = requestAnimationFrame(step);
        }
      };

      rafId = requestAnimationFrame(step);
    } catch (err) {
      reportIssue("SIFT_WASM_HISTOGRAM", "Расчёт гистограммы", err);
    }
  })();

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(rafId);
      cleanupFn?.();
      cleanupFn = null;
    },
  };
}

// ============================================================
// ПРОГРЕССИВНЫЙ BAR CHART
// ============================================================

export interface BarChartHandle {
  cancel(): void;
}

export interface ProgressiveBarChartOptions {
  /** Для каждой строки — индекс её категории (0..numCategories-1). */
  catIndices: Int32Array;
  /** Опционально: значения для sum-агрегации. null → count. */
  values: Float64Array | null;
  numCategories: number;
  chunkPerFrame?: number;
  onProgress: (state: BarChartChunkResult) => void;
  onDone?: (state: BarChartChunkResult) => void;
}

export function runProgressiveBarChart(
  opts: ProgressiveBarChartOptions,
): BarChartHandle {
  let cancelled = false;
  let rafId = 0;
  let cleanupFn: (() => void) | null = null;

  void (async () => {
    try {
      const core = await getCore();
      if (cancelled) return;

      // ---- Проверка: модуль собран с HEAP32? ----
      if (!core.HEAP32) {
        throw new Error("В сборке ядра WASM отсутствует HEAP32. Пересоберите ядро командой npm run wasm.");
      }
      if (typeof core.initBarChart !== "function") {
        throw new Error("В сборке ядра WASM отсутствует initBarChart. Пересоберите ядро командой npm run wasm.");
      }

      const { catIndices, values, numCategories, onProgress, onDone } = opts;
      const len = catIndices.length;

      console.log(
        `[sift-core] запускаю bar chart: len=${len}, numCategories=${numCategories}`,
      );

      const chunkPerFrame =
        opts.chunkPerFrame ?? Math.max(10_000, Math.ceil(len / 100));

      // 1. Категории → heap WASM
      const catPtr = core.allocI32(len);
      core.HEAP32.set(catIndices, catPtr / 4);

      // 2. Значения (опционально)
      let valPtr = 0;
      if (values) {
        valPtr = core.allocF64(values.length);
        core.HEAPF64.set(values, valPtr / 8);
      }

      const handle = core.initBarChart(catPtr, valPtr, len, numCategories);
      console.log(`[sift-core] bar chart handle = ${handle}`);

      cleanupFn = () => {
        core.freeBarChart(handle);
        core.freeI32(catPtr);
        if (valPtr) core.freeF64(valPtr);
      };

      const step = () => {
        if (cancelled) return;
        const state = core.processBarChartChunk(handle, chunkPerFrame);
        if (!state) {
          reportIssue("SIFT_WASM_BAR", "Расчёт линейчатой диаграммы", "Ядро WASM не вернуло результат.");
          return;
        }
        onProgress(state);

        if (state.done) {
          cleanupFn?.();
          cleanupFn = null;
          onDone?.(state);
        } else {
          rafId = requestAnimationFrame(step);
        }
      };

      rafId = requestAnimationFrame(step);
    } catch (err) {
      reportIssue("SIFT_WASM_BAR", "Расчёт линейчатой диаграммы", err);
    }
  })();

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(rafId);
      cleanupFn?.();
      cleanupFn = null;
    },
  };
}

// ============================================================
// ПРОГРЕССИВНАЯ ГРУППИРОВАННАЯ ГИСТОГРАММА
// ============================================================

export interface GroupedHistogramHandle {
  cancel(): void;
}

export interface ProgressiveGroupedHistogramOptions {
  data: Float64Array;
  catIndices: Int32Array;
  numCategories: number;
  /** Коды операторов (0..6, -1 = невалидная группа). */
  ops: Int32Array;
  /** Первое значение условия. */
  v1s: Float64Array;
  /** Второе значение (для range). */
  v2s: Float64Array;
  numBuckets: number;
  chunkPerFrame?: number;
  onProgress: (state: GroupedHistogramChunkResult) => void;
  onDone?: (state: GroupedHistogramChunkResult) => void;
}

export function runProgressiveGroupedHistogram(
  opts: ProgressiveGroupedHistogramOptions,
): GroupedHistogramHandle {
  let cancelled = false;
  let rafId = 0;
  let cleanupFn: (() => void) | null = null;

  void (async () => {
    try {
      const core = await getCore();
      if (cancelled) return;

      const {
        data, catIndices, numCategories,
        ops, v1s, v2s, numBuckets,
        onProgress, onDone,
      } = opts;
      const chunkPerFrame =
        opts.chunkPerFrame ?? Math.max(10_000, Math.ceil(data.length / 100));

      const dataPtr = core.allocF64(data.length);
      core.HEAPF64.set(data, dataPtr / 8);

      const catPtr = core.allocI32(catIndices.length);
      core.HEAP32.set(catIndices, catPtr / 4);

      const opsPtr = core.allocI32(numBuckets);
      core.HEAP32.set(ops, opsPtr / 4);

      const v1Ptr = core.allocF64(numBuckets);
      core.HEAPF64.set(v1s, v1Ptr / 8);

      const v2Ptr = core.allocF64(numBuckets);
      core.HEAPF64.set(v2s, v2Ptr / 8);

      const handle = core.initGroupedHistogram(
        dataPtr,
        catPtr,
        data.length,
        opsPtr,
        v1Ptr,
        v2Ptr,
        numBuckets,
        numCategories,
      );

      cleanupFn = () => {
        core.freeGroupedHistogram(handle);
        core.freeF64(dataPtr);
        core.freeI32(catPtr);
        core.freeI32(opsPtr);
        core.freeF64(v1Ptr);
        core.freeF64(v2Ptr);
      };

      const step = () => {
        if (cancelled) return;
        const state = core.processGroupedHistogramChunk(handle, chunkPerFrame);
        onProgress(state);

        if (state.done) {
          cleanupFn?.();
          cleanupFn = null;
          onDone?.(state);
        } else {
          rafId = requestAnimationFrame(step);
        }
      };

      rafId = requestAnimationFrame(step);
    } catch (err) {
      reportIssue("SIFT_WASM_GROUPED", "Расчёт группированного распределения", err);
    }
  })();

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(rafId);
      cleanupFn?.();
      cleanupFn = null;
    },
  };
}

// ============================================================
// ГИСТОГРАММА С ПРОИЗВОЛЬНЫМИ ГРУППАМИ
// ============================================================

export interface BucketedHistogramHandle {
  cancel(): void;
}

export interface ProgressiveBucketedHistogramOptions {
  data: Float64Array;
  /** Коды операторов (0..6, -1 = невалидная группа). */
  ops: Int32Array;
  /** Первое значение условия. */
  v1s: Float64Array;
  /** Второе значение (для range). */
  v2s: Float64Array;
  numBuckets: number;
  chunkPerFrame?: number;
  onProgress: (state: BucketedHistogramChunkResult) => void;
  onDone?: (state: BucketedHistogramChunkResult) => void;
}

export function runProgressiveBucketedHistogram(
  opts: ProgressiveBucketedHistogramOptions,
): BucketedHistogramHandle {
  let cancelled = false;
  let rafId = 0;
  let cleanupFn: (() => void) | null = null;

  void (async () => {
    try {
      const core = await getCore();
      if (cancelled) return;

      const { data, ops, v1s, v2s, numBuckets, onProgress, onDone } = opts;
      const len = data.length;
      const chunkPerFrame =
        opts.chunkPerFrame ?? Math.max(10_000, Math.ceil(len / 100));

      const dataPtr = core.allocF64(len);
      core.HEAPF64.set(data, dataPtr / 8);

      const opsPtr = core.allocI32(numBuckets);
      core.HEAP32.set(ops, opsPtr / 4);

      const v1Ptr = core.allocF64(numBuckets);
      core.HEAPF64.set(v1s, v1Ptr / 8);

      const v2Ptr = core.allocF64(numBuckets);
      core.HEAPF64.set(v2s, v2Ptr / 8);

      const handle = core.initBucketedHistogram(
        dataPtr,
        len,
        opsPtr,
        v1Ptr,
        v2Ptr,
        numBuckets,
      );

      cleanupFn = () => {
        core.freeBucketedHistogram(handle);
        core.freeF64(dataPtr);
        core.freeI32(opsPtr);
        core.freeF64(v1Ptr);
        core.freeF64(v2Ptr);
      };

      const step = () => {
        if (cancelled) return;
        const state = core.processBucketedHistogramChunk(handle, chunkPerFrame);
        onProgress(state);

        if (state.done) {
          cleanupFn?.();
          cleanupFn = null;
          onDone?.(state);
        } else {
          rafId = requestAnimationFrame(step);
        }
      };

      rafId = requestAnimationFrame(step);
    } catch (err) {
      reportIssue("SIFT_WASM_BUCKETS", "Расчёт распределения по диапазонам", err);
    }
  })();

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(rafId);
      cleanupFn?.();
      cleanupFn = null;
    },
  };
}

// ============================================================
// BOX PLOT (P²)
// ============================================================

export interface BoxPlotChunkResult {
  processed: number;
  total: number;
  q1: number;
  median: number;
  q3: number;
  iqr: number;
  min: number;
  max: number;
  count: number;
  /** Среднее арифметическое по валидным значениям. 0 при count === 0. */
  mean: number;
  done: boolean;
  /** Границы усов (Q1 − 1.5·IQR и Q3 + 1.5·IQR). Валидны после done. */
  upperFence: number;
  lowerFence: number;
  /** Полное число выбросов (может быть больше, чем реально переданных). */
  upperOutlierCount: number;
  lowerOutlierCount: number;
  /** Сами значения выбросов (первые MAX_OUTLIERS = 500). */
  upperOutliers: number[];
  lowerOutliers: number[];
}

export interface BoxPlotHandle {
  cancel: () => void;
}

export function runProgressiveBoxPlot(args: {
  data: Float64Array;
  onProgress: (state: BoxPlotChunkResult) => void;
  onDone: (state: BoxPlotChunkResult) => void;
  /**
   * Сколько значений обрабатывать за кадр. По умолчанию 20 000.
   * Уменьшение полезно, когда параллельно работает несколько
   * box plot'ов (групповой режим) — чтобы не блокировать кадр.
   */
  chunkPerFrame?: number;
}): BoxPlotHandle {
  let cancelled = false;
  let rafId = 0;
  let cleanupFn: (() => void) | null = null;

  void (async () => {
    try {
      const core = await getCore();
      if (cancelled) return;

      const { data, onProgress, onDone } = args;

      const dataPtr = core.allocF64(data.length);
      core.HEAPF64.set(data, dataPtr / 8);

      const handle = core.initBoxPlot(dataPtr, data.length);

      cleanupFn = () => {
        core.freeBoxPlot(handle);
        core.freeF64(dataPtr);
      };

      const CHUNK = args.chunkPerFrame ?? 20000;

      const step = () => {
        if (cancelled) return;

        let state: BoxPlotChunkResult;
        try {
          state = core.processBoxPlotChunk(
            handle,
            CHUNK,
          ) as BoxPlotChunkResult;
        } catch (err) {
          reportIssue("SIFT_WASM_BOX_PLOT", "Расчёт боксплота", err);
          cleanupFn?.();
          cleanupFn = null;
          return;
        }

        onProgress(state);

        if (state.done) {
          cleanupFn?.();
          cleanupFn = null;
          onDone(state);
        } else {
          rafId = requestAnimationFrame(step);
        }
      };

      rafId = requestAnimationFrame(step);
    } catch (err) {
      reportIssue("SIFT_WASM_BOX_PLOT", "Расчёт боксплота", err);
    }
  })();

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(rafId);
      cleanupFn?.();
      cleanupFn = null;
    },
  };
}

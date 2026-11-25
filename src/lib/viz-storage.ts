// ============================================================
// ХРАНЕНИЕ СОСТОЯНИЯ ВИЗУАЛИЗАЦИЙ
// ============================================================
//
// Отдельная IndexedDB, привязанная к файлу по имени.
// Хранит карточки, их позиции, размеры, настройки и активную карточку.

import type { BusinessSettings } from "./renderers/business-chart-renderer.js";

const DB_NAME = "sift-viz-state";
const DB_VERSION = 1;
const STORE_NAME = "state";
const KEY = "latest";
const JOURNAL_KEY = "sift-viz-latest";

export interface SerializedDataSlot {
  columnIndex: number;
  name: string;
  legendText: string;
}

export interface SerializedBucket {
  id: string;
  name: string;
  operator: string;
  value1: number | null;
  value2: number | null;
}

export interface SerializedCardSettings {
  business?: BusinessSettings;
  pie?: { topN: number; labels: "percent" | "value" | "none"; groups: [string, string] };
  title: string;
  showLegend: boolean;
  showAxisLabels?: boolean;
  legendText?: string;
  slots: [SerializedDataSlot | null, SerializedDataSlot | null];
  bins: number;
  yLabelOverride: string;
  topN: number;
  showGrid: boolean;
  precision?: number;
  buckets?: SerializedBucket[];
  bucketsShowName?: boolean;
  renderMode?: "grouped" | "stacked";
}

export interface SerializedVizCard {
  id: string;
  vizId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  settings: SerializedCardSettings;
}

export interface VizState {
  fileName: string;
  workspaceId?: string;
  workspaceOpen?: boolean;
  savedAt: number;
  cards: SerializedVizCard[];
  activeCardId: string | null;
  cardCounter: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function rememberVizState(state: VizState) {
  try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(state)); }
  catch { /* IndexedDB still stores the layout. */ }
}

export async function saveVizState(state: VizState): Promise<void> {
  rememberVizState(state);
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(state, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadVizState(): Promise<VizState | null> {
  let journal: VizState | null = null;
  try {
    const saved = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? "null");
    if (saved && Array.isArray(saved.cards) && Number.isFinite(saved.savedAt)) journal = saved;
  } catch { /* Fall back to IndexedDB. */ }
  const db = await openDb();
  try {
    return await new Promise<VizState | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(KEY);
      req.onsuccess = () => {
        const saved = req.result as VizState | undefined;
        resolve(journal && (!saved || journal.savedAt >= saved.savedAt) ? journal : saved ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function clearVizState(): Promise<void> {
  try { localStorage.removeItem(JOURNAL_KEY); }
  catch { /* IndexedDB remains available. */ }
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
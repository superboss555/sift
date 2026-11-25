// ============================================================
// SEEDED RNG (mulberry32) — воспроизводимая генерация
// ============================================================

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function (): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function lognormal(rng: () => number, median: number, sigma: number): number {
  return median * Math.exp(sigma * gaussian(rng));
}

function weightedPick<T>(rng: () => number, items: T[], weights: number[]): T {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

// ============================================================
// СЛОВАРИ ДАННЫХ
// ============================================================

const REGIONS = [
  "Москва",
  "Санкт-Петербург",
  "Новосибирск",
  "Екатеринбург",
  "Казань",
  "Краснодар",
  "Другие",
];
const REGION_WEIGHTS = [0.3, 0.2, 0.12, 0.12, 0.1, 0.08, 0.08];

const CITIES: Record<string, string[]> = {
  Москва: ["Москва"],
  "Санкт-Петербург": ["Санкт-Петербург"],
  Новосибирск: ["Новосибирск", "Бердск"],
  Екатеринбург: ["Екатеринбург", "Верхняя Пышма"],
  Казань: ["Казань", "Зеленодольск"],
  Краснодар: ["Краснодар", "Сочи"],
  Другие: ["Самара", "Ростов-на-Дону", "Уфа", "Пермь"],
};

const CATEGORIES = [
  "Электроника",
  "Одежда",
  "Продукты",
  "Книги",
  "Игрушки",
  "Мебель",
  "Спорт",
  "Косметика",
];
const CATEGORY_WEIGHTS = [0.18, 0.22, 0.2, 0.1, 0.08, 0.06, 0.08, 0.08];

const PRODUCTS: Record<string, string[]> = {
  Электроника: [
    "Смартфон",
    "Ноутбук",
    "Наушники",
    "Планшет",
    "Телевизор",
    "Умные часы",
  ],
  Одежда: ["Куртка", "Джинсы", "Футболка", "Платье", "Свитер", "Кроссовки"],
  Продукты: ["Хлеб", "Молоко", "Сыр", "Кофе", "Чай", "Шоколад", "Масло"],
  Книги: ["Роман", "Учебник", "Детектив", "Фантастика", "Биография"],
  Игрушки: ["Конструктор", "Кукла", "Машинка", "Пазл", "Настольная игра"],
  Мебель: ["Диван", "Стол", "Стул", "Шкаф", "Кровать", "Комод"],
  Спорт: ["Велосипед", "Гантели", "Коврик", "Скакалка", "Мяч", "Рюкзак"],
  Косметика: ["Крем", "Шампунь", "Помада", "Тушь", "Парфюм", "Тоник"],
};

const MANAGERS = [
  "Иванов",
  "Петров",
  "Сидоров",
  "Кузнецова",
  "Смирнов",
  "Волкова",
  "Морозов",
  "Новикова",
];

const CHANNELS = ["Онлайн", "Офлайн", "Маркетплейс", "Партнёр"];
const CHANNEL_WEIGHTS = [0.45, 0.25, 0.2, 0.1];

const PAYMENT_METHODS = ["Карта", "Наличные", "Рассрочка", "Онлайн-кошелёк"];
const PAYMENT_WEIGHTS = [0.55, 0.15, 0.1, 0.2];

const SEGMENTS = ["Новый", "Постоянный", "VIP", "Ушедший"];
const SEGMENT_WEIGHTS = [0.35, 0.45, 0.1, 0.1];

const CATEGORY_PRICE: Record<string, [number, number]> = {
  Электроника: [25000, 0.85],
  Одежда: [3500, 0.7],
  Продукты: [500, 0.5],
  Книги: [800, 0.4],
  Игрушки: [1200, 0.55],
  Мебель: [35000, 0.75],
  Спорт: [8000, 0.7],
  Косметика: [1500, 0.6],
};

const RETURN_PROB: Record<string, number> = {
  Электроника: 0.08,
  Одежда: 0.18,
  Продукты: 0.02,
  Книги: 0.03,
  Игрушки: 0.05,
  Мебель: 0.06,
  Спорт: 0.07,
  Косметика: 0.04,
};

const AGE_BY_SEGMENT: Record<string, [number, number]> = {
  Новый: [18, 45],
  Постоянный: [25, 60],
  VIP: [35, 70],
  Ушедший: [20, 65],
};

const DELIVERY_BY_REGION: Record<string, [number, number]> = {
  Москва: [1, 3],
  "Санкт-Петербург": [2, 4],
  Новосибирск: [3, 7],
  Екатеринбург: [3, 7],
  Казань: [3, 6],
  Краснодар: [2, 5],
  Другие: [5, 14],
};

/** Ordinal: уровень лояльности, зависит от сегмента клиента. */
const LOYALTY_BY_SEGMENT: Record<string, string[]> = {
  Новый: ["Bronze", "Silver"],
  Постоянный: ["Silver", "Gold"],
  VIP: ["Gold", "Platinum"],
  Ушедший: ["Bronze", "Silver", "Gold"],
};

/** Ordinal: предпочтительный размер (только для одежды). */
const SIZE_OPTIONS = ["XS", "S", "M", "L", "XL"];

/** Склад: координаты городов. */
const WAREHOUSE_COORDS: Record<string, [number, number]> = {
  Москва: [55.7558, 37.6173],
  "Санкт-Петербург": [59.9343, 30.3351],
  Новосибирск: [55.0084, 82.9357],
  Екатеринбург: [56.8389, 60.6057],
  Казань: [55.8304, 49.0661],
  Краснодар: [45.0355, 38.9753],
  Другие: [53.1959, 50.1002],
};

/** Хелпер: ISO-дата + N дней. */
function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ============================================================
// ГЕНЕРАЦИЯ СТРОК
// ============================================================

export interface SaleRow {
  order_id: string;

  // ---- Временные метки ----
  order_datetime: string; // "2024-03-15T14:30:00"
  order_date: string; // "2024-03-15"
  preferred_delivery_date: string | null; // "2024-03-18" или null
  customer_since: string; // дата первого заказа клиента

  // ---- Категориальные ----
  region: string;
  city: string;
  category: string;
  product: string;
  manager: string;
  channel: string;
  payment_method: string;
  customer_segment: string;

  // ---- Ordinal (упорядоченные категории) ----
  loyalty_tier: "Bronze" | "Silver" | "Gold" | "Platinum";
  preferred_size: "XS" | "S" | "M" | "L" | "XL" | null;

  // ---- Числовые ----
  customer_age: number;
  customer_rating: number | null;
  quantity: number;
  unit_price: number;
  discount_pct: number;
  revenue: number;
  cost: number;
  profit: number;
  delivery_days: number | null;
  delivery_rating: number | null;
  customer_tenure_days: number; // duration
  session_duration_sec: number; // duration

  // ---- Гео-координаты ----
  warehouse_lat: number;
  warehouse_lon: number;

  // ---- Булевы ----
  has_discount: boolean;
  is_promo: boolean;
  is_gift: boolean;
  subscription_active: boolean;

  // ---- Категориальное бинарное ----
  is_returned: "Yes" | "No";
}

export interface GenOptions {
  rows: number;
  seed: number;
  missingRate: number;
  seasonality: boolean;
}

export function* salesRows(opts: GenOptions, chronological = false): Generator<SaleRow> {
  const rng = mulberry32(opts.seed);

  const startDate = new Date(Date.UTC(2024, 0, 1));
  const dayCount = 730;
  const monthWeights = [
    0.7, 0.7, 0.9, 1.0, 1.0, 1.0, 1.0, 0.9, 1.1, 1.2, 1.8, 2.5,
  ];
  const dayWeights = new Array(dayCount);
  for (let i = 0; i < dayCount; i++) {
    const d = new Date(startDate);
    d.setUTCDate(d.getUTCDate() + i);
    const m = d.getUTCMonth();
    dayWeights[i] = opts.seasonality ? monthWeights[m] : 1.0;
  }
  let totalDayWeight = 0;
  const days = dayWeights.map(weight => totalDayWeight += weight);
  const pickDayIndex = (target: number) => {
    let left = 0, right = days.length - 1;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (target <= days[mid]) right = mid;
      else left = mid + 1;
    }
    return left;
  };

  let sortedDay = 0;
  for (let i = 0; i < opts.rows; i++) {
    const draw = rng();
    if (chronological) {
      const percentile = (i + 0.5) / opts.rows * totalDayWeight;
      while (sortedDay < dayCount - 1 && percentile > days[sortedDay]) ++sortedDay;
    }
    const dayIdx = chronological ? sortedDay : pickDayIndex(draw * totalDayWeight);
    const date = new Date(startDate.getTime() + dayIdx * 86_400_000);
    const isoDate = date.toISOString().slice(0, 10);

    const region = weightedPick(rng, REGIONS, REGION_WEIGHTS);
    const city = CITIES[region][Math.floor(rng() * CITIES[region].length)];
    const category = weightedPick(rng, CATEGORIES, CATEGORY_WEIGHTS);
    const product =
      PRODUCTS[category][Math.floor(rng() * PRODUCTS[category].length)];
    const manager = MANAGERS[Math.floor(rng() * MANAGERS.length)];
    const channel = weightedPick(rng, CHANNELS, CHANNEL_WEIGHTS);
    const payment = weightedPick(rng, PAYMENT_METHODS, PAYMENT_WEIGHTS);
    const segment = weightedPick(rng, SEGMENTS, SEGMENT_WEIGHTS);

    // ---- Datetime: случайный час/минута внутри дня ----
    const dt = new Date(date);
    dt.setUTCHours(
      Math.floor(rng() * 24),
      Math.floor(rng() * 60),
      Math.floor(rng() * 60),
      0,
    );
    const isoDatetime = dt.toISOString().slice(0, 19);

    // ---- Preferred delivery date: +1..14 дней, иногда null ----
    let preferredDeliveryDate: string | null = null;
    if (rng() > opts.missingRate * 0.4) {
      preferredDeliveryDate = addDays(isoDate, 1 + Math.floor(rng() * 14));
    }

    // ---- Customer since: от 0 до 2000 дней до заказа ----
    const tenureDays = Math.floor(Math.pow(rng(), 1.4) * 2000);
    const customerSince = addDays(isoDate, -tenureDays);

    // ---- Ordinal: уровень лояльности ----
    const loyaltyTiers = LOYALTY_BY_SEGMENT[segment];
    const loyaltyTier = loyaltyTiers[Math.floor(rng() * loyaltyTiers.length)];

    // ---- Ordinal: размер (только для одежды) ----
    let preferredSize: string | null = null;
    if (category === "Одежда") {
      preferredSize = SIZE_OPTIONS[Math.floor(rng() * SIZE_OPTIONS.length)];
    }

    // ---- Geo: координаты склада региона ----
    const [whLat, whLon] = WAREHOUSE_COORDS[region];

    // ---- Булевы ----
    const isPromo = rng() < 0.25;
    const isGift = rng() < 0.08;
    const subscriptionActive =
      segment === "VIP"
        ? rng() < 0.85
        : segment === "Постоянный"
          ? rng() < 0.4
          : rng() < 0.1;

    // ---- Duration: длительность сессии ----
    const sessionDuration = 30 + Math.floor(Math.pow(rng(), 2) * 1200);

    const [ageMin, ageMax] = AGE_BY_SEGMENT[segment];
    const age = Math.floor(ageMin + rng() * (ageMax - ageMin + 1));
    let customerRating: number | null = null;
    if (rng() > opts.missingRate * 0.6) {
      const r = 3.8 + gaussian(rng) * 0.7;
      customerRating = Math.max(1, Math.min(5, Number(r.toFixed(1))));
    }

    const quantity = 1 + Math.floor(Math.pow(rng(), 1.7) * 20);

    const [medianPrice, sigma] = CATEGORY_PRICE[category];
    const unitPrice = Math.max(50, lognormal(rng, medianPrice, sigma));

    let discMax: number;
    switch (segment) {
      case "VIP":
        discMax = 25;
        break;
      case "Постоянный":
        discMax = 15;
        break;
      case "Ушедший":
        discMax = 30;
        break;
      default:
        discMax = 10;
    }
    const discountPct = Math.floor(Math.pow(rng(), 1.8) * discMax);

    const revenue = Number(
      (quantity * unitPrice * (1 - discountPct / 100)).toFixed(2),
    );
    const costRatio = 0.5 + rng() * 0.25;
    const cost = Number((revenue * costRatio).toFixed(2));
    const profit = Number((revenue - cost).toFixed(2));

    const [dMin, dMax] = DELIVERY_BY_REGION[region];
    let deliveryDays: number | null = null;
    if (rng() > opts.missingRate) {
      deliveryDays = dMin + Math.floor(rng() * (dMax - dMin + 1));
    }

    let deliveryRating: number | null = null;
    if (rng() > opts.missingRate * 1.5) {
      const base = 4.2 - Math.max(0, (deliveryDays ?? 5) - 3) * 0.15;
      const r = base + gaussian(rng) * 0.5;
      deliveryRating = Math.max(1, Math.min(5, Number(r.toFixed(1))));
    }

    const isReturned: "Yes" | "No" =
      rng() < RETURN_PROB[category] ? "Yes" : "No";

    yield {
      order_id: `ORD-${String(i + 1).padStart(6, "0")}`,

      order_datetime: isoDatetime,
      order_date: isoDate,
      preferred_delivery_date: preferredDeliveryDate,
      customer_since: customerSince,

      region,
      city,
      category,
      product,
      manager,
      channel,
      payment_method: payment,
      customer_segment: segment,

      loyalty_tier: loyaltyTier as SaleRow["loyalty_tier"],
      preferred_size: preferredSize as SaleRow["preferred_size"],

      customer_age: age,
      customer_rating: customerRating,
      quantity,
      unit_price: Number(unitPrice.toFixed(2)),
      discount_pct: discountPct,
      revenue,
      cost,
      profit,
      delivery_days: deliveryDays,
      delivery_rating: deliveryRating,
      customer_tenure_days: tenureDays,
      session_duration_sec: sessionDuration,

      warehouse_lat: whLat,
      warehouse_lon: whLon,

      has_discount: discountPct > 0,
      is_promo: isPromo,
      is_gift: isGift,
      subscription_active: subscriptionActive,

      is_returned: isReturned,
    };
  }

}

export function generateRows(options: GenOptions): SaleRow[] {
  return Array.from(salesRows(options)).sort((a, b) => a.order_date.localeCompare(b.order_date));
}


export function* salesCsvChunks(options: GenOptions): Generator<{ bytes: Uint8Array<ArrayBuffer>; rows: number }> {
  const encoder = new TextEncoder();
  const batch: string[] = [];
  let count = 0;
  for (const row of salesRows(options, true)) {
    if (count === 0) batch.push("\uFEFF" + Object.keys(row).join(","));
    batch.push(Object.values(row).map(value => {
      if (value == null) return "";
      if (typeof value === "boolean") return value ? "Yes" : "No";
      if (typeof value === "number") return String(value);
      return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
    }).join(","));
    ++count;
    if (count % 4096 === 0) {
      yield { bytes: encoder.encode(batch.join("\r\n") + "\r\n"), rows: count };
      batch.length = 0;
    }
  }
  if (batch.length) yield { bytes: encoder.encode(batch.join("\r\n") + "\r\n"), rows: count };
}

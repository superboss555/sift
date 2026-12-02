interface Issue {
  code: string;
  message: string;
  operation?: string;
  reference?: string;
}

export class SiftError extends Error {
  constructor(readonly issue: Issue, readonly status = 0, cause?: unknown) {
    super(issue.message, { cause });
  }
}

export async function responseError(response: Response) {
  const body = await response.json().catch(() => undefined);
  return new SiftError({
    code: body?.code ?? "SIFT_HTTP_" + response.status,
    message: body?.message ?? "Запрос завершился ошибкой (HTTP " + response.status + ").",
    operation: body?.operation, reference: body?.reference,
  }, response.status);
}

export async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    throw new SiftError({ code: "SIFT_HTTP_CONNECTION", operation: url.split("?")[0], message: "Связь с сервером SIFT прервана." }, 0, error);
  }
  if (!response.ok) throw await responseError(response);
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    throw new SiftError({ code: "SIFT_HTTP_JSON", operation: url.split("?")[0],
      message: "Сервер SIFT вернул неполный или неожиданный ответ (HTTP " + response.status + ")." }, response.status, error);
  }
  return payload as T;
}

const recent = new Map<string, number>();

export function reportIssue(code: string, operation: string, cause: unknown, level: "error" | "warn" = "error", notify = true) {
  if (cause instanceof Error && cause.name === "AbortError") return;
  const issue: Issue = cause instanceof SiftError ? { ...cause.issue, operation } :
    { code, operation, message: cause instanceof Error ? cause.message : String(cause) };
  const now = Date.now();
  for (const [key, at] of recent) if (now - at > 10_000) recent.delete(key);
  const key = [issue.code, issue.operation, issue.message].join("\n");
  if (recent.has(key)) return;
  recent.set(key, now);
  console[level](`[SIFT] [${issue.code}]${issue.reference ? " [" + issue.reference + "]" : ""} ${issue.operation}: ${issue.message}`, cause);
  if (import.meta.env.DEV && !issue.reference) {
    void fetch("/api/native-stream/diagnostics", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: issue.code, operation: operation.slice(0, 160), message: issue.message.slice(0, 800), level }),
      keepalive: true,
    }).catch(() => { /* The browser already has the diagnostic when the server is unreachable. */ });
  }
  if (!notify) return;
  const host = document.querySelector("dialog:modal") ?? document.body;
  let list = host.querySelector<HTMLElement>(":scope > .sift-notices");
  if (!list) {
    list = document.createElement("div");
    list.className = "sift-notices";
    list.setAttribute("aria-live", "polite");
    host.append(list);
  }
  while (list.childElementCount >= 3) list.firstElementChild?.remove();
  const notice = document.createElement("article");
  notice.className = "sift-notice " + level;
  const title = document.createElement("strong");
  title.textContent = operation;
  const message = document.createElement("p");
  message.textContent = issue.message;
  const detail = document.createElement("code");
  detail.textContent = issue.code + (issue.reference ? " · " + issue.reference : "");
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Закрыть уведомление");
  close.textContent = "×";
  close.addEventListener("click", () => notice.remove());
  notice.append(title, message, detail, close);
  list.append(notice);
  if (level === "warn") window.setTimeout(() => notice.remove(), 10_000);
}

if (typeof window !== "undefined") {
  window.addEventListener("error", event => {
    if (event instanceof ErrorEvent) reportIssue("SIFT_UI_RUNTIME", "Ошибка интерфейса", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", event => {
    reportIssue("SIFT_UI_ASYNC", "Ошибка операции", event.reason);
  });
}

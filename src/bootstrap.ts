import { reportIssue } from "./lib/diagnostics.js";

const panel = document.getElementById("startup-issue")!;
const retryKey = "sift-startup-retry";
const retry = panel.querySelector("button")!;
import.meta.hot?.on("vite:error", ({ err }) => {
  reportIssue("SIFT_DEV_UPDATE", "Обновление кода SIFT", err.message);
});
retry.addEventListener("click", () => {
  try { sessionStorage.removeItem(retryKey); } catch { /* Manual reload remains available. */ }
  location.reload();
});

void import("./main.js").then(async ({ initialRestore }) => {
  await initialRestore;
  document.getElementById("page-upload")!.inert = false;
  try { sessionStorage.removeItem(retryKey); } catch { /* The page is already open. */ }
}).catch(error => {
  reportIssue("SIFT_UI_STARTUP", "Загрузка интерфейса", error, "error", false);
  let attempt = 0;
  if (import.meta.env.DEV) {
    try {
      const previous = JSON.parse(sessionStorage.getItem(retryKey) ?? "null");
      attempt = previous && Date.now() - previous.at < 30_000 ? previous.attempt + 1 : 1;
      sessionStorage.setItem(retryKey, JSON.stringify({ attempt, at: Date.now() }));
    } catch { attempt = 0; }
  }
  panel.hidden = false;
  const willRetry = attempt > 0 && attempt <= 3;
  panel.querySelector("p")!.textContent = willRetry
    ? "Интерфейс временно недоступен. SIFT автоматически попробует загрузить его снова."
    : "Интерфейс не загрузился. Подробности записаны в консоль браузера.";
  if (willRetry) window.setTimeout(() => location.reload(), attempt * 900);
});

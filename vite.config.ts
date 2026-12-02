import { defineConfig, type Plugin } from "vite";
import fs from "node:fs/promises";
import path from "node:path";
import type { ServerResponse } from "node:http";
import { systemMonitor } from "./server/system-monitor.js";
import { logIssue } from "./server/diagnostics.js";
import { importFileKey, isNativeWorkspacePath, nativeStream, nativeWorkspaceDir } from "./server/native-stream.js";
import { BROWSER_CSV_MAX_BYTES, LARGE_CSV_BROWSER_MESSAGE } from "./src/lib/csv-limits.js";

const devOperations = {
  SIFT_DATASET_SAVE: "/api/save-dataset",
  SIFT_PROJECT_LIST: "/api/list-files",
  SIFT_PROJECT_READ: "/api/read-file",
};

function devFailure(res: ServerResponse, status: number, code: keyof typeof devOperations, message: string, cause?: unknown) {
  const issue = logIssue(code, message, devOperations[code], cause);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(issue));
}

function siftDevExtras(): Plugin {
  return {
    name: "sift-dev-extras",
    apply: "serve",
    configureServer(server) {
      // ---- 1. Ссылка на генератор в консоль ----
      server.httpServer?.once("listening", () => {
        setImmediate(() => {
          const url = server.resolvedUrls?.local?.[0];
          if (url) {
            console.log(
              `  \x1b[32m➜\x1b[0m  \x1b[1mGenerator:\x1b[0m \x1b[36m${url}generator.html\x1b[0m`,
            );
          }
        });
      });

      // ---- 2. POST /api/save-dataset ----
      server.middlewares.use("/api/save-dataset", async (req, res) => {
        if (req.method !== "POST") {
          return devFailure(res, 405, "SIFT_DATASET_SAVE", "Для сохранения нужен запрос POST.");
        }

        const rawName = req.headers["x-filename"];
        const filename = typeof rawName === "string" ? rawName : "";

        if (!/^[a-z0-9._-]+$/i.test(filename)) {
          return devFailure(res, 400, "SIFT_DATASET_SAVE", "Недопустимое имя файла.");
        }

        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const body = Buffer.concat(chunks);

          const dir = path.resolve(server.config.root, "public", "datasets");
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(path.join(dir, filename), body);

          const sizeKb = (body.length / 1024).toFixed(1);
          console.log(
            `  \x1b[32m✓\x1b[0m  Датасет сохранён: \x1b[36mpublic/datasets/${filename}\x1b[0m (${sizeKb} КБ)`,
          );

          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              ok: true,
              path: `public/datasets/${filename}`,
              size: body.length,
            }),
          );
        } catch (err) {
          devFailure(res, 500, "SIFT_DATASET_SAVE", "Не удалось записать файл в папку датасетов.", err);
        }
      });

      // ---- 3. GET /api/list-files — файловый браузер проекта ----
      server.middlewares.use("/api/list-files", async (req, res) => {
        const url = new URL(req.url ?? "", "http://localhost");
        const subPath = (url.searchParams.get("dir") ?? "")
          .replace(/\\/g, "/")
          .replace(/^\/+/, "")
          .replace(/\/+$/, "");

        if (subPath.includes("..")) {
          return devFailure(res, 400, "SIFT_PROJECT_LIST", "Недопустимый путь к папке.");
        }

        const root = server.config.root.replace(/\\/g, "/");
        const absolute = path.resolve(root, subPath);
        const rootLower = root.toLowerCase();
        const absLower = absolute.replace(/\\/g, "/").toLowerCase();

        if (absLower !== rootLower && !absLower.startsWith(rootLower + "/")) {
          return devFailure(res, 403, "SIFT_PROJECT_LIST", "Папка должна находиться внутри проекта.");
        }

        try {
          const actual = await fs.realpath(absolute);
          if (isNativeWorkspacePath(server.config.root, actual)) {
            return devFailure(res, 403, "SIFT_PROJECT_LIST", "Нет доступа к этой папке.");
          }
          const entries = await fs.readdir(actual, { withFileTypes: true });

          const IGNORED_DIRS = new Set([
            "node_modules",
            ".git",
            ".vscode",
            ".idea",
            "dist",
            ".vite",
          ]);

          const items = await Promise.all(entries
            .filter((e) => {
              if (e.name.startsWith(".")) return false;
              if (e.isDirectory() && IGNORED_DIRS.has(e.name)) return false;
              return e.isFile() || e.isDirectory();
            })
            .map(async (e) => {
              const relative = subPath ? `${subPath}/${e.name}` : e.name;
              if (e.isDirectory()) return { name: e.name, type: "dir", path: relative };
              const full = path.join(actual, e.name);
              const info = /\.(csv|xlsx|xls)$/i.test(e.name) ? await fs.lstat(full).catch(() => undefined) : undefined;
              return { name: e.name, type: "file", path: relative,
                fileKey: info?.isFile() ? importFileKey(full, info) : undefined };
            }));

          items.sort((a, b) => {
            if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
            return a.name.localeCompare(b.name);
          });

          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ path: subPath, items }));
        } catch (err) {
          devFailure(res, 404, "SIFT_PROJECT_LIST", "Не удалось прочитать папку проекта.", err);
        }
      });

      // ---- 4. GET /api/read-file — читает файл внутри проекта ----
      //      Принимает либо относительный путь от корня (public/datasets/foo.xlsx),
      //      либо абсолютный (D:/sift/...).
      server.middlewares.use("/api/read-file", async (req, res) => {
        const url = new URL(req.url ?? "", "http://localhost");
        const rawPath = url.searchParams.get("path") ?? "";
        if (!rawPath) {
          return devFailure(res, 400, "SIFT_PROJECT_READ", "Путь к файлу не указан.");
        }

        const root = server.config.root.replace(/\\/g, "/");
        const rootLower = root.toLowerCase();

        const isAbs = /^[a-zA-Z]:[\\/]/.test(rawPath) || /^\//.test(rawPath);
        let absolute: string;

        if (isAbs) {
          let p = rawPath.replace(/\\/g, "/");
          p = p.replace(/^vscode-file:\/\/vscode-app\//, "");
          p = p.replace(/^file:\/\/\//, "/");
          p = p.replace(/^\/([a-zA-Z]:)/, "$1");

          const pLower = p.toLowerCase();
          const idx = pLower.indexOf(rootLower);
          if (idx === -1) {
            return devFailure(res, 403, "SIFT_PROJECT_READ", "Файл должен находиться внутри проекта.");
          }
          const rel = p.slice(idx + root.length).replace(/^\/+/, "");
          absolute = path.resolve(root, rel);
        } else {
          if (rawPath.includes("..")) {
            return devFailure(res, 400, "SIFT_PROJECT_READ", "Недопустимый путь к файлу.");
          }
          absolute = path.resolve(root, rawPath.replace(/^\/+/, ""));
        }

        const absLower = absolute.replace(/\\/g, "/").toLowerCase();
        if (absLower !== rootLower && !absLower.startsWith(rootLower + "/")) {
          return devFailure(res, 403, "SIFT_PROJECT_READ", "Файл должен находиться внутри проекта.");
        }

        try {
          const actual = await fs.realpath(absolute);
          if (isNativeWorkspacePath(server.config.root, actual)) {
            return devFailure(res, 403, "SIFT_PROJECT_READ", "Нет доступа к этому файлу.");
          }
          const name = path.basename(absolute);
          const ext = name.split(".").pop()?.toLowerCase() ?? "";
          if (ext === "csv" && (await fs.stat(actual)).size > BROWSER_CSV_MAX_BYTES) {
            return devFailure(res, 413, "SIFT_PROJECT_READ", LARGE_CSV_BROWSER_MESSAGE);
          }
          if (ext === "xlsx" && (await fs.stat(actual)).size > BROWSER_CSV_MAX_BYTES) {
            return devFailure(res, 413, "SIFT_PROJECT_READ", "Для большого XLSX запустите локальное ядро и откройте файл повторно.");
          }
          const data = await fs.readFile(actual);

          const mime =
            ext === "csv"
              ? "text/csv; charset=utf-8"
              : ext === "xlsx"
                ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                : ext === "xls"
                  ? "application/vnd.ms-excel"
                  : "application/octet-stream";

          res.statusCode = 200;
          res.setHeader("Content-Type", mime);
          res.setHeader("X-Filename", name);
          res.end(data);
        } catch (err) {
          devFailure(res, 404, "SIFT_PROJECT_READ", "Не удалось прочитать файл из проекта.", err);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [siftDevExtras(), systemMonitor(), nativeStream()],
  build: { copyPublicDir: false },

  server: {
    // Явно фиксируем: dev-сервер не открывает браузер сам.
    // Иначе на Windows окно Edge выводится на передний план.
    open: false,
    forwardConsole: false,
    hmr: { overlay: false },
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/" + nativeWorkspaceDir + "/**",
      "**/sift-merge-??????/**", "**/sift-xlsx-??????/**"] },
    watch: {
      ignored: ["**/public/datasets/**"],
    },
  },
});

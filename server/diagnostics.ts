import { randomUUID } from "node:crypto";

export function logIssue(code: string, message: string, operation: string, cause?: unknown, warning = false) {
  const reference = randomUUID().slice(0, 8);
  const log = warning ? console.warn : console.error;
  log(`[SIFT] [${code}] [${reference}] ${operation}: ${message}`, ...(cause === undefined ? [] : [cause]));
  return { code, message, operation, reference };
}

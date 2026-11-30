import { log } from "../host/send.ts";

function format(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function write(level: "debug" | "info" | "warn" | "error", data: unknown[]): void {
  log(level, data.map(format).join(" "));
}

export const console = {
  log: (...data: unknown[]): void => write("info", data),
  info: (...data: unknown[]): void => write("info", data),
  debug: (...data: unknown[]): void => write("debug", data),
  warn: (...data: unknown[]): void => write("warn", data),
  error: (...data: unknown[]): void => write("error", data),
};

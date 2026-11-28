// Structured logs: one JSON object per line on stdout (errors on stderr).
export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type Fields = Record<string, unknown>;
export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
  child(fields: Fields): Logger;
}

function clean(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Error) return { name: v.name, message: v.message };
  if (v && typeof v === "object" && "toBase58" in v && typeof (v as { toBase58: unknown }).toBase58 === "function") return (v as { toBase58(): string }).toBase58();
  return v;
}

export function createLogger(level: Level = "info", base: Fields = {}, write: (line: string, level: Level) => void = defaultWrite): Logger {
  const emit = (l: Level, msg: string, fields?: Fields) => {
    if (ORDER[l] < ORDER[level]) return;
    const rec: Fields = { ts: new Date().toISOString(), level: l, msg };
    for (const [k, v] of Object.entries({ ...base, ...fields })) rec[k] = clean(v);
    write(JSON.stringify(rec), l);
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (f) => createLogger(level, { ...base, ...f }, write),
  };
}

function defaultWrite(line: string, level: Level) {
  (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

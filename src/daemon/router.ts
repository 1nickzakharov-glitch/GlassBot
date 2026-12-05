// Minimal typed router: method + path patterns with :params, JSON bodies, HttpError for failures.
import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, message: string, code = "http") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
}

export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

export class Router {
  #routes: Route[] = [];

  add(method: string, path: string, handler: Handler): this {
    this.#routes.push({ method, parts: path.split("/").filter(Boolean), handler });
    return this;
  }

  get(path: string, h: Handler): this { return this.add("GET", path, h); }
  post(path: string, h: Handler): this { return this.add("POST", path, h); }
  patch(path: string, h: Handler): this { return this.add("PATCH", path, h); }
  put(path: string, h: Handler): this { return this.add("PUT", path, h); }
  delete(path: string, h: Handler): this { return this.add("DELETE", path, h); }

  /** Returns the matching handler + params, or null. */
  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    const segs = pathname.split("/").filter(Boolean).map(decodeSegment);
    for (const r of this.#routes) {
      if (r.method !== method || r.parts.length !== segs.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < segs.length; i++) {
        const p = r.parts[i]!;
        if (p.startsWith(":")) params[p.slice(1)] = segs[i]!;
        else if (p !== segs[i]) { ok = false; break; }
      }
      if (ok) return { handler: r.handler, params };
    }
    return null;
  }
}

function decodeSegment(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/* ── body validation helpers ── */

export function expectObject(v: unknown, what = "тело запроса"): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, `Некорректное поле: ${what}`, "validation");
  return v as Record<string, unknown>;
}

export function expectString(v: unknown, what: string, opts: { min?: number; max?: number; required?: boolean } = {}): string {
  if (v === undefined || v === null) {
    if (opts.required) throw new HttpError(400, `Не хватает поля: ${what}`, "validation");
    return "";
  }
  if (typeof v !== "string") throw new HttpError(400, `Некорректное поле: ${what}`, "validation");
  const s = v.trim();
  if (opts.required && s.length < (opts.min ?? 1)) throw new HttpError(400, `Пустое поле: ${what}`, "validation");
  if (opts.max && s.length > opts.max) throw new HttpError(400, `Поле слишком длинное: ${what} (до ${opts.max})`, "validation");
  return s;
}

export function expectNumber(v: unknown, what: string, opts: { min?: number; max?: number } = {}): number {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new HttpError(400, `Некорректное число: ${what}`, "validation");
  if (opts.min !== undefined && n < opts.min) throw new HttpError(400, `Слишком маленькое значение: ${what}`, "validation");
  if (opts.max !== undefined && n > opts.max) throw new HttpError(400, `Слишком большое значение: ${what}`, "validation");
  return n;
}

export function expectBool(v: unknown, what: string): boolean {
  if (typeof v !== "boolean") throw new HttpError(400, `Некорректное значение: ${what}`, "validation");
  return v;
}

export function expectId(v: unknown, what: string): string {
  const s = expectString(v, what, { required: true, max: 80 });
  if (!/^[a-z0-9_-]+$/i.test(s)) throw new HttpError(400, `Некорректный идентификатор: ${what}`, "validation");
  return s;
}

export function optionalBool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

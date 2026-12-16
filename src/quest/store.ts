// Where the quest keeps its state: Upstash Redis in production (KV_REST_API_URL / _TOKEN from the
// Vercel integration, or UPSTASH_REDIS_REST_URL / _TOKEN), an in-memory map in tests. Only the few
// commands the quest uses. Nothing here touches the Probe's purchase log or verdicts.
import { Redis } from "@upstash/redis";

export interface Store {
  get<T = unknown>(k: string): Promise<T | null>;
  /** SET; `nx` returns false when the key already exists. `ex` in seconds. */
  set(k: string, v: unknown, o?: { nx?: boolean; ex?: number }): Promise<boolean>;
  del(k: string): Promise<void>;
  incrby(k: string, n: number, ex?: number): Promise<number>;
  sadd(k: string, m: string, ex?: number): Promise<void>;
  scard(k: string): Promise<number>;
  zincrby(k: string, n: number, m: string, ex?: number): Promise<void>;
  /** Highest first. */
  ztop(k: string, n: number): Promise<{ member: string; score: number }[]>;
  lpush(k: string, v: unknown, max: number): Promise<void>;
  lrange<T = unknown>(k: string, n: number): Promise<T[]>;
}

export function upstashStore(): Store | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const r = new Redis({ url, token });
  return {
    get: (k) => r.get(k),
    set: async (k, v, o = {}) => {
      const opts: any = {};
      if (o.ex) opts.ex = o.ex;
      if (o.nx) opts.nx = true;
      return (await r.set(k, v, opts)) === "OK";
    },
    del: async (k) => void (await r.del(k)),
    incrby: async (k, n, ex) => {
      const v = await r.incrby(k, n);
      if (ex) await r.expire(k, ex);
      return v;
    },
    sadd: async (k, m, ex) => {
      await r.sadd(k, m);
      if (ex) await r.expire(k, ex);
    },
    scard: (k) => r.scard(k),
    zincrby: async (k, n, m, ex) => {
      await r.zincrby(k, n, m);
      if (ex) await r.expire(k, ex);
    },
    ztop: async (k, n) => {
      const flat = (await r.zrange(k, 0, n - 1, { rev: true, withScores: true })) as (string | number)[];
      const out: { member: string; score: number }[] = [];
      for (let i = 0; i < flat.length; i += 2) out.push({ member: String(flat[i]), score: Number(flat[i + 1]) });
      return out;
    },
    lpush: async (k, v, max) => {
      await r.lpush(k, JSON.stringify(v));
      await r.ltrim(k, 0, max - 1);
    },
    lrange: async (k, n) => ((await r.lrange(k, 0, n - 1)) as unknown[]).map((x) => (typeof x === "string" ? JSON.parse(x) : x)) as any,
  };
}

/** In-memory store (tests, local runs). Expiry is ignored. */
export function memoryStore(): Store & { dump(): Map<string, unknown> } {
  const m = new Map<string, any>();
  return {
    dump: () => m,
    get: async (k) => (m.has(k) ? structuredClone(m.get(k)) : null),
    set: async (k, v, o = {}) => {
      if (o.nx && m.has(k)) return false;
      m.set(k, structuredClone(v));
      return true;
    },
    del: async (k) => void m.delete(k),
    incrby: async (k, n) => {
      const v = (Number(m.get(k)) || 0) + n;
      m.set(k, v);
      return v;
    },
    sadd: async (k, x) => void (m.get(k) ?? m.set(k, new Set()).get(k)).add(x),
    scard: async (k) => (m.get(k)?.size as number) ?? 0,
    zincrby: async (k, n, x) => {
      const z: Map<string, number> = m.get(k) ?? m.set(k, new Map()).get(k);
      z.set(x, (z.get(x) ?? 0) + n);
    },
    ztop: async (k, n) =>
      [...((m.get(k) as Map<string, number>) ?? new Map()).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([member, score]) => ({ member, score })),
    lpush: async (k, v, max) => {
      const l: unknown[] = m.get(k) ?? m.set(k, []).get(k);
      l.unshift(structuredClone(v));
      l.length = Math.min(l.length, max);
    },
    lrange: async (k, n) => structuredClone(((m.get(k) as unknown[]) ?? []).slice(0, n)) as any,
  };
}

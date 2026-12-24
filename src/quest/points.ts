// Points and the leaderboard. One settled payment = one point for the payer (an agent wallet's
// payments go to the participant it belongs to), at most QUEST_DAILY_POINT_CAP per address per UTC
// day; payments over the cap are recorded but earn nothing. Weeks run Monday to Sunday (UTC).
import type { Store } from "./store.js";

export type Payment = { payer: string; path: string; amount: string; tx: string; network: string; ts: string };
/** free: paid from the free runs the operator put in the agent wallet; self: paid with the payer's own funds. */
export type Funding = "free" | "self";
export type Recorded = { counted: boolean; duplicate: boolean; points_to: string; source: "agent" | "external"; funded: Funding };

const DAY = 86_400;
export const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/** Monday (UTC) of the week holding d. */
export function weekOf(d: Date): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return dayOf(x);
}
export const lower = (a: string) => a.toLowerCase();

export const K = {
  pay: (tx: string) => `q:pay:${lower(tx)}`,
  recent: "q:recent",
  agentOwner: (agent: string) => `q:agent:${lower(agent)}`,
  participant: (addr: string) => `q:p:${lower(addr)}`,
  dayPoints: (day: string, addr: string) => `q:pts:${day}:${lower(addr)}`,
  week: (week: string) => `q:lb:${week}`,
  stats: (day: string, f: "total" | "agent" | "external" | Funding) => `q:st:${day}:${f}`,
  /** Free-run balance (USDC base units) still unspent in a participant's agent wallet. */
  freeLeft: (addr: string) => `q:freeleft:${lower(addr)}`,
  payers: (day: string) => `q:payers:${day}`,
  days: "q:days",
};

/** Record one settled payment (idempotent by tx) and give its point. */
export async function recordPayment(s: Store, p: Payment, cap: number, now = new Date(p.ts)): Promise<Recorded> {
  const payer = lower(p.payer);
  const owner = await s.get<string>(K.agentOwner(payer));
  const source = owner ? "agent" : "external";
  const to = owner ?? payer;
  if (!(await s.set(K.pay(p.tx), { ...p, payer, points_to: to, source }, { nx: true, ex: 400 * DAY }))) return { counted: false, duplicate: true, points_to: to, source, funded: "self" };
  // An agent wallet spends its free runs first; anything past them, and every external payment, is self-funded.
  let funded: Funding = "self";
  if (owner) {
    const amt = Number(p.amount) || 0;
    const left = await s.incrby(K.freeLeft(owner), -amt, 400 * DAY);
    if (left >= 0 && amt > 0) funded = "free";
    else await s.incrby(K.freeLeft(owner), amt, 400 * DAY);
  }
  const day = dayOf(now);
  await s.lpush(K.recent, { ...p, payer, points_to: to, source, funded }, 500);
  await s.incrby(K.stats(day, "total"), 1, 400 * DAY);
  await s.incrby(K.stats(day, source), 1, 400 * DAY);
  await s.incrby(K.stats(day, funded), 1, 400 * DAY);
  await s.sadd(K.payers(day), payer, 400 * DAY);
  await s.zincrby(K.days, 0, day);
  const n = await s.incrby(K.dayPoints(day, to), 1, 3 * DAY);
  const counted = n <= cap;
  if (counted) await s.zincrby(K.week(weekOf(now)), 1, to, 120 * DAY);
  return { counted, duplicate: false, points_to: to, source, funded };
}

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export async function leaderboard(s: Store, now = new Date(), n = 50) {
  const thisWeek = weekOf(now);
  const last = new Date(`${thisWeek}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 7);
  const lastWeek = dayOf(last);
  const rows = async (w: string) =>
    Promise.all((await s.ztop(K.week(w), n)).map(async (r, i) => ({ rank: i + 1, address: shortAddr(r.member), points: r.score, joined: !!(await s.get(K.participant(r.member))) })));
  return { this_week: { week_start: thisWeek, rows: await rows(thisWeek) }, last_week: { week_start: lastWeek, rows: await rows(lastWeek) } };
}

export async function stats(s: Store, now = new Date(), days = 30) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - i);
    const day = dayOf(d);
    const total = Number(await s.get(K.stats(day, "total"))) || 0;
    out.push({
      date: day, payments: total, payers: total ? await s.scard(K.payers(day)) : 0,
      from_agents: Number(await s.get(K.stats(day, "agent"))) || 0, from_external: Number(await s.get(K.stats(day, "external"))) || 0,
      free_funded: Number(await s.get(K.stats(day, "free"))) || 0, self_funded: Number(await s.get(K.stats(day, "self"))) || 0,
    });
  }
  return out;
}

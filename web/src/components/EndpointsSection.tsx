import { useEffect, useState } from "react";
import { getJson } from "@/lib/data";
import { type L, type Lang, useLang } from "@/lib/i18n";
import { NOT_MEASURED, RESULT_GROUPS, type ResultGroup, groupOf, resultLabel } from "@/lib/results";
import type { Curated, Item } from "./CuratedSection";
import { SectionTitle } from "./SectionTitle";

// Every endpoint the Probe buys, with its latest result. Built from /data/curated.json as it is
// (the same file as the cards above); nothing is counted anew here.

type Card = { name: string; party: "1P" | "3P"; item_ids: string[] };
type Data = Curated & { cards: Card[] };

type Row = { id: string; seller: string; party: "1P" | "3P" | null; method: string; path: string; price: number | null; network: string | null; code: string | null; asked: boolean; date: string | null };

const COLS: L[] = [
  { ja: "seller", en: "Seller", zh: "卖家" },
  { ja: "エンドポイント", en: "Endpoint", zh: "端点" },
  { ja: "価格", en: "Price", zh: "价格" },
  { ja: "ネットワーク", en: "Network", zh: "网络" },
  { ja: "直近の結果", en: "Latest result", zh: "最近结果" },
  { ja: "確認日", en: "Checked on", zh: "检查日期" },
];
const ALL: L = { ja: "すべて", en: "All", zh: "全部" };
const NOT_YET: L = { ja: "まだ購入していない", en: "Not bought yet", zh: "尚未购买" };

const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
};
const networkOf = (chain: string | null | undefined, network: string | null | undefined) => {
  const n = `${chain ?? ""} ${network ?? ""}`.toLowerCase();
  return n.includes("solana") ? "Solana" : n.includes("base") || n.includes("8453") ? "Base" : null;
};

function rowsOf(d: Data): Row[] {
  const cardOf = new Map<string, Card>();
  for (const c of d.cards ?? []) for (const id of c.item_ids) cardOf.set(id, c);
  return d.items
    .map((i: Item): Row => {
      const l = i.last as (Item["last"] & { network?: string | null }) | null;
      // The price the 402 asked (atomic USDC), else the catalog's price before the first purchase.
      const amount = l?.amount && /^\d+$/.test(l.amount) ? Number(l.amount) / 1e6 : null;
      const card = cardOf.get(i.id);
      return {
        id: i.id, seller: card?.name ?? i.host, party: card?.party ?? null,
        method: l?.request?.method ?? "", path: pathOf(l?.request?.url ?? i.url),
        price: amount ?? i.price_usd, network: networkOf(l?.chain, l?.network), code: l?.category ?? null, asked: !!l, date: l?.date ?? null,
      };
    })
    .sort((a, b) => a.seller.localeCompare(b.seller) || (a.price ?? Infinity) - (b.price ?? Infinity) || a.path.localeCompare(b.path));
}

const priceText = (p: number | null) => (p === null ? "—" : `${p} USDC`);
const resultText = (r: Row, lang: Lang) => resultLabel(r.code)?.[lang] ?? (r.asked ? NOT_MEASURED : NOT_YET)[lang];
const tone = (g: ResultGroup | null) =>
  g === "C3" ? "text-emerald-300" : g === "C2" ? "text-amber-300" : g === "C1" ? "text-rose-300" : "text-muted-foreground";

function Party({ p }: { p: Row["party"] }) {
  if (!p) return null;
  return <span className="ml-1.5 rounded border border-white/25 px-1 font-mono text-[10px] text-white/60">{p}</span>;
}

export function EndpointsSection() {
  const { t, lang } = useLang();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [only, setOnly] = useState<ResultGroup | "">("");
  useEffect(() => {
    getJson<Data>("/data/curated.json").then(setD, (e) => setErr(String(e?.message ?? e)));
  }, []);
  const all = d ? rowsOf(d) : [];
  const rows = all.filter((r) => !only || groupOf(r.code) === only);
  const count = (g: ResultGroup) => all.filter((r) => groupOf(r.code) === g).length;

  return (
    <section id="endpoints" className="mx-auto max-w-7xl scroll-mt-8 px-6 py-24 sm:px-8">
      <SectionTitle
        eyebrow="Endpoints"
        title={t({ ja: "チェックしているエンドポイント", en: "Endpoints we check", zh: "我们检查的端点" })}
      >
        <p>{t({ ja: "Seller Probeが買っている全エンドポイントと、直近の結果。", en: "Every endpoint Seller Probe buys, with the latest result.", zh: "Seller Probe 购买的所有端点及最近一次结果。" })}</p>
      </SectionTitle>
      {err && <p className="text-sm text-muted-foreground">{t({ ja: "読み込めませんでした", en: "Could not load", zh: "无法加载" })}（{err}）</p>}

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t({ ja: "結果で絞り込む", en: "Filter by result", zh: "按结果筛选" })}>
        {[{ key: "" as const, label: ALL, n: all.length }, ...RESULT_GROUPS.map((g) => ({ key: g.key, label: g.label, n: count(g.key) }))].map((f) => (
          <button
            key={f.key || "all"}
            type="button"
            onClick={() => setOnly(f.key)}
            aria-pressed={only === f.key}
            className={`rounded-full border px-3 py-1 text-xs transition-colors ${only === f.key ? "border-white/60 bg-white/15 text-white" : "border-white/20 text-white/70 hover:text-white"}`}
          >
            {t(f.label)} <span className="tabular-nums text-white/50">{f.n}</span>
          </button>
        ))}
      </div>

      {/* PC: a table */}
      <div className="hidden overflow-hidden rounded-xl border bg-card/60 md:block">
        <table className="w-full table-fixed text-left text-sm">
          <colgroup>
            <col className="w-[18%]" />
            <col className="w-[30%]" />
            <col className="w-[11%]" />
            <col className="w-[9%]" />
            <col className="w-[20%]" />
            <col className="w-[12%]" />
          </colgroup>
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b border-border">
              {COLS.map((c) => (
                <th key={c.en} className="px-3 py-2 font-normal">
                  {t(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.id} className="align-top">
                <td className="break-words px-3 py-2">
                  {r.seller}
                  <Party p={r.party} />
                </td>
                <td className="break-all px-3 py-2 font-mono text-xs text-white/80">
                  {r.method && <span className="mr-1.5 text-white/50">{r.method}</span>}
                  {r.path}
                </td>
                <td className="px-3 py-2 tabular-nums">{priceText(r.price)}</td>
                <td className="px-3 py-2">{r.network ?? "—"}</td>
                <td className={`px-3 py-2 ${tone(groupOf(r.code))}`}>{resultText(r, lang)}</td>
                <td className="px-3 py-2 tabular-nums text-muted-foreground">{r.date ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phone: one card per endpoint, nothing wider than the screen */}
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="rounded-xl border bg-card/60 px-4 py-3 text-sm">
            <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="font-medium">
                {r.seller}
                <Party p={r.party} />
              </span>
              <span className={`text-xs ${tone(groupOf(r.code))}`}>{resultText(r, lang)}</span>
            </p>
            <p className="mt-1 break-all font-mono text-xs text-white/75">
              {r.method && <span className="mr-1.5 text-white/50">{r.method}</span>}
              {r.path}
            </p>
            <p className="mt-1 text-xs tabular-nums text-muted-foreground">
              {priceText(r.price)} · {r.network ?? "—"} · {t(COLS[5])} {r.date ?? "—"}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

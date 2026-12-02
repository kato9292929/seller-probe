import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { getJson } from "@/lib/data";
import { type L, type Lang, fmtDate, useLang } from "@/lib/i18n";
import { type Category, type Curated, EndpointDetail, type Item, categoryLabel } from "./CuratedSection";


// The cards follow x402jp.com's "x402 Endpoint" section: logo, name and 1P/3P badge, host ·
// category, price and endpoint count, two columns in one glass panel. Numbers and dates come from
// /data/curated.json (written by the build), never from this file.

type Card = {
  operator: string; slug: string; name: string; party: "1P" | "3P"; via: string | null; host: string; domain: string | null; category: string | null;
  logo: string | null; logo_source: string; initials: string;
  badge: string; badge_label: string; badge_runs?: number;
  endpoints: number; bought: number; as_described: number; price_min: number | null; tx: number | null; buyers: number | null;
  delivered_without_payment: number; not_bought_reason: string | null; not_bought_codes?: { code: string; price?: number }[];
  item_ids: string[];
};
type Data = Curated & { summary: { operators: number; endpoints: number; purchased_on: string | null }; cards: Card[] };

// Green / yellow / red / grey, always with the word in the badge (not colour alone).
const STYLE = {
  green: "border-emerald-400/40 bg-emerald-400/15 text-emerald-300",
  teal: "border-teal-300/30 bg-teal-300/10 text-teal-200",
  amber: "border-amber-400/40 bg-amber-400/15 text-amber-300",
  red: "border-rose-400/40 bg-rose-400/15 text-rose-300",
  violet: "border-violet-300/40 bg-violet-300/10 text-violet-200",
  grey: "border-white/20 bg-white/10 text-white/60",
};
const badgeStyle = (b: string) =>
  b === "C3" ? STYLE.green : b === "C4" ? STYLE.teal : b === "C2" ? STYLE.amber : b === "C1" || b.startsWith("B") && b !== "B4" ? STYLE.red : b === "varies" ? STYLE.violet : STYLE.grey;
const VARIES: L = { ja: "結果が週ごとに変わる", en: "Varies week to week", zh: "每周结果不同" };
const NONE: L = { ja: "未購入", en: "Not bought", zh: "未购买" };

/** The badge word: the verdict (code + label from the data), "varies", and "記録N回" under three runs. */
function badgeText(c: Card, cats: Category[] | undefined, lang: Lang): string {
  const base = c.badge === "varies" ? VARIES[lang] : c.badge === "none" ? NONE[lang] : categoryLabel(cats, c.badge, lang, c.badge_label);
  const n = c.badge_runs ?? 0;
  const runs = c.badge !== "none" && n > 0 && n < 3 ? { ja: `（記録${n}回）`, en: ` (${n} run${n > 1 ? "s" : ""} on record)`, zh: `（记录 ${n} 次）` }[lang] : "";
  return base + runs;
}

function notBoughtText(c: Card, cats: Category[] | undefined, lang: Lang): string {
  if (!c.not_bought_codes?.length) return c.not_bought_reason ?? NONE[lang];
  return c.not_bought_codes
    .map((x) =>
      x.code === "not_yet"
        ? ({ ja: "まだ購入していない", en: "Not bought yet", zh: "尚未购买" } as L)[lang]
        : categoryLabel(cats, x.code, lang, x.code) + (x.price !== undefined ? `（$${x.price}）` : ""),
    )
    .join(lang === "en" ? " · " : "・");
}

function countText(c: Card, lang: Lang): string {
  const extra = c.delivered_without_payment
    ? { ja: `＋送金なしで届いた${c.delivered_without_payment}件`, en: ` + ${c.delivered_without_payment} delivered without a transfer`, zh: `＋未转账即交付 ${c.delivered_without_payment} 个` }[lang]
    : "";
  return { ja: `${c.bought}件中${c.as_described}件`, en: `${c.as_described} of ${c.bought}`, zh: `${c.bought} 个中 ${c.as_described} 个` }[lang] + extra;
}

const price = (p: number | null, lang: Lang) => (p === null ? "—" : p === 0 ? (lang === "zh" ? "免费" : "Free") : lang === "zh" ? `$${p} 起` : `From $${p}`);

function Logo({ c }: { c: Card }) {
  if (c.logo) return <img src={c.logo} alt="" width={36} height={36} loading="lazy" className="h-9 w-9 shrink-0 rounded-lg bg-white object-contain p-1" />;
  return <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#e9e7fb] text-[11px] font-bold text-[#3b2f9e]">{c.initials}</span>;
}

function CardRow({ c, onOpen, dup, cats }: { c: Card; onOpen: () => void; dup: boolean; cats: Category[] | undefined }) {
  const { t, lang } = useLang();
  // Two operators under one brand (e.g. BlockRun on Base and on Solana) are told apart by their host.
  const sub = c.party === "3P" && c.via ? `via ${c.via}` : dup ? c.host : (c.domain ?? c.host);
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.04]">
        <Logo c={c} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-medium text-white">
            <span className="truncate">{c.name}</span>
            {c.party === "1P" ? (
              <span className="rounded border border-white/25 px-1 font-mono text-[10px] text-white/60">1P</span>
            ) : (
              <span className="rounded border border-white/20 bg-white/10 px-1 font-mono text-[10px] text-white/80">3P</span>
            )}
          </p>
          <p className="truncate text-xs text-white/45">
            {sub}
            {c.category ? ` · ${c.category}` : ""}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeStyle(c.badge)}`}>{badgeText(c, cats, lang)}</span>
          <p className="mt-1 text-[11px] text-white/45">
            {c.bought ? countText(c, lang) : notBoughtText(c, cats, lang)}
            {c.bought ? ` · ${price(c.price_min, lang)}` : ""}
          </p>
        </div>
      </button>
    </li>
  );
}

/** The cards in two columns (one on a phone), split like the official section: left half, right half. */
function CardGrid({ cards, onOpen, cats }: { cards: Card[]; onOpen: (c: Card) => void; cats: Category[] | undefined }) {
  const half = Math.ceil(cards.length / 2);
  const names = cards.reduce<Record<string, number>>((a, c) => ((a[c.name] = (a[c.name] ?? 0) + 1), a), {});
  return (
    <div className="liquid-glass mt-6 grid overflow-hidden rounded-2xl md:grid-cols-2 md:divide-x md:divide-white/10">
      {[cards.slice(0, half), cards.slice(half)].map((col, k) => (
        <ul key={k} className={`divide-y divide-white/10 ${k === 1 ? "border-t border-white/10 md:border-t-0" : ""}`}>
          {col.map((c) => (
            <CardRow key={c.operator} c={c} dup={names[c.name] > 1} cats={cats} onOpen={() => onOpen(c)} />
          ))}
        </ul>
      ))}
    </div>
  );
}

function OperatorDialog({ card, items, categories, onClose }: { card: Card | null; items: Item[]; categories: Category[] | undefined; onClose: () => void }) {
  const { t, lang } = useLang();
  return (
    <Dialog open={!!card} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        {card && (
          <>
            <DialogTitle className="flex items-center gap-3">
              <Logo c={card} />
              <span>{card.name}</span>
              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeStyle(card.badge)}`}>{badgeText(card, categories, lang)}</span>
            </DialogTitle>
            <DialogDescription>
              {t({
                ja: `${card.host} · x402 Endpoint の tx ${card.tx?.toLocaleString() ?? "—"}・buyer ${card.buyers?.toLocaleString() ?? "—"} · 決済まで進んだエンドポイント ${card.bought} 件中、C3 届いた・説明どおり ${card.as_described} 件`,
                en: `${card.host} · x402 Endpoint tx ${card.tx?.toLocaleString() ?? "—"}, buyers ${card.buyers?.toLocaleString() ?? "—"} · ${card.as_described} of ${card.bought} endpoints that reached payment were C3, delivered as published`,
                zh: `${card.host} · x402 Endpoint 的 tx ${card.tx?.toLocaleString() ?? "—"}、买家 ${card.buyers?.toLocaleString() ?? "—"} · 进入付款阶段的 ${card.bought} 个端点中，C3 已交付・与说明一致的有 ${card.as_described} 个`,
              })}
            </DialogDescription>
            <div className="mt-2 space-y-3">
              {items.map((i) => (
                <div key={i.id} className="rounded-lg border bg-card/60 px-4 py-3">
                  <p className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[11px] ${i.last?.category ? badgeStyle(i.last.category) : "border-white/20 text-white/70"}`}
                    >
                      {categoryLabel(categories, i.last?.category, lang, t({ ja: "まだ購入していない", en: "Not bought yet", zh: "尚未购买" }))}
                    </span>
                    <span className="break-all text-white/80">
                      {i.last?.request?.method ?? ""} {new URL(i.url).pathname}
                    </span>
                    {i.price_usd !== null && <span className="text-white/45">${i.price_usd}</span>}
                  </p>
                  <EndpointDetail i={i} />
                </div>
              ))}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function useCurated() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    getJson<Data>("/data/curated.json").then(setD, (e) => setErr(String(e?.message ?? e)));
  }, []);
  return { d, err };
}

/** Top of the home page (`limit` cards) and the full list on /purchases (no limit). */
export function OperatorCards({ limit, full = false }: { limit?: number; full?: boolean }) {
  const { t, lang } = useLang();
  const { d, err } = useCurated();
  const [open, setOpen] = useState<Card | null>(null);
  const cards = d?.cards ?? [];
  const shown = limit ? cards.slice(0, limit) : cards;
  const items = open && d ? d.items.filter((i) => open.item_ids.includes(i.id)) : [];
  const date = fmtDate(d?.summary.purchased_on ?? null, lang);
  return (
    <section id="purchases" className="mx-auto max-w-7xl scroll-mt-8 px-6 py-24 sm:px-8">
      <div>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="mb-3 text-xs uppercase tracking-[0.2em] text-muted-foreground">Seller Probe</p>
            <h2 className="text-4xl font-normal leading-tight tracking-tight sm:text-5xl" style={{ fontFamily: "'Instrument Serif', serif" }}>
              {t({
                ja: "使われている API を、使い方どおりに買った結果",
                en: "APIs in real use, bought the way they are documented",
                zh: "按说明的方式购买正在被使用的 API 的结果",
              })}
            </h2>
            <p className="mt-4 max-w-3xl leading-relaxed text-muted-foreground">
              {d
                ? t({
                    ja: `x402 Endpoint で使われている ${d.summary.operators} 事業者（${d.summary.endpoints} エンドポイント）を、実際に払って確かめた結果（${date}購入）。`,
                    en: `${d.summary.operators} sellers in use on x402 Endpoint (${d.summary.endpoints} endpoints), checked by actually paying them (bought ${date}).`,
                    zh: `对 x402 Endpoint 上正在被使用的 ${d.summary.operators} 个卖家（${d.summary.endpoints} 个端点）实际付款验证的结果（${date}购买）。`,
                  })
                : err
                  ? t({ ja: "結果を読み込めませんでした", en: "Could not load the results", zh: "无法加载结果" }) + `（${err}）`
                  : t({ ja: "読み込み中…", en: "Loading…", zh: "加载中…" })}
            </p>
          </div>
          {!full && (
            <a href="/purchases" className="inline-flex items-center gap-1.5 text-sm text-white/80 transition-colors hover:text-white">
              {t({ ja: "結果を全部見る", en: "See all results", zh: "查看全部结果" })}
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
                <path d="M7 7h10v10" />
                <path d="M7 17 17 7" />
              </svg>
            </a>
          )}
        </div>
        {shown.length > 0 && <CardGrid cards={shown} onOpen={setOpen} cats={d?.categories} />}
        <p className="mt-3 text-[11px] text-white/40">
          {t({
            ja: "1P は自社ドメインでの提供、3P は決済ゲートウェイ経由の提供です。",
            en: "1P is offered on the seller's own domain; 3P is offered through a payment gateway.",
            zh: "1P 为在自有域名上提供，3P 为通过支付网关提供。",
          })}
        </p>
        <p className="mt-1 text-[11px] text-white/40">
          {t({
            ja: "バッジは判定基準 v2 で、事業者ごとの直近3回の購入から機械的に出します。各回はその回に買ったエンドポイントのうち一番悪い区分で、3回のうち2回以上そろった区分を出し、そろわなければ「結果が週ごとに変わる」とします。購入が3回に満たない事業者は直近1回の区分に「記録N回」を付けます。「N件中M件」は決済まで進んだ件数と、そのうち C3（届いた・説明どおり）の件数。決済の前に止めたもの（A1〜A3）だけの事業者は未購入とし、理由をカードに出して後ろに並べます。カードを押すとエンドポイントごとの要求・応答・確認・tx を開きます。",
            en: "Badges follow criteria v2 and come mechanically from each seller's last three runs. Each run counts as the worst result among the endpoints bought that run; the badge is a result two or more of the three runs share, or “Varies week to week” when none does. A seller with fewer than three runs shows its latest result with the number of runs on record. “M of N” is how many of the N endpoints that reached payment were C3 (delivered as published). Sellers stopped before payment only (A1–A3) are marked not bought, with the reason on the card, and listed last. Open a card for each endpoint's request, response, checks and tx.",
            zh: "徽章依据判定标准 v2，由每个卖家最近 3 次购买机械地得出。每次取当次所购端点中最差的分类；3 次中有 2 次以上相同则显示该分类，否则显示“每周结果不同”。购买不足 3 次的卖家显示最近一次的分类并注明“记录 N 次”。“N 个中 M 个”表示进入付款阶段的数量及其中 C3（已交付・与说明一致）的数量。只有付款前停止（A1–A3）的卖家标为未购买，原因显示在卡片上并排在后面。点击卡片可查看各端点的请求、响应、检查和 tx。",
          })}
        </p>
      </div>
      <OperatorDialog card={open} items={items} categories={d?.categories} onClose={() => setOpen(null)} />
    </section>
  );
}

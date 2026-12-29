import { useEffect, useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type L, type Lang, useLang } from "@/lib/i18n";

// Who receives the payment (/data/kya.json, written by npm run score): one row per weekly seller,
// in the cards' order. The wallets that paid are counted, never listed.

type Row = {
  operator: string; name: string; network: "Base" | "Solana" | null; pay_to: string | null;
  deposits: number | null; amount_usd: number | null; senders: number | null; independent_senders: number | null; truncated: boolean; other_hosts: string[];
};
export type KyaFile = {
  method: Record<Lang, { fields: Record<string, string>; note: string }>;
  summary: {
    pay_tos: { base: number; solana: number } | null; with_deposits_30d: number | null; sanctioned: number | null; sanctions_checked_at: string | null;
    clusters: { groups: number; largest_hosts: number } | null;
  } | null;
  table: { from: string; to: string; rows: Row[] } | null;
};

export function useKya() {
  const [k, setK] = useState<KyaFile | null>(null);
  useEffect(() => {
    fetch("/data/kya.json").then(async (r) => r.ok && setK(await r.json()), () => {});
  }, []);
  return k;
}

const HEADING: L = { ja: "KYA：代金の入金先", en: "KYA: who receives the payment", zh: "KYA：收款地址" };
const INTRO: L = {
  ja: "毎週購入しているsellerが、402で示した入金先のアドレスと、直近30日のUSDCの入金です。公開チェーンの送金記録から集計しています。",
  en: "The receiving address each seller publishes in its 402, and the USDC it received in the last 30 days. Counted from public on-chain transfers.",
  zh: "每周购买的卖家在 402 中公布的收款地址，以及最近 30 天收到的 USDC。根据公开的链上转账记录统计。",
};
const NOTES: L[] = [
  { ja: "入金には、x402以外のUSDCの送金が含まれることがあります。", en: "Deposits may include USDC transfers unrelated to x402.", zh: "入金可能包含与 x402 无关的 USDC 转账。" },
  {
    ja: "数字は送金の状況を示すもので、sellerの信頼性や不正の有無を示すものではありません。",
    en: "These numbers describe transfers only. They say nothing about a seller's reliability or any wrongdoing.",
    zh: "这些数字仅反映转账情况，不代表卖家的可靠性，也不表示存在任何不当行为。",
  },
  { ja: "推奨（購入してよいかの判定）には使っていません。", en: "They do not affect the recommendation.", zh: "不影响推荐结果。" },
];
const COL = {
  seller: { ja: "seller", en: "Seller", zh: "卖家" },
  network: { ja: "ネットワーク", en: "Network", zh: "网络" },
  pay_to: { ja: "入金先", en: "Receiving address", zh: "收款地址" },
  deposits: { ja: "入金の件数", en: "Deposits", zh: "入金次数" },
  amount: { ja: "入金額", en: "Amount", zh: "金额" },
  senders: { ja: "払ったウォレットの数", en: "Paying wallets", zh: "付款钱包数" },
  independent: { ja: "うち、入金先から送金を受けていないもの", en: "Of which never paid by this address", zh: "其中未从该地址收过款的" },
  others: { ja: "同じ入金先を使うほかのホスト", en: "Other hosts using this address", zh: "使用同一地址的其他主机" },
} satisfies Record<string, L>;

/** "—" when not counted; "60 or more" when not every transaction was read. */
function count(n: number | null, min: boolean, lang: Lang, unit: L = { ja: "", en: "", zh: "" }): string {
  if (n === null) return "—";
  const s = n.toLocaleString("en-US");
  return min ? (lang === "en" ? `${s} or more` : lang === "zh" ? `${s} ${unit.zh}以上` : `${s}${unit.ja}以上`) : s;
}
function usd(n: number | null, min: boolean, lang: Lang): string {
  if (n === null) return "—";
  const s = `$${n.toLocaleString("en-US", { minimumFractionDigits: n === 0 ? 0 : 2, maximumFractionDigits: n < 1 ? 6 : 2 })}`;
  return min ? (lang === "en" ? `${s} or more` : lang === "zh" ? `${s} 以上` : `${s}以上`) : s;
}
const cells = (r: Row, lang: Lang) => ({
  deposits: count(r.deposits, r.truncated, lang, { ja: "件", en: "", zh: "次" }),
  amount: usd(r.amount_usd, r.truncated, lang),
  senders: count(r.senders, r.truncated, lang, { ja: "", en: "", zh: "个" }),
  independent: count(r.independent_senders, false, lang),
});

function Address({ r }: { r: Row }) {
  if (!r.pay_to) return <>—</>;
  const href = r.network === "Solana" ? `https://solscan.io/account/${r.pay_to}` : `https://basescan.org/address/${r.pay_to}`;
  return (
    <a className="font-mono text-xs underline" href={href} target="_blank" rel="noreferrer" title={r.pay_to}>
      {r.pay_to.slice(0, 6)}…{r.pay_to.slice(-4)}
    </a>
  );
}
function Others({ r, lang }: { r: Row; lang: Lang }) {
  if (!r.pay_to) return <>—</>;
  if (!r.other_hosts.length) return <>0</>;
  const more = r.other_hosts.length - 5;
  const join = lang === "en" ? ", " : "、";
  return (
    <span className="break-words">
      {r.other_hosts.slice(0, 5).join(join)}
      {more > 0 && { ja: `、ほか${more}件`, en: ` and ${more} more`, zh: `，另有 ${more} 个` }[lang]}
    </span>
  );
}

/** One seller's numbers as label and value: phones, and the seller's dialog. */
function Stacked({ rows, names }: { rows: Row[]; names: boolean }) {
  const { t, lang } = useLang();
  return (
    <ul className="divide-y divide-white/10">
      {rows.map((r) => {
        const c = cells(r, lang);
        const line = (label: L, v: React.ReactNode) => (
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-muted-foreground">{t(label)}</dt>
            <dd className="max-w-[60%] text-right tabular-nums">{v}</dd>
          </div>
        );
        return (
          <li key={`${r.operator}|${r.pay_to}`} className="py-4">
            {names && <p className="mb-2 font-medium">{r.name}</p>}
            <dl className="space-y-1.5 text-sm">
              {line(COL.network, r.network ?? "—")}
              {line(COL.pay_to, <Address r={r} />)}
              {line(COL.deposits, c.deposits)}
              {line(COL.amount, c.amount)}
              {line(COL.senders, c.senders)}
              {line(COL.independent, c.independent)}
              {line(COL.others, <Others r={r} lang={lang} />)}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

function Period({ k }: { k: KyaFile }) {
  const { t } = useLang();
  const [from, to] = [k.table!.from.slice(0, 10), k.table!.to.slice(0, 10)];
  return (
    <p className="mt-3 text-sm tabular-nums">
      {t({ ja: `集計した期間：${from}〜${to}（UTC）`, en: `Period: ${from} to ${to} (UTC)`, zh: `统计期间：${from} 至 ${to}（UTC）` })}
    </p>
  );
}
function Notes() {
  const { t } = useLang();
  return (
    <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
      {NOTES.map((n) => (
        <li key={n.en}>{t(n)}</li>
      ))}
    </ul>
  );
}

/** The seller's own row, in its card's dialog. */
export function SellerKya({ operator }: { operator: string }) {
  const { t } = useLang();
  const k = useKya();
  const rows = k?.table?.rows.filter((r) => r.operator === operator) ?? [];
  if (!k || !rows.length) return null;
  return (
    <div className="mt-2 rounded-lg border bg-card/60 px-4 py-3">
      <h3 className="text-sm font-medium">{t(HEADING)}</h3>
      <Period k={k} />
      <Stacked rows={rows} names={false} />
      <Notes />
    </div>
  );
}

export function KyaBlock() {
  const { t, lang } = useLang();
  const k = useKya();
  if (!k) return null;
  const m = k.method[lang];
  const s = k.summary;
  const rows = k.table?.rows ?? [];
  const head = "h-auto max-w-[9rem] whitespace-normal py-3 align-bottom normal-case tracking-normal";
  return (
    <div id="kya" className="mt-12 scroll-mt-8 rounded-xl border bg-card/60 p-4 sm:p-6">
      <h3 className="mb-2 text-lg font-medium">{t(HEADING)}</h3>
      {k.table && (
        <>
          <p className="max-w-3xl text-sm text-muted-foreground">{t(INTRO)}</p>
          <Period k={k} />
          <div className="mt-2 lg:hidden">
            <Stacked rows={rows} names />
          </div>
          <div className="mt-4 hidden lg:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={head}>{t(COL.seller)}</TableHead>
                  <TableHead className={head}>{t(COL.network)}</TableHead>
                  <TableHead className={head}>{t(COL.pay_to)}</TableHead>
                  <TableHead className={`${head} text-right`}>{t(COL.deposits)}</TableHead>
                  <TableHead className={`${head} text-right`}>{t(COL.amount)}</TableHead>
                  <TableHead className={`${head} text-right`}>{t(COL.senders)}</TableHead>
                  <TableHead className={`${head} text-right`}>{t(COL.independent)}</TableHead>
                  <TableHead className={head}>{t(COL.others)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const c = cells(r, lang);
                  return (
                    <TableRow key={`${r.operator}|${r.pay_to}`}>
                      <TableCell className="whitespace-normal">{r.name}</TableCell>
                      <TableCell>{r.network ?? "—"}</TableCell>
                      <TableCell>
                        <Address r={r} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.deposits}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.amount}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.senders}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.independent}</TableCell>
                      <TableCell className="max-w-[16rem] whitespace-normal text-xs">
                        <Others r={r} lang={lang} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <Notes />
        </>
      )}
      <details className="mt-6 border-t border-white/10 pt-4 text-sm">
        <summary className="cursor-pointer">{t({ ja: "payTo の KYA（決済前の照会の kya）", en: "payTo KYA (the kya block of a check)", zh: "payTo 的 KYA（付款前查询中的 kya）" })}</summary>
        <dl className="mt-3 space-y-2">
          {Object.entries(m.fields).map(([f, d]) => (
            <div key={f}>
              <dt className="font-mono text-foreground">{f}</dt>
              <dd className="text-muted-foreground">{d}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-muted-foreground">{m.note}</p>
        {s?.pay_tos && (
          <p className="mt-4 tabular-nums">
            {t({
              ja: `payTo ${s.pay_tos.base + s.pay_tos.solana}（Base ${s.pay_tos.base}・Solana ${s.pay_tos.solana}）、直近30日に入金 ${s.with_deposits_30d ?? "—"}、制裁リスト ${s.sanctioned ?? "—"}、まとまり ${s.clusters?.groups ?? "—"}（最大 ${s.clusters?.largest_hosts ?? "—"} ホスト）`,
              en: `payTos ${s.pay_tos.base + s.pay_tos.solana} (Base ${s.pay_tos.base}, Solana ${s.pay_tos.solana}); with deposits in 30 days ${s.with_deposits_30d ?? "—"}; on a sanctions list ${s.sanctioned ?? "—"}; groups ${s.clusters?.groups ?? "—"} (largest ${s.clusters?.largest_hosts ?? "—"} hosts)`,
              zh: `payTo ${s.pay_tos.base + s.pay_tos.solana} 个（Base ${s.pay_tos.base}、Solana ${s.pay_tos.solana}）；最近 30 天有入金 ${s.with_deposits_30d ?? "—"}；在制裁名单上 ${s.sanctioned ?? "—"}；关联群 ${s.clusters?.groups ?? "—"}（最大 ${s.clusters?.largest_hosts ?? "—"} 个主机）`,
            })}
          </p>
        )}
      </details>
    </div>
  );
}

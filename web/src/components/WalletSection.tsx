import { useEffect, useState } from "react";
import { getJson } from "@/lib/data";
import { type L, type Lang, useLang } from "@/lib/i18n";
import { resultLabel } from "@/lib/results";
import { SectionTitle } from "./SectionTitle";

// Successful payments made with a person's wallet (Phantom / Rabby) through AgentPay402:
// the tx is final on chain and the seller returned the data. No payer address is shown, only tx links.

type Rec = {
  seller: string | null; network: "solana" | "base" | "lightning"; wallet: string; wallet_account: "eoa" | null;
  facilitator: string | null; amount_usd: number | null; tx: string; attempted_at: string | null; verdict?: string; criteria_version?: string;
};
type Tally = { facilitator: string; network: string; delivered: number };
type Data = { generated_at: string; records: Rec[]; by_facilitator: Tally[] };

const txUrl = (r: Rec) => (r.network === "solana" ? `https://solscan.io/tx/${r.tx}` : r.network === "base" ? `https://basescan.org/tx/${r.tx}` : null);
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
const chain = (n: string) => (n === "solana" ? "Solana" : n === "lightning" ? "Lightning" : "Base");

/** Base names no facilitator in its 402: the settle transaction's sender is shown instead. */
function settled(facilitator: string | null, network: string, lang: Lang): string {
  if (!facilitator) return "—";
  return network === "base" ? `${{ ja: "settle 送信元 ", en: "settle sender ", zh: "settle 发送方 " }[lang]}${facilitator}` : facilitator;
}

function walletText(r: Rec, lang: Lang) {
  return r.wallet_account === "eoa" ? `${r.wallet}${{ ja: "（委任なし）", en: " (not delegated)", zh: "（无委托）" }[lang]}` : r.wallet;
}

const VERDICT: Record<string, L> = Object.fromEntries(["C3", "C4", "C2", "C1"].map((c) => [c, resultLabel(c)!]));

const H: L[] = [
  { ja: "seller", en: "Seller", zh: "卖家" },
  { ja: "network", en: "Network", zh: "网络" },
  { ja: "ウォレット", en: "Wallet", zh: "钱包" },
  { ja: "facilitator", en: "Facilitator", zh: "facilitator" },
  { ja: "金額", en: "Amount", zh: "金额" },
  { ja: "tx", en: "tx", zh: "tx" },
  { ja: "日時（UTC）", en: "Time (UTC)", zh: "时间（UTC）" },
  { ja: "判定", en: "Result", zh: "判定" },
];

export function WalletSection() {
  const { t, lang } = useLang();
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    getJson<Data>("/data/wallet-payments.json").then(setD, (e) => setErr(String(e?.message ?? e)));
  }, []);

  return (
    <section id="wallet" className="mx-auto max-w-7xl scroll-mt-8 px-6 py-24 sm:px-8">
      <div>
        <SectionTitle eyebrow="Wallet" title={t({ ja: "ウォレットで払った記録", en: "Paid from a personal wallet", zh: "用个人钱包付款的记录" })}>
          <p>
            {t({
              ja: "個人のウォレット（Phantom・Rabby・MetaMask）から決済して届いた記録。成功したものだけを載せている。",
              en: "Payments made from personal wallets (Phantom, Rabby, MetaMask) that went through. Only successful payments are listed.",
              zh: "通过个人钱包（Phantom、Rabby、MetaMask）付款并已交付的记录。只列出成功的付款。",
            })}
          </p>
        </SectionTitle>
        {err && <p className="mt-3 text-sm text-muted-foreground">{t({ ja: "読み込めませんでした", en: "Could not load", zh: "无法加载" })}（{err}）</p>}

        <h3 className="mb-3 mt-10 text-lg">{t({ ja: "ウォレットで払えた支払い", en: "Payments made with a wallet", zh: "用钱包完成的付款" })}</h3>
        <div className="overflow-x-auto rounded-xl border bg-card/60">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="text-muted-foreground">
              <tr className="border-b border-border">
                {H.map((h) => (
                  <th key={h.en} className="px-3 py-2 font-normal">
                    {t(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-foreground">
              {(d?.records ?? []).map((r) => (
                <tr key={r.tx}>
                  <td className="px-3 py-2">{r.seller ?? "—"}</td>
                  <td className="px-3 py-2">{chain(r.network)}</td>
                  <td className="px-3 py-2">{walletText(r, lang)}</td>
                  <td className="px-3 py-2">{settled(r.facilitator, r.network, lang)}</td>
                  <td className="px-3 py-2 tabular-nums">{r.amount_usd !== null ? `${r.amount_usd} USDC` : "—"}</td>
                  <td className="px-3 py-2">
                    {txUrl(r) ? (
                      <a className="underline underline-offset-2" href={txUrl(r)!} target="_blank" rel="noreferrer">
                        {short(r.tx)}
                      </a>
                    ) : (
                      // Lightning: the payment hash (there is no explorer link)
                      <span className="font-mono">{short(r.tx)}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 tabular-nums text-muted-foreground">{r.attempted_at ? r.attempted_at.slice(0, 16).replace("T", " ") : "—"}</td>
                  <td className="px-3 py-2">{r.verdict ? t(VERDICT[r.verdict] ?? { ja: r.verdict, en: r.verdict, zh: r.verdict }) : "—"}</td>
                </tr>
              ))}
              {!d && !err && (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">
                    {t({ ja: "読み込み中…", en: "Loading…", zh: "加载中…" })}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <h3 className="mb-3 mt-10 text-lg">{t({ ja: "facilitator ごとの件数", en: "By facilitator", zh: "按 facilitator 统计" })}</h3>
        <div className="overflow-x-auto rounded-xl border bg-card/60">
          <table className="w-full min-w-[420px] text-left text-xs">
            <thead className="text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-3 py-2 font-normal">facilitator</th>
                <th className="px-3 py-2 font-normal">{t({ ja: "network", en: "Network", zh: "网络" })}</th>
                <th className="px-3 py-2 text-right font-normal">{t({ ja: "払えた件数", en: "Paid", zh: "付款成功" })}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-foreground">
              {(d?.by_facilitator ?? []).map((f) => (
                <tr key={`${f.network}|${f.facilitator}`}>
                  <td className="px-3 py-2">{settled(f.facilitator, f.network, lang)}</td>
                  <td className="px-3 py-2">{chain(f.network)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{f.delivered}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
          {t({
            ja: "Solana の facilitator は、その facilitator 自身の /supported で確かめたものだけ名前を出し、それ以外は feePayer の短縮表記です。Base は 402 に facilitator を示す欄がないため、settle の取引の送信元を短縮表記で出します。払う側のウォレットのアドレスは載せず、tx へのリンクだけを出します。",
            en: "On Solana a facilitator is named only when its own /supported confirms the fee payer; otherwise the fee payer is shown shortened. On Base the 402 names no facilitator, so the settle transaction's sender is shown shortened. The paying wallet's address is never shown; only links to the tx are.",
            zh: "Solana 上只有经该 facilitator 自身的 /supported 确认的才显示名称，其余显示 feePayer 的缩写。Base 的 402 中没有标明 facilitator 的字段，因此显示 settle 交易发送方的缩写。不显示付款钱包的地址，只显示 tx 的链接。",
          })}
        </p>

        <h3 className="mb-3 mt-10 text-lg">{t({ ja: "データの取得", en: "Get the data", zh: "获取数据" })}</h3>
        <p className="mb-3 text-sm text-muted-foreground">{t({ ja: "同じ記録をJSONで取得できる。", en: "The same records are available as JSON.", zh: "同样的记录也可以以 JSON 获取。" })}</p>
        <pre className="whitespace-pre-wrap break-all rounded-xl border bg-card/60 p-4 text-xs">{"curl https://probe.x402jp.com/data/curated.json\ncurl https://probe.x402jp.com/data/verdicts.json"}</pre>
      </div>
    </section>
  );
}

import { useEffect, useState } from "react";
import { type L, LangSwitch, useLang } from "@/lib/i18n";
import { Footer } from "./Footer";
import { SectionTitle } from "./SectionTitle";

type Info = { network: string; price_usd: number; free_runs: number; daily_point_cap: number; max_runs: number; ready: { payments: boolean; wallets: boolean; store: boolean }; paid_routes: string[]; endpoints: { url: string; method: string; seller: string; badge: string | null }[] };
type Job = { id: string; targets: unknown[]; done: number; failed: number; txs: string[]; errors: string[]; finished: boolean };
type Me = { address: string; agent: string; network: string; price_usd: number; balance_usdc: number | null; runs_left: number | null; points_this_week: number; rank_this_week: number | null; points_today: number; daily_point_cap: number; free: unknown; job: string | null };
type Row = { rank: number; address: string; points: number; joined: boolean };
type Board = { this_week: { week_start: string; rows: Row[] }; last_week: { week_start: string; rows: Row[] } };

declare global {
  interface Window {
    ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<any> };
  }
}

const COPY: L[] = [
  {
    ja: "1回の照会が1件の x402 決済になり、決済が精算されるたびに1ポイント入ります（1つのアドレスで1日の上限あり）。",
    en: "Each lookup is one x402 payment, and every settled payment earns one point (with a daily cap per address).",
    zh: "每次查询即一笔 x402 付款，每笔结算成功的付款计 1 分（每个地址每日有上限）。",
  },
  {
    ja: "クエストの取引は、自社の集計（x402 Endpoint）では報酬キャンペーンとして実需と分けて出します。",
    en: "In our own tables (x402 Endpoint), quest transactions are shown as a reward campaign, apart from organic demand.",
    zh: "在我们自己的统计（x402 Endpoint）中，任务交易作为奖励活动单独列出，与真实需求分开。",
  },
  {
    ja: "クエストの決済は、Seller Probe の購入記録・判定に影響しません。",
    en: "Quest payments do not touch Seller Probe's purchase records or verdicts.",
    zh: "任务付款不影响 Seller Probe 的购买记录和判定。",
  },
];

const post = (path: string, body?: unknown) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const explorer = (net: string, tx: string) => `${net === "base" ? "https://basescan.org" : "https://sepolia.basescan.org"}/tx/${tx}`;

function Board({ rows, t }: { rows: Row[]; t: (l: L) => string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{t({ ja: "まだありません", en: "Nobody yet", zh: "暂无" })}</p>;
  return (
    <table className="w-full text-sm">
      <tbody>
        {rows.map((r) => (
          <tr key={r.rank} className="border-b border-white/10">
            <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">{r.rank}</td>
            <td className="py-1.5 pr-3 font-mono">{r.address}</td>
            <td className="py-1.5 pr-3 text-xs text-muted-foreground">{r.joined ? t({ ja: "参加者", en: "joined", zh: "参与者" }) : t({ ja: "外部", en: "external", zh: "外部" })}</td>
            <td className="py-1.5 text-right tabular-nums">{r.points}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type Totals = { payments: number; from_agents: number; from_external: number; free_funded: number; self_funded: number };

export function LeaderboardPage() {
  const { t } = useLang();
  const [b, setB] = useState<Board | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tot, setTot] = useState<Totals | null>(null);
  useEffect(() => {
    fetch("/quest/api/leaderboard").then(async (r) => (r.ok ? setB(await r.json()) : setErr(`HTTP ${r.status}`)), (e) => setErr(String(e)));
    fetch("/quest/api/stats").then(async (r) => r.ok && setTot((await r.json()).totals_30d), () => {});
  }, []);
  return (
    <>
      <main className="mx-auto max-w-4xl px-4 py-16 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <a href="/quest" className="text-sm text-muted-foreground hover:text-foreground">← Seller Probe Quest</a>
          <LangSwitch />
        </div>
        <div className="mt-8">
          <SectionTitle eyebrow="Seller Probe Quest" title="Leaderboard">
            <p>{t({ ja: "週は月曜〜日曜（UTC）。1回の決済につき1ポイント。賞金の対象は署名で参加した人（参加者）だけです。", en: "Weeks run Monday to Sunday (UTC). One point per settled payment. Prizes go only to people who joined by signing in (joined).", zh: "每周为周一至周日（UTC）。每笔结算付款计 1 分。奖金仅面向通过签名参与的人（参与者）。" })}</p>
          </SectionTitle>
        </div>
        {err && <p className="text-sm text-bad">{err}</p>}
        {tot && (
          <p className="mb-8 text-sm text-muted-foreground">
            {t({
              ja: `直近30日の Quest の決済 ${tot.payments} 件：無料分（Probe が資金を入れた分）${tot.free_funded} 件、参加者・外部の支払い者の自分の資金 ${tot.self_funded} 件。`,
              en: `Quest payments, last 30 days: ${tot.payments} — ${tot.free_funded} paid from the free runs the Probe funded, ${tot.self_funded} paid with the payer's own USDC.`,
              zh: `最近 30 天的 Quest 付款 ${tot.payments} 笔：免费额度（由 Probe 出资）${tot.free_funded} 笔，参与者或外部付款方自有资金 ${tot.self_funded} 笔。`,
            })}
          </p>
        )}
        {b && (
          <div className="grid gap-10 sm:grid-cols-2">
            <section>
              <h3 className="mb-3 font-medium">{t({ ja: "今週", en: "This week", zh: "本周" })} <span className="text-sm text-muted-foreground">{b.this_week.week_start}</span></h3>
              <Board rows={b.this_week.rows} t={t} />
            </section>
            <section>
              <h3 className="mb-3 font-medium">{t({ ja: "先週", en: "Last week", zh: "上周" })} <span className="text-sm text-muted-foreground">{b.last_week.week_start}</span></h3>
              <Board rows={b.last_week.rows} t={t} />
            </section>
          </div>
        )}
      </main>
      <Footer />
    </>
  );
}

export function QuestPage() {
  const { t } = useLang();
  const [info, setInfo] = useState<Info | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState("GET");
  const [n, setN] = useState(5);
  const [job, setJob] = useState<Job | null>(null);

  const loadMe = async () => {
    const r = await fetch("/quest/api/me", { credentials: "same-origin" });
    setMe(r.ok ? await r.json() : null);
  };
  useEffect(() => {
    fetch("/quest/api/info").then(async (r) => r.ok && setInfo(await r.json()), () => {});
    void loadMe();
  }, []);

  async function join() {
    setMsg(null);
    if (!window.ethereum) return setMsg(t({ ja: "ブラウザにウォレット（MetaMask など）が必要です", en: "A browser wallet (MetaMask or similar) is needed", zh: "需要浏览器钱包（如 MetaMask）" }));
    setBusy(true);
    try {
      const [address] = await window.ethereum.request({ method: "eth_requestAccounts" });
      const { message } = await (await fetch(`/quest/api/nonce?address=${address}`)).json();
      const signature = await window.ethereum.request({ method: "personal_sign", params: [message, address] });
      const r = await post("/quest/api/join", { message, signature });
      const d = await r.json();
      if (!r.ok) setMsg(d.message ?? d.error);
      else if (d.free?.granted) setMsg(t({ ja: `参加しました。無料枠 ${d.free.runs} 回分を送りました。`, en: `Joined. ${d.free.runs} free runs sent to your agent wallet.`, zh: `已参与。已向代理钱包发送 ${d.free.runs} 次免费额度。` }));
      else setMsg(t({ ja: "参加しました。", en: "Joined.", zh: "已参与。" }));
      await loadMe();
    } catch (e) {
      setMsg(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function run(listed: boolean) {
    setMsg(null);
    setBusy(true);
    try {
      const r = await post("/quest/api/run", listed ? { listed: true, n } : { url, method, n });
      const d = await r.json();
      if (!r.ok) {
        setMsg(d.message ?? d.error);
        if (d.job) setJob(d.job);
        return;
      }
      let j: Job = d.job;
      setJob(j);
      // The server pays in steps; keep asking until the job is finished.
      while (!j.finished) {
        const s = await post("/quest/api/run-step", { id: j.id });
        const sd = await s.json();
        if (sd.job) setJob((j = sd.job));
        if (!s.ok && s.status !== 409) {
          setMsg(sd.message ?? sd.error);
          break;
        }
        if (s.status === 409) await new Promise((res) => setTimeout(res, 3000));
      }
      await loadMe();
    } catch (e) {
      setMsg(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    setBusy(true);
    try {
      const r = await post("/quest/api/withdraw");
      const d = await r.json();
      setMsg(r.ok ? t({ ja: `${d.amount_usdc} USDC を戻しました`, en: `Sent ${d.amount_usdc} USDC back`, zh: `已退回 ${d.amount_usdc} USDC` }) : (d.message ?? d.error));
      await loadMe();
    } finally {
      setBusy(false);
    }
  }

  const net = me?.network ?? info?.network ?? "base";
  return (
    <>
      <main className="mx-auto max-w-4xl px-4 py-16 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <a href="/" className="text-sm text-muted-foreground hover:text-foreground">← Seller Probe</a>
          <div className="flex items-center gap-4">
            <a href="/quest/leaderboard" className="text-sm text-muted-foreground hover:text-foreground">{t({ ja: "ランキング", en: "Leaderboard", zh: "排行榜" })}</a>
            <LangSwitch />
          </div>
        </div>
        <div className="mt-8">
          <SectionTitle eyebrow="Seller Probe Quest" title={t({ ja: "決済前チェックを、1回ごとの x402 決済で", en: "Pre-payment checks, one x402 payment each", zh: "付款前检查，每次一笔 x402 付款" })}>
            <ul className="list-disc space-y-1 pl-5">
              {COPY.map((c, i) => <li key={i}>{t(c)}</li>)}
            </ul>
          </SectionTitle>
        </div>

        {info && (
          <p className="mb-8 text-sm text-muted-foreground">
            {t({ ja: "1回", en: "Per call", zh: "每次" })} ${info.price_usd} USDC · {info.network === "base" ? "Base" : "Base Sepolia"} · <code className="break-all">{info.paid_routes[0]}?url=…&amp;method=…</code>
          </p>
        )}

        {!me ? (
          <section className="rounded-lg border bg-card/60 p-5">
            <p className="mb-4 text-sm">{t({ ja: `ウォレットで署名して参加すると、あなた専用のエージェント用ウォレットができ、最初に ${info?.free_runs ?? 5} 回分の USDC が入ります。`, en: `Sign in with your wallet to join: you get your own agent wallet with ${info?.free_runs ?? 5} free runs of USDC.`, zh: `用钱包签名参与后，会为你创建专属代理钱包，并先充入 ${info?.free_runs ?? 5} 次的 USDC。` })}</p>
            <button onClick={join} disabled={busy} className="liquid-glass rounded-full px-6 py-2.5 text-sm disabled:opacity-50">
              {t({ ja: "ウォレットで参加", en: "Join with wallet", zh: "用钱包参与" })}
            </button>
          </section>
        ) : (
          <section className="space-y-6">
            <div className="grid gap-3 rounded-lg border bg-card/60 p-5 text-sm sm:grid-cols-2">
              <div>{t({ ja: "あなた", en: "You", zh: "你" })}: <span className="font-mono">{short(me.address)}</span></div>
              <div className="break-all">{t({ ja: "エージェントのウォレット（ここに USDC を入金）", en: "Agent wallet (send USDC here)", zh: "代理钱包（向此充值 USDC）" })}: <span className="font-mono">{me.agent}</span></div>
              <div>{t({ ja: "残高", en: "Balance", zh: "余额" })}: {me.balance_usdc ?? "—"} USDC ({me.runs_left ?? "—"} {t({ ja: "回分", en: "runs", zh: "次" })})</div>
              <div>{t({ ja: "今週のポイント", en: "Points this week", zh: "本周积分" })}: {me.points_this_week}{me.rank_this_week ? ` (#${me.rank_this_week})` : ""} · {t({ ja: "今日", en: "today", zh: "今日" })} {me.points_today}/{me.daily_point_cap}</div>
            </div>

            <div className="rounded-lg border bg-card/60 p-5">
              <div className="mb-3 font-medium">{t({ ja: "Seller Verdict を実行", en: "Run Seller Verdict", zh: "运行 Seller Verdict" })}</div>
              <div className="flex flex-col gap-3 sm:flex-row">
                <input className="min-w-0 flex-1 rounded-full border bg-card/60 px-4 py-2 text-sm" placeholder="https://seller.example/x402/route" value={url} onChange={(e) => setUrl(e.target.value)} list="quest-endpoints" />
                <datalist id="quest-endpoints">{info?.endpoints.map((e) => <option key={e.url + e.method} value={e.url}>{e.seller}</option>)}</datalist>
                <select className="rounded-full border bg-card/60 px-3 py-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value)}>
                  {["GET", "POST"].map((m) => <option key={m}>{m}</option>)}
                </select>
                <input type="number" min={1} max={info?.max_runs ?? 100} className="w-24 rounded-full border bg-card/60 px-4 py-2 text-sm" value={n} onChange={(e) => setN(Math.max(1, Math.min(info?.max_runs ?? 100, Number(e.target.value) || 1)))} />
              </div>
              <div className="mt-3 flex flex-wrap gap-3">
                <button onClick={() => run(false)} disabled={busy || !url.trim()} className="liquid-glass rounded-full px-5 py-2 text-sm disabled:opacity-50">{t({ ja: `この URL で ${n} 回`, en: `${n}× this URL`, zh: `此 URL ${n} 次` })}</button>
                <button onClick={() => run(true)} disabled={busy} className="rounded-full border px-5 py-2 text-sm disabled:opacity-50">{t({ ja: `対象一覧から ${n} 回`, en: `${n}× from the listed endpoints`, zh: `从名单中 ${n} 次` })}</button>
                <button onClick={withdraw} disabled={busy} className="ml-auto rounded-full border px-5 py-2 text-sm disabled:opacity-50">{t({ ja: "残りを自分のアドレスへ戻す", en: "Withdraw to my address", zh: "退回到我的地址" })}</button>
              </div>
              {job && (
                <div className="mt-4 text-sm">
                  <div>{job.done} / {job.targets.length} {t({ ja: "回 決済済み", en: "paid", zh: "已付款" })}{job.failed ? ` · ${job.failed} ${t({ ja: "失敗", en: "failed", zh: "失败" })}` : ""}{job.finished ? "" : " …"}</div>
                  <div className="mt-1 flex flex-wrap gap-2 text-xs">
                    {job.txs.slice(-10).map((tx) => <a key={tx} className="font-mono underline" href={explorer(net, tx)} target="_blank" rel="noreferrer">{short(tx)}</a>)}
                  </div>
                  {job.errors.length > 0 && <div className="mt-1 text-xs text-bad">{job.errors.at(-1)}</div>}
                </div>
              )}
            </div>
          </section>
        )}
        {msg && <p className="mt-4 text-sm">{msg}</p>}
      </main>
      <Footer />
    </>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Simulation } from "d3-force";
import { getJson } from "@/lib/data";
import { type L, type Lang, fmtDate, useLang } from "@/lib/i18n";
import { type Edge, type Index, type MapData, type Measure, type Node, type PayTo, type Result, type Scope, type View, buildView, indexMap, simulate } from "@/lib/map";
import { Footer } from "./Footer";
import { Nav } from "./Nav";
import { SectionTitle } from "./SectionTitle";

// Checked for colour-blind separation on this background; bubbles also differ by label and ring.
const COLOR = { bg: "#002c42", weekly: "#e76624", payto: "#338ced", sender: "#a9bcc6", line: "190,214,226", lineOn: "rgba(255,255,255,0.7)" };
const RESULT: Record<Result, { color: string; mark: string; label: L }> = {
  delivered: { color: "#4ade80", mark: "✓", label: { ja: "届いた", en: "Delivered", zh: "已交付" } },
  partial: { color: "#fbbf24", mark: "±", label: { ja: "一部届いた", en: "Partly delivered", zh: "部分已交付" } },
  not_delivered: { color: "#f87171", mark: "✕", label: { ja: "届かなかった", en: "Not delivered", zh: "未交付" } },
};
const NOT_BOUGHT: L = { ja: "決済まで進んでいない", en: "No purchase reached payment", zh: "尚无进入付款阶段的购买" };

const num = (n: number) => n.toLocaleString("en-US");
const money = (v: number) => (v >= 1000 ? `$${Math.round(v).toLocaleString("en-US")}` : v >= 0.01 || v === 0 ? `$${v.toFixed(2)}` : "<$0.01");
const payToName = (p: PayTo) => p.operator ?? p.hosts[0] ?? p.id;
const moreHosts = (p: PayTo, lang: Lang) => (p.n_hosts > 1 ? { ja: `ほか${num(p.n_hosts - 1)}ホスト`, en: `+${num(p.n_hosts - 1)} hosts`, zh: `另有 ${num(p.n_hosts - 1)} 个主机` }[lang] : "");

function nodeName(n: Node, lang: Lang): string {
  if (n.kind === "payto") return payToName(n.payTo!);
  if (n.kind === "sender") return n.sender!.name ?? n.id;
  const c = num(n.payTo!.others!.senders);
  return { ja: `ほか${c}件`, en: `${c} others`, zh: `另 ${c} 个` }[lang];
}

const TEXT = {
  title: { ja: "誰がどのsellerに払っているか", en: "Who pays which seller", zh: "谁在向哪些卖家付款" },
  lead: {
    ja: "Probeが調べた入金先に、直近30日に誰が払い、その送り手がほかのどのsellerにも払ったかを表します。泡を押すと、つながる相手だけが残ります。",
    en: "Who paid the sellers the Probe knows in the last 30 days, and which other sellers the same wallets paid. Press a bubble to keep only what it connects to.",
    zh: "显示最近 30 天谁向 Probe 调查过的收款方付款，以及同一付款方还向哪些卖家付款。点击气泡后只保留与其相连的部分。",
  },
  weekly: { ja: "週次購入の対象", en: "Weekly purchase sellers", zh: "每周购买对象" },
  all: { ja: "全体", en: "All", zh: "全部" },
  count: { ja: "件数", en: "Deposits", zh: "笔数" },
  amount: { ja: "金額", en: "Amount", zh: "金额" },
  results: { ja: "購入の判定を重ねる", en: "Show purchase results", zh: "叠加购买结果" },
  size: { ja: "泡の大きさ", en: "Bubble size", zh: "气泡大小" },
  scope: { ja: "範囲", en: "Range", zh: "范围" },
  back: { ja: "絞り込みを外す", en: "Clear selection", zh: "取消筛选" },
  fit: { ja: "全体を表示", en: "Fit to view", zh: "适应窗口" },
  payto: { ja: "ほかの入金先", en: "Other sellers", zh: "其他收款方" },
  sender: { ja: "2つ以上の入金先に払った送り手", en: "Wallets that paid two or more", zh: "向两个以上收款方付款的付款方" },
  others: { ja: "そこにだけ払った送り手の合計", en: "All wallets that paid only that seller", zh: "只向该收款方付款的付款方合计" },
} satisfies Record<string, L>;

const NOTES: L[] = [
  { ja: "USDCの入金を集計した図で、x402以外の送金を含むことがあります。", en: "This map counts USDC deposits. It may include transfers other than x402.", zh: "本图汇总 USDC 入金，可能包含 x402 以外的转账。" },
  { ja: "つながりを示す図で、不正の証拠ではありません。", en: "It shows connections. It is not evidence of fraud.", zh: "本图只表示关联关系，并非欺诈证据。" },
  { ja: "Baseだけを対象にしています。Solanaは入金先ごとに60件までしか読んでいないため、入れていません。", en: "Base only. Solana is left out because only up to 60 transactions per seller address are read there.", zh: "仅包含 Base。Solana 每个收款地址最多只读取 60 笔交易，因此未纳入。" },
  { ja: "送り手の番号は集計のたびに付け直します。名前を出すのは、Arkhamの事業者ラベルがある送り手だけです。Probe自身と運営者のウォレットは除いています。", en: "Sender numbers are drawn again on every run. A sender is named only when Arkham labels it as a business. The Probe's own and its operator's wallets are left out.", zh: "付款方编号在每次统计时重新分配。仅当 Arkham 标注为企业时才显示付款方名称。Probe 自身及运营者的钱包已排除。" },
];

export function MapPage() {
  const { t, lang } = useLang();
  const [data, setData] = useState<MapData | null>(null);
  const [error, setError] = useState(false);
  const [scope, setScope] = useState<Scope>("weekly");
  const [measure, setMeasure] = useState<Measure>("n");
  const [results, setResults] = useState(true);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => void getJson<MapData>("/data/map.json").then(setData, () => setError(true)), []);
  const ix = useMemo(() => (data ? indexMap(data) : null), [data]);
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const view = useMemo(() => (ix ? buildView(ix, scope, focus, measure, positions.current) : null), [ix, scope, focus, measure]);

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-7xl px-4 pb-20 pt-8 sm:px-8">
        <SectionTitle eyebrow="Payment map" title={t(TEXT.title)}>
          <p>{t(TEXT.lead)}</p>
        </SectionTitle>
        {error && <p className="text-sm text-muted-foreground">{t({ ja: "まだ集計がありません。", en: "No map has been made yet.", zh: "尚无统计结果。" })}</p>}
        {ix && view && (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
              <Choice label={t(TEXT.scope)} value={scope} options={[["weekly", t(TEXT.weekly)], ["all", t(TEXT.all)]]} onChange={(v) => { setScope(v); setFocus(null); }} />
              <Choice label={t(TEXT.size)} value={measure} options={[["n", t(TEXT.count)], ["usd", t(TEXT.amount)]]} onChange={setMeasure} />
              <label className="flex cursor-pointer items-center gap-2 py-1">
                <input type="checkbox" checked={results} onChange={(e) => setResults(e.target.checked)} className="h-4 w-4 accent-white" />
                {t(TEXT.results)}
              </label>
            </div>
            <Legend results={results} t={t} />
            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
              <Bubbles view={view} focus={focus} measure={measure} results={results} positions={positions.current} onPress={setFocus} />
              <Detail ix={ix} view={view} focus={focus} measure={measure} onPress={setFocus} />
            </div>
            <Facts data={ix.data} />
          </>
        )}
        <ul className="mt-6 max-w-3xl list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
          {NOTES.map((n) => <li key={n.en}>{t(n)}</li>)}
        </ul>
      </main>
      <Footer />
    </>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className="text-muted-foreground">{label}</span>
      <span className="flex rounded-full border border-white/15 p-0.5">
        {options.map(([v, text]) => (
          <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)} className={`rounded-full px-3 py-1.5 transition-colors ${v === value ? "bg-white/15 text-foreground" : "text-foreground/60 hover:text-foreground"}`}>
            {text}
          </button>
        ))}
      </span>
    </div>
  );
}

function Legend({ results, t }: { results: boolean; t: (l: L) => string }) {
  const dot = (style: React.CSSProperties) => <span aria-hidden className="inline-block h-3 w-3 shrink-0 rounded-full" style={style} />;
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5">{dot({ background: COLOR.weekly })}{t(TEXT.weekly)}</li>
      <li className="flex items-center gap-1.5">{dot({ background: COLOR.payto })}{t(TEXT.payto)}</li>
      <li className="flex items-center gap-1.5">{dot({ background: COLOR.sender })}{t(TEXT.sender)}</li>
      <li className="flex items-center gap-1.5">{dot({ border: `1.5px dashed ${COLOR.sender}` })}{t(TEXT.others)}</li>
      {results && Object.values(RESULT).map((r) => (
        <li key={r.mark} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-flex h-4 w-4 items-center justify-center rounded-full border-2 text-[9px] font-bold text-foreground" style={{ borderColor: r.color }}>{r.mark}</span>
          {t(r.label)}
        </li>
      ))}
    </ul>
  );
}

function Facts({ data }: { data: MapData }) {
  const { lang } = useLang();
  const d = fmtDate(data.generated_at, lang);
  const [p, s, l] = [num(data.pay_tos.length), num(data.senders.length), num(data.links.length)];
  return (
    <p className="mt-6 text-sm text-muted-foreground">
      {{
        ja: `${d}の集計（直近${data.window_days}日、Base）：入金のあった入金先${p}、2つ以上に払った送り手${s}、その間の線${l}。`,
        en: `Counted on ${d} (last ${data.window_days} days, Base): ${p} sellers with deposits, ${s} wallets that paid two or more, ${l} lines between them.`,
        zh: `${d}统计（最近 ${data.window_days} 天，Base）：有入金的收款方 ${p} 个，向两个以上付款的付款方 ${s} 个，两者之间的连线 ${l} 条。`,
      }[lang]}
    </p>
  );
}

type Camera = { x: number; y: number; k: number };

function Bubbles({ view, focus, measure, results, positions, onPress }: { view: View; focus: string | null; measure: Measure; results: boolean; positions: Map<string, { x: number; y: number }>; onPress: (id: string | null) => void }) {
  const { t, lang } = useLang();
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cam = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const held = useRef(false); // the reader has moved the view: stop fitting it
  const [hover, setHover] = useState<{ node: Node; x: number; y: number } | null>(null);
  const hoverId = useRef<string | null>(null);
  const frame = useRef(0);

  const fit = useCallback(() => {
    const c = canvas.current!;
    const [w, h] = [c.clientWidth, c.clientHeight];
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of view.nodes) {
      x0 = Math.min(x0, n.x - n.r); x1 = Math.max(x1, n.x + n.r);
      y0 = Math.min(y0, n.y - n.r); y1 = Math.max(y1, n.y + n.r);
    }
    if (!view.nodes.length) return;
    const k = Math.min(3, (w - 40) / Math.max(1, x1 - x0), (h - 40) / Math.max(1, y1 - y0));
    cam.current = { k, x: w / 2 - (k * (x0 + x1)) / 2, y: h / 2 - (k * (y0 + y1)) / 2 };
  }, [view]);

  const draw = useCallback(() => {
    const c = canvas.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = [c.clientWidth, c.clientHeight];
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const { x, y, k } = cam.current;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const sx = (n: Node) => n.x * k + x;
    const sy = (n: Node) => n.y * k + y;
    const lit = hoverId.current;
    const faint = Math.max(0.05, 0.22 * Math.min(1, Math.sqrt(800 / Math.max(1, view.edges.length)))); // many lines: each fainter
    const maxEdge = Math.max(...view.edges.map((e) => e[measure]), 1e-9);
    const line = (e: Edge, on: boolean) => {
      g.strokeStyle = on ? COLOR.lineOn : `rgba(${COLOR.line},${faint})`;
      g.lineWidth = Math.max(on ? 1.2 : 0.6, 5 * Math.sqrt(e[measure] / maxEdge) * Math.min(1, k));
      g.beginPath();
      g.moveTo(sx(e.source), sy(e.source));
      g.lineTo(sx(e.target), sy(e.target));
      g.stroke();
    };
    for (const e of view.edges) line(e, false);
    if (lit) for (const e of view.edges) if (e.source.id === lit || e.target.id === lit) line(e, true);
    for (const n of view.nodes) {
      const r = Math.max(1.5, n.r * k);
      const [px, py] = [sx(n), sy(n)];
      if (px < -r || py < -r || px > w + r || py > h + r) continue;
      g.beginPath();
      g.arc(px, py, r, 0, 2 * Math.PI);
      if (n.kind === "others") {
        g.fillStyle = COLOR.bg;
        g.fill();
        g.setLineDash([3, 3]);
        g.strokeStyle = COLOR.sender;
        g.lineWidth = 1.2;
        g.stroke();
        g.setLineDash([]);
      } else {
        g.fillStyle = n.kind === "sender" ? COLOR.sender : n.payTo!.curated ? COLOR.weekly : COLOR.payto;
        g.fill();
        g.strokeStyle = COLOR.bg;
        g.lineWidth = 1;
        g.stroke();
      }
      const res = results && n.kind === "payto" ? n.payTo!.result : null;
      if (res) {
        g.beginPath();
        g.arc(px, py, r + 2.5, 0, 2 * Math.PI);
        g.strokeStyle = RESULT[res].color;
        g.lineWidth = 2.5;
        g.stroke();
      }
      if (n.id === focus || n.id === lit) {
        g.beginPath();
        g.arc(px, py, r + (res ? 6 : 3.5), 0, 2 * Math.PI);
        g.strokeStyle = "#ffffff";
        g.lineWidth = 1.5;
        g.stroke();
      }
    }
    // Labels: the pressed or hovered bubble, then weekly sellers, then the biggest, where there is room.
    const rank = (n: Node) => (n.id === focus || n.id === lit ? 0 : n.kind === "payto" && n.payTo!.curated ? 1 : n.sender?.name ? 2 : 3);
    const taken: [number, number, number, number][] = [];
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (const n of [...view.nodes].sort((a, b) => rank(a) - rank(b) || b.r - a.r)) {
      const r = n.r * k;
      const order = rank(n);
      if (order === 3 && r < (n.kind === "payto" ? 7 : 14)) continue;
      const [px, py] = [sx(n), sy(n)];
      if (px < 0 || py < 0 || px > w || py > h) continue;
      const res = results && n.kind === "payto" && n.payTo!.result ? `${RESULT[n.payTo!.result].mark} ` : "";
      let text = res + nodeName(n, lang);
      if (text.length > 30) text = `${text.slice(0, 29)}…`;
      g.font = `${order < 2 ? 600 : 400} 11px Inter, 'Noto Sans JP', 'Noto Sans SC', sans-serif`;
      const tw = g.measureText(text).width;
      const inside = tw < 2 * r - 8;
      const ty = inside ? py : py + r + 11;
      const b: [number, number, number, number] = [px - tw / 2 - 2, ty - 7, px + tw / 2 + 2, ty + 7];
      if (order > 0 && taken.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
      taken.push(b);
      g.lineWidth = 3;
      g.strokeStyle = inside && n.kind === "payto" ? "rgba(0,27,41,0.75)" : COLOR.bg;
      g.strokeText(text, px, ty);
      g.fillStyle = "#ffffff";
      g.fillText(text, px, ty);
    }
  }, [view, focus, measure, results, lang]);

  const redraw = useRef(draw);
  redraw.current = draw;
  const ask = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; redraw.current(); });
  }, []);
  useEffect(ask, [draw, ask]);

  // Settle the bubbles a few steps per frame, so that a phone stays responsive.
  useEffect(() => {
    const sim: Simulation<Node, Edge> = simulate(view);
    held.current = false;
    hoverId.current = null;
    setHover(null);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let id = 0;
    const step = () => {
      const t0 = performance.now();
      while (sim.alpha() > sim.alphaMin() && (still || performance.now() - t0 < 12)) sim.tick();
      if (!held.current) fit();
      redraw.current();
      if (sim.alpha() > sim.alphaMin()) id = requestAnimationFrame(step);
      else canvas.current?.setAttribute("data-settled", "true");
    };
    canvas.current?.removeAttribute("data-settled");
    id = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(id);
      for (const n of view.nodes) positions.set(n.id, { x: n.x, y: n.y });
    };
  }, [view, fit, positions]);

  useEffect(() => {
    const o = new ResizeObserver(() => { if (!held.current) fit(); ask(); });
    o.observe(box.current!);
    return () => o.disconnect();
  }, [fit, ask]);

  const zoom = useCallback((f: number, px?: number, py?: number) => {
    const c = canvas.current!;
    const [x, y] = [px ?? c.clientWidth / 2, py ?? c.clientHeight / 2];
    const k = Math.min(12, Math.max(0.05, cam.current.k * f));
    const s = k / cam.current.k;
    cam.current = { k, x: x - (x - cam.current.x) * s, y: y - (y - cam.current.y) * s };
    held.current = true;
    ask();
  }, [ask]);

  // Not passive: the page must not scroll while the wheel zooms the map.
  useEffect(() => {
    const c = canvas.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = c.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - b.left, e.clientY - b.top);
    };
    c.addEventListener("wheel", wheel, { passive: false });
    return () => c.removeEventListener("wheel", wheel);
  }, [zoom]);

  const hit = (px: number, py: number, slack: number): Node | null => {
    const { x, y, k } = cam.current;
    let best: Node | null = null;
    let near = Infinity;
    for (const n of view.nodes) {
      const d = Math.hypot(n.x * k + x - px, n.y * k + y - py) - n.r * k;
      if (d < slack && d < near) { best = n; near = d; }
    }
    return best;
  };

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  const at = (e: React.PointerEvent) => {
    const b = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const down = (e: React.PointerEvent) => {
    canvas.current!.setPointerCapture(e.pointerId);
    if (!pointers.current.size) moved.current = 0;
    else moved.current = 99; // two fingers: never a press
    pointers.current.set(e.pointerId, at(e));
  };
  const move = (e: React.PointerEvent) => {
    const p = at(e);
    const old = pointers.current.get(e.pointerId);
    if (!old) {
      const n = e.pointerType === "mouse" ? hit(p.x, p.y, 4) : null;
      if ((n?.id ?? null) !== hoverId.current) { hoverId.current = n?.id ?? null; ask(); }
      setHover(n ? { node: n, ...p } : null);
      return;
    }
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, p);
    moved.current += Math.hypot(p.x - old.x, p.y - old.y);
    if (moved.current < 6) return;
    setHover(null);
    held.current = true;
    if (other) {
      const [mx, my] = [(p.x + other.x) / 2, (p.y + other.y) / 2];
      zoom(Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(old.x - other.x, old.y - other.y)), mx, my);
      cam.current.x += (p.x - old.x) / 2;
      cam.current.y += (p.y - old.y) / 2;
    } else {
      cam.current.x += p.x - old.x;
      cam.current.y += p.y - old.y;
    }
    ask();
  };
  const up = (e: React.PointerEvent) => {
    const p = at(e);
    pointers.current.delete(e.pointerId);
    if (e.type !== "pointerup" || moved.current >= 6 || pointers.current.size) return;
    const n = hit(p.x, p.y, e.pointerType === "mouse" ? 4 : 14);
    onPress(!n ? null : n.kind === "others" ? n.payTo!.id : n.id === focus ? null : n.id);
  };

  const button = "flex h-10 w-10 items-center justify-center rounded-lg border border-white/20 bg-[#002c42]/90 text-lg text-foreground hover:bg-white/10";
  return (
    <div ref={box} className="relative h-[62vh] min-h-[340px] overflow-hidden rounded-2xl border border-white/10 lg:h-[680px]">
      <canvas
        ref={canvas} role="img" aria-label={t({ ja: "入金先と送り手の図。同じ内容は一覧にもあります。", en: "Map of sellers and the wallets that paid them. The list shows the same data.", zh: "收款方与付款方关系图。列表中有相同内容。" })}
        className="block h-full w-full cursor-grab touch-none active:cursor-grabbing"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onPointerLeave={() => { hoverId.current = null; setHover(null); ask(); }}
      />
      <div className="absolute right-3 top-3 flex flex-col gap-1.5">
        <button type="button" className={button} aria-label={t({ ja: "拡大", en: "Zoom in", zh: "放大" })} onClick={() => zoom(1.4)}>+</button>
        <button type="button" className={button} aria-label={t({ ja: "縮小", en: "Zoom out", zh: "缩小" })} onClick={() => zoom(1 / 1.4)}>−</button>
        <button type="button" className={button} aria-label={t(TEXT.fit)} title={t(TEXT.fit)} onClick={() => { held.current = false; fit(); ask(); }}>⤢</button>
      </div>
      {focus && (
        <button type="button" onClick={() => onPress(null)} className="absolute left-3 top-3 rounded-full border border-white/25 bg-[#002c42]/90 px-4 py-2 text-sm hover:bg-white/10">
          ← {t(TEXT.back)}
        </button>
      )}
      {hover && (
        <div className="pointer-events-none absolute z-10 max-w-[16rem] rounded-lg border border-white/15 bg-[#001b29] px-3 py-2 text-xs" style={{ left: Math.min(hover.x + 14, Math.max(0, (box.current?.clientWidth ?? 0) - 260)), top: Math.max(4, hover.y - 64) }}>
          <p className="break-words font-medium text-foreground">{nodeName(hover.node, lang)}</p>
          <p className="mt-0.5 text-muted-foreground">{amounts(hover.node, lang)}</p>
          {hover.node.payTo && hover.node.kind === "payto" && results && hover.node.payTo.result && <p className="mt-0.5 text-muted-foreground">{RESULT[hover.node.payTo.result].mark} {t(RESULT[hover.node.payTo.result].label)}</p>}
        </div>
      )}
    </div>
  );
}

const amounts = (v: { n: number; usd: number }, lang: Lang) => ({ ja: `${num(v.n)}件・${money(v.usd)}`, en: `${num(v.n)} deposit${v.n === 1 ? "" : "s"}, ${money(v.usd)}`, zh: `${num(v.n)} 笔・${money(v.usd)}` })[lang];
const ROWS = 60;

/** The same data as the bubbles, as a list: also how to use the map without a pointer. */
function Detail({ ix, view, focus, measure, onPress }: { ix: Index; view: View; focus: string | null; measure: Measure; onPress: (id: string | null) => void }) {
  const { t, lang } = useLang();
  const payTo = focus ? ix.payTo.get(focus) : undefined;
  const sender = focus ? ix.sender.get(focus) : undefined;
  const total = focus ? ix.total.get(focus)! : null;
  const day = (d: string) => fmtDate(d, lang);
  const rows = useMemo(() => {
    const list = payTo
      ? (ix.byPayTo.get(payTo.id) ?? []).map((l) => ({ id: l.sender, name: ix.sender.get(l.sender)!.name ?? l.sender, link: l, n: l.n, usd: l.usd, extra: ix.sender.get(l.sender)!.pay_tos }))
      : sender
        ? ix.bySender.get(sender.id)!.map((l) => ({ id: l.pay_to, name: payToName(ix.payTo.get(l.pay_to)!), link: l, n: l.n, usd: l.usd, extra: 0 }))
        : view.nodes.filter((n) => n.kind === "payto").map((n) => ({ id: n.id, name: payToName(n.payTo!), link: null, n: n.n, usd: n.usd, extra: 0 }));
    return list.sort((a, b) => b[measure] - a[measure]);
  }, [ix, view, payTo, sender, measure]);
  return (
    <section className="flex max-h-[70vh] flex-col overflow-hidden rounded-2xl border border-white/10 bg-card/60 lg:h-[680px] lg:max-h-none" aria-live="polite">
      <header className="border-b border-white/10 px-4 py-3 text-sm">
        <h3 className="break-words font-medium text-foreground">
          {payTo ? payToName(payTo) : sender ? (sender.name ?? sender.id) : t({ ja: "入金先の一覧", en: "Sellers in view", zh: "收款方列表" })}
        </h3>
        {payTo && (
          <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
            {payTo.operator && payTo.hosts[0]} {moreHosts(payTo, lang)}
            {payTo.curated && <span className="block">{t(TEXT.weekly)}：{payTo.result ? `${RESULT[payTo.result].mark} ${t(RESULT[payTo.result].label)}` : t(NOT_BOUGHT)}</span>}
          </p>
        )}
        {total && <p className="mt-1 text-xs text-muted-foreground">{amounts(total, lang)}</p>}
        {(payTo || sender) && (
          <p className="mt-2 text-xs text-foreground/80">
            {payTo
              ? { ja: "払った送り手のうち、ほかの入金先にも払ったもの", en: "Wallets that paid it and other sellers too", zh: "向其付款、且也向其他收款方付款的付款方" }[lang]
              : { ja: "払った入金先", en: "Sellers it paid", zh: "付款的收款方" }[lang]}
          </p>
        )}
      </header>
      <ul className="min-h-0 flex-1 divide-y divide-white/5 overflow-y-auto">
        {rows.slice(0, ROWS).map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onPress(r.id)} className="flex w-full items-baseline justify-between gap-3 px-4 py-2.5 text-left text-sm hover:bg-white/[0.05]">
              <span className="min-w-0">
                <span className="block truncate text-foreground">{r.name}</span>
                {r.link && <span className="block text-xs text-muted-foreground">{r.link.first === r.link.last ? day(r.link.first) : `${day(r.link.first)} – ${day(r.link.last)}`}</span>}
              </span>
              <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {amounts(r, lang)}
                {r.extra > 0 && <span className="block">{{ ja: `入金先${num(r.extra)}`, en: `paid ${num(r.extra)} sellers`, zh: `${num(r.extra)} 个收款方` }[lang]}</span>}
              </span>
            </button>
          </li>
        ))}
        {payTo?.others && (
          <li className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-sm">
            <span className="text-foreground">{{ ja: `ほか${num(payTo.others.senders)}件`, en: `${num(payTo.others.senders)} others`, zh: `另 ${num(payTo.others.senders)} 个` }[lang]}<span className="block text-xs text-muted-foreground">{t({ ja: "ここにだけ払った送り手", en: "Paid only this seller", zh: "只向此处付款" })}</span></span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{amounts(payTo.others, lang)}</span>
          </li>
        )}
        {rows.length > ROWS && <li className="px-4 py-2.5 text-xs text-muted-foreground">{{ ja: `上位${ROWS}件まで（全${num(rows.length)}件）`, en: `Top ${ROWS} of ${num(rows.length)}`, zh: `仅显示前 ${ROWS} 个（共 ${num(rows.length)} 个）` }[lang]}</li>}
      </ul>
    </section>
  );
}

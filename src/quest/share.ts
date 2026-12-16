// The shareable Seller Verdict card: /quest/v/:id (HTML with OGP tags) and /quest/og/:id (1200×630 PNG
// with the recommendation, verdict, seller and date).
import { ImageResponse } from "@vercel/og";

type V = { url: string; method: string; seller: string; recommendation: string; verdict: { code: string; label: string; date: string } | null; badge: { code: string; label: string } | null; explorer_url: string | null; probe_page: string };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const REC: Record<string, { text: string; color: string }> = {
  pay_ok: { text: "Pay OK", color: "#2e7d32" },
  pay_ok_unverified: { text: "Pay OK · shape unverified", color: "#1565c0" },
  caution: { text: "Caution", color: "#ef6c00" },
  do_not_pay: { text: "Do not pay", color: "#c62828" },
  may_not_settle: { text: "May not settle", color: "#8d6e63" },
  unknown: { text: "Not checked yet", color: "#757575" },
};

export function shareHtml(origin: string, id: string, v: V) {
  const rec = REC[v.recommendation] ?? REC.unknown;
  const title = `${rec.text}: ${v.seller} — Seller Probe`;
  const desc = v.verdict ? `${v.verdict.code} ${v.verdict.label} (${v.verdict.date}) · ${v.method} ${v.url}` : `${v.method} ${v.url}: no purchase record yet`;
  const img = `${origin}/quest/og/${id}`;
  const page = `${origin}/quest/v/${id}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}"><meta property="og:url" content="${esc(page)}"><meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(img)}">
<style>:root{--bg:#0b0b0c;--fg:#f2f2f2;--mut:#9a9a9a}@media (prefers-color-scheme:light){:root{--bg:#fff;--fg:#111;--mut:#666}}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:40px 16px}img{width:100%;height:auto;border-radius:12px}a{color:inherit}.m{color:var(--mut);font-size:14px;word-break:break-all}</style></head>
<body><main><img src="${esc(img)}" alt="${esc(title)}"><h1>${esc(rec.text)}</h1><p class="m">${esc(desc)}</p>
<p><a href="${esc(v.probe_page)}">Full record on Seller Probe</a>${v.explorer_url ? ` · <a href="${esc(v.explorer_url)}">Probe's purchase tx</a>` : ""} · <a href="${esc(origin)}/quest">Seller Probe Quest</a></p></main></body></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" } });
}

const h = (type: string, style: Record<string, unknown>, children: unknown) => ({ type, props: { style, children } });

export function shareImage(v: V): Response {
  const rec = REC[v.recommendation] ?? REC.unknown;
  const line = v.verdict ? `${v.verdict.code} · ${v.verdict.label}` : "No purchase record";
  const el = h("div", { width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "64px", background: "#0b0b0c", color: "#f2f2f2", fontSize: 32 }, [
    h("div", { display: "flex", fontSize: 30, color: "#9a9a9a" }, "Seller Probe · Seller Verdict"),
    h("div", { display: "flex", flexDirection: "column" }, [
      h("div", { display: "flex", fontSize: 88, fontWeight: 700, color: rec.color }, rec.text),
      h("div", { display: "flex", fontSize: 44, marginTop: 16 }, line),
      h("div", { display: "flex", fontSize: 36, marginTop: 24, color: "#cfcfcf" }, v.seller.slice(0, 60)),
      h("div", { display: "flex", fontSize: 26, marginTop: 8, color: "#9a9a9a" }, `${v.method} ${v.url}`.slice(0, 90)),
    ]),
    h("div", { display: "flex", justifyContent: "space-between", fontSize: 28, color: "#9a9a9a" }, [
      h("div", { display: "flex" }, v.verdict ? `Last purchase ${v.verdict.date}` : "Not bought yet"),
      h("div", { display: "flex" }, "probe.x402jp.com"),
    ]),
  ]);
  return new ImageResponse(el as any, { width: 1200, height: 630, headers: { "cache-control": "public, max-age=86400" } }) as unknown as Response;
}

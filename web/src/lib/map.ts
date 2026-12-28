// What /map draws: which bubbles and lines are in view, and where they go. Data: /data/map.json
// (src/kya/graph.ts). A sender is known here only by a number drawn again on every run.
import { type Simulation, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";

export type Result = "delivered" | "partial" | "not_delivered";
export type PayTo = { id: string; hosts: string[]; n_hosts: number; operator: string | null; curated: boolean; result: Result | null; others: { senders: number; n: number; usd: number } | null };
export type Sender = { id: string; name: string | null; pay_tos: number };
export type Link = { sender: string; pay_to: string; n: number; usd: number; first: string; last: string };
export type MapData = { generated_at: string; window_days: number; pay_tos: PayTo[]; senders: Sender[]; links: Link[] };

export type Scope = "weekly" | "all";
export type Measure = "n" | "usd";
/** payto: a seller's payTo; sender: paid two or more; others: a payTo's senders that paid only it. */
export type Node = { id: string; kind: "payto" | "sender" | "others"; n: number; usd: number; r: number; x: number; y: number; vx?: number; vy?: number; payTo?: PayTo; sender?: Sender };
export type Edge = { source: Node; target: Node; n: number; usd: number };
export type View = { nodes: Node[]; edges: Edge[]; links: Link[] };

export type Index = { data: MapData; payTo: Map<string, PayTo>; sender: Map<string, Sender>; byPayTo: Map<string, Link[]>; bySender: Map<string, Link[]>; total: Map<string, { n: number; usd: number }> };

export function indexMap(data: MapData): Index {
  const byPayTo = new Map<string, Link[]>();
  const bySender = new Map<string, Link[]>();
  const total = new Map<string, { n: number; usd: number }>();
  const add = (id: string, n: number, usd: number) => {
    const t = total.get(id) ?? { n: 0, usd: 0 };
    total.set(id, { n: t.n + n, usd: t.usd + usd });
  };
  for (const l of data.links) {
    (byPayTo.get(l.pay_to) ?? byPayTo.set(l.pay_to, []).get(l.pay_to)!).push(l);
    (bySender.get(l.sender) ?? bySender.set(l.sender, []).get(l.sender)!).push(l);
    add(l.pay_to, l.n, l.usd);
    add(l.sender, l.n, l.usd);
  }
  for (const p of data.pay_tos) add(p.id, p.others?.n ?? 0, p.others?.usd ?? 0);
  return { data, payTo: new Map(data.pay_tos.map((p) => [p.id, p])), sender: new Map(data.senders.map((s) => [s.id, s])), byPayTo, bySender, total };
}

/** The payTos and lines in view: a pressed bubble keeps only what it connects to. */
function select(ix: Index, scope: Scope, focus: string | null): { payTos: Set<string>; links: Link[]; othersOf: Set<string> } {
  if (focus && ix.payTo.has(focus)) {
    const links = (ix.byPayTo.get(focus) ?? []).flatMap((l) => ix.bySender.get(l.sender)!);
    return { payTos: new Set([focus, ...links.map((l) => l.pay_to)]), links, othersOf: new Set([focus]) };
  }
  if (focus && ix.sender.has(focus)) {
    const links = ix.bySender.get(focus)!;
    return { payTos: new Set(links.map((l) => l.pay_to)), links, othersOf: new Set() };
  }
  const payTos = new Set(ix.data.pay_tos.filter((p) => scope === "all" || p.curated).map((p) => p.id));
  return { payTos, links: ix.data.links.filter((l) => payTos.has(l.pay_to)), othersOf: payTos };
}

const R = { min: 3, max: 44 };

/** `at`: where bubbles were before, so that a change of view moves them instead of starting over. */
export function buildView(ix: Index, scope: Scope, focus: string | null, measure: Measure, at: Map<string, { x: number; y: number }>): View {
  const s = select(ix, scope, focus);
  const nodes = new Map<string, Node>();
  const put = (id: string, kind: Node["kind"], v: { n: number; usd: number }, near?: Node) => {
    // A sunflower start: the same data always settles into the same picture.
    const i = nodes.size;
    const old = at.get(id);
    const n: Node = { id, kind, n: v.n, usd: v.usd, r: 0, x: old?.x ?? (near?.x ?? 0) + Math.cos(i * 2.4) * (near ? 20 : 14 * Math.sqrt(i)), y: old?.y ?? (near?.y ?? 0) + Math.sin(i * 2.4) * (near ? 20 : 14 * Math.sqrt(i)) };
    nodes.set(id, n);
    return n;
  };
  const edges: Edge[] = [];
  for (const id of s.payTos) {
    const p = ix.payTo.get(id)!;
    const node = put(id, "payto", ix.total.get(id)!);
    node.payTo = p;
    if (p.others && s.othersOf.has(id)) {
      const o = put(`${id}+`, "others", p.others, node);
      o.payTo = p;
      edges.push({ source: o, target: node, n: p.others.n, usd: p.others.usd });
    }
  }
  for (const l of s.links) {
    const target = nodes.get(l.pay_to)!;
    let source = nodes.get(l.sender);
    if (!source) {
      source = put(l.sender, "sender", ix.total.get(l.sender)!, target);
      source.sender = ix.sender.get(l.sender);
    }
    edges.push({ source, target, n: l.n, usd: l.usd });
  }
  const list = [...nodes.values()];
  const max = Math.max(...list.map((n) => n[measure]), 1e-9);
  for (const n of list) n.r = Math.max(R.min, R.max * Math.sqrt(n[measure] / max));
  return { nodes: list, edges, links: s.links };
}

export function simulate(v: View): Simulation<Node, Edge> {
  const many = v.nodes.length > 600;
  const degree = new Map<Node, number>();
  for (const e of v.edges) for (const n of [e.source, e.target]) degree.set(n, (degree.get(n) ?? 0) + 1);
  return forceSimulation<Node, Edge>(v.nodes)
    .force("link", forceLink<Node, Edge>(v.edges).distance((e) => e.source.r + e.target.r + (e.source.kind === "others" ? 6 : many ? 18 : 34)).strength((e) => (e.source.kind === "others" ? 0.9 : 0.7 / Math.min(degree.get(e.source)!, degree.get(e.target)!))))
    .force("charge", forceManyBody<Node>().strength((n) => -(many ? 14 : 46) - n.r).distanceMax(many ? 260 : 600))
    .force("collide", forceCollide<Node>((n) => n.r + (many ? 1.5 : 6)).iterations(many ? 1 : 3))
    .force("x", forceX<Node>(0).strength(many ? 0.045 : 0.09))
    .force("y", forceY<Node>(0).strength(many ? 0.045 : 0.09))
    .alphaDecay(many ? 0.035 : 0.028)
    .stop();
}

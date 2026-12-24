// What the kya block of a check means: get_methodology (src/mcp.ts) and /data/kya.json (the criteria page).
import type { CheckLang } from "../check.js";

export const KYA_METHOD: Record<CheckLang, { fields: Record<string, string>; limits: string; note: string }> = {
  en: {
    fields: {
      pay_to: "The payTo addresses the host published in its 402 (daily free probe, last 7 days), per network.",
      operator: "The business entity Arkham labels the payTo with; null when it has no label. Person labels are never shown.",
      sanctioned: "true if the payTo is on the Chainalysis sanctions oracle (Base payTos, checked on Ethereum mainnet) or the OFAC SDN list; false if checked and not listed; null if not checked. true makes the recommendation do_not_pay.",
      cluster: "The group of hosts linked to this payTo (same payTo, a host publishing several payTos, the same funding source or sales destination) and the latest purchase verdicts of the group's listed endpoints.",
      independent_senders_30d: "Wallets that sent USDC to the payTo in the last 30 days and never received USDC from it (circular flows removed).",
      checked_at: "When the sanctions check last ran.",
    },
    limits: "Arkham lookups are paid ($0.20 each): at most $20 in the first run and $5 per run after, payTos with the most deposits first; a payTo is looked up again after 90 days.",
    note: "The cluster is a map of connections, not evidence of fraud. Other KYA fields do not change the recommendation.",
  },
  ja: {
    fields: {
      pay_to: "ホストが 402 で出した payTo（毎日の無料の測定の直近7日分）。ネットワークごと。",
      operator: "Arkham が payTo に付けた事業者のラベル。ラベルがなければ null。個人のラベルは出さない。",
      sanctioned: "Chainalysis の制裁オラクル（Base の payTo は Ethereum mainnet で照合）か OFAC の SDN リストに載っていれば true、照合して載っていなければ false、照合していなければ null。true なら推奨を do_not_pay にする。",
      cluster: "この payTo とつながるホストのまとまり（同じ payTo、複数の payTo を出すホスト、同じ資金元・送り先）と、まとまりの対象エンドポイントの直近の購入の判定。",
      independent_senders_30d: "直近30日に payTo へ USDC を送ったウォレットのうち、payTo から USDC を受け取ったことのないもの（循環を除いた数）。",
      checked_at: "制裁の照合を最後に行った日時。",
    },
    limits: "Arkham の照会は有料（1件 $0.20）。1回目は合計 $20、それ以降は1回 $5 まで、入金の多い payTo から順に照会する。同じ payTo は90日たってから照会し直す。",
    note: "まとまりはつながりを示す地図で、不正の証拠ではない。制裁以外の KYA の項目は推奨を変えない。",
  },
  zh: {
    fields: {
      pay_to: "主机在 402 中公布的 payTo（每日免费探测的最近 7 天），按网络列出。",
      operator: "Arkham 为该 payTo 标注的企业实体；无标签时为 null。不显示个人标签。",
      sanctioned: "若 payTo 在 Chainalysis 制裁预言机（Base 的 payTo 在 Ethereum 主网上核对）或 OFAC SDN 名单上则为 true；已核对且不在名单上为 false；未核对为 null。为 true 时推荐改为 do_not_pay。",
      cluster: "与该 payTo 相关联的主机群（同一 payTo、公布多个 payTo 的主机、相同的资金来源或收款去向），以及该群中名单端点的最新购买判定。",
      independent_senders_30d: "最近 30 天向 payTo 发送过 USDC、且从未从该 payTo 收到过 USDC 的钱包数（已排除循环资金）。",
      checked_at: "最近一次制裁核对的时间。",
    },
    limits: "Arkham 查询需付费（每次 $0.20）：首次运行合计不超过 $20，之后每次不超过 $5，按入金多少依次查询；同一 payTo 90 天后再查。",
    note: "关联群是显示关联关系的地图，不是欺诈证据。除制裁外，其他 KYA 字段不改变推荐。",
  },
};

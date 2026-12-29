// What the kya block of a check means: get_methodology (src/mcp.ts) and /data/kya.json (the criteria page).
import type { CheckLang } from "../check.js";

export const KYA_METHOD: Record<CheckLang, { fields: Record<string, string>; note: string }> = {
  en: {
    fields: {
      pay_to: "The payTo addresses the host published in its 402 (daily free probe and weekly purchases, last 7 days), per network.",
      sanctioned: "true if the payTo is on the Chainalysis sanctions oracle (Base payTos, checked on Ethereum mainnet) or the OFAC SDN list; false if checked and not listed; null if not checked. true makes the recommendation do_not_pay.",
      cluster: "The group of hosts linked to this payTo (same payTo, a host publishing several payTos, the same funding source or sales destination) and the latest purchase verdicts of the group's listed endpoints.",
      independent_senders_30d: "Wallets that sent USDC to the payTo in the last 30 days and never received USDC from it (circular flows removed). The Probe's own wallet is not counted.",
      checked_at: "When the sanctions check last ran.",
    },
    note: "The cluster is a map of connections, not evidence of fraud. Other KYA fields do not change the recommendation.",
  },
  ja: {
    fields: {
      pay_to: "ホストが 402 で出した payTo（毎日の無料の測定と週次購入の直近7日分）。ネットワークごと。",
      sanctioned: "Chainalysis の制裁オラクル（Base の payTo は Ethereum mainnet で照合）か OFAC の SDN リストに載っていれば true、照合して載っていなければ false、照合していなければ null。true なら推奨を do_not_pay にする。",
      cluster: "この payTo とつながるホストのまとまり（同じ payTo、複数の payTo を出すホスト、同じ資金元・送り先）と、まとまりの対象エンドポイントの直近の購入の判定。",
      independent_senders_30d: "直近30日に payTo へ USDC を送ったウォレットのうち、payTo から USDC を受け取ったことのないもの（循環を除いた数）。Probe のウォレットは数えない。",
      checked_at: "制裁の照合を最後に行った日時。",
    },
    note: "まとまりはつながりを示す地図で、不正の証拠ではない。制裁以外の KYA の項目は推奨を変えない。",
  },
  zh: {
    fields: {
      pay_to: "主机在 402 中公布的 payTo（每日免费探测与每周购买的最近 7 天），按网络列出。",
      sanctioned: "若 payTo 在 Chainalysis 制裁预言机（Base 的 payTo 在 Ethereum 主网上核对）或 OFAC SDN 名单上则为 true；已核对且不在名单上为 false；未核对为 null。为 true 时推荐改为 do_not_pay。",
      cluster: "与该 payTo 相关联的主机群（同一 payTo、公布多个 payTo 的主机、相同的资金来源或收款去向），以及该群中名单端点的最新购买判定。",
      independent_senders_30d: "最近 30 天向 payTo 发送过 USDC、且从未从该 payTo 收到过 USDC 的钱包数（已排除循环资金）。不计入 Probe 自己的钱包。",
      checked_at: "最近一次制裁核对的时间。",
    },
    note: "关联群是显示关联关系的地图，不是欺诈证据。除制裁外，其他 KYA 字段不改变推荐。",
  },
};

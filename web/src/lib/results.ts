// How results are shown on the page. The data keeps its verdict codes (A1–C4, criteria v3); the page
// shows six words for them. Display only: nothing here changes the JSON.
import type { L } from "./i18n";

export type ResultGroup = "C3" | "C4" | "C2" | "C1" | "B" | "A";

export const RESULT_GROUPS: { key: ResultGroup; codes: string[]; label: L }[] = [
  { key: "C3", codes: ["C3"], label: { ja: "届いた・説明どおり", en: "Delivered as described", zh: "已交付・与说明一致" } },
  { key: "C4", codes: ["C4"], label: { ja: "届いた・形が公開されておらず未確認", en: "Delivered, can't be checked", zh: "已交付・无法核对" } },
  { key: "C2", codes: ["C2"], label: { ja: "届いた・説明と違う", en: "Delivered, not as described", zh: "已交付・与说明不符" } },
  { key: "C1", codes: ["C1"], label: { ja: "払ったのに届かない", en: "Paid, not delivered", zh: "已付款・未交付" } },
  { key: "B", codes: ["B1", "B2", "B3", "B4"], label: { ja: "代金は動かず届かない", en: "Not paid", zh: "未付款" } },
  { key: "A", codes: ["A1", "A2", "A3"], label: { ja: "買っていない", en: "Not bought", zh: "未购买" } },
];

export const VARIES: L = { ja: "週ごとに変わる", en: "Changes week to week", zh: "每周结果不同" };

/** Some of the seller's endpoints delivered and some did not. */
export const PARTIAL: L = { ja: "一部届いた", en: "Partly delivered", zh: "部分已交付" };
/** Every endpoint delivered, with different results (as described / can't be checked / …). */
export const MIXED: L = { ja: "届いた・結果は混在", en: "Delivered, mixed results", zh: "已交付・结果不一" };
/** The request got no 402, so no purchase was tried: nothing is said about the seller. */
export const NOT_MEASURED: L = { ja: "未測定", en: "Not measured", zh: "未测量" };
export const NOT_MEASURED_WHY: L = { ja: "Probe側で購入を試せていない", en: "The Probe could not try the purchase", zh: "Probe 一侧未能尝试购买" };

/** What the data carries in place of a response that held personal data (src/personal.ts). */
export const WITHHELD = "個人情報を含むため記録しない";
export const WITHHELD_TEXT: L = { ja: WITHHELD, en: "Response not recorded: it contains personal data", zh: "响应含个人信息，未予记录" };

export const BADGE_NOTE: L = {
  ja: "バッジは、実際に決済を試した直近3回の購入のうち、2回以上そろった結果を出す。そろわなければ「週ごとに変わる」、届いたAPIと届かなかったAPIがあれば「一部届いた」と出す。決済を試せていないものは「未測定」とし、結果に数えない。",
  en: "The badge shows the result seen in at least 2 of the last 3 purchases in which a payment was sent. If none repeats, it says the result changes week to week; if some APIs delivered and others did not, it says partly delivered. Where no payment could be tried it says not measured, and that is not counted.",
  zh: "徽章显示最近 3 次实际尝试付款的购买中至少 2 次相同的结果。若没有重复的结果，则显示“每周结果不同”；若部分 API 已交付、部分未交付，则显示“部分已交付”。未能尝试付款的显示“未测量”，不计入结果。",
};

export const groupOf = (code: string | null | undefined): ResultGroup | null =>
  !code ? null : (RESULT_GROUPS.find((g) => g.codes.includes(code))?.key ?? null);

/** The word shown for a verdict code, or null when there is none. */
export const resultLabel = (code: string | null | undefined): L | null => {
  const g = groupOf(code);
  return g ? RESULT_GROUPS.find((x) => x.key === g)!.label : null;
};

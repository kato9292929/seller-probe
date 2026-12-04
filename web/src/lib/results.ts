// How results are shown on the page. The data keeps its verdict codes (A1–C4, criteria v2); the page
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

export const BADGE_NOTE: L = {
  ja: "バッジは、直近3回の購入のうち2回以上そろった結果を出す。そろわなければ「週ごとに変わる」と出す。",
  en: "The badge shows the result seen in at least 2 of the last 3 purchases. If none repeats, it says the result changes week to week.",
  zh: "徽章显示最近 3 次购买中至少 2 次相同的结果。若没有重复的结果，则显示“每周结果不同”。",
};

export const groupOf = (code: string | null | undefined): ResultGroup | null =>
  !code ? null : (RESULT_GROUPS.find((g) => g.codes.includes(code))?.key ?? null);

/** The word shown for a verdict code, or null when there is none. */
export const resultLabel = (code: string | null | undefined): L | null => {
  const g = groupOf(code);
  return g ? RESULT_GROUPS.find((x) => x.key === g)!.label : null;
};

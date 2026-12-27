// The start of every response is published (log/ and the site), so a body that holds personal data is
// not recorded: a person's LinkedIn page, an email address or a phone number.

/** What the log keeps in place of such a body. */
export const WITHHELD = "個人情報を含むため記録しない";

const LINKEDIN = /linkedin\.com(?:\\?\/|%2F)(?:in|pub)(?:\\?\/|%2F)[^\s"'<>\\]*/gi;
const PERSON_ID = /exa\.ai\\?\/library\\?\/person\\?\/[^\s"'<>\\]*/gi;
const EMAIL = /[a-z0-9][a-z0-9._%+-]*(?:@|%40|\\u0040|&#64;)(?:[a-z0-9-]+\.)+[a-z]{2,24}\b/gi;
// Only in forms that are phone numbers: international with a +, (212) 555-0100 / 212-555-0100, tel: links,
// or the value of a field called phone / mobile / tel. Bare digits (ids, amounts, timestamps) are not.
const PHONE = /(?<![\w.+-])\+[1-9]\d{0,2}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d{2,4}(?:[ .-]?\d{2,4}){1,4}(?![\w.]*\d)|(?<![\w.$-])(?:\(\d{3}\) ?|\d{3}-)\d{3}-\d{4}(?![\w-])|\btel:\+?[\d().-]{7,}|(?<="(?:[a-z_]*phone(?:_?number)?|mobile|tel|telephone)"\s*:\s*")[+\d][\d ().-]{6,}(?=")/gi;
/** Names that look like an email but are not a person's: npm versions, retina images, social handles in URLs. */
const NOT_EMAIL = /\.(png|jpe?g|webp|svg|gif|js|css|json)$/i;

const found = (text: string): string[] => [
  ...(text.match(LINKEDIN) ?? []), ...(text.match(PERSON_ID) ?? []),
  ...(text.match(EMAIL) ?? []).filter((m) => !NOT_EMAIL.test(m)),
  ...(text.match(PHONE) ?? []).filter((m) => { if (/^\+\d+\.\d+$/.test(m)) return false; /* a signed decimal */ const n = m.replace(/\D/g, "").length; return n >= 7 && n <= 15; }),
];
export const hasPersonalData = (text: string | null | undefined): boolean => !!text && found(text).length > 0;

/** An error message keeps its text (it is what the seller said); only the matched parts are taken out. */
export function redact<T extends string | null | undefined>(text: T): T {
  if (!text) return text;
  let out: string = text;
  for (const m of found(text).sort((a, b) => b.length - a.length)) out = out.split(m).join("[個人情報]");
  return out as T;
}

import { useLang } from "@/lib/i18n";
import { Nav } from "./Nav";

const VIDEO =
  "https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260314_131748_f2ca2a28-fed7-44c8-b9a9-bd9acdd5ec31.mp4";

export function Hero() {
  const { t } = useLang();
  return (
    <header id="top" className="relative flex min-h-screen flex-col overflow-hidden">
      <video className="absolute inset-0 z-0 h-full w-full object-cover" src={VIDEO} autoPlay loop muted playsInline aria-hidden="true" />
      <Nav />
      <section className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 pb-40 pt-32 py-[90px] text-center">
        <h1
          className="animate-fade-rise max-w-7xl text-5xl font-normal leading-[1.05] tracking-[-1.5px] sm:text-7xl sm:tracking-[-2.46px] md:text-8xl"
          style={{ fontFamily: "'Instrument Serif', serif" }}
        >
          {t({ ja: "Seller due diligence for x402", en: "Seller due diligence for x402", zh: "x402 卖家尽职调查" })}
        </h1>
        <p
          className="animate-fade-rise mt-6 max-w-3xl text-xl leading-snug text-foreground/85 sm:text-3xl"
          style={{ fontFamily: "'Instrument Serif', serif" }}
        >
          <span className="block sm:inline">{t({ ja: "No refunds on x402.", en: "No refunds on x402.", zh: "x402 没有退款。" })}</span>{" "}
          <span className="block text-muted-foreground sm:inline">{t({ ja: "Check the seller first.", en: "Check the seller first.", zh: "付款前先核实卖家。" })}</span>
        </p>
        <p className="animate-fade-rise-delay mt-8 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
          {t({
            ja: "x402では、データが返る前に決済が終わり、返金の仕組みもない。Seller Probeは、x402のsellerから毎週、公開された使い方どおりに実際に買い、何が返ってきたかを公開する。",
            en: "x402 settles payment before the data comes back, and there is no refund. Seller Probe buys from x402 sellers every week, the way their docs say, and publishes what came back.",
            zh: "x402 在数据返回之前就完成结算，而且没有退款。Seller Probe 每周按照卖家文档所写的方式，实际向 x402 卖家购买，并公开返回的内容。",
          })}
        </p>
        <a
          href="#scores"
          className="animate-fade-rise-delay-2 liquid-glass mt-12 cursor-pointer rounded-full px-14 py-5 text-base text-foreground transition-transform hover:scale-[1.03]"
        >
          {t({ ja: "View Scores", en: "View Scores", zh: "查看评分" })}
        </a>
      </section>
    </header>
  );
}

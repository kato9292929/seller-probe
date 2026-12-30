import { fmtDate, useLang } from "@/lib/i18n";

/** The updates, newest first. Two fit side by side on a wide screen; one alone sits in the middle. */
const UPDATES = [
  {
    href: "/updates/kya",
    date: "2026-12-30",
    desktop: { src: "/updates/kya-banner-desktop.webp", width: 2000, height: 900 },
    mobile: { src: "/updates/kya-banner-mobile.webp", width: 1080, height: 1800 },
    alt: "See who gets paid before you pay. Seller Probe now shows the receiving address behind 28 of the 29 sellers it buys from. Read the update.",
  },
];

/** The updates' banners, right under the hero. The banners are English in every language, like the pages they open. */
export function UpdateBanner() {
  const { t, lang } = useLang();
  return (
    <section className="mx-auto flex max-w-7xl flex-wrap justify-center gap-6 px-6 pt-16 sm:px-8">
      {UPDATES.map((u, i) => (
        <div key={u.href} className="w-full md:max-w-[596px]">
          <div className="mb-3 flex items-baseline justify-between gap-4 text-xs text-muted-foreground">
            <p className="uppercase tracking-[0.2em]">
              {i === 0 ? t({ ja: "最新のアップデート", en: "Latest update", zh: "最新动态" }) : t({ ja: "アップデート", en: "Update", zh: "动态" })}
            </p>
            <time dateTime={u.date}>{fmtDate(u.date, lang)}</time>
          </div>
          <a
            href={u.href}
            lang="en"
            className="block overflow-hidden rounded-2xl ring-1 ring-white/10 transition hover:brightness-110 hover:ring-2 hover:ring-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            <picture>
              <source media="(min-width: 768px)" srcSet={u.desktop.src} width={u.desktop.width} height={u.desktop.height} />
              <img src={u.mobile.src} width={u.mobile.width} height={u.mobile.height} alt={u.alt} className="block h-auto w-full" />
            </picture>
          </a>
        </div>
      ))}
    </section>
  );
}

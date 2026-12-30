/** The updates, newest first. Two fit side by side on a wide screen; one alone sits in the middle. */
const UPDATES = [
  {
    href: "/updates/kya",
    desktop: { src: "/updates/kya-banner-desktop.webp", width: 2000, height: 900 },
    mobile: { src: "/updates/kya-banner-mobile.webp", width: 1080, height: 1800 },
    alt: "See who gets paid before you pay. Seller Probe now shows the receiving address behind 28 of the 29 sellers it buys from. Read the update.",
  },
];

/** The updates' banners, right under the hero. English in every language, like the pages they open. */
export function UpdateBanner() {
  return (
    <section className="mx-auto flex max-w-7xl flex-wrap justify-center gap-6 px-6 pt-16 sm:px-8">
      {UPDATES.map((u) => (
        <a
          key={u.href}
          href={u.href}
          lang="en"
          className="block w-full overflow-hidden rounded-2xl ring-1 ring-white/10 transition hover:brightness-110 hover:ring-2 hover:ring-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white md:max-w-[596px]"
        >
          <picture>
            <source media="(min-width: 768px)" srcSet={u.desktop.src} width={u.desktop.width} height={u.desktop.height} />
            <img src={u.mobile.src} width={u.mobile.width} height={u.mobile.height} alt={u.alt} className="block h-auto w-full" />
          </picture>
        </a>
      ))}
    </section>
  );
}

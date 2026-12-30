/** The latest update, right under the hero. English in every language, like the page it opens. */
export function UpdateBanner() {
  return (
    <section className="mx-auto max-w-7xl px-6 pt-16 sm:px-8">
      <a
        href="/updates/kya"
        lang="en"
        className="block overflow-hidden rounded-2xl ring-1 ring-white/10 transition hover:brightness-110 hover:ring-2 hover:ring-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
      >
        <picture>
          <source media="(min-width: 768px)" srcSet="/updates/kya-banner-desktop.webp" width={2000} height={900} />
          <img
            src="/updates/kya-banner-mobile.webp"
            width={1080}
            height={1800}
            alt="See who gets paid before you pay. Seller Probe now shows the receiving address behind 28 of the 29 sellers it buys from. Read the update."
            className="block h-auto w-full"
          />
        </picture>
      </a>
    </section>
  );
}

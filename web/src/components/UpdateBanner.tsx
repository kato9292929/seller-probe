import { type PointerEvent, useEffect, useRef, useState } from "react";
import { fmtDate, useLang } from "@/lib/i18n";

/** The updates, newest first. */
const UPDATES = [
  {
    href: "/updates/kya",
    date: "2026-12-30",
    desktop: { src: "/updates/kya-banner-desktop.webp", width: 2000, height: 900 },
    mobile: { src: "/updates/kya-banner-mobile.webp", width: 1080, height: 1800 },
    alt: "See who gets paid before you pay. Seller Probe now shows the receiving address behind 28 of the 29 sellers it buys from. Read the update.",
  },
];

/** Where a banner stands, `d` places from the one in front: turned to face it, each a little further out. */
function place(d: number): string {
  if (d === 0) return "none";
  const side = Math.sign(d);
  return `translateX(${side * (60 + (Math.abs(d) - 1) * 20)}%) translateZ(-220px) rotateY(${-side * 62}deg)`;
}

function Banner({ u, alt }: { u: (typeof UPDATES)[number]; alt: string }) {
  return (
    <picture>
      <source media="(min-width: 768px)" srcSet={u.desktop.src} width={u.desktop.width} height={u.desktop.height} />
      <img src={u.mobile.src} width={u.mobile.width} height={u.mobile.height} alt={alt} draggable={false} className="block h-auto w-full" />
    </picture>
  );
}

/**
 * The updates' banners, right under the hero, as a Cover Flow: one in front, the others turned to its
 * sides. Move with a click on a side banner, a swipe, the arrow keys or the buttons. A single update
 * just stands in the middle. The banners are English in every language, like the pages they open.
 */
export function UpdateBanner() {
  const { t, lang } = useLang();
  const [at, setAt] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const many = UPDATES.length > 1;
  const step = (n: number) => setAt((i) => Math.min(UPDATES.length - 1, Math.max(0, i + n)));

  // A sideways trackpad swipe moves one banner. React's onWheel is passive, so it could not stop the browser's "back".
  useEffect(() => {
    const el = stage.current;
    if (!el || !many) return;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (Math.abs(e.deltaX) < 12 || e.timeStamp - last < 450) return;
      last = e.timeStamp;
      step(Math.sign(e.deltaX));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [many]);

  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.moved || Math.abs(e.clientX - d.x) < 40) return;
    d.moved = true;
    step(e.clientX < d.x ? 1 : -1);
  };

  const arrow = "flex h-9 w-9 items-center justify-center rounded-full border border-white/20 text-white/80 transition-colors hover:bg-white/10 disabled:opacity-30";
  return (
    <section className="-mb-2 overflow-hidden px-6 pb-2 pt-16 sm:px-8">
      <div className={`mx-auto md:max-w-[596px] ${many ? "max-w-[270px]" : ""}`}>
        <div className="mb-3 flex items-baseline justify-between gap-4 text-xs text-muted-foreground" aria-live={many ? "polite" : undefined}>
          <p className="uppercase tracking-[0.2em]">
            {at === 0 ? t({ ja: "最新のアップデート", en: "Latest update", zh: "最新动态" }) : t({ ja: "アップデート", en: "Update", zh: "动态" })}
          </p>
          <time dateTime={UPDATES[at].date}>{fmtDate(UPDATES[at].date, lang)}</time>
        </div>
        <div
          ref={stage}
          className="grid touch-pan-y [perspective:1100px]"
          onKeyDown={(e) => (e.key === "ArrowRight" ? step(1) : e.key === "ArrowLeft" ? step(-1) : undefined)}
          onPointerDown={(e) => (drag.current = { x: e.clientX, moved: false })}
          onPointerMove={onPointerMove}
          onPointerLeave={() => (drag.current = drag.current?.moved ? drag.current : null)}
        >
          {UPDATES.map((u, i) => (
            <div
              key={u.href}
              style={{ transform: place(i - at), zIndex: UPDATES.length - Math.abs(i - at) }}
              className="relative [grid-area:1/1] transition-transform duration-500 ease-out motion-reduce:transition-none"
            >
              <a
                href={u.href}
                lang="en"
                draggable={false}
                tabIndex={i === at ? undefined : -1}
                onClick={(e) => {
                  const swiped = e.detail > 0 && drag.current?.moved; // detail 0: the Enter key
                  drag.current = null;
                  if (!swiped && i === at) return;
                  e.preventDefault();
                  if (!swiped) setAt(i);
                }}
                className="block overflow-hidden rounded-2xl ring-1 ring-white/10 transition hover:brightness-110 hover:ring-2 hover:ring-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              >
                <Banner u={u} alt={u.alt} />
              </a>
              {many && (
                <div aria-hidden="true" className="pointer-events-none relative mt-1 h-16 overflow-hidden rounded-t-2xl bg-background">
                  <div className="-scale-y-100 overflow-hidden rounded-2xl opacity-30">
                    <Banner u={u} alt="" />
                  </div>
                  <div className="absolute inset-0 bg-gradient-to-b from-transparent to-background" />
                </div>
              )}
            </div>
          ))}
        </div>
        {many && (
          <div className="mt-2 flex justify-center gap-3">
            <button type="button" className={arrow} disabled={at === 0} onClick={() => step(-1)} aria-label={t({ ja: "前のアップデート", en: "Previous update", zh: "上一条动态" })}>
              <span aria-hidden="true">←</span>
            </button>
            <button type="button" className={arrow} disabled={at === UPDATES.length - 1} onClick={() => step(1)} aria-label={t({ ja: "次のアップデート", en: "Next update", zh: "下一条动态" })}>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

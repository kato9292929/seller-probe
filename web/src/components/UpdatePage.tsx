import type { ReactNode } from "react";
import kya from "@/updates/kya.md?raw";
import { Footer } from "./Footer";
import { Nav } from "./Nav";

/** `code`, **bold** and [links](url) inside a line. */
function inline(s: string): ReactNode[] {
  return s.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/).map((x, i) => {
    if (/^`.+`$/.test(x)) return <code key={i} className="break-words rounded bg-card px-1.5 py-0.5 font-mono text-[0.875em]">{x.slice(1, -1)}</code>;
    if (/^\*\*.+\*\*$/.test(x)) return <strong key={i} className="font-semibold text-foreground">{x.slice(2, -2)}</strong>;
    const link = /^\[(.+)\]\((.+)\)$/.exec(x);
    if (link) return <a key={i} href={link[2]} className="text-foreground underline underline-offset-4 hover:no-underline">{link[1]}</a>;
    return x;
  });
}

/** The Markdown an update is written in: headings, paragraphs, lists, code blocks and the *date* line. */
function blocks(md: string): ReactNode[] {
  return md.trim().split(/(^```\n[\s\S]*?^```$)/m).flatMap((part, i) => {
    if (part.startsWith("```")) {
      return [<pre key={i} className="my-6 overflow-x-auto rounded-lg border bg-card/60 px-3 py-3 font-mono text-xs sm:px-4 sm:text-[13px] leading-relaxed">{part.slice(4, -4)}</pre>];
    }
    return part.trim().split(/\n{2,}/).filter(Boolean).map((b, j) => {
      const key = `${i}.${j}`;
      if (b.startsWith("# ")) {
        return <h1 key={key} className="text-4xl font-normal leading-tight tracking-tight sm:text-5xl" style={{ fontFamily: "'Instrument Serif', serif" }}>{inline(b.slice(2))}</h1>;
      }
      if (b.startsWith("## ")) {
        return <h2 key={key} className="mb-4 mt-12 text-3xl font-normal leading-tight tracking-tight" style={{ fontFamily: "'Instrument Serif', serif" }}>{inline(b.slice(3))}</h2>;
      }
      if (b.startsWith("- ")) {
        return <ul key={key} className="my-5 list-disc space-y-2 pl-5 leading-relaxed text-foreground/80">{b.split("\n").map((l) => <li key={l}>{inline(l.slice(2))}</li>)}</ul>;
      }
      if (/^\*[^*]+\*$/.test(b)) return <p key={key} className="mb-8 mt-4 text-sm text-muted-foreground">{b.slice(1, -1)}</p>;
      return <p key={key} className="my-5 leading-relaxed text-foreground/80">{inline(b)}</p>;
    });
  });
}

/** An update, in English in every language. */
export function UpdatePage() {
  return (
    <>
      <Nav />
      <main>
        <article lang="en" className="mx-auto max-w-[748px] px-6 pb-24 pt-12">{blocks(kya)}</article>
      </main>
      <Footer />
    </>
  );
}

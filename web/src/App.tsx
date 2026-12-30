import { useEffect, useState } from "react";
import { ApiSection } from "@/components/ApiSection";
import { CheckPage } from "@/components/CheckPage";
import { CuratedSection } from "@/components/CuratedSection";
import { EndpointsSection } from "@/components/EndpointsSection";
import { Footer } from "@/components/Footer";
import { FormulaSection } from "@/components/FormulaSection";
import { Hero } from "@/components/Hero";
import { McpSection } from "@/components/McpSection";
import { MethodSection } from "@/components/MethodSection";
import { Nav } from "@/components/Nav";
import { LeaderboardPage, QuestPage } from "@/components/QuestPage";
import { OperatorCards } from "@/components/OperatorCards";
import { UpdateBanner } from "@/components/UpdateBanner";
import { UpdatePage } from "@/components/UpdatePage";
import { WalletSection } from "@/components/WalletSection";
import { ScoresSection } from "@/components/ScoresSection";
import { type Scores, type Weights, getJson } from "@/lib/data";

export default function App() {
  const path = window.location.pathname.replace(/\/$/, "");
  if (path === "/check") return <CheckPage />;
  if (path === "/purchases") return <Purchases />;
  if (path === "/quest") return <QuestPage />;
  if (path === "/quest/leaderboard") return <LeaderboardPage />;
  if (path === "/updates/kya") return <UpdatePage />;
  return <Home />;
}

function Home() {
  const [scores, setScores] = useState<Scores | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [weights, setWeights] = useState<Weights | null>(null);

  useEffect(() => {
    getJson<Scores>("/scores").then(setScores, (e) => setError(String(e?.message ?? e)));
    getJson<Weights>("/data/weights.json").then(setWeights, () => setWeights(null));
  }, []);

  return (
    <>
      <Hero />
      <main>
        <UpdateBanner />
        <McpSection />
        {/* Top: the curated purchases as operator cards (12; the rest on /purchases) */}
        <OperatorCards limit={12} />
        <EndpointsSection />
        <WalletSection />
        <CuratedSection />
        <ScoresSection data={scores} error={error} />
        <FormulaSection w={weights} />
        <MethodSection data={scores} />
        <ApiSection />
      </main>
      <Footer />
    </>
  );
}

/** Every curated operator's card, then the per-endpoint results and definitions. */
function Purchases() {
  return (
    <>
      <Nav />
      <main>
        <OperatorCards full />
        <WalletSection />
        <CuratedSection />
      </main>
      <Footer />
    </>
  );
}

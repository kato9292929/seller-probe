import { useLang } from "@/lib/i18n";

const MCP_URL = "https://probe.x402jp.com/mcp";
const INSTALL = "claude plugin marketplace add kato9292929/seller-probe\nclaude plugin install seller-probe@seller-probe";
const REST = "GET https://probe.x402jp.com/api/v1/check?url=https://api.exa.ai/search&method=POST";

/** MCP: the URL, the Claude Code install, the REST line. Nothing else. */
export function McpSection() {
  const { t } = useLang();
  const row = (label: string, code: string) => (
    <div className="grid gap-2 sm:grid-cols-[9rem_1fr] sm:items-start">
      <div className="pt-2 text-sm text-muted-foreground">{label}</div>
      <pre className="overflow-x-auto whitespace-pre rounded-lg border bg-card/60 px-4 py-2 font-mono text-sm">{code}</pre>
    </div>
  );
  return (
    <section id="mcp" className="mx-auto max-w-7xl scroll-mt-8 px-6 pt-16 sm:px-8">
      <h2 className="mb-6 text-2xl font-medium">MCP</h2>
      <div className="space-y-3">
        {row(t({ ja: "MCP サーバー", en: "MCP server", zh: "MCP 服务器" }), MCP_URL)}
        {row("Claude Code", INSTALL)}
        {row("REST", REST)}
      </div>
    </section>
  );
}

# Privacy: Seller Probe MCP server, REST and badge

Applies to https://probe.x402jp.com/mcp, /api/v1/check and /badge.

- No account, no key, no payment. The tools only read Seller Probe's published records.
- For each query we log one line: the host, path and HTTP method of the URL you asked about, the tool name and the time. The query string, request bodies and your IP address are not logged.
- Your IP address is held in memory only, for at most one minute, to apply the per-IP rate limit. It is not stored.
- `check_my_endpoint` sends one unpaid GET to the URL you give (https, public hosts only, at most once per host per minute) and returns the result to you. The result is not stored.
- Hosting is on Vercel, which keeps its own request logs under its own policy.

Contact: https://github.com/kato9292929/seller-probe/issues

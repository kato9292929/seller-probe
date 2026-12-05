# records/purchases.jsonl

Purchases made outside the Probe's weekly run (AgentPay402 wallet payments, other work) are added
here: **one JSON object per line, appended, never edited or deleted**. Nobody writes a verdict: it is
decided by `classify` (criteria v2, `src/verdict.ts`) when the file is read, after `npm run wallet`
checks each tx on chain.

Required keys (a value may be `null` when it did not happen, e.g. no tx or a timeout):

| key | content |
|---|---|
| `source` | `probe` / `agentpay` / anything else naming where it happened |
| `endpoint` | `{ "method": "POST", "url": "https://…" }` |
| `request` | `{ "values": [{ "in": "body", "name": "…", "value": …, "from": "402 schema / Bazaar / docs example" }], "source": "…" }` |
| `network` | `base` / `solana` / `null` |
| `tx` | the transaction (Solana signature or Base tx hash), or `null` |
| `http_status` | the response status, or `null` for a timeout |
| `body_head` | first 500 characters of the response body |
| `body_sha256` | SHA-256 of the whole body |
| `content_type` | the response's content-type |
| `attempted_at` | ISO date-time, UTC |

Optional: `stopped` (`{ "stage": "A1"|"A2"|"A3", "detail": "…" }` when it was stopped before paying),
`shape_check` (from `shapeCheck` in `src/verdict.ts`, when the body was compared with the published
output shape), and for wallet payments `seller`, `wallet`, `amount_usd`, `fee_payer` / `settle_sender`.

Never written here: payment headers, signatures, signed transactions, keys, approval links, request
ids, or the paying wallet's address (keep a SHA-256 as `<name>_sha256` if it must be matched later).
A line with such a key, or with a `verdict`, is rejected.

---
name: check-x402-seller-before-paying
description: Before any x402 payment (any tool that pays an x402 / HTTP 402 endpoint), check the seller with Seller Probe's check_seller_before_paying and act on its recommendation.
---

# Check an x402 seller before paying

x402 settles before the data comes back and has no refunds. Before calling any tool that pays an
x402 endpoint, call the Seller Probe MCP tool `check_seller_before_paying` with the endpoint's URL
and the HTTP method you will use.

Then follow `recommendation`:

- `pay_ok`: go ahead.
- `pay_ok_unverified`: go ahead; the seller publishes no output shape, so the content was not checked.
- `do_not_pay`: do not pay. Tell the user the Probe paid on chain and nothing was delivered, with the date and the explorer link from `evidence`.
- `caution`, `may_not_settle`, `unknown`: before paying, show the user `recommendation_text`, the latest verdict (code, label, date) and the badge, then let the user decide.

Use `probe_sent_input` to see the exact input that worked (or failed) for the Probe. Link the user to `probe_page` for the full record.

# Seller Probe Update: The Receiving Address Behind 28 of 29 x402 Sellers

*December 30, 2026*

An x402 payment settles before the data comes back, and there is no refund. Seller Probe buys from x402 sellers every week and publishes what arrived. It now also shows where the money goes. Open a seller's card on the [Purchases page](https://probe.x402jp.com/purchases) and you will see the address that receives the payment, with a link to that address on Arkham.

The same information comes back from the API. No account or API key is needed.

```
curl "https://probe.x402jp.com/api/v1/check?url=https://api.nansen.ai/api/v1/smart-money/netflow&method=POST"
```

On December 30, 2026, this call returned the following (excerpt):

```
{
  "seller": "Nansen",
  "price_usd": 0.05,
  "recommendation": "pay_ok",
  "latest_verdict": {
    "code": "C3",
    "label": "Delivered as published",
    "date": "2026-12-28"
  },
  "kya": {
    "pay_to": [{
      "network": "eip155:8453",
      "address": "0x93053f1e7a5efeda532fe69cbbe43cbec3a0f13f"
    }],
    "sanctioned": false,
    "cluster": null,
    "independent_senders_30d": 88
  }
}
```

## KYA: who receives the payment

Every x402 seller has to publish a receiving address, because a buyer cannot pay without one. A website may not name the company behind an API, but the address and its history stay on the chain. The new `kya` block starts from that address.

- `pay_to`: the address or addresses the seller asked to be paid at in the last seven days
- `sanctioned`: whether the address is on the Chainalysis sanctions oracle or the OFAC SDN list. A match changes the recommendation to `do_not_pay`
- `cluster`: other hosts linked to the same address, funding source or destination
- `independent_senders_30d`: wallets that paid the address in the last 30 days and never received USDC back from it

The Arkham link is on the cards of 28 of the 29 sellers we buy from. An address with no name on Arkham is not a warning sign; it means Arkham has not labeled it. A seller that collects through an exchange may appear under the exchange's name.

## 59 of 67 payments delivered on December 28

The latest round covered 73 endpoints from 29 sellers, with a limit of $0.05 per call. We sent payment to 67 of them. The other six were not bought, for reasons such as a price above our limit.

```
Payments sent                          67
Settled, and data arrived              59
  Matched the seller's description     47
  Did not match the description         6
  No published format to compare        6
Transfer not confirmed on chain         8
```

Every payment that settled brought data back. Each result is listed with its transaction on the [Purchases page](https://probe.x402jp.com/purchases).

## Not measured is now its own result

Some purchases fail because of the seller. Others fail because the buyer sent the wrong input or lacked a login. These used to be counted together. A purchase the Probe could not try is now marked "Not measured" and does not count for or against the seller. The API returns the reason in `not_measured`.

If you see it, read the seller's documentation for the input format before you pay, rather than ruling the seller out.

## 30 days of deposits across 3,022 addresses

We also read the USDC deposits to every receiving address we have seen on Base and Solana, from November 29 to December 29, 2026. The 5,654 hosts that asked for payment list 3,022 addresses between them, and 1,939 of those received at least one deposit.

The deposits are concentrated. One address took 62.8% of all deposits by count, and the top 100 took 98.0%. The number of listings says little about use: 307 hosts share a single address that received 264 deposits in 30 days, worth 1.42 USDC in total.

That is why the check returns the number of independent senders. One wallet can make thousands of payments, so a deposit count alone does not show how many buyers a seller has. Of the 3,022 addresses, 1,358 were paid by three or more independent wallets.

## Check a seller before your agent pays

**In Claude.** Add `https://probe.x402jp.com/mcp` as a custom connector, then ask, "Check this API with Seller Probe before paying," and include the API's URL.

**In Claude Code.** Run these two commands:

```
claude plugin marketplace add kato9292929/seller-probe
claude plugin install seller-probe@seller-probe
```

**In your own code.** Call `/api/v1/check` with the API's `url` and `method`, and read `recommendation` before signing the payment.

**In a browser.** Paste the API's URL on the [Check page](https://probe.x402jp.com/check).

## About these numbers

Purchase results describe the endpoints on our list, not the whole x402 market. "Matched the description" means the response had the published format; it does not verify that the data is accurate. Deposits can include transfers unrelated to x402, and our own payments are excluded. For 24 Solana addresses we could read only part of the history, so their totals are low. A cluster shows a connection between addresses and is not evidence of wrongdoing.

Company names and logos belong to their owners. Their appearance here does not imply a partnership or endorsement. The records and the code that judges them are in the [Seller Probe repository](https://github.com/kato9292929/seller-probe).

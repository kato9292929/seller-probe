# x402 Seller Probe

x402では、データが返る前に決済が終わり、返金の仕組みもない。Seller Probeは、x402のsellerから毎週、公開された使い方どおりに実際に買い、何が返ってきたかを公開する（`probe.x402jp.com`）。

- **無料の測定**（毎日）：支払わずに 402 応答を取得し、形式を検査する。全対象。
- **有料の測定**（週 1 回）：最小額で 1 コール購入し、決済と納品を検査する。ランキング上位のうち、入力なしで買える売り手すべて。
- **自社だけに当てる試験**（週 1 回）：同じ支払いヘッダの再送とキャッシュ。OSD・JIN にだけ当て、`self-check/` に別記録（スコアには入れない）。
- 結果は JSON API（`GET /scores`、`GET /scores/:host`）と公開ページで出す。
- x402 RFQ Market の買い手は、仕様 JSON の `min_probe_score` でスコアを見積もりの選定条件に使える（`kato9292929/RFQ` 側）。
- エージェントから払うなら [AgentPay402 MCP](https://github.com/kato9292929/x402-wallet-mcp)（npm `agentpay402-mcp`）が、払う前に `GET /scores/:host` を引き、直近の有料測定が「払ったのに届かない」だったホストには払わない。

## MCP server (Seller Probe as an MCP server)

- Remote MCP (streamable HTTP, no auth, read-only, free): `https://probe.x402jp.com/mcp`
- Tools: `check_seller_before_paying`, `check_my_endpoint`, `find_verified_endpoints`, `get_methodology` (resource `seller-probe://methodology`)
- Claude Code:

```
claude plugin marketplace add kato9292929/seller-probe
claude plugin install seller-probe@seller-probe
```

  or in one step (Claude Code 2.1.275+): `/plugin install seller-probe --marketplace kato9292929/seller-probe`
- REST: `GET https://probe.x402jp.com/api/v1/check?url=…&method=…&lang=en|ja|zh`
- Badge: `GET https://probe.x402jp.com/badge?url=…&method=…` (SVG)
- MCP Registry: `io.github.kato9292929/seller-probe` (server.json, published by .github/workflows/publish-mcp.yml)
- Privacy: [PRIVACY.md](PRIVACY.md)

## Seller Probe Quest（/quest、第1弾）

Seller Probe の照会を1回ごとの x402 決済（Base USDC、exact、CDP facilitator）にし、参加者のエージェントが払った回数でランキングを作る。クエストの決済は Probe の購入記録・バッジ・判定に入れない（Upstash Redis に別に記録）。

- 有料（`QUEST_PRICE_USD`、初期値 $0.005、受け取り先 `QUEST_PAY_TO`）: `GET /quest/api/verdict?url=&method=`（/api/v1/check と同じ照会＋共有カード `/quest/v/<id>`・画像 `/quest/og/<id>`）、`GET /quest/api/my-endpoint?url=`（check_my_endpoint と同じ）、`GET /quest/api/verified?network=&max_price=&query=`（find_verified_endpoints と同じ）。402 の extensions.bazaar に入力と出力の形を載せる。
- 参加: `/quest` で Sign-In with Ethereum → 参加者ごとに CDP Server Wallet の EVM アカウント（名前は参加者アドレスから）。最初の参加で運営ウォレット（CDP アカウント `quest-operator`）から `QUEST_FREE_RUNS` 回分を送る（1アドレス1回、1日の総額上限 `QUEST_FREE_DAILY_CAP_USD`）。実行は `POST /quest/api/run` → `POST /quest/api/run-step` を終わるまで（1ステップ約40秒分）。出金は EIP-3009 で運営がガスを払う。
- ポイント: 精算1件＝1ポイント（エージェントの決済は参加者へ、外部は支払元へ）。1日 `QUEST_DAILY_POINT_CAP` まで。週は月〜日（UTC）。`/quest/leaderboard`、`GET /quest/api/stats`。
- ネットワーク: 本番（VERCEL_ENV=production）は Base mainnet、それ以外は Base Sepolia（`QUEST_NETWORK` で上書き）。
- 環境変数: `CDP_API_KEY_ID`・`CDP_API_KEY_SECRET`・`CDP_WALLET_SECRET`・`QUEST_PAY_TO`・Upstash（`KV_REST_API_URL`/`KV_REST_API_TOKEN` または `UPSTASH_REDIS_REST_URL`/`_TOKEN`）。

## 構成

```
src/
  config.ts          チェーン・公式 USDC・支払い上限（コード内の定数。env では変えられない）
  catalog.ts         endpoint リポジトリのカタログ（読み取り専用、コミット固定）と代表エンドポイントの選定
  popularity.ts      直近 7 日のコール数（x402scan、取れなければ endpoint の rank.json＝1 日分で代替し明記）
  targets.ts         targets/YYYY-MM-DD.json を作る
  x402.ts            402 の解析（v1 本文 / v2 PAYMENT-REQUIRED ヘッダ）と項目検査
  probe-free.ts      §3.1 無料の測定
  probe-paid.ts      §3.2 有料の測定（not_delivered の判定を含む）
  outcome.ts         有料の測定の区分（delivered / not_delivered / request_rejected / failed）。古いログも同じ規則で読む
  verdict.ts         判定基準 v3：どこで発生した購入にも同じ区分を付ける classify（A1〜C4）と、古いログ行の読み方
  ingest.ts          records/purchases.jsonl（ほかの作業からの購入）の検査とチェーン上の送金の反映
  pay.ts             支払いクライアント（@x402/* 2.28、exact・公式 USDC・Solana/Base 本番のみ）
  budget.ts          1 コール $0.05・7 日間 $25 の強制
  chains/solana.ts   自分の署名の抽出、tx の照会、USDC 送金の照合
  chains/base.ts     EIP-3009 の nonce、receipt の照会、USDC Transfer の照合
  facilitator.ts     402 の extra からファシリテーターを判定
  self-check.ts      §3.3（自社ホストの許可リストはコードに固定）
  wallet-env.ts      鍵の読み込み（env → .keys/）と Secret 名、未設定の判定
  score.ts           §4 スコア
  rfq.ts             RFQ indexer の GET /sellers（参考値。スコアには入れない）
  cli/               npm scripts の入口（wallet-new.ts はウォレット生成）
config/
  weights.json       スコアの重み（version と history で変更履歴を残す）
  probe.json         有料の測定の対象数（`top_n: "all"`＝買える売り手すべて）
  facilitators.json  feePayer → ファシリテーター名（出典を確認できたものだけ）
log/                 全測定（YYYY-MM-DD.jsonl、追記のみ）
self-check/          §3.3 の結果（追記のみ）
targets/             日ごとの対象
data/rfq-sellers.json RFQ の売り手成績のスナップショット
docs/wallet.md       Probe 専用ウォレットの公開アドレス（npm run wallet:new が書く）
web/                 公開ページ（React + Vite + Tailwind + shadcn/ui）。ビルド先は dist/、dist/data/ はビルド時に log/ から生成（どちらもコミットしない）
```

## 対象の選び方（§2）

1. `kato9292929/endpoint` の `main` を `git ls-remote` で解決し、そのコミットの `data/endpoints_full.json.gz` を読む（`targets/*.json` の `catalog.commit` に記録）。
2. x402・USDC 建て・Solana か Base・https・パラメータのテンプレート（`{id}`）を含まない URL を抽出。
3. **無料**：ホストごとに価格が最小のエンドポイントを 1 つ。
4. **有料**：直近 7 日のコール数上位から、代表エンドポイントの価格が 1 コールの上限以下のホストを `top_n` 件 ＋ 残りから無作為に `random_n` 件（乱数の種は日付。再現可能）。`top_n: "all"` ならランキング全件（約 190 ホスト）を候補にし、次の 5 の判定を通ったものをすべて買う（判定は 8 件ずつ並行）。外したホストと理由は `paid.skipped_popular` に残す。
5. **実際に買える売り手だけで枠を埋める**：候補を上から順に見て、次のどれかに当たる売り手は理由付きで外し（`paid.screened.dropped` と `paid.skipped_popular`）、次点を繰り上げて `top_n` 件（無作為枠は `random_n` 件）にする。
   - `excluded: <category>`：`config/exclusions.json` の除外リストに載っている、またはホスト名・URL が除外の語（lottery・casino など）に当たる。**くじなどの賭博は買わない**（実際のお金で賭けをしたことになりうる＝刑法の賭博罪。当たり外れが結果そのものなので「届いたか」の判定も成り立たない）。理由は一覧に書く。有料の測定は買う直前にも同じ判定をし、targets に入っていても買わない（`skipped: "excluded: …"`）。無料の測定（支払いなしの GET）は対象のまま。
   - `no_402: …`：入力なしの GET で 402 が返らない（200・405・404・接続できない等）。
   - `not_payable: …`：402 は返るが、買う側の条件（exact・Solana/Base の公式 USDC・金額が 1 以上かつ 1 コールの上限以下）を満たす提示がない（例：金額 0）。買うときと同じ `refuseReason` で判定する。
   - `requires_input: …`：下の入力スキーマの判定に当たる。
   - `requires_input (observed): …`：前回の購入で、売り手自身のエラー応答が入力不足を示した（`src/observed.ts`）。根拠にするのは構造化された項目だけで、自由文の言い回しは照合しない。①本文の `missing` 配列（例 loyalspark：`"error_code":"missing_fields","missing":["token_address","customer_address"]`）、②入力欠落を表すエラーコード（`error_code` / `code` が `missing_parameter` など決まった値。例 agents-trust：`"code":"MISSING_PARAMETER","parameter":"url"`）、③402 の `error` 欄の「use POST」の明示（例 freeq）。外した記録（`paid.screened.dropped[].evidence`）に、根拠にしたエラーの本文・時刻・HTTP ステータス・戻す日（`until`）を残す。**観測から 4 週間（28 日）たつと候補に戻して測り直す**（売り手が仕様を直すことがあるため）。その後の購入が成立すれば、その時点で外れなくなる。
6. **入力が必要な売り手は外す**：有料の候補ごとに支払いなしの GET で 402 を取り、入力スキーマ（v2 の bazaar 拡張 `extensions.bazaar` の `schema.properties.input` / `info.input`、v1 の `accepts[].outputSchema.input`）に必須の入力があれば外す（`src/x402.ts` の `inputRequirement`）。必須とみなすのは、メソッドが GET/HEAD 以外・本文の必須項目（`body.required`）・クエリの必須項目（`queryParams.required` や `required: true` のフィールド）。外したホストは `paid.skipped_popular` と `paid.screened.requires_input` に `requires_input: <理由>` で残し、次点を繰り上げて `top_n` 件にする。URL の見た目では判定しない。スキーマを出していない売り手は対象に残す。買う直前にも同じ判定をし、必須入力があれば `skipped: "requires_input: …"`（スコアに数えない）。

**全カタログ（2026-11-02 から）**：`config/probe.json` の `catalog.rotation_groups: 4`。ランキング外でも、直近の無料の測定で払える 402（exact・公式 USDC・Solana/Base・0 < 金額 ≤ 1 コールの上限）を返したホストを有料の候補にし（`paid.catalog`）、上と同じ判定で絞る。ホスト名のハッシュで 4 群に分け、毎週 1 群（4 週で一巡）。ランキングの売り手は毎週。候補はカタログの価格の安い順。週次の実行（`PROBE_CATALOG=1`）だけがカタログを候補にし、毎日の選定はランキングだけを見る。初回は `PROBE_ROTATION=all` で全群を買った。購入は 6 件ずつ並行（`PROBE_PAID_CONCURRENCY`）、直近 20 時間に買ったホストは買い直さない。入金のあとに、残高不足で後回しになったホストだけを買うときは `PROBE_RETRY_DEFERRED=1 npm run probe:paid`（直近 8 日で最後の購入が deferred だったホストを、そのとき記録した URL で買う）。

`config/probe.json` は 2026-10-28 から `phase: "all_buyable", top_n: "all", random_n: 0`（ランキング上位で買える売り手すべて、ランダム枠なし）。それまでは `top_n: 10, random_n: 0`。

**残高による後回し**：有料の測定は開始時に各チェーンの USDC 残高を読み（`src/balance.ts`）、順位の高い順に払う。そのチェーンで残りが足りない売り手は買わずに `skipped: "deferred: balance: …"` と記録する（スコアに数えない。翌週以降に回る）。残高が読めなかったチェーンはこの判定をしない（1 コールと 7 日の上限は常に効く）。

## 厳選エンドポイントを使い方どおりに買う（2026-11-08 から）

有料の測定は、カタログ全体を入力なしの GET で買う方式をやめ、**実際に使われているエンドポイントを選び、売り手が公開している呼び方どおりに 1 回買う**方式に切り替えた。上の「対象の選び方」の有料部分（`top_n`・全カタログ・ローテーション）は 2026-11-07 までの記録の読み方として残している。無料の測定は毎日全ホストで続ける。

**選び方**（`npm run curate` → `targets/curated.json`。毎月 1 日に `curate-monthly.yml` で選び直す。`src/curated/curate.ts`）

- 候補：x402 Endpoint（endpoint.x402jp.com）の Most-called 上位 50・自社ドメインの 13 社・その他 16 社に載った運営者。エンドポイント単位の呼び出し数・支払い人数と呼び方の定義は CDP Bazaar（facilitator の discovery）、運営者の payTo と buyer 数は x402scan から。
- 除外（理由をすべて `excluded` に残す）：buyer が 1／買い手の address が payTo と同じ（Base の USDC 送金ログで 7 日分を確認。Solana は未確認と記録）／名前・説明に test・demo・example／報酬キャンペーン・転売のみ（説明の語、または 1 つの payTo が 10 ホスト以上にまたがり buyer が 5 以下）／除外リスト（くじ・賭博）／テンプレート URL。
- 公式サイト x402jp.com の事業者一覧（「x402 Endpoint」欄）に **1P** として載っている事業者は、x402 の取引件数に関係なく必ず入れる。一覧は選び直しのたびに x402jp.com のページから読み、ホストは同じ元データ（kato9292929/endpoint の `data/services.json`）から引く（ページが読めないときは services.json の先頭 10 件のうち 1P）。1 事業者あたり 0 より大きく $0.05 以下のエンドポイントを呼び出し数の多い順に最大 2 本、無ければ 1 本だけ（買うと A2 価格超過）。この分の枠を先に確保し、残りを下の規則で埋める。3P は入れない。
- 1 運営者あたり最大 3 件（x402scan が同じ payTo でまとめるホストは 1 運営者）。0 より大きく 1 コールの上限（$0.05。2026-12-01 までは $0.01）以下の価格のエンドポイントを、Bazaar の 30 日呼び出し数の多い順に選ぶ（安い順は優先しない）。全体で 80 件を超えたら運営者の tx 数の多い順に 80 件。各件に「選んだ理由」（出どころ・tx 数・buyer 数）を残す。

売り物ではない URL（口座情報・利用履歴、`/health` などの動作確認、API の入口だけの URL）と、前払いの残高でしか使えない seller（`config/seller-usage.json` の `prepaid_only`）は入れない。個人の情報を返すもの（人物・連絡先の検索、個人のプロフィール）も入れない（応答の先頭を `log/` とサイトで公開しているため。`src/curated/curate.ts` の `personalData`）。価格が載っていないものは、支払いなしの要求に 402 で価格が返ったときだけ入れる。どのカタログにも載っていない売り物は、公式ドキュメントで確かめて `products` に書く。

**公式ドキュメントで確かめた呼び方**（`config/seller-usage.json` の `inputs`・`headers`）：下の定義より先に使う。1 件ずつ、見たページ（`source_url`）と確かめた日（`checked`）を書く。402 の本文に見積もり番号（`context.quote_id`）があれば `X-Quote-ID` に付けて支払い、記録に `quote_id_sent` を残す。402 に支払い方が複数あるとき（前払い $10 と都度払い $0.001 など）は、上限内の都度払いを選ぶ。

**要求の組み立て**（`src/curated/request.ts`）：① 402 の定義（v2 `extensions.bazaar`、v1 `accepts[].outputSchema.input`）→ ② x402 Endpoint `/api/endpoints/:id` → ③ Bazaar → ④ 売り手の OpenAPI・llms.txt・PAY.md の順に探し、最初に見つかったものを使う。値は定義の例、無ければ型の代表値（AAPL・Tokyo・USDC のコントラクトなど）を使い、何を使ったかを `request.values` に残す。冪等キー・nonce は毎回新しく作る。どこにも無ければ払わない（「使い方が公開されていない」）。

**買う前の確認と購入**（`src/curated/buy.ts`、`npm run probe:curated`、毎週月曜）：同じ要求を支払いなしで送り、402 が返ったときだけ払う（400 などなら払わない）。上限・署名・試行の記録・送金の照合は従来の有料の測定と同じ（`src/probe-paid.ts`）。同じホストへの購入は並行しない。

**判定（判定基準 v3、2026-12-27 から）**（`src/verdict.ts` の `classify`）：どこで発生した購入でも同じ 1 つの関数で、観測できる事実だけから区分を決める。人が区分を書くことはない。上から当てはまったところで確定する。

| 段階 | 根拠 | 区分 |
|---|---|---|
| A 決済の前に止めた | 使い方（入力の形）が公開されていない／402 の金額が上限を超える／対応していない方式・ネットワーク | A1 使い方の公開なし／A2 価格超過／A3 方式・ネットワーク非対応 |
| 未測定 | 決済を付けて送る前に 402 以外（200・400・401・404・5xx）が返った、または応答がない。支払いを一度も送っていないので、seller の結果に数えない | （区分なし） |
| B 支払いを送ったが、代金が動いていない（チェーン上で送金が確定していない） | 応答が 4xx（402 以外）／402 が返り続けた／5xx・時間切れ／2xx | B1 送金なし・断られた／B2 送金なし・決済を受け付けない／B3 送金なし・seller側の障害／B4 送金なし・届いた |
| C 代金が動いた（チェーン上で送金が確定している） | 2xx 以外・時間切れ・本文が空の 2xx／2xx で公開された出力の形に合わない／合う／形が公開されていない | C1 払ったが届かない／C2 届いた・説明と違う／C3 届いた・説明どおり／C4 届いた・形は確認できない |

- 代金が動いたかはチェーンだけで決める（Base は EIP-3009 の `authorizationState` か tx の receipt、Solana は署名した取引の確定）。応答のヘッダーや本文は根拠にしない。
- B1・B2 では、Probe の入力と seller のどちらに原因があるかを判定しない（v1 の「入力が合わない」「入力不足」は廃止）。送った入力の出どころと応答の本文（先頭 500 文字）を記録に残す。
- C2・C3 で照らし合わせるのは、seller が公開した出力の形（Bazaar・402 の output のスキーマか応答例）だけ：必須の項目・型・content-type。送った値が出力に含まれるかは、公開されたスキーマがその項目を必須にしている場合だけ見る。鮮度・説明文から推した種類・「誤りに見える」本文などは見ない。本文はその場で照らし合わせ、本文そのものは残さない（先頭 500 文字・SHA-256・キーと型の骨組みを残す）。
- B4（送金なしで 2xx が届いた）は表に無い組み合わせのため足した区分。
- 事業者のバッジは直近 3 回の購入から機械的に出す：未測定の回は数えない。各回は、その回に支払いを送ったエンドポイントの区分がそろえばその区分、届いたものと届かなかったものがあれば「一部届いた」（件数つき）、全部届いて区分が違えば「届いた・結果は混在」、C1 があれば C1。3 回のうち 2 回以上そろった区分を出し、そろわなければ「結果が週ごとに変わる」。3 回に満たなければ直近 1 回の区分に「記録 N 回」を付ける。
- 基準を変えたら版を上げ（`src/verdict.ts` の `CRITERIA_VERSION`、`config/criteria-versions.json`）、全履歴を読み直しで判定し直す（`log/` は書き換えない）。週ごとの比較は同じ版どうしだけ。公開済みの記事の数字は書き換えず、どの版の数字かを `config/published-figures.json` に残す。古い行（v1 の確認結果を持つ行）は、その中の v2 の事実（スキーマの必須項目と型・JSON の型・空の本文）だけを読む。どの出力スキーマが入力の返却を必須にしているかは `targets/output-shapes.json`（過去のすべての選定から作成）で引く。

**個人の情報**（`src/personal.ts`）：返ってきた本文の全体に、LinkedIn の個人ページ、メールアドレス、電話番号のどれかが含まれていれば、本文の先頭（`body_head`）を `log/` に書かず「個人情報を含むため記録しない」と残す。エラー文は該当部分だけを消す。判定・金額・tx・ハッシュは残す。公開するときにも同じ検査をする。`log/` は書き換えない決まりだが、2026-12-07 と 2026-12-14 の StableEnrich `exa/search` の 2 行だけは例外として、2026-12-27 に本文を消した（人物の検索結果に個人の名前と LinkedIn の URL があったため。行の `body_head_removed` に日付と理由）。

**公開**（`dist/data/curated.json`、ページの「使い方どおりに買った結果」）：区分の定義表、週ごとの件数（同じ版で判定し直したもの）、購入ごとの要求（メソッド・URL・パラメータ。支払いヘッダ・署名は載せない）・ステータス・本文の SHA-256・tx・出力の形の照合、選び方と除外の件数。全購入の判定（v2 と、比較用の v1）は `dist/data/verdicts.json`。2026-11-07 までの「払ったのに届かない」は、ログを書き換えずに読む時に同じ判定へ読み直して載せる。自社の JIN・OSD は別の欄。

**ほかの作業からの購入**（`records/purchases.jsonl`、書き方は `records/README.md`）：AgentPay402 のウォレット決済など、Probe の週次の購入以外で発生した購入は、決まった形の行を 1 行足すだけにする。`npm run wallet` が各 tx をチェーンで確かめてから `classify` で区分を決める（`targets/ingested.json` → `/data/ingested.json`）。区分を書いた行・支払いヘッダや署名・払った側のアドレスを含む行は受け付けない。

## ウォレットで払う場合（2026-11-26 から）

厳選購入の記録は Probe 自身の鍵による支払い。これとは別に、運営者が AgentPay402 の承認ページで人の操作するウォレット（Phantom・Rabby）から署名して払った支払いを、Probe と同じ判定基準 v2 で判定し、**送金がチェーン上で確定してデータが届いたもの（C3・C4）だけ**をトップのカードの下に出す（`src/curated/wallet.ts`、`npm run wallet` → `/data/wallet-payments.json`）。

- 記録は `records/purchases.jsonl`（`source: "agentpay"`）。2026-11-24〜26 の 8 件は応答の本文を残していないため C4。それより前に `config/wallet-payments.json` に書いた失敗の記録は、ステータスが残っていないため取り込まず、メモとして残す。
- `npm run wallet` が各 tx の確定を RPC で確かめ（Solana は finalized、Base は receipt が成功でブロックが finalized 以下）、その結果で区分を決める。毎週月曜の購入の前にも回る（`paid-weekly.yml`）。
- facilitator の表記：Solana は、その facilitator 自身の `/supported` で feePayer を確かめたもの（今は PayAI）だけ名前を出し、それ以外は feePayer の短縮表記（`config/facilitators.json` の `public_names`）。Base は 402 に facilitator を示す欄がないため、settle の取引の送信元を短縮表記で出し、名前は付けない。
- Base のアカウントの状態は、支払いのブロック時点の `eth_getCode` で判定する（コードなし＝委任なし）。
- 払った側のアドレス・署名済みの取引本体・支払いヘッダ・承認リンク・request id は記録にも表示にも出さない。tx へのリンクだけを出す。

## 測定項目（§3）

無料（`kind: "free"`）：`reachable`（10 秒）、`status_402`、`spec_version`（v1/v2）、`fields_valid`（scheme・network・asset・payTo・金額・resource）、`asset_known`（公式 USDC）、`payto_stable`（同じホスト・チェーンの前回と比較。初回は null）、`latency_402_ms`。
GET が 405 のときだけ空の JSON 本文で POST して 402 を取る（`method` に記録）。

有料（`kind: "paid"`）：`settle_ok`（PAYMENT-RESPONSE / X-PAYMENT-RESPONSE の success）、`onchain_ok`（tx を照会し、402 の金額・payTo と USDC の移動が一致）、`delivered`（200 と空でない本文）、`not_delivered`、`latency_paid_ms`、`cache_header`（`Cache-Control: no-store`、記録のみ）、`facilitator`、`tx`。

`not_delivered` は RFQ の買い手と同じ方式：

1. 支払い付きリクエストを送る**前に**、自分の署名を `paid_attempt` としてログに書く（Solana は送金 tx 内の自分の署名、Base は EIP-3009 の nonce と署名）。
2. 200 以外が返ったら、その署名を含む tx をチェーンで探す（Solana：自分のアドレスに触れた直近 tx の署名一覧を照合、Base：USDC の `AuthorizationUsed(自分, nonce)` イベント）。
3. 見つかった tx が 402 の提示どおりの送金なら `not_delivered: true`（RFQ の理由コード 5 と同じ）。

**tx 署名の記録**：署名した支払いはすべて、送信前の `paid_attempt` と結果の `paid` の両方に自分の署名（`payer_signature`、Base は `authorization_nonce` と署名の SHA-256 `authorization_signature_sha256`）を持つ。Base の署名そのものはログに書かない（署名済み authorization は誰でも `transferWithAuthorization` で実行できるため）。チェーン上の tx が判明したもの（settle 応答、または上の検索で発見）は `tx` にその署名／ハッシュと出所（`tx_source`）を入れる。送金が着地しなかった場合だけ `tx: null` になり、そのときも自分の署名は残る。

**payment-identifier 拡張**：402 が `extensions["payment-identifier"]` を宣言していれば、支払いに新しい識別子（`@x402/extensions` の `appendPaymentIdentifierToExtensions`）を付ける。識別子は冪等キーで秘密ではないので、`payer_key.payment_identifier` として記録する（2026-10-26 の geekvault は宣言で `required: true` とし、付けていない支払いを 402 `payment_identifier_required` で断っていた）。

**失敗時の記録**：有料の測定で 200 以外が返ったら、`http_status`、402 なら応答の `error` 欄（v2 は PAYMENT-REQUIRED の文書、v1 は本文の JSON。`x402_error`）、本文の先頭 300 文字（`error_body`、空白は詰める）を残す。無料の測定でも 402 以外が返ったら `error_body` を残す。応答ヘッダは `Cache-Control` 以外記録しない（Authorization 系は書かない）。

**有料の測定の判定**（`src/outcome.ts` の `classifyPaid`、各行に `outcome` として記録）：

| 区分 | 条件 | 集計での扱い |
|---|---|---|
| `delivered` | 送金成立（`tx` あり）かつ 200 と空でない本文 | 成功 |
| `not_delivered` | 送金成立かつ 200 以外（または空の本文） | 失敗 |
| `request_rejected` | 送金なし（`tx` なし）で 4xx または 402 | **失敗に数えない**。納品の成否の分母にも分子にも入れず、件数（`n_rejected`）と直近の理由（`last_rejection`）だけを出す |
| `delivered_unsettled` | 送金なし（決済ヘッダもチェーン上の送金もない）で 200 と空でない本文 | **失敗に数えない**。代金を取らずに渡したもの。件数（`n_unsettled`）だけを出す |
| `failed` | 送金なしでそれ以外（5xx・タイムアウト・空の 200） | 失敗（従来どおり） |

**決済の応答ヘッダが無いとき**：200 が返っても PAYMENT-RESPONSE / X-PAYMENT-RESPONSE が無ければ、送信前に記録した自分の署名（Base は nonce）でチェーンを探す。見つかれば `tx`（`tx_source: "onchain_search"`）が入り `delivered` になる。ヘッダの欠落は売り手の不備なので `settle_ok: false` として減点に残す（2026-10-26 の glim.sh：決済して 2KB を返したがヘッダが無かった）。

**後から見つけた支払いの照合**（`npm run reconcile`、`src/cli/reconcile.ts`）：`tx` の無い有料の行について、自分の署名・nonce でチェーンを探し、見つかれば `kind: "paid_reconciled"`（元の行の `payer_key_value`、`tx`、`onchain_ok`）を**追記**する。元の行は書き換えない。集計と公開用の履歴は、照合の行を元の行に重ねて読む（`applyReconciliations`）。見つからなかった行はそのまま（送金なしが確定）。

**2026-10-19 分の読み替え**：10/19 の行は `outcome` を記録する前のもの。ログは書き換えず、集計（`src/score.ts`）と公開用の履歴（`src/cli/score.ts`）で、上の条件をそのまま当てはめて読み替える。`tx` が null で `http_status` が 400〜499（402 を含む）の行は `request_rejected`、`tx` があって 200 以外の行（x402.sniperx.fun の 400）は `not_delivered` のまま。10/19 の行には `x402_error` / `error_body` が無いので、理由は「未記録」と表示する。

**EIP-712 の補完**：Base の 402 が公式 USDC を指しているのに `extra` に `name`・`version` が無いときだけ、公式 USDC の値（`USD Coin`・`2`。チェーン上の `name()`・`version()`）で補って署名し、行に `eip712_filled: true` を残す（`src/pay.ts` の `eip712Fill`）。公式 USDC 以外は補わない（買わない）。

**Delivery Receipt**（`kato9292929/delivery-receipt`、検証は npm の `@x402jp/delivery-receipt-verify`）：

- 無料：402 を返したホストと、カタログで価格の付いたエンドポイントが 2xx を返したホスト（カタログがサイトのトップを載せている場合）に `/.well-known/x402-receipt.json` を引き、鍵が 1 本以上あれば `receipt_advertised: true`（無い・不正は false、届かないは null）。
- 有料：200 に `X-Delivery-Receipt` があれば、署名・本文のハッシュ・`payment_id`（Solana は tx、Base は nonce）を検証して `receipt_ok`（理由は `receipt_reason`）。レシートの無い売り手は null で、**減点しない**（スコアの項目に入れていない）。
- 公開ページと `/scores` に `receipt: { advertised, ok, reason }`。対応している売り手には「Receipt」の表示。
- 自社試験：`receipt_advertised` の売り手（自社の OSD・JIN）には「同じ支払いヘッダの再送が拒否されるか」の代わりに、「同じ支払いヘッダ＋`X-Payment-Refetch` で、課金なし（PAYMENT-RESPONSE なし）に同じ本文と検証の通るレシートが返るか」を当てる（`refetch`）。

有料で買うのは GET で 402 を返す、`exact`・公式 USDC・Solana/Base 本番の提示だけです（Base は EIP-3009 のみ、Permit2 は買わない）。買わなかった理由は `skipped` に残し、スコアには数えません。

## スコア（§4）

`config/weights.json` の重みで、直近 30 日の測定から項目ごとの合格率を出し、

```
score = 100 × Σ(重み × 合格率) ÷ Σ(重み)    （観測のない項目は除く）
```

- 前段の失敗は後段も不合格（応答なし → 402 なし → 形式・asset も不合格）。
- `payto_stable` は比較できたときだけ、`latency_paid` は納品できた回だけ数える。
- 応答時間は 1000 ms 以下を 1、10000 ms 以上を 0 として線形に換算。
- `not_delivered` は `1 − 発生率`。
- 2026-12-23 以降の毎日の計測で、Probe 側の名前解決の詰まりによって出たタイムアウト（`dns_ms` のない行）は数えない（`src/probe-fault.ts`。`log/` は書き換えない）。
- 有料の測定がないホストは無料の項目だけで計算し、`coverage: "free_only"`。`request_rejected` しかないホストもここに入る。
- `request_rejected` の行は有料の項目（settle_ok・onchain_ok・delivered・not_delivered・latency_paid）のどれにも入れない。

重みを変えるときは `version` を上げ、`history` に 1 行足す（Git の履歴と合わせて変更履歴になる）。式と重みは公開ページにそのまま表示される。

## 支払いの上限（§5）

`src/config.ts` の `LIMITS`（1 コール 50000 = $0.05〔2026-12-01 までは 10000 = $0.01〕、7 日間 25000000 = $25。2026-11-01 までは $5）。`src/budget.ts` が**署名する前**に検査し、超える購入は止めて `skipped: "budget: …"` を記録する。
使った額は `log/` と `self-check/` の `*_attempt` レコード（送信前に書く）を直近 7 日分足して求めるので、決済されなかった試行も使ったものとして数える（安全側）。
支払いライブラリ側にも `$0.05` の上限を重ねている。

**1 コール $0.05 の上限を強制している箇所**（行番号はテスト `test/readme-refs.test.ts` が実ファイルと照合する。コードを動かして行がずれると `npm test` が落ちる）：

| 順 | ファイル:行 | 内容 |
|---|---|---|
| 定義 | `src/config.ts:40` | `perCall: 50_000n`（USDC 6 桁で $0.05）。env や設定ファイルからは変えられない |
| 1 | `src/pay.ts:56` | `refuseReason`：402 の金額が `LIMITS.perCall` を超える提示は買わない（`src/probe-paid.ts:140` で呼ぶ） |
| 2 | `src/budget.ts:41` | `assertWithinBudget`：同じ上限を再検査し、7 日間 $25（`src/budget.ts:42`、定義は `src/config.ts:42`）も見る。署名の前に `src/probe-paid.ts:154` で呼ぶ。並行して買うときは、上限の検査・署名・試行の記録を 1 件ずつ順に行う（`SpendTracker`）ので、同時に上限を越えることはない |
| 3 | `src/pay.ts:24` | 支払いライブラリ（`@x402/core`）の `spendControls.maxAmountPerPayment: "$0.05"`。上の 2 つを抜けても署名しない二重の柵 |

署名は 1・2 を通った後の `src/probe-paid.ts:166`（`signFor`）でだけ行う。対象選定時のカタログ価格の上限（`src/config.ts:44` の `catalogMaxPriceUsd`）は対象を絞るためのもので、支払いの強制ではない。

## payTo の KYA（2026-12-24 から）

`npm run kya` が、毎日の無料の測定で集めた payTo（Base `eip155:8453` と Solana。誰のものでもない `0x000…000` は除く）について、次の順に調べて `kya/` に新しいファイルとして書く（`log/` は書き換えない）。

1. `kya/payto-index.json`：直近 7 日の 402 に出た payTo をホストごとにまとめた一覧。
2. `kya/deposits-YYYY-MM-DD.json`：直近 30 日の USDC の入金（件数・金額・送り手の数・payTo から USDC を受け取ったことのない送り手の数）。Base は USDC コントラクトの `eth_getLogs`、Solana は USDC トークン口座の残高の増減（1 payTo 60 件まで、超えたら `truncated`。実際の入金は数えた分より多いので、Arkham の照会では入金額にかかわらず、週次購入の payTo の次に置く）。送り手のアドレスは数だけを持ち、資金元と送り先はハッシュ（`h-…`）でだけ残す。
3. `kya/sanctions-YYYY-MM-DD.json`：Base の payTo は Chainalysis の制裁オラクル（Ethereum mainnet の `0x40C57923924B5c5c5455c48D93317139ADDaC8fb`、`isSanctioned`）と OFAC の SDN リスト、Solana の payTo は SDN リストと照合する。鍵は要らない。
4. `kya/arkham-YYYY-MM-DD.json`：直近の週次購入で 402 に出た payTo を先に、続けて入金のある payTo を入金額の多い順に、Arkham の x402 API（`POST https://api.arkm.com/x402/intelligence/address`、1 件 $0.20）で照会する。**1 回目は合計 $20、それ以降は 1 回 $5 まで**、同じ payTo は 90 日たってから照会し直す。次の週次購入の分として、Base のウォレットに 4 USDC を残す。結果は 1 件ごとに保存し、同じ日に 2 回動いたら追記する。送る前に試行を `kya/arkham-attempts.jsonl` に書き、その額は上の 7 日間 $25 にも数える。失敗したときは HTTP の状態と本文の先頭 300 字も残す。1 件 $0.20 なので、1 コール $0.05 の上限（売り手からの購入用）とは別の上限にしている。402 の提示が $0.20 でなければ署名しない。名前を出すのは Arkham が付けた事業者のラベルだけで、個人のラベルは出さない。
5. `kya/clusters-YYYY-MM-DD.json`：同じ payTo・複数の payTo を出すホスト・同じ資金元・同じ送り先でつながるホストのまとまり。つながりを示す地図で、不正の証拠ではない。10 を超える payTo とつながるウォレット（取引所や決済の中継とみられるもの）はつながりに使わない。

`/api/v1/check` と MCP の `check_seller_before_paying` は、結果を `kya`（`pay_to`・`operator`・`sanctioned`・`cluster`・`independent_senders_30d`・`checked_at`）として返す。`sanctioned: true` のときだけ推奨を `do_not_pay` にし、ほかの項目は参考情報。週次購入が終わると、成功・失敗に関係なく `kya-weekly` で動く（手動の dry-run のあとは動かない）。Arkham の照会は実際の購入を有効にしているとき（`PROBE_PAID_ENABLED`）だけ行う。

## 実行

```bash
npm ci
npm test                    # 単体テスト（ネットワーク不要）
npm run wallet:new          # Probe 専用ウォレットを作る（下の「ウォレット」）
npm run targets             # targets/YYYY-MM-DD.json
npm run probe:free          # 無料の測定 → log/
npm run probe:dry-run       # 有料の測定の確認モード：402・上限判定・署名まで。送信しない → log/（dry_run: true）
npm run probe:paid          # 有料の測定（本番の支払い）→ log/
npm run self-check          # 自社の OSD / JIN だけ → self-check/
npm run score               # dist/data/ を生成（log/ → scores.json と hosts/*.json）
npm run dev                 # 公開ページの開発サーバー（先に npm run score。/scores は dist/data から返す）
npm run build               # 公開ページのビルド（vite build → score）。Vercel もこれを実行
```

鍵は環境変数（`.env` または Actions の Secrets）から読み、無ければ `npm run wallet:new` が書いた `.keys/` から読む。

## ウォレット（Probe 専用）

```bash
npm run wallet:new
```

- Solana と Base の鍵を新規に作り、`.keys/probe-solana.json`（solana-keygen と同じ 64 バイトの JSON 配列）と `.keys/probe-base.key`（0x hex）に書く（権限 600、`.keys/` は .gitignore 済み）。既にあれば上書きせずに止まる。
- 公開アドレスだけを `docs/wallet.md` に書く。こちらはコミットしてよい。
- 最後に「Secret 名 → 貼り付ける値」を表示する（Solana は base58、Base は 0x hex）。名前は下の Secrets 一覧と同じ。
- Autonomous Agent の鍵・ウォレットは使わない（AA の購入記録と混ぜないため）。

**入金の目安**（2026-11-02 からの全カタログ購入で、1 週あたり Base 約 $3・Solana 約 $0.2。7 日上限は $25）：

| チェーン | USDC | ガス代 |
|---|---|---|
| Solana | $5 | SOL 少額（例 0.01 SOL。手数料は通常ファシリテーターが払うので予備） |
| Base | $10 | ETH 少額（例 0.0005 ETH。EIP-3009 なので通常は不要、予備） |

## 本番前の確認（--dry-run）

`npm run probe:dry-run`（= `probe:paid --dry-run`）は、402 の取得 → 提示額の上限判定 → 署名までを行い、**送信しない**。結果は `log/` に `kind: "paid"`, `dry_run: true` で残る。

| 記録する | 記録しない |
|---|---|
| host / url / network / 提示額（`amount`）/ payTo | 支払いヘッダ（`PAYMENT-SIGNATURE` / `X-PAYMENT`）本体 |
| 上限判定の結果 `cap_check: {pass, reason}` | 署名済みの authorization / tx |
| Solana：`payer_signature` | Base の署名そのもの |
| Base：`authorization_nonce` と署名の SHA-256（`authorization_signature_sha256`） | |

署名済みのものを書かないのは、Base の署名済み authorization は誰でも `transferWithAuthorization` で実行でき、Solana の署名済み tx も blockhash が有効な間は送信できるため。

`dry_run: true` の行は、スコア（`src/score.ts` の 30 日窓）と使用額（`src/budget.ts` の 7 日集計）の両方で読み飛ばす。dry-run は `paid_attempt` も書かない（`test/dry-run.test.ts`）。

## 定期実行（GitHub Actions）

| workflow | 時刻（UTC） | 手動起動 | 内容 |
|---|---|---|---|
| `free-daily.yml` | 毎日 03:17 | ○ | targets → 無料の測定 → RFQ スナップショット → `log/` `targets/` `data/` を main にコミット |
| `paid-weekly.yml` | 月曜 04:41 | ○（`dry_run` 入力、既定 true） | 厳選エンドポイントの購入（`npm run probe:curated`）→ `log/` を main にコミット |
| `kya-weekly.yml` | paid-weekly が終わるたび（失敗も含む。手動の dry-run を除く） | ○（`scope` 入力、既定は Arkham の照会だけ） | payTo の KYA（`npm run kya`、Arkham の照会は有料）→ `kya/` を main にコミット |
| `curate-monthly.yml` | 毎月 1 日 02:23 | ○ | 選び直し（`npm run curate`、支払いなし）→ `targets/curated.json` を main にコミット |
| `self-check-weekly.yml` | 月曜 05:53 | ○ | 自社への再送・キャッシュ試験 → `self-check/` を main にコミット |
| `auto-check.yml` | free-daily・paid-weekly・kya-weekly が終わるたび（失敗・打ち切りも含む） | ○ | 記録の点検（下の「自動点検」、支払いなし）→ `status/anomalies.json` を main にコミット、GitHub Issue |

- `auto-check.yml` 以外の 5 つは `permissions: contents: write`、`concurrency: probe-data`（直列）、checkout は `ref: main`。
- **本番の支払いのスイッチ**：リポジトリ変数 `PROBE_PAID_ENABLED` が `true` のときだけ paid-probe は実際に支払い、self-check も動く。それまでは paid-probe は定期実行でも dry-run になり、self-check は「paid runs not enabled」と記録して終わる。dry-run の結果を確認してから `true` にする。
- **Secrets が無いとき**：paid-probe と self-check はエラーで落とさず、`kind: "run_skipped"`, `reason: "secrets not configured (未設定)"`, `missing: [...]` を記録して正常終了する（片方のチェーンだけ設定されていれば、そのチェーンだけ測る）。

### 自動点検

`npm run auto-check`（`src/auto-check.ts`）が `log/` と `kya/` を読み、次に当たるものを `status/anomalies.json` に書き、GitHub Issue（ラベル `auto-check`）で知らせる。

| 種類 | 条件 |
|---|---|
| `free_missing` | 毎日の計測の記録がない日がある（失敗・打ち切り・起動しなかった日） |
| `free_402_drop` | 毎日の計測で、402 を返したホストが直近 7 回の中央値より 20% 以上少ない。中央値には、異常と判定した日を入れない |
| `free_timeouts` | 毎日の計測で、タイムアウトが全体の 10% を超えた |
| `paid_missing` | 週次購入が予定日（月曜）に記録を残さなかった。その後の購入が記録されると消える |
| `arkham_missing` | 直近の予定日（週次購入と同じ月曜）以降に Arkham の照会の記録がない |
| `paid_refused_twice` | 続けて 2 回の週次購入で、同じ URL が同じ理由で決済の前に断られた。上限超えや入力不明で Probe が送らなかったものは入れない |

Issue と `status/anomalies.json` には件数と日付だけを書き、seller の名前と URL は出さない。断られた URL は、手元で `npm run auto-check -- --urls` を実行すると出る。

開いている Issue は種類ごとに 1 つ。続いている間は本文を書き換え、出なくなったら閉じる。`status/anomalies.json` は中身が変わったときだけ書く。

### Secrets と Variables

GitHub → Settings → Secrets and variables → Actions。

| 種類 | 名前 | 値 | どこで作るか | 必須 |
|---|---|---|---|---|
| Secret | `PROBE_SOLANA_SECRET_KEY` | base58 の 64 バイト秘密鍵 | `npm run wallet:new` の表示 | paid / self-check（Solana） |
| Secret | `PROBE_EVM_PRIVATE_KEY` | 0x で始まる 32 バイト秘密鍵 | `npm run wallet:new` の表示 | paid / self-check（Base） |
| Secret | `SOLANA_RPC_URL` | Solana mainnet の RPC URL | RPC 事業者（Helius など） | 任意（無ければ公開 RPC。`getSignaturesForAddress` の制限が厳しいので推奨） |
| Secret | `BASE_RPC_URL` | Base mainnet の RPC URL | RPC 事業者（Alchemy など） | 任意（無ければ `mainnet.base.org`。`eth_getLogs` の範囲制限があるので推奨） |
| Variable | `PROBE_PAID_ENABLED` | `true` | 手で設定 | dry-run 確認後に設定 |
| Variable | `JIN_PAID_URL` | 既定 `https://jin.x402jp.com/api/jin/series` | — | 任意 |
| Variable | `OSD_PAID_URL` | 既定 `https://osd.x402jp.com/api/alpha/portfolio/current` | — | 任意 |
| Variable | `RFQ_INDEXER_URL` | 公開されている RFQ indexer の URL | — | 任意（未設定なら RFQ 参考値の列が空） |

自社ホストの許可リストは `src/self-check.ts` の `SELF_HOSTS`（`jin.x402jp.com`、`osd.x402jp.com`）。それ以外のホストに再送・キャッシュ試験は当たらない（テストあり）。

### 初回の手順（順番が大事）

1. 既定ブランチを `main` にする（GitHub → Settings → General → Default branch）。schedule トリガーは既定ブランチのワークフローで動く。
2. `npm run wallet:new` → 表示された 2 つの値を Secrets に登録 → 入金（上の目安）→ `docs/wallet.md` をコミット。
3. **free-probe を手動実行して 1 回通す。** paid-probe は free-probe が作る `targets/YYYY-MM-DD.json` を読むので、これがないと `no targets` で止まる。
4. **paid-probe を `dry_run: true` で手動実行**し、上位 10 ホストの提示額・`cap_check`・署名を `log/` で確認する（Actions のログにも 1 ホスト 1 行で出る）。
5. 問題なければ変数 `PROBE_PAID_ENABLED=true` を設定。以後、月曜の定期実行で本番の支払いと self-check が動く。
6. 初週の結果を確認してから `config/probe.json` を `phase: "full", top_n: 50, random_n: 20` に変える（§5）。

## デプロイ（Vercel + XServer DNS）

`vercel.json`：

```json
{
  "buildCommand": "npm run build",
  "outputDirectory": "dist",
  "rewrites": [
    { "source": "/scores", "destination": "/data/scores.json" },
    { "source": "/scores/:host", "destination": "/data/hosts/:host.json" }
  ]
}
```

（実ファイルには CORS 許可と 5 分キャッシュのヘッダ設定もある）

1. Vercel で本リポジトリを Import（Framework Preset: Other）。Production Branch は `main`。
2. 必要なら Vercel の Environment Variables に `RFQ_INDEXER_URL`。
3. Vercel の Domains に `probe.x402jp.com` を追加。
4. XServer の DNS レコード設定で、ホスト名 `probe`、種別 `CNAME`、内容 `cname.vercel-dns.com.` を追加。

**更新の仕組み**：ページのデータはコミットしない。`main` への push（定期実行のコミットを含む）が Vercel の再ビルドの引き金になり、ビルド時に `npm run build` が、`web/` の公開ページを `dist/` にビルドしたあと、`src/cli/score.ts` で `log/` から `dist/data/scores.json` と `dist/data/hosts/*.json` を作る。つまり毎日の free-probe のコミットで 1 日 1 回スコアが更新される。

測定データが 0 件でもビルドは通り、`GET /scores` は `{"hosts":0,"scores":[]}` を返し、公開ページは「まだ測定データがありません」と表示する。未測定のホストの `GET /scores/:host` は 404。

## API

```
GET /scores
  { generated_at, window_days, weights_version, hosts, rfq: {status, fetched_at, used_in_score: false},
    scores: [{ host, score, coverage, n_free, n_paid, n_rejected, n_unsettled, last_free_at, last_paid_at, latest: {...},
               buyable_without_input, last_paid: { outcome } | null, rfq }] }

GET /scores/:host     （ホストは小文字・ポートなし・先頭の www. を除いたもの）
  { host, score, coverage, items: { reachable: {value, n, weight}, ... }, latest, rfq,
    buyable_without_input, requires_input_reason, last_paid, history: [直近 60 件] }
```

買い手が払う前に引く項目：

- `buyable_without_input`：直近の選定で、入力なしの GET で買えると判定したか。`true`＝有料の対象に選んだ。`false`＝外した（入力が必要・認証が必要・402 を返さない・払える提示なし）。`null`＝判定していない（ランキング外・価格超過・除外）。
- `requires_input_reason`：入力・認証が必要という理由で外したとき、その根拠。`{ source: "schema" | "observed", reason, evidence }`（`observed` は売り手自身のエラー応答。`evidence` に本文・時刻・戻す日）。
- `last_paid`：直近の有料測定。`{ date, ts, outcome, amount, price_usd, network, latency_ms }`。

結果の区分（`outcome`）：`delivered`（送金あり・200）、`not_delivered`（送金後に 200 以外）、`request_rejected`（送金なしで 4xx・402。購入不成立）、`delivered_unsettled`（200 と本文は返ったが、決済ヘッダもチェーン上の送金もない＝代金を取らずに渡した）、`failed`（それ以外）。`request_rejected` と `delivered_unsettled` はスコアに数えず、`n_rejected`・`n_unsettled` に件数を出す。後から区分を読み替えるときは、元の行を書き換えずに `paid_resolution` 行（`payer_key_value`・`outcome`・`basis`）を追記する。

## 価格の3点照合と購入ごとの証拠

有料の測定ごとに、カタログの価格（x402 Endpoint のスナップショット）・402 の提示額・チェーン上で実際に動いた USDC を比べて `price_check`（`catalog`・`offered`・`transferred`、違った場所 `mismatch`、差額）を記録する。どれか1つでも違えば `price_mismatch: true`。送金が提示額を超えたら `overcharged: true` で、結果の区分も `overcharged` になり、未納品と同じ重さの失敗に数える（`not_delivered` の項目が 0）。件数は `/scores` の `price_mismatch`（購入数・ホスト数）、ホストごとに `n_price_mismatch`・`last_price_mismatch`。

各購入の行には `tx`・本文の SHA-256（`response_sha256`）・受け取ったレシートの原文（`receipt`）を残し、`GET /scores/{ホスト}` の `history` にも載せる。公開ページのホストの詳細に、購入ごとのエクスプローラ（basescan / solscan）へのリンクを出す。第三者が「その日にその額を払い、その本文が返った」ことを確かめられる。

## 買い手からの報告（POST /reports）

`@x402jp/safe-buy` の買い手が許可したときだけ送る匿名の報告の受け口。保存するのは `host`・`url`（クエリなし）・`network`・`amount`・`outcome`・`http_status`・`latency_ms`・`settled_header`・`onchain_found`・`receipt_ok`・`refetched`・`sdk`・`ts` だけで、支払い元・tx・本文は送られても捨てる。Probe 自身の測定とは別に保存し（Upstash、`reports:*`）、公開ページでは別の行に件数だけ出す。スコアには入れない。1 IP あたり 1 分 30 件まで。

## 売り手の継続監視（POST /monitor）

売り手が自分の URL と webhook を登録すると（`POST /monitor` に `{ "url": "https://…", "webhook": "https://…" }`、x402 で $0.10・30 日分。Solana か Base の USDC、Probe のウォレット宛て、PayAI で決済）、毎日その URL を支払いなしで測り、前日から変わったときに webhook へ通知する：402 を返さなくなった（`no_402`）・形式が崩れた（`format_broken`）・価格が変わった（`price_changed`）・payTo が変わった（`payto_changed`）・Delivery Receipt の鍵が消えた（`receipt_keys_gone`）・402 に戻った（`recovered`）。Probe の週次の購入にそのホストが入っていれば、結果の区分と売り手の返した理由も送る（`paid_result`）。

- 登録の検証（https・公開ホスト）は支払いの前に行い、通らなければ決済しない。決済が成立してから保存する（`src/paywall.ts`）。
- 通知には `X-Probe-Signature: sha256=<HMAC-SHA256(secret, 本文)>` を付ける。secret は登録時に1回だけ返す。
- 通知は `npm run notify`（free-daily の後）と `npm run notify -- --paid`（paid-weekly の後）。測った結果は `log/` に書かない（登録は測定ではない）。
- 保存先は Upstash（`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`。Vercel の環境変数と GitHub の Secrets の両方）。未設定なら `/reports`・`/monitor` は 503、通知は何もしない。
- 掲載は無料のまま。監視は掲載・スコアに影響しない。

## 売り手の点検（/check）

`https://probe.x402jp.com/check` に URL を 1 つ入れると、その場で支払いなしに検査する（API は `GET /check?url=https://…`、JSON）。
GET を 1 回と `/.well-known/x402-receipt.json` を 1 回だけ送る。再送・負荷など攻撃と区別がつかない試験はしない。同じホストは 1 分に 1 回まで（関数のインスタンスごと、最善努力）。

| 項目 | 基準 |
|---|---|
| 402 を返すか | 支払いなしの GET で 402（リダイレクトは追わない） |
| 402 の必須項目 | scheme・network・asset・payTo・金額・resource |
| asset が公式 USDC か | 各チェーンのアドレスと一致 |
| EIP-712 の name・version | Base の USDC で extra にあるか |
| 入力スキーマ | 必須の入力があるか、書かれているか |
| 支払い識別子 | payment-identifier を必須にしているか |
| Delivery Receipt | `/.well-known/x402-receipt.json` があるか |
| Probe の記録 | 直近の有料測定の結果と、購入不成立の理由（決済ヘッダは支払わないと分からないので、点検では検査しない） |

各項目に直し方を 1 行付ける。https・公開ホスト名・公開アドレスの URL だけを検査する（`src/check.ts` の `validateTarget`。社内アドレスや localhost は断る）。
関数は `api/check.js`（`npm run build:api` で `src/api-check.ts` から作ってコミットする。テストが最新かを確かめる）。`vercel.json` で `/check?url=…` を関数へ、`/check` をページへ回す。

## x402 RFQ Market との連携（§6）

`kato9292929/RFQ` 側：

- 仕様 JSON の任意項目 `min_probe_score`（0〜100）。
- 買い手は見積もりを集めたあと、売り手のエンドポイントのホストで `GET {PROBE_URL}/scores/:host` を引き、スコアが `min_probe_score` 未満の見積もりを除外してから採択する。除外と理由はログ（`quotes_collected.excluded`、`probe_filter`）に残す。
  - 未測定のホスト（404）は「未満」ではないので除外しない。`probe_unscored` を記録して従来どおり選ぶ。
  - Probe の API が応答しないときも除外せず、`probe_unavailable` を記録して従来どおり選ぶ。
- indexer の `GET /sellers` の各行に `endpoint_hosts` を追加（既存の項目は変えない）。Probe はこれでホストと突き合わせ、成立・拒否・not_delivered を参考値として公開ページに並べる（スコアには入れない）。

## やらないこと

第三者の売り手に対する再送・キャッシュ・負荷の試験、上限を超える支払い、既存リポジトリ（endpoint / aa / osd / jin）の変更。

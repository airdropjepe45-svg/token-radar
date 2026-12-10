[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/airdropjepe45-svg/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/airdropjepe45-svg/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Radar — 198 pre-token protocols ranked by fitted implied value

A radar for the protocols whose token does not exist yet, built only from the
sealed snapshot (DefiLlama, 2026-11-14, 758 protocols). Every protocol is
accounted for in exactly one lane: **198 ranked** (records no token, passes
the house watchlist rule at any size), **416 live-token** (kept apart, never
mixed into the board), **144 set aside** in named lanes (CEX 42, Liquid
Staking 38, Bridge 28, Canonical Bridge 15, version-marked 11, wrapped/staked
name 5, Liquid Restaking 3, Restaked BTC 2). All 40 watchlist protocols are
ranked. "Records no token" means the snapshot carries no gecko_id/symbol.

## The model (fitted, not chosen)

    implied = exp(16.477 + 0.426 · ln(TVL/$100M)) × category × growth
              × maturity × token odds

- **Size curve**: Huber robust regression of log(mcap) on log(TVL) over the
  snapshot's 94 priced comps (mcap > 0 outside the six excluded categories).
  Implied multiple 0.143× at $100M TVL, falling with size — versus a flat
  median multiple of 0.241×.
- **Category**: shrunk median comp residual, `exp(clamp(median · n/(n+8),
  ±0.7))`; no comps means exactly ×1.
- **Growth**: `exp(0.15 · tanh(change_7d/20))`, bounded 0.86–1.16×. One week
  of TVL change is weak evidence and is weighted like it.
- **Maturity**: `clamp(sqrt(age_days/365), 0.5, 1.8)` from `listed_at`
  (a saturating curve was tested and lost held-out).
- **Token odds**: logistic regression on the 444 house-rule peers (246 record
  a token): log TVL, log age, chains, clamped change. AUC 0.707 in-sample,
  0.690 held-out; Brier 0.221 held-out vs 0.247 base rate.

Every term is held-out tested (deterministic 2-fold): median miss falls from
4.88× (flat multiple) to 3.51× (size curve) to 3.01× (full conditional). A
placebo term (first letter of the name) makes held-out error worse and is
rejected. Bands are the comps' own residual quantiles (P25 0.30×, P75
2.26×) — wide, because priced protocols really scatter that far. Rank 1 is
Steakhouse Financial at $63.4M implied; its P25–P75 rank range is 1–14.

## Farm plans

Each row carries 8 concrete steps with cost and time, generated once in
`lib/model.ts` and rendered verbatim by the dashboard. Economics use stated
assumptions: $1,000 for 90 days, an assumed 5% community pool shared
pro-rata over an assumed 10% of TVL that farms, a 4%/yr capital hurdle, and
assumed gas. Verdicts: 71 FARM (net ≥ $10/hour), 50 Marginal, 77 Skip. The
giants rank first but mostly fail the farm test; the best net rate is below
the watchlist floor.

The dashboard refits the whole model in the browser from the raw comps/peers
in `data.js` and checks it against every shipped row (self-check strip on
the cover page), so screenshots and code provably agree.

## Verified

Two runs of `main.ts` on the sealed snapshot write byte-identical
`board.json` and `data.js`. Ranks are exactly 1..198, implied value never
rises with rank, all 40 watchlist slugs are covered, and every row carries
8 farm steps of 137–234 characters.

## Run it

    mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

`main.ts` (Node 22, standard library only) writes `board.json`, the
dashboard's `data.js`, copies `dashboard/` and `screenshots/`, and writes
`dossier.json` with the vendored make.fun library. The dashboard is a static
page — evidence cover, sortable/filterable board, detail view with value
waterfall and nearest priced peers, model and lanes — with no network.

## Files

- `main.ts` — reads the snapshot, writes the board, data and dossier.
- `lib/model.ts` — lanes, fitted model, held-out tests, farm plans.
- `dashboard/` — `index.html`, `app.css`, `app.js` (flat, offline, ~36 KB).
- `screenshots/` — evidence cover, board, detail, model & lanes.
- `vendor/makefun-board.ts` — the make.fun dossier library, unchanged.

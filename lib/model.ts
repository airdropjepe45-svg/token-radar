// Token radar, radar-3: a fitted model, not a chosen multiple.
//
// Every number below is computed from the sealed snapshot at run time; nothing
// external is imported and no protocol name is special-cased.
//
// ACCOUNTING (all 758 protocols, exactly one lane each)
//   live-token  records a token (gecko_id or symbol)            -> set aside, shown apart
//   ranked      records no token and passes the house rule      -> the board
//   set aside   records no token but fails the house rule       -> named lanes, counted
// The house rule is the watchlist rule applied at every size: category is not
// Bridge / Canonical Bridge / Liquid Staking / Liquid Restaking / Restaked BTC
// / CEX, the name carries no whole word wrapped/staked/staking, does not end in
// a version marker, and does not begin with an exchange's name.
//
// VALUE MODEL (fitted on the snapshot's own priced protocols)
//   comps       mcap_usd > 0 outside the six excluded categories (n=94)
//   size curve  Huber robust regression of log(mcap) on log(TVL / $100M):
//               conditional = exp(a + b * log(TVL / $100M))
//   category    x exp(clamp(median comp residual * n/(n+8), -0.7, 0.7))
//               (shrunk toward 1; a category with no comps gets exactly 1)
//   growth      x exp(0.15 * tanh(change_7d / 20))   (bounded 0.86x..1.16x)
//   maturity    x clamp(sqrt(age_days / 365), 0.5, 1.8), age unknown 1x
//               (a saturating curve was tested and lost held-out: median
//               miss 3.26x against 3.01x for the capped square root)
//   token odds  logistic regression on the 444 house-rule peers (246 record a
//               token, 198 do not): log10 TVL, log age, chains, clamped change
//   implied     = conditional x token odds   (an expectation, stated as such)
// Bands are the comps' own residual quantiles; rank ranges come from applying
// each row's P25/P75 band against every other row's point estimate.
// Every term is held-out tested (deterministic 2-fold by slug hash) against a
// flat multiple, and a placebo term (first letter of the name) is shown failing.
//
// FARM ECONOMICS (assumptions stated, never hidden)
//   standard scenario: $1,000 deposited for 90 days; assumed community pool
//   5% of implied value shared pro-rata over an assumed 10% of TVL that farms;
//   capital hurdle 4%/yr (T-bill-like, an assumption, not snapshot data);
//   gas per transaction $18 if Ethereum is among the chains, else $4.
//   verdict FARM when net >= $10/hour of hands-on time, Marginal when net > 0,
//   Skip otherwise. farm_steps in board.json are the exact strings the
//   dashboard renders; there is one farm-plan generator, here.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-3';
export const EXCLUDED_CATEGORIES = ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX'];
const EXCHANGES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];
export const FARM = { deposit: 1000, days: 90, pool_share: 0.05, participating_tvl: 0.1, hurdle_yr: 0.04 };

export const recordsToken = (p: SnapshotProtocol): boolean => Boolean(p.gecko_id || p.symbol);

/** House-rule exclusion lane, or null when the protocol passes (token or not). */
export function exclusionLane(p: SnapshotProtocol): string | null {
  if (p.category && EXCLUDED_CATEGORIES.includes(p.category)) return p.category;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'Wrapped/staked name';
  if (/ (v\d+|\d+\.\d+)$/i.test(p.name.trim())) return 'Version-marked name';
  if (EXCHANGES.some((e) => p.name.toLowerCase().startsWith(e))) return 'Exchange name';
  return null;
}
export const laneOf = (p: SnapshotProtocol): 'live' | 'ranked' | 'aside' =>
  recordsToken(p) ? 'live' : exclusionLane(p) ? 'aside' : 'ranked';

export function ageDays(p: SnapshotProtocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  return Math.max(0, Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86400000));
}

const median = (a: number[]): number => {
  const v = [...a].sort((x, y) => x - y);
  return v.length % 2 ? v[v.length >> 1]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
};
const quantile = (a: number[], q: number): number => {
  const v = [...a].sort((x, y) => x - y);
  const i = q * (v.length - 1);
  const lo = Math.floor(i);
  return v[lo]! + (v[Math.min(lo + 1, v.length - 1)]! - v[lo]!) * (i - lo);
};
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const foldOf = (slug: string): number => [...slug].reduce((a, c) => a + c.charCodeAt(0), 0) % 2;

/** Huber IRLS fit of y = a + b*x; robust to the comps' wild mcap/TVL ratios. */
export function huberFit(pts: Array<[number, number]>): { a: number; b: number } {
  let a = median(pts.map((p) => p[1]));
  let b = 0.4;
  for (let it = 0; it < 100; it++) {
    const res = pts.map(([x, y]) => y - (a + b * x));
    const k = 1.345 * (median(res.map(Math.abs)) * 1.4826 || 1);
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    pts.forEach(([x, y], i) => {
      const w = Math.min(1, k / Math.max(Math.abs(res[i]!), 1e-9));
      sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
    });
    const nb = (sw * sxy - sx * sy) / (sw * sxx - sx * sx);
    const na = (sy - nb * sx) / sw;
    if (Math.abs(nb - b) < 1e-12 && Math.abs(na - a) < 1e-12) { a = na; b = nb; break; }
    a = na; b = nb;
  }
  return { a, b };
}

export const growthFactor = (change7d: number | null): number =>
  change7d === null ? 1 : Math.exp(0.15 * Math.tanh(change7d / 20));
export const maturityFactor = (age: number | null): number =>
  age === null ? 1 : clamp(Math.sqrt(Math.max(age, 1) / 365), 0.5, 1.8);

/** Logistic-regression features for token odds; identical in dashboard/app.js. */
export function oddsFeatures(tvl: number, age: number | null, chains: number, change7d: number | null): number[] {
  return [
    1,
    Math.log10(tvl) - 7.5,
    Math.log1p(age ?? 365) / Math.log(366) - 1,
    Math.min(chains, 10) / 5 - 0.4,
    clamp((change7d ?? 0) / 20, -1, 1),
  ];
}
export function fitLogistic(data: Array<{ x: number[]; y: number }>, lambda = 1): number[] {
  const d = data[0]!.x.length;
  let w = Array(d).fill(0) as number[];
  for (let it = 0; it < 100; it++) {
    const g = Array(d).fill(0) as number[];
    const H = Array.from({ length: d }, () => Array(d).fill(0) as number[]);
    for (const { x, y } of data) {
      const z = x.reduce((s, xi, i) => s + xi * w[i]!, 0);
      const pr = 1 / (1 + Math.exp(-z));
      for (let i = 0; i < d; i++) {
        g[i]! += x[i]! * (pr - y);
        for (let j = 0; j < d; j++) H[i]![j]! += x[i]! * x[j]! * pr * (1 - pr);
      }
    }
    for (let i = 1; i < d; i++) { g[i]! += lambda * w[i]!; H[i]![i]! += lambda; }
    const M = H.map((r, i) => [...r, g[i]!]);
    for (let i = 0; i < d; i++) {
      let piv = i;
      for (let r = i; r < d; r++) if (Math.abs(M[r]![i]!) > Math.abs(M[piv]![i]!)) piv = r;
      [M[i], M[piv]] = [M[piv]!, M[i]!];
      for (let r = 0; r < d; r++) {
        if (r === i) continue;
        const f = M[r]![i]! / M[i]![i]!;
        for (let c = i; c <= d; c++) M[r]![c]! -= f * M[i]![c]!;
      }
    }
    const delta = M.map((r, i) => r[d]! / r[i]!);
    w = w.map((wi, i) => wi - delta[i]!);
    if (Math.max(...delta.map(Math.abs)) < 1e-10) break;
  }
  return w;
}
export const oddsOf = (w: number[], x: number[]): number =>
  1 / (1 + Math.exp(-x.reduce((s, xi, i) => s + xi * w[i]!, 0)));

function aucBrier(rows: Array<{ y: number; p: number }>): { auc: number; brier: number } {
  const pos = rows.filter((r) => r.y === 1);
  const neg = rows.filter((r) => r.y === 0);
  let win = 0;
  for (const a of pos) for (const b of neg) win += a.p > b.p ? 1 : a.p === b.p ? 0.5 : 0;
  return {
    auc: win / (pos.length * neg.length),
    brier: rows.reduce((s, r) => s + (r.p - r.y) ** 2, 0) / rows.length,
  };
}

interface Comp { slug: string; name: string; category: string | null; tvl: number; mcap: number; change: number | null; age: number | null }
interface Peer { slug: string; tvl: number; age: number | null; chains: number; change: number | null; y: number }

function categoryFactors(comps: Comp[], fit: { a: number; b: number }): Map<string, { factor: number; n: number; median_residual: number }> {
  const byCat = new Map<string, number[]>();
  for (const c of comps) {
    const key = c.category ?? 'Uncategorised';
    const resid = Math.log(c.mcap) - (fit.a + fit.b * Math.log(c.tvl / 1e8));
    byCat.set(key, [...(byCat.get(key) ?? []), resid]);
  }
  const out = new Map<string, { factor: number; n: number; median_residual: number }>();
  for (const [key, v] of byCat) {
    const med = median(v);
    out.set(key, { factor: Math.exp(clamp(med * (v.length / (v.length + 8)), -0.7, 0.7)), n: v.length, median_residual: med });
  }
  return out;
}

/** Log conditional value under a variant, for held-out tests. */
function variantLogValue(train: Comp[], p: { tvl: number; category: string | null; change: number | null; age: number | null; name: string }, variant: string): number {
  if (variant === 'flat') return Math.log(p.tvl) + median(train.map((c) => Math.log(c.mcap / c.tvl)));
  const fit = huberFit(train.map((c) => [Math.log(c.tvl / 1e8), Math.log(c.mcap)] as [number, number]));
  let v = fit.a + fit.b * Math.log(p.tvl / 1e8);
  if (variant !== 'size') {
    const cat = categoryFactors(train, fit).get(p.category ?? 'Uncategorised');
    if (cat) v += Math.log(cat.factor);
  }
  if (variant === 'growth' || variant === 'full') v += Math.log(growthFactor(p.change));
  if (variant === 'full') v += Math.log(maturityFactor(p.age));
  if (variant === 'placebo') {
    // Placebo: first letter of the name, coefficient fitted on train residuals.
    const xs = train.map((c) => c.name.charCodeAt(0));
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const res = train.map((c) => Math.log(c.mcap) - variantLogValue(train, c, 'category'));
    const my = res.reduce((a, b) => a + b, 0) / res.length;
    let sxy = 0, sxx = 0;
    xs.forEach((x, i) => { sxy += (x - mx) * (res[i]! - my); sxx += (x - mx) ** 2; });
    v += (sxy / (sxx + 10)) * (p.name.charCodeAt(0) - mx);
  }
  return v;
}

const money = (v: number): string =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${v.toFixed(0)}`;
const money2 = (v: number): string => `$${v.toFixed(2)}`;

/** Category action templates: [action, transactions, extra minutes]. */
function actionFor(category: string | null): [string, number, number] {
  const c = category ?? '';
  if (/Lending|CDP/.test(c)) return ['Supply the deposit as collateral, borrow at most 25% against it, and keep health factor above 2.0', 3, 20];
  if (/Dex|Liquidity/.test(c)) return ['Add the deposit to the deepest stable pair, set a wide range if concentrated, and record entry prices', 3, 25];
  if (/Risk Curators|Yield|Allocator|Basis|Vault/.test(c)) return ['Deposit into the largest curated vault, note the curator and fee, and screenshot the position', 2, 15];
  if (/RWA/.test(c)) return ['Complete any KYC first, then buy the smallest eligible tranche; skip if KYC asks for documents you will not share', 2, 40];
  if (/Derivatives|Options|Synthetics|Prediction/.test(c)) return ['Trade small notional (about $50/week) on both sides over time; never lever the deposit itself', 6, 60];
  if (/Restaking|Staking/.test(c)) return ['Stake the deposit through the official app only, and note the unbonding period before confirming', 2, 15];
  if (/Privacy/.test(c)) return ['Use a fresh wallet, deposit once, and do not link it to your main address in any public post', 2, 20];
  if (/Launchpad|Indexes|Farm/.test(c)) return ['Take the smallest qualifying position the rules name, and calendar every claim or rebalance date', 3, 20];
  return ['Deposit through the official app, take the smallest qualifying position, and screenshot the position', 2, 15];
}

export interface FarmPlan {
  verdict: 'FARM' | 'Marginal' | 'Skip';
  deposit: number; ev: number; gas: number; lockup_cost: number; net: number;
  hours: number; net_per_hour: number; break_even_pool_pct: number; steps: string[];
}

export function farmPlan(p: SnapshotProtocol, implied: number, odds: number): FarmPlan {
  const [action, txs, extraMin] = actionFor(p.category);
  const gasPerTx = p.chains.includes('Ethereum') ? 18 : 4;
  const gas = txs * gasPerTx + 2 * gasPerTx; // entry txs + withdraw + claim
  const lockup = (FARM.deposit * FARM.hurdle_yr * FARM.days) / 365;
  const share = FARM.deposit / (FARM.participating_tvl * p.tvl_usd);
  const ev = FARM.pool_share * implied * share;
  const net = ev - gas - lockup;
  const hours = (45 + extraMin + 12 * 10 + 30) / 60;
  const netPerHour = net / hours;
  const verdict = netPerHour >= 10 ? 'FARM' : net > 0 ? 'Marginal' : 'Skip';
  const breakEvenPoolPct = ((gas + lockup) / Math.max(implied * share, 1e-9)) * 100;
  const chain = p.chains[0] ?? 'its chain';
  const steps = [
    `Verdict ${verdict}: expected value ${money2(ev)} on a ${money(FARM.deposit)} deposit for ${FARM.days} days, net ${money2(net)} after gas and lockup, ${money2(netPerHour)}/hour over ${hours.toFixed(1)} hands-on hours.`,
    `Verify ${p.name} from its official site or docs only (never a search ad); confirm the app is on ${chain}${p.chains.length > 1 ? ` (also on ${p.chains.slice(1, 4).join(', ')})` : ''} and that no token is recorded yet. Budget 15 minutes, $0.`,
    `Fund a fresh wallet with ${money(FARM.deposit)} plus about ${money(gas)} for gas (${txs + 2} transactions at an assumed ${money(gasPerTx)} each). Never approve unlimited spend; set the allowance to the deposit. 15 minutes.`,
    `${action}. Cost: ${txs} transactions, about ${money(txs * gasPerTx)} gas; time about ${extraMin} minutes. Keep the other half of your capital untouched as a reserve.`,
    `Hold ${FARM.days} days and check in weekly (10 minutes x 12 = 2 hours): record TVL, your balance and any points balance; top up only if TVL grows and the verdict still holds.`,
    `Economics check: at an assumed 5% community pool of the ${money(implied)} implied value and 10% of the ${money(p.tvl_usd)} TVL farming, your share is worth ${money2(ev)} in expectation (token odds ${(odds * 100).toFixed(0)}% already included).`,
    `Break-even: the pool only needs to be ${breakEvenPoolPct.toFixed(2)}% of implied value to cover ${money2(gas + lockup)} of gas plus the 4%/yr capital hurdle (${money2(lockup)}). Above that, every point of pool is profit.`,
    `Exit trigger: withdraw within 24 hours if TVL falls 30% from ${money(p.tvl_usd)}, the 7-day change drops below -25%, or a token launches with no allocation to depositors. Withdrawal plus claim: 2 transactions, about ${money(2 * gasPerTx)} gas, 30 minutes.`,
  ];
  return { verdict, deposit: FARM.deposit, ev, gas, lockup_cost: lockup, net, hours, net_per_hour: netPerHour, break_even_pool_pct: breakEvenPoolPct, steps };
}

export function parseSnapshot(text: string): Snapshot {
  const s = JSON.parse(text) as Snapshot;
  if (!Array.isArray(s.protocols) || !Array.isArray(s.watchlist)) throw new Error('snapshot shape');
  return s;
}

export function buildRadar(snapshot: Snapshot) {
  const { protocols, watchlist, as_of } = snapshot;
  const watch = new Set(watchlist);
  const lanes = { live: [] as SnapshotProtocol[], ranked: [] as SnapshotProtocol[], aside: [] as SnapshotProtocol[] };
  for (const p of protocols) lanes[laneOf(p)].push(p);
  const asideByLane = new Map<string, SnapshotProtocol[]>();
  for (const p of lanes.aside) {
    const lane = exclusionLane(p)!;
    asideByLane.set(lane, [...(asideByLane.get(lane) ?? []), p]);
  }

  const comps: Comp[] = protocols
    .filter((p) => (p.mcap_usd ?? 0) > 0 && !(p.category && EXCLUDED_CATEGORIES.includes(p.category)))
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl: p.tvl_usd, mcap: p.mcap_usd!, change: p.change_7d, age: ageDays(p, as_of) }));
  const fit = huberFit(comps.map((c) => [Math.log(c.tvl / 1e8), Math.log(c.mcap)] as [number, number]));
  const catFactors = categoryFactors(comps, fit);

  const peers: Peer[] = protocols
    .filter((p) => exclusionLane(p) === null)
    .map((p) => ({ slug: p.slug, tvl: p.tvl_usd, age: ageDays(p, as_of), chains: p.chains.length, change: p.change_7d, y: recordsToken(p) ? 1 : 0 }));
  const peerData = peers.map((p) => ({ x: oddsFeatures(p.tvl, p.age, p.chains, p.change), y: p.y }));
  const weights = fitLogistic(peerData);
  const oddsIn = aucBrier(peerData.map((d) => ({ y: d.y, p: oddsOf(weights, d.x) })));
  const baseRate = peers.filter((p) => p.y === 1).length / peers.length;
  const oddsCvRows: Array<{ y: number; p: number }> = [];
  for (const f of [0, 1]) {
    const train = peers.filter((p) => foldOf(p.slug) !== f);
    const w = fitLogistic(train.map((p) => ({ x: oddsFeatures(p.tvl, p.age, p.chains, p.change), y: p.y })));
    for (const p of peers.filter((q) => foldOf(q.slug) === f))
      oddsCvRows.push({ y: p.y, p: oddsOf(w, oddsFeatures(p.tvl, p.age, p.chains, p.change)) });
  }
  const oddsCv = aucBrier(oddsCvRows);

  // Held-out value-model tests, deterministic 2-fold.
  const cv: Record<string, { median_abs_log: number; fold: number; mean_abs_log: number }> = {};
  for (const variant of ['flat', 'size', 'category', 'growth', 'full', 'placebo']) {
    const errs: number[] = [];
    for (const f of [0, 1]) {
      const train = comps.filter((c) => foldOf(c.slug) !== f);
      for (const c of comps.filter((q) => foldOf(q.slug) === f))
        errs.push(Math.abs(Math.log(c.mcap) - variantLogValue(train, c, variant)));
    }
    cv[variant] = { median_abs_log: median(errs), fold: Math.exp(median(errs)), mean_abs_log: errs.reduce((a, b) => a + b, 0) / errs.length };
  }

  // Residual bands from the full conditional model on comps.
  const residuals = comps.map((c) => Math.log(c.mcap) - variantLogValue(comps, c, 'full'));
  const bands = {
    p10: Math.exp(quantile(residuals, 0.1)), p25: Math.exp(quantile(residuals, 0.25)),
    p75: Math.exp(quantile(residuals, 0.75)), p90: Math.exp(quantile(residuals, 0.9)),
  };

  const scored = lanes.ranked.map((p) => {
    const age = ageDays(p, as_of);
    const cat = catFactors.get(p.category ?? 'Uncategorised') ?? { factor: 1, n: 0, median_residual: 0 };
    const sizeValue = Math.exp(fit.a + fit.b * Math.log(p.tvl_usd / 1e8));
    const g = growthFactor(p.change_7d);
    const m = maturityFactor(age);
    const conditional = sizeValue * cat.factor * g * m;
    const odds = oddsOf(weights, oddsFeatures(p.tvl_usd, age, p.chains.length, p.change_7d));
    const implied = conditional * odds;
    return { p, age, cat, sizeValue, g, m, conditional, odds, implied };
  }).sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  const rows = scored.map((s, i) => {
    const farm = farmPlan(s.p, s.implied, s.odds);
    const lo = s.implied * bands.p25;
    const hi = s.implied * bands.p75;
    const rankLo = 1 + scored.filter((o) => o.implied > hi).length;
    const rankHi = scored.filter((o) => o.implied >= lo).length;
    // Nearest priced peers by log-TVL distance.
    const peersNear = [...comps]
      .sort((a, b) => Math.abs(Math.log(a.tvl / s.p.tvl_usd)) - Math.abs(Math.log(b.tvl / s.p.tvl_usd)))
      .slice(0, 3)
      .map((c) => ({ name: c.name, category: c.category, tvl: c.tvl, mcap: c.mcap, multiple: c.mcap / c.tvl }));
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category ?? 'Uncategorised',
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: s.age,
      listed_at: s.p.listed_at,
      watchlist: watch.has(s.p.slug),
      size_value: Math.round(s.sizeValue),
      category_factor: s.cat.factor,
      category_comps: s.cat.n,
      growth_factor: s.g,
      maturity_factor: s.m,
      conditional_value: Math.round(s.conditional),
      token_odds: s.odds,
      implied_value_usd: Math.max(1, Math.round(s.implied)),
      band_p25: Math.round(lo),
      band_p75: Math.round(hi),
      band_p10: Math.round(s.implied * bands.p10),
      band_p90: Math.round(s.implied * bands.p90),
      rank_range: [rankLo, Math.max(rankLo, rankHi)],
      verdict: farm.verdict,
      farm: {
        ev: farm.ev, gas: farm.gas, lockup_cost: farm.lockup_cost, net: farm.net,
        hours: farm.hours, net_per_hour: farm.net_per_hour, break_even_pool_pct: farm.break_even_pool_pct,
      },
      nearest_peers: peersNear,
      farm_steps: farm.steps,
    };
  });
  // Enforce non-rising implied with rank after rounding.
  for (let i = 1; i < rows.length; i++)
    if (rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) rows[i]!.implied_value_usd = rows[i - 1]!.implied_value_usd;

  const accounting = {
    total: protocols.length,
    ranked: lanes.ranked.length,
    live: lanes.live.length,
    aside: lanes.aside.length,
    watchlist: watchlist.length,
    watchlist_ranked: rows.filter((r) => r.watchlist).length,
    aside_lanes: [...asideByLane.entries()]
      .map(([lane, ps]) => ({
        lane, count: ps.length,
        giants: [...ps].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 3).map((p) => ({ name: p.name, tvl: p.tvl_usd })),
      }))
      .sort((a, b) => b.count - a.count),
    live_giants: [...lanes.live].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 5)
      .map((p) => ({ name: p.name, tvl: p.tvl_usd, symbol: p.symbol, category: p.category })),
  };

  const model = {
    version: MODEL_VERSION,
    comps_n: comps.length,
    huber_a: fit.a,
    huber_b: fit.b,
    multiple_at_100m: Math.exp(fit.a) / 1e8,
    flat_multiple: Math.exp(median(comps.map((c) => Math.log(c.mcap / c.tvl)))),
    category_factors: [...catFactors.entries()]
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.n - a.n || a.category.localeCompare(b.category)),
    odds_weights: weights,
    odds_peers: peers.length,
    odds_live: peers.filter((p) => p.y === 1).length,
    odds_auc: oddsIn.auc,
    odds_brier: oddsIn.brier,
    odds_base_brier: peers.reduce((s, p) => s + (baseRate - p.y) ** 2, 0) / peers.length,
    odds_cv_auc: oddsCv.auc,
    odds_cv_brier: oddsCv.brier,
    cv,
    bands,
    farm_assumptions: FARM,
    verdict_counts: {
      FARM: rows.filter((r) => r.verdict === 'FARM').length,
      Marginal: rows.filter((r) => r.verdict === 'Marginal').length,
      Skip: rows.filter((r) => r.verdict === 'Skip').length,
    },
  };

  const radar = {
    meta: { as_of, source: snapshot.source, floor_usd: snapshot.floor_usd },
    accounting,
    model,
    rows,
    live: [...lanes.live].sort((a, b) => b.tvl_usd - a.tvl_usd)
      .map((p) => ({ name: p.name, slug: p.slug, category: p.category, tvl: p.tvl_usd, mcap: p.mcap_usd, symbol: p.symbol })),
    aside: [...lanes.aside].sort((a, b) => b.tvl_usd - a.tvl_usd)
      .map((p) => ({ name: p.name, slug: p.slug, category: p.category, tvl: p.tvl_usd, lane: exclusionLane(p) })),
    // Raw inputs so the dashboard refits the model in the browser and the
    // screenshots and the code provably agree.
    comps: comps.map((c) => ({ slug: c.slug, name: c.name, category: c.category, tvl: c.tvl, mcap: c.mcap, change: c.change, age: c.age })),
    peers,
  };
  return { board: rows, radar };
}

export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

export function boardIssue(board: ReturnType<typeof buildRadar>['board'], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank gap at ${i}`;
    if (!slugs.has(r.slug) || seen.has(r.slug)) return `slug ${r.slug}`;
    seen.add(r.slug);
    if (!(r.implied_value_usd > 0)) return `implied ${r.slug}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `implied rises at rank ${r.rank}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `farm steps ${r.slug}`;
    for (const step of r.farm_steps)
      if (step.trim().length < 20 || step.trim().length > 600) return `farm step length ${r.slug}: ${step.trim().length}`;
  }
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist missing ${slug}`;
  return null;
}

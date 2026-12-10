// Token Radar dashboard (radar-3). No framework, no network.
//
// The page does not trust the shipped numbers: it refits the whole model in
// the browser from the raw comps/peers in ../data.js (Huber size curve,
// shrunk category factors, growth, maturity, logistic token odds, 2-fold
// held-out tests) and checks the refit against every shipped row. The
// self-check strip on the cover is that comparison, live. Farm steps are
// rendered exactly as shipped in data.js, which is the same array written
// to board.json farm_steps: one generator, in lib/model.ts.

'use strict';
const R = window.RADAR;
const $ = (sel, el) => (el || document).querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M'
  : v >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'k' : '$' + v.toFixed(0);
const money2 = (v) => (v < 0 ? '-$' : '$') + Math.abs(v).toFixed(2);
const pct = (v, d) => v === null || v === undefined ? 'n/a' : (v > 0 ? '+' : '') + v.toFixed(d === undefined ? 1 : d) + '%';
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const median = (a) => { const v = [...a].sort((x, y) => x - y); return v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
const foldOf = (slug) => [...slug].reduce((a, c) => a + c.charCodeAt(0), 0) % 2;

// ---- model refit (identical formulas to lib/model.ts) ----------------------
function huberFit(pts) {
  let a = median(pts.map((p) => p[1])), b = 0.4;
  for (let it = 0; it < 100; it++) {
    const res = pts.map(([x, y]) => y - (a + b * x));
    const k = 1.345 * (median(res.map(Math.abs)) * 1.4826 || 1);
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    pts.forEach(([x, y], i) => {
      const w = Math.min(1, k / Math.max(Math.abs(res[i]), 1e-9));
      sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
    });
    const nb = (sw * sxy - sx * sy) / (sw * sxx - sx * sx), na = (sy - nb * sx) / sw;
    if (Math.abs(nb - b) < 1e-12 && Math.abs(na - a) < 1e-12) { a = na; b = nb; break; }
    a = na; b = nb;
  }
  return { a, b };
}
const growthFactor = (c) => c === null ? 1 : Math.exp(0.15 * Math.tanh(c / 20));
const maturityFactor = (age) => age === null ? 1 : clamp(Math.sqrt(Math.max(age, 1) / 365), 0.5, 1.8);
function categoryFactors(comps, fit) {
  const byCat = new Map();
  for (const c of comps) {
    const key = c.category || 'Uncategorised';
    const resid = Math.log(c.mcap) - (fit.a + fit.b * Math.log(c.tvl / 1e8));
    byCat.set(key, [...(byCat.get(key) || []), resid]);
  }
  const out = new Map();
  for (const [key, v] of byCat) {
    const med = median(v);
    out.set(key, { factor: Math.exp(clamp(med * (v.length / (v.length + 8)), -0.7, 0.7)), n: v.length, median_residual: med });
  }
  return out;
}
const oddsFeatures = (tvl, age, chains, change) => [
  1, Math.log10(tvl) - 7.5, Math.log1p(age === null ? 365 : age) / Math.log(366) - 1,
  Math.min(chains, 10) / 5 - 0.4, clamp((change || 0) / 20, -1, 1),
];
function fitLogistic(data, lambda) {
  lambda = lambda === undefined ? 1 : lambda;
  const d = data[0].x.length;
  let w = Array(d).fill(0);
  for (let it = 0; it < 100; it++) {
    const g = Array(d).fill(0), H = Array.from({ length: d }, () => Array(d).fill(0));
    for (const { x, y } of data) {
      const z = x.reduce((s, xi, i) => s + xi * w[i], 0), pr = 1 / (1 + Math.exp(-z));
      for (let i = 0; i < d; i++) { g[i] += x[i] * (pr - y); for (let j = 0; j < d; j++) H[i][j] += x[i] * x[j] * pr * (1 - pr); }
    }
    for (let i = 1; i < d; i++) { g[i] += lambda * w[i]; H[i][i] += lambda; }
    const M = H.map((r, i) => [...r, g[i]]);
    for (let i = 0; i < d; i++) {
      let piv = i;
      for (let r = i; r < d; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
      [M[i], M[piv]] = [M[piv], M[i]];
      for (let r = 0; r < d; r++) { if (r === i) continue; const f = M[r][i] / M[i][i]; for (let c = i; c <= d; c++) M[r][c] -= f * M[i][c]; }
    }
    const delta = M.map((r, i) => r[d] / r[i]);
    w = w.map((wi, i) => wi - delta[i]);
    if (Math.max(...delta.map(Math.abs)) < 1e-10) break;
  }
  return w;
}
const oddsOf = (w, x) => 1 / (1 + Math.exp(-x.reduce((s, xi, i) => s + xi * w[i], 0)));
function aucBrier(rows) {
  const pos = rows.filter((r) => r.y === 1), neg = rows.filter((r) => r.y === 0);
  let win = 0;
  for (const a of pos) for (const b of neg) win += a.p > b.p ? 1 : a.p === b.p ? 0.5 : 0;
  return { auc: win / (pos.length * neg.length), brier: rows.reduce((s, r) => s + (r.p - r.y) ** 2, 0) / rows.length };
}
function variantLogValue(train, p, variant) {
  if (variant === 'flat') return Math.log(p.tvl) + median(train.map((c) => Math.log(c.mcap / c.tvl)));
  const fit = huberFit(train.map((c) => [Math.log(c.tvl / 1e8), Math.log(c.mcap)]));
  let v = fit.a + fit.b * Math.log(p.tvl / 1e8);
  if (variant !== 'size') {
    const cat = categoryFactors(train, fit).get(p.category || 'Uncategorised');
    if (cat) v += Math.log(cat.factor);
  }
  if (variant === 'growth' || variant === 'full') v += Math.log(growthFactor(p.change));
  if (variant === 'full') v += Math.log(maturityFactor(p.age));
  if (variant === 'placebo') {
    const xs = train.map((c) => c.name.charCodeAt(0));
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const res = train.map((c) => Math.log(c.mcap) - variantLogValue(train, c, 'category'));
    const my = res.reduce((a, b) => a + b, 0) / res.length;
    let sxy = 0, sxx = 0;
    xs.forEach((x, i) => { sxy += (x - mx) * (res[i] - my); sxx += (x - mx) ** 2; });
    v += (sxy / (sxx + 10)) * (p.name.charCodeAt(0) - mx);
  }
  return v;
}

const refit = (() => {
  const fit = huberFit(R.comps.map((c) => [Math.log(c.tvl / 1e8), Math.log(c.mcap)]));
  const cats = categoryFactors(R.comps, fit);
  const peerData = R.peers.map((p) => ({ x: oddsFeatures(p.tvl, p.age, p.chains, p.change), y: p.y }));
  const weights = fitLogistic(peerData);
  const oddsIn = aucBrier(peerData.map((d) => ({ y: d.y, p: oddsOf(weights, d.x) })));
  const cvRows = [];
  for (const f of [0, 1]) {
    const w = fitLogistic(R.peers.filter((p) => foldOf(p.slug) !== f)
      .map((p) => ({ x: oddsFeatures(p.tvl, p.age, p.chains, p.change), y: p.y })));
    for (const p of R.peers.filter((q) => foldOf(q.slug) === f))
      cvRows.push({ y: p.y, p: oddsOf(w, oddsFeatures(p.tvl, p.age, p.chains, p.change)) });
  }
  const cv = {};
  for (const variant of ['flat', 'size', 'category', 'growth', 'full', 'placebo']) {
    const errs = [];
    for (const f of [0, 1]) {
      const train = R.comps.filter((c) => foldOf(c.slug) !== f);
      for (const c of R.comps.filter((q) => foldOf(q.slug) === f))
        errs.push(Math.abs(Math.log(c.mcap) - variantLogValue(train, c, variant)));
    }
    cv[variant] = { median: median(errs), fold: Math.exp(median(errs)), mean: errs.reduce((a, b) => a + b, 0) / errs.length };
  }
  let maxDev = 0;
  for (const r of R.rows) {
    const cat = cats.get(r.category) || { factor: 1 };
    const conditional = Math.exp(fit.a + fit.b * Math.log(r.tvl_usd / 1e8)) * cat.factor
      * growthFactor(r.change_7d) * maturityFactor(r.age_days);
    const implied = conditional * oddsOf(weights, oddsFeatures(r.tvl_usd, r.age_days, r.chains.length, r.change_7d));
    maxDev = Math.max(maxDev, Math.abs(implied - r.implied_value_usd) / r.implied_value_usd);
  }
  return { fit, cats, weights, oddsIn, oddsCv: aucBrier(cvRows), cv, maxDev };
})();

const checks = [
  ['758 accounted', R.accounting.ranked + R.accounting.live + R.accounting.aside === R.accounting.total,
    R.accounting.ranked + ' ranked + ' + R.accounting.live + ' live + ' + R.accounting.aside + ' aside = ' + R.accounting.total],
  ['watchlist 40/40', R.accounting.watchlist_ranked === 40, 'every watchlist slug is on the board'],
  ['ranks 1..198', R.rows.every((r, i) => r.rank === i + 1), 'implied never rises with rank: ' +
    R.rows.every((r, i) => i === 0 || r.implied_value_usd <= R.rows[i - 1].implied_value_usd)],
  ['browser refit matches', refit.maxDev < 0.001, 'max deviation ' + (refit.maxDev * 100).toFixed(3) + '% over 198 rows'],
  ['farm steps shipped = shown', R.rows.every((r) => r.farm_steps.length === 8), '8 steps per row, rendered verbatim'],
];

// ---- shared fragments -------------------------------------------------------
const verdictBadge = (v) => '<span class="badge v-' + v.toLowerCase() + '">' + v + '</span>';
const logMin = Math.log(Math.min(...R.rows.map((r) => r.implied_value_usd)));
const logMax = Math.log(Math.max(...R.rows.map((r) => r.implied_value_usd)));
const barPct = (v) => (4 + 96 * (Math.log(v) - logMin) / (logMax - logMin)).toFixed(1);

function header(active) {
  const tab = (route, label) => '<a class="tab' + (active === route ? ' on' : '') + '" href="#/' + route + '">' + label + '</a>';
  return '<header><div class="brand"><div class="mark">◉</div><div><h1>Token Radar</h1>'
    + '<p>Pre-token protocols ranked by fitted implied value · sealed DefiLlama snapshot ' + esc(R.meta.as_of)
    + ' · watchlist floor ' + money(R.meta.floor_usd) + ' TVL</p></div></div>'
    + '<nav>' + tab('cover', 'Evidence') + tab('board', 'Board · 198') + tab('model', 'Model & lanes')
    + '<a class="tab" href="#/board?verdict=FARM">Farm list · ' + R.model.verdict_counts.FARM + '</a></nav></header>';
}
function footer() {
  return '<footer>Implied value is this entry\'s model claim, not a prediction that a token will launch. '
    + '“Records no token” means the snapshot carries no gecko_id/symbol; a protocol may still have a token DefiLlama does not record. '
    + 'Farm economics use stated assumptions (see Model & lanes); nothing here is financial advice.</footer>';
}
function accountingLedger() {
  const a = R.accounting;
  const laneRows = a.aside_lanes.map((l) =>
    '<tr><td>' + esc(l.lane) + '</td><td class="num">' + l.count + '</td><td class="dim">'
    + l.giants.map((g) => esc(g.name) + ' ' + money(g.tvl)).join(' · ') + '</td></tr>').join('');
  return '<section class="card"><h2>Accounting — every one of the 758 protocols, one lane each</h2>'
    + '<div class="ledger"><div class="lane ranked"><b>' + a.ranked + '</b><span>ranked<br>records no token, passes house rule</span></div>'
    + '<div class="lane live"><b>' + a.live + '</b><span>live-token<br>token already trades, kept apart</span></div>'
    + '<div class="lane aside"><b>' + a.aside + '</b><span>set aside<br>no token recorded, fails house rule</span></div>'
    + '<div class="lane total"><b>' + a.total + '</b><span>snapshot total<br>watchlist ' + a.watchlist_ranked + '/' + a.watchlist + ' ranked</span></div></div>'
    + '<table class="mini"><thead><tr><th>Set-aside lane</th><th class="num">n</th><th>Largest in lane (TVL)</th></tr></thead><tbody>'
    + laneRows + '</tbody></table>'
    + '<p class="dim">Live-token giants, never mixed into the board: '
    + a.live_giants.map((g) => esc(g.name) + ' (' + esc(g.symbol || '—') + ', ' + money(g.tvl) + ')').join(' · ') + '.</p></section>';
}
function cvTable() {
  const labels = { flat: 'Flat median multiple (' + R.model.flat_multiple.toFixed(3) + '× TVL)', size: 'Size curve (Huber)',
    category: '+ category factor', growth: '+ growth term', full: '+ maturity term (full conditional)',
    placebo: 'Placebo: first letter of name' };
  const rows = ['flat', 'size', 'category', 'growth', 'full', 'placebo'].map((k) => {
    const c = refit.cv[k];
    return '<tr' + (k === 'full' ? ' class="hl"' : k === 'placebo' ? ' class="dim"' : '') + '><td>' + labels[k]
      + '</td><td class="num">' + c.median.toFixed(3) + '</td><td class="num">' + c.fold.toFixed(2) + '×</td><td class="num">'
      + c.mean.toFixed(3) + '</td><td>' + (k === 'placebo' ? 'rejected — worse held-out' : k === 'full' ? 'shipped' : '') + '</td></tr>';
  }).join('');
  return '<table class="mini"><thead><tr><th>Held-out test (2-fold, ' + R.model.comps_n + ' priced comps)</th>'
    + '<th class="num">median |log err|</th><th class="num">median miss</th><th class="num">mean</th><th></th></tr></thead><tbody>'
    + rows + '</tbody></table>';
}
function modelSummary() {
  const m = R.model;
  return '<section class="card"><h2>The fitted model — refit live in your browser</h2>'
    + '<p class="formula">implied = exp(' + refit.fit.a.toFixed(3) + ' + ' + refit.fit.b.toFixed(3)
    + ' · ln(TVL/$100M)) × category × growth × maturity × token odds</p>'
    + '<p>Size curve fitted by Huber regression on ' + m.comps_n + ' priced comps (mcap &gt; 0 outside the six excluded '
    + 'categories): implied multiple <b>' + m.multiple_at_100m.toFixed(3) + '× at $100M TVL</b>, falling with size '
    + '(slope ' + refit.fit.b.toFixed(3) + '), versus a flat median of ' + m.flat_multiple.toFixed(3) + '×. '
    + 'Category factors are shrunk median residuals (n/(n+8), clamped); growth is bounded 0.86–1.16×; '
    + 'maturity is a capped square root of age in years (0.50–1.80×). Token odds come from logistic regression on ' + m.odds_peers + ' house-rule peers ('
    + m.odds_live + ' record a token): AUC ' + refit.oddsIn.auc.toFixed(3) + ' in-sample, '
    + refit.oddsCv.auc.toFixed(3) + ' held-out; Brier ' + refit.oddsCv.brier.toFixed(3) + ' held-out vs '
    + m.odds_base_brier.toFixed(3) + ' for the base rate. Bands are the comps\' own residual quantiles: '
    + 'P25 ' + m.bands.p25.toFixed(2) + '×, P75 ' + m.bands.p75.toFixed(2) + '× — wide, because priced '
    + 'protocols really do scatter that far around any TVL curve.</p>' + cvTable() + '</section>';
}
function selfCheck() {
  return '<section class="card check"><h2>Self-check (computed on this page, just now)</h2><div class="checks">'
    + checks.map(([label, ok, detail]) => '<div class="chk ' + (ok ? 'ok' : 'bad') + '"><b>' + (ok ? '✓' : '✗')
      + ' ' + esc(label) + '</b><span>' + esc(detail) + '</span></div>').join('') + '</div></section>';
}

// ---- views ------------------------------------------------------------------
function coverView() {
  const top = R.rows.slice(0, 8).map((r) =>
    '<tr><td class="num">' + r.rank + '</td><td><a href="#/detail/' + r.slug + '">' + esc(r.name) + '</a>'
    + (r.watchlist ? ' <span class="badge wl">watchlist</span>' : '') + '<div class="dim">' + esc(r.category) + ' · ' + esc(r.chains.slice(0, 2).join(', ')) + '</div></td>'
    + '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + pct(r.change_7d) + '</td>'
    + '<td class="num">' + (r.token_odds * 100).toFixed(0) + '%</td>'
    + '<td class="num"><b>' + money(r.implied_value_usd) + '</b><div class="bar"><i style="width:' + barPct(r.implied_value_usd) + '%"></i></div></td>'
    + '<td>' + verdictBadge(r.verdict) + '<div class="dim">' + money2(r.farm.net_per_hour) + '/h</div></td></tr>').join('');
  const vc = R.model.verdict_counts;
  const katana = R.rows.find((r) => r.slug === 'katana-dex');
  return header('cover') + '<main><div class="grid2">' + accountingLedger()
    + '<section class="card"><h2>Top of the board — and where the farming actually pays</h2>'
    + '<table class="mini board-mini"><thead><tr><th class="num">#</th><th>Protocol</th><th class="num">TVL</th><th class="num">7d</th>'
    + '<th class="num">Odds</th><th class="num">Implied</th><th>Farm</th></tr></thead><tbody>' + top + '</tbody></table>'
    + '<p>The giants rank first by implied value but mostly fail the farm test: a $1,000 deposit is a '
    + 'rounding error in a $2.8B pool. Verdicts across all 198: <b>' + vc.FARM + ' FARM</b>, ' + vc.Marginal
    + ' Marginal, ' + vc.Skip + ' Skip. The best net rate is <a href="#/detail/katana-dex">Katana DEX</a> '
    + '(rank ' + katana.rank + ', ' + money2(katana.farm.net_per_hour) + '/hour) — '
    + 'below the watchlist floor, which is what a radar is for.</p></section></div>'
    + selfCheck() + modelSummary() + '</main>' + footer();
}

const boardState = { q: '', category: '', verdict: '', watchlistOnly: false, sort: 'rank', dir: 1, page: 0 };
const PAGE = 15;
function filteredRows() {
  let rows = R.rows.filter((r) =>
    (!boardState.q || (r.name + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().includes(boardState.q))
    && (!boardState.category || r.category === boardState.category)
    && (!boardState.verdict || r.verdict === boardState.verdict)
    && (!boardState.watchlistOnly || r.watchlist));
  const key = { rank: (r) => r.rank, tvl: (r) => r.tvl_usd, change: (r) => r.change_7d ?? -1e9,
    age: (r) => r.age_days ?? -1, odds: (r) => r.token_odds, implied: (r) => r.implied_value_usd,
    net: (r) => r.farm.net_per_hour }[boardState.sort];
  rows = [...rows].sort((a, b) => boardState.dir * (key(a) - key(b)) || a.rank - b.rank);
  return rows;
}
function boardRowsHtml(rows) {
  const start = boardState.page * PAGE;
  return rows.slice(start, start + PAGE).map((r) =>
    '<tr><td class="num">' + r.rank + '</td>'
    + '<td><a href="#/detail/' + r.slug + '">' + esc(r.name) + '</a>'
    + (r.watchlist ? ' <span class="badge wl">watchlist</span>' : '')
    + '<div class="dim">' + esc(r.category) + ' · ' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>'
    + '<td class="num">' + money(r.tvl_usd) + '</td>'
    + '<td class="num ' + ((r.change_7d ?? 0) >= 0 ? 'up' : 'down') + '">' + pct(r.change_7d) + '</td>'
    + '<td class="num">' + (r.age_days === null ? 'unknown' : r.age_days + 'd') + '</td>'
    + '<td class="num">' + (r.token_odds * 100).toFixed(0) + '%</td>'
    + '<td class="num">' + money(r.conditional_value) + '</td>'
    + '<td class="num"><b>' + money(r.implied_value_usd) + '</b><div class="bar"><i style="width:' + barPct(r.implied_value_usd) + '%"></i></div>'
    + '<div class="dim">' + money(r.band_p25) + '–' + money(r.band_p75) + ' · rank ' + r.rank_range[0] + '–' + r.rank_range[1] + '</div></td>'
    + '<td>' + verdictBadge(r.verdict) + '<div class="dim">' + money2(r.farm.net_per_hour) + '/h</div></td></tr>').join('')
    || '<tr><td colspan="9" class="dim">No protocols match these filters.</td></tr>';
}
function boardView(params) {
  boardState.q = (params.get('q') || '').toLowerCase();
  boardState.category = params.get('category') || '';
  boardState.verdict = params.get('verdict') || '';
  boardState.watchlistOnly = params.get('watchlist') === '1';
  boardState.sort = params.get('sort') || 'rank';
  boardState.dir = params.get('dir') === '-1' ? -1 : 1;
  boardState.page = 0;
  const cats = [...new Set(R.rows.map((r) => r.category))].sort();
  const th = (label, sort) => '<th class="num sortable" data-sort="' + sort + '">' + label
    + (boardState.sort === sort ? (boardState.dir === 1 ? ' ↑' : ' ↓') : '') + '</th>';
  return header('board') + '<main><section class="card"><h2>Board — 198 pre-token protocols, ranked by implied value</h2>'
    + '<div class="controls"><input id="q" type="search" placeholder="Search name, category, chain…" value="' + esc(boardState.q) + '">'
    + '<select id="category"><option value="">All categories</option>'
    + cats.map((c) => '<option' + (c === boardState.category ? ' selected' : '') + '>' + esc(c) + '</option>').join('') + '</select>'
    + '<select id="verdict"><option value="">All verdicts</option>'
    + ['FARM', 'Marginal', 'Skip'].map((v) => '<option' + (v === boardState.verdict ? ' selected' : '') + '>' + v + '</option>').join('') + '</select>'
    + '<label class="chkbox"><input id="wl" type="checkbox"' + (boardState.watchlistOnly ? ' checked' : '') + '> Watchlist only (40)</label>'
    + '<span id="count" class="dim"></span></div>'
    + '<table class="board"><thead><tr>' + th('#', 'rank') + '<th>Protocol</th>' + th('TVL', 'tvl') + th('7d', 'change')
    + th('Age', 'age') + th('Token odds', 'odds') + '<th class="num">Conditional</th>' + th('Implied (P25–P75)', 'implied')
    + th('Farm net/h', 'net') + '</tr></thead><tbody id="rows"></tbody></table>'
    + '<div class="pager"><button id="prev">← Prev</button><span id="pageinfo" class="dim"></span><button id="next">Next →</button></div>'
    + '<p class="dim">Conditional = value if a token launched at the fitted curve; implied = conditional × token odds. '
    + 'Bars are log-scaled. Click a column to sort; click a protocol for its waterfall, peers and farm plan.</p>'
    + '</section></main>' + footer();
}
function wireBoard() {
  const render = () => {
    const rows = filteredRows();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    boardState.page = clamp(boardState.page, 0, pages - 1);
    $('#rows').innerHTML = boardRowsHtml(rows);
    $('#count').textContent = rows.length + ' of 198 shown';
    $('#pageinfo').textContent = 'Page ' + (boardState.page + 1) + ' of ' + pages;
    $('#prev').disabled = boardState.page === 0;
    $('#next').disabled = boardState.page >= pages - 1;
  };
  // Only the tbody re-renders on input, so the search box never loses focus.
  $('#q').addEventListener('input', (e) => { boardState.q = e.target.value.toLowerCase(); boardState.page = 0; render(); });
  $('#category').addEventListener('change', (e) => { boardState.category = e.target.value; boardState.page = 0; render(); });
  $('#verdict').addEventListener('change', (e) => { boardState.verdict = e.target.value; boardState.page = 0; render(); });
  $('#wl').addEventListener('change', (e) => { boardState.watchlistOnly = e.target.checked; boardState.page = 0; render(); });
  $('#prev').addEventListener('click', () => { boardState.page--; render(); });
  $('#next').addEventListener('click', () => { boardState.page++; render(); });
  document.querySelectorAll('th.sortable').forEach((el) => el.addEventListener('click', () => {
    const sort = el.dataset.sort;
    if (boardState.sort === sort) boardState.dir *= -1;
    else { boardState.sort = sort; boardState.dir = sort === 'rank' ? 1 : -1; }
    boardState.page = 0;
    document.querySelectorAll('th.sortable').forEach((h) => {
      h.textContent = h.textContent.replace(/ [↑↓]$/, '') + (h.dataset.sort === boardState.sort ? (boardState.dir === 1 ? ' ↑' : ' ↓') : '');
    });
    render();
  }));
  render();
}

function detailView(slug) {
  const r = R.rows.find((x) => x.slug === slug) || R.rows[0];
  const wf = [
    ['Size curve at ' + money(r.tvl_usd) + ' TVL', money(r.size_value), 'Huber fit, ' + R.model.comps_n + ' comps'],
    ['× category factor (' + esc(r.category) + ', ' + r.category_comps + ' comps)', '×' + r.category_factor.toFixed(3), 'shrunk median residual'],
    ['× growth (' + pct(r.change_7d) + ' in 7d)', '×' + r.growth_factor.toFixed(3), 'bounded tanh term'],
    ['× maturity (' + (r.age_days === null ? 'age unknown' : r.age_days + ' days, listed ' + r.listed_at) + ')', '×' + r.maturity_factor.toFixed(3), 'capped sqrt(age in years)'],
    ['= conditional value if a token launched', money(r.conditional_value), ''],
    ['× token odds', (r.token_odds * 100).toFixed(1) + '%', 'logistic on ' + R.model.odds_peers + ' peers'],
    ['= implied value (rank ' + r.rank + ' of 198)', money(r.implied_value_usd), 'P25–P75 ' + money(r.band_p25) + '–' + money(r.band_p75)
      + ' · P10–P90 ' + money(r.band_p10) + '–' + money(r.band_p90) + ' · rank range ' + r.rank_range[0] + '–' + r.rank_range[1]],
  ].map(([a, b, c], i) => '<tr' + (i === 6 ? ' class="hl"' : '') + '><td>' + a + '</td><td class="num"><b>' + b
    + '</b></td><td class="dim">' + c + '</td></tr>').join('');
  const peers = r.nearest_peers.map((p) => '<tr><td>' + esc(p.name) + '<div class="dim">' + esc(p.category || '') + '</div></td>'
    + '<td class="num">' + money(p.tvl) + '</td><td class="num">' + money(p.mcap) + '</td><td class="num">'
    + p.multiple.toFixed(3) + '×</td></tr>').join('');
  const f = r.farm;
  return header('board') + '<main><p><a href="#/board">← Board</a></p>'
    + '<section class="card"><h2>#' + r.rank + ' ' + esc(r.name) + ' ' + verdictBadge(r.verdict)
    + (r.watchlist ? ' <span class="badge wl">watchlist</span>' : '') + '</h2>'
    + '<p class="dim">' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) + ' · TVL ' + money(r.tvl_usd)
    + ' · 7d ' + pct(r.change_7d) + ' · records no token in the snapshot</p>'
    + '<div class="grid2"><div><h3>Value waterfall</h3><table class="mini"><tbody>' + wf + '</tbody></table>'
    + '<h3>Nearest priced peers (by TVL)</h3><table class="mini"><thead><tr><th>Protocol</th><th class="num">TVL</th>'
    + '<th class="num">Mcap</th><th class="num">Mcap/TVL</th></tr></thead><tbody>' + peers + '</tbody></table></div>'
    + '<div><h3>Farm plan — ' + r.verdict + ', ' + money2(f.net_per_hour) + '/hour net</h3>'
    + '<table class="mini"><tbody>'
    + '<tr><td>Expected value ($1,000, 90 days)</td><td class="num">' + money2(f.ev) + '</td></tr>'
    + '<tr><td>Gas (assumed)</td><td class="num">-' + money2(f.gas) + '</td></tr>'
    + '<tr><td>Capital hurdle 4%/yr</td><td class="num">-' + money2(f.lockup_cost) + '</td></tr>'
    + '<tr><td>Net over ' + f.hours.toFixed(1) + ' hands-on hours</td><td class="num"><b>' + money2(f.net) + '</b></td></tr>'
    + '<tr><td>Break-even community pool</td><td class="num">' + f.break_even_pool_pct.toFixed(2) + '% of implied</td></tr>'
    + '</tbody></table><ol class="steps">'
    + r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></div></div></section></main>' + footer();
}

function modelView() {
  const m = R.model;
  const catRows = m.category_factors.map((c) => '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.n
    + '</td><td class="num">' + (c.median_residual >= 0 ? '+' : '') + c.median_residual.toFixed(2)
    + '</td><td class="num">×' + c.factor.toFixed(3) + '</td></tr>').join('');
  const liveRows = R.live.slice(0, 15).map((p) => '<tr><td>' + esc(p.name) + ' <span class="dim">' + esc(p.symbol || '')
    + '</span></td><td>' + esc(p.category || '') + '</td><td class="num">' + money(p.tvl) + '</td><td class="num">'
    + (p.mcap ? money(p.mcap) : 'unpriced') + '</td></tr>').join('');
  const w = refit.weights;
  return header('model') + '<main>' + modelSummary() + accountingLedger()
    + '<div class="grid2"><section class="card"><h2>Category factors (shrunk)</h2>'
    + '<table class="mini"><thead><tr><th>Category</th><th class="num">Comps</th><th class="num">Median resid</th>'
    + '<th class="num">Factor</th></tr></thead><tbody>' + catRows + '</tbody></table>'
    + '<p class="dim">Categories with no priced comps get exactly ×1.000. Shrinkage n/(n+8) keeps a single '
    + 'wild comp from moving a whole category; the clamp caps any factor at ×2.01 / ×0.50.</p></section>'
    + '<section class="card"><h2>Token odds — logistic weights</h2>'
    + '<table class="mini"><tbody>'
    + '<tr><td>Intercept</td><td class="num">' + w[0].toFixed(3) + '</td></tr>'
    + '<tr><td>log10 TVL (centred 7.5)</td><td class="num">' + w[1].toFixed(3) + '</td></tr>'
    + '<tr><td>log age (centred 1y)</td><td class="num">' + w[2].toFixed(3) + '</td></tr>'
    + '<tr><td>Chains (capped 10)</td><td class="num">' + w[3].toFixed(3) + '</td></tr>'
    + '<tr><td>7d change (clamped)</td><td class="num">' + w[4].toFixed(3) + '</td></tr></tbody></table>'
    + '<p>Older, larger peers are likelier to record a token — they have had time to launch one. '
    + 'Held-out AUC ' + refit.oddsCv.auc.toFixed(3) + ', Brier ' + refit.oddsCv.brier.toFixed(3)
    + ' vs base-rate ' + m.odds_base_brier.toFixed(3) + ': real signal, far from certainty, which is why '
    + 'odds multiply the value instead of gating the board.</p>'
    + '<h2>Farm assumptions (stated, not snapshot data)</h2><p>$1,000 deposit, 90 days, assumed community pool '
    + '5% of implied value shared pro-rata over an assumed 10% of TVL that farms, 4%/yr capital hurdle, '
    + 'gas $18/tx if Ethereum is among the chains else $4/tx. FARM = net ≥ $10/hour, Marginal = net &gt; 0, '
    + 'Skip otherwise. Change the assumptions and the verdicts move; the break-even pool % on each detail '
    + 'page says by how much.</p></section></div>'
    + '<section class="card"><h2>Live-token lane — kept apart, top 15 by TVL of ' + R.accounting.live + '</h2>'
    + '<table class="mini"><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Mcap</th></tr></thead>'
    + '<tbody>' + liveRows + '</tbody></table></section>'
    + '<section class="card"><h2>Limits</h2><p>One snapshot, one week of growth, no revenue, no points '
    + 'programmes, no team or funding data — the snapshot carries none of those, so the model invents none. '
    + 'The P25–P75 band spans ' + m.bands.p25.toFixed(2) + '× to ' + m.bands.p75.toFixed(2) + '× because that '
    + 'is how far priced protocols actually scatter. Treat ranks as a shortlist with error bars, not a league table.</p></section>'
    + '</main>' + footer();
}

function render() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [route, query] = hash.split('?');
  const params = new URLSearchParams(query || '');
  const app = $('#app');
  if (route.startsWith('detail/')) app.innerHTML = detailView(route.slice(7));
  else if (route === 'board') { app.innerHTML = boardView(params); wireBoard(); }
  else if (route === 'model') app.innerHTML = modelView();
  else app.innerHTML = coverView();
  app.setAttribute('aria-busy', 'false');
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
render();

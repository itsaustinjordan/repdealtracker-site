/* Deal Tracker Admin v3, Trends: how scans, cost, speed and signups move over
   the last 30 days. Registers as 'trends' and 'stats' (the old address) in
   DT.screens (core.js), lit as Trends in the shell. The sentence, the Scans
   chart and Signups use daily_series; cost, speed and the day table come from
   scan_stats and health_stats. All three bucket by Eastern day. Three reads
   (scan_stats, health_stats, daily_series), each with its own loading and failed state. The latency and prompt tables moved here
   from Stats; the failures feed lives in Problems. Loaded after shell.js. */
(() => {
'use strict';
const {
  state, adminApi, el, intFmt, pctFmt, num, buildTable, lineChart, zeroFillDays, emptyState,
} = window.DT;

const DAYS = 30;
const CHART_W = () => (window.innerWidth < 1200 ? 340 : 560);
const plural = (n, one, many) => (n === 1 ? one : many);
const dayWord = (key) => new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

// ---------------------------------------------------------------------------
// Reads: { s: 'loading' | 'ok' | 'err', v }
// ---------------------------------------------------------------------------
const part = () => ({ s: 'loading', v: null });
const T = { scan: part(), health: part(), series: part() };
let page = null;

const WORKS = {
  scan: async () => {
    const resp = await adminApi('scan_stats', { days: DAYS });
    return zeroFillDays(resp && Array.isArray(resp.days) ? resp.days : [], DAYS, 'date', blank).map(dayOf);
  },
  health: async () => {
    const resp = await adminApi('health_stats', { days: DAYS });
    return {
      daily: zeroFillDays(resp && Array.isArray(resp.daily) ? resp.daily : [], DAYS, 'date', (key) => ({ date: key, p50_duration_ms: null, p95_duration_ms: null })),
      byVersion: resp && Array.isArray(resp.by_version) ? resp.by_version : [],
    };
  },
  series: async () => {
    const resp = await adminApi('daily_series', { days: DAYS });
    return resp && Array.isArray(resp.days) ? resp.days.slice().sort((a, b) => String(a.day).localeCompare(String(b.day))) : [];
  },
};

async function load(key) {
  const p = (T[key] = part());
  paint();
  try {
    p.v = await WORKS[key]();
    p.s = 'ok';
  } catch (e) {
    if (e.handled) return;
    p.s = 'err';
  }
  if (T[key] === p) paint();
}
const loadAll = () => Object.keys(WORKS).forEach(load);

function blank(key) {
  return {
    date: key, total: 0, success: 0, parse_fail: 0, api_fail: 0,
    blocked_quota: 0, blocked_kill_switch: 0, blocked_budget: 0, recovered_count: 0,
    input_tokens: 0, output_tokens: 0, est_cost_usd: null,
  };
}

// One day, counted the way the old Stats counted it. Blocked is everything that is
// not a success or a failure, so a blocked status the panel does not know yet is
// still counted; the named counters only split the reason.
const dayOf = (r) => ({
  date: r.date,
  total: num(r.total),
  success: num(r.success),
  failures: num(r.parse_fail) + num(r.api_fail),
  blocked: Math.max(0, num(r.total) - num(r.success) - num(r.parse_fail) - num(r.api_fail)),
  bQuota: num(r.blocked_quota),
  bKill: num(r.blocked_kill_switch),
  bBudget: num(r.blocked_budget),
  recovered: num(r.recovered_count != null ? r.recovered_count : r.recovered),
  tokensIn: num(r.input_tokens),
  tokensOut: num(r.output_tokens),
  cost: r.est_cost_usd == null ? null : Number(r.est_cost_usd),
});

const sum = (days, k) => days.reduce((n, d) => n + d[k], 0);
const costOf = (days) => (days.some((d) => d.cost != null) ? days.reduce((n, d) => n + (d.cost || 0), 0) : null);
const dollars = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const median = (xs) => { const a = xs.slice().sort((p, q) => p - q); return a.length ? a[Math.floor((a.length - 1) / 2)] : null; };

// One Eastern day from daily_series: what worked, what failed, what was stopped before it ran.
const eastern = (v) => v.map((d) => {
  const failed = num(d.failed);
  return { date: String(d.day).slice(0, 10), worked: Math.max(0, num(d.extractions) - failed), failed, stopped: num(d.blocked), signups: num(d.signups) };
});

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const skeleton = (w) => el('span', { class: 'skeleton tr-sk', style: w ? 'width:' + w + 'px' : null });
const retry = (key) => el('button', { class: 'tr-retry', type: 'button', onclick: () => load(key) }, 'Try again');
const failed = (key) => el('p', { class: 'tr-state' }, 'Could not load. ', retry(key));
const waiting = () => [skeleton(120), el('br'), skeleton()];

// One card: its title, its one figure, its picture and the words that explain it.
function chartCard(title, key, build) {
  const r = T[key];
  const card = el('section', { class: 'tr-card' }, el('h3', { text: title }));
  if (r.s === 'loading') card.append(...waiting());
  else if (r.s === 'err') card.append(failed(key));
  else card.append(...build(r.v));
  return card;
}
const figure = (big, small) => el('div', { class: 'tr-fig' }, el('b', { text: big }), small ? el('small', { text: small }) : null);
const words = (text) => el('p', { class: 'tr-why', text });

// One bar a day, the last one lit: a plain picture where a line would add nothing.
function bars(days, valueOf, label) {
  const max = Math.max(...days.map(valueOf), 0);
  const strip = el('div', { class: 'tr-bars', role: 'img', 'aria-label': label },
    days.map((d, i) => {
      const v = valueOf(d);
      return el('i', {
        class: i === days.length - 1 ? 'now' : null,
        style: 'height:' + (max > 0 ? Math.max(v > 0 ? 3 : 1, Math.round((v / max) * 100)) : 1) + '%',
        title: dayWord(d.key) + ': ' + d.say(v),
      });
    }));
  return el('div', {}, strip, el('div', { class: 'tr-axis' }, el('span', { text: dayWord(days[0].key) }), el('span', { text: dayWord(days[days.length - 1].key) })));
}

function blockedCell(d) {
  const cell = el('span', {}, intFmt(d.blocked));
  if (d.blocked > 0) {
    const bits = [];
    if (d.bQuota) bits.push(intFmt(d.bQuota) + ' at the daily limit');
    if (d.bKill) bits.push(intFmt(d.bKill) + ' with scanning off');
    if (d.bBudget) bits.push(intFmt(d.bBudget) + ' over the budget');
    const other = d.blocked - d.bQuota - d.bKill - d.bBudget;
    if (other > 0) bits.push(intFmt(other) + ' other');
    if (bits.length) cell.append(el('span', { class: 'cell-sub', text: bits.join(', ') }));
  }
  return cell;
}

// ---------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------
function leadLine() {
  const r = T.series;
  if (r.s === 'loading') return skeleton(260);
  if (r.s === 'err') return null;
  const d = eastern(r.v);
  const worked = sum(d, 'worked');
  const failed = sum(d, 'failed');
  const stopped = sum(d, 'stopped');
  const cost = T.scan.s === 'ok' ? costOf(T.scan.v) : null;
  return el('span', {}, intFmt(worked + failed + stopped) + ' scan attempts in the last ' + DAYS + ' days. ' + intFmt(worked) + ' worked, '
    + intFmt(failed) + ' failed and ' + intFmt(stopped) + ' were stopped before they ran.'
    + (cost == null ? '' : ' Estimated cost ' + dollars(cost) + '.'));
}

const scansCard = () => chartCard('Scan attempts', 'series', (v) => {
  const d = eastern(v);
  return [
    figure(intFmt(sum(d, 'worked') + sum(d, 'failed') + sum(d, 'stopped')), 'attempts in ' + DAYS + ' days'),
    lineChart([
      { label: 'Worked', color: 'var(--success)', area: true, points: d.map((r) => ({ x: r.date, y: r.worked })) },
      { label: 'Failed', color: 'var(--danger)', points: d.map((r) => ({ x: r.date, y: r.failed })) },
      { label: 'Stopped', color: 'var(--warning)', points: d.map((r) => ({ x: r.date, y: r.stopped })) },
    ], { height: 220, width: CHART_W(), fontSize: 12, xFormat: dayWord, labels: 4 }),
    words('Each day: scans that worked, scans that failed (the photo could not be read, or the reading service failed), and attempts stopped before they ran (the daily limit, scanning off or the budget). Days are Eastern time.'),
    words('One attempt can hold several scans. Today counts each scan that reads, the way free scans and the daily limit do.'),
  ];
});

const costCard = () => chartCard('Cost', 'scan', (d) => {
  const cost = costOf(d);
  return [
    figure(cost == null ? 'No cost figure yet' : dollars(cost), cost == null ? null : 'estimated, ' + DAYS + ' days'),
    bars(d.map((r) => ({ key: r.date, c: r.cost || 0, say: (v) => dollars(v) })), (x) => x.c, 'Estimated cost for each of the last ' + DAYS + ' days'),
    words('Estimated Claude cost per day, from token counts at current prices. A day with usage the price list could not cost counts as nothing here.'),
  ];
});

const speedCard = () => chartCard('Speed', 'health', (h) => {
  const typical = median(h.daily.filter((r) => r.p50_duration_ms != null).map((r) => num(r.p50_duration_ms)));
  const slow = median(h.daily.filter((r) => r.p95_duration_ms != null).map((r) => num(r.p95_duration_ms)));
  return [
    typical == null ? figure('No scans yet') : figure((typical / 1000).toFixed(1) + 's', 'a typical scan over ' + DAYS + ' days. The slowest 1 in 20 took ' + (slow / 1000).toFixed(1) + 's.'),
    lineChart([
      { label: 'Typical', color: 'var(--accent)', points: h.daily.map((r) => ({ x: r.date, y: num(r.p50_duration_ms) / 1000 })) },
      { label: 'Slowest 1 in 20', color: 'var(--text-2)', points: h.daily.map((r) => ({ x: r.date, y: num(r.p95_duration_ms) / 1000 })) },
    ], { height: 200, width: CHART_W(), fontSize: 12, xFormat: dayWord, labels: 4, yFormat: (v) => v.toFixed(1) + 's' }),
    words('How long the model takes per scan. A gap is a day with no scans.'),
  ];
});

const signupsCard = () => chartCard('Signups', 'series', (v) => {
  const days = eastern(v);
  const total = sum(days, 'signups');
  return [
    figure(intFmt(total), plural(total, 'new rep', 'new reps') + ' in ' + days.length + ' days'),
    bars(days.map((d) => ({ key: d.date, n: d.signups, say: (x) => x + ' ' + plural(x, 'new rep', 'new reps') })), (x) => x.n, 'New reps for each of the last ' + days.length + ' days'),
    words('New reps each day. Days are Eastern time.'),
  ];
});

// Attempts stopped before they ran never reached a model, so they are not counted here.
const promptsCard = () => chartCard('By prompt and model', 'health', (h) => {
  const rows = h.byVersion.filter((v) => v.model);
  const rest = [words('The success rate for each prompt and model pair. Watch it when the prompt or the model changes.')];
  if (!rows.length) return rest.concat(emptyState('No scans in this window', 'This fills in once scans run.'));
  return rest.concat(buildTable(
    [{ label: 'Prompt' }, { label: 'Model' }, { label: 'Scans', cls: 'num' }, { label: 'Success rate', cls: 'num' }, { label: 'Recovered', cls: 'num' }, { label: 'Avg tokens in', cls: 'num' }, { label: 'Avg tokens out', cls: 'num' }],
    rows.map((v) => ({
      cells: [v.prompt_version || 'None', v.model, intFmt(v.total), pctFmt(v.success_rate),
        intFmt(v.recovered_count), intFmt(v.avg_input_tokens), intFmt(v.avg_output_tokens)],
    }))));
});

// One row a day on the phone; the Mac adds what was stopped and the tokens.
function dayCard() {
  return chartCard('Day by day', 'scan', (d) => {
    const mac = ' tr-mac';
    const tfoot = el('tfoot', {}, el('tr', {},
      el('th', { text: 'Total' }),
      el('td', { class: 'num', text: intFmt(sum(d, 'total')) }),
      el('td', { class: 'num', text: intFmt(sum(d, 'success')) }),
      el('td', { class: 'num', text: intFmt(sum(d, 'failures')) }),
      el('td', { class: 'num' + mac }, blockedCell({ blocked: sum(d, 'blocked'), bQuota: sum(d, 'bQuota'), bKill: sum(d, 'bKill'), bBudget: sum(d, 'bBudget') })),
      el('td', { class: 'num' + mac, text: intFmt(sum(d, 'recovered')) }),
      el('td', { class: 'num', text: costOf(d) == null ? 'None' : dollars(costOf(d)) }),
      el('td', { class: 'num' + mac, text: intFmt(sum(d, 'tokensIn')) }),
      el('td', { class: 'num' + mac, text: intFmt(sum(d, 'tokensOut')) })));
    // newest first, so today is the first row
    return [
      words('Failed means the scan ran but gave no usable result. Stopped means it never ran. Recovered failed once and worked on the automatic retry. Cost is an estimate, and a day with no figure had usage the price list could not cost.'),
      buildTable(
        [{ label: 'Day' }, { label: 'Attempts', cls: 'num' }, { label: 'Worked', cls: 'num' }, { label: 'Failed', cls: 'num' },
          { label: 'Stopped', cls: 'num' + mac }, { label: 'Recovered', cls: 'num' + mac }, { label: 'Cost', cls: 'num' }, { label: 'Tokens in', cls: 'num' + mac }, { label: 'Tokens out', cls: 'num' + mac }],
        d.slice().reverse().map((r) => ({
          cells: [dayWord(r.date), intFmt(r.total), intFmt(r.success), intFmt(r.failures),
            blockedCell(r), intFmt(r.recovered), r.cost == null ? (r.total ? 'None' : '') : dollars(r.cost), intFmt(r.tokensIn), intFmt(r.tokensOut)],
        })), { tfoot, noCollapse: true }),
    ];
  });
}

// ===========================================================================
// Registration
// ===========================================================================
function paint() {
  if (!page || !page.isConnected) return;
  page.replaceWith(viewTrends());
}

function viewTrends() {
  const lead = leadLine();
  page = el('div', { class: 'tr-page' },
    el('div', { class: 'tr-head' }, el('h1', { text: 'Trends' })),
    lead ? el('p', { class: 'tr-lead' }, lead) : null,
    el('div', { class: 'tr-grid' }, scansCard(), costCard(), speedCard(), signupsCard()),
    promptsCard(),
    dayCard());
  return page;
}

const trends = {
  nav: 'trends',
  view: viewTrends,
  onRoute() {
    if (state.view === 'panel') loadAll();
  },
};
window.DT.screens.trends = trends;
window.DT.screens.stats = trends;
})();

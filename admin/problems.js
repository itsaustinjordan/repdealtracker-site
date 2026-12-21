/* Deal Tracker Admin v3 — Problems. What went wrong, grouped by cause: plain
   English first, the reps next, the technical text last. A second, quieter
   list holds what the app stopped on purpose. Registers in DT.screens
   (core.js). Each read keeps its own loading, ready and failed state, so a
   failure never shows as a zero. Loaded after shell.js. Days are Eastern. */
(() => {
'use strict';
const { state, adminApi, el, intFmt, icon, initialsOf, ET, render, setBadge, DEMO_NAME } = window.DT;

const TTL = 60 * 1000;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const SHOWN_PEOPLE = 5;
const STUCK_AT = 3;
const MESSAGE_MAX = 50; // reps one message form takes
const PERIODS = [['today', 'Today'], ['7', '7 days'], ['30', '30 days']];
const WHEN = { today: 'today', 7: 'this week', 30: 'in the last 30 days' };
const KEEP = 'dt-problems-keep'; // sessionStorage: the view he left for a rep, for the Back link
const FIX_LABEL = 'Copy the details for a fix';
// The limits, in the order they read, each as it is named when nobody hit it.
const LIMITS = [
  ['blocked_entitlement', 'the free scan limit'],
  ['blocked_quota', 'the daily scan limit'],
  ['blocked_kill_switch', 'the scanning switch'],
  ['blocked_budget', 'the monthly budget'],
];

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------
const plural = (n, one, many) => (n === 1 ? one : many);
const nameOf = (u) => (u.is_demo ? DEMO_NAME : [u.name, u.email].find((x) => typeof x === 'string' && x.trim()) || 'A rep');

// SHARED with today.js: etDay, etMonthDay, weekdayName, clockTime, daysBack.
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
const etMonthDay = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });
const weekdayName = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
const daysBack = (iso, todayKey) => Math.round((Date.parse(todayKey) - Date.parse(etDay(iso))) / 86400000);
function clockTime(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' })
    .replace(' AM', ' am').replace(' PM', ' pm');
}

// "40 minutes ago", then "today at 2:15 pm", "Tuesday", "Nov 13".
function when(iso) {
  const mins = Math.max(1, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 60) return mins + ' ' + plural(mins, 'minute', 'minutes') + ' ago';
  const back = daysBack(iso, etDay(new Date().toISOString()));
  if (back === 0) return 'today at ' + clockTime(iso);
  return back < 7 ? weekdayName(etDay(iso)) : etMonthDay(iso);
}

// SHARED with today.js: newSince (and causeKey). A cause is new only if the
// 30-day read first saw it at or after the newest update (within the last
// week). Null when that cannot be told.
const causeKey = (p) => p.source + '|' + p.cause + '|' + (p.detail || '');
function newSince(phones, recent) {
  const latest = phones.s === 'ok' ? phones.v.map((u) => u.update_created_at).filter(Boolean).sort().pop() : null;
  if (!latest || Date.now() - Date.parse(latest) > WEEK || recent.s !== 'ok') return null;
  const earliest = new Map();
  for (const p of recent.v.problems) {
    const k = causeKey(p);
    if (!earliest.has(k) || p.first_at < earliest.get(k)) earliest.set(k, p.first_at);
  }
  return { latest, isNew: (p) => p.source === 'app' && Date.parse(earliest.get(causeKey(p)) || p.first_at) >= Date.parse(latest) };
}

// One cause per title, as Today counts: the rows the server splits by detail
// join up, times summed, a rep counted once with his times and last time. Rows
// (g.people; the demo account is apart in g.demo, its times counted but not a
// rep). Rows that differ in meaning show the one with the most times; each code and its
// count stay in the technical text. A cause is dealt with when it has an open
// mark and none of its rows happened after the newest mark; again when one did.
function groupsOf(problems, since) {
  const by = new Map();
  for (const p of problems) {
    const x = p.explain;
    const g = by.get(x.title) || {
      key: x.title, kind: x.kind, source: p.source, title: x.title, meaning: x.meaning, next: x.next, cause: p.cause,
      events: 0, people: new Map(), demo: null, versions: new Set(), first: p.first_at, last: p.last_at, fresh: false, rows: [], top: 0,
    };
    if (p.events > g.top) Object.assign(g, { top: p.events, meaning: x.meaning, next: x.next, cause: p.cause });
    g.events += p.events;
    for (const q of p.people_events) {
      const had = q.is_demo ? g.demo : g.people.get(q.user_id);
      const now = had ? Object.assign({}, had, { events: had.events + q.events, last_at: q.last_at > had.last_at ? q.last_at : had.last_at }) : q;
      if (q.is_demo) g.demo = now; else g.people.set(q.user_id, now);
    }
    for (const u of p.updates) if (u.app_version) g.versions.add(u.app_version);
    if (p.first_at < g.first) g.first = p.first_at;
    if (p.last_at > g.last) g.last = p.last_at;
    g.fresh = g.fresh || !!(since && since.isNew(p));
    g.rows.push(p);
    by.set(x.title, g);
  }
  for (const g of by.values()) {
    g.markedAt = g.rows.map((p) => p.mark && p.mark.marked_at).filter(Boolean).sort().pop() || null;
    g.dealt = !!g.markedAt && g.rows.every((p) => p.last_at <= g.markedAt);
    g.again = !!g.markedAt && !g.dealt;
  }
  return [...by.values()];
}

// "3 reps", "3 reps and the demo account", "the demo account": who a cause hit.
const repsWord = (n) => n + ' ' + plural(n, 'rep', 'reps');
const whoHit = (g) => [g.people.size ? repsWord(g.people.size) : '', g.demo ? 'the demo account' : ''].filter(Boolean).join(' and ') || 'no rep named';
window.DT.whoHit = whoHit;

// One rule for every period. Red, needs a look: new since the newest update; the
// app closed by itself in the last 7 days; two reps or more today; a rep with
// three failed scans in a row today. Amber: three times or more in the last 7
// days. Every red card carries its reason as its tag (a crash's title is its own).
// A cause dealt with is plain and last; one that happened again is red. `c` holds
// what the other periods say: reps today, times this week, streaks.
function judge(g, c, since) {
  if (g.dealt) return { tone: '', rank: 4, tag: null };
  if (g.again) return { tone: 'bad', rank: 1, tag: 'Again since ' + etMonthDay(g.markedAt) };
  if (g.fresh && since) return { tone: 'bad', rank: 0, tag: 'New since the ' + etMonthDay(since.latest) + ' update' };
  if (g.rows.some((p) => p.source === 'app' && p.cause === 'fatal') && Date.now() - Date.parse(g.last) <= WEEK) return { tone: 'bad', rank: 1, tag: null };
  const s = c.streak.get(g.title);
  if (s) return { tone: 'bad', rank: 1, tag: s.name + ', ' + s.n + ' in a row' };
  const today = c.today.get(g.title) || 0;
  if (today >= 2) return { tone: 'bad', rank: 1, tag: today + ' reps today' };
  if ((c.week.get(g.title) || 0) >= 3) return { tone: 'warn', rank: 2, tag: null };
  return { tone: '', rank: 3, tag: null };
}

// Red first (a new cause before the others), then amber, then plain, newest first inside each.
const byRank = (a, b) => a.rank - b.rank || Date.parse(b.last) - Date.parse(a.last);

// The update and the build each app row happened on, for the technical text.
const updateLines = (g) => g.rows.flatMap((p) => p.updates.map((u) => 'update ' + (u.update_id || 'built in') + ' · app ' + (u.app_version || 'unknown')
  + ' · ' + u.events + ' ' + plural(u.events, 'time', 'times')));

// One row per update the cause happened on ("Dec 9 update", its build and its share of the
// times); the updates it never happened on fold into one "and older" row, from the phones read.
function updateRows(g) {
  // one row per day an update came out; a phone on the built-in version has its own
  const dayOf = (id, at) => (!id ? 'built-in' : at ? etDay(at) : 'id:' + id);
  const atOf = new Map();
  const items = new Map();
  const item = (key) => { if (!items.has(key)) items.set(key, { key, at: '', phones: 0, events: 0, builds: new Set(), hit: false }); return items.get(key); };
  for (const u of ok('phones') ? reads.phones.v : []) {
    atOf.set(u.update_id, u.update_created_at || '');
    const x = item(dayOf(u.update_id, u.update_created_at));
    x.at = u.update_created_at || x.at;
    x.phones += u.phones;
  }
  for (const p of g.rows) for (const u of p.updates) {
    const x = item(dayOf(u.update_id, atOf.get(u.update_id)));
    x.hit = true;
    x.events += u.events;
    if (u.app_version) x.builds.add(u.app_version);
  }
  if (![...items.values()].some((x) => x.hit)) return [];
  const list = [...items.values()].sort((a, b) => (b.at || (b.key === 'built-in' ? '0' : '1')).localeCompare(a.at || (a.key === 'built-in' ? '0' : '1')));
  const last = list.map((x) => x.hit).lastIndexOf(true);
  const name = (x) => (x.key === 'built-in' ? 'Built-in version' : x.at ? etMonthDay(x.at) + ' update' : 'An update');
  const none = (n) => n + ' ' + plural(n, 'phone', 'phones') + ', none';
  const rows = list.slice(0, last + 1).map((x) => ({
    t: name(x),
    s: x.hit ? 'App ' + [...x.builds].join(', ') + ' · ' + (x.events === g.events && g.events > 1 ? 'all ' + g.events : timesWord(x.events)) : none(x.phones),
  }));
  const rest = list.slice(last + 1);
  if (rest.length && ok('phones')) rows.push({ t: rest[0].at ? name(rest[0]) + ' and older' : name(rest[0]), s: none(rest.reduce((n, x) => n + x.phones, 0)) });
  return rows;
}

// The plain-text block for a fix: counts, versions and the technical text, never a rep's name or email.
function fixText(g, period, since) {
  return [
    'Deal Tracker problem: ' + g.title,
    'Seen: ' + { today: 'today', 7: 'in the last 7 days', 30: 'in the last 30 days' }[period],
    'Where: ' + (g.source === 'app' ? 'in the app' : 'in a scan'),
    'Times: ' + g.events + ', hit: ' + whoHit(g),
    'First: ' + new Date(g.first).toISOString() + ', last: ' + new Date(g.last).toISOString(),
    g.versions.size ? 'App versions: ' + [...g.versions].join(', ') : null,
    g.fresh && since ? 'New since the ' + etMonthDay(since.latest) + ' update: yes' : null,
    'What it means: ' + g.meaning,
    'What to do: ' + g.next,
    'Technical:',
    ...g.rows.map((p) => '- ' + p.cause + (p.detail ? ' · ' + p.detail : '') + ' (' + p.events + ' ' + plural(p.events, 'time', 'times') + ')'),
    ...updateLines(g).map((t) => '- ' + t),
  ].filter((x) => x !== null).join('\n');
}

// ---------------------------------------------------------------------------
// Loading: every read has { s: 'loading' | 'ok' | 'err', v }. A read again keeps
// the figures it has until the new ones land; `held` names the reads that failed
// again, so what shows for them is old.
// ---------------------------------------------------------------------------
const reads = {};
const held = new Set();
const busy = new Set();
const DEFAULT_PERIOD = '7';
let period = DEFAULT_PERIOD;
let opened = new Map(); // cause key -> open or closed, once he has chosen
let shown = new Set(); // 'tech:key', 'all:key', 'who:key', 'side:who'
const marking = new Set(); // cause keys whose mark or undo is on its way
const markFailed = new Set(); // 'mark:key' or 'undo:key': the last try did not go through
let kept = false; // he went to a rep: the next arrival is the browser's Back, so everything stays
let lastY = 0; // where the page was scrolled to while Problems showed
let pendingY = null; // a place to scroll back to once the cards are drawn
let seeing = null; // the cause a line of the Activity log asked for (#/problems/see/<period>/<title>)
// The order the cards were first drawn in, and the one that opens by itself. It
// holds until he arrives again or changes period, so a mark, an undo or the
// minute's re-read never moves a card under his thumb.
let frozen = null;

const resetView = () => { period = DEFAULT_PERIOD; opened = new Map(); shown = new Set(); kept = false; frozen = null; };

function saveView() {
  try { sessionStorage.setItem(KEEP, JSON.stringify({ period, opened: [...opened], shown: [...shown], frozen, y: lastY })); } catch (e) { /* private mode */ }
}

// Back to Problems from a rep (#/problems/keep): period, open cards and place return.
function restoreView() {
  history.replaceState(null, '', location.pathname + location.search + '#/problems');
  let v = null;
  try { v = JSON.parse(sessionStorage.getItem(KEEP)); } catch (e) { /* none saved */ }
  if (!v) return;
  period = v.period; opened = new Map(v.opened); shown = new Set(v.shown); frozen = v.frozen; pendingY = v.y;
}

window.addEventListener('scroll', () => { if (state.route.name === 'problems') lastY = window.scrollY; }, { passive: true });

// Opens one cause and brings it into view.
function showCause(key) {
  opened.set(key, true);
  shown.add('who:' + key);
  render();
  const card = document.getElementById('p-c-' + key);
  if (!card) return;
  card.scrollIntoView({ block: 'center' });
  card.classList.add('p-seen');
}

let queued = false;
function repaint() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (state.view === 'panel' && (state.route.name === 'problems' || state.route.name === 'today')) render();
    if (pendingY !== null && ok(period)) { window.scrollTo(0, pendingY); pendingY = null; }
    if (seeing !== null && ok(period) && state.route.name === 'problems') { const key = seeing; seeing = null; showCause(key); }
  });
}

function read(key, work, force) {
  const cur = reads[key];
  if (busy.has(key) || (!force && cur && cur.s === 'ok' && Date.now() - cur.at < TTL)) return;
  busy.add(key);
  if (!cur || cur.s === 'err') reads[key] = { s: 'loading', v: null };
  work().then((v) => { reads[key] = { s: 'ok', v, at: Date.now() }; held.delete(key); }, (e) => {
    if (e.handled) return;
    if (cur && cur.s === 'ok') held.add(key); else reads[key] = { s: 'err', v: null };
  }).then(() => { busy.delete(key); updateBadge(); repaint(); });
}

const problemsRead = (key) => () => adminApi('problems', { days: key === 'today' ? 'today' : Number(key) }).then((r) => ({ problems: r.problems, totals: r.totals }));
function load(force) {
  for (const key of ['today', '7', '30']) read(key, problemsRead(key), force);
  read('phones', () => adminApi('phones_by_update').then((r) => r.updates), force);
  read('active', () => adminApi('reps_active', { days: 7 }).then((r) => r.reps.concat(r.demo || [])), force);
  repaint();
}

// Read again when the panel comes back to the front and each minute while it shows.
function refresh() {
  if (document.hidden || state.view !== 'panel') return;
  if (state.route.name !== 'problems') { load(false); return; } // the badge needs the reads on every screen
  const cur = reads[period];
  if (!cur || cur.s !== 'ok' || Date.now() - cur.at > 10 * 1000) load(true);
}
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, TTL);
const boot = setInterval(() => { if (state.view === 'panel') { clearInterval(boot); load(false); } }, 500);

// A link to Problems starts fresh: from Today it opens on Today, so the figures
// match what he tapped; anywhere else on 7 days. Only #/problems/keep (a rep's
// Back to Problems) brings his view back.
document.addEventListener('click', (e) => {
  const link = e.target.closest && e.target.closest('a');
  if (!link || link.getAttribute('href') !== '#/problems') return;
  resetView();
  if (link.closest('.t-page')) period = 'today';
}, true);

// When the figures are old (a read again failed and it is more than two minutes
// since the oldest landed) the line under the name says so.
const STALE_AFTER = 2 * 60 * 1000;
function staleAt() {
  const ages = [...held].map((k) => reads[k].at);
  const oldest = Math.min(...ages);
  return ages.length && Date.now() - oldest > STALE_AFTER ? oldest : null;
}

// ---------------------------------------------------------------------------
// What the reads say, once they are all in
// ---------------------------------------------------------------------------
const ok = (k) => reads[k] && reads[k].s === 'ok';

// Reps and times from the other periods, and who has failed three scans in a row
// today (shown on the cause of that rep's latest failure).
function context() {
  const c = { today: new Map(), week: new Map(), streak: new Map() };
  if (ok('today')) {
    const groups = groupsOf(reads.today.v.problems, null);
    for (const g of groups) c.today.set(g.title, g.people.size);
    const todayKey = etDay(new Date().toISOString());
    const personIn = (g, id) => (g.demo && g.demo.user_id === id ? g.demo : g.people.get(id));
    for (const r of ok('active') ? reads.active.v : []) {
      if (!(r.fail_streak >= STUCK_AT && r.last_try_at && etDay(r.last_try_at) === todayKey)) continue;
      const latest = groups.filter((g) => g.kind !== 'limit' && g.source === 'scan' && personIn(g, r.user_id))
        .sort((a, b) => Date.parse(b.last) - Date.parse(a.last))[0];
      const had = latest && c.streak.get(latest.title);
      if (latest && (!had || r.fail_streak > had.n)) c.streak.set(latest.title, { name: nameOf(personIn(latest, r.user_id)), n: r.fail_streak });
    }
  }
  if (ok('7')) for (const g of groupsOf(reads['7'].v.problems, null)) c.week.set(g.title, g.events);
  return c;
}

const judged = (rows, since, c) => groupsOf(rows, since).map((g) => Object.assign(g, judge(g, c, since)));

// Red causes of the last 7 days not dealt with: the line under the name on Today's
// view of this week, and the badge on the rail and the phone bar.
function weekRed(since, c) {
  return ok('7') ? judged(reads['7'].v.problems, since, c).filter((g) => g.kind !== 'limit' && g.tone === 'bad').length : 0;
}

// Today's card reads the same judgement: the causes of today, red first, a cause dealt with last.
// Null until the read has landed, false when it failed.
window.DT.problemsToday = () => (ok('today')
  ? judged(reads.today.v.problems, newSince(reads.phones || { s: 'loading' }, reads['30'] || { s: 'loading' }), context()).filter((g) => g.kind !== 'limit')
  : reads.today && reads.today.s === 'err' ? false : null);

window.DT.problemsRetry = () => load(true);

function updateBadge() {
  if (!ok('7')) return;
  setBadge('problems', weekRed(newSince(reads.phones || { s: 'loading' }, reads['30'] || { s: 'loading' }), context()));
}

// Frozen once every read that ranks a card has landed (or failed).
const settled = () => ['today', '7', '30', 'phones', 'active'].every((k) => reads[k] && reads[k].s !== 'loading');
function inPlace(problems) {
  if (!settled()) return problems;
  if (!frozen || frozen.period !== period) frozen = { period, order: problems.map((g) => g.key), open: problems[0] && problems[0].tone === 'bad' ? problems[0].key : null };
  const at = (g) => { const i = frozen.order.indexOf(g.key); return i < 0 ? frozen.order.length : i; };
  return problems.slice().sort((a, b) => at(a) - at(b));
}

function model() {
  const cur = reads[period] || { s: 'loading' };
  if (cur.s !== 'ok') return { s: cur.s };
  const since = newSince(reads.phones || { s: 'loading' }, reads['30'] || { s: 'loading' });
  const c = context();
  const all = judged(cur.v.problems, since, c);
  const problems = inPlace(all.filter((g) => g.kind !== 'limit').sort(byRank));
  const limits = all.filter((g) => g.kind === 'limit').map((g) => Object.assign(g, { limit: true }))
    .sort((a, b) => LIMITS.findIndex(([x]) => x === a.cause) - LIMITS.findIndex(([x]) => x === b.cause));
  return { s: 'ok', since, totals: cur.v.totals, problems, limits, needs: problems.filter((g) => g.tone === 'bad').length, week: weekRed(since, c) };
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const skeleton = (w) => el('span', { class: 'skeleton p-sk', style: w ? 'width:' + w + 'px' : null });
const retry = () => el('button', { class: 'p-retry', type: 'button', onclick: () => load(true) }, 'Try again');
const chevron = () => icon('right', true);
const repLink = (u, attrs, ...kids) => el('a', Object.assign({ href: '#/user/' + u.user_id + '/overview' }, attrs), ...kids);

// `sub` is the second line under a name (the per-rep count lands there).
function personRow(u, sub) {
  const name = nameOf(u);
  return repLink(u, { class: 'p-person' },
    el('span', { class: 'p-av', text: initialsOf(name) }),
    el('span', { class: 'p-pn' }, name, sub ? el('small', { class: 'p-sub', text: sub }) : null),
    chevron());
}

// The reps behind a cause, the first few unless he asks for all, then the demo account.
function people(g, id) {
  const all = [...g.people.values()].sort((a, b) => b.events - a.events || Date.parse(b.last_at) - Date.parse(a.last_at));
  const more = shown.has('all:' + g.key);
  const rows = more ? all : all.slice(0, SHOWN_PEOPLE);
  const row = (u) => personRow(u, timesWord(u.events) + ', ' + (u.events > 1 ? 'last one ' : '') + when(u.last_at));
  return el('div', { class: 'p-people', id },
    rows.map(row),
    rows.length < all.length ? el('button', { class: 'p-more', type: 'button', onclick: () => { shown.add('all:' + g.key); render(); } },
      'and ' + (all.length - rows.length) + ' more ' + plural(all.length - rows.length, 'rep', 'reps'), chevron()) : null,
    g.demo ? row(g.demo) : null);
}

// The reps in a cause's line: none named, the one rep by name, or a count that opens them.
function whoPart(g, onCount, countText) {
  const n = g.people.size;
  const demo = g.demo ? repLink(g.demo, { class: 'p-count' }, 'the demo account') : null;
  if (!n) return demo || 'no rep named';
  const u = [...g.people.values()][0];
  return [n === 1 ? repLink(u, { class: 'p-count' }, nameOf(u)) : el('button', { class: 'p-count', type: 'button', onclick: onCount }, countText), demo ? ' and ' : null, demo];
}

const timesWord = (n) => (n === 1 ? 'once' : n + ' times');
const lastWord = (g) => (g.events > 1 ? 'last one ' : '') + when(g.last);

function metaLine(g) {
  const n = g.people.size;
  return el('div', { class: 'p-meta' },
    g.source === 'app' ? 'In the app' : 'A scan', ' · ', timesWord(g.events), ' · ',
    whoPart(g, () => reveal(g), n + ' ' + plural(n, 'rep', 'reps')), ' · ' + lastWord(g));
}

// A count is a link to the reps behind it: open the cause and scroll to them.
function reveal(g) {
  if (g.limit) shown.add('who:' + g.key); else opened.set(g.key, true);
  render();
  requestAnimationFrame(() => {
    const t = document.getElementById('p-who-' + g.key);
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function copyButton(g, since) {
  const btn = el('button', { class: 'p-fix', type: 'button', text: FIX_LABEL });
  btn.addEventListener('click', () => {
    const done = (t) => { btn.textContent = t; setTimeout(() => { btn.textContent = FIX_LABEL; }, 2000); };
    const copy = navigator.clipboard ? navigator.clipboard.writeText(fixText(g, period, since)) : Promise.reject(new Error('no clipboard'));
    copy.then(() => done('Copied'), () => done('Could not copy'));
  });
  return btn;
}

// Mark or undo: no question first, because nothing changes for a rep. The cards
// show the new state at once and the reads follow.
const markKeys = (g) => g.rows.slice(0, 20).map((p) => ({ source: p.source, cause: p.cause, detail: p.detail || null }));
function isOpen(g, first) {
  return opened.has(g.key) ? opened.get(g.key) : frozen ? frozen.open === g.key : first && g.tone === 'bad';
}
function setMark(g, on, open) {
  if (marking.has(g.key)) return;
  opened.set(g.key, open); // as open as it was, whatever its colour does
  const fail = (on ? 'mark:' : 'undo:') + g.key;
  const keys = markKeys(g);
  marking.add(g.key);
  markFailed.delete(fail);
  render();
  adminApi(on ? 'problem_mark' : 'problem_unmark', { keys }).then(() => {
    const at = new Date().toISOString();
    for (const k of ['today', '7', '30']) {
      if (!ok(k)) continue;
      for (const p of reads[k].v.problems) {
        if (keys.some((x) => x.source === p.source && x.cause === p.cause && x.detail === (p.detail || null))) {
          p.mark = on ? { id: 0, marked_at: at } : null;
        }
      }
    }
    updateBadge();
    load(true);
  }, (e) => { if (!e.handled) markFailed.add(fail); }).then(() => { marking.delete(g.key); render(); });
}

const dealtWord = (g) => 'Dealt with ' + (etDay(g.markedAt) === etDay(new Date().toISOString()) ? 'today' : etMonthDay(g.markedAt));

function causeCard(g, first, since) {
  const open = isOpen(g, first);
  const body = el('div', { class: 'p-body' });
  const card = el('section', { class: 'p-card p-cause', id: 'p-c-' + g.key }, el('i', { class: 't-bar3' + (g.tone ? ' ' + g.tone : '') }), body);
  body.append(el('button', { class: 'p-toggle', type: 'button', 'aria-expanded': String(open),
    onclick: () => { opened.set(g.key, !open); render(); } },
  el('span', { class: 'p-title' }, g.title, g.tag ? ' ' : null, g.tag ? el('span', { class: 'p-new', text: g.tag }) : null),
  el('span', { class: 'p-chev' + (open ? ' on' : '') }, chevron())),
  metaLine(g));
  // Dealt with: the tag sits under the title on a closed card; on an open one it takes the place where Mark was.
  const dealt = () => el('div', { class: 'p-dealt' }, el('span', { class: 'p-new done', text: dealtWord(g) }),
    el('button', { class: 'p-count', type: 'button', disabled: marking.has(g.key), onclick: () => setMark(g, false, open) }, 'Undo'),
    markFailed.has('undo:' + g.key) ? el('span', { class: 'p-markfail', role: 'status', text: 'Not undone. Nothing changed. Try again' }) : null);
  if (g.dealt && !open) body.append(dealt());
  body.append(el('p', { class: 'p-meaning', text: g.meaning }));
  if (!open) return card;
  body.append(el('div', { class: 'p-lbl', text: 'What to do' }), el('p', { class: 'p-next', text: g.next }));
  if (g.people.size || g.demo) body.append(el('div', { class: 'p-lbl', text: 'Who it hit' }), people(g, 'p-who-' + g.key));
  const upd = updateRows(g);
  if (upd.length) body.append(el('div', { class: 'p-lbl', text: 'On which version' }),
    el('div', { class: 'p-upds' }, upd.map((r) => el('div', { class: 'p-upd' }, r.t, el('small', { class: 'p-sub', text: r.s })))));
  const reps = [...g.people.keys()].slice(0, MESSAGE_MAX);
  const only = reps.length === 1 ? g.people.get(reps[0]) : null;
  const firstName = only && typeof only.name === 'string' ? only.name.trim().split(/\s+/)[0] : '';
  body.append(el('div', { class: 'p-actions' }, copyButton(g, since),
    reps.length ? el('a', { class: 'p-mark p-msg', href: '#/messages/new/' + reps.join(',') + '/from-problems' },
      reps.length > 1 ? 'Message these ' + reps.length + ' reps' : firstName ? 'Message ' + firstName : 'Message this rep') : null,
    g.dealt ? dealt() : el('button', { class: 'p-mark', type: 'button', disabled: marking.has(g.key), onclick: () => setMark(g, true, open) }, 'Mark as dealt with'),
    markFailed.has('mark:' + g.key) ? el('p', { class: 'p-markfail', role: 'status', text: 'Not marked. Nothing changed. Try again' }) : null));
  const techOpen = shown.has('tech:' + g.key);
  body.append(el('div', { class: 'p-techbox' },
    el('button', { class: 'p-techtoggle', type: 'button', 'aria-expanded': String(techOpen),
      onclick: () => { if (techOpen) shown.delete('tech:' + g.key); else shown.add('tech:' + g.key); render(); } },
    'The technical details', el('span', { class: 'p-chev' + (techOpen ? ' on' : '') }, chevron())),
    techOpen ? el('pre', { class: 'p-tech', text: g.rows.map((p) => p.cause + (p.detail ? ' · ' + p.detail : '') + ' · ' + p.events + ' ' + plural(p.events, 'time', 'times')).concat(updateLines(g)).join('\n') }) : null));
  return card;
}

// ---- stopped on purpose -------------------------------------------------------
function stoppedSection(limits) {
  const sec = el('section', { class: 'p-stopped' },
    el('h2', { text: 'Stopped on purpose' }),
    el('p', { class: 'p-why', text: 'Nothing is broken here. The app did its job. It shows who ran into a limit.' }));
  const card = el('div', { class: 'p-card p-limits' });
  for (const g of limits) {
    const n = g.people.size;
    const open = shown.has('who:' + g.key);
    card.append(el('div', { class: 'p-limit', id: 'p-c-' + g.key },
      el('div', { class: 'p-title', text: g.title }),
      el('div', { class: 'p-meta' }, timesWord(g.events), ' · ',
        whoPart(g, () => { if (open) shown.delete('who:' + g.key); else shown.add('who:' + g.key); render(); }, (open ? 'Hide the ' : 'See the ') + n + ' ' + plural(n, 'rep', 'reps')),
        ' · ' + lastWord(g)),
      el('p', { class: 'p-meaning', text: g.meaning }),
      open && n > 1 ? people(g, 'p-who-' + g.key) : null));
  }
  const hit = new Set(limits.map((g) => g.cause));
  const quiet = LIMITS.filter(([cause]) => !hit.has(cause)).map(([, name]) => name);
  if (quiet.length) {
    card.append(el('p', { class: 'p-quiet', text: 'No one hit ' + (quiet.length > 1 ? quiet.slice(0, -1).join(', ') + ' or ' + quiet[quiet.length - 1] : quiet[0]) + ' ' + WHEN[period] + '.' }));
  }
  sec.append(card);
  return sec;
}

// ---- the head and the board ------------------------------------------------------
// Today with nothing red today but red in the week: the line under the name links to 7 days.
const weekLink = (n) => el('button', { class: 'p-count p-weeklink', type: 'button', onclick: () => { period = '7'; load(false); } },
  (n === 1 ? 'One cause' : n + ' causes') + ' from this week still ' + plural(n, 'needs', 'need') + ' a look.');
const COUNT_WORD = { 1: 'One cause needs', 2: 'Two causes need' };
function head(m) {
  const at = held.size ? staleAt() : null;
  let line = null;
  if (at !== null) line = el('p', { class: 'p-line stale' }, 'As of ' + clockTime(new Date(at).toISOString()) + '. ', retry());
  else if (m.s === 'ok' && !m.needs && period === 'today' && m.week) line = el('p', { class: 'p-line bad' }, weekLink(m.week));
  else if (m.s === 'ok') line = el('p', { class: 'p-line' + (m.needs ? ' bad' : ''),
    text: m.needs ? (COUNT_WORD[m.needs] || m.needs + ' causes need') + ' a look.' : 'Nothing needs a look.' });
  return el('div', { class: 'p-head' }, el('h1', { text: 'Problems' }), line);
}

// Three ruled cells, a second fact under each, against the window's totals.
function board(m) {
  const sum = (src) => m.problems.filter((g) => g.source === src).reduce((n, g) => n + g.events, 0);
  const t = m.totals;
  // One rule, Today's: tries that failed, plus the scans that failed inside a try that worked.
  const failed = t ? t.failed + m.problems.flatMap((g) => g.rows).filter((p) => p.cause.startsWith('page_')).reduce((n, p) => n + p.events, 0) : sum('scan');
  const errors = sum('app');
  const reps = new Set(m.problems.flatMap((g) => [...g.people.keys()])).size;
  const fresh = m.problems.filter((g) => g.fresh).reduce((n, g) => n + g.events, 0);
  const cell = (n, label, small) => el('div', { class: 'p-bc' }, el('b', { text: intFmt(n) }), el('span', { text: label }), el('em', { text: small || '' }));
  return el('section', { class: 'p-card p-board' }, el('div', { class: 'p-brow' },
    cell(failed, plural(failed, 'scan failed', 'scans failed'), t ? 'of ' + intFmt(t.tries) + ' ' + WHEN[period] : null),
    cell(errors, 'app ' + plural(errors, 'error', 'errors'), m.since && fresh ? fresh + ' new since ' + etMonthDay(m.since.latest) : null),
    cell(reps, plural(reps, 'rep hit a problem', 'reps hit a problem'), t ? 'of ' + intFmt(t.reps_on_app) + ' on the app' : null)));
}

// ---- the Mac's right column ----------------------------------------------------------
// Who was hit most: reps by the number of causes that hit them, then by times.
function hitMost(m) {
  const by = new Map();
  for (const g of m.problems) for (const [id, u] of g.people) {
    const r = by.get(id) || { u, titles: [], events: 0 };
    r.titles.push(g.title);
    r.events += u.events;
    by.set(id, r);
  }
  const reps = [...by.values()].sort((a, b) => b.titles.length - a.titles.length || b.events - a.events || nameOf(a.u).localeCompare(nameOf(b.u)));
  if (!reps.length) return null;
  const all = shown.has('side:who');
  const rows = all ? reps : reps.slice(0, 3);
  return el('section', { class: 'p-card p-sidecard' }, el('h3', { text: 'Who was hit most' }),
    el('div', { class: 'p-people' }, rows.map((r) => personRow(r.u, (r.titles.length === 1 ? r.titles[0] : r.titles.length + ' different causes') + ' · ' + timesWord(r.events)))),
    rows.length < reps.length ? el('button', { class: 'p-more', type: 'button', onclick: () => { shown.add('side:who'); render(); } },
      'And ' + (reps.length - rows.length) + ' more ' + plural(reps.length - rows.length, 'rep', 'reps'), chevron()) : null);
}

// By update: the phones on each of the latest updates and the app errors this
// period holds for it.
function byUpdate(m) {
  if (!ok('phones')) return null;
  const errors = new Map();
  for (const g of m.problems) for (const p of g.rows) for (const u of p.updates) errors.set(u.update_id, (errors.get(u.update_id) || 0) + u.events);
  const days = new Map();
  for (const u of reads.phones.v) {
    const key = u.update_created_at ? etDay(u.update_created_at) : '';
    const d = days.get(key) || { phones: 0, errors: 0 };
    d.phones += u.phones;
    d.errors += errors.get(u.update_id) || 0;
    days.set(key, d);
  }
  const dated = [...days.entries()].filter(([k]) => k).sort((a, b) => b[0].localeCompare(a[0]));
  if (!dated.length) return null;
  const older = { phones: 0, errors: 0 };
  for (const [k, d] of days) if (!dated.slice(0, 2).some(([x]) => x === k)) { older.phones += d.phones; older.errors += d.errors; }
  const phones = (n) => n + ' ' + plural(n, 'phone', 'phones');
  const rows = dated.slice(0, 2).map(([k, d]) => [etMonthDay(k + 'T12:00:00Z') + ' update, ' + phones(d.phones), d.errors]);
  if (older.phones > 0) rows.push(['Older, ' + phones(older.phones), older.errors]);
  return el('section', { class: 'p-card p-sidecard' },
    el('h3', {}, 'By update', el('span', { class: 'sp' }), el('a', { href: '#/updates' }, 'Updates', chevron())),
    el('div', { class: 'p-upds' }, rows.map(([t, n]) => el('div', { class: 'p-upd p-updrow' }, el('span', { text: t }),
      el('em', { text: n ? n + ' ' + plural(n, 'error', 'errors') : 'none' })))));
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------
function segment() {
  return el('div', { class: 'p-seg', role: 'tablist' }, PERIODS.map(([key, label]) => el('button', {
    type: 'button', role: 'tab', 'aria-selected': String(key === period), class: key === period ? 'on' : null,
    onclick: () => { if (key === period) return; period = key; load(false); },
  }, label)));
}

// Calm: nothing went wrong in this period. Today also says so when the week has red.
function calm(m) {
  return el('div', { class: 'p-card' },
    el('p', { class: 'p-state p-calm', text: 'Nothing went wrong ' + WHEN[period] + '.' }),
    m.limits.length ? null : el('p', { class: 'p-state', text: 'Nobody ran into a limit ' + WHEN[period] + ' either.' }));
}

function body(m) {
  if (m.s === 'loading') return el('div', { class: 'p-main' }, el('div', { class: 'p-card' }, skeleton(), el('br'), skeleton(200), el('br'), skeleton(140)));
  if (m.s === 'err') return el('div', { class: 'p-main' }, el('div', { class: 'p-card' }, el('p', { class: 'p-state' }, 'Could not load. ', retry())));
  const broken = ['today', '7', '30', 'phones', 'active'].some((k) => k !== period && reads[k] && reads[k].s === 'err');
  const note = broken ? el('p', { class: 'p-note' }, 'Some checks could not load. ', retry()) : null;
  const stopped = m.limits.length ? stoppedSection(m.limits) : null;
  if (!m.problems.length) return el('div', { class: 'p-main' }, note, calm(m), stopped);
  return el('div', { class: 'p-grid' },
    board(m),
    el('div', { class: 'p-main' }, note, m.problems.map((g, i) => causeCard(g, i === 0, m.since)), stopped),
    el('div', { class: 'p-side' }, hitMost(m), byUpdate(m)));
}

const view = () => {
  const m = model();
  return el('div', { class: 'p-page' }, head(m), segment(), body(m));
};

window.DT.screens.problems = {
  nav: 'problems',
  view,
  onRoute(route) {
    if (route.args[0] === 'keep') restoreView();
    else if (route.args[0] === 'see') {
      resetView();
      if (PERIODS.some(([k]) => k === route.args[1])) period = route.args[1];
      seeing = route.args[2] || null;
      history.replaceState(history.state, '', location.pathname + location.search + '#/problems');
    } else if (kept) pendingY = lastY;
    else frozen = null; // a new arrival: the cards take their places again
    kept = false;
    load(false);
  },
  // His view is saved on the way out. Going to a rep also keeps it in memory, for
  // the browser's Back; anything else starts fresh next time.
  leave() { saveView(); if (state.route.name === 'user' || (state.route.name === 'messages' && state.route.args[2] === 'from-problems')) kept = true; else resetView(); },
};
})();

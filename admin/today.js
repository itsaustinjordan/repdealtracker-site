/* Deal Tracker Admin v3 — Today (the first screen). One load fans out to the
   admin-api actions below; each part of the page keeps its own loading, ready
   and failed state, so one failure never shows as a zero. Loaded after
   shell.js. Days are Eastern time, his day, not the server's. */
(() => {
'use strict';
const {
  state, adminApi, el, intFmt, truncate,
  icon, etLong, dollars, ET, loadLive, liveLines, initialsOf, nav, render, appLabel,
} = window.DT;
const C = state.cache;

const TTL = 60 * 1000;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const SHOWN_ON_APP = 14;
const SHOWN_NEEDS = 4;
const STUCK_AT = 3;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
const etMonthDay = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });
const weekdayOf = (day) => new Date(day + 'T12:00:00Z').getUTCDay();
const weekdayName = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
const plural = (n, one, many) => (n === 1 ? one : many);

const repName = (u) => [u.first_name, u.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ')
  || u.email || 'A rep';
// The roster by id (the server's reads carry ids only); null until it has loaded.
// An id never reaches the screen: a rep the roster cannot name reads "A rep".
const rosterOf = (T) => (T.users.s === 'ok' ? new Map(T.users.v.map((u) => [u.user_id, repName(u)])) : null);
const nameIn = (roster, id) => (roster && roster.get(id)) || 'A rep';
const kindOf = (u) => (u.plan_summary && u.plan_summary.kind) || null;
const outOfFree = (u) => u.free_scans && Number.isFinite(u.free_scans.cap) && u.free_scans.cap > 0
  && u.free_scans.used >= u.free_scans.cap;

// Eastern days back from today (0 is today).
const daysBack = (iso, todayKey) => Math.round((Date.parse(todayKey) - Date.parse(etDay(iso))) / 86400000);

// "Today", "Yesterday", or the weekday.
function whenWord(iso, todayKey) {
  const back = daysBack(iso, todayKey);
  if (back === 0) return 'Today';
  return back === 1 ? 'Yesterday' : weekdayName(etDay(iso));
}

function clockTime(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' })
    .replace(' AM', ' am').replace(' PM', ' pm');
}

// The middle range of the same weekday over the last eight weeks, once a
// rep-facing app has had at least four of them with activity.
function usualRange(days) {
  const first = days.findIndex((d) => d.scans > 0 || d.active_reps > 0);
  if (first < 0) return null;
  const dow = weekdayOf(days[days.length - 1].day);
  const same = days.slice(first, -1).filter((d) => weekdayOf(d.day) === dow).slice(-8)
    .map((d) => d.scans).sort((a, b) => a - b);
  if (same.length < 4) return null;
  return [same[Math.floor(same.length / 4)], same[Math.ceil((same.length * 3) / 4) - 1]];
}

// A cause is new only if the 30-day read first saw it at or after the newest
// update (within the last week). Null when that cannot be told.
const causeKey = (p) => p.source + '|' + p.cause + '|' + (p.detail || '');
function newSince(T) {
  const latest = T.phones.s === 'ok' ? T.phones.v.map((u) => u.update_created_at).filter(Boolean).sort().pop() : null;
  if (!latest || Date.now() - Date.parse(latest) > WEEK || T.recent.s !== 'ok') return null;
  const earliest = new Map();
  for (const p of T.recent.v) {
    const k = causeKey(p);
    if (!earliest.has(k) || p.first_at < earliest.get(k)) earliest.set(k, p.first_at);
  }
  return { latest, isNew: (p) => p.source === 'app' && Date.parse(earliest.get(causeKey(p)) || p.first_at) >= Date.parse(latest) };
}

// Reps who signed up in the last seven Eastern days, newest first: the one list
// the board and the Signed up card both count.
const freshReps = (T, todayKey) => T.users.v.filter((u) => u.created_at && daysBack(u.created_at, todayKey) < 7)
  .sort((a, b) => b.created_at.localeCompare(a.created_at));
// Lapsed in today and the six Eastern days before.
const lapsedWeek = (T, todayKey) => T.lapsed.v.filter((x) => daysBack(x.ended_at, todayKey) < 7);

// ---------------------------------------------------------------------------
// Loading: every part has { s: 'loading' | 'ok' | 'err', v }
// ---------------------------------------------------------------------------
const part = () => ({ s: 'loading', v: null });

let queued = false;
function repaint() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (state.view === 'panel' && state.route.name === 'today') render();
  });
}

function fill(T, key, work) {
  return work().then((v) => { T[key] = { s: 'ok', v, at: Date.now() }; T.held.delete(key); }, (e) => {
    if (e.handled) return;
    if (T[key].s === 'ok') T.held.add(key);
    else T[key] = { s: 'err', v: null };
  }).then(() => { if (C.today === T) repaint(); });
}

const KEYS = ['live', 'series', 'users', 'problems', 'recent', 'phones', 'message', 'changes', 'admins', 'active', 'lapsed'];

// A read again keeps every figure it already has until the new one lands.
// `held` names the parts whose read failed, so what shows for them is old.
const freshToday = (prev) => {
  const T = { at: Date.now(), held: new Set() };
  for (const k of KEYS) {
    T[k] = prev && prev[k].s === 'ok' ? prev[k] : part();
    if (prev && prev.held.has(k) && T[k].s === 'ok') T.held.add(k);
  }
  return T;
};

function loadToday(force) {
  if (C.today && !force && Date.now() - C.today.at < TTL) return;
  const T = freshToday(C.today);
  C.today = T;
  repaint();
  fill(T, 'live', async () => {
    const live = await loadLive(force);
    if (live.err || !live.dash) throw new Error(live.err);
    return live;
  });
  fill(T, 'series', async () => (await adminApi('daily_series', { days: 60 })).days);
  fill(T, 'problems', async () => (await adminApi('problems', { days: 'today' })).problems);
  fill(T, 'recent', async () => (await adminApi('problems', { days: 30 })).problems);
  fill(T, 'phones', async () => { const r = await adminApi('phones_by_update'); C.latestUpdate = r.latest_update_number; return r.updates; });
  fill(T, 'active', async () => (await adminApi('reps_active', { days: 7 })).reps);
  fill(T, 'lapsed', async () => (await adminApi('lapsed_recent', { days: 7 })).lapsed);
  fill(T, 'admins', async () => new Set((await adminApi('list_admins')).admins.map((a) => a.user_id)));
  const messages = adminApi('messages_list').then((r) => r.messages);
  fill(T, 'changes', async () => {
    const titles = new Map((await messages.catch(() => [])).map((m) => [String(m.id), m.title]));
    const rows = (await adminApi('list_admin_actions', { limit: 20 })).actions
      .filter((a) => !STEPS.has(a.action)).slice(0, 3);
    return { rows, titles };
  });
  fill(T, 'message', async () => {
    const sent = (await messages).find((m) => m.status === 'sent' && m.kind !== 'lapse');
    if (!sent) return null;
    const audience = await adminApi('message_audience', { audience: sent.audience });
    return { message: sent, reps: audience.reps };
  });
  fill(T, 'users', async () => {
    const users = (await adminApi('list_users')).users;
    C.users = users;
    return users;
  });
}

// Read again when the panel comes back to the front and each minute while it shows.
function refresh() {
  if (document.hidden || state.view !== 'panel' || state.route.name !== 'today') return;
  if (!C.today || Date.now() - C.today.at > 10 * 1000) loadToday(true);
}
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, TTL);

// The date line. When a read again failed and what shows is more than two
// minutes old, it says so, with the time of the oldest part, and offers a retry.
const STALE_AFTER = 2 * 60 * 1000;
function staleAt(T) {
  const ages = [...T.held].map((k) => T[k].at);
  const oldest = Math.min(...ages);
  return ages.length && Date.now() - oldest > STALE_AFTER ? oldest : null;
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const skeleton = (w) => el('span', { class: 'skeleton t-sk', style: w ? 'width:' + w + 'px' : null });
const failedNote = (text) => el('span', { class: 't-failed', text: text || 'Could not load' });
const adminTag = (T, id) => (T.admins.s === 'ok' && T.admins.v.has(id) ? el('span', { class: 't-tag', text: 'Admin' }) : null);
const retry = () => el('button', { class: 't-retry', type: 'button', onclick: () => { loadToday(true); window.DT.problemsRetry(); } }, 'Try again');
const cardFailed = () => el('p', { class: 't-state' }, 'Could not load. ', retry());
const chevron = () => icon('right', true);

function dateLine() {
  const at = C.today ? staleAt(C.today) : null;
  if (at === null) return el('p', { text: etLong() });
  return el('p', { class: 't-stale' }, 'As of ' + clockTime(new Date(at).toISOString()) + '. ', retry());
}

function route(href, attrs, ...kids) {
  return el('a', Object.assign({ href: '#/' + href }, attrs), ...kids);
}
function jump(id, attrs, ...kids) {
  return el('a', Object.assign({ href: '#/today', onclick: (e) => { e.preventDefault(); const t = document.getElementById(id); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, attrs), ...kids);
}

function cardHead(title, link) {
  return el('h3', {}, title, el('span', { class: 'sp' }), link);
}

// ---- the ink card -----------------------------------------------------------
let counted = false;
function countUp(to) {
  const target = () => document.querySelector('.t-num');
  if (counted || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { counted = true; return; }
  counted = true;
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / 700);
    const node = target();
    if (node) node.textContent = intFmt(Math.round(to * (1 - Math.pow(1 - k, 3))));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function heroCard(T) {
  const card = el('section', { class: 't-hero', tabindex: '0', role: 'link', 'aria-label': 'Scans today. Open Trends' },
    el('i', { class: 't-cn' }), el('i', { class: 't-cn' }), el('i', { class: 't-cn' }), el('i', { class: 't-cn' }));
  const open = (e) => { if (!e.target.closest('a')) nav('stats'); };
  card.addEventListener('click', open);
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
  if (T.series.s === 'loading') {
    card.append(el('div', { class: 't-hc' }, el('div', { class: 't-hc-l' }, el('div', { class: 't-lbl', text: 'Scans today' }), skeleton(140))));
    return card;
  }
  if (T.series.s === 'err') {
    card.append(el('div', { class: 't-hc' }, el('div', { class: 't-hc-l' },
      el('div', { class: 't-lbl', text: 'Scans today' }), el('p', { class: 't-state' }, 'Could not load. ', retry()))));
    return card;
  }
  const days = T.series.v;
  const today = days[days.length - 1];
  const yesterday = days[days.length - 2];
  const usual = usualRange(days);
  const last14 = days.slice(-14);
  const top = Math.max(1, ...last14.map((d) => d.scans), usual ? usual[1] : 0);
  const failed = today.failed + today.failed_pages;

  const bars = el('div', { class: 't-bars' });
  last14.forEach((d, i) => {
    const hurt = d.failed + d.failed_pages > 0;
    bars.append(el('i', {
      class: [i === 13 ? 't' : '', hurt ? 'f' : '', weekdayOf(d.day) === 1 ? 'wk' : ''].filter(Boolean).join(' ') || null,
      style: 'height:' + (d.scans > 0 ? Math.max(3, d.scans / top * 100) : 0) + '%',
      title: etMonthDay(d.day + 'T12:00:00Z') + ': ' + intFmt(d.scans) + ' scans',
    }));
  });
  // Stop 2, D2: no usual-day box or line on the scans card (Austin dropped "A usual Thursday").

  const num = el('div', { class: 't-num', text: intFmt(today.scans) });
  card.append(el('div', { class: 't-hc' },
    el('div', { class: 't-hc-l' },
      el('div', { class: 't-lbl', text: 'Scans today' }),
      num,
      el('div', { class: 't-sub' },
        failed > 0 ? el('span', { class: 't-mac' }, route('problems', {}, failed + ' failed'), el('br')) : null,
        el('b', { text: intFmt(yesterday.scans) }), ' yesterday')),
    el('div', { class: 't-hc-r' }, bars,
      el('div', { class: 't-bars-cap' }, el('span', { text: 'The last 14 days' }), el('b', { text: 'today' })))));
  countUp(today.scans);
  return card;
}

// ---- the board ----------------------------------------------------------------
function boardCard(T, todayKey) {
  const card = el('section', { class: 't-card t-board' });
  const parts = [T.series, T.users, T.active];
  if (parts.every((p) => p.s === 'err')) {
    card.append(el('p', { class: 't-state t-boardfail' }, 'Could not load today. ', retry()));
    return card;
  }
  const S = T.series;
  const today = S.s === 'ok' ? S.v[S.v.length - 1] : null;
  const users = T.users.s === 'ok' ? T.users.v : null;
  const count = (kind) => users.filter((u) => kindOf(u) === kind).length;
  const planGo = (filter) => () => { C.usersPlan = filter; };
  const noneLeft = () => users.filter((u) => kindOf(u) === 'trial' && outOfFree(u)).length;
  // One cell: the figure from one read, the small line from the same or another.
  // A figure that failed leaves the figure out and says "Could not load" once, on the small line.
  const cell = (label, fp, figure, small, sp = fp) => [
    el('b', {}, fp.s === 'loading' ? skeleton(48) : fp.s === 'err' ? null : figure()),
    label,
    el('em', {}, fp.s === 'err' || sp.s === 'err' ? failedNote() : fp.s === 'loading' || sp.s === 'loading' ? skeleton(48) : small()),
  ];
  const signedUp = users && freshReps(T, todayKey);

  card.append(
    el('div', { class: 't-brow' },
      jump('t-on', { class: 't-bc' }, ...cell(el('span', { text: 'reps today' }), T.active,
        () => intFmt(T.active.v.filter((r) => r.on_today).length), () => intFmt(T.active.v.length) + ' this week')),
      route('problems', { class: 't-bc' + (today && today.failed + today.failed_pages > 0 ? ' bad' : '') },
        ...cell(el('span', { text: 'scans failed' }), S, () => intFmt(today.failed + today.failed_pages),
          () => intFmt(today.app_errors) + ' app ' + plural(today.app_errors, 'error', 'errors'))),
      jump('t-new', { class: 't-bc' }, ...cell(el('span', { text: 'signed up today' }), T.users,
        () => intFmt(signedUp.filter((u) => daysBack(u.created_at, todayKey) === 0).length), () => intFmt(signedUp.length) + ' this week'))),
    el('div', { class: 't-brow' },
      route('users', { class: 't-bc', onclick: planGo('pro') }, ...cell(el('span', {}, el('i', { class: 't-sw k-pay' }), 'paying'), T.users,
        () => intFmt(count('pro')), () => 'and ' + intFmt(count('comped')) + ' comped')),
      route('users', { class: 't-bc', onclick: planGo('trial') }, ...cell(el('span', {}, el('i', { class: 't-sw k-free' }), 'on free scans'), T.users,
        () => intFmt(count('trial')), () => intFmt(noneLeft()) + ' ' + plural(noneLeft(), 'has', 'have') + ' none left')),
      route('users', { class: 't-bc', onclick: planGo('lapsed') }, ...cell(el('span', {}, el('i', { class: 't-sw k-lapsed' }), 'lapsed'), T.users,
        () => intFmt(count('lapsed')), () => intFmt(lapsedWeek(T, todayKey).length) + ' this week', T.lapsed))));
  return card;
}

// ---- needs you ----------------------------------------------------------------
function needsRows(T, todayKey) {
  const rows = [];
  const d = T.live.s === 'ok' ? T.live.v.dash : null;
  if (d) {
    if (d.scanning_enabled === false) rows.push({ tone: 'bad', title: 'Scanning is off for every rep', sub: 'Every scan fails until it is turned back on.', href: 'settings' });
    if (d.budget_tripped) rows.push({ tone: 'bad', title: 'Monthly budget reached', sub: 'Scans fail until next month or a higher budget.', href: 'settings' });
  }
  const roster = rosterOf(T);
  // A row that names a rep waits for the roster; if it failed, "A rep" stands in.
  const named = T.users.s !== 'loading';
  if (named) {
    for (const r of T.active.s === 'ok' ? T.active.v : []) {
      if (r.fail_streak >= STUCK_AT && r.last_try_at && etDay(r.last_try_at) === todayKey) {
        rows.push({ tone: 'bad', title: nameIn(roster, r.user_id) + ' cannot scan', sub: r.fail_streak + ' scans in a row could not be read.', href: 'user/' + r.user_id + '/overview', who: r.user_id });
      }
    }
  }
  const since = newSince(T);
  // New causes as Problems judges them: one dealt with is no longer a row, one that happened again is.
  const fresh = (window.DT.problemsToday() || []).filter((g) => g.fresh && !g.dealt).sort((a, b) => b.events - a.events)[0];
  if (since && fresh) {
    rows.push({ tone: 'bad', title: 'A new error since the ' + etMonthDay(since.latest) + ' update', sub: fresh.title + ' for ' + fresh.people.size + ' ' + plural(fresh.people.size, 'rep', 'reps') + '.', href: 'problems' });
  }
  if (d && !d.budget_tripped && d.monthly_budget_usd > 0 && d.mtd_cost_usd / d.monthly_budget_usd >= 0.8) {
    rows.push({ tone: 'warn', title: 'Close to the monthly budget', sub: dollars(d.mtd_cost_usd) + ' of ' + dollars(d.monthly_budget_usd) + ' used this month.', href: 'settings' });
  }
  if (named && T.lapsed.s === 'ok') {
    // Those who opened the app since come first, most days first; then newest lapse first.
    const lapsed = lapsedWeek(T, todayKey).sort((a, b) => b.days_opened_since - a.days_opened_since || b.ended_at.localeCompare(a.ended_at));
    for (const x of lapsed) {
      const n = x.days_opened_since;
      rows.push({ tone: 'warn', title: nameIn(roster, x.user_id) + '’s subscription ended',
        sub: whenWord(x.ended_at, todayKey) + '. ' + (n === 0 ? 'Has not opened the app since.' : 'Opened the app on ' + n + ' ' + plural(n, 'day', 'days') + ' since.'),
        href: 'user/' + x.user_id + '/overview', who: x.user_id });
    }
  }
  return rows;
}

let needsOpen = false;
function needsCard(T, todayKey) {
  const card = el('section', { class: 't-card t-tight t-needs', id: 't-needs' });
  const sources = [T.live, T.problems, T.recent, T.phones, T.users, T.active, T.lapsed];
  const rows = needsRows(T, todayKey);
  const waiting = sources.some((p) => p.s === 'loading');
  const broken = sources.some((p) => p.s === 'err');
  card.append(el('h3', {}, 'Needs you', rows.length ? el('span', { class: 't-count', text: String(rows.length) }) : null));
  if (rows.length) {
    const shown = needsOpen ? rows : rows.slice(0, SHOWN_NEEDS);
    card.append(el('div', { class: 't-rows' }, shown.map((r) => route(r.href, { class: 't-row' },
      el('i', { class: 't-bar3 ' + r.tone }),
      el('div', { class: 'tx' }, el('div', { class: 't' }, r.title, r.who ? adminTag(T, r.who) : null), el('div', { class: 's', text: r.sub })),
      chevron()))));
    if (shown.length < rows.length) {
      card.append(el('button', { class: 't-more t-andmore', type: 'button', onclick: () => { needsOpen = true; render(); } },
        'and ' + (rows.length - shown.length) + ' more', chevron()));
    }
  } else if (!broken && waiting) card.append(skeleton(), el('br'), skeleton(180));
  else if (!broken) card.append(el('p', { class: 't-state t-calm', text: 'Nothing needs you.' }));
  if (broken) card.append(el('p', { class: 't-quiet' }, 'Some checks could not load. ', retry()));
  return card;
}

// ---- the cards below ----------------------------------------------------------
function onAppCard(T) {
  const card = el('section', { class: 't-card t-w7', id: 't-on' },
    cardHead('On the app today', route('users', {}, 'All reps', chevron())));
  if (T.users.s === 'err' || T.active.s === 'err') { card.append(cardFailed()); return card; }
  if (T.users.s === 'loading' || T.active.s === 'loading') { card.append(skeleton(), el('br'), skeleton(200)); return card; }
  const roster = rosterOf(T);
  // Most scans first, a failure first among equals; the cut keeps the busiest.
  const on = T.active.v.filter((r) => r.on_today)
    .sort((a, b) => b.scans_today - a.scans_today || (b.failed_today > 0) - (a.failed_today > 0));
  if (!on.length) { card.append(el('p', { class: 't-state', text: 'Nobody has opened the app today.' })); return card; }
  const shown = on.slice(0, SHOWN_ON_APP);
  const rows = Math.ceil(shown.length / 2);
  // Bars and their scale count scans alone; failed batches get their own line under the name.
  const top = Math.max(1, ...shown.map((r) => r.scans_today));
  // Down the left column, then the right.
  const grid = el('div', { class: 't-who2', style: '--rows:' + rows }, shown.map((r, i) => {
    const name = nameIn(roster, r.user_id);
    const bad = r.failed_today > 0;
    return route('user/' + r.user_id + '/overview', { class: i === 0 ? 'c1' : i === rows ? 'c2' : null },
      el('span', { class: 't-av sm', text: initialsOf(name) }),
      el('span', { class: 'n' }, name, adminTag(T, r.user_id), bad ? el('small', { class: 'f', text: r.failed_today + (r.failed_today === 1 ? ' failed batch' : ' failed batches') }) : null),
      el('span', { class: 'mb' }, el('u', { style: 'width:' + (r.scans_today / top * 100) + '%' })),
      el('b', { class: bad ? 'bad' : r.scans_today === 0 ? 'dim' : null, text: intFmt(r.scans_today) }));
  }));
  const more = on.length > SHOWN_ON_APP ? route('users', { class: 't-more t-andmore' }, 'and ' + (on.length - SHOWN_ON_APP) + ' more', chevron()) : null;
  card.append(el('div', {}, grid, more, el('p', { class: 't-why', text: 'Scans today beside each name. A failed batch returned no scans.' })));
  return card;
}

function signupsCard(T, todayKey) {
  const card = el('section', { class: 't-card', id: 't-new' });
  if (T.users.s !== 'ok') {
    card.append(cardHead('Signed up this week'), T.users.s === 'err' ? cardFailed() : skeleton(220));
    return card;
  }
  const fresh = freshReps(T, todayKey);
  card.append(cardHead('Signed up this week', fresh.length ? route('users', {}, 'All ' + fresh.length, chevron()) : null));
  if (!fresh.length) { card.append(el('p', { class: 't-state', text: 'Nobody has signed up this week.' })); return card; }
  card.append(el('div', { class: 't-rows snug' }, fresh.slice(0, 4).map((u) => {
    const name = repName(u);
    const kind = kindOf(u);
    const used = u.free_scans ? u.free_scans.used : 0;
    const all = kind === 'pro';
    const scanned = u.free_scans && u.free_scans.scans != null ? u.free_scans.scans > 0 : used > 0;
    const marks = all ? [true, true, true, true] : [true, scanned || !!u.last_scan_at, !!outOfFree(u), false];
    const line = kind === 'pro' ? 'Subscribed' : kind === 'comped' ? 'Comped' : outOfFree(u) ? 'Out of free scans'
      : used === 0 ? 'Has not scanned yet' : used + ' of ' + u.free_scans.cap + ' free scans used';
    return route('user/' + u.user_id + '/overview', { class: 't-row' },
      el('span', { class: 't-av', text: initialsOf(name) }),
      el('div', { class: 'tx' },
        el('div', { class: 't tline' }, el('span', {}, name, adminTag(T, u.user_id)),
          el('span', { class: 'steps4' }, marks.map((m) => el('i', { class: m ? (all ? 'done' : 'on') : null })))),
        el('div', { class: 's', text: whenWord(u.created_at, todayKey) + '. ' + line })));
  })), el('p', { class: 't-why', text: 'The four marks: signed up, first scan, out of free scans, subscribed.' }));
  return card;
}

function problemsCard(T) {
  const card = el('section', { class: 't-card t-w7' },
    cardHead('Problems today', route('problems', {}, 'All problems', chevron())));
  if (T.problems.s === 'loading') { card.append(skeleton(), el('br'), skeleton(180)); return card; }
  if (T.problems.s === 'err') { card.append(cardFailed()); return card; }
  if (!T.problems.v.some((p) => p.explain.kind !== 'limit')) { card.append(el('p', { class: 't-state', text: 'No problems today.' })); return card; }
  // Judged as Problems judges them: red when not dealt with, a cause dealt with plain and last.
  const judged = window.DT.problemsToday();
  if (judged === false) { card.append(cardFailed()); return card; }
  if (!judged) { card.append(skeleton(), el('br'), skeleton(180)); return card; }
  const tier = (g) => (g.tone === 'bad' ? 0 : g.dealt ? 2 : 1);
  const groups = judged.sort((a, b) => tier(a) - tier(b) || b.events - a.events);
  card.append(el('div', { class: 't-rows snug' }, groups.slice(0, 3).map((g) => route('problems', { class: 't-row' },
    el('i', { class: 't-bar3' + (g.dealt ? '' : g.tone === 'bad' ? ' bad' : ' warn') }),
    el('div', { class: 'tx' },
      el('div', { class: 't', text: g.title }),
      el('div', { class: 's', text: g.events + ' ' + plural(g.events, 'time', 'times') + ', ' + g.people.size + ' ' + plural(g.people.size, 'rep', 'reps') }))))));
  if (groups.length > 3) card.append(route('problems', { class: 't-more t-andmore' }, 'and ' + (groups.length - 3) + ' more', chevron()));
  return card;
}

function phonesCard(T) {
  const card = el('section', { class: 't-card t-mini' }, el('h3', {}, 'Phones by update'));
  if (T.phones.s === 'loading') { card.append(skeleton(80), el('br'), skeleton(180)); return card; }
  if (T.phones.s === 'err') { card.append(cardFailed()); return card; }
  const total = T.phones.v.reduce((n, u) => n + u.phones, 0);
  if (!total) { card.append(el('p', { class: 't-state', text: 'No phone has reported in yet. They start with the next app update.' })); return card; }
  // by update number, newest first; phones with no number last, as one
  const byNumber = new Map();
  for (const u of T.phones.v) {
    const n = appLabel(u, C.latestUpdate).n ?? -1;
    byNumber.set(n, (byNumber.get(n) || 0) + u.phones);
  }
  const groups = [...byNumber.entries()].sort((a, b) => b[0] - a[0]);
  const lead = C.latestUpdate != null && groups[0][0] === C.latestUpdate ? groups[0] : null;
  const shades = ['k-a', 'k-b', 'k-c', 'k-d'];
  const segs = groups.slice(0, 3).map(([, n]) => n);
  const rest = total - segs.reduce((n, v) => n + v, 0);
  if (rest > 0) segs.push(rest);
  card.append(el('div', { class: 't-mid' }, lead ? intFmt(lead[1]) : '0', el('small', { text: 'of ' + intFmt(total) })));
  card.append(el('div', { class: 't-cap', text: lead ? 'are on r' + lead[0] + ', the latest' : 'are on the latest update' }));
  card.append(el('div', { class: 't-stack' }, segs.map((n, i) => el('i', { class: shades[i], style: 'flex:' + n }))));
  card.append(route('updates', { class: 't-more' }, 'Updates', chevron()));
  return card;
}

function lastMessageCard(T) {
  const card = el('section', { class: 't-card t-mini' }, el('h3', {}, 'Last message'));
  if (T.message.s === 'loading') { card.append(skeleton(80), el('br'), skeleton(180)); return card; }
  if (T.message.s === 'err') { card.append(cardFailed()); return card; }
  const last = T.message.v;
  if (!last) card.append(el('p', { class: 't-state', text: 'Nothing sent yet.' }));
  else {
    const m = last.message;
    const lockOnly = m.in_app === false;
    const { push_sent: sent, push_opened: opened } = m.counts;
    const seen = lockOnly ? opened : m.counts.seen;
    const of = lockOnly ? sent : last.reps;
    const to = 'messages/' + m.id;
    const noSend = Math.max(0, last.reps - sent);
    const line = (n, text) => (n > 0 ? route(to, { class: 't-lockline' }, el('b', { text: intFmt(n) }), ' ' + text) : null);
    card.append(el('div', { class: 't-mid' }, lockOnly ? route(to, {}, intFmt(seen)) : intFmt(seen), el('small', { text: 'of ' + intFmt(of) + (lockOnly ? ' sent' : '') })),
      el('div', { class: 't-cap', text: (lockOnly ? 'opened “' : 'have seen “') + truncate(m.title || m.body, 40) + '”' }),
      el('div', { class: 't-prog' }, el('i', { style: 'width:' + (of > 0 ? Math.min(100, seen / of * 100) : 0) + '%' })),
      lockOnly ? line(sent - opened, 'sent without an open') : null,
      lockOnly ? line(noSend, 'with no recorded send') : null);
  }
  card.append(route('messages', { class: 't-more' }, 'Write a message', chevron()));
  return card;
}

function switchesCard(T) {
  const card = el('section', { class: 't-card t-switches' }, cardHead('Switches', route('settings', {}, 'Settings', chevron())));
  if (T.live.s === 'loading') { card.append(skeleton(), el('br'), skeleton(200)); return card; }
  if (T.live.s === 'err') { card.append(cardFailed()); return card; }
  const { dash, wall } = T.live.v;
  const on = dash.scanning_enabled;
  const [scanDot, wallDot, budgetDot] = (liveLines() || []).map(([kind]) => el('i', { class: 'dot ' + kind }));
  card.append(el('div', { class: 't-s3' },
    route('settings', {}, el('b', {}, scanDot, on === true ? 'On' : on === false ? 'Off' : 'Unknown'), el('span', { text: 'Scanning' })),
    route('settings', {}, el('b', {}, wallDot, wall === true ? 'On' : wall === false ? 'Off' : 'Unknown'), el('span', { text: 'Update wall' })),
    route('settings', {}, el('b', {}, budgetDot, dash.monthly_budget_usd == null ? 'Unknown' : dollars(dash.mtd_cost_usd),
      dash.monthly_budget_usd == null ? null : el('small', { text: 'of ' + dollars(dash.monthly_budget_usd) })), el('span', { text: 'Budget this month' }))));
  return card;
}

// One plain sentence per kind of change. A kind not listed reads "Changed a
// setting", never its raw name. Steps (STEPS) are left out before this runs.
const SETTING_WORDS = { min_build: 'the update wall', whats_new: 'the what’s new note', broadcast: 'the banner', departments: 'the department rates' };
// Steps on the way to a change, not changes: left out of the card.
const STEPS = new Set(['message_save', 'message_delete', 'import_upload_url', 'answer_import_question']);
const CHANGES = {
  set_config: (p) => (p.key === 'scanning_enabled' ? (p.value === false ? 'Turned scanning off.' : 'Turned scanning on.')
    : p.key === 'monthly_budget_usd' && Number.isFinite(p.value) ? 'Set the monthly budget to ' + dollars(p.value) + '.'
      : p.key === 'default_daily_scan_cap' ? (Number.isFinite(p.value) ? 'Set the daily scan limit to ' + intFmt(p.value) + '.' : 'Changed the daily scan limit.')
        : 'Changed a setting.'),
  set_client_config: (p, who, a) => (SETTING_WORDS[a.target_id] ? 'Changed ' + SETTING_WORDS[a.target_id] + '.' : 'Changed a setting.'),
  set_scan_cap: (p, who) => (p.daily_cap == null ? 'Set ' + who + ' back to the usual daily scan limit.' : 'Set ' + who + '’s daily scan limit to ' + intFmt(p.daily_cap) + '.'),
  set_entitlement: (p, who) => (p.new_plan === 'comped' || p.plan === 'comped' ? 'Comped ' + who + '.'
    : p.previous_plan === 'comped' ? 'Ended the comp for ' + who + '.' : 'Changed the plan for ' + who + '.'),
  set_free_scan_override: (p, who) => (p.new == null ? 'Set ' + who + ' back to the usual free scans.' : 'Set the free scans for ' + who + ' to ' + intFmt(p.new) + '.'),
  manual_entitlement_reset: (p, who) => 'Reset the plan for ' + who + '.',
  rc_refresh: (p, who) => 'Refreshed the subscription for ' + who + '.',
  set_user_profile: (p, who) => 'Edited the profile for ' + who + '.',
  set_user_note: (p, who) => 'Changed the note on ' + who + '.',
  ban_user: (p, who) => 'Blocked ' + who + '.',
  unban_user: (p, who) => 'Let ' + who + ' back in.',
  resend_confirmation: (p, who) => 'Sent ' + who + ' the confirmation email again.',
  send_password_reset: (p, who) => 'Sent ' + who + ' a password reset.',
  delete_user: () => 'Deleted a rep’s account.',
  export_user: (p, who) => 'Exported the deals for ' + who + '.',
  update_deal: (p, who) => 'Edited a deal for ' + who + '.',
  restore_deal: (p, who) => 'Restored a deal for ' + who + '.',
  replay_extraction: (p, who) => 'Read a scan again for ' + who + '.',
  add_admin: (p, who) => 'Made ' + who + ' an admin.',
  remove_admin: (p, who) => 'Removed ' + who + ' as an admin.',
  prune_table: () => 'Cleared out old records.',
  delete_orphans: (p) => 'Deleted ' + intFmt(p.deleted || 0) + ' unused ' + plural(p.deleted, 'file', 'files') + '.',
  create_import_job: (p, who) => 'Started an import for ' + who + '.',
  approve_import_job: (p, who) => 'Approved an import for ' + who + '.',
  abort_import_job: (p, who) => 'Stopped an import for ' + who + '.',
  purge_import_job: (p, who) => 'Cleared an import for ' + who + '.',
  message_send: (p, who, a, title) => 'Sent ' + title + ' to ' + intFmt(p.reps || 0) + ' ' + plural(p.reps, 'rep', 'reps') + '.',
  message_withdraw: (p, who, a, title) => 'Stopped ' + title + '.',
  message_test: () => 'Sent a test to their own phone.',
  message_remind: (p) => 'Reminded ' + intFmt(p.reps || 0) + ' ' + plural(p.reps, 'rep', 'reps') + '.',
  problem_mark: () => 'Marked a problem as dealt with.',
  problem_unmark: () => 'Undid a mark on a problem.',
};

function changeSentence(a, names, titles) {
  const who = names.get(a.target_user_id) || a.target_email || 'a rep';
  const title = titles.get(a.target_id) ? '“' + truncate(titles.get(a.target_id), 40) + '”' : 'a message';
  const make = CHANGES[a.action];
  return make ? make(a.params || {}, who, a, title) : 'Changed a setting.';
}

function changesCard(T, todayKey) {
  const card = el('section', { class: 't-card' }, cardHead('Your recent changes', route('log', {}, 'Full log', chevron())));
  // The names wait for the roster; if it failed, the email stands.
  if (T.changes.s === 'loading' || (T.changes.s === 'ok' && T.users.s === 'loading')) { card.append(skeleton(), el('br'), skeleton(180)); return card; }
  if (T.changes.s === 'err') { card.append(cardFailed()); return card; }
  const { rows, titles } = T.changes.v;
  if (!rows.length) { card.append(el('p', { class: 't-state', text: 'No changes yet.' })); return card; }
  const names = rosterOf(T) || new Map();
  card.append(el('div', { class: 't-rows snug' }, rows.map((a) => el('div', { class: 't-row' }, el('div', { class: 'tx' },
    el('div', { class: 't', text: changeSentence(a, names, titles) }),
    el('div', { class: 's', text: whenWord(a.created_at, todayKey) + ' at ' + clockTime(a.created_at) }))))));
  return card;
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------
window.DT.viewToday = () => {
  const T = C.today || freshToday();
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: ET });
  const head = el('div', { class: 't-head' }, el('h1', { text: 'Today' }), dateLine());
  if (['live', 'series', 'users', 'problems', 'phones', 'message', 'changes', 'active', 'lapsed'].every((k) => T[k].s === 'err')) {
    return el('div', { class: 't-page' }, head,
      el('section', { class: 't-card' }, el('p', { class: 't-state' }, 'Could not load today. ', retry())));
  }
  return el('div', { class: 't-page' }, head,
    el('div', { class: 't-grid' },
      heroCard(T),
      boardCard(T, todayKey),
      needsCard(T, todayKey),
      el('div', { class: 't-below' },
        onAppCard(T),
        signupsCard(T, todayKey),
        problemsCard(T),
        el('div', { class: 't-two' }, phonesCard(T), lastMessageCard(T)),
        switchesCard(T),
        changesCard(T, todayKey))));
};

window.DT.todayDateLine = dateLine;
window.DT.changeSentence = changeSentence; // the Log reads each change in the same words
window.DT.changeSteps = STEPS;
window.DT.loadToday = loadToday;
})();

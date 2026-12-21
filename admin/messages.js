/* Deal Tracker Admin v3, Messages: the list, Write a message, and what became
   of a sent one. Registers in DT.screens (core.js). Routes: #/messages,
   #/messages/new, #/messages/<id> (results), #/messages/<id>/edit (a draft).
   Every part has its own loading, ready and failed state. Nothing is shown as
   sent unless the server said so. Loaded after today.js. */
(() => {
'use strict';
const {
  state, adminApi, el, intFmt, truncate, icon, etLong, initialsOf, nav, render, brandMark, ET, ensureUsers, appLabel, repName, accounts, DEMO_NAME,
} = window.DT;
const C = state.cache;

const SHOWN_WHO = 8;
const SENT_MEANS = 'Sent means the notification went out. The panel cannot tell whether a phone showed it.';
const FOLD_WHO = 12; // Who shows every rep up to this many, then folds to SHOWN_WHO
const MAX_POINTS = 8;
const MAX_REPS = 500;
const SHOWN_MATCHES = 6;
const WHATS_NEW = 'What’s new'; // the app's own spelling (admin-api messages.ts)

// ---------------------------------------------------------------------------
// SHARED with today.js: etDay, etMonthDay, plural, rosterOf, nameIn,
// clockTime, daysBack, skeleton, chevron, cardHead, route (small helpers,
// copied so this file stands alone)
// ---------------------------------------------------------------------------
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
const etMonthDay = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });
const plural = (n, one, many) => (n === 1 ? one : many);
const rosterOf = window.DT.rosterNames;
const nameIn = (roster, id) => (roster && roster.get(id)) || 'A rep';
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' })
  .replace(' AM', ' am').replace(' PM', ' pm');
const daysBack = (iso, todayKey) => Math.round((Date.parse(todayKey) - Date.parse(etDay(iso))) / 86400000);
const skeleton = (w) => el('span', { class: 'skeleton m-sk', style: w ? 'width:' + w + 'px' : null });
const chevron = () => icon('right', true);
const cardHead = (title, link) => el('h3', {}, title, el('span', { class: 'sp' }), link);
const route = (href, attrs, ...kids) => el('a', Object.assign({ href: '#/' + href }, attrs), ...kids);

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------
const todayKey = () => etDay(new Date().toISOString());
const dayWord = (iso) => (daysBack(iso, todayKey()) === 0 ? 'Today' : etMonthDay(iso));
const stamp = (iso, ref) => (etDay(iso) === etDay(ref) ? 'at ' : etMonthDay(iso) + ' at ') + clockTime(iso);
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const idOf = (s) => (/^\d+$/.test(s || '') ? Number(s) : null);
const titleOf = (m) => m.title || (m.kind === 'whats_new' ? WHATS_NEW : truncate(m.body, 60));
// A server sentence shown to a rep of the panel always ends with a full stop.
const dot = (t) => (/[.!?]$/.test(t) ? t : t + '.');
// "4 days ago" in words (the shell's relTime says "4d ago").
function agoWords(iso) {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  const n = mins < 60 ? mins : mins < 1440 ? Math.round(mins / 60) : Math.round(mins / 1440);
  if (mins < 1) return 'just now';
  const unit = mins < 60 ? ['minute', 'minutes'] : mins < 1440 ? ['hour', 'hours'] : ['day', 'days'];
  return n + ' ' + plural(n, unit[0], unit[1]) + ' ago';
}
// Why a rep has not seen it (the server's not_seen_reason), as one rep's row says it and as a count says it.
const dayName = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, weekday: 'long' });
const sinceWord = (iso) => (daysBack(iso, todayKey()) < 7 ? dayName(iso) : etMonthDay(iso));
const REASON_ROW = {
  no_phone: (r, m) => (m.legacy_key === 'broadcast' ? 'On a phone that has not updated. It shows there, but the panel cannot tell who saw it.'
    : 'On a phone that has not updated, so it cannot show this message.'),
  not_updated: () => 'Has not updated yet.',
  not_opened_since: (r) => 'Has not opened the app since ' + (r.last_seen_at ? sinceWord(r.last_seen_at) : 'it went out') + '.',
  not_delivered: () => 'Opened the app, but the phone has not picked it up yet.',
  delivered_not_seen: (r, m) => 'Reached the phone ' + stamp(r.delivered_at, m.sent_at) + '. Not on screen yet.',
};
const REASON_COUNT = {
  no_phone: ['is on a phone that has not updated.', 'are on phones that have not updated.'],
  not_updated: ['has not updated yet.', 'have not updated yet.'],
  not_opened_since: ['has not opened the app since it went out.', 'have not opened the app since it went out.'],
  not_delivered: ['opened the app, but the phone has not picked it up yet.', 'opened the app, but their phones have not picked it up yet.'],
  delivered_not_seen: ['opened the app, but the message has not been on screen yet.', 'opened the app, but the message has not been on screen yet.'],
};
const REASON_CHIP = { no_phone: 'Not updated', not_updated: 'Not updated', not_opened_since: 'Not opened', not_delivered: 'Not picked up', delivered_not_seen: 'Not opened yet' };
// The panel's words for a refused reminder, chosen by the server's code (never its text).
// Not showing needs no line: the page says it is stopped or ended.
const REMIND_REFUSED = ['not_showing', 'too_soon', 'none', 'no_push', 'automatic'];
function remindRefusal(code, m) {
  if (code === 'too_soon') {
    const last = Math.max(Date.parse(m.sent_at) || 0, Date.parse(m.reminded_at) || 0);
    return 'They can be reminded ' + (m.reminded_at ? 'again ' : '') + 'after ' + stamp(new Date(last + 3600000).toISOString(), new Date().toISOString()).replace(/^at /, '') + '.';
  }
  return {
    none: 'None of them allow notifications, so there is no one to remind.',
    no_push: 'This message went out without a notification, so there is nothing to remind them with.',
    automatic: 'The subscription notice goes out by itself, so there is no one to remind.',
  }[code] || null;
}
const KIND_WORD = { banner: 'A note', whats_new: WHATS_NEW, lapse: 'Automatic' };
// The demo account gets messages like a rep but is never counted as one.
const isDemo = (id) => !!C.demoUser && C.demoUser.user_id === id;
const PLAN_WORD = { pro: 'Paying', trial: 'On free scans', lapsed: 'Lapsed', comped: 'Comped' };

// A lock-screen-only message is never showing: nothing of it is in the app.
const isShowing = (m) => m.status === 'sent' && m.in_app !== false && (!m.ends_at || Date.parse(m.ends_at) > Date.now());
// What a sent message that is not showing says in a list.
const notShowingWord = (m) => (m.in_app === false && m.status === 'sent' ? 'Lock screen only' : statusOf(m).word);
// What a message is now: showing, ended, stopped or a draft.
function statusOf(m) {
  if (m.status === 'draft') return { word: 'Draft', tone: 'gray' };
  if (m.status === 'withdrawn') return { word: 'Stopped', tone: 'gray' };
  if (isShowing(m)) return { word: 'Showing now', tone: 'good' };
  if (m.status === 'sent' && m.in_app === false) return { word: 'Sent', tone: 'gray' };
  return { word: 'Ended ' + etMonthDay(m.ends_at), tone: 'gray' };
}

// 23:59 Eastern on a day ('YYYY-MM-DD'), as an ISO instant.
function etEndOf(day) {
  for (const off of ['-04:00', '-05:00']) {
    const d = new Date(day + 'T23:59:00' + off);
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: ET, hour: '2-digit', hour12: false }).format(d);
    if (!Number.isNaN(d.getTime()) && etDay(d.toISOString()) === day && hour === '23') return d.toISOString();
  }
  return null;
}
const in14Days = () => new Date(Date.now() + 14 * 86400000).toISOString();

// The words on the lock screen (the same rule as admin-api pushContent).
function lockWords(m) {
  const cut = (t) => {
    if (t.length <= 180) return t;
    const room = t.slice(0, 177);
    const sp = room.lastIndexOf(' ');
    return (sp > 0 ? room.slice(0, sp) : room).trimEnd() + '...';
  };
  return { title: m.title || (m.kind === 'whats_new' ? WHATS_NEW : null), body: cut(m.body) };
}

function audienceWords(a) {
  if (a.all === true) return 'Everyone';
  if (a.user_ids) {
    const n = a.user_ids.filter((id) => !isDemo(id)).length;
    return [n ? n + ' chosen ' + plural(n, 'rep', 'reps') : '', n < a.user_ids.length ? 'the demo account' : ''].filter(Boolean).join(' and ').replace(/^t/, 'T');
  }
  const bits = [];
  if (a.since_update_at) {
    const o = updateOptions().find((x) => x.value === a.since_update_at);
    bits.push('Reps on ' + (o && typeof o.key === 'number' ? 'r' + o.key : 'the ' + etMonthDay(a.since_update_at) + ' update') + ' or later');
  }
  if (a.plans) bits.push((a.plans.map((p) => PLAN_WORD[p] || p)).join(', '));
  return bits.join(', ') || 'Nobody';
}
const howWords = (m) => (m.in_app && m.push ? 'In the app and on the lock screen' : m.push ? 'On the lock screen' : 'In the app');

// ---------------------------------------------------------------------------
// Icons not in the shell's set (Feather paths)
// ---------------------------------------------------------------------------
const MORE_ICONS = {
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  phone: '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
};
function moreIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i s');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = MORE_ICONS[name];
  return svg;
}

// ---------------------------------------------------------------------------
// Loading: every part has { s: 'loading' | 'ok' | 'err', v }
// ---------------------------------------------------------------------------
const part = () => ({ s: 'loading', v: null });
const M = {
  list: part(),
  phones: part(), everyone: part(),
  detail: new Map(),     // id -> part of { message, results, total }
  totals: new Map(),     // id -> reps in its audience
  note: '',              // one line shown once on the list (a draft was deleted)
  who: 'all', whoAll: false,
  lapse: null,           // the notice's own words, from messages_list
  lapseOpen: false,      // the Automatic card shows the reps it went to
};
const remindSay = new Map(); // id -> what Remind said, kept over a redraw

// Keep the field a person is typing in when a load lands and the page is drawn again.
function keepFocus(work) {
  const a = document.activeElement;
  const key = a && a.dataset ? a.dataset.f : null;
  const start = key && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
  work();
  if (!key) return;
  const b = document.querySelector('[data-f="' + key + '"]');
  if (!b) return;
  b.focus();
  if (start && typeof b.setSelectionRange === 'function') b.setSelectionRange(start[0], start[1]);
}

let queued = false;
function repaint() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (state.view === 'panel' && state.route.name === 'messages') keepFocus(render);
  });
}

function fill(target, key, work) {
  return work().then((v) => { target[key] = { s: 'ok', v }; }, (e) => {
    if (e.handled) return;
    if (target[key].s !== 'ok') target[key] = { s: 'err', v: null, code: e.code };
  }).then(repaint);
}

function loadTotals(messages) {
  for (const m of messages) {
    if (m.kind === 'lapse' || m.status === 'draft' || M.totals.has(m.id)) continue;
    if (C.users && m.audience.user_ids && Object.keys(m.audience).length === 1) { M.totals.set(m.id, m.audience.user_ids.filter((id) => !isDemo(id)).length); continue; }
    M.totals.set(m.id, null);
    adminApi('message_audience', { audience: m.audience }).then((r) => { M.totals.set(m.id, r.reps); repaint(); }, (e) => {
      if (!e.handled) M.totals.delete(m.id);
    });
  }
}

function loadList() {
  fill(M, 'list', async () => {
    const got = await adminApi('messages_list');
    M.lapse = got.lapse_copy;
    loadTotals(got.messages);
    return got.messages;
  });
}

const loadRoster = () => { if (!C.users) ensureUsers().then(repaint, () => {}); };
function loadPhones() { if (M.phones.s !== 'ok') fill(M, 'phones', async () => (await adminApi('phones_by_update')).updates); }
function loadEveryone() {
  if (M.everyone.s !== 'ok') fill(M, 'everyone', async () => (await adminApi('message_audience', { audience: { all: true } })).reps);
}

function loadDetail(id) {
  const slot = M.detail.get(id) || part();
  M.detail.set(id, slot.s === 'ok' ? slot : part());
  const target = { d: M.detail.get(id) };
  fill(target, 'd', () => adminApi('message_get', { id })).then(() => { M.detail.set(id, target.d); repaint(); });
}

const retry = (work) => el('button', { class: 'm-retry', type: 'button', onclick: work }, 'Try again');
const cardFailed = (work) => el('p', { class: 'm-state' }, 'Could not load. ', retry(work));

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const pill = (word, tone) => el('span', { class: 'm-pill ' + tone, text: word });
// Written from a rep's page (#/messages/new/<rep id>), Back returns to that rep. Written from the Problems screen
// (#/messages/new/<id>,<id>,.../from-problems, up to 50 reps), Back returns to Problems.
const MAX_FROM_PROBLEMS = 50;
const fromProblems = (r) => r.args[0] === 'new' && r.args[2] === 'from-problems';
// Written from Updates (#/messages/new/update/<update id>): "Reps on an update or later" with that update picked. Back returns to Updates.
const updateOf = (r) => (r.args[0] === 'new' && r.args[1] === 'update' ? r.args[2] || null : null);
const repsOf = (r) => (r.args[0] === 'new' && r.args[1] && !updateOf(r)
  ? [...new Set(r.args[1].split(',').filter(Boolean))].slice(0, fromProblems(r) ? MAX_FROM_PROBLEMS : 1) : []);
const repOf = (r) => (fromProblems(r) ? null : repsOf(r)[0] || null);
const backOf = (r) => (updateOf(r) ? { href: '#/updates', label: 'Updates' } : fromProblems(r) ? { href: '#/problems/keep', label: 'Problems' }
  : repOf(r) ? { href: '#/user/' + repOf(r) + '/overview', label: nameIn(rosterOf(), repOf(r)) }
    : r.args.length ? { href: '#/messages', label: 'Messages' } : null);
const kicker = (right) => {
  const back = backOf(state.route) || { href: '#/messages', label: 'Messages' };
  return el('div', { class: 'm-kicker' }, el('a', { class: 'm-back', href: back.href }, icon('back', true), back.label),
    right ? el('span', { class: 'm-kick-r', text: right }) : null);
};
const lead = (...kids) => el('p', { class: 'm-lead' }, ...kids);
const btn = (text, attrs, iconName) => el('button', Object.assign({ type: 'button', class: 'btn' }, attrs), iconName ? moreIcon(iconName) : null, text);

function row(href, titleText, subText, end, extra) {
  return route(href, { class: 'm-row' },
    el('div', { class: 'tx' }, el('div', { class: 't' }, titleText, extra), el('div', { class: 's', text: subText })), end || chevron());
}

// ===========================================================================
// The list
// ===========================================================================
function seenEnd(seen, total, word = 'seen') {
  return el('span', { class: 'm-end' }, el('b', { text: total == null ? intFmt(seen) : intFmt(seen) + ' of ' + intFmt(total) }), word);
}
// A lock-screen-only message counts the ones who opened the app from its notification, of those it was sent to.
const seenEndOf = (m) => (m.in_app === false ? seenEnd(m.counts.push_opened, m.counts.push_sent, 'opened') : seenEnd(m.counts.seen, M.totals.get(m.id)));

function listPage() {
  const L = M.list;
  const head = el('div', { class: 'm-head' },
    el('div', {}, el('h1', { text: 'Messages' })),
    btn('Write a message', { class: 'btn btn-primary', onclick: () => { newForm(null); nav('messages/new'); } }, 'plus'));
  const page = el('div', { class: 'm-page' }, head);
  if (L.s === 'loading') { page.append(lead(skeleton(260)), el('section', { class: 'm-card' }, skeleton(), el('br'), skeleton(200))); return page; }
  if (L.s === 'err') {
    page.append(el('section', { class: 'm-card' }, el('p', { class: 'm-state' }, 'Could not load messages. ', retry(() => { M.list = part(); loadList(); repaint(); }))));
    return page;
  }
  const all = L.v;
  const own = all.filter((m) => m.kind !== 'lapse');
  const lapses = all.filter((m) => m.kind === 'lapse' && m.status !== 'draft' && !(m.audience.user_ids || []).some(isDemo));
  const showing = own.filter(isShowing);
  const sent = own.filter((m) => m.status !== 'draft' && !isShowing(m));
  const drafts = own.filter((m) => m.status === 'draft');
  const n = showing.length;
  page.append(lead(n === 0 ? 'Nothing is showing to reps now.' : n === 1 ? 'One message is showing to reps now.' : n + ' messages are showing to reps now.'));
  if (M.note) page.append(el('p', { class: 'm-done' }, moreIcon('check'), M.note));

  const endWord = (m) => (isShowing(m) ? (m.ends_at ? 'Until ' + etMonthDay(m.ends_at) : 'Until you stop it') : notShowingWord(m));
  const sentRow = (m) => row('messages/' + m.id, titleOf(m),
    dayWord(m.sent_at) + '. ' + KIND_WORD[m.kind] + '. ' + endWord(m),
    seenEndOf(m));
  const section = (title, rows) => el('section', { class: 'm-card m-tight' }, cardHead(title), el('div', { class: 'm-rows' }, rows));

  // Showing now and Sent on the left, Automatic and Drafts on the right (two columns from 1260).
  const left = el('div', { class: 'm-col' });
  const right = el('div', { class: 'm-col' });
  if (showing.length) left.append(section('Showing now', showing.map(sentRow)));
  if (sent.length) left.append(section('Sent', sent.map(sentRow)));
  if (!showing.length && !sent.length) left.append(el('section', { class: 'm-card m-tight' }, el('p', { class: 'm-state', text: 'Nothing sent yet.' })));
  const lapseSeen = lapses.reduce((t, m) => t + m.counts.seen, 0);
  const roster = rosterOf();
  const lapseReps = lapses.map((m) => row('messages/' + m.id, nameIn(roster, (m.audience.user_ids || [])[0]),
    'Sent ' + dayWord(m.sent_at) + '. ' + (m.counts.seen ? 'Seen.' : 'Not seen yet.')));
  right.append(el('section', { class: 'm-card m-tight' },
    cardHead('Automatic'),
    el('div', { class: 'm-rows' }, el('div', { class: 'm-row' },
      el('div', { class: 'tx' }, el('div', { class: 't', text: M.lapse.title }),
        el('div', { class: 's', text: M.lapse.body }),
        el('div', { class: 's', text: 'Sent when a subscription ends. ' + (lapses.length ? 'Sent ' + lapses.length + ' ' + plural(lapses.length, 'time', 'times') + '.' : 'Not sent yet.') })),
      lapses.length ? seenEnd(lapseSeen, lapses.length) : null)),
    lapses.length ? el('button', { class: 'm-more', type: 'button', onclick: () => { M.lapseOpen = !M.lapseOpen; repaint(); } },
      M.lapseOpen ? 'Fewer' : 'See who got it', chevron()) : null,
    M.lapseOpen ? el('div', { class: 'm-rows' }, lapseReps) : null));
  if (drafts.length) {
    right.append(section('Drafts', drafts.map((m) => row('messages/' + m.id + '/edit', titleOf(m),
      'Started ' + etMonthDay(m.created_at) + '. ' + KIND_WORD[m.kind]))));
  }
  page.append(el('div', { class: 'm-lists' }, left, right));
  return page;
}

// ===========================================================================
// Write a message
// ===========================================================================
let F = null;   // the form
let S = { phase: 'idle' };  // the send: idle, confirm, sending, failed, sent
let A = { s: 'none', key: '' };  // the live count for the chosen audience
let U = null;   // the nodes the form repaints in place
let prefilled = null; // the rep the form was opened for, from that rep's page
let draftState = { s: 'idle', text: '' }; // "Draft saved." and the like
let testState = { s: 'idle', text: '' }; // the test's result, shown under the test button
let seeAll = false; // the live count shows every rep it names
const stopped = new Map(); // id -> what Stop showing it said, kept over a redraw

function newForm(seed) {
  S = { phase: 'idle' };
  draftState = { s: 'idle', text: '' };
  testState = { s: 'idle', text: '' };
  A = { s: 'none', key: '' };
  seeAll = false;
  F = Object.assign({
    id: null, kind: 'banner', severity: 'info', title: '', body: '', items: [], button: false, label: '', url: '',
    aud: 'all', since: '', plans: [], reps: [], search: '', arrive: 'app', mirror: null, end: 'days', endDate: '',
  }, seed || {});
}

// A stored message, as the form.
function formOf(m) {
  const a = m.audience || {};
  const aud = a.all ? 'all' : a.user_ids ? 'reps' : a.plans ? 'plans' : 'since';
  const future = m.ends_at && Date.parse(m.ends_at) > Date.now();
  return {
    id: m.status === 'draft' ? m.id : null, kind: m.kind, severity: m.severity, title: m.title || '', body: m.body,
    items: (m.items || []).slice(), button: !!(m.action && m.action.type === 'url'),
    label: m.action && m.action.type === 'url' ? m.action.label : '', url: m.action && m.action.type === 'url' ? m.action.url : '',
    aud, since: a.since_update_at || '', plans: (a.plans || []).slice(), reps: (a.user_ids || []).slice(), search: '',
    arrive: m.in_app && m.push ? 'both' : m.push ? 'lock' : 'app',
    mirror: m.legacy_key === 'broadcast', end: m.ends_at ? (future ? 'date' : 'days') : 'none',
    endDate: future ? etDay(m.ends_at) : '',
  };
}

const inApp = () => F.arrive !== 'lock';
const pushOn = () => F.arrive !== 'app';
// Reps on a phone too old to show messages (no check-in): the old-phones note is for them.
const oldPhones = () => (liveCount() && F.aud === 'all' ? liveCount().no_phone : 0);
const mirrorEligible = () => F.kind === 'banner' && F.aud === 'all' && inApp() && oldPhones() > 0;
// The old-phones note: on by default for a note to everyone (decision 22).
const mirrorOn = () => mirrorEligible() && (F.mirror === null ? true : F.mirror);
// A note also shown on older phones cannot end (the old app has no end for it).
// A lock-screen-only message has no question about it: it keeps the 14 days, so Remind closes by itself.
function endsAt() {
  if (!inApp()) return in14Days();
  if (mirrorOn() || F.end === 'none') return null;
  return F.end === 'date' ? (F.endDate ? etEndOf(F.endDate) : null) : in14Days();
}
function audienceObj() {
  if (F.aud === 'all') return { all: true };
  if (F.aud === 'since') return F.since ? { since_update_at: F.since } : null;
  if (F.aud === 'plans') return F.plans.length ? { plans: F.plans } : null;
  return F.reps.length ? { user_ids: F.reps } : null;
}
function draftBody() {
  return {
    kind: F.kind,
    severity: F.kind === 'banner' ? F.severity : 'info',
    title: F.title.trim() || null,
    body: F.body.trim(),
    items: F.kind === 'whats_new' ? F.items.map((x) => x.trim()).filter(Boolean) : [],
    action: F.button ? { type: 'url', url: F.url.trim(), label: F.label.trim() } : null,
    in_app: inApp(),
    push: pushOn(),
    audience: audienceObj(),
    ends_at: endsAt(),
    mirror_broadcast: mirrorOn(),
  };
}
// Why it cannot be sent yet, in the server's own words; '' when it can.
function problem() {
  if (!F.body.trim()) return 'Write the message.';
  if (!audienceObj()) return F.aud === 'plans' ? 'Choose at least one plan.' : F.aud === 'reps' ? 'Choose at least one rep.' : 'Choose an update.';
  if (F.button && !F.label.trim()) return 'Give the button its words.';
  if (F.button && !/^https:\/\//i.test(F.url.trim())) return 'The button link must start with https://';
  if (!mirrorOn() && F.end === 'date' && !endsAt()) return 'Pick the last day.';
  return '';
}
// The live count, only while it answers the audience as it stands now.
const liveCount = () => (A.s === 'ok' && audienceObj() && A.key === JSON.stringify(audienceObj()) ? A.v : null);
// Only the demo account is in the audience: it can be sent to, and no rep is counted.
const onlyDemo = () => !!liveCount() && liveCount().reps === 0 && liveCount().demo;
// Reps who will get it: with Lock screen only, the ones who allow notifications.
const reachCount = () => (liveCount() ? (F.arrive === 'lock' ? liveCount().with_push : liveCount().reps) : null);

// ---- the live count ----------------------------------------------------------
let audTimer = null;
let audSeq = 0;
function refreshAudience() {
  const a = audienceObj();
  clearTimeout(audTimer);
  if (!a) { A = { s: 'none', key: '' }; paintLive(); return; }
  const key = JSON.stringify(a);
  if (A.key === key && A.s === 'ok') { paintLive(); return; }
  A = { s: 'loading', key };
  paintLive();
  const mine = ++audSeq;
  audTimer = setTimeout(() => {
    adminApi('message_audience', { audience: a }).then((v) => {
      if (mine === audSeq) { A = { s: 'ok', key, v }; paintLive(); }
    }, (e) => {
      if (mine === audSeq && !e.handled) { A = { s: 'err', key }; paintLive(); }
    });
  }, 250);
}

// ---- sections ------------------------------------------------------------------
function choice(name, value, current, title, sub, onPick, extra, count) {
  const on = current === value;
  return el('label', { class: 'm-choice' + (on ? ' on' : '') },
    el('input', { type: 'radio', name, checked: on, 'data-f': name + '-' + value, onchange: () => onPick(value) }),
    el('i', { class: 'm-radio' }),
    el('div', {}, el('b', { text: title }), sub ? el('span', { text: sub }) : null, extra),
    count);
}
const section = (n, title, ...kids) => el('div', { class: 'm-q' }, el('div', { class: 'm-qh' }, el('span', { class: 'm-qn', text: String(n) }), el('h3', { text: title })), ...kids);
function field(label, max, value, input) {
  return el('div', { class: 'm-f' }, el('label', {}, label, el('em', { class: 'm-count', text: value.length + ' of ' + max })), input);
}
const countOf = (input) => input.closest('.m-f').querySelector('.m-count');

function kindSection() {
  const pick = (v) => { F.kind = v; paintAll(); };
  return section(1, 'What kind of message?', el('div', { class: 'm-choices two' },
    choice('kind', 'banner', F.kind, 'A note', 'A short line at the top of the app.', pick),
    choice('kind', 'whats_new', F.kind, WHATS_NEW, 'A title and a few points, shown once.', pick)));
}

// A field that grows to show every word typed. A one-line field is still one
// paragraph: Enter does nothing and a pasted line break becomes a space.
function grow(input) {
  const fit = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 2 + 'px'; };
  input.addEventListener('input', fit);
  requestAnimationFrame(fit);
}
function growing(attrs, oneLine) {
  const input = el('textarea', Object.assign({ class: 'm-input', rows: oneLine ? 1 : 3 }, attrs));
  if (oneLine) {
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    input.addEventListener('input', () => { if (/\n/.test(input.value)) input.value = input.value.replace(/\s*\n\s*/g, ' '); });
  }
  grow(input);
  return input;
}

function saySection() {
  const text = (key, max, area) => {
    const input = growing({ maxlength: max, 'data-f': 'say-' + key }, !area);
    input.value = F[key];
    input.addEventListener('input', () => { F[key] = input.value; countOf(input).textContent = input.value.length + ' of ' + max; onType(); });
    return input;
  };
  const kids = [
    field('Title (optional)', 60, F.title, text('title', 60, false)),
    field('Text', 500, F.body, text('body', 500, true)),
  ];
  if (F.kind === 'whats_new') {
    const pts = el('div', { class: 'm-points' }, F.items.map((p, i) => {
      const input = growing({ maxlength: 140, 'data-f': 'point-' + i, 'aria-label': 'Point ' + (i + 1) }, true);
      input.value = p;
      input.addEventListener('input', () => { F.items[i] = input.value; onType(); });
      return el('div', { class: 'm-pt' }, input, el('button', { class: 'm-x', type: 'button', 'aria-label': 'Remove this point', onclick: () => { F.items.splice(i, 1); paintAll(); } }, moreIcon('x')));
    }));
    kids.push(el('div', { class: 'm-f' }, el('label', {}, 'Points', el('em', { text: F.items.length + ' of ' + MAX_POINTS })), pts));
    if (!F.title.trim()) kids.push(el('p', { class: 'm-why', text: 'With no title, the card reads “' + WHATS_NEW + '”.' }));
  } else {
    const seg = (v, word) => el('button', { type: 'button', class: 'm-seg' + (F.severity === v ? ' on' : ''), 'aria-pressed': String(F.severity === v), onclick: () => { F.severity = v; paintAll(); } }, word);
    kids.push(el('div', { class: 'm-f' }, el('label', {}, 'How it looks'), el('div', { class: 'm-segs' }, seg('info', 'Normal'), seg('warning', 'Warning'), seg('critical', 'Urgent'))));
  }
  if (F.kind === 'whats_new' && F.items.length < MAX_POINTS) {
    kids.push(el('div', { class: 'm-adders' }, el('button', { class: 'm-more', type: 'button', onclick: () => { F.items.push(''); paintAll(); const t = document.querySelector('[data-f="point-' + (F.items.length - 1) + '"]'); if (t) t.focus(); } }, moreIcon('plus'), 'Add a point')));
  }
  if (!F.button) kids.push(el('div', { class: 'm-adders' }, el('button', { class: 'm-more', type: 'button', onclick: () => { F.button = true; paintAll(); } }, moreIcon('plus'), 'Add a button')));
  else {
    const label = el('input', { type: 'text', class: 'm-input', maxlength: 24, 'data-f': 'btn-label', placeholder: 'Button words' });
    label.value = F.label;
    label.addEventListener('input', () => { F.label = label.value; countOf(label).textContent = label.value.length + ' of 24'; onType(); });
    const url = growing({ maxlength: 300, 'data-f': 'btn-url', placeholder: 'https://', inputmode: 'url' }, true);
    url.value = F.url;
    url.addEventListener('input', () => { F.url = url.value; onType(); });
    kids.push(el('div', { class: 'm-f m-btnf' },
      field('Button words', 24, F.label, label),
      el('div', { class: 'm-f' }, el('label', {}, 'Button link'), url),
      el('button', { class: 'm-more', type: 'button', onclick: () => { F.button = false; paintAll(); } }, moreIcon('x'), 'Take the button off')));
  }
  return section(2, 'What does it say?', ...kids);
}

function matches() {
  const words = fold(F.search).split(/\s+/).filter(Boolean);
  if (!words.length || !C.users) return [];
  return accounts().filter((u) => !F.reps.includes(u.user_id)
    && words.every((w) => fold(repName(u) + ' ' + (u.is_demo ? '' : u.email || '')).includes(w))).slice(0, SHOWN_MATCHES);
}

function whoSection() {
  const pick = (v) => {
    F.aud = v;
    if (v === 'since' && !F.since && M.phones.s === 'ok') F.since = updateOptions()[0] ? updateOptions()[0].value : '';
    paintAll();
    refreshAudience();
  };
  const cnt = (n) => (n == null ? null : el('span', { class: 'm-cnt', text: intFmt(n) + ' ' + plural(n, 'rep', 'reps') }));
  const now = (v) => (F.aud === v && liveCount() ? cnt(liveCount().reps) : null);
  const choices = [choice('aud', 'all', F.aud, 'Everyone', null, pick, null, now('all') || cnt(M.everyone.s === 'ok' ? M.everyone.v : null))];
  const opts = updateOptions();
  const sel = el('select', { 'data-f': 'since', 'aria-label': 'Update', disabled: !opts.length, onchange: (e) => { F.since = e.target.value; refreshAudience(); } },
    opts.length ? opts.map((o) => el('option', { value: o.value, selected: o.value === F.since }, o.label)) : el('option', {}, M.phones.s === 'loading' ? 'Loading' : 'No phone has checked in yet'));
  choices.push(choice('aud', 'since', F.aud, 'Reps on an update or later', null, pick, F.aud === 'since' ? sel : null, now('since')));
  const chips = el('div', { class: 'm-chips' }, Object.entries(PLAN_WORD).map(([k, w]) => el('button', {
    type: 'button', class: 'm-chip' + (F.plans.includes(k) ? ' on' : ''), 'aria-pressed': String(F.plans.includes(k)),
    onclick: () => { F.plans = F.plans.includes(k) ? F.plans.filter((p) => p !== k) : F.plans.concat(k); paintAll(); refreshAudience(); },
  }, w)));
  choices.push(choice('aud', 'plans', F.aud, 'By plan', F.aud === 'plans' ? null : 'Paying, on free scans, lapsed or comped', pick, F.aud === 'plans' ? chips : null, now('plans')));
  choices.push(choice('aud', 'reps', F.aud, 'Chosen reps', F.aud === 'reps' ? null : 'Pick them by name', pick, F.aud === 'reps' ? repPicker() : null, now('reps')));
  U.count = countBox();
  U.mirror = mirrorBox();
  return section(3, 'Who gets it?', el('div', { class: 'm-choices' }, choices), U.count, U.mirror);
}

// One choice per update number ("r25, Dec 15"); a phone with no number, by its
// Eastern day as before. An update published to several runtimes is updates
// minutes apart: the choice takes the earliest, so "on that update or later"
// reaches all of them. Newest first.
const optionKey = (u) => appLabel(u, null).n ?? etMonthDay(u.update_created_at);
const optionLabel = (u) => { const n = appLabel(u, null).n; return n !== null ? 'r' + n + ', ' + etMonthDay(u.update_created_at) : etMonthDay(u.update_created_at) + ' update'; };
function updateOptions() {
  if (M.phones.s !== 'ok') return [];
  const byLabel = new Map();
  for (const u of M.phones.v) {
    if (!u.update_created_at) continue;
    const key = optionKey(u);
    const had = byLabel.get(key);
    if (!had || u.update_created_at < had.value) byLabel.set(key, { key, value: u.update_created_at, label: optionLabel(u) });
  }
  return [...byLabel.values()].sort((a, b) => (a.value < b.value ? 1 : a.value > b.value ? -1 : 0));
}
// The choice that covers this phone's update (its number's, or its day's, earliest).
const optionFor = (u) => (updateOptions().find((o) => o.key === optionKey(u)) || {}).value || u.update_created_at;

function repPicker() {
  const box = el('div', { class: 'm-picker' });
  const chosen = el('div', { class: 'm-chosen' });
  const found = el('div', { class: 'm-found' });
  const names = rosterOf();
  const paintFound = () => {
    found.textContent = '';
    for (const u of matches()) {
      found.append(el('button', { type: 'button', class: 'm-hit', disabled: F.reps.length >= MAX_REPS, onclick: () => { F.reps.push(u.user_id); F.search = ''; paintAll(true); refreshAudience(); } },
        el('span', { class: 'm-av', text: initialsOf(repName(u)) }), el('span', { class: 'm-hit-t' }, repName(u), el('small', { text: u.is_demo ? 'Not counted as a rep' : u.email || '' }))));
    }
    if (F.search.trim() && C.users && !found.children.length) found.append(el('p', { class: 'm-why', text: 'No rep matches.' }));
  };
  for (const id of F.reps) {
    chosen.append(el('span', { class: 'm-tag' }, nameIn(names, id),
      el('button', { type: 'button', 'aria-label': 'Take this rep off', onclick: () => { F.reps = F.reps.filter((r) => r !== id); paintAll(true); refreshAudience(); } }, moreIcon('x'))));
  }
  const input = el('input', { type: 'text', class: 'm-input', 'data-f': 'search', placeholder: 'Find a rep by name', 'aria-label': 'Find a rep by name', autocomplete: 'off' });
  input.value = F.search;
  input.addEventListener('input', () => { F.search = input.value; paintFound(); });
  box.append(chosen, input, found);
  if (!C.users) box.append(el('p', { class: 'm-why', text: 'Loading the reps.' }));
  paintFound();
  return box;
}

// The live count and names.
function countBox() {
  const box = el('div', { class: 'm-countbox' });
  const wrap = el('div', {}, box);
  const a = audienceObj();
  if (!a) {
    box.append(el('div', {}, el('b', { text: 'Nobody chosen yet.' }), el('span', { text: F.aud === 'since' ? 'Choose an update.' : F.aud === 'plans' ? 'Choose at least one plan.' : 'Choose at least one rep.' })));
  } else if (A.s === 'loading' || (A.s === 'ok' && !liveCount())) box.append(skeleton(60), skeleton(220));
  else if (A.s === 'err') box.append(el('p', { class: 'm-state' }, 'Could not count who gets it. ', retry(() => { A = { s: 'none', key: '' }; refreshAudience(); })));
  else if (liveCount()) {
    const lockOnly = F.arrive === 'lock';
    const n = reachCount();
    const rest = M.everyone.s === 'ok' ? M.everyone.v - n : null;
    const offCount = A.v.reps - A.v.with_push;
    if (onlyDemo()) { box.append(el('b', { text: 'Only the demo account gets this. It is not counted as a rep.' })); return wrap; }
    if (lockOnly && n === 0) {
      box.append(el('b', { text: A.v.reps === 1 ? 'This rep does not allow notifications.' : 'None of the ' + intFmt(A.v.reps) + ' allow notifications.' }));
      return wrap;
    }
    const names = lockOnly ? A.v.people.filter((p) => p.push_on).map((p) => p.name || p.email || 'A rep').slice(0, A.v.sample.length) : A.v.sample;
    box.append(el('div', { class: 'm-big', text: intFmt(n) }), el('div', {},
      el('b', { text: plural(n, 'rep gets', 'reps get') + ' this now' }),
      lockOnly && offCount > 0 ? el('span', { text: offCount === 1 ? 'The other rep does not allow notifications.' : 'The other ' + intFmt(offCount) + ' do not allow notifications.' }) : null,
      F.aud === 'since' && inApp() && rest > 0 ? el('span', { text: 'The other ' + intFmt(rest) + ' get it in the app when their phone picks up the update.' }) : null,
      names.length ? el('span', { class: 'm-names', text: names.join(', ') + (n > names.length ? ', and ' + intFmt(n - names.length) + ' more' : '') }) : null,
      A.v.demo ? el('span', { text: 'The demo account gets it too. It is not counted.' }) : null));
    if (A.v.people.length > A.v.sample.length) {
      wrap.append(el('button', { class: 'm-more', type: 'button', onclick: () => { seeAll = !seeAll; paintLive(); } }, seeAll ? 'Fewer' : 'See all ' + intFmt(A.v.people.length), chevron()));
    }
    if (seeAll) wrap.append(el('div', { class: 'm-rows m-seeall' }, A.v.people.map((p) => {
      const name = p.name || p.email || 'A rep';
      const hint = !p.has_phone ? 'On a phone that has not updated.' : p.push_on ? '' : 'Notifications off.';
      return el('div', { class: 'm-row' }, el('span', { class: 'm-av', text: initialsOf(name) }),
        el('div', { class: 'tx' }, el('div', { class: 't', text: name }), hint ? el('div', { class: 's', text: hint }) : null));
    })));
  }
  return wrap;
}

// The old-phones banner switch: only for a note to everyone, in the app.
function mirrorBox() {
  const box = el('div', { class: 'm-mirror' });
  if (!mirrorEligible()) return box;
  const on = mirrorOn();
  const input = el('input', { type: 'checkbox', checked: on, 'data-f': 'mirror', onchange: (e) => { F.mirror = e.target.checked; paintAll(); } });
  box.append(el('label', { class: 'm-mirror-l' },
    el('span', { class: 'switch' }, input, el('span', { class: 'slider' })),
    el('span', {}, el('b', { text: 'Also show it on phones that have not updated' }),
      el('small', { text: intFmt(oldPhones()) + ' ' + plural(oldPhones(), 'rep is', 'reps are') + ' on a phone that has not updated.' }),
      el('small', { text: 'Those phones have no end time for a note, so it shows until you stop it.' }))));
  return box;
}

function arriveSection() {
  const pick = (v) => { F.arrive = v; paintAll(); };
  U.arriveNote = el('p', { class: 'm-why' });
  paintArriveNote();
  return section(4, 'How does it arrive?', el('div', { class: 'm-choices three' },
    choice('arrive', 'app', F.arrive, 'In the app', null, pick),
    choice('arrive', 'lock', F.arrive, 'Lock screen', null, pick),
    choice('arrive', 'both', F.arrive, 'Both', null, pick)), U.arriveNote);
}
function paintArriveNote() {
  if (!U || !U.arriveNote) return;
  const c = liveCount();
  const rest = c ? c.reps - c.with_push : 0;
  const bits = [];
  if (pushOn()) {
    if (c && c.reps > 0 && c.with_push === 0) {
      bits.push(c.reps === 1 ? 'This rep does not allow notifications, so nothing goes to the lock screen.'
        : 'None of the ' + intFmt(c.reps) + ' allow notifications, so nothing goes to the lock screen.');
    } else if (c && c.reps > 0) {
      bits.push(intFmt(c.with_push) + ' of the ' + intFmt(c.reps) + ' ' + plural(c.with_push, 'allows', 'allow') + ' notifications.');
      if (rest > 0) bits.push('The other ' + intFmt(rest) + ' ' + (F.arrive === 'lock' ? plural(rest, 'gets', 'get') + ' nothing.' : plural(rest, 'sees', 'see') + ' it in the app only.'));
    } else bits.push(F.arrive === 'lock' ? 'A rep who does not allow notifications gets nothing.' : 'The other reps see it in the app only.');
    if (!(c && c.reps > 0 && c.with_push === 0)) bits.push('The lock screen shows the title and the text' + (F.kind === 'whats_new' ? ', not the points.' : '.'));
  } else bits.push('Nothing goes to the lock screen.');
  U.arriveNote.textContent = bits.join(' ');
}

function longSection() {
  if (!inApp()) return el('div', { hidden: true });
  const fixed = mirrorOn();
  const sel = el('select', { 'data-f': 'end', 'aria-label': 'How long it shows', disabled: fixed, onchange: (e) => { F.end = e.target.value; paintAll(); } },
    el('option', { value: 'days', selected: F.end === 'days' }, '14 days, until ' + etMonthDay(in14Days())),
    el('option', { value: 'date', selected: F.end === 'date' }, 'Until a day I pick'),
    el('option', { value: 'none', selected: F.end === 'none' }, 'Until I stop it'));
  const kids = [fixed ? el('div', { class: 'm-fixed', text: 'Until you stop it' }) : sel];
  if (!fixed && F.end === 'date') {
    const d = el('input', { type: 'date', 'data-f': 'end-date', min: todayKey(), 'aria-label': 'Last day it shows' });
    d.value = F.endDate;
    d.addEventListener('change', () => { F.endDate = d.value; onType(); });
    kids.push(d);
  }
  const why = fixed ? 'It also shows on phones that have not updated, and those have no end time. Stop it from its page when it is done.'
    : F.end === 'none' ? 'It shows until you stop it.'
      : 'A rep who closes it never sees it again. After ' + (F.end === 'days' ? etMonthDay(in14Days()) : F.endDate ? etMonthDay(endsAt()) : 'that day') + ' it stops for everyone.';
  return section(5, 'How long does it show?', el('div', { class: 'm-sel-row' }, kids), el('p', { class: 'm-why', text: why }));
}

// ---- the send bar ----------------------------------------------------------------
function sendLabel() {
  const n = reachCount();
  return onlyDemo() ? 'Send to the demo account' : !n ? 'Send' : 'Send to ' + intFmt(n) + ' ' + plural(n, 'rep', 'reps');
}
function confirmWords() {
  const n = reachCount();
  const push = liveCount() ? A.v.push_ready : 0;
  const head = onlyDemo() ? 'Send to the demo account now?' : 'Send to ' + intFmt(n) + ' ' + plural(n, 'rep', 'reps') + ' now?';
  const lock = onlyDemo() ? 'its lock screen, if it allows notifications' : intFmt(push) + ' ' + plural(push, 'lock screen', 'lock screens');
  if (F.arrive === 'both') return [head, ' In the app and on ' + lock + '. A notification cannot be taken back. The message in the app can be stopped at any time.'];
  if (F.arrive === 'lock') return [head, ' On ' + lock + '. A notification cannot be taken back.'];
  return [head, ' In the app. It can be stopped at any time.'];
}

function failWords(e, step) {
  if (e.code === 'network') {
    return step === 'save'
      ? { line: 'Not sent. Nothing went out, and your message is still here.', detail: 'Could not reach the server.' }
      : { line: 'Could not tell whether it went out.', detail: 'Check Messages before you send it again.', unknown: true };
  }
  if (step === 'send' && e.code === 'send_state_unknown') return { line: dot(e.message), detail: 'Open Messages to check.', unknown: true };
  if (step === 'send' && e.code === 'not_draft') return { line: 'This message is already sent.', detail: 'Open Messages to check.', unknown: true };
  const known = ['bad_params', 'changed', 'targets_failed', 'config_query_failed', 'message_write_failed', 'messages_query_failed', 'message_not_found'];
  if (step === 'send' && !known.includes(e.code)) return { line: 'Could not tell whether it went out.', detail: 'Check Messages before you send it again.', unknown: true };
  return { line: 'Not sent. Nothing went out, and your message is still here.', detail: dot(e.message) };
}

function barNode() {
  const bar = el('div', { class: 'm-sendbar' });
  const why = problem();
  const n = reachCount();
  if (S.phase === 'confirm' && n == null) S = { phase: 'idle' };
  if (S.phase === 'confirm' || S.phase === 'sending') {
    const [q, rest] = confirmWords();
    bar.classList.add('open');
    bar.append(el('p', { class: 'm-t' }, el('b', { text: q }), rest),
      el('div', { class: 'm-btns' },
        btn(S.phase === 'sending' ? 'Sending' : 'Send now', { class: 'btn btn-primary', disabled: S.phase === 'sending', onclick: doSend }),
        btn('Not yet', { class: 'btn', disabled: S.phase === 'sending', onclick: () => { S = { phase: 'idle' }; paintBar(); } })));
    return bar;
  }
  if (S.phase === 'failed') {
    bar.classList.add('open', 'bad');
    bar.append(el('p', { class: 'm-t bad' }, S.words.line), el('p', { class: 'm-why', text: S.words.detail || null }),
      el('div', { class: 'm-btns' },
        S.words.unknown ? route('messages', { class: 'btn btn-primary' }, 'Open Messages') : btn('Try again', { class: 'btn', onclick: () => { S = { phase: 'confirm' }; paintBar(); } })));
    return bar;
  }
  const tail = [
    el('button', { class: 'm-more m-draft', type: 'button', disabled: !F.body.trim() && !F.title.trim() || draftState.s === 'saving', onclick: saveDraft }, draftState.s === 'saving' ? 'Saving' : 'Save as a draft'),
    el('div', { class: 'm-testbox' },
      btn(testState.s === 'testing' ? 'Sending a test' : 'Send a test to my phone', { class: 'btn', disabled: !!why || testState.s === 'testing' || draftState.s === 'saving', onclick: sendTest }, 'phone'),
      testState.text ? el('p', { class: 'm-say ' + (testState.s === 'bad' ? 'bad' : 'ok'), text: testState.text })
        : el('p', { class: 'm-why', text: 'A test goes to your lock screen.' })),
    btn(sendLabel(), { class: 'btn btn-primary', disabled: !!why || n == null || (n === 0 && !onlyDemo()), onclick: () => { S = { phase: 'confirm' }; paintBar(); } }, 'send'),
  ];
  bar.append(el('div', { class: 'm-btns end' }, tail));
  const note = draftState.text ? el('p', { class: 'm-say ' + (draftState.s === 'bad' ? 'bad' : 'ok'), text: draftState.text })
    : why && (F.body.trim() || F.title.trim()) ? el('p', { class: 'm-why', text: why })
      : n === 0 && !onlyDemo() ? el('p', { class: 'm-why', text: 'No one would get this.' }) : null;
  if (note) bar.append(note);
  return bar;
}

async function saveDraft() {
  draftState = { s: 'saving', text: '' };
  paintBar();
  try {
    const saved = await adminApi('message_save', { id: F.id == null ? undefined : F.id, draft: draftBody() });
    const wasNew = F.id == null;
    F.id = saved.message.id;
    draftState = { s: 'ok', text: 'Draft saved.' };
    if (wasNew) nav('messages/' + F.id + '/edit'); else paintBar();
  } catch (e) {
    if (e.handled) return;
    draftState = { s: 'bad', text: 'Not saved. Your message is still here. ' + (e.code === 'network' ? 'Could not reach the server.' : dot(e.message)) };
    paintBar();
  }
}

// A test goes to the lock screen of the signed-in admin's own phone, and is in no list or count.
async function sendTest() {
  testState = { s: 'testing', text: '' };
  paintBar();
  try {
    const { sent, failed } = (await adminApi('message_test', { draft: draftBody() })).push;
    testState = sent > 0
      ? { s: 'ok', text: (sent === 1 ? 'Test sent to your phone’s lock screen.' : 'Test sent to ' + intFmt(sent) + ' of your phones’ lock screens.')
        + (failed > 0 ? ' It could not be sent to ' + intFmt(failed) + ' other ' + plural(failed, 'phone', 'phones') + ' of yours.' : '') }
      : { s: 'bad', text: 'The test could not be sent.' };
  } catch (e) {
    if (e.handled) return;
    testState = { s: 'bad', text: e.code === 'no_phone' ? 'No phone of yours allows notifications yet. Open the app on the newest update, allow notifications, then try again.'
      : e.code === 'targets_failed' ? 'Could not find your phone. Try again.'
        : e.code === 'bad_params' ? dot(e.message) : 'Could not tell whether the test went out.' };
  }
  paintBar();
}

async function doSend() {
  S = { phase: 'sending' };
  paintBar();
  let result;
  try {
    const saved = await adminApi('message_save', { id: F.id == null ? undefined : F.id, draft: draftBody() });
    F.id = saved.message.id;
  } catch (e) {
    if (e.handled) return;
    S = { phase: 'failed', words: failWords(e, 'save') };
    paintBar();
    return;
  }
  try {
    result = await adminApi('message_send', { id: F.id });
  } catch (e) {
    if (e.handled) return;
    S = { phase: 'failed', words: failWords(e, 'send') };
    paintBar();
    return;
  }
  const sentId = F.id;
  const pushed = pushOn();
  M.detail.delete(sentId);
  S = { phase: 'sent', id: sentId, result, pushed, inApp: inApp(), form: F };
  F = null;
  render();
}

// What the send said: green holds only what went out, amber what did not,
// red that nothing went out, grey why no notification went. { ok, warn, bad, note } (each a line or null).
function sentLines() {
  const r = S.result;
  const reps = r.reps;
  if (reps === 0) return { ok: S.inApp ? 'Sent to the demo account.' : null, warn: null, bad: null, note: 'No rep was in its audience. The panel does not count notifications to the demo account.' };
  const out = { ok: 'Sent to ' + intFmt(reps) + ' ' + plural(reps, 'rep', 'reps') + '.', warn: null, bad: null, note: null };
  if (S.pushed) {
    const { sent, failed } = r.push;
    if (sent > 0) out.ok += ' ' + intFmt(sent) + ' ' + plural(sent, 'notification', 'notifications') + ' went out.';
    else if (!S.inApp) { out.ok = null; out.bad = 'No notification could be sent. Nobody got this.'; }
    else if (failed === 0) out.note = reps === 1 ? 'This rep does not allow notifications, so no notification went out.'
      : 'None of the ' + intFmt(reps) + ' allow notifications, so no notification went out.';
    if (failed > 0 && !out.bad) out.warn = intFmt(failed) + ' ' + plural(failed, 'notification', 'notifications') + ' could not be sent.';
  }
  if (r.mirror_failed) out.warn = (out.warn ? out.warn + ' ' : '') + 'It could not be shown on phones that have not updated.';
  return out;
}

// After Send: what happened, at the form's width, with what a rep sees beside it.
function sentPage() {
  const lines = sentLines();
  return el('div', { class: 'm-page' }, kicker(),
    el('div', { class: 'm-compose' },
      el('section', { class: 'm-card m-sent' },
        lines.ok ? el('p', { class: 'm-t ok' }, moreIcon('check'), el('span', {}, lines.ok)) : null,
        lines.bad ? el('p', { class: 'm-t bad', text: lines.bad }) : null,
        lines.warn ? el('p', { class: 'm-t warn', text: lines.warn }) : null,
        lines.note ? el('p', { class: 'm-why', text: lines.note }) : null,
        S.pushed && S.result.push.sent > 0 ? el('p', { class: 'm-why', text: SENT_MEANS }) : null,
        el('div', { class: 'm-btns' },
          route('messages/' + S.id, { class: 'btn btn-primary' }, 'See who has seen it', chevron()),
          btn('Write another', { class: 'btn', onclick: () => { newForm(null); nav('messages/new'); } }))),
      previewNode(S.form)));
}

// ---- the preview -------------------------------------------------------------------
function previewNode(f = F) {
  const stage = el('aside', { class: 'm-stage' });
  const items = f.kind === 'whats_new' ? f.items.map((x) => x.trim()).filter(Boolean) : [];
  const title = f.title.trim();
  const body = f.body.trim() || 'What you write shows here.';
  stage.append(el('div', { class: 'm-st-head' }, el('span', { class: 'lbl', text: 'As a rep sees it' }),
    el('span', { class: 'rough', text: 'Rough. The app’s own look comes later.' })));
  const phones = el('div', { class: 'm-phones' });
  if (f.arrive !== 'lock') {
    const card = el('div', { class: 'wn', 'data-sev': f.kind === 'banner' ? f.severity : 'info' },
      f.kind === 'whats_new' ? el('span', { class: 'k', text: WHATS_NEW }) : null,
      title || f.kind === 'whats_new' ? el('b', { text: title || WHATS_NEW }) : null,
      el('p', { text: body }),
      items.length ? el('ul', {}, items.map((x) => el('li', { text: x }))) : null,
      f.button && f.label.trim() ? el('div', { class: 'go', text: f.label.trim() }) : null,
      f.kind === 'whats_new' ? el('div', { class: 'go', text: 'Got it' }) : null);
    phones.append(el('figure', {}, el('figcaption', { text: 'In the app' }),
      el('div', { class: 'ph' }, el('div', { class: 'sb', text: '9:41' }), el('div', { class: 'apptitle', text: 'Deals' }), card,
        el('div', { class: 'ghost' }), el('div', { class: 'ghost' }))));
  }
  if (f.arrive !== 'app') {
    const w = lockWords({ kind: f.kind, title, body });
    phones.append(el('figure', {}, el('figcaption', { text: 'On the lock screen' }),
      el('div', { class: 'ph lock' }, el('div', { class: 'date', text: etLong() }), el('div', { class: 'clock', text: '9:41' }),
        el('div', { class: 'noti' }, brandMark(), el('div', {},
          el('div', { class: 'nh' }, el('span', { text: 'Deal Tracker' }), el('span', { text: 'now' })),
          w.title ? el('b', { class: 'nt', text: w.title }) : null, el('p', { text: w.body }))))));
  }
  stage.append(phones);
  return stage;
}

// ---- painting in place --------------------------------------------------------------
function paintBar() { if (U && U.bar) U.bar.replaceWith(U.bar = barNode()); }
function paintPreview() { if (U && U.preview) U.preview.replaceWith(U.preview = previewNode()); }
function paintLive() {
  if (!U) return;
  if (U.count) U.count.replaceWith(U.count = countBox());
  if (U.mirror) U.mirror.replaceWith(U.mirror = mirrorBox());
  const long = longSection();
  U.nodes[U.nodes.length - 1].replaceWith(long);
  U.nodes[U.nodes.length - 1] = long;
  paintArriveNote();
  paintBar();
}
// A key press changes the preview and the bar, never the form around the field.
function onType() { draftState = { s: 'idle', text: '' }; testState = { s: 'idle', text: '' }; paintPreview(); paintBar(); }
// A choice changes the sections around it.
function paintAll(keep) {
  if (!U) return;
  draftState = { s: 'idle', text: '' };
  testState = { s: 'idle', text: '' };
  const work = () => {
    U.sections.forEach((fn, i) => { const next = fn(); U.nodes[i].replaceWith(next); U.nodes[i] = next; });
    paintPreview();
    paintBar();
  };
  if (keep) keepFocus(work); else work();
}

function composePage(id) {
  const page = el('div', { class: 'm-page' });
  if (S.phase === 'sent' && (id == null || S.id === id)) return sentPage();
  if (id != null && (!F || F.id !== id)) {
    const found = M.list.s === 'ok' ? M.list.v.find((m) => m.id === id) : null;
    if (!found) {
      page.append(kicker(), M.list.s === 'err' ? el('section', { class: 'm-card' }, cardFailed(() => { M.list = part(); loadList(); repaint(); }))
        : el('section', { class: 'm-card' }, skeleton(), el('br'), skeleton(200)));
      return page;
    }
    if (found.status !== 'draft') { page.append(kicker(), lead('This message is already sent. ', route('messages/' + id, {}, 'See who has seen it'))); return page; }
    newForm(formOf(found));
  }
  if (!F) newForm(null);
  U = { sections: [kindSection, saySection, whoSection, arriveSection, longSection] };
  U.nodes = U.sections.map((fn) => fn());
  U.bar = barNode();
  U.preview = previewNode();
  // The phone's order: the questions, what a rep sees, then the buttons.
  page.append(kicker(F.id == null ? 'New message' : 'Draft'),
    lead('Write it, pick who gets it and how, and see it the way a rep will.'),
    el('div', { class: 'm-compose' },
      el('section', { class: 'm-card m-formcard' }, U.nodes),
      U.preview,
      el('div', { class: 'm-foot' }, U.bar, F.id != null ? deleteDraft() : null)));
  if (A.s === 'none' && audienceObj()) queueMicrotask(refreshAudience);
  return page;
}

function deleteDraft() {
  const box = el('div', { class: 'm-delete' });
  const paint = (phase, text) => {
    box.textContent = '';
    if (phase === 'ask') {
      box.append(el('p', { class: 'm-t', text: 'Delete this draft? It cannot be brought back.' }),
        el('div', { class: 'm-btns' }, btn('Delete draft', { class: 'btn btn-danger', onclick: go }), btn('Not yet', { class: 'btn', onclick: () => paint('idle') })));
    } else {
      box.append(el('button', { class: 'm-more', type: 'button', onclick: () => paint('ask') }, 'Delete this draft'));
      if (text) box.append(el('p', { class: 'm-say bad', text }));
    }
  };
  const go = async () => {
    try {
      await adminApi('message_delete', { id: F.id });
      F = null;
        M.note = 'Draft deleted.';
      nav('messages');
    } catch (e) {
      if (e.handled) return;
      paint('idle', e.code === 'network' ? 'Could not tell whether it was deleted. Open Messages to check.' : 'Not deleted. ' + dot(e.message));
    }
  };
  paint('idle');
  return box;
}

// ===========================================================================
// A sent message
// ===========================================================================
// One row per rep the message was meant for, from the server's people: what they
// did with it and, if they have not seen it, why. For a message on the lock
// screen only, "seen" is opened from the notification.
const seenOf = (p) => !!(p.seen_at || p.dismissed_at || p.tapped_at || p.push_opened_at);
function whoRows(det, lockOnly) {
  const listed = det.people.filter((p) => p.in_audience || seenOf(p) || p.delivered_at || p.push_sent_at).map((p) => ({
    id: p.user_id, name: p.name || p.email || 'A rep', r: p,
    state: lockOnly ? (p.push_opened_at ? 'seen' : p.push_sent_at ? 'notified' : 'not')
      : seenOf(p) ? 'seen' : p.delivered_at ? 'reached' : p.push_sent_at ? 'notified' : 'not',
  }));
  const order = { seen: 0, reached: 1, notified: 2, not: 3 };
  const at = (w) => String(w.r.seen_at || w.r.push_opened_at || w.r.delivered_at || '');
  listed.sort((x, y) => order[x.state] - order[y.state] || at(x).localeCompare(at(y)) || x.name.localeCompare(y.name));
  return listed;
}

// What became of the notification for one rep, in exactly one of: sent, could not be sent,
// notifications off, not sent when it went out.
const pushFate = (r) => (r.push_sent_at || r.push_opened_at ? 'sent' : r.push_failed_at ? 'failed' : !r.push_on ? 'off' : 'missed');
function noteWords(r, message) {
  if (!message.push) return '';
  if (r.push_sent_at) return ' Notification sent ' + stamp(r.push_sent_at, message.sent_at) + '.';
  if (r.push_failed_at) return ' The notification could not be sent.';
  return r.push_on ? '' : ' Notifications off.';
}

function lineFor(w, message, lockOnly) {
  const r = w.r;
  const sentAt = message.sent_at;
  if (lockOnly) {
    if (w.state === 'seen') return 'Opened the app from the notification ' + stamp(r.push_opened_at, sentAt) + '.';
    if (w.state === 'notified') return 'Notification sent ' + stamp(r.push_sent_at, sentAt) + '. Has not opened the app yet.';
    return { failed: 'The notification could not be sent.', off: 'Notifications off. No notification was sent.', missed: 'No notification was sent when it went out.' }[pushFate(r)];
  }
  if (w.state === 'seen') {
    const when = r.seen_at || r.push_opened_at || r.tapped_at || r.dismissed_at;
    return 'Seen ' + stamp(when, sentAt) + (r.push_opened_at ? ', from the lock screen' : ', in the app') + '.'
      + (r.tapped_at ? ' Tapped the button.' : '') + (r.dismissed_at ? (message.kind === 'whats_new' ? ' They tapped Got it.' : ' Closed it.') : '');
  }
  return (REASON_ROW[r.not_seen_reason] ? REASON_ROW[r.not_seen_reason](r, message) : 'Has not seen it.') + noteWords(r, message);
}

const PILL = { seen: ['Seen', 'good'], reached: ['Reached', 'blue'], notified: ['Notified', 'blue'], not: ['Not yet', 'gray'] };
const PILL_LOCK = { seen: ['Opened', 'good'], notified: ['Sent', 'blue'], not: ['Not sent', 'gray'] };

// "Reminded 14 reps today at 7:02 pm. 14 notifications went out." The counts are null while a reminder is in flight.
function remindedLine(m) {
  if (!m.reminded_at) return null;
  const when = (daysBack(m.reminded_at, todayKey()) === 0 ? 'today' : etMonthDay(m.reminded_at)) + ' at ' + clockTime(m.reminded_at) + '.';
  const more = m.remind_count > 1 ? ' ' + intFmt(m.remind_count) + ' reminders so far.' : '';
  if (m.reminded_reps == null || m.reminded_sent == null) return 'Reminded ' + when + more;
  const reps = intFmt(m.reminded_reps) + ' ' + plural(m.reminded_reps, 'rep', 'reps') + ' ';
  return (m.reminded_sent === 0 ? 'Tried to remind ' + reps + when
    : 'Reminded ' + reps + when + ' ' + intFmt(m.reminded_sent) + ' ' + plural(m.reminded_sent, 'notification', 'notifications') + ' went out.') + more;
}

// Jump to Who with a filter on.
function jump(key) {
  M.who = key;
  M.whoAll = false;
  repaint();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const t = document.getElementById('m-who');
    if (t) t.scrollIntoView({ block: 'start' });
  }));
}

function resultsPage(id) {
  const slot = M.detail.get(id);
  const page = el('div', { class: 'm-page' });
  if (!slot || slot.s === 'loading') { page.append(kicker(), lead(skeleton(280)), el('section', { class: 'm-ink' }, skeleton(120)), el('section', { class: 'm-card' }, skeleton(), el('br'), skeleton(200))); return page; }
  if (slot.s === 'err' && slot.code === 'message_not_found') {
    page.append(kicker(), el('section', { class: 'm-card' }, el('p', { class: 'm-state', text: 'That message is no longer here.' })));
    return page;
  }
  if (slot.s === 'err') {
    page.append(kicker(), el('section', { class: 'm-card' }, el('p', { class: 'm-state' }, 'Could not load this message. ', retry(() => { M.detail.delete(id); loadDetail(id); repaint(); }))));
    return page;
  }
  const det = slot.v;
  const { message } = det;
  const lockOnly = message.in_app === false;
  const listed = whoRows(det, lockOnly);
  const count = (fn) => listed.filter(fn).length;
  const seen = count((w) => w.state === 'seen');
  const closed = count((w) => w.r.dismissed_at);
  const opened = count((w) => w.r.push_opened_at);
  const pushed = count((w) => pushFate(w.r) === 'sent');
  const couldNot = count((w) => pushFate(w.r) === 'failed');
  const noPush = count((w) => pushFate(w.r) === 'off');
  const total = listed.length;
  // The marks: lit is seen (opened, for the lock screen), dim is a step short of it.
  const dim = count((w) => (lockOnly ? w.state === 'notified' : w.state === 'reached'));
  const out = Math.max(0, total - seen - dim);
  const st = statusOf(message);
  const live = isShowing(message);
  const notSeen = listed.filter((w) => w.state !== 'seen');
  const notOpened = notSeen.filter((w) => w.r.not_seen_reason === 'not_opened_since').length;

  page.append(kicker(message.sent_at ? 'Sent ' + (daysBack(message.sent_at, todayKey()) === 0 ? 'today' : etMonthDay(message.sent_at)) + ' at ' + clockTime(message.sent_at) : null));
  const marked = (n, word) => el('button', { class: 'm-jump', type: 'button', onclick: () => jump('seen') }, intFmt(n) + ' ' + word);
  if (total === 0) page.append(lead(det.demo ? 'Only the demo account was in its audience.' : 'Nobody was in its audience.'));
  else if (lockOnly) {
    page.append(lead(pushed === 0 ? 'No notification went out.' : el('span', {}, intFmt(pushed) + ' ' + plural(pushed, 'notification', 'notifications') + ' went out. ',
      marked(opened, plural(opened, 'rep', 'reps')), ' opened the app from one.')));
  } else {
    page.append(lead(marked(seen, 'of ' + intFmt(total) + ' ' + plural(total, 'rep', 'reps')), live ? ' ' + plural(total, 'has', 'have') + ' seen it so far.' : ' saw it.',
      notOpened > 0 ? ' ' + intFmt(notOpened) + ' ' + plural(notOpened, 'has', 'have') + ' not opened the app since it went out.' : ''));
  }

  // the ink card
  const marks = el('div', { class: 'm-marks' + (total < 30 ? ' big' : '') });
  for (let i = 0; i < Math.min(total, 600); i++) marks.append(el('i', { class: i < seen ? 'lit' : i < seen + dim ? 'dim' : 'out' }));
  const endLine = message.status === 'withdrawn' ? 'Stopped ' + (daysBack(message.withdrawn_at, todayKey()) === 0 ? 'today' : etMonthDay(message.withdrawn_at)) + '.'
    : lockOnly ? null
      : message.ends_at ? (live ? 'Showing until ' + etMonthDay(message.ends_at) + '.' : 'Ended ' + etMonthDay(message.ends_at) + '.') : 'Showing until you stop it.';
  const legend = lockOnly
    ? [['lit', 'Opened, ' + intFmt(seen)], ['dim', 'Sent, not opened, ' + intFmt(dim)], ['out', 'Not sent, ' + intFmt(out)]]
    : [['lit', 'Seen, ' + intFmt(seen)], ['dim', 'Reached the phone, not seen yet, ' + intFmt(dim)], ['out', 'Not reached, ' + intFmt(out)]];
  const hero = el('section', { class: 'm-ink' }, el('i', { class: 'm-cn' }), el('i', { class: 'm-cn' }), el('i', { class: 'm-cn' }), el('i', { class: 'm-cn' }),
    el('div', { class: 'm-ink-in' },
      el('div', { class: 'm-ink-l' }, el('div', { class: 'lbl', text: lockOnly ? 'Opened from the lock screen' : 'Seen by' }),
        el('div', { class: 'num' }, intFmt(seen), el('small', { text: 'of ' + intFmt(lockOnly ? pushed : total) })),
        el('div', { class: 'sub' }, 'Sent ' + agoWords(message.sent_at) + '.', endLine ? [el('br'), endLine] : null)),
      el('div', { class: 'm-ink-r' }, el('div', { class: 'lbl', text: 'One mark for each rep' }), marks,
        el('div', { class: 'm-legend' }, legend.map(([k, word]) => el('span', {}, el('i', { class: k }), word))))));

  // what was sent
  const stopBox = el('div', { class: 'm-stopbox' });
  const sentCard = el('section', { class: 'm-card m-what' },
    cardHead('What you sent', pill(st.word, st.tone)),
    el('span', { class: 'm-tagk', text: KIND_WORD[message.kind] }),
    message.title || message.kind === 'whats_new' ? el('div', { class: 'm-wt', text: titleOf(message) }) : null,
    el('div', { class: 'm-wb', text: truncate(message.body, 160) + (message.items.length ? ' Plus ' + message.items.length + ' ' + plural(message.items.length, 'point', 'points') + '.' : '') }),
    el('div', { class: 'm-kv' },
      el('div', {}, el('span', { text: 'To' }), el('b', { text: message.kind === 'lapse' && message.audience.user_ids && message.audience.user_ids.length === 1
        ? nameIn(rosterOf(), message.audience.user_ids[0]) : audienceWords(message.audience) })),
      el('div', {}, el('span', { text: 'How' }), el('b', { text: howWords(message) })),
      el('div', {}, el('span', { text: 'Sent' }), el('b', { text: dayWord(message.sent_at) + ' at ' + clockTime(message.sent_at) })),
      message.legacy_key === 'broadcast' ? el('div', {}, el('span', { text: 'Phones that have not updated' }), el('b', { text: 'Also shown there' })) : null),
    stopBox);
  if (stopped.has(id)) paintStop(stopBox, message, live, 'done', stopped.get(id));
  else paintStop(stopBox, message, live, 'idle');

  // the steps: reached is the check-in only, a sent notification is its own fact
  const step = (name, big, small, why) => el('section', { class: 'm-card m-step' }, el('div', { class: 'n', text: name }),
    el('div', { class: 'big' }, big, small ? el('small', { text: small }) : null), el('p', { class: 'm-why', text: why }));
  const stepList = lockOnly
    ? [step('Sent', intFmt(pushed), null, 'The notification went out to them.'),
      step('Opened', intFmt(opened), 'of ' + intFmt(pushed), 'Opened the app from the notification.'),
      step('Could not be sent', intFmt(couldNot), null, 'No notification went out to them.'),
      step('Do not allow notifications', intFmt(noPush), null, 'They get nothing from this message.')]
    : [step('Reached', intFmt(count((w) => w.r.delivered_at)), null, 'Their phone has picked it up.'),
      step('Seen', intFmt(seen), null, 'It was on their screen.'),
      step('Closed', intFmt(closed), null, message.kind === 'whats_new' ? 'They tapped Got it.' : 'They closed it.'),
      message.push && pushed > 0 ? step('From the lock screen', intFmt(opened), 'of ' + intFmt(pushed), 'Opened the app from the notification.') : null];
  const steps = el('div', { class: 'm-steps', style: '--n:' + stepList.filter(Boolean).length }, stepList);

  // who
  const chip = (key, word, n) => el('button', { type: 'button', class: 'm-chip' + (M.who === key ? ' on' : ''), 'aria-pressed': String(M.who === key), onclick: () => { M.who = key; M.whoAll = false; repaint(); } }, word + ' ', el('b', { text: String(n) }));
  const reasonKey = M.who.startsWith('r:') ? M.who.slice(2) : null;
  const shown = listed.filter((w) => M.who === 'all' || (M.who === 'seen' && w.state === 'seen') || (M.who === 'not' && w.state !== 'seen')
    || (M.who === 'lock' && w.r.push_opened_at) || (reasonKey && w.r.not_seen_reason === reasonKey));
  const folded = shown.length > FOLD_WHO && !M.whoAll;
  const cut = folded ? shown.slice(0, SHOWN_WHO) : shown;
  const pills = lockOnly ? PILL_LOCK : PILL;
  // The demo account got it too: apart from the reps, and in none of the figures.
  const demo = det.demo ? whoRows({ people: [det.demo] }, lockOnly)[0] : null;
  const demoRow = demo ? el('div', { class: 'm-rows m-demo' }, route('user/' + demo.id + '/overview', { class: 'm-row' },
    el('span', { class: 'm-av', text: initialsOf(DEMO_NAME) }),
    el('div', { class: 'tx' }, el('div', { class: 't', text: DEMO_NAME }), el('div', { class: 's', text: 'Not counted above. ' + lineFor(demo, message, lockOnly) })),
    pill(...pills[demo.state]))) : null;
  const whoCard = el('section', { class: 'm-card', id: 'm-who' },
    cardHead('Who', shown.length > FOLD_WHO ? el('button', { class: 'm-more', type: 'button', onclick: () => { M.whoAll = !M.whoAll; repaint(); } }, M.whoAll ? 'Fewer' : 'See all ' + shown.length, chevron()) : null),
    el('div', { class: 'm-chips scroll' }, chip('all', 'Everyone', listed.length), chip('seen', lockOnly ? 'Opened' : 'Seen', seen), chip('not', lockOnly ? 'Not opened' : 'Not yet', listed.length - seen),
      !lockOnly && message.push && pushed > 0 ? chip('lock', 'From the lock screen', opened) : null,
      reasonKey ? chip(M.who, REASON_CHIP[reasonKey], shown.length) : null),
    el('div', { class: 'm-rows' }, cut.map((w) => {
      const [word, tone] = pills[w.state];
      return route('user/' + w.id + '/overview', { class: 'm-row' + (w.state === 'not' ? ' faint' : '') },
        el('span', { class: 'm-av', text: initialsOf(w.name) }),
        el('div', { class: 'tx' }, el('div', { class: 't', text: w.name }), el('div', { class: 's', text: lineFor(w, message, lockOnly) })),
        pill(word, tone));
    })),
    shown.length ? null : el('p', { class: 'm-state', text: 'Nobody here yet.' }),
    demoRow);

  // the ones who have not seen it, why, and Remind
  const nyRow = (n, text, key) => (n > 0 ? el('button', { class: 'm-row m-btnrow', type: 'button', onclick: () => jump(key) },
    el('span', { class: 'n', text: intFmt(n) }), el('div', { class: 'tx' }, el('div', { class: 's', text })), chevron()) : null);
  const reasonRows = Object.keys(REASON_COUNT).map((code) => {
    const n = notSeen.filter((w) => w.r.not_seen_reason === code).length;
    return nyRow(n, REASON_COUNT[code][n === 1 ? 0 : 1], 'r:' + code);
  });
  const lockRows = [
    nyRow(notSeen.filter((w) => w.state === 'notified').length, 'were sent the notification and have not opened the app yet.', 'not'),
    nyRow(notSeen.filter((w) => pushFate(w.r) === 'failed').length, 'could not be sent the notification.', 'not'),
    nyRow(notSeen.filter((w) => pushFate(w.r) === 'off').length, 'do not allow notifications.', 'not'),
    nyRow(notSeen.filter((w) => pushFate(w.r) === 'missed').length, 'No notification was sent when it went out.', 'not'),
  ];
  const sentNotOpened = notSeen.filter((w) => w.state === 'notified').length;
  const remindBox = el('div', { class: 'm-remind' });
  paintRemind(remindBox, det, 'idle');
  const nyCard = el('section', { class: 'm-card' }, cardHead((notSeen.length ? 'The ' + intFmt(notSeen.length) + ' who' : 'Who') + ' have not ' + (lockOnly ? 'opened it' : 'seen it')),
    notSeen.length ? el('div', { class: 'm-rows' }, lockOnly ? lockRows : reasonRows) : el('p', { class: 'm-state', text: lockOnly ? 'Everyone who was sent it has opened it.' : 'Everyone has seen it.' }),
    !lockOnly && message.push && sentNotOpened > 0 ? el('p', { class: 'm-why', text: intFmt(sentNotOpened) + ' ' + plural(sentNotOpened, 'was', 'were') + ' sent the notification and ' + plural(sentNotOpened, 'has', 'have') + ' not opened the app yet.' }) : null,
    remindBox,
    message.push && pushed > 0 ? el('p', { class: 'm-why', text: SENT_MEANS }) : null);

  // sent lately
  const lately = M.list.s === 'ok' ? M.list.v.filter((m) => m.kind !== 'lapse' && m.status !== 'draft').slice(0, 4) : [];
  const lapses = M.list.s === 'ok' ? M.list.v.filter((m) => m.kind === 'lapse' && m.status !== 'draft') : [];
  const latelyCard = el('section', { class: 'm-card m-tight' }, cardHead('Sent lately', route('messages', {}, 'All messages', chevron())),
    el('div', { class: 'm-rows' }, lately.map((m) => route('messages/' + m.id, { class: 'm-row' + (m.id === id ? ' cur' : '') },
      el('div', { class: 'tx' }, el('div', { class: 't', text: titleOf(m) }), el('div', { class: 's', text: dayWord(m.sent_at) + '. ' + KIND_WORD[m.kind] + (isShowing(m) ? '' : '. ' + notShowingWord(m)) })),
      seenEndOf(m))),
    lapses.length ? el('div', { class: 'm-row' }, el('div', { class: 'tx' }, el('div', { class: 't', text: M.lapse.title }),
      el('div', { class: 's', text: 'Automatic. Sent ' + lapses.length + ' ' + plural(lapses.length, 'time', 'times') })), seenEnd(lapses.reduce((s, m) => s + m.counts.seen, 0), lapses.length)) : null));

  page.append(el('div', { class: 'm-res' },
    el('div', { class: 'm-res-top' }, hero, sentCard),
    steps,
    el('div', { class: 'm-res-bot' }, whoCard, el('div', { class: 'm-col' }, nyCard, latelyCard))));
  return page;
}

// Remind them: the button opens out in place, asks once, then says what happened.
// The server decides whether it is offered (message_get remind) and refuses in its own words.
function paintRemind(box, det, phase) {
  box.textContent = '';
  const { message, remind } = det;
  const again = (p) => paintRemind(box, det, p);
  const said = remindSay.get(message.id);
  if (phase === 'ask' || phase === 'working') {
    box.append(el('p', { class: 'm-t' }, el('b', { text: 'Remind ' + intFmt(remind.reps) + ' ' + plural(remind.reps, 'rep', 'reps') + ' now?' }), ' They get one more notification. It cannot be taken back.'),
      el('div', { class: 'm-btns' }, btn(phase === 'working' ? 'Reminding' : 'Remind now', { class: 'btn btn-primary', disabled: phase === 'working', onclick: () => remindThem(box, det) }),
        btn('Not yet', { class: 'btn', disabled: phase === 'working', onclick: () => again('idle') })));
    return;
  }
  const line = remindedLine(message);
  if (message.reminded_at && message.reminded_reps != null && message.reminded_sent === 0) box.append(el('p', { class: 'm-t bad', text: 'No reminder could be sent.' }));
  if (line && !(said && said.ok)) box.append(el('p', { class: 'm-why', text: line }));
  if (said) {
    if (said.ok) box.append(el('p', { class: 'm-t ok' }, moreIcon('check'), el('span', {}, said.ok)));
    if (said.bad) box.append(el('p', { class: 'm-t bad', text: said.bad }));
    if (said.warn) box.append(el('p', { class: 'm-t warn', text: said.warn }));
  }
  if (remind.ok) {
    box.append(el('p', { class: 'm-why', text: 'Sends the notification once more, to the ' + intFmt(remind.reps) + ' of them who ' + plural(remind.reps, 'allows', 'allow') + ' it.' }),
      el('div', { class: 'm-btns' }, btn('Remind them', { class: 'btn', onclick: () => again('ask') }, 'bell')));
  } else {
    const why = message.status === 'sent' && !(message.ends_at && Date.parse(message.ends_at) <= Date.now()) ? remindRefusal(remind.code, message) : null;
    if (why) box.append(el('p', { class: 'm-why', text: why }));
  }
}

async function remindThem(box, det) {
  const id = det.message.id;
  paintRemind(box, det, 'working');
  try {
    const r = await adminApi('message_remind', { id });
    const { sent, failed } = r.push;
    // A try with nothing sent is told by the page itself (red line over the grey one) once it loads again.
    if (sent > 0) {
      remindSay.set(id, { ok: 'Reminded ' + intFmt(r.reps) + ' ' + plural(r.reps, 'rep', 'reps') + '. ' + intFmt(sent) + ' ' + plural(sent, 'notification', 'notifications') + ' went out.',
        warn: failed > 0 ? intFmt(failed) + ' ' + plural(failed, 'notification', 'notifications') + ' could not be sent.' : null });
    } else remindSay.delete(id);
  } catch (e) {
    if (e.handled) return;
    // A refusal (the server's code) is told by the page from its fresh answer; anything else is not known.
    if (REMIND_REFUSED.includes(e.code)) remindSay.delete(id);
    else remindSay.set(id, { bad: 'Could not tell whether the reminder went out.' });
  }
  loadDetail(id);
}

// Stop showing it: the button opens out in place, asks once, then says what happened.
function paintStop(box, message, live, phase, text) {
  box.textContent = '';
  const again = (p, t) => paintStop(box, message, live, p, t);
  if (phase === 'ask' || phase === 'working') {
    box.append(el('p', { class: 'm-t' }, el('b', { text: 'Stop showing it?' }), ' Phones stop showing it in the app.' + (message.push ? ' A notification already sent stays on lock screens.' : '')),
      el('div', { class: 'm-btns' }, btn(phase === 'working' ? 'Stopping' : 'Stop showing it', { class: 'btn btn-danger', disabled: phase === 'working', onclick: () => stop(box, message, live) }),
        btn('Not yet', { class: 'btn', disabled: phase === 'working', onclick: () => again('idle') })));
    return;
  }
  if (phase === 'done') { box.append(el('p', { class: 'm-t ok' }, moreIcon('check'), el('span', {}, text.line)));
    if (text.warn) {
      box.append(el('p', { class: 'm-t warn', text: 'The note on phones that have not updated could not be turned off.' }),
        el('div', { class: 'm-btns' }, btn('Try again', { class: 'btn', onclick: (e) => { e.currentTarget.disabled = true; stop(box, message, live, true); } })));
    }
    return;
  }
  if (phase === 'failed') box.append(el('p', { class: 'm-t bad', text }));
  box.append(el('div', { class: 'm-btns' },
    live ? btn('Stop showing it', { class: 'btn', onclick: () => again('ask') }) : null,
    message.kind === 'lapse' ? null : btn('Write another like it', { class: 'btn quiet', onclick: () => { newForm(formOf(message)); nav('messages/new'); } })));
}

async function stop(box, message, live, retry) {
  if (!retry) paintStop(box, message, live, 'working');
  try {
    const r = await adminApi('message_withdraw', { id: message.id });
    const line = 'Stopped. It is no longer showing in the app.' + (r.broadcast_off ? ' The note on phones that have not updated is off too.' : '');
    const said = { line, warn: !!r.broadcast_off_failed };
    stopped.set(message.id, said);
    paintStop(box, message, live, 'done', said);
    loadList();
    loadDetail(message.id);
  } catch (e) {
    if (e.handled) return;
    if (retry) { const b = box.querySelector('button'); if (b) b.disabled = false; return; }
    paintStop(box, message, live, 'failed', e.code === 'network' || !['bad_params', 'message_write_failed', 'messages_query_failed', 'not_sent', 'message_not_found'].includes(e.code)
      ? 'Could not tell whether it stopped. Open Messages to check.' : 'Not stopped. It is still showing. Try again.');
  }
}

// ===========================================================================
// Registration
// ===========================================================================
window.DT.screens.messages = {
  nav: 'messages',
  back: backOf, // the phone top bar's back link (shell.js)
  view(r) {
    const [a, b] = r.args;
    if (a === 'new') {
      const upd = updateOf(r);
      if (upd) {
        const mark = 'update:' + upd;
        if (S.phase !== 'sent' && (mark !== prefilled || !F)) newForm({ aud: 'since' });
        prefilled = mark;
        // the update is picked as soon as the phones have said when it was made
        const u = M.phones.s === 'ok' ? M.phones.v.find((x) => x.update_id === upd && x.update_created_at) : null;
        const fresh = u && !F.since;
        if (fresh) F.since = optionFor(u);
        const page = composePage(null);
        if (fresh) refreshAudience();
        return page;
      }
      // from a rep's page or the Problems screen: chosen reps, those reps chosen, everything else as a new message starts
      const reps = repsOf(r);
      const key = reps.join(',') || null;
      if (key && S.phase !== 'sent' && (key !== prefilled || !F)) newForm({ aud: 'reps', reps });
      prefilled = key;
      return composePage(null);
    }
    const id = idOf(a);
    if (id != null && b === 'edit') return composePage(id);
    if (id != null) return resultsPage(id);
    return listPage();
  },
  onRoute(r) {
    const [a, b] = r.args;
    const id = idOf(a);
    loadList();
    if (a === 'new' || (id != null && b === 'edit')) { loadRoster(); loadPhones(); loadEveryone(); if (F && A.s === 'none') refreshAudience(); return; }
    if (id != null) { remindSay.delete(id); loadRoster(); loadDetail(id); return; }
    loadRoster();
    M.who = 'all';
    M.whoAll = false;
  },
  leave() {
    M.note = '';
    if (prefilled && S.phase === 'sent') S = { phase: 'idle' };
    prefilled = null;
  },
};
})();

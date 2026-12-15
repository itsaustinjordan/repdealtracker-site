/* Deal Tracker Admin v3, Updates: which update each phone is on, and whether
   everyone has moved. One read (phones_by_update) with its own loading and
   failed state. Registers in DT.screens (core.js). Loaded after shell.js. */
(() => {
'use strict';
const { state, adminApi, el, intFmt, icon, ET, appLabel } = window.DT;

const plural = (n, one, many) => (n === 1 ? one : many);
const monthDay = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });
const ago = (iso) => {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + ' ' + plural(mins, 'minute', 'minutes') + ' ago';
  if (mins < 1440) { const h = Math.round(mins / 60); return h + ' ' + plural(h, 'hour', 'hours') + ' ago'; }
  const d = Math.round(mins / 1440);
  return d + ' ' + plural(d, 'day', 'days') + ' ago';
};

// ---------------------------------------------------------------------------
// The read: { s: 'loading' | 'ok' | 'err', v }
// ---------------------------------------------------------------------------
let R = { s: 'loading', v: null };
let page = null;

async function load() {
  const p = (R = { s: 'loading', v: null });
  paint();
  try {
    const r = await adminApi('phones_by_update');
    p.v = r.updates || [];
    p.latest = r.latest_update_number;
    p.s = 'ok';
  } catch (e) {
    if (e.handled) return;
    p.s = 'err';
  }
  if (R === p) paint();
}

// One row for each update, by its number ("r25"), the day it was made beside it. An update made for several
// app versions is one row that says who is on which. A phone with no number is one row per app version and reason.
function groups(rows, latest) {
  const by = new Map();
  for (const u of rows) {
    const a = appLabel(u, latest);
    const key = a.n !== null ? 'r' + a.n : a.key;
    const g = by.get(key) || { n: a.n, latest: a.latest, at: null, id: null, name: a.n !== null ? 'r' + a.n : a.full,
      phones: 0, reps: 0, push: 0, seen: null, apps: new Map() };
    if (u.update_created_at && (!g.at || u.update_created_at < g.at)) { g.at = u.update_created_at; g.id = u.update_id; }
    g.phones += u.phones;
    g.reps += u.reps; // one rep with phones on two app versions of one update counts in each
    g.push += u.push_on;
    if (u.last_seen_at && (!g.seen || u.last_seen_at > g.seen)) g.seen = u.last_seen_at;
    if (u.app_version) g.apps.set(u.app_version, (g.apps.get(u.app_version) || 0) + u.phones);
    by.set(key, g);
  }
  // numbered updates first, newest first; then the rest, newest first
  return [...by.values()].sort((a, b) => (b.n ?? -1) - (a.n ?? -1) || (b.at || '').localeCompare(a.at || ''));
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const skeleton = (w) => el('span', { class: 'skeleton up-sk', style: w ? 'width:' + w + 'px' : null });
const retry = () => el('button', { class: 'up-retry', type: 'button', onclick: load }, 'Try again');

function body(rows, latest) {
  const list = groups(rows, latest);
  const total = list.reduce((n, g) => n + g.phones, 0);
  if (!total) {
    return [el('section', { class: 'up-card' }, el('p', { class: 'up-state', text: 'No phone has reported in yet. They start with the next app update.' }))];
  }
  const newest = list.find((g) => g.latest) || null;
  const behind = newest ? total - newest.phones : 0;
  const lead = el('p', { class: 'up-lead' }, newest
    ? intFmt(newest.phones) + ' of ' + intFmt(total) + ' ' + plural(total, 'phone is', 'phones are') + ' on ' + newest.name + ', the newest update. '
      + (behind === 0 ? 'Everyone has moved.' : intFmt(behind) + ' ' + plural(behind, 'phone has', 'phones have') + ' not moved yet.')
    : intFmt(total) + ' ' + plural(total, 'phone has', 'phones have') + ' reported in. None is on ' + (latest ? 'r' + latest + ', the newest update,' : 'the newest update') + ' yet.');
  const shades = ['k-a', 'k-b', 'k-c', 'k-d'];
  const shade = (i) => shades[Math.min(i, 3)];
  const split = el('div', { class: 'up-split', role: 'img', 'aria-label': 'Phones by update' },
    list.map((g, i) => el('i', { class: shade(i), style: 'flex:' + g.phones })));
  const items = list.map((g, i) => {
    const found = [...g.apps.entries()].sort((a, b) => b[1] - a[1]);
    const apps = found.length === 1 ? 'all on app ' + found[0][0] : found.map(([v, n]) => intFmt(n) + ' on app ' + v).join(', ');
    return el('div', { class: 'up-row' },
      el('i', { class: 'up-key ' + shade(i) }),
      el('div', { class: 'up-tx' },
        el('div', { class: 'up-t' }, g.name, g.n !== null && g.at ? el('span', { class: 'up-day', text: monthDay(g.at) }) : null,
          g === newest ? el('span', { class: 'up-new', text: 'Newest' }) : null),
        el('div', { class: 'up-s', text: intFmt(g.phones) + ' ' + plural(g.phones, 'phone', 'phones') + (apps ? ', ' + apps : '') + '. ' + intFmt(g.reps) + ' ' + plural(g.reps, 'rep', 'reps')
          + ', ' + intFmt(g.push) + ' with notifications on' + (g.seen ? '. Last seen ' + ago(g.seen) : '') + '.' })),
      g.at && g.id ? el('a', { class: 'up-go', href: '#/messages/new/update/' + encodeURIComponent(g.id) }, 'Message reps on this update or later', icon('right', true)) : null);
  });
  return [lead, el('section', { class: 'up-card' }, el('h3', { text: 'Phones by update' }), split, el('div', { class: 'up-rows' }, items),
    el('p', { class: 'up-why', text: 'A phone counts once, on the update it had the last time it opened the app. Notifications on is how many of those phones can get a lock-screen message.' }))];
}

// ===========================================================================
// Registration
// ===========================================================================
function paint() {
  if (!page || !page.isConnected) return;
  page.replaceWith(viewUpdates());
}

function viewUpdates() {
  page = el('div', { class: 'up-page' }, el('div', { class: 'up-head' }, el('h1', { text: 'Updates' })));
  if (R.s === 'loading') page.append(el('p', { class: 'up-lead' }, skeleton(260)), el('section', { class: 'up-card' }, skeleton(), el('br'), skeleton(200)));
  else if (R.s === 'err') page.append(el('section', { class: 'up-card' }, el('p', { class: 'up-state' }, 'Could not load the updates. ', retry())));
  else page.append(...body(R.v, R.latest));
  return page;
}

window.DT.screens.updates = {
  nav: 'updates',
  view: viewUpdates,
  onRoute() {
    if (state.view === 'panel') load();
  },
};
})();

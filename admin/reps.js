/* Deal Tracker Admin v3 - Reps (the list) and One rep. Registers 'users' and
   'user' in DT.screens (core.js). Every part of a page keeps its own loading,
   ready and failed state, so one failed read never shows as a zero. A change
   happens in place: the card opens out, asks once, shows what will change,
   then says what happened. Loaded after shell.js and today.js; reaches the
   backend only through DT.adminApi. Days are Eastern time, his day. */
(() => {
'use strict';
const {
  state, adminApi, el, intFmt, money, icon, initialsOf, ET, humanize,
  downloadBlob, toCSV, configToMap, appLabel,
} = window.DT;
const C = state.cache;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------
const MARKS = {
  check: '<polyline points="20 6 9 17 4 12"/>',
  down: '<polyline points="6 9 12 15 18 9"/>',
  dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  bellOff: '<path d="M13.73 21a2 2 0 0 1-3.46 0"/><path d="M18.63 13A17.89 17.89 0 0 1 18 8"/><path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M18 8a6 6 0 0 0-9.33-5"/><line x1="1" y1="1" x2="23" y2="23"/>',
};
function mark(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i s');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = MARKS[name];
  return svg;
}

const b = (text) => el('b', { text });
const pill = (cls, text) => el('span', { class: 'rp-pill ' + cls, text });
const skeleton = (w) => el('span', { class: 'skeleton rp-sk', style: w ? 'width:' + w + 'px' : null });
const num = (v) => Number(v) || 0;
// replaceChildren that leaves out what is not there (replaceChildren(null) would write "null").
const add = (node, ...kids) => node.append(...kids.flat().filter((k) => k != null && k !== false));
const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));

// SHARED with today.js: etDay, weekdayName, plural, daysBack, whenWord, clockTime
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
const weekdayName = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
const plural = (n, one, many) => (n === 1 ? one : many);
const daysBack = (iso, todayKey) => Math.round((Date.parse(todayKey) - Date.parse(etDay(iso))) / 86400000);
const whenWord = (iso, todayKey) => {
  const back = daysBack(iso, todayKey);
  return back === 0 ? 'Today' : back === 1 ? 'Yesterday' : weekdayName(etDay(iso));
};
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' })
  .replace(' AM', ' am').replace(' PM', ' pm');

const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: ET });
const count = (n, one, many) => intFmt(n) + ' ' + plural(n, one, many);
const dayShort = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });
const dayLong = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, weekday: 'short', month: 'short', day: 'numeric' });
// "Jan 5", or "Jan 5, 2027" when it is not this year.
const dayPlain = (iso) => (etDay(iso).slice(0, 4) === todayKey().slice(0, 4) ? dayShort(iso)
  : new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric', year: 'numeric' }));

// "18 minutes", "2 days", "5 weeks": how long between two moments. Under a day it is
// minutes and hours; from a day up it counts calendar days in Eastern time.
function spanWords(fromIso, toIso) {
  const ms = Date.parse(toIso) - Date.parse(fromIso);
  if (ms < 86400000) {
    const m = Math.round(ms / 60000);
    if (m < 1) return 'under a minute';
    return m < 60 ? count(m, 'minute', 'minutes') : count(Math.round(m / 60), 'hour', 'hours');
  }
  const d = Math.round((Date.parse(etDay(toIso)) - Date.parse(etDay(fromIso))) / 86400000);
  if (d < 14) return count(d, 'day', 'days');
  if (d < 60) return count(Math.round(d / 7), 'week', 'weeks');
  const mo = Math.round(d / 30.4);
  if (mo < 24) return count(mo, 'month', 'months');
  return count(Math.round(d / 365), 'year', 'years');
}
const ago = (iso) => (Date.now() - Date.parse(iso) < 60000 ? 'just now' : spanWords(iso, new Date().toISOString()) + ' ago');
const gapWords = (fromIso, toIso) => spanWords(fromIso, toIso) + ' later';
// Problems' time words: "40 minutes ago", "today at 4:16 pm", "yesterday", "Tuesday", "Nov 26".
function seenWords(iso) {
  const mins = Math.max(1, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 60) return count(mins, 'minute', 'minutes') + ' ago';
  const back = daysBack(iso, todayKey());
  if (back <= 0) return 'today at ' + clockTime(iso);
  return back === 1 ? 'yesterday' : back < 7 ? weekdayName(etDay(iso)) : dayPlain(iso);
}
// "Tue, Nov 3 at 9:12 am", and "Today at 6:51 pm" when it is recent.
const stamp = (iso) => (daysBack(iso, todayKey()) <= 1 ? whenWord(iso, todayKey()) + ' at ' + clockTime(iso) : dayLong(iso) + ' at ' + clockTime(iso));

const nameOf = (u) => [u.first_name, u.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ');
const firstOf = (u) => (typeof u.first_name === 'string' && u.first_name.trim()) || nameOf(u) || '';
const labelOf = (u) => nameOf(u) || u.email || 'No name';
// Who made a change: the admin's name from the roster, else their email.
const adminLabel = (a) => nameOf((C.users || []).find((x) => x.user_id === a.admin_user_id) || {}) || a.admin_email || 'an admin';
const poss = (name) => name + '’s';
const kindOf = (u) => (u && u.plan_summary && u.plan_summary.kind) || null;
const hasBilling = (u) => /billing issue/i.test((u && u.plan_summary && u.plan_summary.label) || '');
// The one "last seen" (DECISIONS 25): the server's own field, on the roster and in the story.
const lastActive = (u) => u.last_seen_at || null;

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Every typed word, in any order, anywhere in the text: "John App" finds "John M Appleseed".
const wordsOf = (q) => fold(q).split(/[\s,]+/).filter(Boolean);
const hasWords = (text, words) => { const hay = fold(text); return words.length > 0 && words.every((w) => hay.includes(w)); };

const PLAN_PILLS = { pro: ['pay', 'Paying'], trial: ['free', 'On free scans'], lapsed: ['lapsed', 'Lapsed'], comped: ['comp', 'Comped'] };
const planPill = (u) => { const p = PLAN_PILLS[kindOf(u)]; return pill(p ? p[0] : 'warn', p ? p[1] : 'Unknown'); };

const departments = () => { const v = C.clientConfig ? C.clientConfig.departments : undefined; return v && Array.isArray(v.items) ? v.items : []; };
const deptLabel = (id) => { const hit = id ? departments().find((d) => d.id === id) : null; return hit ? hit.label : (id || ''); };

// Read the department names once; the screens repaint when they land.
let deptAsked = false;
function loadDepartments() {
  if (C.clientConfig || deptAsked) return;
  deptAsked = true;
  adminApi('get_client_config').then((r) => { C.clientConfig = configToMap(r); paintList(); pages.forEach(repaint); }, () => { deptAsked = false; });
}

// A page that is not on screen keeps its own state; this reads the roster row.
const rosterRow = (id) => (C.users || []).find((u) => u.user_id === id) || null;
function patchRoster(id, patch) {
  const u = rosterRow(id);
  if (u) Object.assign(u, patch);
}

// ---------------------------------------------------------------------------
// Reps: the list
// ---------------------------------------------------------------------------
const FILTERS = [['all', 'All'], ['pro', 'Paying'], ['trial', 'On free scans'], ['lapsed', 'Lapsed'], ['comped', 'Comped'], ['admin', 'Admin']];
const FILTER_EMPTY = {
  pro: 'No paying reps', trial: 'Nobody is on free scans', lapsed: 'No lapsed reps', comped: 'No comped reps',
  admin: 'No admins', billing: 'No billing issues',
};
const PLAN_ORDER = { pro: 0, comped: 1, trial: 2, lapsed: 3 };
const SORTS = {
  created_at: { label: 'Newest', dir: 'desc', get: (u) => u.created_at || '', str: true },
  name: { label: 'Name, A to Z', dir: 'asc', get: (u) => fold(nameOf(u) || u.email || ''), str: true },
  last_active: { label: 'Last seen', dir: 'desc', get: (u) => lastActive(u) || '', str: true },
  deal_count: { label: 'Most deals', dir: 'desc', get: (u) => num(u.deal_count) },
  scans_30d: { label: 'Most scans in 30 days', dir: 'desc', get: (u) => num(u.scans_30d) },
  plan: { label: 'Plan', dir: 'asc', get: (u) => (kindOf(u) in PLAN_ORDER ? PLAN_ORDER[kindOf(u)] : 9) },
};
const matchesFilter = (u, f) => f === 'all' || (f === 'admin' ? !!u.is_admin : f === 'billing' ? hasBilling(u) : kindOf(u) === f);
// The app filter: 'all', 'behind' (not on the latest update) or one label's key.
const repApp = (u) => appLabel(u.app || null, C.latestUpdate);
const matchesApp = (u, f) => f === 'all' || (f === 'behind' ? !repApp(u).latest : repApp(u).key === f);

let L = null; // the list, built once and painted in place
let rosterAt = 0;

function loadRoster() {
  rosterAt = Date.now();
  C.usersErr = '';
  return adminApi('list_users').then((r) => { C.users = (r && r.users) || []; C.latestUpdate = r ? r.latest_update_number : null; }, (e) => {
    if (!e.handled) C.usersErr = e.message || 'Could not load';
  }).then(paintList);
}

function buildList() {
  const input = el('input', { type: 'text', placeholder: 'Find a rep', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Find a rep' });
  input.value = C.usersQuery || '';
  input.addEventListener('input', () => { C.usersQuery = input.value; paintList(); });
  const sort = el('select', { 'aria-label': 'Sort' }, Object.entries(SORTS).map(([k, s]) => el('option', { value: k, text: s.label })));
  sort.addEventListener('change', () => { C.usersSort = { key: sort.value, dir: SORTS[sort.value].dir }; paintList(); });
  const app = el('select', { 'aria-label': 'App version' });
  app.addEventListener('change', () => { C.usersApp = app.value; paintList(); });
  L = {
    input, sort, app, chips: new Map(), billingChip: false,
    lead: el('p', { class: 'rp-lead' }),
    chipRow: el('div', { class: 'rp-chips', role: 'group', 'aria-label': 'Filter by plan' }),
    count: el('p', { class: 'rp-count', role: 'status' }),
    list: el('div', { class: 'rp-list' }),
  };
  L.root = el('div', { class: 'rp-page' },
    el('div', { class: 'rp-head' }, el('h1', { text: 'Reps' })),
    L.lead,
    el('div', { class: 'rp-tools' },
      el('label', { class: 'rp-find' }, icon('search'), input),
      L.chipRow),
    el('div', { class: 'rp-bar' }, L.count, el('label', { class: 'rp-sort' }, 'App', app), el('label', { class: 'rp-sort' }, 'Sort', sort)),
    L.list);
}

function syncChips(users) {
  const billing = users.some(hasBilling);
  if (!L.chips.size || billing !== L.billingChip) {
    L.billingChip = billing;
    L.chips.clear();
    L.chipRow.textContent = '';
    for (const [id, text] of FILTERS.concat(billing ? [['billing', 'Billing issue']] : [])) {
      const chip = el('button', { class: 'rp-chip', type: 'button', onclick: () => { C.usersPlan = id; paintList(); } }, text);
      L.chips.set(id, chip);
      L.chipRow.append(chip);
    }
  }
  const on = C.usersPlan || 'all';
  for (const [id, chip] of L.chips) { chip.classList.toggle('on', id === on); chip.setAttribute('aria-pressed', String(id === on)); }
}

// The app filter's choices: any, not on the latest, then each version on a phone, newest first, with how many reps.
function syncApps(users) {
  const seen = new Map();
  for (const u of users) {
    const a = repApp(u);
    const had = seen.get(a.key);
    seen.set(a.key, had ? Object.assign(had, { reps: had.reps + 1 }) : Object.assign(a, { reps: 1 }));
  }
  const rank = (a) => (a.n !== null ? 3e6 + a.n : a.key === 'old' ? 0 : 1e6);
  const found = [...seen.values()].sort((a, b) => rank(b) - rank(a) || b.text.localeCompare(a.text));
  const opts = [['all', 'Any'], ['behind', 'Not on the latest']]
    .concat(found.map((a) => [a.key, a.full + (a.latest ? ' (latest)' : '') + ', ' + count(a.reps, 'rep', 'reps')]));
  const on = opts.some(([k]) => k === C.usersApp) ? C.usersApp : 'all';
  put(L.app, opts.map(([k, t]) => el('option', { value: k, text: t })));
  L.app.value = on;
  return on === 'all' ? null : opts.find(([k]) => k === on)[1].replace(/, \d+ reps?$/, '');
}

// "24 reps. 14 paying, 5 on free scans and 3 lapsed." Each number sets that filter.
function leadOf(users) {
  const n = (k) => users.filter((u) => kindOf(u) === k).length;
  const bits = [[n('pro'), 'paying', 'pro'], [n('trial'), 'on free scans', 'trial'], [n('lapsed'), 'lapsed', 'lapsed'], [n('comped'), 'comped', 'comped']].filter((x) => x[0] > 0);
  const link = (k, text) => el('button', { class: 'num', type: 'button', onclick: () => { C.usersPlan = k; paintList(); } }, text);
  const out = [link('all', count(users.length, 'rep', 'reps')), '. '];
  bits.forEach(([k, word, filter], i) => {
    out.push(i === 0 ? '' : i === bits.length - 1 ? ' and ' : ', ', link(filter, intFmt(k)), ' ' + word);
  });
  if (bits.length) out.push('.');
  return out;
}

function repRow(u) {
  const name = nameOf(u);
  const act = lastActive(u);
  const line = [name ? u.email : '', deptLabel(u.department)].filter(Boolean).join(' · ');
  const app = repApp(u);
  return el('div', { class: 'rp-row' },
    el('a', { class: 'rp-who', href: '#/user/' + u.user_id },
      el('span', { class: 'rp-av', text: initialsOf(labelOf(u)) }),
      el('span', { class: 'rp-tx' },
        el('span', { class: 'rp-name' }, labelOf(u),
          u.is_admin ? el('span', { class: 'rp-tag', text: 'Admin' }) : null,
          u.banned ? el('span', { class: 'rp-tag bad', text: 'Blocked' }) : null),
        line ? el('span', { class: 'rp-line', text: line }) : null)),
    el('span', { class: 'rp-sub' },
      el('span', { class: 'rp-pillbox' }, planPill(u), hasBilling(u) ? pill('warn', 'Billing issue') : null),
      // the phone row says "Seen"; the table's column already does, so it drops the word
      el('span', { class: 'rp-act' }, act ? [el('span', { class: 'rp-seen', text: 'Seen ' }), el('span', { class: 'rp-when', text: seenWords(act) })]
        : ['Not ', el('span', { class: 'rp-seen', text: 'seen ' }), 'yet']),
      el('span', { class: 'rp-app' + (app.n === null ? ' none' : '') }, app.text,
        app.note ? el('small', { text: app.note }) : null,
        app.latest ? el('span', { class: 'rp-latest', text: 'Latest' }) : null),
      el('span', { class: 'rp-scans', text: intFmt(num(u.scans_30d)) })),
    el('a', { class: 'rp-deals', href: '#/user/' + u.user_id + '/deals' },
      el('span', { class: 'rp-dn' }, b(intFmt(num(u.deal_count))), el('span', { text: plural(num(u.deal_count), 'deal', 'deals') })),
      el('small', { text: money(num(u.volume_sum)).replace(/\.00$/, '') })));
}

function paintList() {
  if (!L) return;
  const users = C.users;
  if (!users) {
    L.chipRow.textContent = '';
    L.chips.clear();
    L.count.textContent = '';
    put(L.lead, C.usersErr ? '' : skeleton(260));
    put(L.list, C.usersErr
      ? el('p', { class: 'rp-state rp-empty' }, 'Could not load. ', el('button', { class: 'rp-link', type: 'button', onclick: () => { loadRoster(); paintList(); } }, 'Try again'))
      : el('div', { class: 'rp-empty' }, skeleton(), skeleton(), skeleton(), skeleton()));
    return;
  }
  syncChips(users);
  const appFilter = syncApps(users);
  put(L.lead, ...leadOf(users));
  const sortKey = SORTS[C.usersSort && C.usersSort.key] ? C.usersSort.key : 'created_at';
  L.sort.value = sortKey;
  const s = SORTS[sortKey];
  const mul = s.dir === 'asc' ? 1 : -1;
  const words = wordsOf(C.usersQuery || '');
  const filter = L.chips.has(C.usersPlan) ? C.usersPlan : 'all';
  const list = users.filter((u) => matchesFilter(u, filter) && matchesApp(u, L.app.value)
    && (!words.length || hasWords([u.first_name, u.last_name, u.email, deptLabel(u.department)].filter(Boolean).join(' '), words)))
    .sort((a, c) => {
      const av = s.get(a); const cv = s.get(c);
      const d = s.str ? String(av).localeCompare(String(cv)) : av - cv;
      return d * mul || fold(nameOf(a) || a.email || '').localeCompare(fold(nameOf(c) || c.email || ''));
    });
  const label = (FILTERS.find((f) => f[0] === filter) || ['', 'Billing issue'])[1];
  L.count.textContent = (list.length === users.length ? count(users.length, 'rep', 'reps') : intFmt(list.length) + ' of ' + count(users.length, 'rep', 'reps'))
    + (words.length ? ' match “' + C.usersQuery.trim() + '”' : '') + (filter !== 'all' ? ' · ' + label : '') + (appFilter ? ' · ' + appFilter : '');
  if (!list.length) {
    put(L.list, el('div', { class: 'rp-empty' },
      el('strong', { text: words.length ? 'No reps match' : appFilter ? 'No reps on that app' : FILTER_EMPTY[filter] || 'No reps yet' }),
      el('span', { text: words.length ? 'Nobody’s name or email has all of those words.' : 'Nobody matches this filter right now.' })));
    return;
  }
  put(L.list, 
    el('div', { class: 'rp-th' }, el('span', { text: 'Rep' }), el('span', { text: 'Plan' }), el('span', { text: 'Last seen' }),
      el('span', { text: 'App' }), el('span', { text: 'Scans, 30 days' }), el('span', { text: 'Deals' })),
    ...list.map(repRow));
}

function viewUsers() {
  if (!L) buildList();
  paintList();
  return L.root;
}

function onUsers() {
  if (!L) buildList();
  loadDepartments();
  if (!C.users || Date.now() - rosterAt > 30000) loadRoster();
}

// ---------------------------------------------------------------------------
// One rep
// ---------------------------------------------------------------------------
const pages = new Map();
const part = () => ({ s: 'loading', v: null });

// SHARED with today.js: the per-rep part of CHANGES (one plain sentence per kind of change)
const CHANGES = {
  set_scan_cap: (p, who) => (p.daily_cap == null ? 'Set ' + who + ' back to the usual daily scan limit.' : 'Set ' + poss(who) + ' daily scan limit to ' + intFmt(p.daily_cap) + '.'),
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
  export_user: (p, who) => 'Exported the deals for ' + who + '.',
  update_deal: (p, who) => 'Edited a deal for ' + who + '.',
  restore_deal: (p, who) => 'Restored a deal for ' + who + '.',
  replay_extraction: (p, who) => 'Read a scan again for ' + who + '.',
  create_import_job: (p, who) => 'Started an import for ' + who + '.',
  approve_import_job: (p, who) => 'Approved an import for ' + who + '.',
  abort_import_job: (p, who) => 'Stopped an import for ' + who + '.',
  purge_import_job: (p, who) => 'Cleared an import for ' + who + '.',
  add_admin: (p, who) => 'Made ' + who + ' an admin.',
  remove_admin: (p, who) => 'Removed ' + who + ' as an admin.',
};
const PLAN_ACTIONS = new Set(['set_entitlement', 'set_free_scan_override', 'rc_refresh', 'manual_entitlement_reset']);

const RC_TITLES = {
  INITIAL_PURCHASE: 'Subscribed', RENEWAL: 'Subscription renewed', CANCELLATION: 'Turned off auto-renew',
  UNCANCELLATION: 'Turned auto-renew back on', NON_RENEWING_PURCHASE: 'One-time purchase', EXPIRATION: 'Subscription ended',
  BILLING_ISSUE: 'Billing issue', PRODUCT_CHANGE: 'Changed plan', TRANSFER: 'Moved between accounts', SUBSCRIPTION_PAUSED: 'Paused',
  SUBSCRIPTION_EXTENDED: 'Extended', TEMPORARY_ENTITLEMENT_GRANT: 'Temporary access', TEST: 'Test event', REFUND_REVERSED: 'Refund reversed',
};
const RC_FIELD_WORDS = {
  is_active: 'access', expires_at: 'renewal date', product_id: 'product', store: 'store',
  period_type: 'billing period', purchased_at: 'purchase date', original_purchase_at: 'first purchase date',
  will_renew: 'auto-renew', unsubscribe_detected_at: 'cancellation date',
  billing_issue_detected_at: 'billing issue', grace_period_expires_at: 'grace period',
  environment: 'environment', rc_app_user_id: 'RevenueCat ID', rc_original_app_user_id: 'original RevenueCat ID',
  rc_customer_url: 'RevenueCat link',
};
const STORE_NAMES = {
  APP_STORE: 'The App Store', MAC_APP_STORE: 'The Mac App Store', PLAY_STORE: 'Google Play',
  STRIPE: 'Stripe', PROMOTIONAL: 'Granted in RevenueCat', AMAZON: 'Amazon', RC_BILLING: 'Web billing',
};
const storeName = (s) => (s ? (STORE_NAMES[s] || humanize(String(s).toLowerCase())) : '');

const SCAN_STOPS = {
  blocked_entitlement: 'The free scans were used up', blocked_kill_switch: 'Scanning was off for every rep',
  blocked_budget: 'The monthly budget was reached', blocked_quota: 'The daily scan limit was reached',
};
function scanEvent(ev) {
  const meta = ev.meta || {};
  const outcomes = Array.isArray(meta.outcomes) ? meta.outcomes : null;
  const pagesIn = num(meta.page_count) || num(meta.images) || 1;
  const ok = outcomes ? outcomes.filter((o) => o === 'ok').length : (ev.status === 'success' ? pagesIn : 0);
  if (ev.status === 'success') {
    const all = ok >= pagesIn;
    return { title: 'Made ' + count(ok, 'scan', 'scans'), sub: all ? (pagesIn === 1 ? 'It was read' : 'All ' + pagesIn + ' were read') : count(pagesIn - ok, 'scan', 'scans') + ' could not be read', tone: all ? 'good' : 'warn' };
  }
  if (ev.status === 'parse_fail') return { title: 'A scan came back unreadable', tone: 'warn' };
  if (ev.status === 'api_fail') return { title: 'The AI service did not answer', tone: 'warn' };
  if (SCAN_STOPS[ev.status]) return { title: 'A scan was stopped', sub: SCAN_STOPS[ev.status], tone: 'warn' };
  return { title: 'A scan did not finish', tone: 'warn' };
}

// ---- loading -----------------------------------------------------------------
function repaint(P) {
  if (P.queued) return;
  P.queued = true;
  requestAnimationFrame(() => { P.queued = false; paintPage(P); });
}

// A read again keeps what the page already shows; only a first read can fail the part.
function fill(P, key, work) {
  return work().then((v) => { P[key] = { s: 'ok', v }; }, (e) => {
    if (e.handled) return;
    if (P[key].s !== 'ok') P[key] = { s: 'err', v: null, msg: e.message };
  }).then(() => repaint(P));
}

const LOADERS = {
  detail: (P) => adminApi('user_detail', { user_id: P.id }),
  plan: (P) => adminApi('get_user_detail', { user_id: P.id }),
  story: (P) => adminApi('rep_story', { user_id: P.id }).then((r) => r.story),
  updates: () => adminApi('phones_by_update').then((r) => { C.latestUpdate = r.latest_update_number; return r.updates; }),
  active: () => adminApi('reps_active', { days: 7 }).then((r) => r.reps),
  lapsed: () => adminApi('lapsed_recent', { days: 7 }).then((r) => r.lapsed),
  actions: (P) => adminApi('list_admin_actions', { target_user_id: P.id, limit: 500 }).then((r) => r.actions),
  messages: (P) => adminApi('rep_messages', { user_id: P.id }).then((r) => r.messages),
  counts: (P) => Promise.all([
    adminApi('list_deals', { user_id: P.id, limit: 1 }),
    adminApi('list_deals', { user_id: P.id, limit: 1, pender: true }),
    adminApi('list_deals', { user_id: P.id, limit: 1, cancelled: true }),
    adminApi('list_deleted_deals', { user_id: P.id, limit: 200 }),
  ]).then(([all, pender, cancelled, deleted]) => ({ all: all.total, pender: pender.total, cancelled: cancelled.total, deleted: deleted.deleted.length })),
};

const DEALS_PAGE = 25;
const SHOWN_DEALS = 5;
function loadDeals(P, more) {
  const D = P.deals;
  const seq = ++D.seq;
  if (!more && !D.rows) D.s = 'loading';
  const done = (rows, total, add) => {
    if (seq !== D.seq) return;
    D.rows = add ? (D.rows || []).concat(rows) : rows;
    D.total = total;
    D.s = 'ok';
    repaint(P);
  };
  const fail = (e) => { if (!e.handled && seq === D.seq && !D.rows) { D.s = 'err'; repaint(P); } };
  if (D.filter === 'deleted') {
    const words = wordsOf(D.query);
    return adminApi('list_deleted_deals', { user_id: P.id, limit: 200 }).then((r) => {
      const rows = r.deleted.filter((x) => !words.length || hasWords(x.owner_name || '', words));
      done(rows, rows.length, false);
    }, fail);
  }
  const params = { user_id: P.id, limit: DEALS_PAGE, offset: more ? (D.rows || []).length : 0 };
  if (D.query.trim()) params.query = D.query.trim();
  if (D.filter === 'cancelled') params.cancelled = true;
  if (D.filter === 'pender') params.pender = true;
  return adminApi('list_deals', params).then((r) => done(r.deals || [], num(r.total), more), fail);
}

function loadAudit(P, more) {
  const A = P.audit;
  const params = { user_id: P.id, limit: 100 };
  if (more && A.next) params.before = A.next;
  A.busy = true;
  return adminApi('user_audit', params).then((r) => {
    A.rows = more ? A.rows.concat(r.audit || []) : (r.audit || []);
    A.next = r.next_before || null;
    A.s = 'ok';
  }, (e) => { if (!e.handled && A.s !== 'ok') A.s = 'err'; }).then(() => { A.busy = false; repaint(P); });
}

function loadPage(P) {
  if (!P.at || Date.now() - P.at > 15000) {
    P.at = Date.now();
    for (const key of Object.keys(LOADERS)) fill(P, key, () => LOADERS[key](P));
  } else {
    fill(P, 'counts', () => LOADERS.counts(P));
  }
  loadDeals(P, false);
  loadAudit(P, false);
}

const reload = (P, ...keys) => keys.forEach((k) => fill(P, k, () => LOADERS[k](P)));

// ---- what the parts say -------------------------------------------------------
// The rep as the page knows it: the roster row, then the fresher detail over it.
function userOf(P) {
  const u = Object.assign({}, rosterRow(P.id) || {}, P.detail.s === 'ok' ? P.detail.v.user : {});
  if (P.plan.s === 'ok') {
    u.plan_summary = P.plan.v.plan_summary || u.plan_summary;
    u.free_scans = P.plan.v.free_scans || u.free_scans;
  }
  return u.user_id ? u : null;
}

function subscribedAt(P) {
  const ev = P.story.s === 'ok' ? (P.story.v.subscription_events || []).filter((e) => e.type === 'INITIAL_PURCHASE').map((e) => e.at).sort()[0] : null;
  const ent = P.plan.s === 'ok' ? P.plan.v.entitlement : null;
  return ev || (ent && (ent.original_purchase_at || ent.purchased_at)) || null;
}

// "Maya signed up 5 weeks ago, subscribed 2 days later and has 148 deals."
function leadParts(P, u) {
  const who = firstOf(u) || 'This rep';
  const clauses = [[' signed up ', b(ago(u.created_at))]];
  if (P.plan.s === 'ok') {
    const kind = kindOf(u);
    const sub = subscribedAt(P);
    const ent = P.plan.v.entitlement || {};
    if ((kind === 'pro' || kind === 'lapsed') && sub) clauses.push([' subscribed ', b(gapWords(u.created_at, sub))]);
    else if (kind === 'pro') clauses.push([' is paying']);
    if (kind === 'lapsed' && ent.expires_at) clauses.push([' lapsed ', b(ago(ent.expires_at))]);
    if (kind === 'comped') clauses.push([' is comped']);
    if (kind === 'trial') clauses.push([' is on free scans']);
  }
  const deals = num(u.deal_count);
  clauses.push(deals > 0 ? [' has ', b(count(deals, 'deal', 'deals'))] : [' has no deals yet']);
  const out = [who];
  clauses.forEach((c, i) => out.push(i === 0 ? '' : i === clauses.length - 1 ? ' and' : ',', ...c));
  out.push('.');
  return out;
}

function updatePill(P) {
  if (P.story.s !== 'ok') return null;
  const mine = (P.story.v.phones || [])[0];
  if (!mine || P.updates.s !== 'ok') return null;
  const a = appLabel(mine, C.latestUpdate);
  return pill('', 'On ' + a.text + (a.latest ? ', the latest' : a.note ? ', ' + a.note : ''));
}

// ---- building the page -------------------------------------------------------
function makePage(id) {
  const P = {
    id, at: 0, queued: false, tab: null, gone: null,
    detail: part(), plan: part(), story: part(), updates: part(), active: part(), lapsed: part(), actions: part(), messages: part(), counts: part(),
    audit: { s: 'loading', rows: [], next: null, busy: false },
    deals: { filter: 'all', query: '', rows: null, total: 0, s: 'loading', seq: 0, all: false },
    feed: { filter: 'all', shown: 8 },
    open: new Map(), draft: null, timer: null,
  };
  P.el = {
    back: el('a', { class: 'rp-back' }), head: el('div', { class: 'rp-top' }), need: el('div', { class: 'rp-needs' }), lead: el('p', { class: 'rp-lead' }), story: el('section', { class: 'rp-card rp-story' }),
    plan: el('section', { class: 'rp-card rp-plan' }), phones: el('section', { class: 'rp-card rp-phones' }),
    scan: el('section', { class: 'rp-card rp-scan' }), account: el('section', { class: 'rp-card rp-account' }),
  };
  buildDeals(P);
  buildFeed(P);
  buildNote(P);
  P.root = el('div', { class: 'rp-page' },
    P.el.back, P.el.head, P.el.need, P.el.lead,
    el('div', { class: 'rp-grid' },
      P.el.story,
      el('div', { class: 'rp-col l' }, P.el.deals, P.el.feed),
      el('div', { class: 'rp-col r' }, P.el.plan, P.el.phones, P.el.scan, P.el.note, P.el.account)));
  return P;
}

const cardFailed = (P, key) => el('p', { class: 'rp-state' }, 'Could not load. ', el('button', { class: 'rp-link', type: 'button', onclick: () => reload(P, key) }, 'Try again'));
const cardWait = () => el('div', {}, skeleton(), skeleton(200));
const head3 = (title, link) => el('h3', {}, title, el('span', { class: 'sp' }), link);

function paintPage(P) {
  const known = userOf(P);
  const u = known || {};
  const down = !known && P.detail.s === 'err';
  P.root.classList.toggle('rp-down', down);
  const back = backTo();
  put(P.el.back, icon('back', true), back.label);
  P.el.back.href = back.href;
  if (P.gone) { paintGone(P); return; }
  if (down) {
    put(P.el.head, el('p', { class: 'rp-state rp-empty' }, 'Could not load this rep. ', el('button', { class: 'rp-link', type: 'button', onclick: () => reload(P, 'detail') }, 'Try again')));
    return;
  }
  // a card with a change open and a field being typed in is left alone until the typing stops
  const typing = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.rp-open') : null;
  const paint = (card, fn) => { if (!typing || !card.contains(typing)) fn(); };
  paintHead(P, known);
  paintNeeds(P, u);
  paint(P.el.story, () => paintStory(P, u));
  paint(P.el.plan, () => paintPlan(P, u));
  paint(P.el.phones, () => paintPhones(P));
  paint(P.el.scan, () => paintScan(P, u));
  paint(P.el.deals, () => paintDealsCard(P, u));
  paint(P.el.feed, () => paintFeed(P, u));
  paintNote(P);
  paint(P.el.account, () => paintAccount(P, u));
  scrollToTab(P);
}

const isComped = (P) => P.plan.s === 'ok' && !!P.plan.v.entitlement && P.plan.v.entitlement.plan === 'comped';

// The header's Comp opens the Plan card's question and brings it into view.
const openComp = (P, u) => show(P, 'comp', () => compPanel(P, u));

function paintHead(P, u) {
  if (!u) { put(P.el.head, el('div', { class: 'rp-who1' }, skeleton(200))); put(P.el.lead, skeleton(300)); return; }
  const meta = [nameOf(u) ? u.email : '', deptLabel(u.department)].filter(Boolean).join(' · ');
  const seenAt = P.story.s === 'ok' ? P.story.v.last_seen_at : null;
  const seen = P.story.s === 'ok' ? (seenAt ? 'Seen ' + seenWords(seenAt) : 'Not seen yet') : null;
  put(P.el.head, el('div', { class: 'rp-who1' },
    el('span', { class: 'rp-av lg', text: initialsOf(labelOf(u)) }),
    el('div', {},
      el('h1', { text: labelOf(u) }),
      meta ? el('div', { class: 'rp-meta', text: meta }) : null,
      el('div', { class: 'rp-pills' },
        kindOf(u) || P.plan.s === 'ok' ? planPill(u) : P.plan.s === 'err' ? pill('', 'Could not load') : skeleton(70),
        hasBilling(u) ? pill('warn', 'Billing issue') : null,
        u.is_admin ? pill('', 'Admin') : null,
        u.banned ? pill('lapsed', 'Blocked') : null,
        updatePill(P),
        seen ? pill('', seen) : null))),
    el('div', { class: 'rp-hbtns' },
      el('a', { class: 'rp-btn pri', href: '#/messages/new/' + P.id }, 'Message'),
      el('button', { class: 'rp-btn', type: 'button', disabled: P.plan.s !== 'ok', onclick: () => openComp(P, u) }, isComped(P) ? 'End comp' : 'Comp'),
      el('button', { class: 'rp-btn rp-dots', type: 'button', 'aria-label': 'Account', onclick: () => P.el.account.scrollIntoView({ block: 'start' }) }, mark('dots'))));
  put(P.el.lead, ...leadParts(P, u));
}

// Why he was sent here, in Today's words, under the pills: a rep who cannot scan
// opens that cause in Problems; a subscription that ended this week says so.
const STUCK_AT = 3; // SHARED with today.js
function paintNeeds(P, u) {
  const today = todayKey();
  const row = (tone, text, href) => el(href ? 'a' : 'div', { class: 'rp-need', href }, el('i', { class: 'rp-bar3 ' + tone }), el('span', { text }), href ? icon('right', true) : null);
  const out = [];
  const stuck = P.active.s === 'ok' ? P.active.v.find((r) => r.user_id === P.id) : null;
  if (stuck && stuck.fail_streak >= STUCK_AT && stuck.last_try_at && etDay(stuck.last_try_at) === today) {
    out.push(row('bad', stuck.fail_streak + ' scans in a row could not be read.', '#/problems'));
  }
  const lapsed = kindOf(u) === 'lapsed' && P.lapsed.s === 'ok' ? P.lapsed.v.find((x) => x.user_id === P.id && daysBack(x.ended_at, today) < 7) : null;
  if (lapsed) {
    const n = lapsed.days_opened_since;
    const when = whenWord(lapsed.ended_at, today);
    out.push(row('warn', 'Subscription ended ' + (daysBack(lapsed.ended_at, today) < 2 ? when.toLowerCase() : when) + '. '
      + (n === 0 ? 'Has not opened the app since.' : 'Opened the app on ' + n + ' ' + plural(n, 'day', 'days') + ' since.')));
  }
  put(P.el.need, ...out);
}

// ---- the story strip ---------------------------------------------------------
function paintStory(P, u) {
  const card = P.el.story;
  const who = firstOf(u) || 'This rep';
  put(card, el('h3', { text: poss(who) + ' story so far' }));
  if (P.story.s === 'loading') { add(card, cardWait()); return; }
  if (P.story.s === 'err') { add(card, cardFailed(P, 'story')); return; }
  const S = P.story.v;
  const seenAt = S.last_seen_at;
  const sub = subscribedAt(P);
  const kind = kindOf(u);
  // a plan that did not load is not "Not yet": the step says it could not be read
  const unknown = !sub && P.plan.s !== 'ok' && kind !== 'comped' && kind !== 'trial';
  const subText = kind === 'comped' ? 'Comped, no subscription'
    : (kind === 'pro' || kind === 'lapsed') && sub ? dayLong(sub) + '. ' + (S.plan && S.plan.label ? S.plan.label.replace(/^Lapsed · /, '').split(' · ')[0] : 'Pro')
      : unknown ? (P.plan.s === 'err' ? 'Could not load' : '') : 'Not yet';
  const miles = [
    { t: 'Signed up', text: S.signed_up_at ? stamp(S.signed_up_at) : 'Not recorded', at: S.signed_up_at },
    { t: 'First scan', text: S.first_scan_at ? stamp(S.first_scan_at) : 'Not yet', at: S.first_scan_at },
    { t: 'Subscribed', text: subText, at: kind === 'comped' ? null : sub, wait: unknown && P.plan.s === 'loading' },
    { t: 'Last seen', text: seenAt ? stamp(seenAt) : 'Not seen yet', at: seenAt, now: true },
  ];
  // The steps run in the order they happened: a rep can subscribe before the first scan.
  const when = (m) => (m.at ? Date.parse(m.at) : Number.MAX_SAFE_INTEGER);
  const order = miles.slice(0, 3).sort((x, y) => when(x) - when(y)).concat(miles[3]);
  add(card, el('div', { class: 'rp-miles' }, order.map((m, i) => {
    // the time sits on the line after the step it starts from
    const next = order[i + 1];
    const gap = m.at && next && next.at && !next.now ? gapWords(m.at, next.at) : null;
    return el('div', { class: 'rp-mile' + (m.now ? ' now' : '') + (m.text.startsWith('Not ') || m.text === 'Could not load' || m.wait ? ' not' : '') },
      el('i'), b(m.t), m.wait ? skeleton(120) : el('small', { text: m.text }), gap ? el('span', { class: 'gap', text: gap }) : null);
  })));
}

// ---- plan ----------------------------------------------------------------------
const fmtPlanDate = (iso) => (iso ? dayPlain(iso) : '');

function paintPlan(P, u) {
  const card = P.el.plan;
  const who = firstOf(u) || 'this rep';
  // Free scans and comped say so in the card's big line; the pill would say it again.
  put(card, head3('Plan', P.plan.s === 'ok' && !['trial', 'comped'].includes(kindOf(u)) ? planPill(u) : null));
  if (P.plan.s === 'loading') { add(card, cardWait()); return; }
  if (P.plan.s === 'err') { add(card, cardFailed(P, 'plan')); return; }
  const p = P.plan.v;
  const s = p.plan_summary || {};
  const ent = p.entitlement || {};
  const fs = p.free_scans || {};
  const kind = s.kind;
  const live = kind === 'pro' || (kind === 'comped' && /also Pro/.test(s.label || ''));
  const product = kind === 'comped' ? 'Comped' : (s.label || 'Unknown').replace(/^Lapsed · /, '').split(' · ')[0];
  const rows = [];
  if (ent.product_id || ent.expires_at || ent.purchased_at) {
    rows.push([!live ? 'Ended' : ent.will_renew === true ? 'Renews' : ent.will_renew === false ? 'Ends' : 'Paid through', fmtPlanDate(ent.expires_at)]);
    if (storeName(ent.store)) rows.push(['Bought through', storeName(ent.store)]);
    if (ent.original_purchase_at || ent.purchased_at) rows.push(['Subscribed', fmtPlanDate(ent.original_purchase_at || ent.purchased_at)]);
    if (s.billing_issue && ent.billing_issue_detected_at) rows.push(['Billing issue since', fmtPlanDate(ent.billing_issue_detected_at)]);
    if (ent.environment === 'SANDBOX') rows.push(['Type', 'Test purchase']);
  }
  // The scans ever made can pass the allowance; the card shows the smaller of the two.
  const used = fs.cap == null ? intFmt(num(fs.used)) + ' used' : intFmt(Math.min(num(fs.used), num(fs.cap))) + ' of ' + intFmt(fs.cap) + ' used';
  const change = el('button', { class: 'rp-link', type: 'button', onclick: () => toggle(P, 'free', () => freePanel(P, u, p)) }, 'Change');
  const freeRow = el('div', {}, el('span', { text: 'Free scans' }), el('b', {}, used, fs.override != null ? ' (set by you)' : '', change));
  // The server's own figure for the rep (the app's count: scans, scans in progress, typed deals).
  const split = fs.scans == null ? null : el('div', { class: 'rp-cap rp-split' },
    el('b', { text: intFmt(num(fs.scans)) }), plural(num(fs.scans), ' scan', ' scans') + ' + ',
    el('b', { text: intFmt(num(fs.typed_deals)) }), plural(num(fs.typed_deals), ' typed deal saved', ' typed deals saved'));
  if (kind === 'trial') put(card, head3('Plan · Free scans', change));
  add(card, kind === 'trial' ? [el('div', { class: 'rp-mid' }, used, fs.override != null ? ' (set by you)' : '', fs.left == null ? null : [' ', pill(num(fs.left) === 0 ? 'warn' : '', intFmt(num(fs.left)) + ' left')]), split]
    : el('div', { class: 'rp-mid', text: product }),
    rows.length || kind !== 'trial' ? el('div', { class: 'rp-kv' }, rows.map(([k, v]) => el('div', {}, el('span', { text: k }), el('b', { text: v }))), kind === 'trial' ? null : freeRow) : null,
    P.open.get('free') || null,
    el('div', { class: 'rp-btns' },
      el('button', { class: 'rp-btn sm', type: 'button', onclick: () => toggle(P, 'comp', () => compPanel(P, u)) },
        isComped(P) ? 'End ' + poss(who) + ' comp' : 'Comp ' + who),
      el('button', { class: 'rp-btn sm quiet', type: 'button', onclick: () => toggle(P, 'store', () => storePanel(P, u)) }, 'Check with the store')),
    P.open.get('comp') || null,
    P.open.get('store') || null,
    el('p', { class: 'rp-why', text: 'Comp gives full access with no subscription. Check with the store when the plan here looks wrong.' }),
    p.rc_customer_url ? el('p', { class: 'rp-why t0' }, el('a', { href: p.rc_customer_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in RevenueCat')) : null);
}

// ---- phones --------------------------------------------------------------------
function paintPhones(P) {
  const card = P.el.phones;
  const phones = P.story.s === 'ok' ? P.story.v.phones || [] : null;
  put(card, head3('Phones', phones ? el('span', { text: String(phones.length) }) : null));
  if (P.story.s === 'loading') { add(card, cardWait()); return; }
  if (P.story.s === 'err') { add(card, cardFailed(P, 'story')); return; }
  if (!phones.length) { add(card, el('p', { class: 'rp-state', text: 'No phone has reported in yet. Phones on updates before r22 do not report.' })); return; }
  const today = todayKey();
  add(card, ...phones.map((ph) => {
    const used = daysBack(ph.last_seen_at, today) <= 0 ? 'used today' : 'last used ' + dayShort(ph.last_seen_at);
    const a = appLabel(ph, P.updates.s === 'ok' ? C.latestUpdate : null);
    const upd = a.text + (a.latest ? ', the latest' : a.note ? ', ' + a.note : '')
      + (a.n !== null && ph.update_created_at ? '. Update from ' + dayShort(ph.update_created_at) : '');
    const notes = ph.push_on ? ['on', 'bell', 'Notifications on'] : ph.push_status === 'denied' ? ['off', 'bellOff', 'Notifications off'] : ['off', 'bellOff', 'Notifications not set up'];
    return el('div', { class: 'rp-phone' },
      el('span', { class: 'rp-phic' }, icon('updates')),
      el('div', { class: 'tx' },
        el('div', { class: 't', text: 'Phone, ' + used }),
        el('div', { class: 's', text: upd }),
        el('div', { class: 's ' + notes[0] }, mark(notes[1]), notes[2])));
  }));
}

// ---- scanning -----------------------------------------------------------------
function paintScan(P, u) {
  const card = P.el.scan;
  const who = firstOf(u) || 'this rep';
  put(card, head3('Scanning', P.detail.s === 'ok' ? el('button', { class: 'rp-link', type: 'button', onclick: () => toggle(P, 'cap', () => capPanel(P, u)) }, 'Change') : null));
  if (P.detail.s === 'loading') { add(card, cardWait()); return; }
  if (P.detail.s === 'err') { add(card, cardFailed(P, 'detail')); return; }
  const def = C.config ? C.config.default_daily_scan_cap : undefined;
  const cap = u.daily_cap != null ? u.daily_cap : def;
  const change = P.actions.s === 'ok' ? P.actions.v.find((a) => a.action === 'set_scan_cap') : null;
  add(card, el('div', { class: 'rp-duo' },
    el('div', {}, el('div', { class: 'rp-mid', text: intFmt(num(u.scans_24h)) }), el('div', { class: 'rp-cap', text: 'scans in 24 hours' })),
    el('div', {}, el('div', { class: 'rp-mid', text: intFmt(num(u.scans_30d)) }), el('div', { class: 'rp-cap', text: 'last 30 days' })),
    el('div', {}, el('div', { class: 'rp-mid', text: cap == null ? 'Unknown' : intFmt(cap) }), el('div', { class: 'rp-cap', text: 'daily limit' }))),
    P.open.get('cap') || null,
    el('p', { class: 'rp-why t0', text: u.daily_cap == null ? (firstOf(u) || 'This rep') + ' has the usual limit.'
      : 'Set for ' + who + (change ? ' on ' + dayShort(change.created_at) : '') + (def != null ? '. The usual limit is ' + intFmt(def) + '.' : '.') }));
}

// ---- deals ---------------------------------------------------------------------
const DEAL_FILTERS = [['all', 'All'], ['pender', 'Penders'], ['cancelled', 'Cancelled'], ['deleted', 'Deleted']];

function buildDeals(P) {
  const D = P.deals;
  const search = el('input', { type: 'text', placeholder: 'Owner, account or deal id', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Find a deal' });
  search.addEventListener('input', () => {
    clearTimeout(P.timer);
    P.timer = setTimeout(() => { D.query = search.value; D.rows = null; D.all = false; loadDeals(P, false); repaint(P); }, 350);
  });
  P.el.deals = el('section', { class: 'rp-card rp-deals-card' });
  P.ui = Object.assign(P.ui || {}, {
    dealsHead: el('div', {}), dealsList: el('div', { class: 'rp-deallist' }),
    chips: new Map(), chipRow: el('div', { class: 'rp-chips rp-finder', role: 'group', 'aria-label': 'Filter deals' }),
    search,
  });
  for (const [id, text] of DEAL_FILTERS) {
    const chip = el('button', { class: 'rp-chip', type: 'button', onclick: () => { D.filter = id; D.rows = null; D.all = false; loadDeals(P, false); repaint(P); } }, text);
    P.ui.chips.set(id, chip);
    P.ui.chipRow.append(chip);
  }
  P.el.deals.append(P.ui.dealsHead, el('label', { class: 'rp-find' }, icon('search'), search), P.ui.chipRow, P.ui.dealsList);
}

const bigMoney = (v) => (v >= 1e6 ? '$' + (v / 1e6).toFixed(2) + 'M' : money(v).replace(/\.00$/, ''));
function dealStatus(d) {
  if (d.cancelled) return d.cancel_reason === 'unpaid_pender' ? 'Unpaid' : 'Cancelled';
  return (d.pender_status ? 'Pender' : 'Full down') + (d.commission_status === 'earned' ? ' · Earned' : '');
}

function paintDealsCard(P, u) {
  const D = P.deals;
  const U = P.ui;
  const who = firstOf(u) || 'this rep';
  const thisMonth = P.story.s === 'ok' && P.story.v.deals_this_month != null ? num(P.story.v.deals_this_month) : null;
  put(U.dealsHead, head3('Deals'),
    el('div', { class: 'rp-duo' },
      el('div', {}, el('div', { class: 'rp-mid', text: intFmt(num(u.deal_count)) }), el('div', { class: 'rp-cap', text: plural(num(u.deal_count), 'deal', 'deals') })),
      el('div', {}, el('div', { class: 'rp-mid', text: bigMoney(num(u.volume_sum)) }), el('div', { class: 'rp-cap', text: 'volume' })),
      thisMonth != null ? el('div', {}, el('div', { class: 'rp-mid', text: intFmt(thisMonth) }), el('div', { class: 'rp-cap', text: 'this month' })) : null));
  const counts = P.counts.s === 'ok' ? P.counts.v : null;
  for (const [id, chip] of U.chips) {
    put(chip, DEAL_FILTERS.find((f) => f[0] === id)[1], counts && id !== 'all' ? el('b', { text: intFmt(counts[id]) }) : null);
    chip.classList.toggle('on', D.filter === id);
    chip.setAttribute('aria-pressed', String(D.filter === id));
  }
  const list = U.dealsList;
  if (D.s === 'loading' && !D.rows) { put(list, skeleton(), skeleton(220), skeleton()); return; }
  if (D.s === 'err') { put(list, el('p', { class: 'rp-state' }, 'Could not load. ', el('button', { class: 'rp-link', type: 'button', onclick: () => { loadDeals(P, false); } }, 'Try again'))); return; }
  if (!D.rows.length) {
    put(list, el('p', { class: 'rp-state rp-sub2', text: D.query.trim() ? 'No deals match.' : D.filter === 'deleted' ? who + ' has no deleted deals.' : 'No deals yet.' }));
    return;
  }
  const items = D.rows.map((d) => (D.filter === 'deleted' ? deletedRow(P, d) : dealRow(d)));
  // five rows first; "All" opens the rest in place, 25 at a time
  const more = !D.all ? (items.length > SHOWN_DEALS ? el('button', { class: 'rp-more', type: 'button', onclick: () => { D.all = true; repaint(P); } }, 'All ' + intFmt(D.total)) : null)
    : D.filter !== 'deleted' && D.rows.length < D.total
      ? el('button', { class: 'rp-more', type: 'button', onclick: () => loadDeals(P, true) }, 'Show ' + Math.min(DEALS_PAGE, D.total - D.rows.length) + ' more') : null;
  put(list, ...(D.all ? items : items.slice(0, SHOWN_DEALS)), more);
}

function dealRow(d) {
  const tone = d.cancelled ? '' : d.commission_status === 'earned' ? 'good' : 'warn';
  return el('a', { class: 'rp-deal' + (d.cancelled ? ' gone' : ''), href: '#/deal/' + d.id },
    el('i', { class: 'rp-bar3 ' + tone }),
    el('div', { class: 'tx' },
      el('div', { class: 't', text: d.owner_name || 'No owner' }),
      el('div', { class: 's', text: [d.deal_date ? dayShort(d.deal_date + 'T12:00:00Z') : '', d.deal_type === 'upgrade' ? 'Upgrade' : 'New', dealStatus(d)].filter(Boolean).join(' · ') })),
    el('span', { class: 'end', text: d.volume == null ? '' : bigMoney(num(d.volume)) }));
}

function deletedRow(P, d) {
  const key = 'restore-' + d.row_id;
  return el('div', { class: 'rp-rowwrap' },
    el('div', { class: 'rp-deal gone' },
      el('i', { class: 'rp-bar3' }),
      el('div', { class: 'tx' },
        el('div', { class: 't', text: d.owner_name || 'No owner' }),
        el('div', { class: 's', text: ['Deleted ' + dayShort(d.changed_at), d.deal_date ? dayShort(d.deal_date + 'T12:00:00Z') : ''].filter(Boolean).join(' · ') })),
      el('span', { class: 'end', text: d.volume == null ? '' : bigMoney(num(d.volume)) }),
      el('button', { class: 'rp-btn sm', type: 'button', onclick: () => toggle(P, key, () => restorePanel(P, d, key)) }, 'Restore')),
    P.open.get(key) || null);
}

// ---- everything that happened -----------------------------------------------
const FEED_FILTERS = [['all', 'All'], ['scan', 'Scans'], ['plan', 'Plan'], ['deal', 'Deals'], ['message', 'Messages'], ['change', 'Your changes']];

function buildFeed(P) {
  P.el.feed = el('section', { class: 'rp-card rp-feed' }, el('h3', { text: 'Everything that happened' }));
  P.ui.feedChips = new Map();
  const row = el('div', { class: 'rp-chips', role: 'group', 'aria-label': 'Filter what happened' });
  for (const [id, text] of FEED_FILTERS) {
    const chip = el('button', { class: 'rp-chip', type: 'button', onclick: () => { P.feed.filter = id; P.feed.shown = 8; repaint(P); } }, text);
    P.ui.feedChips.set(id, chip);
    row.append(chip);
  }
  P.ui.feedList = el('div', { class: 'rp-feedlist' });
  P.el.feed.append(row, P.ui.feedList);
}

// Every source on one list, newest first. A deal that was added is one line a day.
function feedEvents(P, u) {
  const who = firstOf(u) || 'this rep';
  const out = [];
  if (P.detail.s === 'ok') {
    for (const ev of P.detail.v.recent_scan_events || []) out.push(Object.assign({ at: ev.created_at, kinds: ['scan'] }, scanEvent(ev)));
  }
  if (P.plan.s === 'ok') {
    for (const ev of P.plan.v.rc_events || []) {
      const at = ev.event_at || ev.received_at;
      const sub = [ev.environment === 'SANDBOX' ? 'Test purchase' : '', ev.applied ? '' : 'Did not change the plan'].filter(Boolean).join(' · ');
      out.push({ at, kinds: ['plan'], title: RC_TITLES[ev.event_type] || 'Another subscription event', sub, tone: ev.event_type === 'EXPIRATION' || ev.event_type === 'BILLING_ISSUE' ? 'warn' : 'good' });
    }
  }
  if (P.actions.s === 'ok') {
    // a problem mark has no rep to belong to
    for (const a of P.actions.v.filter((x) => x.action !== 'problem_mark' && x.action !== 'problem_unmark')) {
      const make = CHANGES[a.action];
      out.push({
        at: a.created_at, kinds: PLAN_ACTIONS.has(a.action) ? ['plan', 'change'] : ['change'], tone: 'you',
        title: make ? make(a.params || {}, who) : 'Changed a setting.',
        sub: 'By ' + (a.admin_email && a.admin_email === state.sessionEmail ? 'you' : adminLabel(a)),
      });
    }
  }
  if (P.messages.s === 'ok') {
    for (const m of P.messages.v) {
      const lapse = m.kind === 'lapse';
      const step = (at, title, sub) => { if (at) out.push({ at, kinds: ['message'], tone: '', title, sub: sub || '' }); };
      step(m.sent_at, lapse ? 'The subscription-ended notice went out' : 'You sent a message',
        (m.title ? '“' + m.title + '”, ' : '') + (m.push_sent_at ? 'in the app and on the lock screen' : 'in the app'));
      step(m.seen_at, lapse ? 'Saw the notice' : 'Saw your message');
      step(m.dismissed_at, lapse ? 'Closed the notice' : 'Closed your message');
      step(m.push_opened_at, 'Opened the app from your notification');
    }
  }
  // A restore is one line: the deal it puts back is not also "added".
  const restores = P.actions.s === 'ok' ? P.actions.v.filter((a) => a.action === 'restore_deal') : [];
  const restored = (r) => restores.some((a) => a.target_id === r.row_id && Math.abs(Date.parse(a.created_at) - Date.parse(r.changed_at)) < 120000);
  const added = new Map();
  for (const r of P.audit.rows) {
    const deal = r.table_name === 'deals';
    if (r.action === 'INSERT') {
      if (!deal || restored(r)) continue;
      const day = etDay(r.changed_at);
      const g = added.get(day) || { at: r.changed_at, n: 0 };
      g.n += 1;
      added.set(day, g);
    } else if (!deal) {
      if (r.action === 'UPDATE') out.push({ at: r.changed_at, kinds: ['deal'], tone: '', title: 'Changed settings', sub: '' });
    } else if (r.action === 'DELETE') {
      const owners = r.old_row && Array.isArray(r.old_row.owner_names) ? r.old_row.owner_names : [];
      out.push({ at: r.changed_at, kinds: ['deal'], tone: 'warn', title: 'Deleted a deal', sub: typeof owners[0] === 'string' ? owners[0] : '' });
    } else {
      out.push({ at: r.changed_at, kinds: ['deal'], tone: '', title: 'Edited a deal', sub: '', href: '#/deal/' + r.row_id });
    }
  }
  for (const g of added.values()) {
    out.push({ at: g.at, kinds: ['deal'], tone: 'good', title: 'Added ' + count(g.n, 'deal', 'deals'), sub: '' });
  }
  return out.filter((e) => e.at).sort((a, c) => c.at.localeCompare(a.at));
}

function evTime(iso, today) {
  const back = daysBack(iso, today);
  if (back <= 0) return ['Today', clockTime(iso)];
  if (back === 1) return ['Yesterday', clockTime(iso)];
  return [dayLong(iso).split(',')[0], dayShort(iso)];
}

function paintFeed(P, u) {
  const F = P.feed;
  for (const [id, chip] of P.ui.feedChips) { chip.classList.toggle('on', F.filter === id); chip.setAttribute('aria-pressed', String(F.filter === id)); }
  const list = P.ui.feedList;
  if (P.detail.s === 'loading' || P.plan.s === 'loading') { put(list, skeleton(), skeleton(220), skeleton()); return; }
  const events = feedEvents(P, u).filter((e) => F.filter === 'all' || e.kinds.includes(F.filter));
  const failed = [P.detail, P.plan, P.actions, P.messages].some((x) => x.s === 'err') || P.audit.s === 'err';
  const today = todayKey();
  const shown = events.slice(0, F.shown);
  const hidden = events.length - shown.length;
  const rows = shown.map((e) => {
    const [d1, d2] = evTime(e.at, today);
    return el('div', { class: 'rp-ev' }, el('time', {}, d1, el('br'), d2), el('i', { class: 'd ' + (e.tone || '') }),
      el('div', {}, b(''), e.sub ? el('span', { text: e.sub }) : null));
  });
  rows.forEach((row, i) => row.querySelector('b').append(shown[i].href ? el('a', { href: shown[i].href }, shown[i].title) : shown[i].title));
  const earlier = hidden > 0 || P.audit.next
    ? el('button', { class: 'rp-more', type: 'button', disabled: P.audit.busy, onclick: () => { if (hidden > 0) { F.shown += 20; repaint(P); } else loadAudit(P, true); } },
      hidden > 0 ? 'Show ' + Math.min(20, hidden) + ' earlier' : 'Show earlier', mark('down')) : null;
  put(list, rows.length || earlier ? rows : el('p', { class: 'rp-state rp-sub2', text: 'Nothing has happened here yet.' }), earlier,
    failed ? el('p', { class: 'rp-state rp-sub2' }, 'Some of this could not load. ', el('button', { class: 'rp-link', type: 'button', onclick: () => { reload(P, 'detail', 'plan', 'actions', 'messages'); loadAudit(P, false); } }, 'Try again')) : null);
}

// ---- note ----------------------------------------------------------------------
function buildNote(P) {
  const ta = el('textarea', { class: 'rp-note', rows: '3', placeholder: 'A private note about this rep', 'aria-label': 'Your note' });
  const save = el('button', { class: 'rp-btn pri sm', type: 'button', hidden: true }, 'Save note');
  const saved = el('span', { class: 'rp-saved', hidden: true }, mark('check'), 'Saved');
  const msg = el('p', { class: 'rp-msg', role: 'status' });
  P.ui.note = { ta, save, saved, msg };
  ta.addEventListener('input', () => { P.draft = ta.value; saved.hidden = true; msg.textContent = ''; repaint(P); });
  save.addEventListener('click', async () => {
    save.disabled = true;
    msg.className = 'rp-msg';
    msg.textContent = 'Saving…';
    try {
      await adminApi('set_user_note', { user_id: P.id, note: ta.value });
      P.detail.v.user.note = ta.value;
      patchRoster(P.id, { note: ta.value });
      P.draft = null;
      msg.textContent = '';
      saved.hidden = false;
      reload(P, 'actions');
    } catch (e) {
      if (e.handled) return;
      msg.className = 'rp-msg err';
      msg.textContent = refused(e);
    }
    save.disabled = false;
    repaint(P);
  });
  P.el.note = el('section', { class: 'rp-card rp-notec' }, head3('Your note', saved), ta, el('div', { class: 'rp-btns', style: 'margin-top:10px' }, save), msg);
}

function paintNote(P) {
  const { ta, save } = P.ui.note;
  const ready = P.detail.s === 'ok';
  const noteText = ready && typeof P.detail.v.user.note === 'string' ? P.detail.v.user.note : '';
  ta.disabled = !ready;
  if (P.draft === null && ta.value !== noteText) ta.value = noteText;
  save.hidden = !(ready && ta.value !== noteText);
}

// ---------------------------------------------------------------------------
// Changes in place
// ---------------------------------------------------------------------------
// One change is open at a time. It opens whole in the room between the bars: its top
// at the top when it is taller than that room.
function reveal(node) {
  requestAnimationFrame(() => {
    const bar = document.getElementById('tabbar');
    const top = document.getElementById('topbar');
    const shown = (n) => n && getComputedStyle(n).display !== 'none';
    const roof = shown(top) ? Math.max(0, top.getBoundingClientRect().bottom) + 8 : 8;
    const floor = (shown(bar) ? bar.getBoundingClientRect().top : window.innerHeight) - 8;
    const r = node.getBoundingClientRect();
    if (r.top < roof || r.height > floor - roof) window.scrollBy(0, r.top - roof);
    else if (r.bottom > floor) window.scrollBy(0, r.bottom - floor);
  });
}
function show(P, key, build) {
  const node = P.open.get(key) || build();
  P.open.clear();
  P.open.set(key, node);
  repaint(P);
  reveal(node);
}
function toggle(P, key, build) {
  if (P.open.has(key)) { P.open.delete(key); repaint(P); } else show(P, key, build);
}
const closeOut = (P, key) => { P.open.delete(key); repaint(P); };

// What a refused change says: the network line as it is, else the panel's own line, else this.
const refused = (e, own) => 'Nothing changed. ' + (e.code === 'network' ? e.message : own || 'Try again.');

const field = (label, input) => el('div', { class: 'rp-field' }, el('label', {}, label, input));

// outPanel: asks once, shows what will change (will(): lines), then says what
// happened. run() returns the sentence that says so (or a list of lines for findings).
// A failure keeps what was typed.
function outPanel(P, key, cfg) {
  const will = el('ul', { class: 'rp-will' });
  const msg = el('p', { class: 'rp-msg', role: 'status' });
  const go = el('button', { class: 'rp-btn sm ' + (cfg.danger ? 'bad' : 'pri'), type: 'button' });
  const cancel = el('button', { class: 'rp-btn sm', type: 'button', onclick: () => closeOut(P, key) }, 'Cancel');
  const extra = (cfg.also || []).map((x) => el('button', { class: 'rp-btn sm quiet', type: 'button', onclick: () => perform(x.run) }, x.label));
  const node = el('div', { class: 'rp-open' });
  // the answer sits above the buttons, beside what he tapped
  const body = [el('p', { class: 'rp-ask', text: cfg.ask }), will, ...(cfg.fields || []), msg, el('div', { class: 'rp-btns' }, go, ...extra, cancel)];
  node.append(...body);
  const sync = () => {
    put(will, ...(cfg.will ? cfg.will() : []).map((t) => el('li', { text: t })));
    const label = typeof cfg.confirm === 'function' ? cfg.confirm() : cfg.confirm;
    if (go.textContent !== label) go.textContent = label;
    go.disabled = cfg.valid ? !cfg.valid() : false;
  };
  async function perform(run) {
    node.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    msg.className = 'rp-msg';
    msg.textContent = 'Working…';
    reveal(node);
    try {
      const text = await run();
      // a list of findings is plain text: no tick for something that is not all clear
      node.replaceChildren(Array.isArray(text) ? el('ul', { class: 'rp-checks' }, text.map((t) => el('li', { text: t })))
        : el('div', { class: 'rp-done' }, mark('check'), el('span', { text })),
        el('div', { class: 'rp-btns' }, el('button', { class: 'rp-btn sm', type: 'button', onclick: () => { closeOut(P, key); if (cfg.afterClose) cfg.afterClose(); } }, 'Close')));
      reveal(node);
      if (cfg.after) cfg.after();
    } catch (e) {
      if (e.handled) return;
      node.querySelectorAll('button').forEach((x) => { x.disabled = false; });
      sync();
      msg.className = 'rp-msg err';
      msg.textContent = refused(e, cfg.errorWords && cfg.errorWords(e));
      reveal(node);
    }
  }
  go.addEventListener('click', () => perform(cfg.run));
  for (const f of cfg.fields || []) f.addEventListener('input', sync);
  for (const f of cfg.fields || []) f.addEventListener('change', sync);
  sync();
  return node;
}

// After a change: the plan, the detail and the list of changes are read again.
const afterChange = (P) => () => reload(P, 'detail', 'plan', 'actions');

function compPanel(P, u) {
  const who = firstOf(u) || 'This rep';
  const comped = isComped(P);
  const why = el('input', { type: 'text', autocomplete: 'off' });
  if (comped) {
    return outPanel(P, 'comp', {
      ask: 'End ' + poss(who) + ' comp?', confirm: 'End the comp',
      will: () => [who + ' needs a subscription or free scans again.'],
      run: async () => {
        await adminApi('set_entitlement', { user_id: P.id, plan: 'standard' });
        patchRoster(P.id, { plan: 'standard' });
        return 'Ended the comp for ' + who + '.';
      },
      after: afterChange(P),
    });
  }
  // a paying rep's subscription keeps renewing: the comp does not touch the store
  const ent = P.plan.s === 'ok' ? P.plan.v.entitlement || {} : {};
  const store = ent.store && ent.store !== 'PROMOTIONAL' ? storeName(ent.store).replace(/^The /, '') + ' ' : '';
  const renews = kindOf(u) === 'pro' && ent.will_renew !== false;
  return outPanel(P, 'comp', {
    ask: 'Comp ' + who + '?', confirm: 'Comp ' + who, fields: [field('Why (optional)', why)],
    will: () => [who + ' gets full access with no subscription.']
      .concat(renews ? [poss(who) + ' ' + store + 'subscription is not cancelled. It keeps renewing until ' + who + ' cancels it.'] : [], 'You can end the comp at any time.'),
    run: async () => {
      const params = { user_id: P.id, plan: 'comped' };
      if (why.value.trim()) params.note = why.value.trim();
      await adminApi('set_entitlement', params);
      patchRoster(P.id, { plan: 'comped' });
      return 'Comped ' + who + '.';
    },
    after: afterChange(P),
  });
}

function storePanel(P, u) {
  const who = firstOf(u) || 'This rep';
  return outPanel(P, 'store', {
    ask: 'Check ' + poss(who) + ' subscription with the store?', confirm: 'Check with the store',
    will: () => ['Reads the subscription from RevenueCat and fixes anything the server has wrong.', 'It never changes comped status or the free scans.'],
    run: async () => {
      const r = await adminApi('refresh_from_rc', { user_id: P.id });
      if (!r || r.found === false) return 'No RevenueCat customer found.';
      if (!Array.isArray(r.changed) || !r.changed.length) return 'Already up to date.';
      return 'Updated: ' + [...new Set(r.changed.map((c) => RC_FIELD_WORDS[c.field] || 'other detail'))].join(', ') + '.';
    },
    errorWords: (e) => (e.code === 'refresh_too_soon' ? 'Please wait a few seconds, then try again.'
      : e.code === 'rc_not_configured' ? 'RevenueCat refresh is not set up yet: the server has no RevenueCat API key.' : null),
    after: afterChange(P),
  });
}

function freePanel(P, u, p) {
  const who = firstOf(u) || 'This rep';
  const fs = p.free_scans || {};
  const input = el('input', { type: 'number', min: '0', max: '10000', step: '1', placeholder: 'none', inputmode: 'numeric' });
  if (fs.override != null) input.value = String(fs.override);
  const parsed = () => { const raw = input.value.trim(); const n = Number(raw); return raw !== '' && Number.isInteger(n) && n >= 0 && n <= 10000 ? n : null; };
  const set = async (value) => {
    await adminApi('set_free_scan_override', { user_id: P.id, override: value });
    patchRoster(P.id, { free_scans: Object.assign({}, u.free_scans, { override: value }) });
    return value == null ? 'Set ' + who + ' back to the usual free scans.' : 'Set the free scans for ' + who + ' to ' + intFmt(value) + '.';
  };
  return outPanel(P, 'free', {
    ask: 'Change ' + poss(who) + ' free scans?', fields: [field('Free scans in total', input)],
    confirm: () => (parsed() == null ? 'Set the free scans' : 'Set to ' + intFmt(parsed())),
    valid: () => parsed() != null,
    will: () => [parsed() == null ? 'Enter a whole number from 0 to 10,000.'
      : who + ' may use ' + intFmt(parsed()) + ' free scans in total. ' + intFmt(fs.used) + ' used so far.',
    'Comped and paying reps are never limited.'],
    also: fs.override != null ? [{ label: 'Use the usual free scans', run: () => set(null) }] : [],
    run: () => set(parsed()),
    after: afterChange(P),
  });
}

function capPanel(P, u) {
  const who = firstOf(u) || 'This rep';
  const def = C.config ? C.config.default_daily_scan_cap : undefined;
  const cur = u.daily_cap;
  const input = el('input', { type: 'number', min: '0', step: '1', placeholder: def != null ? String(def) : 'limit', inputmode: 'numeric' });
  if (cur != null) input.value = String(cur);
  const why = el('input', { type: 'text', autocomplete: 'off' });
  const parsed = () => { const raw = input.value.trim(); const n = Number(raw); return raw !== '' && Number.isInteger(n) && n >= 0 ? n : null; };
  const apply = async (value, note) => {
    const params = { user_id: P.id, daily_cap: value };
    if (note) params.note = note;
    await adminApi('set_scan_cap', params);
    patchRoster(P.id, { daily_cap: value });
    P.detail.v.user.daily_cap = value;
    return value === 0 ? 'Paused scanning for ' + who + '. The limit is 0.' : value == null ? 'Set ' + who + ' back to the usual daily scan limit.' : 'Set ' + poss(who) + ' daily scan limit to ' + intFmt(value) + '.';
  };
  const label = (v) => (v == null ? 'the usual ' + (def != null ? intFmt(def) : 'limit') : intFmt(v));
  return outPanel(P, 'cap', {
    ask: 'Change ' + poss(who) + ' daily scan limit?', fields: [field('Daily limit', input), field('Why (optional)', why)],
    confirm: () => (parsed() == null ? 'Save the limit' : 'Set to ' + intFmt(parsed())),
    valid: () => parsed() != null,
    will: () => [parsed() == null ? 'Enter a whole number, or use the usual limit.' : 'The limit changes from ' + label(cur) + ' to ' + intFmt(parsed()) + '.',
      'It counts scans in any 24 hours. Scans stop at the limit and the rep keeps their data.'],
    also: [].concat(cur != null ? [{ label: 'Use the usual ' + (def != null ? intFmt(def) : 'limit'), run: () => apply(null) }] : [],
      cur === 0 ? [] : [{ label: 'Pause scanning', run: () => apply(0, 'paused via panel') }]),
    run: () => apply(parsed(), why.value.trim()),
    after: afterChange(P),
  });
}

function restorePanel(P, d, key) {
  const who = firstOf(userOf(P) || {}) || 'this rep';
  return outPanel(P, key, {
    ask: 'Restore ' + (d.owner_name || 'this deal') + '?', confirm: 'Restore the deal',
    will: () => ['The deal comes back exactly as it was when deleted.', 'A deleted photo does not come back. The record does.', 'The restore is recorded in the deal’s history. Deleted by ' + who + ' on ' + dayShort(d.changed_at) + '.'],
    run: async () => {
      const r = await adminApi('restore_deal', { deal_id: d.row_id });
      return r && r.image_missing ? 'Restored. The record is back, but its photo was removed at deletion and does not come back.' : 'Restored.';
    },
    errorWords: (e) => (e.code === 'no_snapshot' ? 'This deal cannot be restored. Nothing was saved when it was deleted.'
      : e.code === 'already_exists' ? 'A deal with this id already exists. It was likely already restored.' : null),
    // the row stays until Close, so the answer stays readable
    after: () => { reload(P, 'counts', 'detail', 'actions'); loadAudit(P, false); },
    afterClose: () => loadDeals(P, false),
  });
}

// ---- account ---------------------------------------------------------------------
const EMAIL_HELP = ' Tell the rep: sign-in screen → “Have a code from support?” → enter their email and the 6-digit code, choose ';
const CODE_NOTE = ' Codes are single-use, expire, and are replaced by any newer send, including the rep tapping resend.';

function emailPanel(P, u, key, action, ask, label, choose) {
  return outPanel(P, key, {
    ask, confirm: label, will: () => ['Emails a fresh 6-digit code to ' + u.email + '.', 'A code sent before stops working.'],
    run: async () => { await adminApi(action, { email: u.email }); return 'Code sent.' + EMAIL_HELP + choose + '.' + CODE_NOTE; },
  });
}

function profilePanel(P, u) {
  const loaded = { first_name: u.first_name || null, last_name: u.last_name || null, department: u.department || null };
  const first = el('input', { type: 'text', maxlength: '60', autocomplete: 'off', value: u.first_name || '' });
  const last = el('input', { type: 'text', maxlength: '60', autocomplete: 'off', value: u.last_name || '' });
  const dept = el('select', {});
  if (!loaded.department) dept.append(el('option', { value: '', text: '' }));
  for (const it of departments()) dept.append(el('option', { value: it.id, text: it.label }));
  if (loaded.department && !departments().some((it) => it.id === loaded.department)) dept.append(el('option', { value: loaded.department, text: loaded.department }));
  dept.value = loaded.department || '';
  const changes = () => {
    const out = [];
    if (first.value.trim() !== (loaded.first_name || '')) out.push('First name changes from ' + (loaded.first_name || 'blank') + ' to ' + first.value.trim() + '.');
    if (last.value.trim() !== (loaded.last_name || '')) out.push('Last name changes from ' + (loaded.last_name || 'blank') + ' to ' + last.value.trim() + '.');
    if (dept.value && dept.value !== (loaded.department || '')) out.push('Department changes to ' + deptLabel(dept.value) + '. Rates stay as they are.');
    return out;
  };
  // a name that had a value cannot be emptied
  const emptied = () => (loaded.first_name && !first.value.trim()) || (loaded.last_name && !last.value.trim());
  return outPanel(P, 'profile', {
    ask: 'Edit the name or department?', confirm: 'Save the profile',
    fields: [el('div', { class: 'rp-two' }, field('First name', first), field('Last name', last)), field('Department', dept)],
    valid: () => changes().length > 0 && !emptied(),
    will: () => (emptied() ? ['A name cannot be left empty.'] : changes().length ? changes() : ['Nothing is different yet.']),
    run: async () => {
      const send = { user_id: P.id, expected: {} };
      if (first.value.trim() !== (loaded.first_name || '')) { send.first_name = first.value.trim(); send.expected.first_name = loaded.first_name; }
      if (last.value.trim() !== (loaded.last_name || '')) { send.last_name = last.value.trim(); send.expected.last_name = loaded.last_name; }
      if (dept.value && dept.value !== (loaded.department || '')) { send.department = dept.value; send.expected.department = loaded.department; }
      const r = await adminApi('set_user_profile', send);
      const pr = (r && r.profile) || {};
      const patch = { first_name: pr.first_name || null, last_name: pr.last_name || null, department: pr.department || null };
      patchRoster(P.id, patch);
      Object.assign(P.detail.v.user, patch);
      return 'Saved the profile for ' + (nameOf(pr) || u.email) + '.';
    },
    errorWords: (e) => (e.code === 'stale' ? 'This rep changed their profile since it loaded. Reloaded, so check it and try again.' : null),
    after: () => reload(P, 'detail', 'actions'),
  });
}

function exportPanel(P, u) {
  const who = firstOf(u) || 'this rep';
  const stub = (u.email || P.id).replace(/[^a-z0-9.@-]+/gi, '_') + '-' + new Date().toISOString().slice(0, 10);
  const get = async (kind) => {
    const r = await adminApi('export_user', { user_id: P.id });
    if (kind === 'json') downloadBlob('dealtracker-' + stub + '.json', 'application/json', JSON.stringify(r, null, 2));
    else downloadBlob('deals-' + stub + '.csv', 'text/csv', toCSV(r.deals || []));
    reload(P, 'actions');
    return 'Downloaded. ' + count((r.deals || []).length, 'deal', 'deals') + '.';
  };
  return outPanel(P, 'export', {
    ask: 'Download ' + poss(who) + ' data?', confirm: 'Everything (JSON)',
    will: () => ['A file with every deal, setting and plan detail stored for ' + who + '.', 'The export is recorded in your changes.'],
    also: [{ label: 'Deals (CSV)', run: () => get('csv') }],
    run: () => get('json'),
  });
}

function checkPanel(P, u) {
  const who = firstOf(u) || 'this rep';
  return outPanel(P, 'check', {
    ask: 'Check ' + poss(who) + ' deals?', confirm: 'Run the checks',
    will: () => ['Looks for deals with missing or odd values. Nothing is changed.'],
    run: async () => {
      const r = await adminApi('integrity_check', { user_id: P.id });
      const bad = (r.checks || []).filter((c) => c.count > 0 && c.id !== 'source_distribution');
      if (!bad.length) return 'All checks passed. Nothing looks wrong.';
      return bad.map((c) => c.title + ': ' + intFmt(c.count) + '. ' + c.plain_english);
    },
  });
}

function blockPanel(P, u) {
  const who = firstOf(u) || 'this rep';
  const blocking = !u.banned;
  return outPanel(P, 'block', {
    ask: blocking ? 'Block ' + (nameOf(u) || u.email || 'this account') + '?' : 'Let ' + (nameOf(u) || u.email || 'this account') + ' back in?',
    confirm: blocking ? 'Block this account' : 'Let this account back in', danger: blocking,
    will: () => (blocking
      ? ['Sign-in stops for ' + who + '. The data stays as it is.', 'A session already open can last up to about an hour.']
      : [who + ' can sign in again at once.']),
    run: async () => {
      await adminApi(blocking ? 'ban_user' : 'unban_user', { user_id: P.id });
      patchRoster(P.id, { banned: blocking });
      P.detail.v.user.banned = blocking;
      return blocking ? 'Blocked ' + who + '. A session already open may last up to about an hour.' : 'Let ' + who + ' back in.';
    },
    after: afterChange(P),
  });
}

function deletePanel(P, u) {
  const typed = el('input', { type: 'email', autocomplete: 'off', spellcheck: 'false' });
  return outPanel(P, 'delete', {
    ask: 'Delete ' + (nameOf(u) || u.email || 'this account') + '?', confirm: 'Delete the account for good', danger: true,
    fields: [field('Type the email exactly to confirm', typed)],
    valid: () => typed.value === u.email,
    will: () => ['Permanently deletes the account, all ' + intFmt(num(u.deal_count)) + ' deals, scanned images, settings and the history.', 'It cannot be undone.'],
    run: async () => {
      const r = await adminApi('delete_user', { user_id: P.id, confirm_email: typed.value });
      C.users = (C.users || []).filter((x) => x.user_id !== P.id);
      P.gone = { name: nameOf(u), email: u.email, counts: (r && r.deleted) || {} };
      paintList();
      repaint(P);
      return 'Deleted.';
    },
    errorWords: (e) => (e.code === 'cannot_delete_admin' ? 'Admin accounts cannot be deleted.' : null),
  });
}

function paintAccount(P, u) {
  const card = P.el.account;
  const who = firstOf(u) || 'this rep';
  const item = (key, label, build, opts = {}) => el('div', { class: 'rp-item' },
    el('button', { class: 'rp-actbtn' + (opts.danger ? ' danger' : ''), type: 'button', disabled: !!opts.disabled, 'aria-expanded': String(P.open.has(key)), onclick: () => toggle(P, key, build) },
      label, icon('right', true)),
    P.open.get(key) || null);
  const ready = P.detail.s === 'ok';
  put(card, el('h3', { text: 'Account' }));
  if (P.detail.s === 'loading') { add(card, cardWait()); return; }
  if (P.detail.s === 'err') { add(card, cardFailed(P, 'detail')); return; }
  add(card, el('div', { class: 'rp-acts' },
    item('profile', 'Edit the name or department', () => profilePanel(P, u), { disabled: !ready }),
    item('reset', 'Send a password reset', () => emailPanel(P, u, 'reset', 'send_password_reset', 'Send ' + who + ' a password reset?', 'Send the reset', '“Password reset”')),
    item('confirm', 'Resend the confirmation email', () => emailPanel(P, u, 'confirm', 'resend_confirmation', 'Send ' + who + ' the confirmation email again?', 'Send the email', '“New account”')),
    item('export', 'Export ' + poss(who) + ' data', () => exportPanel(P, u)),
    item('check', 'Check the deals for problems', () => checkPanel(P, u)),
    item('block', u.banned ? 'Let this account back in' : 'Block this account', () => blockPanel(P, u), { danger: !u.banned, disabled: !!u.is_admin }),
    item('delete', 'Delete this account', () => deletePanel(P, u), { danger: true, disabled: !!u.is_admin })),
  u.is_admin ? el('p', { class: 'rp-fine', text: 'Admin accounts cannot be blocked or deleted.' }) : null);
}

// "Priya Dunmore (rep04@r22.test) is gone for good, with 2 deals, 9 scans and 2 photos."
const GONE_COUNTS = [['deals', 'deal', 'deals'], ['scan_events', 'scan', 'scans'], ['storage_objects', 'photo', 'photos']];
function goneWords(P) {
  const parts = GONE_COUNTS.filter(([k]) => P.gone.counts[k] != null).map(([k, one, many]) => count(num(P.gone.counts[k]), one, many));
  const who = P.gone.name ? P.gone.name + ' (' + P.gone.email + ')' : P.gone.email || 'The account';
  return who + ' is gone for good' + (parts.length ? ', with ' + parts.slice(0, -1).join(', ') + (parts.length > 1 ? ' and ' : '') + parts[parts.length - 1] : '') + '.';
}

function paintGone(P) {
  put(P.el.head, el('section', { class: 'rp-card rp-gone' },
    el('h3', { text: 'Account deleted' }),
    el('p', { text: goneWords(P) }),
    el('a', { class: 'rp-btn sm', href: '#/users' }, 'Back to reps')));
  P.root.classList.add('rp-down');
  put(P.el.need);
  put(P.el.lead);
}

// ---- where he came from ----------------------------------------------------------
// Back names the page he came from and returns him to the same place on it.
const PLACES = {
  today: 'Today', users: 'Reps', problems: 'Problems', messages: 'Messages', stats: 'Trends',
  updates: 'Updates', tools: 'Tools', log: 'Log', settings: 'Settings', more: 'More',
};
let from = { href: '#/users', label: 'Reps' };
let seen = location.hash; // the hash as of the last move; Back is asked for while a move is still being drawn
let lastY = 0;
let leftY = 0;
const placeOf = (hash) => hash.replace(/^#\/?/, '').split('/')[0];

function settleScroll(y) {
  const go = () => { if (Math.abs(window.scrollY - y) > 2 && document.documentElement.scrollHeight >= y + window.innerHeight) window.scrollTo(0, y); };
  requestAnimationFrame(go);
  setTimeout(go, 200);
  setTimeout(go, 600);
}

function advance() {
  const old = seen;
  seen = location.hash;
  if (old === seen) return;
  const was = placeOf(old);
  // Back is set when he arrives at a rep going forward; the browser's Back or Forward never changes it
  const travelled = history.state && history.state.dtMoved;
  if (!travelled) history.replaceState(Object.assign({}, history.state, { dtMoved: true }), '');
  if (placeOf(seen) === 'user') {
    // arriving from another place; a rep's own deal or message does not change where he came from
    if (!travelled && was !== 'user' && was !== 'deal' && !old.includes(seen.split('/')[2])) {
      const known = Object.hasOwn(PLACES, was);
      // Problems keeps his period, open cards and place under its own "keep" route
      from = known ? { href: was === 'problems' ? '#/problems/keep' : old, label: PLACES[was] } : { href: '#/today', label: 'Today' };
      leftY = lastY;
    }
  } else if (was === 'user' && seen === from.href && placeOf(seen) !== 'problems') {
    settleScroll(leftY);
  }
}

const backTo = () => { advance(); return from; };
window.addEventListener('scroll', () => { if (state.route.name !== 'user') lastY = window.scrollY; }, { passive: true });
window.addEventListener('hashchange', advance);

// ---- the screen -----------------------------------------------------------------
function pageFor(id) {
  let P = pages.get(id);
  if (!P) { P = makePage(id); pages.set(id, P); }
  return P;
}

function scrollToTab(P) {
  const tab = P.tab;
  const target = tab === 'deals' || tab === 'deleted' ? P.el.deals : tab === 'activity' ? P.el.feed : null;
  if (!target || P.detail.s === 'loading') return;
  P.tab = null;
  requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
}

function viewUser(route) {
  const P = pageFor(route.args[0]);
  paintPage(P);
  return P.root;
}

// A change left open does not wait for him when he comes back.
const closeOuts = (except) => pages.forEach((P, id) => { if (id !== except) P.open.clear(); });

function onUser(route) {
  const P = pageFor(route.args[0]);
  closeOuts(P.id);
  const tab = route.args[1];
  P.tab = ['deals', 'activity', 'deleted'].includes(tab) ? tab : null;
  if (tab === 'deleted' && P.deals.filter !== 'deleted') { P.deals.filter = 'deleted'; P.deals.rows = null; }
  loadDepartments();
  if (!C.users) loadRoster();
  loadPage(P);
}

window.DT.screens.users = { nav: 'reps', view: viewUsers, onRoute: onUsers };
window.DT.screens.user = { nav: 'reps', back: backTo, view: viewUser, onRoute: onUser, leave: () => closeOuts() };
})();

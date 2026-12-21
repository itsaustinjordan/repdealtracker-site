/* Deal Tracker Admin v3 - both logs. The Activity log is what every rep did,
   from what is already recorded (admin-api 'activity'); the Admin log is every
   change made through this panel. This file is the one place that writes a
   line's sentence and says what it opens: both logs, a rep's page and Today
   use it, so the same thing reads the same everywhere. A line about something
   that is gone is plain text, never a dead link. Loaded after shell.js, before
   today.js. Days are Eastern time, his day. */
(() => {
'use strict';
const { state, adminApi, el, intFmt, truncate, icon, ET, dollars, ensureUsers, rosterNames, inSentence, nav, render } = window.DT;
const C = state.cache;

const PAGE = 50;
const FRESH = 60 * 1000;
const DAY = 86400000;

// ---------------------------------------------------------------------------
// Small pure helpers (day words copied from today.js)
// ---------------------------------------------------------------------------
const plural = (n, one, many) => (n === 1 ? one : many);
const count = (n, one, many) => intFmt(n) + ' ' + plural(n, one, many);
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
const todayKey = () => etDay(new Date().toISOString());
const dayMinus = (key, n) => new Date(Date.parse(key) - n * DAY).toISOString().slice(0, 10);
const daysBack = (iso) => Math.round((Date.parse(todayKey()) - Date.parse(etDay(iso))) / DAY);
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' })
  .replace(' AM', ' am').replace(' PM', ' pm');
const yearOf = (iso) => (etDay(iso).slice(0, 4) === todayKey().slice(0, 4) ? {} : { year: 'numeric' });
const dayShort = (iso) => new Date(iso).toLocaleDateString('en-US', Object.assign({ timeZone: ET, month: 'short', day: 'numeric' }, yearOf(iso)));
// "Today", "Yesterday", then "Tuesday, Dec 15" (and the year when it is not this one).
function dayWords(iso) {
  const back = daysBack(iso);
  if (back === 0) return 'Today';
  return back === 1 ? 'Yesterday' : new Date(iso).toLocaleDateString('en-US', Object.assign({ timeZone: ET, weekday: 'long', month: 'short', day: 'numeric' }, yearOf(iso)));
}
const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const andWords = (list) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);
// The parts of a line's second row, each ending as a sentence but the last.
const sentences = (...parts) => parts.filter(Boolean).join('. ');

// "Changed volume and down payment", from a deal's column names.
function fieldWords(cols) {
  const names = (Array.isArray(cols) ? cols : []).map((c) => lowerFirst(window.DT.dealLabel(c)));
  if (!names.length) return '';
  return 'Changed ' + andWords(names.length > 3 ? names.slice(0, 2).concat(names.length - 2 + ' more') : names);
}

// ---------------------------------------------------------------------------
// A change made in the panel: one plain sentence per kind. A kind not listed
// reads "Changed a setting", never its raw name. Steps (STEPS) are left out
// before this runs.
// ---------------------------------------------------------------------------
const SETTING_WORDS = { min_build: 'the update wall', whats_new: 'the what’s new note', broadcast: 'the banner', departments: 'the department rates' };
// Steps on the way to a change, not changes: left out of the Admin log and Today.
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
  manual_deal_fix_sql: (p, who) => 'Fixed a deal for ' + who + '.',
  restore_deal: (p, who) => 'Restored a deal for ' + who + '.',
  replay_extraction: (p, who) => 'Read a scan again for ' + who + '.',
  add_admin: (p, who) => 'Made ' + who + ' an admin.',
  remove_admin: (p, who) => 'Removed ' + who + ' as an admin.',
  mark_demo_account: () => 'Marked the demo account.',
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
  const who = inSentence(names.get(a.target_user_id)) || a.target_email || 'a rep';
  const title = titles.get(a.target_id) ? '“' + truncate(titles.get(a.target_id), 40) + '”' : 'a message';
  const make = CHANGES[a.action];
  return (make ? make(a.params || {}, who, a, title) : 'Changed a setting.').replace(/\.$/, '');
}

// Where on a rep's page each change to the account shows.
const REP_PLACE = {
  set_entitlement: 'plan', set_free_scan_override: 'plan', rc_refresh: 'plan', manual_entitlement_reset: 'plan',
  set_scan_cap: 'scanning', set_user_note: 'note', set_user_profile: 'account', ban_user: 'account', unban_user: 'account',
  resend_confirmation: 'account', send_password_reset: 'account', export_user: 'account', mark_demo_account: 'overview',
};
// Changes that are not about one rep, deal, message or import.
const PLACE = {
  set_config: '#/settings', add_admin: '#/settings', remove_admin: '#/settings',
  prune_table: '#/tools/data', delete_orphans: '#/tools/storage', problem_mark: '#/problems/see/30', problem_unmark: '#/problems/see/30',
};
// What a panel change opens, or null when that is gone (the server says what is still there).
function changeHref(a) {
  if (a.action === 'set_client_config') return ['whats_new', 'broadcast'].includes(a.target_id) ? '#/messages' : '#/settings';
  if (Object.hasOwn(PLACE, a.action)) return PLACE[a.action];
  if (Object.hasOwn(REP_PLACE, a.action)) return a.rep_there ? '#/user/' + a.target_user_id + '/' + REP_PLACE[a.action] : null;
  if (!a.target_there) return null;
  if (/^message_/.test(a.action)) return '#/messages/' + a.target_id;
  if (/_import_job$/.test(a.action)) return '#/tools/import/' + a.target_id;
  return '#/deal/' + a.target_id + (a.action === 'replay_extraction' ? '' : '/changed');
}

// Who made it: "By you", else the admin's name from the roster, else the email.
function byWords(a) {
  if (a.admin_email && a.admin_email === state.sessionEmail) return 'By you';
  return 'By ' + ((rosterNames() || new Map()).get(a.admin_user_id) || a.admin_email || 'an admin') + (a.admin_deleted ? ' (account deleted)' : '');
}

// The second row of a change: who made it, and why it opens nothing when what it changed is gone.
const GOES = /_deal$|^manual_deal|^message_|_import_job$|^replay_/;
const madeBy = (a) => sentences(byWords(a), !a.target_there && a.target_id && GOES.test(a.action) ? 'No longer there' : '');

// ---------------------------------------------------------------------------
// One line of the Activity log: { title, sub, tone, href }
// ---------------------------------------------------------------------------
const PLAN_WORDS = {
  INITIAL_PURCHASE: 'Subscribed', RENEWAL: 'Subscription renewed', CANCELLATION: 'Turned off auto-renew',
  UNCANCELLATION: 'Turned auto-renew back on', NON_RENEWING_PURCHASE: 'One-time purchase', EXPIRATION: 'Subscription ended',
  BILLING_ISSUE: 'Billing issue', PRODUCT_CHANGE: 'Changed plan', TRANSFER: 'Moved between accounts', SUBSCRIPTION_PAUSED: 'Paused',
  SUBSCRIPTION_EXTENDED: 'Extended', TEMPORARY_ENTITLEMENT_GRANT: 'Temporary access', REFUND_REVERSED: 'Refund reversed',
};
const RATE_WORDS = { rate_new: 'New Owner', rate_upgrade: 'Upgrade', rate_voa: 'VOA', rate_pender: 'Pender' };

// A failure opens the same cause in Problems, which goes back 30 days; an older one is plain text.
function problemHref(title, at) {
  if (!title) return null;
  const age = Date.now() - Date.parse(at);
  const span = daysBack(at) === 0 ? 'today' : age < 7 * DAY - 60000 ? '7' : age < 30 * DAY - 60000 ? '30' : null;
  return span && '#/problems/see/' + span + '/' + encodeURIComponent(title);
}

const LINES = {
  scan(l, f, rep) {
    const href = f.deal ? (f.deals > 1 ? rep + '/deals' : '#/deal/' + f.deal) : null;
    if (l.outcome === 'worked') return { title: 'Made ' + count(f.ok, 'scan', 'scans'), sub: f.pages === 1 ? 'It was read' : 'All ' + f.pages + ' were read', href };
    if (l.outcome === 'partly') {
      return { title: 'Made ' + count(f.ok, 'scan', 'scans'), sub: intFmt(f.pages - f.ok) + ' more could not be read', tone: 'warn', href: href || problemHref(l.problem, l.at) };
    }
    if (l.outcome === 'blocked') return { title: 'A scan was stopped', sub: l.problem, tone: 'warn', href: problemHref(l.problem, l.at) };
    if (l.outcome === 'failed') return { title: l.problem, sub: 'Tried ' + count(f.pages, 'scan', 'scans') + (f.pages > 1 ? ' at once' : ''), tone: 'bad', href: problemHref(l.problem, l.at) };
    return { title: 'A scan did not finish', tone: 'warn' };
  },
  deal_added(l, f, rep) {
    if (l.what === 'imported') return { title: 'An import added ' + count(l.n, 'deal', 'deals'), href: rep + '/deals' };
    return { title: l.what === 'typed' ? 'Typed a deal' : 'Saved a deal from a scan', sub: sentences(f.owner, f.deal_there ? '' : 'No longer there'), href: f.deal_there ? '#/deal/' + f.deal : null };
  },
  deal_edited(l, f, rep) {
    const href = f.deal_there ? '#/deal/' + f.deal + '/changed' : null;
    if (l.what === 'reworked') return { title: 'Commission worked out again on ' + count(l.n, 'deal', 'deals'), sub: 'After a rate change', href: l.n > 1 ? rep + '/deals' : href };
    return { title: 'Edited a deal', sub: sentences(f.owner, fieldWords(f.fields), href ? '' : 'No longer there'), href };
  },
  deal_deleted(l, f, rep) {
    const href = f.deal_there ? '#/deal/' + f.deal : null;
    if (l.what === 'restored') return { title: 'Restored a deal', sub: sentences(f.owner, 'From the panel'), href };
    return { title: l.n > 1 ? 'Deleted ' + intFmt(l.n) + ' deals' : 'Deleted a deal', sub: l.n > 1 ? '' : f.owner, href: f.still_deleted ? rep + '/deleted' : href };
  },
  rates(l, f, rep) {
    const names = (f.fields || []).map((k) => RATE_WORDS[k]).filter(Boolean);
    return { title: names.length === 1 ? 'Changed the ' + names[0] + ' rate' : 'Changed commission rates', sub: names.length > 1 ? andWords(names) : '', href: rep };
  },
  account: (l, f, rep) => ({ title: l.what === 'set_up' ? 'Finished setup' : 'Signed up', href: rep }),
  plan(l, f, rep) {
    return {
      title: PLAN_WORDS[l.what] || 'Another subscription event',
      sub: sentences(f.sandbox ? 'Test purchase' : '', f.applied ? '' : 'Did not change the plan'),
      tone: l.what === 'BILLING_ISSUE' ? 'bad' : l.what === 'EXPIRATION' ? 'warn' : '', href: rep + '/plan',
    };
  },
  message(l, f) {
    const lapse = f.message_kind === 'lapse';
    const name = '“' + truncate(f.title || (f.message_kind === 'whats_new' ? 'What’s new' : 'No title'), 60) + '”';
    const title = l.what === 'sent' ? (lapse ? 'The subscription-ended notice went out' : 'You sent a message')
      : l.what === 'push_opened' ? 'Opened the app from your notification'
        : l.what === 'tapped' ? 'Tapped the button in your message'
          : (l.what === 'seen' ? 'Saw ' : 'Closed ') + (lapse ? 'the notice' : 'your message');
    const how = l.what !== 'sent' ? '' : f.in_app === false ? 'On the lock screen' : f.pushed ? 'In the app and on the lock screen' : 'In the app';
    return { title, sub: sentences(name, how), href: '#/messages/' + f.message };
  },
  error: (l, f) => ({ title: l.problem, sub: 'In the app' + (f.app_version ? ', version ' + f.app_version : ''), tone: 'bad', href: problemHref(l.problem, l.at) }),
  open: (l, f, rep) => ({ title: 'Opened the app', sub: 'First open of the day', href: rep }),
};

function lineOf(l) {
  if (l.change) {
    const title = changeSentence(l.change, new Map([[l.user_id, l.rep]]), new Map());
    const p = l.change.params || {};
    return { title, sub: sentences(l.change.action === 'update_deal' ? fieldWords(p.fields_changed) : '', madeBy(l.change)), href: changeHref(l.change) };
  }
  return LINES[l.kind](l, l.facts, '#/user/' + l.user_id);
}

// ---------------------------------------------------------------------------
// Rows: the same row on both logs and a rep's page. `who` names the rep on it;
// `day` leaves the day to the heading above it.
// ---------------------------------------------------------------------------
function rowNode(x, at, who, day) {
  // On the rep's own page a line about the rep alone has nowhere further to go.
  const href = x.href && x.href !== '#/user/' + state.route.args[0] ? x.href : null;
  const row = el(href ? 'a' : 'div', { class: 'ac-row', href },
    el('i', { class: 'ac-bar ' + (x.tone || '') }),
    el('div', { class: 'ac-tx' },
      el('div', { class: 'ac-t', text: x.title }),
      who || x.sub ? el('div', { class: 'ac-s' }, who ? el('b', { text: who }) : null, who && x.sub ? '. ' : null, x.sub) : null),
    el('time', { datetime: at }, day ? null : el('span', { text: daysBack(at) < 2 ? dayWords(at) : dayShort(at) }), el('span', { text: clockTime(at) })),
    href ? icon('right', true) : el('span', { class: 'ac-nogo' }));
  // The same address again is no move for the browser, so it is asked for here.
  if (href) row.addEventListener('click', (e) => { if (location.hash === href) { e.preventDefault(); nav(href); } });
  return row;
}

// Rows under a heading each time keyOf changes: two reps with one name are two headings.
function grouped(items, headOf, rowOf, keyOf = headOf) {
  const out = [];
  let last = null;
  for (const x of items) {
    const key = keyOf(x);
    if (key !== last) { out.push(el('h4', { class: 'ac-day', text: headOf(x) })); last = key; }
    out.push(rowOf(x));
  }
  return out;
}

const skeletons = () => [0, 1, 2, 3, 4].map((i) => el('span', { class: 'skeleton ac-sk', style: 'width:' + [100, 70, 90, 60, 80][i] + '%' }));
const tryAgain = (work) => el('button', { class: 'ac-retry', type: 'button', onclick: work }, 'Try again');
const failed = (text, work) => el('p', { class: 'ac-state' }, text + ' ', tryAgain(work));

// ---------------------------------------------------------------------------
// The activity list with its filters. One for the Activity log (every rep) and
// one for each rep's page, with the same filters but Rep.
// ---------------------------------------------------------------------------
const KINDS = [
  ['all', 'Everything', null], ['scan', 'Scans', ['scan']], ['deals', 'Deals', ['deal_added', 'deal_edited', 'deal_deleted']],
  ['added', 'Deals added', ['deal_added']], ['edited', 'Deals edited', ['deal_edited']], ['deleted', 'Deals deleted or restored', ['deal_deleted']],
  ['rates', 'Commission rates', ['rates']], ['account', 'Signup and setup', ['account']], ['plan', 'Plan', ['plan']], ['message', 'Messages', ['message']],
  ['error', 'App errors', ['error']], ['open', 'App opens', ['open']], ['admin', 'Your changes', ['admin']],
];
const OUTCOMES = [['all', 'Any'], ['worked', 'Worked'], ['failed', 'Failed'], ['blocked', 'Blocked']];
const WHENS = [['all', 'Any day'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['days', 'Choose the days']];
const SORTS = [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['rep', 'Rep, A to Z'], ['kind', 'Kind']];
const KIND_HEADS = {
  scan: 'Scans', deal_added: 'Deals added', deal_edited: 'Deals edited', deal_deleted: 'Deals deleted or restored', rates: 'Commission rates',
  account: 'Signup and setup', plan: 'Plan', message: 'Messages', error: 'App errors', open: 'App opens', admin: 'Your changes',
};
const NO_FILTERS = { rep: 'all', kind: 'all', outcome: 'all', when: 'all', from: '', to: '' };

function rangeOf(F) {
  const t = todayKey();
  if (F.when === 'today') return { from: t };
  if (F.when === 'yesterday') return { from: dayMinus(t, 1), to: dayMinus(t, 1) };
  if (F.when === '7' || F.when === '30') return { from: dayMinus(t, Number(F.when) - 1) };
  return F.when === 'days' ? { from: F.from || undefined, to: F.to || undefined } : {};
}
// The first day after the last: nothing to ask the server for.
const badRange = (F) => F.when === 'days' && !!F.from && !!F.to && F.from > F.to;

function makeList(user) {
  const F = Object.assign({ sort: 'newest' }, NO_FILTERS);
  const L = { rows: null, total: 0, until: null, s: 'loading', busy: false, moreFailed: false, at: 0, seq: 0 };
  const list = el('div', { class: 'ac-list' });
  const line = el('p', { class: 'ac-count', role: 'status' });
  const clear = el('button', { class: 'ac-retry', type: 'button', onclick: () => { Object.assign(F, NO_FILTERS); fresh(); } }, 'Clear the filters');

  const select = (label, key, opts) => {
    const node = el('select', { 'aria-label': label }, opts.map(([v, t]) => el('option', { value: v, text: t })));
    node.addEventListener('change', () => { F[key] = node.value; fresh(); });
    return node;
  };
  const day = (label, key) => {
    const node = el('input', { type: 'date', 'aria-label': label });
    node.addEventListener('change', () => { F[key] = node.value; fresh(); });
    return node;
  };
  const ui = {
    rep: user ? null : select('Rep', 'rep', [['all', 'All reps']]),
    kind: select('What', 'kind', KINDS.filter(([v]) => user || v !== 'admin')),
    outcome: select('Outcome', 'outcome', OUTCOMES), when: select('When', 'when', WHENS),
    sort: select('Sort', 'sort', SORTS.filter(([v]) => !user || v !== 'rep')), from: day('First day', 'from'), to: day('Last day', 'to'),
  };
  const field = (label, node) => (node ? el('label', { class: 'ac-f' }, label, node) : null);
  const days = el('div', { class: 'ac-days' }, field('From', ui.from), field('To', ui.to));
  const foot = el('div', { class: 'ac-line' }, line, clear);
  const root = el('div', { class: 'ac-log' },
    el('div', { class: 'ac-filters' }, field('Rep', ui.rep), field('What', ui.kind), field('Outcome', ui.outcome), field('When', ui.when), field('Sort', ui.sort)),
    days, foot, list);

  function load(more) {
    if (badRange(F)) { L.s = 'ok'; L.rows = []; L.total = 0; paint(); return; }
    const seq = ++L.seq;
    const who = user || (F.rep === 'all' ? null : F.rep);
    const params = Object.assign({ limit: PAGE, sort: F.sort }, rangeOf(F));
    if (who) params.user_id = who;
    const kinds = KINDS.find(([v]) => v === F.kind)[2];
    if (kinds) params.kinds = kinds;
    if (F.outcome !== 'all') params.outcome = F.outcome;
    if (more) Object.assign(params, { offset: L.rows.length, until: L.until });
    L.busy = true;
    L.moreFailed = false;
    paint();
    adminApi('activity', params).then((r) => {
      if (seq !== L.seq) return;
      L.rows = more ? L.rows.concat(r.lines) : r.lines;
      if (r.total !== null) L.total = r.total;
      Object.assign(L, { until: r.until, s: 'ok', at: more ? L.at : Date.now() });
    }, (e) => {
      if (e.handled || seq !== L.seq) return;
      if (L.rows) L.moreFailed = true; else L.s = 'err';
    }).then(() => { if (seq === L.seq) { L.busy = false; paint(); } });
  }
  // A new question: what shows for the old one goes at once.
  function fresh() { Object.assign(L, { rows: null, s: 'loading' }); load(false); }

  function fillReps() {
    if (!ui.rep || !C.users) return;
    const names = C.users.map((u) => [u.user_id, window.DT.repName(u)]).sort((a, b) => a[1].localeCompare(b[1]));
    const opts = [['all', 'All reps']].concat(names, C.demoUser ? [[C.demoUser.user_id, window.DT.DEMO_NAME]] : []);
    const key = JSON.stringify(opts);
    if (ui.rep.dataset.key === key) return;
    ui.rep.dataset.key = key;
    ui.rep.replaceChildren(...opts.map(([v, t]) => el('option', { value: v, text: t })));
  }

  function paint() {
    fillReps();
    for (const k of Object.keys(ui)) if (ui[k] && ui[k].value !== F[k]) ui[k].value = F[k];
    days.hidden = F.when !== 'days';
    clear.hidden = !Object.keys(NO_FILTERS).some((k) => F[k] !== NO_FILTERS[k]);
    foot.hidden = L.s === 'err' && clear.hidden;
    const n = L.rows ? L.rows.length : 0;
    line.textContent = L.s === 'ok' && n ? (L.total > n ? 'Showing ' + intFmt(n) + ' of ' + intFmt(L.total) : 'Showing all ' + intFmt(n)) : '';
    if (L.s === 'err') { list.replaceChildren(failed('Could not load the activity.', fresh)); return; }
    if (!L.rows) { list.replaceChildren(...skeletons()); return; }
    if (!n) {
      list.replaceChildren(el('p', { class: 'ac-state', text: badRange(F) ? 'The first day is after the last day.' : clear.hidden ? 'Nothing has happened here yet.' : 'Nothing matches these filters.' }));
      return;
    }
    const byDay = F.sort === 'newest' || F.sort === 'oldest';
    const all = !user && F.rep === 'all';
    list.replaceChildren(...grouped(L.rows, (l) => (byDay ? dayWords(l.at) : F.sort === 'rep' ? l.rep : KIND_HEADS[l.kind]),
      (l) => rowNode(lineOf(l), l.at, all && F.sort !== 'rep' ? l.rep : null, byDay), F.sort === 'rep' ? (l) => l.user_id : undefined));
    if (L.moreFailed) list.append(failed('Could not load more.', () => load(L.total > n)));
    else if (L.total > n) {
      list.append(el('button', { class: 'ac-more', type: 'button', disabled: L.busy, onclick: () => load(true) }, L.busy ? 'Loading' : 'Show ' + Math.min(PAGE, L.total - n) + ' more'));
    }
  }

  return {
    root, paint,
    // Read again when it is old, unless he has opened later pages (he may be coming back to one).
    arrive: () => { if (!L.rows ? !L.busy : !L.busy && L.rows.length <= PAGE && Date.now() - L.at > FRESH) { if (L.rows) load(false); else fresh(); } },
    reload: () => { if (L.rows) load(false); else fresh(); },
  };
}

// ---------------------------------------------------------------------------
// The Admin log
// ---------------------------------------------------------------------------
function rerender() { if (state.view === 'panel' && state.route.name === 'log') render(); }

async function loadChanges(more) {
  C.logErr = '';
  const prev = more && C.log ? C.log : null;
  if (!more) { C.log = null; rerender(); }
  const params = { limit: 100 };
  if (prev && prev.nextBefore) params.before = prev.nextBefore;
  try {
    const resp = await adminApi('list_admin_actions', params);
    // the names of reps and the titles of messages, so each change reads as a sentence; if either fails the sentence says "a rep" or "a message"
    await ensureUsers().catch(() => {});
    const titles = prev ? prev.titles : await adminApi('messages_list').then((r) => new Map(r.messages.map((m) => [String(m.id), m.title])), () => new Map());
    C.log = { rows: (prev ? prev.rows : []).concat(resp.actions), titles, nextBefore: resp.next_before || null };
  } catch (e) {
    if (e.handled) return;
    C.logErr = 'Could not load the log.';
  }
  rerender();
}

const changeLine = (a, names, titles) => ({ title: changeSentence(a, names, titles), sub: madeBy(a), href: changeHref(a) });

function adminLog() {
  if (C.logErr && !C.log) return [failed(C.logErr, () => loadChanges(false))];
  if (!C.log) return skeletons();
  const rows = C.log.rows.filter((a) => !STEPS.has(a.action));
  const names = rosterNames() || new Map();
  const out = rows.length ? grouped(rows, (a) => dayWords(a.created_at), (a) => rowNode(changeLine(a, names, C.log.titles), a.created_at, null, true))
    : [el('p', { class: 'ac-state', text: 'No changes yet. Every change made through this panel lands here, with who made it and when.' })];
  if (C.logErr) out.push(failed(C.logErr, () => loadChanges(true)));
  else if (C.log.nextBefore) out.push(el('button', { class: 'ac-more', type: 'button', onclick: () => loadChanges(true) }, 'Show more'));
  return out;
}

// ---------------------------------------------------------------------------
// The two screens, side by side in one place
// ---------------------------------------------------------------------------
const ABOUT = {
  activity: 'What reps did, line by line. A line opens what it is about. The demo account shows only when you choose it under Rep.',
  log: 'Every change an admin has made through this panel, newest first. A line opens what was changed.',
};
const NAMES = { activity: 'Activity log', log: 'Admin log' };

function view(route) {
  const list = route.name === 'activity' ? (C.activity = C.activity || makeList(null)) : null;
  if (list) list.paint();
  return el('div', { class: 'ac-page' },
    el('h1', { class: 'ac-h1', text: NAMES[route.name] }),
    el('nav', { class: 'ac-seg', 'aria-label': 'Which log' }, Object.entries(NAMES).map(([id, label]) =>
      el('a', { href: '#/' + id, class: id === route.name ? 'on' : null, 'aria-current': id === route.name ? 'page' : null }, label))),
    el('p', { class: 'ac-about', text: ABOUT[route.name] }),
    el('section', { class: 'ac-card' }, list ? list.root : adminLog()));
}

window.DT.screens.activity = {
  nav: 'activity', view,
  onRoute: () => { ensureUsers().then(() => { if (C.activity) C.activity.paint(); }, () => {}); if (C.activity) C.activity.arrive(); },
};
window.DT.screens.log = { nav: 'activity', view, onRoute: () => { if (!C.log) loadChanges(false); } };

Object.assign(window.DT, {
  LOG_NAMES: NAMES, activityList: makeList, activityLine: lineOf, changeSteps: STEPS, changeLine, rowNode,
});
})();

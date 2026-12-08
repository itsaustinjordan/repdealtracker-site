/* Deal Tracker Admin v3 — views: every tab, the user detail, the deal
   drawer, tools, and settings. Loaded after core.js; talks to the backend
   only through DT.adminApi and renders through DT's primitives. */
(() => {
'use strict';
const {
  db, state, adminApi,
  el, setMsg, tip, toast,
  intFmt, money, fmtCost, pctFmt, fmtBytes, fmtISODate, fmtDateTime, utcStr,
  relTime, relTimeEl, fmtDur, humanize, truncate, fmtVal, valueEq, num,
  normalizeConfig, configToMap,
  confirmModal, openLightbox,
  buildTable, skeletonRows, emptyState,
  lineChart, sparkline, zeroFillDays,
  downloadBlob, toCSV,
  nav, render, probe,
  ensureUsers, ensureDealsIndex,
} = window.DT;
const C = state.cache;

// ---------------------------------------------------------------------------
// Deal field registry — mirrors the server's DEALS_COLUMNS (admin-api) and
// schema.sql. id / user_id are immutable (rendered read-only in edit mode).
// ---------------------------------------------------------------------------
const DEAL_GROUPS = [
  ['Identity', ['id', 'user_id', 'account_number', 'owner_names', 'phone_numbers',
    'representative_number', 'manager_number', 'closing_officer_number']],
  ['Dates', ['deal_date', 'date_logged', 'paid_in_full_date', 'pender_final_payment_date']],
  ['Money', ['purchase_price', 'upg_amount', 'volume', 'down_payment', 'closing_cost',
    'interval_dues', 'down_payment_required', 'balance_remaining', 'amount_received_today',
    'amount_received_breakdown', 'additional_payments_due', 'annual_rate', 'months_financed',
    'monthly_payment']],
  ['Commission', ['commission_rate', 'commission_amount', 'commission_status', 'commission_source']],
  ['Status', ['pender_status', 'cancelled', 'cancel_reason', 'deal_type', 'existing_owner']],
  ['Meta', ['entry_method', 'market_source', 'site_origin', 'resort', 'unit_size', 'notes',
    'source_image_ref', 'scan_event_id', 'import_metadata']],
];

const IMMUTABLE_COLS = ['id', 'user_id'];

const FIELD_TYPES = {
  purchase_price: 'number', down_payment: 'number', closing_cost: 'number',
  interval_dues: 'number', amount_received_today: 'number', annual_rate: 'number',
  months_financed: 'number', monthly_payment: 'number', upg_amount: 'number',
  down_payment_required: 'number', balance_remaining: 'number', volume: 'number',
  commission_rate: 'number', commission_amount: 'number',
  pender_status: 'bool', cancelled: 'bool',
  existing_owner: 'bool-null',
  deal_type: ['new', 'upgrade'],
  commission_status: ['pending', 'earned'],
  commission_source: ['computed', 'manual', 'imported'],
  entry_method: ['scanned', 'manual'],
  cancel_reason: ['', 'rescission', 'unpaid_pender'],
  deal_date: 'date', paid_in_full_date: 'date', pender_final_payment_date: 'date',
  date_logged: 'datetime',
  owner_names: 'lines', phone_numbers: 'lines',
  additional_payments_due: 'json-array', import_metadata: 'json',
};

// NOT NULL columns whose input type can produce null — blank blocks save
// client-side instead of round-tripping a 23502.
const NOT_NULL_COLS = ['volume', 'commission_rate', 'commission_amount',
  'down_payment_required', 'balance_remaining', 'date_logged'];

// Mirror of the server's IMPORTED_GUARD_FIELDS (§3.11c).
const GUARD_FIELDS = ['commission_rate', 'commission_amount', 'commission_status',
  'commission_source', 'volume', 'purchase_price', 'upg_amount'];

const MONEY_COLS = ['purchase_price', 'upg_amount', 'volume', 'down_payment', 'closing_cost',
  'interval_dues', 'down_payment_required', 'balance_remaining', 'amount_received_today',
  'commission_amount', 'monthly_payment'];
const PCT_COLS = ['commission_rate', 'annual_rate'];
const ISO_DATE_COLS = ['deal_date', 'paid_in_full_date', 'pender_final_payment_date'];

// The extraction-prompt field roster (replay diff order — §4.1).
const EXTRACTED_FIELDS = ['deal_date', 'site_origin', 'account_number', 'owner_names',
  'phone_numbers', 'resort', 'unit_size', 'market_source', 'purchase_price', 'down_payment',
  'closing_cost', 'interval_dues', 'amount_received_today', 'amount_received_breakdown',
  'additional_payments_due', 'annual_rate', 'months_financed', 'monthly_payment',
  'representative_number', 'upg_amount', 'manager_number', 'closing_officer_number'];

function encodeFieldValue(col, v) {
  const t = FIELD_TYPES[col] || 'text';
  if (v === null || v === undefined) return '';
  if (Array.isArray(t)) return String(v);
  switch (t) {
    case 'number': return String(v);
    case 'bool': case 'bool-null': return v ? 'true' : 'false';
    case 'date': return String(v).slice(0, 10);
    case 'lines': return Array.isArray(v) ? v.join('\n') : '';
    case 'json': case 'json-array': return JSON.stringify(v, null, 2);
    default: return String(v);
  }
}

function parseFieldValue(col, raw) {
  const t = FIELD_TYPES[col] || 'text';
  let out;
  if (Array.isArray(t)) {
    out = { value: raw === '' ? null : raw };
  } else if (t === 'number') {
    const s = String(raw).trim();
    if (s === '') out = { value: null };
    else {
      const n = Number(s);
      out = Number.isFinite(n) ? { value: n } : { error: 'not a number' };
    }
  } else if (t === 'bool') {
    out = { value: raw === 'true' };
  } else if (t === 'bool-null') {
    out = { value: raw === '' ? null : raw === 'true' };
  } else if (t === 'date') {
    out = { value: raw === '' ? null : raw };
  } else if (t === 'datetime') {
    const s = String(raw).trim();
    out = { value: s === '' ? null : s };
  } else if (t === 'lines') {
    out = { value: String(raw).split('\n').map((x) => x.trim()).filter(Boolean) };
  } else if (t === 'json' || t === 'json-array') {
    const s = String(raw).trim();
    if (s === '') out = { value: t === 'json-array' ? [] : null }; // jsonb NOT NULL DEFAULT '[]'
    else {
      try { out = { value: JSON.parse(s) }; } catch (e) { out = { error: 'invalid JSON' }; }
    }
  } else {
    const s = String(raw);
    out = { value: s.trim() === '' ? null : s };
  }
  if (!out.error && out.value === null && NOT_NULL_COLS.includes(col)) {
    out = { error: 'required (NOT NULL column)' };
  }
  return out;
}

function readValue(col, v) {
  if (col === 'import_metadata') {
    return v && typeof v === 'object' ? 'present (' + Object.keys(v).length + ' keys)' : '—';
  }
  if (v === null || v === undefined) return '—';
  if (MONEY_COLS.includes(col)) return money(v);
  if (PCT_COLS.includes(col)) return String(v) + '%';
  if (ISO_DATE_COLS.includes(col)) return fmtISODate(v);
  if (col === 'date_logged') return fmtDateTime(v);
  if (col === 'owner_names' || col === 'phone_numbers') {
    return Array.isArray(v) && v.length ? v.join(', ') : '—';
  }
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// Status badge per the app's §3.5 language: TEXT = type, COLOR = money state.
function dealStatusBadge(deal) {
  if (deal.cancelled) {
    return deal.cancel_reason === 'unpaid_pender'
      ? el('span', { class: 'badge badge-danger', text: 'Unpaid' })
      : el('span', { class: 'badge badge-neutral', text: 'Cancelled' });
  }
  const earned = deal.commission_status === 'earned';
  const cls = earned ? 'badge-success' : 'badge-warning';
  return el('span', { class: 'badge ' + cls, text: deal.pender_status ? 'Pender' : 'Full Down' });
}

function sourceBadge(src) {
  if (src === 'imported') return el('span', { class: 'badge badge-accent', text: 'imported' });
  if (src === 'manual') return el('span', { class: 'badge badge-outline', text: 'manual' });
  if (src === 'computed' || src == null) return el('span', { class: 'badge badge-neutral', text: 'computed' });
  // unknown ≠ default: an unexpected value renders as itself, never mapped.
  return el('span', { class: 'badge badge-neutral', text: String(src) });
}

function planBadge(plan) {
  if (plan === 'comped') return el('span', { class: 'badge badge-success', text: 'COMPED' });
  if (plan === 'standard' || plan == null) return null; // the default plan carries no badge
  return el('span', { class: 'badge badge-neutral', text: String(plan) }); // unknown renders as itself
}

// ---------------------------------------------------------------------------
// Plans and subscriptions (admin-api plan_summary / get_user_detail). Every
// string here is user-facing: plain English, no internal codes.
// ---------------------------------------------------------------------------
const PLAN_KIND_ORDER = { pro: 0, comped: 1, trial: 2, lapsed: 3 };
const PLAN_FILTERS = [
  ['all', 'All'], ['pro', 'Pro'], ['comped', 'Comped'], ['trial', 'Trial'],
  ['lapsed', 'Lapsed'], ['billing', 'Billing issue'],
];

const planKind = (u) => (u && u.plan_summary && u.plan_summary.kind) || null;
const hasBillingIssue = (u) => /billing issue/i.test((u && u.plan_summary && u.plan_summary.label) || '');

// The plan as shown: the server label, with the free-scan count for trials.
function planText(summary, freeScans) {
  if (!summary) return null;
  if (summary.kind === 'trial' && freeScans) {
    return 'Trial · ' + intFmt(freeScans.used) + '/' + intFmt(freeScans.cap);
  }
  return summary.label || 'Unknown';
}

function planKindBadge(summary, freeScans) {
  if (!summary) return null;
  const billing = /billing issue/i.test(summary.label || '');
  const cls = billing ? 'badge-danger'
    : summary.kind === 'pro' ? 'badge-accent'
      : summary.kind === 'comped' ? 'badge-success'
        : summary.kind === 'lapsed' ? 'badge-warning' : 'badge-neutral';
  return el('span', { class: 'badge ' + cls, text: planText(summary, freeScans) });
}

function planMatchesFilter(u, filter) {
  if (!filter || filter === 'all') return true;
  if (filter === 'billing') return hasBillingIssue(u);
  return planKind(u) === filter;
}

const PRODUCT_NAMES = {
  dt_pro_monthly_599: 'Pro Monthly $5.99',
  dt_pro_annual_5999: 'Pro Annual $59.99',
};
const productName = (id) => (id ? (PRODUCT_NAMES[id] || String(id)) : '—');

const STORE_NAMES = {
  APP_STORE: 'App Store', MAC_APP_STORE: 'Mac App Store', PLAY_STORE: 'Google Play',
  STRIPE: 'Stripe', PROMOTIONAL: 'Granted in RevenueCat', AMAZON: 'Amazon', RC_BILLING: 'Web billing',
};
const storeName = (s) => (s ? (STORE_NAMES[s] || humanize(String(s).toLowerCase())) : '—');

// "Oct 24, 2027" in the viewer's timezone.
function fmtDay(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

const RC_EVENT_NAMES = {
  INITIAL_PURCHASE: 'First purchase', RENEWAL: 'Renewal', CANCELLATION: 'Turned off auto-renew',
  UNCANCELLATION: 'Turned auto-renew back on', NON_RENEWING_PURCHASE: 'One-time purchase',
  EXPIRATION: 'Expired', BILLING_ISSUE: 'Billing issue', PRODUCT_CHANGE: 'Changed plan',
  TRANSFER: 'Moved between accounts', SUBSCRIPTION_PAUSED: 'Paused', SUBSCRIPTION_EXTENDED: 'Extended',
  TEMPORARY_ENTITLEMENT_GRANT: 'Temporary access', TEST: 'Test event', REFUND_REVERSED: 'Refund reversed',
};
const rcEventName = (t) => RC_EVENT_NAMES[t] || 'Other event';

const RC_SKIP_TEXT = {
  user_not_found: 'No matching account',
  sandbox_not_allowlisted: 'Sandbox purchase, not applied',
  stale: 'Older than current state, skipped',
  lookup_error: 'Lookup failed, will retry',
  write_error: 'Save failed, will retry',
  unhandled_type: 'Recorded only',
  transfer_target_no_source: 'Transferred in, details pending refresh',
  duplicate: 'Duplicate delivery',
};
function rcEventStatus(ev) {
  if (ev.skip_reason && RC_SKIP_TEXT[ev.skip_reason]) return RC_SKIP_TEXT[ev.skip_reason];
  return ev.applied ? 'Applied' : 'Not applied';
}
const rcEnvironment = (e) => (e === 'SANDBOX' ? 'Sandbox' : e === 'PRODUCTION' ? 'Live' : '—');

// Field names in refresh results, in plain words.
const RC_FIELD_WORDS = {
  is_active: 'access', expires_at: 'renewal date', product_id: 'product', store: 'store',
  period_type: 'billing period', purchased_at: 'purchase date', original_purchase_at: 'first purchase date',
  will_renew: 'auto-renew', unsubscribe_detected_at: 'cancellation date',
  billing_issue_detected_at: 'billing issue', grace_period_expires_at: 'grace period',
  environment: 'environment', rc_app_user_id: 'RevenueCat ID', rc_original_app_user_id: 'original RevenueCat ID',
  rc_customer_url: 'RevenueCat link',
};
const rcFieldWord = (f) => RC_FIELD_WORDS[f] || 'other detail';

const planWord = (p) => (p === 'comped' ? 'Comped' : p === 'standard' ? 'Standard' : (p ? String(p) : 'Standard'));
const overrideWord = (v) => (v == null ? 'none' : intFmt(v));

// One admin_actions row (entitlement-related) as a sentence.
function adminHistoryText(a) {
  const p = (a && a.details) || {};
  if (a.action === 'set_entitlement') {
    const next = p.new_plan || p.plan;
    const prev = p.previous_plan;
    if (prev && prev === next) return 'Plan saved as ' + planWord(next) + ' (no change)';
    const head = next === 'comped' ? 'Comped' : 'Set to ' + planWord(next);
    return prev ? head + ' (was ' + planWord(prev) + ')' : head;
  }
  if (a.action === 'set_free_scan_override') {
    if (p.new === p.previous) return 'Free scan override saved at ' + overrideWord(p.new) + ' (no change)';
    if (p.new == null) return 'Free scan override cleared (was ' + overrideWord(p.previous) + ')';
    return 'Free scan override set to ' + overrideWord(p.new) + ' (was ' + overrideWord(p.previous) + ')';
  }
  if (a.action === 'rc_refresh') {
    if (p.result === 'not_found') return 'Refreshed from RevenueCat: no customer found';
    if (p.result !== 'ok') return 'Refresh from RevenueCat failed';
    const n = Array.isArray(p.changed) ? p.changed.length : 0;
    return n ? 'Refreshed from RevenueCat: ' + n + (n === 1 ? ' field' : ' fields') + ' updated'
      : 'Refreshed from RevenueCat: already up to date';
  }
  if (a.action === 'manual_entitlement_reset') return 'Plan reset by hand';
  return 'Plan change';
}

function statusPill(s) {
  const cls = s === 'success' ? 'badge-success'
    : (s === 'parse_fail' || s === 'api_fail') ? 'badge-danger'
      : (typeof s === 'string' && s.indexOf('blocked') === 0) ? 'badge-warning' : 'badge-neutral';
  return el('span', { class: 'badge ' + cls, text: s || '—' });
}

function severityBadge(sev) {
  const cls = sev === 'error' ? 'badge-danger' : sev === 'warn' ? 'badge-warning' : 'badge-neutral';
  return el('span', { class: 'badge ' + cls, text: sev });
}

function changedFieldNames(a) {
  if (a.action !== 'UPDATE') return [];
  const oldR = a.old_row || {};
  const newR = a.new_row || {};
  const keys = new Set(Object.keys(oldR).concat(Object.keys(newR)));
  return [...keys].filter((k) => !valueEq(oldR[k], newR[k])).sort();
}

function lastActive(u) {
  const a = Date.parse(u.last_sign_in_at || '') || 0;
  const b = Date.parse(u.last_deal_at || '') || 0;
  const m = Math.max(a, b);
  return m ? new Date(m).toISOString() : null;
}

function purpose(text) { return el('p', { class: 'section-purpose', text }); }

// ---------------------------------------------------------------------------
// Loaders (cache-backed; force = refetch)
// ---------------------------------------------------------------------------
async function loadDashboard(force) {
  if (C.dashboard && !force) return;
  C.dashboardErr = '';
  if (force) C.dashboard = null;
  rerender('overview');
  try {
    C.dashboard = await adminApi('dashboard_stats');
  } catch (e) {
    if (e.handled) return;
    C.dashboardErr = e.message;
    C.dashboard = C.dashboard || null;
  }
  rerender('overview');
}

async function loadUsers(force) {
  if (C.users && !force) return;
  C.usersErr = '';
  if (force) C.users = null;
  rerender('users');
  try {
    const resp = await adminApi('list_users');
    C.users = (resp && resp.users) || [];
  } catch (e) {
    if (e.handled) return;
    C.users = C.users || [];
    C.usersErr = e.message;
  }
  rerender('users');
}

async function loadStats(force) {
  if (C.stats && !force) return;
  C.statsErr = '';
  if (force) C.stats = null;
  rerender('stats');
  try {
    const resp = await adminApi('scan_stats', { days: 30 });
    const rows = (resp && Array.isArray(resp.days)) ? resp.days : [];
    C.stats = rows;
  } catch (e) {
    if (e.handled) return;
    C.stats = C.stats || [];
    C.statsErr = e.message;
  }
  rerender('stats');
}

async function loadHealth(force) {
  if (C.health && !force) return;
  C.healthErr = '';
  if (force) C.health = null;
  rerender('stats');
  try {
    const resp = await adminApi('health_stats', { days: 30 });
    C.health = {
      daily: (resp && Array.isArray(resp.daily)) ? resp.daily : [],
      by_version: (resp && Array.isArray(resp.by_version)) ? resp.by_version : [],
      recent_failures: (resp && Array.isArray(resp.recent_failures)) ? resp.recent_failures : [],
    };
  } catch (e) {
    if (e.handled) return;
    C.health = C.health || { daily: [], by_version: [], recent_failures: [] };
    C.healthErr = e.message;
  }
  rerender('stats');
}

async function loadLog(more) {
  C.logErr = '';
  const prev = more && C.log ? C.log : null;
  if (!more) { C.log = null; rerender('log'); }
  const params = { limit: 100 };
  if (prev && prev.nextBefore) params.before = prev.nextBefore;
  try {
    const resp = await adminApi('list_admin_actions', params);
    const rows = (resp && resp.actions) || [];
    C.log = {
      rows: prev ? prev.rows.concat(rows) : rows,
      nextBefore: (resp && resp.next_before) || null,
    };
  } catch (e) {
    if (e.handled) return;
    if (!C.log) C.log = { rows: [], nextBefore: null };
    C.logErr = e.message;
  }
  rerender('log');
}

async function loadConfig(force) {
  if (C.config && !force) return;
  C.configErr = '';
  try {
    const resp = await adminApi('get_config');
    C.config = normalizeConfig(resp);
  } catch (e) {
    if (e.handled) return;
    C.configErr = e.message;
  }
  rerender('settings');
}

async function loadClientConfig(force) {
  if (C.clientConfig && !force) return;
  C.clientConfigErr = '';
  try {
    const resp = await adminApi('get_client_config');
    C.clientConfig = configToMap(resp); // key → value (raw jsonb objects)
  } catch (e) {
    if (e.handled) return;
    C.clientConfigErr = e.message;
  }
  rerender('settings');
}

async function loadTables(force) {
  if (C.tables && !force) return;
  C.tablesErr = '';
  if (force) C.tables = null;
  rerender('tools');
  try {
    const resp = await adminApi('admin_stats_tables');
    C.tables = (resp && resp.tables) || [];
  } catch (e) {
    if (e.handled) return;
    C.tables = C.tables || [];
    C.tablesErr = e.message;
  }
  rerender('tools');
}

async function loadAdmins(force) {
  if (C.admins && !force) return;
  C.adminsErr = '';
  if (force) C.admins = null;
  rerender('settings');
  try {
    const resp = await adminApi('list_admins');
    C.admins = (resp && resp.admins) || [];
  } catch (e) {
    if (e.handled) return;
    C.admins = C.admins || [];
    C.adminsErr = e.message;
  }
  rerender('settings');
}

async function runIntegrityGlobal() {
  C.integrityRunning = true;
  C.integrityErr = '';
  rerender('tools');
  try {
    await ensureUsers();
    C.integrity = await adminApi('integrity_check', {});
  } catch (e) {
    if (!e.handled) C.integrityErr = e.message;
  }
  C.integrityRunning = false;
  rerender('tools');
}

async function runStorageReport() {
  C.storageRunning = true;
  C.storageErr = '';
  rerender('tools');
  try {
    C.storage = await adminApi('storage_report');
    C.storage._selected = new Set();
  } catch (e) {
    if (!e.handled) C.storageErr = e.message;
  }
  C.storageRunning = false;
  rerender('tools');
}

// Re-render only when the given route is still on screen.
function rerender(name) {
  if (state.view !== 'panel') return;
  const r = state.route;
  const active = r.name === 'deal' ? (state.baseRoute ? state.baseRoute.name : 'users') : r.name;
  const match = name === active || (name === 'users' && active === 'user');
  if (match || r.name === 'deal') render();
}

// ---------------------------------------------------------------------------
// Routing hooks
// ---------------------------------------------------------------------------
function routeToPath(route) {
  if (!route) return 'overview';
  return [route.name].concat(route.args).map(encodeURIComponent).join('/');
}

window.DT.onRoute = (route) => {
  if (route.name === 'overview') loadDashboard(false);
  if (route.name === 'users') { loadUsers(false); loadClientConfig(false).then(() => rerender('users')); }
  if (route.name === 'stats') { loadStats(false); loadHealth(false); }
  if (route.name === 'log' && C.log === null) loadLog(false);
  if (route.name === 'settings') { loadConfig(true); loadClientConfig(true); loadAdmins(false); }
  if (route.name === 'tools') {
    state.toolsTab = ['integrity', 'storage', 'data', 'import'].includes(route.args[0]) ? route.args[0] : state.toolsTab;
    if (state.toolsTab === 'data') loadTables(false);
    // tools/import → list + create (15 s list poll); tools/import/<job> →
    // detail (5 s poll while live). Any other tab stops the import timers.
    if (state.toolsTab === 'import') importOnRoute(route.args[1] || null); else importLeave();
  } else if (route.name !== 'deal') {
    importLeave();
  }
  if (route.name === 'user') {
    const userId = route.args[0];
    const tab = ['overview', 'deals', 'activity', 'deleted'].includes(route.args[1]) ? route.args[1] : 'overview';
    if (!state.detail || state.detail.userId !== userId) {
      state.detail = {
        userId, tab, data: null, error: '', deleted: null, integrity: null, integrityRunning: false,
        plan: null, planErr: '', flash: {},
        deals: { query: '', cancelled: 'any', pender: 'any', offset: 0, rows: null, total: 0, error: '' },
        activity: { rows: null, nextBefore: null, error: '', loadingMore: false },
        deletedDeals: { rows: null, error: '' },
      };
      loadUsers(false);
      loadDetail(userId);
      loadPlanDetail(userId);
      loadClientConfig(false).then(() => { if (state.route.name === 'user') render(); });
    } else {
      state.detail.tab = tab;
    }
    if (tab === 'deals' && state.detail.deals.rows === null) loadDeals(false);
    if (tab === 'activity' && state.detail.activity.rows === null) loadActivity(false);
    if (tab === 'deleted' && state.detail.deletedDeals.rows === null) loadDeletedDeals();
    render();
  }
  if (route.name === 'deal') {
    const dealId = route.args[0];
    // Deep link straight to a deal: the base view behind the drawer defaults
    // to Users — make sure its data loads too.
    if (!state.baseRoute) loadUsers(false);
    if (!state.drawer || state.drawer.dealId !== dealId) {
      state.drawer = { dealId, data: null, error: '', edit: null, replay: null, replayRunning: false };
      loadDrawer(dealId);
    }
    render();
  } else if (state.drawer) {
    state.drawer = null;
    render();
  }
};

function closeDrawer() {
  nav(routeToPath(state.baseRoute || { name: 'users', args: [] }));
}

// ---------------------------------------------------------------------------
// Detail + drawer loaders (v2 logic, response shapes unchanged)
// ---------------------------------------------------------------------------
function normalizeDetail(resp) {
  const d = resp || {};
  return {
    aggregates: d.aggregates || d.user || d.stats || {},
    events: d.scan_events || d.recent_scan_events || d.events || [],
    settings: d.user_settings || d.settings || null,
    cap: d.cap || d.scan_limit || d.scan_cap || d.cap_row || null,
    entitlement: d.entitlement || null,
  };
}

async function loadDetail(userId) {
  try {
    const resp = await adminApi('user_detail', { user_id: userId });
    if (!state.detail || state.detail.userId !== userId) return;
    state.detail.data = normalizeDetail(resp);
  } catch (e) {
    if (e.handled) return;
    if (!state.detail || state.detail.userId !== userId) return;
    state.detail.error = e.message;
    state.detail.data = { aggregates: {}, events: [], settings: null, cap: null, entitlement: null };
  }
  if (state.route.name === 'user') render();
}

// Plan, usage, RevenueCat events and plan history (get_user_detail). Also
// copies the plan and scan fields onto the cached list row, so the users
// list is current after any action here without a full reload.
async function loadPlanDetail(userId) {
  try {
    const resp = await adminApi('get_user_detail', { user_id: userId });
    if (!state.detail || state.detail.userId !== userId) return;
    state.detail.plan = resp || {};
    state.detail.planErr = '';
    const u = (C.users || []).find((x) => x.user_id === userId);
    if (u && resp) {
      if (resp.plan_summary) u.plan_summary = { kind: resp.plan_summary.kind, label: resp.plan_summary.label };
      if (resp.free_scans) u.free_scans = resp.free_scans;
      if (resp.entitlement && typeof resp.entitlement.plan === 'string') u.plan = resp.entitlement.plan;
      if (resp.scans) u.scans_30d = resp.scans.d30;
      u.last_scan_at = resp.last_scan_at || null;
    }
  } catch (e) {
    if (e.handled) return;
    if (!state.detail || state.detail.userId !== userId) return;
    state.detail.planErr = e.message;
    state.detail.plan = state.detail.plan || {};
  }
  if (state.route.name === 'user') render();
}

async function loadDeals(silent) {
  const d = state.detail;
  if (!d) return;
  const s = d.deals;
  s.error = '';
  if (!silent) { s.rows = null; if (d.tab === 'deals') render(); }
  const params = { user_id: d.userId, limit: 50, offset: s.offset };
  if (s.query.trim()) params.query = s.query.trim();
  if (s.cancelled !== 'any') params.cancelled = s.cancelled === 'true';
  if (s.pender !== 'any') params.pender = s.pender === 'true';
  try {
    const resp = await adminApi('list_deals', params);
    if (state.detail !== d) return;
    s.rows = (resp && resp.deals) || [];
    s.total = resp && typeof resp.total === 'number' ? resp.total : 0;
  } catch (e) {
    if (e.handled) return;
    if (state.detail !== d) return;
    s.rows = [];
    s.total = 0;
    s.error = e.message;
  }
  if (state.route.name === 'user' && d.tab === 'deals') render();
}

async function loadActivity(more) {
  const d = state.detail;
  if (!d) return;
  const s = d.activity;
  s.error = '';
  if (!more) { s.rows = null; s.nextBefore = null; }
  else s.loadingMore = true;
  if (d.tab === 'activity') render();
  const params = { user_id: d.userId, limit: 100 };
  if (more && s.nextBefore) params.before = s.nextBefore;
  try {
    const resp = await adminApi('user_audit', params);
    if (state.detail !== d) return;
    const rows = (resp && resp.audit) || [];
    s.rows = more ? (s.rows || []).concat(rows) : rows;
    s.nextBefore = (resp && resp.next_before) || null;
  } catch (e) {
    if (e.handled) return;
    if (state.detail !== d) return;
    if (!more) s.rows = [];
    s.error = e.message;
  }
  s.loadingMore = false;
  if (state.route.name === 'user' && d.tab === 'activity') render();
}

async function loadDeletedDeals() {
  const d = state.detail;
  if (!d) return;
  const s = d.deletedDeals;
  s.error = '';
  s.rows = null;
  if (d.tab === 'deleted') render();
  try {
    const resp = await adminApi('list_deleted_deals', { user_id: d.userId, limit: 50 });
    if (state.detail !== d) return;
    s.rows = (resp && resp.deleted) || [];
  } catch (e) {
    if (e.handled) return;
    if (state.detail !== d) return;
    s.rows = [];
    s.error = e.message;
  }
  if (state.route.name === 'user' && d.tab === 'deleted') render();
}

async function loadDrawer(dealId) {
  const dr = state.drawer;
  if (!dr || dr.dealId !== dealId) return;
  try {
    const resp = await adminApi('get_deal', { deal_id: dealId });
    if (state.drawer !== dr) return;
    dr.data = {
      deal: (resp && resp.deal) || {},
      audit: (resp && resp.audit) || [],
      scan_event: (resp && resp.scan_event) || null,
      image_url: (resp && typeof resp.image_url === 'string') ? resp.image_url : null,
      image_status: (resp && typeof resp.image_status === 'string') ? resp.image_status : null,
    };
  } catch (e) {
    if (e.handled) return;
    if (state.drawer !== dr) return;
    dr.error = e.message;
  }
  render();
}

async function refreshDrawerQuiet(dr) {
  try {
    const resp = await adminApi('get_deal', { deal_id: dr.dealId });
    if (state.drawer !== dr) return;
    dr.data = {
      deal: (resp && resp.deal) || dr.data.deal,
      audit: (resp && resp.audit) || dr.data.audit,
      scan_event: resp ? (resp.scan_event || null) : dr.data.scan_event,
      image_url: resp && typeof resp.image_url === 'string' ? resp.image_url : dr.data.image_url,
      image_status: resp && typeof resp.image_status === 'string' ? resp.image_status : dr.data.image_status,
    };
    render();
  } catch (e) { /* quiet refresh — keep what we have */ }
}

// ---------------------------------------------------------------------------
// Sign-in / denied
// ---------------------------------------------------------------------------
window.DT.viewSignin = () => {
  const msg = el('p', { class: 'msg msg-err', text: state.signinMsg });
  const email = el('input', { type: 'email', autocomplete: 'username', required: true, placeholder: 'you@example.com' });
  const pass = el('input', { type: 'password', autocomplete: 'current-password', required: true, placeholder: 'Password' });
  const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Sign in' });
  return el('div', { class: 'signin-wrap' },
    el('form', {
      class: 'card signin-card',
      onsubmit: async (e) => {
        e.preventDefault();
        msg.textContent = '';
        btn.disabled = true;
        btn.textContent = 'Signing in…';
        const { error } = await db.auth.signInWithPassword({
          email: email.value.trim(),
          password: pass.value,
        });
        if (error) {
          setMsg(msg, 'err', error.message || 'Sign-in failed.');
          btn.disabled = false;
          btn.textContent = 'Sign in';
          return;
        }
        state.signinMsg = '';
        probe();
      },
    },
      el('h1', { text: 'Admin sign-in' }),
      el('p', { class: 'muted small', text: 'Sign in with your Deal Tracker account. Only allowlisted admin accounts can enter.' }),
      el('label', { class: 'field' }, 'Email', email),
      el('label', { class: 'field' }, 'Password', pass),
      btn,
      msg));
};

window.DT.viewDenied = () => {
  return el('div', { class: 'signin-wrap' },
    el('div', { class: 'card signin-card' },
      el('h1', { text: 'Not authorized' }),
      el('p', { text: 'This account is not authorized to use the admin panel.' }),
      el('button', {
        class: 'btn',
        onclick: async () => {
          await db.auth.signOut().catch(() => {});
          window.DT.resetToSignin('');
        },
      }, 'Sign out')));
};

// ---------------------------------------------------------------------------
// Panel dispatch
// ---------------------------------------------------------------------------
window.DT.viewPanel = () => {
  const r = state.route;
  const base = r.name === 'deal' ? (state.baseRoute || { name: 'users', args: [] }) : r;
  const wrap = el('div', {});
  if (base.name === 'users') wrap.append(viewUsers());
  else if (base.name === 'user') wrap.append(viewUserDetail());
  else if (base.name === 'stats') wrap.append(viewStats());
  else if (base.name === 'tools') wrap.append(viewTools());
  else if (base.name === 'log') wrap.append(viewLog());
  else if (base.name === 'settings') wrap.append(viewSettings());
  else wrap.append(viewOverview());
  if (r.name === 'deal' && state.drawer) wrap.append(viewDrawer());
  return wrap;
};

// ---------------------------------------------------------------------------
// OVERVIEW
// ---------------------------------------------------------------------------
function viewOverview() {
  const wrap = el('div', {});
  wrap.append(el('div', { class: 'page-head' },
    el('h1', { text: 'Overview' }),
    el('button', { class: 'btn btn-small', onclick: () => loadDashboard(true) }, '↻ Refresh')));
  wrap.append(purpose('The health of the app right now — today’s scanning, cost against the monthly budget, and anything that needs attention.'));

  if (C.dashboardErr) wrap.append(el('p', { class: 'msg msg-err', text: C.dashboardErr }));
  const d = C.dashboard;
  if (!d) {
    const grid = el('div', { class: 'stat-grid' });
    for (let i = 0; i < 5; i++) grid.append(el('div', { class: 'skeleton skel-stat' }));
    wrap.append(grid, el('div', { class: 'skeleton skel-block' }));
    return wrap;
  }

  // --- status callouts (only when something is abnormal) ---
  if (d.scanning_enabled === false) {
    wrap.append(el('div', { class: 'callout callout-danger' },
      el('div', { class: 'callout-body' },
        el('strong', { text: 'Scanning is OFF for every user' }),
        'The kill switch is flipped — every scan attempt fails until it’s re-enabled.'),
      el('button', { class: 'btn btn-danger', onclick: () => nav('settings') }, 'Open Settings')));
  } else if (d.scanning_enabled === null) {
    // unknown ≠ default — say so explicitly, never assume ON or OFF.
    wrap.append(el('div', { class: 'callout callout-warning' },
      el('div', { class: 'callout-body' },
        el('strong', { text: 'Kill-switch state unknown' }),
        'The backend did not return scanning_enabled. Scanning may or may not be running — check Settings.'),
      el('button', { class: 'btn', onclick: () => nav('settings') }, 'Open Settings')));
  }
  if (d.budget_tripped) {
    wrap.append(el('div', { class: 'callout callout-danger' },
      el('div', { class: 'callout-body' },
        el('strong', { text: 'Monthly budget reached — scanning is blocked' }),
        'Estimated Claude spend this month (' + money(d.mtd_cost_usd) + ') has hit the ' + money(d.monthly_budget_usd) +
        ' ceiling. Scans fail until the month rolls over or the budget is raised.'),
      el('button', { class: 'btn btn-danger', onclick: () => nav('settings') }, 'Raise budget')));
  } else if (d.monthly_budget_usd != null && d.monthly_budget_usd > 0 && d.mtd_cost_usd / d.monthly_budget_usd >= 0.8) {
    wrap.append(el('div', { class: 'callout callout-warning' },
      el('div', { class: 'callout-body' },
        el('strong', { text: 'Approaching the monthly budget' }),
        money(d.mtd_cost_usd) + ' of ' + money(d.monthly_budget_usd) + ' estimated spend used. At the ceiling, scanning stops for everyone.'),
      el('button', { class: 'btn', onclick: () => nav('settings') }, 'Review')));
  }

  // --- stat cards ---
  const spark30 = zeroFillDays(d.sparkline_30d || [], 30, 'date', (key) => ({ date: key, total: 0 }));
  const today = d.today || {};
  const grid = el('div', { class: 'stat-grid' });

  const stat = (label, tipText, value, delta, sparkEl) => {
    const card = el('div', { class: 'stat-card' },
      el('div', { class: 'stat-label' }, label, tip(tipText)),
      el('div', { class: 'stat-value', text: value }));
    if (delta) card.append(el('div', { class: 'stat-delta', text: delta }));
    if (sparkEl) card.append(sparkEl);
    return card;
  };

  grid.append(stat('Scans today', 'Pages scanned since midnight UTC. One scan is one page read successfully. The line below counts batches: one batch can hold several pages.',
    intFmt(today.scans),
    'Batches: ' + intFmt(today.success) + ' ok · ' + intFmt(today.failures) + ' failed · ' + intFmt(today.blocked) + ' blocked',
    sparkline(spark30.map((r) => num(r.total)), 'var(--accent)')));

  grid.append(stat('Fail rate 7d', 'Of scan batches that actually ran in the last 7 days (blocked ones don’t count), the share that failed with a parse or API error.',
    d.fail_rate_7d == null ? '—' : pctFmt(d.fail_rate_7d),
    d.fail_rate_7d == null ? 'no scans ran this week' : null));

  grid.append(stat('Active today', 'Users who opened the app today (UTC) — counted by the app’s daily heartbeat, so dashboard-only opens count too.',
    intFmt(d.active_today),
    intFmt(d.active_7d) + ' active in the last 7 days'));

  grid.append(stat('Signups 7d', 'New accounts created in the last 7 days.',
    intFmt(d.signups_7d)));

  const budgetCard = el('div', { class: 'stat-card' },
    el('div', { class: 'stat-label' }, 'Cost this month', tip('Estimated Claude API spend for the current calendar month (UTC), from per-scan token counts at current pricing. The same number the automatic budget stop uses.')),
    el('div', { class: 'stat-value', text: money(d.mtd_cost_usd) }));
  if (d.monthly_budget_usd != null) {
    const frac = d.monthly_budget_usd > 0 ? Math.min(1, d.mtd_cost_usd / d.monthly_budget_usd) : 1;
    budgetCard.append(
      el('div', { class: 'stat-delta', text: 'of ' + money(d.monthly_budget_usd) + ' budget' }),
      el('div', { class: 'progress' + (frac >= 1 ? ' danger' : frac >= 0.8 ? ' warn' : ''), style: 'margin-top:6px' },
        el('span', { style: 'width:' + (frac * 100).toFixed(1) + '%' })));
  } else {
    budgetCard.append(el('div', { class: 'stat-delta', text: 'budget unknown — check Settings' }));
  }
  grid.append(budgetCard);
  wrap.append(grid);

  // --- 30d chart ---
  wrap.append(el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Scans — last 30 days' }),
      tip('Pages scanned per UTC day. One scan is one page read successfully. The Stats tab breaks batches down by result.')),
    lineChart([{ label: 'Scans', color: 'var(--accent)', area: true, points: spark30.map((r) => ({ x: r.date, y: num(r.total) })) }],
      { height: 190, noLegend: true })));

  // --- recent failures + recent actions ---
  const cols2 = el('div', { class: 'stack', style: 'margin-top:16px' });
  const failCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Recent failures' }),
      tip('The last 5 scan batches that didn’t succeed, all time. Click one to open that user.')));
  const fails = d.recent_failures || [];
  if (!fails.length) {
    failCard.append(emptyState('No failures recorded', 'When a scan fails to parse or the API errors, it shows up here.'));
  } else {
    failCard.append(buildTable(
      [{ label: 'When' }, { label: 'User' }, { label: 'Status' }, { label: 'Error' }],
      fails.map((r) => ({
        rowClass: 'clickable',
        onclick: () => {
          const u = (C.users || []).find((x) => x.email === r.email);
          if (u) nav('user/' + u.user_id + '/overview'); else nav('users');
        },
        cells: [relTimeEl(r.created_at), r.email || '—', statusPill(r.status), r.error_code || '—'],
      }))));
  }
  cols2.append(failCard);

  const actCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Recent admin actions' }),
      tip('The last 5 changes made through this panel. The Log tab has the full history.')));
  const acts = d.recent_actions || [];
  if (!acts.length) {
    actCard.append(emptyState('Nothing yet', 'Every change made through this panel is recorded and will appear here.'));
  } else {
    actCard.append(buildTable(
      [{ label: 'When' }, { label: 'Admin' }, { label: 'Action' }, { label: 'Target' }],
      acts.map((r) => ({
        rowClass: r.target_user_id ? 'clickable' : null,
        onclick: r.target_user_id ? () => nav('user/' + r.target_user_id + '/overview') : null,
        cells: [relTimeEl(r.created_at), r.admin_email || truncate(r.admin_user_id || '—', 13),
          el('span', { class: 'badge badge-neutral', text: r.action }),
          r.target_email || r.target_id || '—'],
      }))));
    actCard.append(el('p', { class: 'small', style: 'margin-top:8px' }, el('button', { class: 'btn-link', onclick: () => nav('log') }, 'Open the full log →')));
  }
  cols2.append(actCard);
  wrap.append(cols2);
  return wrap;
}

// ---------------------------------------------------------------------------
// USERS (roster)
// ---------------------------------------------------------------------------
// R19: a rep's name and department (profiles, via list_users / user_detail).
function repName(u) {
  return [u.first_name, u.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ');
}
function departmentItems() {
  const v = C.clientConfig ? C.clientConfig.departments : undefined;
  return v && Array.isArray(v.items) ? v.items : [];
}
function departmentLabel(id) {
  if (!id) return '';
  const hit = departmentItems().find((d) => d.id === id);
  return hit ? hit.label : id;
}

const USER_SORTS = {
  name: { get: (u) => (repName(u) || u.email || '').toLowerCase(), dir: 'asc', str: true },
  department: { get: (u) => departmentLabel(u.department).toLowerCase(), dir: 'asc', str: true },
  email: { get: (u) => (u.email || '').toLowerCase(), dir: 'asc', str: true },
  created_at: { get: (u) => u.created_at || '', dir: 'desc', str: true },
  last_active: { get: (u) => lastActive(u) || '', dir: 'desc', str: true },
  deal_count: { get: (u) => num(u.deal_count), dir: 'desc' },
  volume_sum: { get: (u) => num(u.volume_sum), dir: 'desc' },
  scans_30d: { get: (u) => num(u.scans_30d), dir: 'desc' },
  last_scan_at: { get: (u) => u.last_scan_at || '', dir: 'desc', str: true },
  // Groups by kind (pro, comped, trial, lapsed), then by label within it.
  plan: {
    get: (u) => {
      const k = planKind(u);
      const rank = k in PLAN_KIND_ORDER ? PLAN_KIND_ORDER[k] : 9;
      return rank + ' ' + ((u.plan_summary && u.plan_summary.label) || '').toLowerCase();
    },
    dir: 'asc', str: true,
  },
};

// withPlanColumn: the users list shows the plan in its own column, so the
// email cell skips the plan badge there.
function userBadges(u, withPlanColumn) {
  const out = [];
  if (u.is_admin) out.push(el('span', { class: 'badge badge-accent', text: 'ADMIN' }));
  if (u.banned) out.push(el('span', { class: 'badge badge-danger', text: 'BANNED' }));
  const pb = withPlanColumn ? null
    : (u.plan_summary ? planKindBadge(u.plan_summary, u.free_scans) : planBadge(u.plan));
  if (pb) out.push(pb);
  if (typeof u.note === 'string' && u.note.trim()) {
    out.push(el('span', { class: 'badge badge-outline', text: '✎ note', title: truncate(u.note, 300) }));
  }
  return out;
}

function capOf(u) {
  const defCap = C.config ? C.config.default_daily_scan_cap : null;
  const cap = u.daily_cap != null ? u.daily_cap : defCap;
  return cap != null ? String(cap) : '—';
}

function viewUsers() {
  const wrap = el('div', {});
  wrap.append(el('div', { class: 'page-head' },
    el('h1', { text: 'Users' }),
    el('button', { class: 'btn btn-small', onclick: () => loadUsers(true) }, '↻ Refresh')));
  wrap.append(purpose('Every account in the app. Click a user to inspect their deals, adjust limits or plan, or handle support.'));
  if (C.usersErr) wrap.append(el('p', { class: 'msg msg-err', text: C.usersErr }));
  if (C.users === null) { wrap.append(skeletonRows(8, 26)); return wrap; }
  if (!C.users.length) {
    if (!C.usersErr) wrap.append(emptyState('No users yet', 'Accounts appear here the moment someone signs up in the app.'));
    return wrap;
  }

  // -- subscriber summary (from the loaded list) --
  const all = C.users;
  const pros = all.filter((u) => planKind(u) === 'pro');
  const label = (u) => (u.plan_summary && u.plan_summary.label) || '';
  const monthly = pros.filter((u) => /^Pro Monthly/.test(label(u))).length;
  const annual = pros.filter((u) => /^Pro Annual/.test(label(u))).length;
  const comped = all.filter((u) => planKind(u) === 'comped').length;
  const trial = all.filter((u) => planKind(u) === 'trial').length;
  const lapsed = all.filter((u) => planKind(u) === 'lapsed').length;
  const billing = all.filter(hasBillingIssue).length;
  const summaryParts = [
    intFmt(pros.length) + ' active (' + intFmt(monthly) + ' monthly, ' + intFmt(annual) + ' annual)',
    intFmt(comped) + ' comped',
    intFmt(trial) + ' on trial',
    intFmt(lapsed) + ' lapsed',
  ];
  if (billing) summaryParts.push(intFmt(billing) + ' with a billing issue');
  wrap.append(el('div', { class: 'card', style: 'margin-bottom:12px' },
    el('p', { style: 'margin:0' }, el('strong', { text: 'Subscribers: ' }), summaryParts.join(' · '),
      ' ', tip('Counted from the list below. Active means a paid subscription that has not expired. Trial means free scans only.'))));

  const search = el('input', { type: 'text', class: 'input-search', placeholder: 'Filter by name or email…', style: 'min-width:220px' });
  search.value = C.usersQuery;
  const countEl = el('p', { class: 'muted small', style: 'margin:8px 0' });
  const tableSlot = el('div', {});
  const planFilter = () => C.usersPlan || 'all';
  const filterTabs = el('div', { class: 'subtabs', role: 'group', 'aria-label': 'Filter by plan' });
  const paintFilterTabs = () => {
    filterTabs.textContent = '';
    for (const [id, text] of PLAN_FILTERS) {
      filterTabs.append(el('button', {
        class: 'subtab' + (planFilter() === id ? ' active' : ''),
        type: 'button',
        onclick: () => { C.usersPlan = id; paintFilterTabs(); renderTable(); },
      }, text));
    }
  };

  const sortableTh = (key, label, cls) => {
    const active = C.usersSort.key === key;
    const arrow = active ? (C.usersSort.dir === 'asc' ? ' ▲' : ' ▼') : '';
    return {
      label,
      cls: (cls || '') + ' sortable',
      node: el('span', {
        onclick: () => {
          if (C.usersSort.key === key) C.usersSort.dir = C.usersSort.dir === 'asc' ? 'desc' : 'asc';
          else C.usersSort = { key, dir: USER_SORTS[key].dir };
          renderTable();
        },
        text: label + arrow,
        style: 'cursor:pointer',
      }),
    };
  };

  const renderTable = () => {
    const q = C.usersQuery.trim().toLowerCase();
    let list = (C.users || []).slice();
    if (q) list = list.filter((u) => (u.email || '').toLowerCase().includes(q) || repName(u).toLowerCase().includes(q));
    list = list.filter((u) => planMatchesFilter(u, planFilter()));
    const s = USER_SORTS[C.usersSort.key] || USER_SORTS.created_at;
    const mul = C.usersSort.dir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const av = s.get(a); const bv = s.get(b);
      const c = s.str ? String(av).localeCompare(String(bv)) : (av - bv);
      return c * mul;
    });
    countEl.textContent = list.length === C.users.length
      ? C.users.length + ' users'
      : list.length + ' of ' + C.users.length + ' users';
    tableSlot.textContent = '';
    if (!list.length) {
      const EMPTY_BY_FILTER = {
        pro: 'No paying subscribers', comped: 'No comped users', trial: 'Nobody on trial',
        lapsed: 'No lapsed subscribers', billing: 'No billing issues',
      };
      tableSlot.append(q
        ? emptyState('No matching users', 'Nobody’s name or email contains “' + C.usersQuery.trim() + '”' +
          (planFilter() === 'all' ? '.' : ' with this plan filter.'))
        : emptyState(EMPTY_BY_FILTER[planFilter()] || 'No matching users', 'Nobody matches this filter right now.'));
      return;
    }
    tableSlot.append(buildTable(
      [
        sortableTh('name', 'Name'),
        sortableTh('email', 'Email'),
        sortableTh('plan', 'Plan'),
        sortableTh('department', 'Department'),
        sortableTh('created_at', 'Joined'),
        sortableTh('last_active', 'Last active'),
        sortableTh('deal_count', 'Deals', 'num'),
        sortableTh('volume_sum', 'Volume', 'num'),
        sortableTh('scans_30d', 'Scans 30d', 'num'),
        { label: 'Scans 24h', cls: 'num', tip: 'Pages scanned in the last 24 hours, against this user’s daily cap. One scan is one page read successfully.' },
        sortableTh('last_scan_at', 'Last scan'),
      ],
      list.map((u) => ({
        rowClass: 'clickable',
        onclick: () => nav('user/' + u.user_id + '/overview'),
        cells: [
          repName(u) ? el('span', {}, repName(u)) : el('span', { class: 'muted' }, u.email || '—'),
          el('span', {}, u.email || '—', userBadges(u, true)),
          u.plan_summary ? planKindBadge(u.plan_summary, u.free_scans) : (planBadge(u.plan) || 'Standard'),
          departmentLabel(u.department) || '',
          relTimeEl(u.created_at),
          relTimeEl(lastActive(u)),
          intFmt(u.deal_count),
          money(u.volume_sum),
          intFmt(u.scans_30d),
          intFmt(u.scans_24h == null ? 0 : u.scans_24h) + ' / ' + capOf(u),
          relTimeEl(u.last_scan_at),
        ],
      }))));
  };

  search.addEventListener('input', () => { C.usersQuery = search.value; renderTable(); });
  paintFilterTabs();
  wrap.append(el('div', { class: 'row', style: 'margin-bottom:4px' }, search, filterTabs), countEl, tableSlot);
  renderTable();
  return wrap;
}

// ---------------------------------------------------------------------------
// USER DETAIL (Overview / Deals / Activity / Deleted)
// ---------------------------------------------------------------------------
function detailRow() {
  const d = state.detail;
  const cached = (C.users || []).find((u) => u.user_id === d.userId);
  const fromDetail = d.data && d.data.aggregates && d.data.aggregates.user_id ? d.data.aggregates : null;
  return Object.assign({}, cached || {}, fromDetail || {});
}

function viewUserDetail() {
  const d = state.detail;
  if (!d) return el('div', {});
  const row = detailRow();
  const wrap = el('div', {});

  wrap.append(el('button', { class: 'btn-link', onclick: () => nav('users') }, '← All users'));

  if (d.deleted) {
    const counts = (d.deleted && typeof d.deleted === 'object') ? d.deleted : {};
    return el('div', {},
      el('button', { class: 'btn-link', onclick: () => nav('users') }, '← All users'),
      el('div', { class: 'card', style: 'margin-top:16px' },
        el('h2', { text: 'User deleted' }),
        el('p', { text: (row.email || 'The account') + ' has been permanently deleted.' }),
        el('ul', {}, Object.entries(counts).map(([k, v]) => el('li', { text: humanize(k) + ': ' + v }))),
        el('button', { class: 'btn', onclick: () => { state.detail = null; loadUsers(true); nav('users'); } }, 'Back to users')));
  }

  wrap.append(el('div', { class: 'page-head', style: 'margin-top:10px' },
    el('div', {},
      el('h1', { text: repName(row) || row.email || d.userId }),
      repName(row) && row.email ? el('p', { class: 'muted', style: 'margin:2px 0 0', text: row.email }) : null),
    el('span', {}, userBadges(row))));
  if (d.error) wrap.append(el('p', { class: 'msg msg-err', text: 'Could not load details: ' + d.error }));

  const tabs = [['overview', 'Overview'], ['deals', 'Deals'], ['activity', 'Activity'], ['deleted', 'Deleted']];
  wrap.append(el('div', { class: 'subtabs' }, tabs.map(([id, label]) =>
    el('button', { class: 'subtab' + (d.tab === id ? ' active' : ''), onclick: () => nav('user/' + d.userId + '/' + id) }, label))));

  if (d.tab === 'deals') wrap.append(sectionDeals(d));
  else if (d.tab === 'activity') wrap.append(sectionActivity(d));
  else if (d.tab === 'deleted') wrap.append(sectionDeleted(d));
  else wrap.append(sectionOverview(d, row));
  return wrap;
}

function sectionProfileCard(d, row) {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Profile' })));
  // The values this card was loaded with: the save sends only what Austin
  // changed, each with its loaded value, so a change the rep made since is
  // refused (409) rather than overwritten. Not saveable until user_detail
  // has loaded for this person (and never after a failed load).
  const loaded = { first_name: row.first_name || null, last_name: row.last_name || null, department: row.department || null };
  const ready = !!(d.data && d.data.aggregates && d.data.aggregates.user_id) && !d.error;
  const firstIn = el('input', { type: 'text', maxlength: '60', autocomplete: 'off', value: row.first_name || '' });
  const lastIn = el('input', { type: 'text', maxlength: '60', autocomplete: 'off', value: row.last_name || '' });
  const deptSel = el('select', {});
  const items = departmentItems();
  // a department is never cleared: the blank choice only shows while none is set
  if (!loaded.department) deptSel.append(el('option', { value: '', text: '' }));
  for (const it of items) deptSel.append(el('option', { value: it.id, text: it.label }));
  // a department the config no longer lists stays selectable
  if (loaded.department && !items.some((it) => it.id === loaded.department)) {
    deptSel.append(el('option', { value: loaded.department, text: loaded.department }));
  }
  deptSel.value = loaded.department || '';
  const saveBtn = el('button', { class: 'btn btn-primary btn-small' }, 'Save profile');
  const msg = el('p', { class: 'msg' });
  // a name that had a value cannot be emptied, and Save stays off until
  // something actually differs from what was loaded
  const sync = () => {
    const emptied = (loaded.first_name && !firstIn.value.trim()) || (loaded.last_name && !lastIn.value.trim());
    const edited = firstIn.value.trim() !== (loaded.first_name || '')
      || lastIn.value.trim() !== (loaded.last_name || '')
      || (!!deptSel.value && deptSel.value !== (loaded.department || ''));
    saveBtn.disabled = !ready || !!emptied || !edited;
  };
  firstIn.addEventListener('input', sync);
  lastIn.addEventListener('input', sync);
  deptSel.addEventListener('change', sync);
  sync();
  saveBtn.addEventListener('click', async () => {
    const send = { user_id: d.userId, expected: {} };
    const f = firstIn.value.trim(); const l = lastIn.value.trim();
    if (f !== (loaded.first_name || '')) { send.first_name = f; send.expected.first_name = loaded.first_name; }
    if (l !== (loaded.last_name || '')) { send.last_name = l; send.expected.last_name = loaded.last_name; }
    if (deptSel.value && deptSel.value !== (loaded.department || '')) { send.department = deptSel.value; send.expected.department = loaded.department; }
    saveBtn.disabled = true;
    setMsg(msg, 'info', 'Saving…');
    try {
      const resp = await adminApi('set_user_profile', send);
      const p = (resp && resp.profile) || {};
      const apply = (r) => { r.first_name = p.first_name || null; r.last_name = p.last_name || null; r.department = p.department || null; };
      apply(row);
      if (d.data && d.data.aggregates && d.data.aggregates.user_id) apply(d.data.aggregates);
      const cached = (C.users || []).find((x) => x.user_id === d.userId);
      if (cached) apply(cached);
      if (state.cache && state.cache.users) {
        const u = state.cache.users.find((x) => x.user_id === d.userId);
        if (u) apply(u);
      }
      setMsg(msg, 'ok', '');
      toast('ok', 'Profile saved.');
      render();
    } catch (e) {
      if (e.handled) return;
      if (e.code === 'stale') {
        toast('err', 'This rep changed their profile. Reloaded.');
        d.data = null;
        loadUsers(true);
        loadDetail(d.userId);
        render();
        return;
      }
      setMsg(msg, 'err', e.message);
      sync();
    }
  });
  card.append(
    el('div', { class: 'row' },
      el('div', { class: 'field' }, el('label', { text: 'First name' }), firstIn),
      el('div', { class: 'field' }, el('label', { text: 'Last name' }), lastIn),
      el('div', { class: 'field' }, el('label', { text: 'Department' }), deptSel)),
    el('p', { class: 'field-hint', text: 'Changing a department never changes this rep’s rates.' }),
    el('div', { class: 'btn-row' }, saveBtn), msg);
  return card;
}

function sectionOverview(d, row) {
  const isAdmin = !!row.is_admin;
  const adminTip = 'Admin accounts cannot be banned or deleted';
  const root = el('div', { class: 'stack' });

  // -- plan, usage, RevenueCat history, plan history (get_user_detail) --
  root.append(sectionPlanCard(d, row), sectionUsageCard(d), sectionRcEventsCard(d), sectionPlanHistoryCard(d));

  // -- aggregates --
  const a = Object.assign({}, row, (d.data && d.data.aggregates) || {});
  const aggCard = el('div', { class: 'card' });
  const items = [
    ['Joined', fmtDateTime(a.created_at)],
    ['Last sign-in', fmtDateTime(a.last_sign_in_at)],
    ['Last deal', fmtDateTime(a.last_deal_at)],
    ['Deals', intFmt(a.deal_count)],
    ['Volume', money(a.volume_sum)],
    ['Scans 30d', intFmt(a.scans_30d)],
    ['Scans 24h', intFmt(a.scans_24h == null ? 0 : a.scans_24h) + ' / ' + capOf(a)],
    ['Tokens in (30d)', intFmt(a.input_tokens_30d)],
    ['Tokens out (30d)', intFmt(a.output_tokens_30d)],
  ];
  if (a.banned && a.banned_until) items.push(['Banned until', fmtDateTime(a.banned_until)]);
  aggCard.append(el('dl', { class: 'agg-grid' }, items.map(([k, v]) =>
    el('div', { class: 'agg-item' }, el('dt', { text: k }), el('dd', { text: v })))));
  root.append(aggCard);

  // -- profile (R19: first name, last name, department) --
  root.append(sectionProfileCard(d, row));

  // -- admin note --
  const noteCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Admin note' }),
      tip('A private operator note about this user. Only admins ever see it.')));
  const noteArea = el('textarea', { rows: '3', style: 'width:100%', placeholder: 'Private operator note for this user' });
  const noteFromDetail = d.data && d.data.aggregates && typeof d.data.aggregates.note === 'string'
    ? d.data.aggregates.note : null;
  noteArea.value = noteFromDetail != null ? noteFromDetail : (typeof row.note === 'string' ? row.note : '');
  const noteMsg = el('p', { class: 'msg' });
  const noteSave = el('button', { class: 'btn btn-primary btn-small' }, 'Save note');
  noteSave.addEventListener('click', async () => {
    noteSave.disabled = true;
    setMsg(noteMsg, 'info', 'Saving…');
    try {
      await adminApi('set_user_note', { user_id: d.userId, note: noteArea.value });
      row.note = noteArea.value;
      if (C.users) {
        const u = C.users.find((x) => x.user_id === d.userId);
        if (u) u.note = noteArea.value;
      }
      setMsg(noteMsg, 'ok', noteArea.value.trim() ? 'Note saved.' : 'Note cleared.');
    } catch (e) {
      if (!e.handled) setMsg(noteMsg, 'err', e.message);
    }
    noteSave.disabled = false;
  });
  noteCard.append(noteArea, el('div', { class: 'btn-row' }, noteSave), noteMsg);
  root.append(noteCard);

  // -- export + integrity --
  const exportCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Export & checks' }),
      tip('Download everything stored for this user, or run the data consistency checks on just their book.')));
  const expMsg = el('p', { class: 'msg' });
  const expJson = el('button', { class: 'btn btn-small' }, '⬇ Everything (JSON)');
  const expCsv = el('button', { class: 'btn btn-small' }, '⬇ Deals (CSV)');
  const runCheck = el('button', { class: 'btn btn-small' }, '✓ Run integrity check');
  const nameStub = (row.email || d.userId).replace(/[^a-z0-9.@-]+/gi, '_');
  const dateStub = new Date().toISOString().slice(0, 10);
  async function doExport(kind) {
    expJson.disabled = expCsv.disabled = true;
    setMsg(expMsg, 'info', 'Building export…');
    try {
      const resp = await adminApi('export_user', { user_id: d.userId });
      if (kind === 'json') {
        downloadBlob('dealtracker-' + nameStub + '-' + dateStub + '.json', 'application/json', JSON.stringify(resp, null, 2));
      } else {
        downloadBlob('deals-' + nameStub + '-' + dateStub + '.csv', 'text/csv', toCSV(resp.deals || []));
      }
      setMsg(expMsg, 'ok', 'Export downloaded (' + intFmt((resp.deals || []).length) + ' deals).');
    } catch (e) {
      if (!e.handled) setMsg(expMsg, 'err', e.message);
    }
    expJson.disabled = expCsv.disabled = false;
  }
  expJson.addEventListener('click', () => doExport('json'));
  expCsv.addEventListener('click', () => doExport('csv'));

  const integritySlot = el('div', {});
  runCheck.addEventListener('click', async () => {
    runCheck.disabled = true;
    integritySlot.textContent = '';
    integritySlot.append(skeletonRows(4, 20));
    try {
      const resp = await adminApi('integrity_check', { user_id: d.userId });
      integritySlot.textContent = '';
      integritySlot.append(renderIntegrityChecks(resp, false));
    } catch (e) {
      integritySlot.textContent = '';
      if (!e.handled) integritySlot.append(el('p', { class: 'msg msg-err', text: e.message }));
    }
    runCheck.disabled = false;
  });
  exportCard.append(el('div', { class: 'btn-row' }, expJson, expCsv, runCheck), expMsg, integritySlot);
  root.append(exportCard);

  // -- scan cap / pause --
  const capCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Daily scan cap' }),
      tip('How many pages this user may scan per rolling 24 hours. One scan is one page read successfully. Empty override means the app-wide default. Pause sets the cap to 0: the user keeps their data but can’t scan.')));
  const defCap = C.config ? C.config.default_daily_scan_cap : undefined;
  const defLabel = 'default' + (defCap != null ? ' (' + defCap + ')' : ' (unknown)');
  const capRow = d.data && d.data.cap;
  let currentCap = capRow && capRow.daily_cap != null ? capRow.daily_cap
    : (row.daily_cap != null ? row.daily_cap : null);
  const currentLabel = el('span', { class: 'strong', text: currentCap != null ? String(currentCap) : defLabel });
  const capMsg = el('p', { class: 'msg' });
  const capInput = el('input', { type: 'number', min: '0', step: '1', class: 'input-small', value: currentCap != null ? String(currentCap) : '', placeholder: 'cap' });
  const capNote = el('input', { type: 'text', placeholder: 'Note (optional)', style: 'flex:1;min-width:140px' });
  const capSave = el('button', { class: 'btn btn-primary btn-small' }, 'Save');
  const capClear = el('button', { class: 'btn btn-small' }, 'Clear to default');
  const pauseBtn = el('button', { class: 'btn btn-small' }, '…');
  const syncPause = () => {
    const paused = currentCap === 0;
    pauseBtn.textContent = paused ? 'Resume scanning' : 'Pause scanning';
    pauseBtn.className = 'btn btn-small' + (paused ? ' btn-primary' : ' btn-danger-outline');
  };
  syncPause();
  async function applyCap(value, noteOverride) {
    capSave.disabled = capClear.disabled = pauseBtn.disabled = true;
    setMsg(capMsg, 'info', 'Saving…');
    try {
      const params = { user_id: d.userId, daily_cap: value };
      const noteVal = noteOverride !== undefined ? noteOverride : capNote.value.trim();
      if (noteVal) params.note = noteVal;
      await adminApi('set_scan_cap', params);
      row.daily_cap = value;
      currentCap = value;
      currentLabel.textContent = value != null ? String(value) : defLabel;
      capInput.value = value != null ? String(value) : '';
      syncPause();
      setMsg(capMsg, 'ok', value === 0 ? 'Scanning paused (cap 0).'
        : value != null ? 'Cap saved.' : 'Override cleared — using the default cap.');
    } catch (e) {
      if (!e.handled) setMsg(capMsg, 'err', e.message);
    }
    capSave.disabled = capClear.disabled = pauseBtn.disabled = false;
  }
  capSave.addEventListener('click', () => {
    const raw = capInput.value.trim();
    if (raw === '') { setMsg(capMsg, 'err', 'Enter a cap, or use “Clear to default”.'); return; }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) { setMsg(capMsg, 'err', 'The cap must be a non-negative whole number.'); return; }
    applyCap(n);
  });
  capClear.addEventListener('click', () => applyCap(null));
  pauseBtn.addEventListener('click', () => {
    const paused = currentCap === 0;
    applyCap(paused ? null : 0, paused ? undefined : 'paused via panel');
  });
  capCard.append(
    el('p', { class: 'small muted' }, 'Current: ', currentLabel),
    el('div', { class: 'row', style: 'margin-top:8px' }, capInput, capNote, capSave, capClear, pauseBtn),
    capMsg);
  root.append(capCard);

  // -- account actions --
  const actCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Account actions' }),
      tip('Ban blocks sign-in (existing sessions can survive up to ~1 hour). The email actions send the standard Supabase emails.')));
  const actMsg = el('p', { class: 'msg' });
  const banBtn = el('button', {
    class: 'btn' + (row.banned ? '' : ' btn-danger-outline'),
    disabled: isAdmin, title: isAdmin ? adminTip : null,
  }, row.banned ? 'Unban user' : 'Ban user');
  banBtn.addEventListener('click', () => {
    const banning = !row.banned;
    confirmModal({
      title: banning ? 'Ban ' + (row.email || 'this user') + '?' : 'Unban ' + (row.email || 'this user') + '?',
      body: banning
        ? 'They will no longer be able to sign in. Their data stays intact. Note: a session they already hold can stay valid for up to ~1 hour.'
        : 'They will be able to sign in again immediately.',
      danger: banning,
      confirmLabel: banning ? 'Ban user' : 'Unban user',
      onConfirm: async () => {
        await adminApi(banning ? 'ban_user' : 'unban_user', { user_id: d.userId });
        row.banned = banning;
        toast('ok', banning ? 'User banned. An existing session may last up to ~1 hour.' : 'User unbanned.');
        render();
      },
    });
  });
  // Success text = WORKFLOW instructions: the emailed 6-digit code's only
  // home is the app's cold-entry path (sign-in → "Have a code from
  // support?"), and any newer send replaces it — the admin needs to know
  // both to walk a rep through it.
  const emailAction = (label, action, okText, tipText) => {
    const btn = el('button', { class: 'btn' }, label);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      setMsg(actMsg, 'info', 'Sending…');
      try {
        await adminApi(action, { email: row.email });
        setMsg(actMsg, 'ok', okText);
      } catch (e) {
        if (!e.handled) setMsg(actMsg, 'err', e.message);
      }
      btn.disabled = false;
    });
    return el('span', { class: 'row', style: 'gap:6px;flex-wrap:nowrap' }, btn, tip(tipText));
  };
  actCard.append(el('div', { class: 'btn-row' },
    banBtn,
    emailAction('Resend confirmation', 'resend_confirmation',
      'Code sent. Tell the rep: sign-in screen → “Have a code from support?” → enter their email + the 6-digit code, choose “New account”. Codes are single-use, expire, and are replaced by any newer send (including the rep tapping resend).',
      'Emails a fresh 6-digit account-confirmation code. The rep enters it in the app: sign-in → “Have a code from support?” → “New account”. Any newer send replaces it.'),
    emailAction('Send password reset', 'send_password_reset',
      'Code sent. Tell the rep: sign-in screen → “Have a code from support?” → enter their email + the 6-digit code, choose “Password reset”. Codes are single-use, expire, and are replaced by any newer send (including the rep tapping resend).',
      'Emails a fresh 6-digit password-reset code. The rep enters it in the app: sign-in → “Have a code from support?” → “Password reset”. Any newer send replaces it.')), actMsg);
  root.append(actCard);

  // -- delete user (typed email confirm — unchanged server contract) --
  const delZone = el('div', { class: 'danger-zone' },
    el('h3', { text: 'Delete user' }),
    el('p', { class: 'small', text: 'Permanently deletes the account, every deal, every scanned image, settings, and audit history. Nothing can be recovered afterwards — the restore tool only works while audit history exists.' }));
  const delBtn = el('button', { class: 'btn btn-danger-outline', style: 'margin-top:10px', disabled: isAdmin, title: isAdmin ? adminTip : null }, 'Delete user…');
  delBtn.addEventListener('click', () => {
    const emailInput = el('input', { type: 'email', placeholder: row.email || 'email', autocomplete: 'off' });
    const confirmBtn = el('button', { class: 'btn btn-danger', disabled: true }, 'Permanently delete');
    const msg = el('p', { class: 'msg' });
    emailInput.addEventListener('input', () => { confirmBtn.disabled = emailInput.value !== row.email; });
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      setMsg(msg, 'info', 'Deleting…');
      try {
        const resp = await adminApi('delete_user', { user_id: d.userId, confirm_email: emailInput.value });
        state.detail.deleted = (resp && resp.deleted) || {};
        C.users = (C.users || []).filter((u) => u.user_id !== d.userId);
        wrapModal.remove();
        render();
      } catch (e) {
        confirmBtn.disabled = emailInput.value !== row.email;
        if (!e.handled) setMsg(msg, 'err', e.message);
      }
    });
    const modal = el('div', { class: 'modal' },
      el('h3', { text: 'Delete ' + (row.email || 'this user') + '?' }),
      el('div', { class: 'modal-body' },
        el('p', { text: 'This permanently deletes the account, all ' + intFmt(row.deal_count) + ' deals, scanned images, settings, and the audit history. It cannot be undone.' }),
        el('label', { class: 'field' }, 'Type the user’s email exactly to confirm:', emailInput)),
      msg,
      el('div', { class: 'modal-actions' },
        el('button', { class: 'btn', onclick: () => wrapModal.remove() }, 'Cancel'),
        confirmBtn));
    const wrapModal = window.DT.openLayer(modal, () => wrapModal.remove());
    emailInput.focus();
  });
  delZone.append(delBtn);
  root.append(delZone);

  // -- recent scan events --
  const evCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Recent scan batches' }),
      tip('This user’s last 50 batches of pages sent to be read: result, model, token spend, and timing. One batch can hold several scans.')));
  if (!d.data) {
    evCard.append(skeletonRows(4, 18));
  } else if (!d.data.events.length) {
    evCard.append(emptyState('No scan batches', 'Scan history appears once this user scans a page. History starts on 2026-07-16.'));
  } else {
    evCard.append(buildTable(
      [{ label: 'When' }, { label: 'Status' }, { label: 'Model' }, { label: 'Tokens in/out', cls: 'num' }, { label: 'Duration', cls: 'num' }, { label: 'Error' }, { label: '' }],
      d.data.events.map((ev) => {
        const meta = ev.meta || {};
        const attempts = Array.isArray(meta.attempts) ? meta.attempts : null;
        const retried = !!(attempts && attempts.some((n) => Number(n) > 1));
        const recovered = Array.isArray(meta.recovered_on_retry) && meta.recovered_on_retry.some(Boolean);
        const lcf = Array.isArray(ev.low_confidence_fields) ? ev.low_confidence_fields : [];
        return {
          cells: [
            relTimeEl(ev.created_at),
            el('span', { title: lcf.length ? 'Low confidence: ' + lcf.join(', ') : null }, statusPill(ev.status)),
            ev.model || '—',
            (ev.input_tokens == null ? '—' : intFmt(ev.input_tokens)) + ' / ' + (ev.output_tokens == null ? '—' : intFmt(ev.output_tokens)),
            fmtDur(ev.duration_ms),
            ev.error_code || '—',
            el('span', {},
              retried ? el('span', { class: 'badge badge-outline', text: 'retried' }) : null,
              recovered ? el('span', { class: 'badge badge-success', text: 'recovered' }) : null),
          ],
        };
      })));
  }
  root.append(evCard);
  return root;
}

// A message that survives the re-render after an action (d.flash[key]).
function flashMsg(d, key) {
  const m = el('p', { class: 'msg' });
  const f = d.flash && d.flash[key];
  if (f) setMsg(m, f.kind, f.text);
  return m;
}

function aggList(items) {
  return el('dl', { class: 'agg-grid' }, items.map(([k, v]) =>
    el('div', { class: 'agg-item' }, el('dt', { text: k }),
      v && v.nodeType ? el('dd', {}, v) : el('dd', { text: v == null ? '—' : String(v) }))));
}

function sectionPlanCard(d, row) {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Plan' }),
      tip('What this user has: a paid subscription, comped access, or free trial scans. Subscription details come from RevenueCat.')));
  const p = d.plan;
  if (!p) { card.append(skeletonRows(3, 18)); return card; }
  if (d.planErr) card.append(el('p', { class: 'msg msg-err', text: 'Could not load the plan: ' + d.planErr }));

  const s = p.plan_summary || null;
  const ent = p.entitlement || {};
  const fs = p.free_scans || {};
  card.append(el('p', { style: 'margin:0 0 10px' }, s ? planKindBadge(s, fs) : 'Unknown'));

  // -- subscription facts --
  const hasSub = !!(ent.product_id || ent.expires_at || ent.purchased_at);
  const items = [];
  if (hasSub) {
    const live = !!s && (s.kind === 'pro' || (s.kind === 'comped' && /also Pro/.test(s.label || '')));
    const endLabel = !live ? 'Ended on'
      : ent.will_renew === true ? 'Renews on'
        : ent.will_renew === false ? 'Ends on' : 'Paid through';
    items.push(['Product', productName(ent.product_id)]);
    items.push(['Store', storeName(ent.store)]);
    items.push(['Purchased', fmtDay(ent.purchased_at)]);
    items.push([endLabel, fmtDay(ent.expires_at)]);
    if (s && s.billing_issue && ent.billing_issue_detected_at) items.push(['Billing issue since', fmtDay(ent.billing_issue_detected_at)]);
    if (ent.environment === 'SANDBOX') items.push(['Environment', 'Sandbox purchase']);
  } else {
    items.push(['Subscription', 'None on record']);
  }
  card.append(aggList(items));
  if (p.rc_customer_url) {
    card.append(el('p', { class: 'small', style: 'margin:10px 0 0' },
      el('a', { href: p.rc_customer_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in RevenueCat ↗')));
  }

  // -- refresh from RevenueCat --
  const refreshBtn = el('button', { class: 'btn btn-small', type: 'button' }, '↻ Refresh from RevenueCat');
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Checking RevenueCat…';
    try {
      const r = await adminApi('refresh_from_rc', { user_id: d.userId });
      if (!r || r.found === false) {
        d.flash.refresh = { kind: 'info', text: 'No RevenueCat customer found' };
      } else if (!Array.isArray(r.changed) || !r.changed.length) {
        d.flash.refresh = { kind: 'ok', text: 'Already up to date' };
      } else {
        const words = [...new Set(r.changed.map((c) => rcFieldWord(c.field)))];
        d.flash.refresh = { kind: 'ok', text: 'Updated: ' + words.join(', ') };
      }
    } catch (e) {
      if (e.handled) return;
      d.flash.refresh = e.code === 'refresh_too_soon'
        ? { kind: 'info', text: 'Please wait a few seconds, then try again.' }
        : e.code === 'rc_not_configured'
          ? { kind: 'err', text: 'RevenueCat refresh is not set up yet: the server has no RevenueCat API key.' }
          : { kind: 'err', text: e.message };
    }
    await loadPlanDetail(d.userId);
  });
  card.append(el('div', { class: 'btn-row', style: 'margin-top:12px' }, refreshBtn,
    tip('Reads this user’s subscription straight from RevenueCat and fixes anything the server has wrong. It never changes comped status or the free scan override.')),
  flashMsg(d, 'refresh'));

  // -- comp / un-comp (set_entitlement) --
  const currentPlan = typeof ent.plan === 'string' ? ent.plan : (row.plan || 'standard');
  const planSel = el('select', { 'aria-label': 'Plan' },
    el('option', { value: 'standard', text: 'Standard: pays, or uses free scans' }),
    el('option', { value: 'comped', text: 'Comped: free access, never billed' }));
  if (!['standard', 'comped'].includes(currentPlan)) {
    planSel.prepend(el('option', { value: currentPlan, text: currentPlan + ' (current)' })); // unknown ≠ default
  }
  planSel.value = currentPlan;
  const planNote = el('input', { type: 'text', placeholder: 'Why (optional, e.g. “beta tester”)', style: 'flex:1;min-width:160px' });
  if (typeof ent.note === 'string') planNote.value = ent.note;
  const planSave = el('button', { class: 'btn btn-primary btn-small', type: 'button' }, 'Save plan');
  planSave.addEventListener('click', async () => {
    planSave.disabled = true;
    try {
      const params = { user_id: d.userId, plan: planSel.value };
      if (planNote.value.trim()) params.note = planNote.value.trim();
      await adminApi('set_entitlement', params);
      row.plan = planSel.value;
      const u = (C.users || []).find((x) => x.user_id === d.userId);
      if (u) u.plan = planSel.value;
      d.flash.plan = { kind: 'ok', text: 'Plan saved: ' + planWord(planSel.value) + '.' };
      toast('ok', 'Plan set to ' + planWord(planSel.value) + '.');
    } catch (e) {
      if (e.handled) return;
      d.flash.plan = { kind: 'err', text: e.message };
    }
    await loadPlanDetail(d.userId);
  });
  card.append(
    el('h3', { style: 'margin:16px 0 6px' }, 'Comp or un-comp',
      ' ', tip('Comped means free access with no subscription, for testers and friends. It skips the paywall entirely.')),
    el('div', { class: 'row' }, planSel, planNote, planSave),
    flashMsg(d, 'plan'));

  // -- free scan override (set_free_scan_override) --
  const override = fs.override == null ? null : fs.override;
  const ovInput = el('input', {
    type: 'number', min: '0', max: '10000', step: '1', class: 'input-small',
    placeholder: 'none', value: override != null ? String(override) : '', 'aria-label': 'Free scan override',
  });
  const ovSave = el('button', { class: 'btn btn-primary btn-small', type: 'button' }, 'Save');
  const ovClear = el('button', { class: 'btn btn-small', type: 'button', disabled: override == null }, 'Clear');
  const applyOverride = (value) => confirmModal({
    title: value == null ? 'Clear the free scan override?' : 'Set the free scan override to ' + intFmt(value) + '?',
    body: value == null
      ? 'This user goes back to the standard free scan allowance. They have used ' + intFmt(fs.used) + ' free scans so far.'
      : 'This user may use ' + intFmt(value) + ' free scans in total before they need Pro. They have used ' + intFmt(fs.used) + ' so far.',
    confirmLabel: value == null ? 'Clear override' : 'Save override',
    onConfirm: async () => {
      await adminApi('set_free_scan_override', { user_id: d.userId, override: value });
      d.flash.override = { kind: 'ok', text: value == null ? 'Override cleared.' : 'Override saved: ' + intFmt(value) + ' free scans.' };
      await loadPlanDetail(d.userId);
    },
  });
  ovSave.addEventListener('click', () => {
    const raw = ovInput.value.trim();
    const n = Number(raw);
    if (raw === '' || !Number.isInteger(n) || n < 0 || n > 10000) {
      d.flash.override = { kind: 'err', text: 'Enter a whole number from 0 to 10,000, or use Clear.' };
      render();
      return;
    }
    applyOverride(n);
  });
  ovClear.addEventListener('click', () => applyOverride(null));
  card.append(
    el('h3', { style: 'margin:16px 0 6px' }, 'Free scan override',
      ' ', tip('How many free scans this user gets in total before they need Pro. Clear it for the standard allowance. Comped and paying users are never limited.')),
    el('p', { class: 'small muted', style: 'margin:0 0 6px' },
      'Current allowance: ', el('span', { class: 'strong', text: intFmt(fs.cap) }),
      override != null ? ' (override)' : ' (standard)'),
    el('div', { class: 'row' }, ovInput, ovSave, ovClear),
    flashMsg(d, 'override'));
  return card;
}

function sectionUsageCard(d) {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Usage' }),
      tip('One scan is one page read successfully. Free scans used counts every scan this user has ever made.')));
  const p = d.plan;
  if (!p) { card.append(skeletonRows(2, 18)); return card; }
  const scans = p.scans || {};
  const fs = p.free_scans || {};
  const kind = p.plan_summary && p.plan_summary.kind;
  const unlimited = kind === 'pro' || kind === 'comped';
  card.append(aggList([
    ['Scans, last 30 days', intFmt(scans.d30)],
    ['Scans, all time', intFmt(scans.all_time)],
    ['Free scans used', intFmt(fs.used) + ' of ' + intFmt(fs.cap) + (fs.override != null ? ' (override)' : '') +
      (unlimited ? ', not limited on this plan' : '')],
    ['Deals', intFmt(p.deals_total)],
    ['Last scan', p.last_scan_at ? relTimeEl(p.last_scan_at) : 'Never'],
    ['Joined', fmtDateTime(p.created_at)],
    ['Last active', fmtDateTime(p.last_active)],
  ]));
  return card;
}

function sectionRcEventsCard(d) {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'RevenueCat events' }),
      tip('The last 25 messages RevenueCat sent about this user’s subscription, and whether each one was applied.')));
  const p = d.plan;
  if (!p) { card.append(skeletonRows(2, 18)); return card; }
  const events = Array.isArray(p.rc_events) ? p.rc_events : [];
  if (!events.length) {
    card.append(emptyState('No RevenueCat events recorded yet', 'Purchases, renewals and cancellations appear here as RevenueCat sends them.'));
    return card;
  }
  card.append(buildTable(
    [{ label: 'Event' }, { label: 'Environment' }, { label: 'Happened' }, { label: 'Received' }, { label: 'Status' }],
    events.map((ev) => {
      const status = rcEventStatus(ev);
      const cls = status === 'Applied' ? 'badge-success'
        : /will retry/.test(status) ? 'badge-warning' : 'badge-neutral';
      return {
        cells: [rcEventName(ev.event_type), rcEnvironment(ev.environment), relTimeEl(ev.event_at),
          relTimeEl(ev.received_at), el('span', { class: 'badge ' + cls, text: status })],
      };
    })));
  return card;
}

function sectionPlanHistoryCard(d) {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Plan history' }),
      tip('The last 25 plan changes made in this panel for this user: comps, free scan overrides and RevenueCat refreshes.')));
  const p = d.plan;
  if (!p) { card.append(skeletonRows(2, 18)); return card; }
  const rows = Array.isArray(p.entitlement_actions) ? p.entitlement_actions : [];
  if (!rows.length) {
    card.append(emptyState('No plan changes yet', 'Comps, free scan overrides and RevenueCat refreshes made here will appear in this list.'));
    return card;
  }
  card.append(buildTable(
    [{ label: 'When' }, { label: 'Change' }, { label: 'By' }],
    rows.map((a) => ({ cells: [relTimeEl(a.created_at), adminHistoryText(a), a.actor || '—'] }))));
  return card;
}

function sectionDeals(d) {
  const s = d.deals;
  const root = el('div', {});
  const search = el('input', { type: 'text', placeholder: 'Owner, account #, or deal id…', style: 'min-width:220px;flex:1' });
  search.value = s.query;
  const cancelledSel = el('select', {},
    el('option', { value: 'any', text: 'Cancelled: any' }),
    el('option', { value: 'false', text: 'Non-cancelled' }),
    el('option', { value: 'true', text: 'Cancelled only' }));
  cancelledSel.value = s.cancelled;
  const penderSel = el('select', {},
    el('option', { value: 'any', text: 'Type: any' }),
    el('option', { value: 'true', text: 'Penders' }),
    el('option', { value: 'false', text: 'Full downs' }));
  penderSel.value = s.pender;
  const go = () => {
    s.query = search.value;
    s.cancelled = cancelledSel.value;
    s.pender = penderSel.value;
    s.offset = 0;
    loadDeals(false);
  };
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  cancelledSel.addEventListener('change', go);
  penderSel.addEventListener('change', go);
  root.append(el('div', { class: 'row', style: 'margin-bottom:12px' },
    search, el('button', { class: 'btn btn-primary btn-small', onclick: go }, 'Search'), cancelledSel, penderSel));

  if (s.error) root.append(el('p', { class: 'msg msg-err', text: s.error }));
  if (s.rows === null) { root.append(skeletonRows(6, 22)); return root; }
  if (!s.rows.length) {
    root.append(emptyState(
      s.query || s.cancelled !== 'any' || s.pender !== 'any' ? 'No deals match' : 'No deals yet',
      s.query ? 'Nothing matches that owner, account number, or id with the current filters.' : 'Deals appear here as this rep logs them.'));
    return root;
  }

  root.append(buildTable(
    [{ label: 'Date' }, { label: 'Owner' }, { label: 'Account' }, { label: 'Volume', cls: 'num' }, { label: 'Commission', cls: 'num' }, { label: 'Status' }, { label: 'Entry' }],
    s.rows.map((deal) => ({
      rowClass: 'clickable',
      onclick: () => nav('deal/' + deal.id),
      cells: [
        fmtISODate(deal.deal_date),
        deal.owner_name || '—',
        el('span', { class: 'mono-sm', text: deal.account_number || '—' }),
        money(deal.volume),
        money(deal.commission_amount),
        el('span', {}, dealStatusBadge(deal), sourceBadge(deal.commission_source)),
        deal.entry_method || '—',
      ],
    }))));

  const from = s.offset + 1;
  const to = s.offset + s.rows.length;
  root.append(el('div', { class: 'pager' },
    el('button', { class: 'btn btn-small', disabled: s.offset === 0, onclick: () => { s.offset = Math.max(0, s.offset - 50); loadDeals(false); } }, '‹ Prev'),
    el('span', { text: from + '–' + to + ' of ' + intFmt(s.total) }),
    el('button', { class: 'btn btn-small', disabled: to >= s.total, onclick: () => { s.offset = s.offset + 50; loadDeals(false); } }, 'Next ›')));
  return root;
}

function sectionActivity(d) {
  const s = d.activity;
  const root = el('div', {});
  root.append(el('p', { class: 'muted small', style: 'margin-bottom:10px', text: 'Row history across deals and settings. Field names only here — open a deal to see value-level diffs.' }));
  if (s.error) root.append(el('p', { class: 'msg msg-err', text: s.error }));
  if (s.rows === null) { root.append(skeletonRows(6, 18)); return root; }
  if (!s.rows.length) {
    root.append(emptyState('No recorded activity', 'Every create, edit, and delete on this user’s deals and settings is recorded here. History exists from 2026-07-16.'));
    return root;
  }
  root.append(el('div', { class: 'card' }, el('ul', { class: 'timeline' }, s.rows.map((aRow) => {
    let desc;
    if (aRow.action === 'INSERT') desc = el('span', { class: 'tl-created', text: 'row created' });
    else if (aRow.action === 'DELETE') desc = el('span', { class: 'tl-deleted', text: 'row deleted' });
    else {
      const names = changedFieldNames(aRow);
      const shown = names.slice(0, 12).map(humanize).join(', ');
      const extra = names.length > 12 ? ' +' + (names.length - 12) + ' more' : '';
      desc = el('span', { class: 'tl-fields', text: names.length ? shown + extra : 'no visible field changes' });
    }
    const isDeal = aRow.table_name === 'deals';
    return el('li', {
      class: isDeal ? 'clickable' : null,
      title: isDeal ? 'Open deal' : null,
      onclick: isDeal ? () => nav('deal/' + aRow.row_id) : null,
    },
      el('span', { class: 'tl-time', title: utcStr(aRow.changed_at), text: relTime(aRow.changed_at) }),
      ' ',
      el('span', { class: 'badge badge-neutral', text: aRow.table_name }),
      el('span', { class: 'badge ' + (aRow.action === 'DELETE' ? 'badge-danger' : aRow.action === 'INSERT' ? 'badge-success' : 'badge-outline'), text: aRow.action }),
      ' ', desc);
  }))));
  if (s.nextBefore) {
    root.append(el('div', { class: 'pager' },
      el('button', { class: 'btn btn-small', disabled: s.loadingMore, onclick: () => loadActivity(true) },
        s.loadingMore ? 'Loading…' : 'Load older')));
  }
  return root;
}

function sectionDeleted(d) {
  const s = d.deletedDeals;
  const root = el('div', {});
  root.append(el('p', { class: 'muted small', style: 'margin-bottom:10px', text: 'Deals this rep deleted appear here and can be restored exactly as they were at deletion — same id, same commission source. Deleted photos do not come back — restore recovers the record.' }));
  if (s.error) root.append(el('p', { class: 'msg msg-err', text: s.error }));
  if (s.rows === null) { root.append(skeletonRows(5, 20)); return root; }
  if (!s.rows.length) {
    root.append(emptyState('No deleted deals', 'Deals a rep deletes appear here and can be restored from their audit snapshot.'));
    return root;
  }
  root.append(buildTable(
    [{ label: 'Deleted' }, { label: 'Owner' }, { label: 'Deal date' }, { label: 'Volume', cls: 'num' }, { label: 'Commission', cls: 'num' }, { label: 'Source' }, { label: '' }],
    s.rows.map((r) => ({
      cells: [
        relTimeEl(r.changed_at),
        el('span', {}, r.owner_name || '—', r.cancelled ? el('span', { class: 'badge badge-neutral', text: 'Cancelled' }) : null),
        fmtISODate(r.deal_date),
        money(r.volume),
        money(r.commission_amount),
        sourceBadge(r.commission_source),
        el('button', {
          class: 'btn btn-small',
          onclick: () => confirmModal({
            title: 'Restore this deal?',
            body: el('div', {},
              el('p', { text: 'Restores the deal exactly as it was at deletion — same ID, same commission source, every field verbatim. Deleted photos do not come back — restore recovers the record. The restore itself is recorded in the deal’s history.' }),
              el('p', { class: 'muted small', text: (r.owner_name || 'Unknown owner') + ' · ' + fmtISODate(r.deal_date) + ' · ' + money(r.volume) })),
            confirmLabel: 'Restore deal',
            onConfirm: async () => {
              try {
                const resp = await adminApi('restore_deal', { deal_id: r.row_id });
                s.rows = s.rows.filter((x) => x.row_id !== r.row_id);
                d.deals.rows = null; // deals list is stale now
                toast('ok', resp && resp.image_missing
                  ? 'Deal restored — the record is back, but its photo was removed at deletion and does not come back.'
                  : 'Deal restored.');
                nav('deal/' + ((resp && resp.deal && resp.deal.id) || r.row_id));
              } catch (e) {
                const msgs = {
                  no_snapshot: 'No deletion snapshot exists for this deal.',
                  already_exists: 'A deal with this id already exists — it was likely already restored.',
                };
                throw new Error(msgs[e.code] || e.message);
              }
            },
          }),
        }, 'Restore…'),
      ],
    }))));
  return root;
}

// ---------------------------------------------------------------------------
// DEAL DRAWER (image + replay + read + edit + history)
// ---------------------------------------------------------------------------
function viewDrawer() {
  const dr = state.drawer;
  const editing = !!dr.edit;
  const backdrop = el('div', { class: 'layer-backdrop', style: 'z-index:99', onclick: () => { if (!dr.edit) closeDrawer(); } });
  const panel = el('div', { class: 'drawer' });

  const closeBtn = el('button', {
    class: 'btn btn-small',
    onclick: () => { if (!dr.edit) closeDrawer(); },
    disabled: editing,
    title: editing ? 'Finish or cancel the edit first' : null,
    text: '✕ Close',
  });

  if (!dr.data && !dr.error) {
    panel.append(el('div', { class: 'drawer-head' }, el('h2', { text: 'Deal' }), closeBtn), skeletonRows(8, 20));
    return el('div', {}, backdrop, panel);
  }
  if (dr.error) {
    panel.append(el('div', { class: 'drawer-head' }, el('h2', { text: 'Deal' }), closeBtn),
      el('p', { class: 'msg msg-err', text: dr.error }));
    return el('div', {}, backdrop, panel);
  }

  const deal = dr.data.deal;
  const owners = Array.isArray(deal.owner_names) ? deal.owner_names : [];
  const title = owners.length ? owners.join(', ') : 'Deal';

  panel.append(el('div', { class: 'drawer-head' },
    el('div', {},
      el('h2', { text: title }),
      el('p', { class: 'drawer-sub mono', text: deal.id || '' })),
    el('div', { class: 'btn-row', style: 'margin:0' },
      !editing ? el('button', { class: 'btn btn-primary btn-small', onclick: () => { dr.edit = { values: {}, confirm: '', force: false, msg: '', saving: false }; render(); } }, 'Edit') : null,
      closeBtn)));

  panel.append(el('div', { style: 'margin-bottom:12px' },
    dealStatusBadge(deal), sourceBadge(deal.commission_source),
    el('span', { class: 'badge badge-outline', text: deal.entry_method || '—' })));

  if (editing) panel.append(drawerEdit(dr));
  else panel.append(drawerRead(dr));

  return el('div', {}, backdrop, panel);
}

function drawerRead(dr) {
  const deal = dr.data.deal;
  const root = el('div', {});

  // -- scanned image + replay (three states from get_deal's image_status:
  //    ok → thumbnail; missing → the object is confirmed gone (deleted
  //    in-app, row later restored) with a clear-pointer offer; anything
  //    else → retryable signing hiccup) --
  if (dr.data.image_url || deal.source_image_ref) {
    const imgPanel = el('div', { class: 'deal-image-panel card', style: 'padding:14px' });
    const imageMissing = dr.data.image_status === 'missing';
    if (dr.data.image_url) {
      const img = el('img', { class: 'deal-thumb', src: dr.data.image_url, alt: 'Scanned form', title: 'Click to view full size' });
      img.addEventListener('click', () => openLightbox(dr.data.image_url));
      imgPanel.append(img);
    } else if (imageMissing) {
      const clearBtn = el('button', { class: 'btn btn-small', style: 'margin-top:8px' }, 'Clear stale image pointer');
      clearBtn.addEventListener('click', () => {
        // Plain confirm (no typed word): nulling a pointer at a confirmed-
        // gone object is low-stakes — but it routes through update_deal so
        // it's logged like any deal edit.
        confirmModal({
          title: 'Clear the stale image pointer?',
          confirmLabel: 'Clear pointer',
          body: 'The photo itself is already gone — this only removes the dead reference from the deal record, so this panel and the app (“View Original”) stop advertising an image that doesn’t exist. The change is logged like any deal edit.',
          onConfirm: async () => {
            await adminApi('update_deal', { deal_id: dr.dealId, fields: { source_image_ref: null } });
            toast('ok', 'Stale image pointer cleared.');
            loadDrawer(dr.dealId); // refetch: no-image drawer + the fresh audit row
            if (state.detail) loadDeals(true);
          },
        });
      });
      imgPanel.append(el('div', { style: 'max-width:240px' },
        el('p', { class: 'muted small', text: 'The photo was removed when this deal was deleted — the restore recovered the record, not the image.' }),
        clearBtn));
    } else {
      imgPanel.append(el('p', { class: 'muted small', text: 'Preview couldn’t be created — reopen to retry.' }));
    }
    const side = el('div', { class: 'grow' },
      el('h3', { text: 'Scanned form' }),
      el('p', { class: 'muted small', style: 'margin:4px 0 10px', text: 'The original photo this deal was extracted from. Click it to zoom.' }));
    // Replay downloads the stored object — with the object confirmed gone
    // it cannot succeed, so the button hides in the missing state.
    if (!imageMissing) {
      const replayBtn = el('button', { class: 'btn btn-small', disabled: dr.replayRunning }, dr.replayRunning ? 'Replaying…' : '⟳ Replay extraction');
      replayBtn.addEventListener('click', () => {
        confirmModal({
          title: 'Replay the extraction?',
          body: 'Runs the current production prompt on the stored image and shows the result next to what’s saved — useful for judging whether a re-scan would read better today. Costs roughly $0.01–0.03 in API spend. Nothing about the deal is changed.',
          confirmLabel: 'Run replay',
          onConfirm: async () => {
            dr.replayRunning = true;
            dr.replay = null;
            render();
            try {
              dr.replay = await adminApi('replay_extraction', { deal_id: dr.dealId });
            } catch (e) {
              if (!e.handled) dr.replay = { error: e.message };
            }
            dr.replayRunning = false;
            render();
          },
        });
      });
      side.append(replayBtn);
    }
    imgPanel.append(side);
    root.append(imgPanel);
  }

  if (dr.replayRunning) root.append(el('div', { class: 'card' }, skeletonRows(5, 16)));
  if (dr.replay) root.append(renderReplay(dr));

  for (const [group, cols] of DEAL_GROUPS) {
    root.append(el('h4', { class: 'group-head', text: group }));
    root.append(el('dl', { class: 'agg-grid' }, cols.map((col) =>
      el('div', { class: 'agg-item' },
        el('dt', { text: humanize(col) }),
        el('dd', {
          class: col === 'id' || col === 'user_id' || col === 'scan_event_id' ? 'mono-sm' : null,
          text: readValue(col, deal[col]),
          title: deal[col] != null && typeof deal[col] === 'object' ? truncate(JSON.stringify(deal[col]), 500) : null,
        })))));
  }

  if (deal.scan_event_id) {
    root.append(el('h4', { class: 'group-head', text: 'Scan event' }));
    const ev = dr.data.scan_event;
    if (!ev) {
      root.append(el('p', { class: 'muted small', text: 'Scan event ' + deal.scan_event_id + ' no longer exists (purged).' }));
    } else {
      const items = [
        ['Time', fmtDateTime(ev.created_at)],
        ['Status', ev.status || '—'],
        ['Model', ev.model || '—'],
        ['Prompt', ev.prompt_version || '—'],
        ['Tokens in / out', (ev.input_tokens == null ? '—' : intFmt(ev.input_tokens)) + ' / ' + (ev.output_tokens == null ? '—' : intFmt(ev.output_tokens))],
        ['Duration', fmtDur(ev.duration_ms)],
        ['Error', ev.error_code || '—'],
      ];
      root.append(el('dl', { class: 'agg-grid' }, items.map(([k, v]) =>
        el('div', { class: 'agg-item' }, el('dt', { text: k }), el('dd', { text: v })))));
    }
  }

  root.append(el('h4', { class: 'group-head', text: 'History' }));
  const audit = dr.data.audit || [];
  if (!audit.length) {
    root.append(el('p', { class: 'muted small', text: 'No audit history (predates the audit trigger — history exists from 2026-07-16).' }));
  } else {
    root.append(el('ul', { class: 'timeline' }, audit.map((a) => {
      const li = el('li', {},
        el('span', { class: 'tl-time', title: utcStr(a.changed_at), text: fmtDateTime(a.changed_at) }),
        ' ',
        el('span', { class: 'badge ' + (a.action === 'DELETE' ? 'badge-danger' : a.action === 'INSERT' ? 'badge-success' : 'badge-outline'), text: a.action }));
      if (a.action === 'UPDATE') {
        const names = changedFieldNames(a);
        const oldR = a.old_row || {};
        const newR = a.new_row || {};
        li.append(el('div', { class: 'tl-diffs' }, names.map((k) =>
          el('div', { class: 'tl-diff' },
            el('span', { class: 'tl-field', text: humanize(k) + ': ' }),
            el('span', { class: 'diff-old', text: fmtVal(oldR[k]) }),
            ' → ',
            el('span', { class: 'diff-new', text: fmtVal(newR[k]) })))));
      } else {
        li.append(' ', el('span', {
          class: a.action === 'DELETE' ? 'tl-deleted' : 'tl-created',
          text: a.action === 'DELETE' ? 'row deleted' : 'row created',
        }));
      }
      return li;
    })));
  }
  return root;
}

function renderReplay(dr) {
  const r = dr.replay;
  const card = el('div', { class: 'card' });
  card.append(el('div', { class: 'card-title' }, el('h2', { text: 'Replay result' }),
    tip('What the model reads from the stored image TODAY (left: saved on the deal; right: fresh read). Matching rows are dimmed; differences are highlighted.')));
  if (r.error) {
    card.append(el('p', { class: 'msg msg-err', text: 'Replay failed: ' + r.error }));
    return card;
  }
  card.append(el('div', { class: 'callout callout-info', style: 'margin-bottom:12px' },
    el('div', { class: 'callout-body' },
      el('strong', { text: 'Diagnostic only — nothing was changed' }),
      'Prompt ' + (r.prompt_version || '—') + ' · ' + intFmt(r.input_tokens) + ' in / ' + intFmt(r.output_tokens) + ' out tokens · est. ' + (r.est_cost_usd == null ? '—' : fmtCost(r.est_cost_usd)))));

  const stored = r.stored_fields || {};
  const replayed = r.replayed_fields || {};
  const rows = EXTRACTED_FIELDS.map((f) => {
    const sv = stored[f] === undefined ? null : stored[f];
    const rv = replayed[f] === undefined ? null : replayed[f];
    const match = valueEq(sv, rv);
    return {
      cells: [
        humanize(f),
        el('span', { text: readValue(f, sv) }),
        el('span', { text: readValue(f, rv) }),
      ],
      rowClass: match ? 'match-row' : 'mismatch-row',
      _match: match,
    };
  });
  const tableWrap = buildTable(
    [{ label: 'Field' }, { label: 'Stored on the deal' }, { label: 'Fresh replay' }],
    rows, { noCollapse: true });
  // apply match/mismatch cell classes
  const trs = tableWrap.querySelectorAll('tbody tr');
  trs.forEach((tr, i) => {
    const match = rows[i]._match;
    tr.querySelectorAll('td').forEach((td, j) => { if (j > 0) td.classList.add(match ? 'match' : 'mismatch'); });
  });
  tableWrap.querySelector('table').classList.add('replay-table');
  card.append(tableWrap);
  const diffs = rows.filter((x) => !x._match).length;
  card.append(el('p', { class: 'muted small', style: 'margin-top:8px', text: diffs === 0 ? 'The fresh read matches every stored field exactly.' : diffs + ' field(s) read differently. Stored values may have been hand-corrected after scanning — a difference is not automatically an error.' }));
  return card;
}

function drawerEdit(dr) {
  const deal = dr.data.deal;
  const edit = dr.edit;
  const root = el('div', {});
  const imported = deal.commission_source === 'imported';

  for (const [group, cols] of DEAL_GROUPS) {
    root.append(el('h4', { class: 'group-head', text: group }));
    const grid = el('div', { class: 'edit-grid' });
    for (const col of cols) {
      grid.append(el('label', { class: 'edit-label', text: humanize(col) }));
      if (IMMUTABLE_COLS.includes(col)) {
        grid.append(el('span', { class: 'mono-sm ro-val', text: deal[col] == null ? '—' : String(deal[col]) }));
        continue;
      }
      const t = FIELD_TYPES[col] || 'text';
      const raw = col in edit.values ? edit.values[col] : encodeFieldValue(col, deal[col]);
      let input;
      if (Array.isArray(t)) {
        input = el('select', {}, t.map((opt) =>
          el('option', { value: opt, text: opt === '' ? '(none)' : opt })));
        // unknown ≠ default: a NOT NULL enum that is null (legacy) or holds an
        // out-of-list value renders its ACTUAL state as an extra option — the
        // select must never quietly display a valid-looking choice.
        if (raw === '' && !t.includes('')) {
          input.prepend(el('option', { value: '', text: '(unset)' }));
        } else if (raw !== '' && !t.includes(raw)) {
          input.prepend(el('option', { value: raw, text: raw + ' (current)' }));
        }
        input.value = raw;
      } else if (t === 'bool') {
        input = el('select', {},
          el('option', { value: 'true', text: 'true' }),
          el('option', { value: 'false', text: 'false' }));
        input.value = raw === '' ? 'false' : raw;
        if (raw === '') { input.prepend(el('option', { value: '', text: '(unset)' })); input.value = ''; }
      } else if (t === 'bool-null') {
        input = el('select', {},
          el('option', { value: '', text: '(null)' }),
          el('option', { value: 'true', text: 'true' }),
          el('option', { value: 'false', text: 'false' }));
        input.value = raw;
      } else if (t === 'lines') {
        input = el('textarea', { rows: '3', class: 'edit-area', placeholder: 'one per line' });
        input.value = raw;
      } else if (t === 'json' || t === 'json-array') {
        input = el('textarea', { rows: '4', class: 'edit-area', placeholder: t === 'json-array' ? '[]' : 'null' });
        input.value = raw;
      } else if (t === 'date') {
        input = el('input', { type: 'date' });
        input.value = raw;
      } else if (t === 'number') {
        input = el('input', { type: 'number', step: 'any' });
        input.value = raw;
      } else {
        input = el('input', { type: 'text' });
        input.value = raw;
      }
      const evName = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(evName, () => {
        edit.values[col] = input.value;
        updateFooter();
      });
      if (GUARD_FIELDS.includes(col) && imported) input.classList.add('guard-field');
      grid.append(input);
    }
    root.append(grid);
  }

  const footer = el('div', {});
  if (imported) {
    footer.append(el('div', { class: 'warn-imported' },
      el('strong', { text: 'PAID-TRUTH DEAL: ' }),
      'commission figures are payroll ground truth (§3.11c). Changing money/commission fields requires force and breaks reconciliation if wrong.'));
  } else {
    footer.append(el('div', { class: 'warn-derived' },
      'Server edits do NOT recompute derived fields (volume, commission, pender dates). If you change inputs, update derived fields here yourself — or have the rep edit in-app, which recomputes.'));
  }

  const diffPanel = el('div', { class: 'diff-panel' });
  footer.append(diffPanel);

  let forceRow = null;
  let forceCheck = null;
  if (imported) {
    forceCheck = el('input', { type: 'checkbox' });
    forceCheck.checked = edit.force;
    forceCheck.addEventListener('change', () => { edit.force = forceCheck.checked; updateFooter(); });
    forceRow = el('label', { class: 'force-row' }, forceCheck,
      ' Force this edit (force_imported) — required when changing commission-adjacent fields');
    footer.append(forceRow);
  }

  const confirmInput = el('input', { type: 'text', class: 'confirm-input', placeholder: 'CONFIRM', autocomplete: 'off', spellcheck: 'false' });
  confirmInput.value = edit.confirm;
  const saveBtn = el('button', { class: 'btn btn-danger' }, 'Save changes');
  const cancelBtn = el('button', { class: 'btn', onclick: () => { dr.edit = null; render(); } }, 'Cancel');
  const saveMsg = el('p', { class: 'msg' });
  if (edit.msg) setMsg(saveMsg, 'err', edit.msg);
  confirmInput.addEventListener('input', () => { edit.confirm = confirmInput.value; updateFooter(); });

  function computePending() {
    const pending = {};
    const errors = {};
    for (const col of Object.keys(edit.values)) {
      const res = parseFieldValue(col, edit.values[col]);
      if (res.error) { errors[col] = res.error; continue; }
      const orig = deal[col] === undefined ? null : deal[col];
      if (!valueEq(res.value, orig)) pending[col] = res.value;
    }
    return { pending, errors };
  }

  function updateFooter() {
    const { pending, errors } = computePending();
    const keys = Object.keys(pending);
    const errKeys = Object.keys(errors);
    diffPanel.textContent = '';
    if (!keys.length && !errKeys.length) {
      diffPanel.append(el('p', { class: 'muted small', text: 'No pending changes.' }));
    } else {
      if (keys.length) diffPanel.append(el('p', { class: 'diff-head', text: 'Pending changes (' + keys.length + ')' }));
      for (const k of keys) {
        diffPanel.append(el('div', { class: 'diff-row' },
          el('span', { class: 'tl-field', text: humanize(k) + ': ' }),
          el('span', { class: 'diff-old', text: fmtVal(deal[k] === undefined ? null : deal[k]) }),
          ' → ',
          el('span', { class: 'diff-new', text: fmtVal(pending[k]) }),
          GUARD_FIELDS.includes(k) && imported
            ? el('span', { class: 'badge badge-danger', text: 'guarded' }) : null));
      }
      for (const k of errKeys) {
        diffPanel.append(el('div', { class: 'diff-row' },
          el('span', { class: 'tl-field', text: humanize(k) + ': ' }),
          el('span', { class: 'msg-err', text: errors[k] })));
      }
    }
    const guardTouched = imported && keys.some((k) => GUARD_FIELDS.includes(k));
    if (forceRow) forceRow.classList.toggle('force-needed', guardTouched && !edit.force);
    saveBtn.disabled = edit.saving || !keys.length || errKeys.length > 0 || edit.confirm !== 'CONFIRM';
    return { pending, errors };
  }

  saveBtn.addEventListener('click', async () => {
    const { pending, errors } = updateFooter();
    if (Object.keys(errors).length || !Object.keys(pending).length || edit.confirm !== 'CONFIRM') return;
    edit.saving = true;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    setMsg(saveMsg, 'info', 'Saving…');
    const params = { deal_id: dr.dealId, fields: pending };
    if (edit.force) params.force_imported = true;
    try {
      const resp = await adminApi('update_deal', params);
      dr.data.deal = (resp && resp.deal) || dr.data.deal;
      dr.edit = null;
      toast('ok', 'Deal saved.');
      render();
      refreshDrawerQuiet(dr);       // pull the fresh audit row
      if (state.detail) loadDeals(true); // keep the table behind in sync
    } catch (e) {
      edit.saving = false;
      cancelBtn.disabled = false;
      if (e.handled) return;
      const msgs = {
        imported_guard: 'Blocked: this deal’s commission figures are imported payroll truth. Check the force box to proceed (imported_guard).',
        unknown_field: 'The server rejected a field name (unknown_field): ' + e.message,
        immutable_field: 'id and user_id can never be edited (immutable_field).',
        invalid_value: 'A value doesn’t fit its column: ' + e.message,
        deal_not_found: 'This deal no longer exists — it may have been deleted.',
      };
      edit.msg = msgs[e.code] || e.message;
      setMsg(saveMsg, 'err', edit.msg);
      updateFooter();
    }
  });

  footer.append(el('div', { class: 'row', style: 'margin-top:4px' },
    el('span', { class: 'muted small', text: 'Type CONFIRM to enable Save:' }),
    confirmInput, saveBtn, cancelBtn));
  footer.append(saveMsg);
  root.append(footer);
  updateFooter();
  return root;
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function statsBlank(key) {
  return {
    date: key, total: 0, success: 0, parse_fail: 0, api_fail: 0,
    blocked_quota: 0, blocked_kill_switch: 0, blocked_budget: 0, recovered_count: 0,
    input_tokens: 0, output_tokens: 0, est_cost_usd: null,
  };
}

// Blocked cell: the derived TOTAL (total − success − failures, so an unknown
// future blocked status still counts) with a compact per-reason subline from
// the named counters; "other" appears only if the named ones don't cover it.
function blockedCell(total, quota, kill, budget) {
  const cell = el('span', {}, intFmt(total));
  if (total > 0) {
    const parts = [];
    if (quota) parts.push('quota ' + intFmt(quota));
    if (kill) parts.push('switch ' + intFmt(kill));
    if (budget) parts.push('budget ' + intFmt(budget));
    const other = total - quota - kill - budget;
    if (other > 0) parts.push('other ' + intFmt(other));
    if (parts.length) cell.append(el('span', { class: 'cell-sub', text: parts.join(' · ') }));
  }
  return cell;
}

function viewStats() {
  const wrap = el('div', {});
  wrap.append(el('div', { class: 'page-head' },
    el('h1', { text: 'Stats' }),
    el('button', { class: 'btn btn-small', onclick: () => { loadStats(true); loadHealth(true); } }, '↻ Refresh')));
  wrap.append(purpose('Scanning volume, quality, and cost over the last 30 days. All day buckets are UTC.'));
  if (C.statsErr) wrap.append(el('p', { class: 'msg msg-err', text: C.statsErr }));
  if (C.stats === null) {
    wrap.append(el('div', { class: 'skeleton skel-block' }), skeletonRows(6, 20));
    return wrap;
  }

  const rows = zeroFillDays(C.stats, 30, 'date', statsBlank).map((r) => ({
    date: r.date,
    total: num(r.total),
    success: num(r.success),
    failures: num(r.parse_fail) + num(r.api_fail),
    // "blocked" = everything that isn't success or a failure, so an unknown
    // future blocked status is never silently dropped; the named counters
    // below feed the per-reason breakdown subline.
    blocked: Math.max(0, num(r.total) - num(r.success) - num(r.parse_fail) - num(r.api_fail)),
    blocked_quota: num(r.blocked_quota),
    blocked_kill_switch: num(r.blocked_kill_switch),
    blocked_budget: num(r.blocked_budget),
    recovered: num(r.recovered_count != null ? r.recovered_count : r.recovered),
    tokens_in: num(r.input_tokens),
    tokens_out: num(r.output_tokens),
    est_cost_usd: r.est_cost_usd == null ? null : Number(r.est_cost_usd),
  }));

  wrap.append(el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Scan outcomes' }),
      tip('Per UTC day: successful scans, failed scans (parse or API errors), and blocked attempts (quota, kill switch, or budget).')),
    lineChart([
      { label: 'Success', color: 'var(--success)', area: true, points: rows.map((r) => ({ x: r.date, y: r.success })) },
      { label: 'Failures', color: 'var(--danger)', points: rows.map((r) => ({ x: r.date, y: r.failures })) },
      { label: 'Blocked', color: 'var(--warning)', points: rows.map((r) => ({ x: r.date, y: r.blocked })) },
    ], { height: 210 })));

  const totals = rows.reduce((acc, r) => {
    acc.total += r.total; acc.success += r.success; acc.failures += r.failures;
    acc.blocked += r.blocked; acc.recovered += r.recovered;
    acc.bQuota += r.blocked_quota; acc.bKill += r.blocked_kill_switch; acc.bBudget += r.blocked_budget;
    acc.tokens_in += r.tokens_in; acc.tokens_out += r.tokens_out;
    if (r.est_cost_usd != null) { acc.cost += r.est_cost_usd; acc.hasCost = true; }
    return acc;
  }, { total: 0, success: 0, failures: 0, blocked: 0, bQuota: 0, bKill: 0, bBudget: 0, recovered: 0, tokens_in: 0, tokens_out: 0, cost: 0, hasCost: false });

  const tfoot = el('tfoot', {}, el('tr', {},
    el('th', { text: 'Total' }),
    el('td', { class: 'num', text: intFmt(totals.total) }),
    el('td', { class: 'num', text: intFmt(totals.success) }),
    el('td', { class: 'num', text: intFmt(totals.failures) }),
    el('td', { class: 'num' }, blockedCell(totals.blocked, totals.bQuota, totals.bKill, totals.bBudget)),
    el('td', { class: 'num', text: intFmt(totals.recovered) }),
    el('td', { class: 'num', text: intFmt(totals.tokens_in) }),
    el('td', { class: 'num', text: intFmt(totals.tokens_out) }),
    el('td', { class: 'num', text: totals.hasCost ? fmtCost(totals.cost) : '—' })));

  const dayTable = buildTable(
    [
      { label: 'Day (UTC)' },
      { label: 'Total', cls: 'num' },
      { label: 'Success', cls: 'num' },
      { label: 'Failures', cls: 'num', tip: 'Scans that ran but produced no usable result — parse failures plus API errors.' },
      { label: 'Blocked', cls: 'num', tip: 'Attempts stopped before running: daily quota, the kill switch, or the monthly budget. The subline splits the reasons.' },
      { label: 'Recovered', cls: 'num', tip: 'Images that failed once and succeeded on the automatic retry.' },
      { label: 'Tokens in', cls: 'num' },
      { label: 'Tokens out', cls: 'num' },
      { label: 'Est. cost', cls: 'num', tip: 'Estimated Claude spend from token counts at current pricing. “—” = a day with usage the pricing map couldn’t cost.' },
    ],
    // NEWEST FIRST — today (where fresh activity lands, e.g. the blocked
    // drills) must be the first row, not buried 30 rows deep in the scroll.
    // The chart above stays chronological; `rows` order is untouched.
    rows.slice().reverse().map((r) => ({
      cells: [r.date, intFmt(r.total), intFmt(r.success), intFmt(r.failures),
        blockedCell(r.blocked, r.blocked_quota, r.blocked_kill_switch, r.blocked_budget),
        intFmt(r.recovered), intFmt(r.tokens_in), intFmt(r.tokens_out),
        r.est_cost_usd == null ? (r.total ? '—' : '') : fmtCost(r.est_cost_usd)],
    })), { tfoot });
  wrap.append(el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Per-day detail' })), dayTable));

  // ---- health ----
  wrap.append(el('h2', { style: 'margin:24px 0 4px', text: 'Health' }));
  wrap.append(purpose('How well extraction is working: speed percentiles, per-prompt success rates, and the latest failures.'));
  if (C.healthErr) wrap.append(el('p', { class: 'msg msg-err', text: C.healthErr }));
  if (C.health === null) { wrap.append(skeletonRows(5, 20)); return wrap; }
  const h = C.health;

  const hDaily = zeroFillDays(h.daily, 30, 'date', (key) => ({
    date: key, total: 0, success: 0, parse_fail: 0, api_fail: 0,
    blocked_quota: 0, blocked_kill_switch: 0, blocked_budget: 0, recovered_count: 0,
    p50_duration_ms: null, p95_duration_ms: null,
  }));

  wrap.append(el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Extraction latency' }),
      tip('How long the model call takes per scan. p50 = a typical scan; p95 = the slow ones. Gaps are days with no scans.')),
    lineChart([
      { label: 'p50', color: 'var(--accent)', points: hDaily.map((r) => ({ x: r.date, y: num(r.p50_duration_ms) / 1000 })) },
      { label: 'p95', color: 'var(--warning)', points: hDaily.map((r) => ({ x: r.date, y: num(r.p95_duration_ms) / 1000 })) },
    ], { height: 180, yFormat: (v) => v.toFixed(1) + 's' })));

  const vCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'By prompt version × model' }),
      tip('Success rate per prompt/model combination — the number to watch when the prompt or model changes.')));
  if (!h.by_version.length) {
    vCard.append(emptyState('No scan events in the window', 'This fills in once scans run.'));
  } else {
    vCard.append(buildTable(
      [{ label: 'Prompt' }, { label: 'Model' }, { label: 'Total', cls: 'num' }, { label: 'Success rate', cls: 'num' }, { label: 'Recovered', cls: 'num' }, { label: 'Avg tokens in', cls: 'num' }, { label: 'Avg tokens out', cls: 'num' }],
      h.by_version.map((v) => ({
        cells: [v.prompt_version || '—', v.model || '—', intFmt(v.total), pctFmt(v.success_rate),
          intFmt(v.recovered_count), intFmt(v.avg_input_tokens), intFmt(v.avg_output_tokens)],
      }))));
  }
  wrap.append(vCard);

  const fCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Recent failures (last 25, all time)' })));
  if (!h.recent_failures.length) {
    fCard.append(emptyState('No failures recorded', 'Failed and blocked scans appear here with their error code.'));
  } else {
    fCard.append(buildTable(
      [{ label: 'When' }, { label: 'User' }, { label: 'Status' }, { label: 'Error' }, { label: 'Duration', cls: 'num' }],
      h.recent_failures.map((r) => ({
        cells: [relTimeEl(r.created_at), r.email || '—', statusPill(r.status), r.error_code || '—', fmtDur(r.duration_ms)],
      }))));
  }
  wrap.append(fCard);
  return wrap;
}

// ---------------------------------------------------------------------------
// TOOLS (Integrity · Storage · Data)
// ---------------------------------------------------------------------------
function viewTools() {
  const wrap = el('div', {});
  wrap.append(el('div', { class: 'page-head' }, el('h1', { text: 'Tools' })));
  wrap.append(purpose('Deeper maintenance: data consistency checks across every account, storage cleanup, database housekeeping, and importing a rep’s Westgate history.'));

  const tabs = [['integrity', 'Integrity'], ['storage', 'Storage'], ['data', 'Data'], ['import', 'Import']];
  wrap.append(el('div', { class: 'subtabs' }, tabs.map(([id, label]) =>
    el('button', { class: 'subtab' + (state.toolsTab === id ? ' active' : ''), onclick: () => nav('tools/' + id) }, label))));

  // The deal drawer layers over the tools base route: read the job id from
  // whichever route is actually the tools one.
  const base = state.route.name === 'deal' ? (state.baseRoute || state.route) : state.route;
  if (state.toolsTab === 'storage') wrap.append(toolsStorage());
  else if (state.toolsTab === 'data') wrap.append(toolsData());
  else if (state.toolsTab === 'import') wrap.append(base.args[1] === 'preview' ? toolsImportPreview() : base.args[1] ? toolsImportDetail(base.args[1]) : toolsImport());
  else wrap.append(toolsIntegrity());
  return wrap;
}

function toolsIntegrity() {
  const root = el('div', {});
  root.append(el('p', { class: 'muted small', style: 'margin-bottom:12px;max-width:70ch' },
    'Runs read-only consistency checks over every deal in the database, derived from the app’s business rules. Nothing is changed — each finding is a review item, and some (like the chargeback list) are expected data, not errors.'));
  const runBtn = el('button', { class: 'btn btn-primary', disabled: C.integrityRunning }, C.integrityRunning ? 'Running…' : '✓ Run all checks');
  runBtn.addEventListener('click', runIntegrityGlobal);
  root.append(el('div', { class: 'row', style: 'margin-bottom:14px' }, runBtn,
    C.integrity ? el('span', { class: 'muted small', text: intFmt(C.integrity.total_deals) + ' deals examined' }) : null));
  if (C.integrityErr) root.append(el('p', { class: 'msg msg-err', text: C.integrityErr }));
  if (C.integrityRunning) { root.append(skeletonRows(5, 26)); return root; }
  if (!C.integrity) {
    root.append(emptyState('Not run yet', 'Click “Run all checks” to examine every deal. Takes a few seconds.'));
    return root;
  }
  root.append(renderIntegrityChecks(C.integrity, true));
  return root;
}

// Shared integrity renderer (Tools global run + per-user run). Rows grouped
// by user when global.
function renderIntegrityChecks(resp, groupByUser) {
  const emailById = new Map((C.users || []).map((u) => [u.user_id, u.email || u.user_id]));
  const root = el('div', {});
  for (const check of (resp.checks || [])) {
    const clean = check.count === 0;
    const head = el('button', { class: 'check-head' },
      severityBadge(check.severity),
      el('span', { class: 'strong', text: check.title }),
      el('span', { class: 'muted', text: clean ? 'clean' : intFmt(check.count) + (check.id === 'duplicate_accounts' ? ' account(s)' : check.id === 'source_distribution' ? ' deals' : ' deal(s)') }),
      el('span', { class: 'grow' }),
      el('span', { class: 'muted', text: clean ? '' : '▾' }));
    const body = el('div', { class: 'check-body hidden' });
    body.append(el('p', { class: 'check-plain', text: check.plain_english }));

    const rows = Array.isArray(check.rows) ? check.rows : [];
    if (rows.length) {
      // column set = union of row keys minus ids, in first-seen order
      const cols = [];
      for (const r of rows) for (const k of Object.keys(r)) {
        if (k === 'id' || k === 'user_id') continue;
        if (!cols.includes(k)) cols.push(k);
      }
      const grouped = groupByUser
        ? [...rows.reduce((m, r) => { const k = r.user_id || '—'; (m.get(k) || m.set(k, []).get(k)).push(r); return m; }, new Map())]
        : [[null, rows]];
      for (const [uid, groupRows] of grouped) {
        if (groupByUser) body.append(el('p', { class: 'small strong', style: 'margin:10px 0 6px', text: emailById.get(uid) || uid }));
        body.append(buildTable(
          cols.map((c) => ({ label: humanize(c), cls: typeof groupRows[0][c] === 'number' ? 'num' : null })),
          groupRows.map((r) => ({
            rowClass: 'clickable',
            onclick: () => nav('deal/' + r.id),
            cells: cols.map((c) => {
              const v = r[c];
              if (v === null || v === undefined) return '—';
              if (typeof v === 'boolean') return v ? 'Yes' : 'No';
              if (/amount|volume|price|expected/.test(c)) return money(v);
              if (/date/.test(c)) return fmtISODate(v);
              return String(v);
            }),
          }))));
      }
      if (check.count > rows.length && check.id !== 'source_distribution') {
        body.append(el('p', { class: 'muted small', style: 'margin-top:6px', text: 'Showing the first ' + rows.length + ' — ' + intFmt(check.count) + ' total.' }));
      }
    } else if (!clean && check.id !== 'source_distribution') {
      body.append(el('p', { class: 'muted small', text: 'No row detail returned.' }));
    }
    if (clean) head.style.opacity = '0.6';
    head.addEventListener('click', () => body.classList.toggle('hidden'));
    root.append(el('div', { class: 'check-card' }, head, body));
  }
  return root;
}

const GB = 1024 * 1024 * 1024;

function toolsStorage() {
  const root = el('div', {});
  root.append(el('p', { class: 'muted small', style: 'margin-bottom:12px;max-width:70ch' },
    'What the scanned-image bucket holds, per user, and which files no longer belong to any deal (orphans — usually scans whose batch was never confirmed). The 1 GB bar is the Supabase free-tier storage allowance.'));
  const runBtn = el('button', { class: 'btn btn-primary', disabled: C.storageRunning }, C.storageRunning ? 'Scanning bucket…' : '⟳ Run storage report');
  runBtn.addEventListener('click', runStorageReport);
  root.append(el('div', { class: 'row', style: 'margin-bottom:14px' }, runBtn));
  if (C.storageErr) root.append(el('p', { class: 'msg msg-err', text: C.storageErr }));
  if (C.storageRunning) { root.append(skeletonRows(5, 24)); return root; }
  if (!C.storage) {
    root.append(emptyState('Not run yet', 'Click “Run storage report” to inventory the image bucket. Takes a few seconds.'));
    return root;
  }
  const s = C.storage;

  const bucketCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Bucket total' })),
    el('p', { class: 'strong', text: fmtBytes(s.bucket.total_bytes) + ' across ' + intFmt(s.bucket.object_count) + ' images' }),
    el('div', { class: 'progress' + (s.bucket.total_bytes / GB >= 0.8 ? ' warn' : ''), style: 'margin-top:8px' },
      el('span', { style: 'width:' + Math.min(100, (s.bucket.total_bytes / GB) * 100).toFixed(2) + '%' })),
    el('p', { class: 'muted small', style: 'margin-top:5px', text: ((s.bucket.total_bytes / GB) * 100).toFixed(1) + '% of the 1 GB free-tier allowance' }));
  root.append(bucketCard);

  const perUserCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Per user' }),
      tip('Each user’s share of the bucket, against the same 1 GB allowance.')));
  for (const u of (s.per_user || [])) {
    perUserCard.append(el('div', { class: 'user-bar-row' },
      el('span', { text: u.email || u.user_id, style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }),
      el('div', { class: 'progress' }, el('span', { style: 'width:' + Math.min(100, (u.total_bytes / GB) * 100).toFixed(2) + '%' })),
      el('span', { class: 'muted small', text: fmtBytes(u.total_bytes) + ' · ' + intFmt(u.object_count) })));
  }
  if (!(s.per_user || []).length) perUserCard.append(emptyState('Bucket is empty', 'Nothing has been uploaded yet.'));
  root.append(perUserCard);

  const orphans = s.orphans || [];
  const selected = s._selected || (s._selected = new Set());
  const oCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Orphaned images (' + intFmt(orphans.length) + ')' }),
      tip('Files that no live deal points at AND no restorable deleted deal claims. They usually come from scans whose batch was never confirmed. A very recent orphan can be a scan in progress RIGHT NOW — leave anything newer than a day alone.')));
  if (typeof s.protected_restorable === 'number' && s.protected_restorable > 0) {
    oCard.append(el('p', { class: 'muted small', style: 'margin-bottom:10px', text:
      intFmt(s.protected_restorable) + ' more object(s) are protected and not listed: they belong to restorable deleted deals and stay until that deletion history is pruned.' }));
  }
  if (!orphans.length) {
    oCard.append(emptyState('No orphans', 'Every stored image belongs to a live deal.'));
  } else {
    const delBtn = el('button', { class: 'btn btn-danger-outline btn-small', disabled: selected.size === 0 },
      'Delete selected (' + selected.size + ')…');
    const syncDel = () => {
      delBtn.disabled = selected.size === 0;
      delBtn.textContent = 'Delete selected (' + selected.size + ')…';
    };
    oCard.append(buildTable(
      [{ label: '' }, { label: 'Preview' }, { label: 'Path' }, { label: 'Owner' }, { label: 'Size', cls: 'num' }, { label: 'Uploaded' }],
      orphans.map((o) => {
        const cb = el('input', { type: 'checkbox' });
        cb.checked = selected.has(o.path);
        cb.addEventListener('change', () => { if (cb.checked) selected.add(o.path); else selected.delete(o.path); syncDel(); });
        const img = o.signed_url
          ? el('img', { class: 'orphan-thumb', src: o.signed_url, alt: '', title: 'Click to view', style: 'cursor:zoom-in' })
          : el('span', { class: 'muted small', text: 'no preview' });
        if (o.signed_url) img.addEventListener('click', () => openLightbox(o.signed_url));
        const fresh = o.created_at && (Date.now() - Date.parse(o.created_at)) < 24 * 3600 * 1000;
        return {
          cells: [cb, img,
            el('span', { class: 'mono-sm', text: truncate(o.path, 46), title: o.path }),
            o.email || o.owner_folder,
            fmtBytes(o.size),
            el('span', {}, relTimeEl(o.created_at), fresh ? el('span', { class: 'badge badge-warning', text: 'recent' }) : null)],
        };
      }), { noCollapse: true }));
    delBtn.addEventListener('click', () => {
      const paths = [...selected].slice(0, 100);
      confirmModal({
        title: 'Delete ' + paths.length + ' orphaned image(s)?',
        danger: true,
        typed: 'DELETE',
        confirmLabel: 'Delete images',
        body: el('div', {},
          el('p', { text: 'Permanently removes these files from storage. They belong to no live deal, and images of restorable deleted deals are protected until their history is pruned — but if one is a scan happening right now (uploaded within the last day, marked “recent”), that rep’s “View Original” will be broken for the deal they’re about to save.' }),
          el('p', { text: 'The server re-checks every path at execution time and refuses anything a live deal references or a restorable deletion still claims. This cannot be undone.' })),
        onConfirm: async () => {
          const resp = await adminApi('delete_orphans', { paths, confirm: 'DELETE' });
          toast('ok', 'Deleted ' + intFmt(resp.deleted) + ' file(s)' + ((resp.skipped || []).length ? ' · ' + resp.skipped.length + ' skipped (now referenced)' : '') + '.');
          runStorageReport();
        },
      });
    });
    oCard.append(el('div', { class: 'btn-row' }, delBtn));
  }
  root.append(oCard);
  return root;
}

function toolsData() {
  const root = el('div', {});
  root.append(el('p', { class: 'muted small', style: 'margin-bottom:12px;max-width:70ch' },
    'Database table sizes, and pruning for the two tables that grow forever (scan telemetry and audit history).'));
  const refresh = el('button', { class: 'btn btn-small', onclick: () => loadTables(true) }, '↻ Refresh');
  root.append(el('div', { class: 'row', style: 'margin-bottom:12px' }, refresh));
  if (C.tablesErr) root.append(el('p', { class: 'msg msg-err', text: C.tablesErr }));
  if (C.tables === null) { root.append(skeletonRows(6, 18)); return root; }

  const tCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Table sizes' }),
      tip('Row counts and on-disk size (including indexes) for every app table.')));
  tCard.append(buildTable(
    [{ label: 'Table' }, { label: 'Rows', cls: 'num' }, { label: 'On disk', cls: 'num' }],
    (C.tables || []).map((t) => ({
      cells: [el('span', { class: 'mono-sm', text: t.table_name }), intFmt(t.row_count), fmtBytes(t.total_bytes)],
    }))));
  root.append(tCard);

  const pruneCard = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Prune history' }),
      tip('Deletes audit history older than the cutoff. Minimum age: 3 months. Scan history is the billing ledger and is never pruned.')));
  const mkPrune = (table, label, extraWarning) => {
    const months = el('input', { type: 'number', min: '3', step: '1', value: '12', class: 'input-small' });
    const btn = el('button', { class: 'btn btn-danger-outline btn-small' }, 'Prune…');
    btn.addEventListener('click', () => {
      const m = Number(months.value);
      if (!Number.isInteger(m) || m < 3) { toast('err', 'Months must be a whole number of at least 3.'); return; }
      confirmModal({
        title: 'Prune ' + label + ' older than ' + m + ' months?',
        danger: true,
        typed: 'PRUNE',
        confirmLabel: 'Prune rows',
        body: el('div', {},
          el('p', { text: 'Permanently deletes every ' + label + ' row older than ' + m + ' months. This cannot be undone.' }),
          extraWarning ? el('p', { class: 'strong', text: extraWarning }) : null),
        onConfirm: async () => {
          const resp = await adminApi('prune_table', { table, older_than_months: m, confirm: 'PRUNE' });
          toast('ok', 'Pruned ' + intFmt(resp.deleted) + ' row(s) from ' + table + '.');
          loadTables(true);
        },
      });
    });
    return el('div', { class: 'setting-row' },
      el('div', { class: 'setting-main' },
        el('span', { class: 'strong', text: label }),
        el('span', { class: 'field-hint', text: 'Row-change history for deals and settings. WARNING: pruning audit history destroys the restore snapshots for deals deleted before the cutoff. Those deals become permanently unrestorable.' })),
      el('div', { class: 'row' }, 'older than', months, 'months', btn));
  };
  pruneCard.append(mkPrune('audit_log', 'audit history', 'Restore snapshots older than the cutoff are destroyed with it — deleted deals from before the cutoff can never be restored again, and the storage janitor’s image protection for those older deletions lapses with them (their photos become deletable orphans).'));
  root.append(pruneCard);
  return root;
}

// ---------------------------------------------------------------------------
// TOOLS → IMPORT (import-in-panel: the SPEC §3.11b CLI as a background job)
// Every shape here is the deployed contract, never guessed: admin-api's
// import actions (import_upload_url, create_import_job, list_import_jobs,
// get_import_job, answer_import_question, approve_import_job,
// abort_import_job, purge_import_job) and the runner's writers
// (dealtracker-import-runner runner/ctx.js: progress {phase, line, counts,
// updated_at}, questions {kind, payload, options:[{key,label}]}, heartbeat
// every 30 s; tool/import-rep.js buildReportData → the report jsonb at
// awaiting_review, insertAndReconcile → report.insert / report.reconcile /
// report.post_contract at done).
// ---------------------------------------------------------------------------
const IMPORT_LIVE_STATUSES = ['queued', 'running', 'awaiting_input', 'awaiting_review', 'approved', 'inserting'];
const IMPORT_TERMINAL_STATUSES = ['done', 'failed', 'aborted'];
// approved / inserting refuse to abort (admin-api answers not_abortable): a
// half-imported book would be indistinguishable from a crash. The button hides.
const IMPORT_ABORTABLE_STATUSES = ['queued', 'running', 'awaiting_input', 'awaiting_review'];
const IMPORT_DETAIL_POLL_MS = 5000;
const IMPORT_LIST_POLL_MS = 15000;
const IMPORT_RUNNER_STALE_MS = 2 * 60 * 1000; // the runner heartbeats every 30 s
const IMPORT_PHASES = ['claimed', 'download', 'validate', 'parse', 'dedupe', 'login', 'scrape', 'transform', 'report', 'review', 'insert', 'reconcile', 'done'];


// Working state. Module-level so re-renders never lose a chosen file or a
// half-typed answer; timers stop the moment the route leaves the tab.
const IMP = {
  jobs: null, jobsErr: '', jobsSig: '', listTimer: null, usersErr: '',
  detail: null,   // { jobId, data, err, timer, sig, drafts, msgs, busy, healthEl }
  create: importFreshCreate(),
};

function importFreshCreate() {
  return { targetId: '', history: null, commission: null, accounts: '', note: '', mode: null, ignorePrior: false, uploads: null, busy: false, err: '', errJobId: null };
}

// Targeted accounts: 6 to 14 digits each, separated by commas, spaces or newlines (admin-api validates the same shape).
function importParseAccounts(text) {
  const toks = String(text || '').split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  const bad = toks.filter((t) => !/^\d{6,14}$/.test(t));
  return { accounts: Array.from(new Set(toks.filter((t) => /^\d{6,14}$/.test(t)))), bad };
}

function importStatusBadge(status) {
  const cls = status === 'done' ? 'badge-success'
    : status === 'failed' ? 'badge-danger'
      : (status === 'awaiting_input' || status === 'awaiting_review') ? 'badge-warning'
        : (status === 'running' || status === 'approved' || status === 'inserting') ? 'badge-accent'
          : 'badge-neutral'; // queued, aborted; an unknown value renders as itself
  return el('span', { class: 'badge ' + cls, text: IMPORT_STATUS_WORDS[status] || humanize(status || '—') });
}

function importBasename(p) { return p ? String(p).split('/').pop() : '—'; }
function importOnList() { return state.view === 'panel' && state.route.name === 'tools' && state.toolsTab === 'import' && !state.route.args[1]; }
function importOnDetail(jobId) { return state.view === 'panel' && state.route.name === 'tools' && state.toolsTab === 'import' && state.route.args[1] === jobId; }

// ---- loaders + polling ------------------------------------------------------
function importJobsSig(jobs) {
  return (jobs || []).map((j) => j.id + ':' + j.status + ':' + j.updated_at + ':' + j.open_question_count).join(',');
}

async function loadImportJobs(force) {
  if (IMP.jobs && !force) return;
  IMP.jobsErr = '';
  if (force) IMP.jobs = null;
  rerender('tools');
  try {
    const resp = await adminApi('list_import_jobs', { limit: 50 });
    IMP.jobs = (resp && resp.jobs) || [];
    IMP.jobsSig = importJobsSig(IMP.jobs);
  } catch (e) {
    if (e.handled) return;
    IMP.jobs = IMP.jobs || [];
    IMP.jobsErr = e.message;
  }
  rerender('tools');
}

function importStartListPoll() {
  importStopListPoll();
  IMP.listTimer = setInterval(importListTick, IMPORT_LIST_POLL_MS);
}
function importStopListPoll() {
  if (IMP.listTimer) clearInterval(IMP.listTimer);
  IMP.listTimer = null;
}
async function importListTick() {
  if (!importOnList()) { importStopListPoll(); return; }
  if (IMP.create.busy || !IMP.jobs || !IMP.jobs.some((j) => IMPORT_LIVE_STATUSES.includes(j.status))) return;
  try {
    const resp = await adminApi('list_import_jobs', { limit: 50 });
    if (!importOnList()) return;
    const jobs = (resp && resp.jobs) || [];
    const sig = importJobsSig(jobs);
    if (sig !== IMP.jobsSig) { IMP.jobs = jobs; IMP.jobsSig = sig; IMP.jobsErr = ''; rerender('tools'); }
  } catch (e) {
    if (e.handled) importStopListPoll();
    // a transient failure keeps the last good list; the next tick retries
  }
}

function importDetailSig(resp) {
  const j = (resp && resp.job) || {};
  const qs = ((resp && resp.questions) || []).map((q) => q.id + ':' + (q.answered_at || '')).join(',');
  return [j.status, j.phase, j.updated_at, j.heartbeat_at, (j.progress && j.progress.updated_at) || '',
    j.report_text_path || '', (resp && resp.report_text_status) || '', j.error_code || '', qs].join('|');
}

async function importRefreshDetail() {
  const d = IMP.detail;
  if (!d) return;
  d.busy = true;
  try {
    const resp = await adminApi('get_import_job', { job_id: d.jobId });
    if (IMP.detail !== d) return;
    d.data = resp;
    d.sig = importDetailSig(resp);
    d.err = '';
    if (IMPORT_LIVE_STATUSES.includes(resp.job.status)) importStartDetailPoll(); else importStopDetailPoll();
  } catch (e) {
    if (IMP.detail !== d || e.handled) return;
    d.err = e.message;
  } finally {
    if (IMP.detail === d) d.busy = false;
  }
  rerender('tools');
}

function importStartDetailPoll() {
  if (!IMP.detail) return;
  if (IMP.detail.timer) return;
  IMP.detail.timer = setInterval(importDetailTick, IMPORT_DETAIL_POLL_MS);
}
function importStopDetailPoll() {
  if (IMP.detail && IMP.detail.timer) clearInterval(IMP.detail.timer);
  if (IMP.detail) IMP.detail.timer = null;
}
async function importDetailTick() {
  const d = IMP.detail;
  if (!d || !importOnDetail(d.jobId)) { importStopDetailPoll(); return; }
  if (d.busy) return;
  d.busy = true;
  try {
    const resp = await adminApi('get_import_job', { job_id: d.jobId });
    if (IMP.detail !== d) return;
    const sig = importDetailSig(resp);
    d.err = '';
    if (sig !== d.sig) {
      d.sig = sig;
      d.data = resp;
      rerender('tools');
    } else {
      importPaintHealth(d); // "last seen" keeps counting even when nothing else moved
    }
    if (IMPORT_TERMINAL_STATUSES.includes(resp.job.status)) importStopDetailPoll();
  } catch (e) {
    if (IMP.detail !== d) return;
    if (e.handled) { importStopDetailPoll(); return; }
    d.err = e.message;
    importPaintHealth(d);
  } finally {
    if (IMP.detail === d) d.busy = false;
  }
}

function importOnRoute(jobId) {
  if (jobId === 'preview') { importStopListPoll(); importStopDetailPoll(); IMP.detail = null; return; }
  if (C.users === null && !IMP.usersErr) {
    ensureUsers().then(() => rerender('tools')).catch((e) => { if (!e.handled) { IMP.usersErr = e.message; rerender('tools'); } });
  }
  if (jobId) {
    importStopListPoll();
    if (!IMP.detail || IMP.detail.jobId !== jobId) {
      importStopDetailPoll();
      IMP.detail = { jobId, data: null, err: '', timer: null, sig: '', drafts: {}, msgs: {}, busy: false, healthEl: null };
    }
    importRefreshDetail();
  } else {
    importStopDetailPoll();
    IMP.detail = null;
    loadImportJobs(false);
    importStartListPoll();
  }
}

function importLeave() {
  importStopListPoll();
  importStopDetailPoll();
}

// ---- upload (signed URL PUT with progress) -----------------------------------
function importPutSigned(signedUrl, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', signedUrl);
    xhr.setRequestHeader('Content-Type', 'application/pdf');
    xhr.upload.addEventListener('progress', (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); });
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) { resolve(); return; }
      let detail = '';
      try { const b = JSON.parse(xhr.responseText); detail = b.message || b.error || ''; } catch (e) { /* not JSON */ }
      reject(new Error('Upload failed (HTTP ' + xhr.status + ')' + (detail ? ': ' + detail : '')));
    });
    xhr.addEventListener('error', () => reject(new Error('Upload failed: network error. Check the connection and try again.')));
    xhr.addEventListener('abort', () => reject(new Error('Upload cancelled.')));
    xhr.send(file);
  });
}

function importPaintUpload(kind) {
  const u = IMP.create.uploads && IMP.create.uploads[kind];
  if (!u || !u.el || !u.el.isConnected) return;
  u.el.bar.style.width = Math.round(u.pct * 100) + '%';
  u.el.status.textContent = u.status + (u.pct > 0 && u.pct < 1 ? ' ' + Math.round(u.pct * 100) + '%' : '');
}

async function importUploadOne(kind, file) {
  const u = IMP.create.uploads[kind];
  u.status = 'Requesting an upload URL…';
  importPaintUpload(kind);
  const resp = await adminApi('import_upload_url', { filename: file.name });
  u.status = 'Uploading';
  importPaintUpload(kind);
  await importPutSigned(resp.signed_url, file, (frac) => { u.pct = frac; importPaintUpload(kind); });
  u.pct = 1;
  u.status = 'Uploaded';
  importPaintUpload(kind);
  return resp.path;
}

function importFindActiveJob(targetId) {
  return (IMP.jobs || []).find((j) => j.target_user_id === targetId && IMPORT_LIVE_STATUSES.includes(j.status)) || null;
}

async function importCreateJob() {
  const c = IMP.create;
  c.err = '';
  c.errJobId = null;
  const target = (C.users || []).find((u) => u.user_id === c.targetId);
  if (!target) { c.err = 'Choose the rep first.'; rerender('tools'); return; }
  if (!c.history) { c.err = 'Choose the sales report PDF. It is required.'; rerender('tools'); return; }
  for (const f of [c.history, c.commission]) {
    if (f && !/\.pdf$/i.test(f.name)) { c.err = 'Only PDF files are accepted: “' + f.name + '” does not end in .pdf.'; rerender('tools'); return; }
  }
  if (c.commission && c.commission.name === c.history.name && c.commission.size === c.history.size) {
    c.err = 'The commission report must be a different file from the sales report.';
    rerender('tools');
    return;
  }
  const targeted = importParseAccounts(c.accounts);
  if (targeted.bad.length) { c.err = 'Account numbers are 6 to 14 digits each. Not accepted: ' + targeted.bad.slice(0, 5).join(', ') + (targeted.bad.length > 5 ? '…' : ''); rerender('tools'); return; }
  c.busy = true;
  c.uploads = {
    history: { pct: 0, status: 'Waiting', el: null },
    commission: c.commission ? { pct: 0, status: 'Waiting', el: null } : null,
  };
  rerender('tools');
  try {
    const historyPath = await importUploadOne('history', c.history);
    const commissionPath = c.commission ? await importUploadOne('commission', c.commission) : null;
    const params = {};
    if (targeted.accounts.length) params.accounts = targeted.accounts;
    if (c.mode === 'listing_only' && targeted.accounts.length) params.mode = 'listing_only';
    if (c.ignorePrior) params.ignore_prior = true;
    const resp = await adminApi('create_import_job', {
      target_user_id: c.targetId,
      pdf_history_path: historyPath,
      pdf_commission_path: commissionPath,
      params,
    });
    const job = resp && resp.job;
    toast('ok', 'Import started for ' + importRepName(target.email) + '. It gets going within about 20 seconds.');
    IMP.create = importFreshCreate();
    IMP.jobs = null;
    if (job && job.id) nav('tools/import/' + job.id); else nav('tools/import');
  } catch (e) {
    c.busy = false;
    c.uploads = null;
    if (e.handled) return;
    if (e.code === 'job_active') {
      c.err = e.message;
      try { await loadImportJobs(true); } catch (e2) { /* the list refresh is best-effort */ }
      const active = importFindActiveJob(c.targetId);
      c.errJobId = active ? active.id : null;
    } else if (e.code === 'missing_upload') {
      c.err = 'The upload did not land in the bucket (' + e.message + '). Choose the file again and retry.';
    } else if (e.code === 'user_not_found') {
      c.err = 'That user no longer exists. Refresh the roster and choose again.';
    } else {
      c.err = e.message;
    }
    rerender('tools');
  }
}

// ---- list + create view -----------------------------------------------------
function toolsImport() {
  const root = el('div', {});
  root.append(el('p', { class: 'muted small', style: 'margin-bottom:12px;max-width:70ch' },
    'Bring a rep’s Westgate history into the app: upload the two PDFs, answer any questions here, read the report, then approve. Nothing is written until you approve.'));
  root.append(importCreateCard());
  root.append(importJobsCard());
  return root;
}

function importCreateCard() {
  const c = IMP.create;
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'New import' }),
      tip('Reads the sales report, looks each deal up on the Westgate dashboard, sorts and prices every deal, then stops for your approval. A runner does the work; this panel is where you answer and approve.')));

  card.append(el('div', { class: 'callout callout-info', style: 'margin-bottom:14px' },
    el('div', { class: 'callout-body imp-intro' },
      el('strong', { text: 'What an import does' }),
      'It reads the rep’s Westgate sales report, looks each deal up on the dashboard, sorts every deal (new or upgrade, financed or paid in full, earned, pending or cancelled), prices the commission, and builds a report for you. Nothing is written until you approve that report. Until then the import can be stopped at any time.',
      el('ol', {},
        el('li', {}, el('b', { text: 'Sales report PDF (required): ' }), 'the rep’s all-deals export from the Westgate dashboard.'),
        el('li', {}, el('b', { text: 'Commission report PDF (optional): ' }), 'the rep’s paid-commission report. With it, every deal Westgate paid on carries the paid amount instead of an estimate.')))));

  // -- target user --
  const sel = el('select', { disabled: c.busy || C.users === null, style: 'min-width:260px;max-width:100%' });
  sel.append(el('option', { value: '', text: C.users === null ? (IMP.usersErr ? 'Roster failed to load' : 'Loading users…') : 'Choose the target user…' }));
  const roster = (C.users || []).slice().sort((a, b) => (a.email || '').localeCompare(b.email || ''));
  for (const u of roster) {
    sel.append(el('option', { value: u.user_id, text: (u.email || u.user_id) + ' · ' + intFmt(u.deal_count) + ' deals' + (u.banned ? ' · banned' : '') }));
  }
  sel.value = c.targetId;
  if (sel.value !== c.targetId) { c.targetId = ''; sel.value = ''; }
  sel.addEventListener('change', () => { c.targetId = sel.value; c.err = ''; c.errJobId = null; });
  card.append(el('div', { class: 'field', style: 'margin-bottom:12px' },
    el('span', {}, el('span', { class: 'strong', text: 'Rep ' }), tip('Whose book the deals go into after approval. One import at a time per rep.')),
    sel,
    IMP.usersErr ? el('span', { class: 'msg msg-err', text: 'Could not load the roster: ' + IMP.usersErr }) : null));

  if (c.note) {
    card.append(el('div', { class: 'callout callout-info', style: 'margin-bottom:12px' }, el('div', { class: 'callout-body' }, el('strong', { text: 'Targeted import' }), c.note)));
  }

  // -- file pickers --
  const picker = (kind, label, tipText, required) => {
    const file = c[kind];
    const input = el('input', { type: 'file', accept: '.pdf,application/pdf', style: 'display:none' });
    input.addEventListener('change', () => {
      c[kind] = input.files && input.files[0] ? input.files[0] : null;
      c.err = '';
      rerender('tools');
    });
    const choose = el('button', { class: 'btn btn-small', disabled: c.busy, onclick: () => input.click() }, file ? 'Change file' : 'Choose PDF');
    const clear = file ? el('button', { class: 'btn btn-ghost btn-small', disabled: c.busy, onclick: () => { c[kind] = null; rerender('tools'); } }, '✕') : null;
    const row = el('div', { class: 'upload-row' },
      el('div', { class: 'upload-name' },
        el('span', { class: 'strong', text: label }), tip(tipText),
        required ? el('span', { class: 'badge badge-outline', text: 'required' }) : el('span', { class: 'badge badge-outline', text: 'optional' })),
      el('div', { class: 'row' }, choose, clear, input,
        el('span', { class: file ? 'small' : 'muted small', text: file ? file.name + ' · ' + fmtBytes(file.size) : 'No file chosen' })));
    const u = c.uploads && c.uploads[kind];
    if (u) {
      const bar = el('span', { style: 'width:' + Math.round(u.pct * 100) + '%' });
      const status = el('span', { class: 'muted small', text: u.status });
      u.el = { bar, status };
      row.append(el('div', { class: 'progress', style: 'max-width:420px' }, bar), status);
    }
    return row;
  };
  card.append(picker('history', 'Sales report PDF',
    'The Westgate dashboard’s all-deals export for this rep. Every account in it is looked up on the dashboard unless the rep already has it.', true));
  card.append(picker('commission', 'Commission report PDF',
    'The rep’s paid-commission report. Without it every commission is the standard-rate estimate; with it, every deal Westgate paid on carries the paid amount.', false));

  // -- targeted accounts (optional) --
  const acctIn = el('textarea', { rows: '2', style: 'width:100%', class: 'edit-area', placeholder: 'Account numbers, separated by commas or new lines (optional)', disabled: c.busy });
  acctIn.value = c.accounts || '';
  acctIn.addEventListener('input', () => { c.accounts = acctIn.value; c.err = ''; });
  card.append(el('div', { class: 'field', style: 'margin:10px 0 12px' },
    el('span', {}, el('span', { class: 'strong', text: 'Only these accounts (optional) ' }), tip('Leave empty to import everything in the sales report. List account numbers to import only those: the case for deals Westgate paid on that the sales report does not list. The sales report is still required; a listed account it does not carry is taken from the dashboard alone.')),
    acctIn));

  // -- ask everything again (B2 item 3) --
  const again = el('input', { type: 'checkbox', disabled: c.busy });
  again.checked = !!c.ignorePrior;
  again.addEventListener('change', () => { c.ignorePrior = again.checked; });
  card.append(el('label', { class: 'field', style: 'flex-direction:row;align-items:center;gap:8px;margin:0 0 12px' }, again,
    el('span', {}, el('span', { class: 'strong', text: 'Ask me everything again ' }), tip('Normally an answer you gave on an earlier import of this rep (a market, a status, a deal) is reused without asking. Tick this to be asked everything again.'))));

  // -- submit + inline errors --
  const go = el('button', { class: 'btn btn-primary', disabled: c.busy || !c.history || !c.targetId }, c.busy ? 'Uploading…' : '⬆ Upload and start the import');
  go.addEventListener('click', importCreateJob);
  const msg = el('p', { class: 'msg' });
  if (c.err) {
    setMsg(msg, 'err', c.err);
    if (c.errJobId) msg.append(' ', el('button', { class: 'btn-link', onclick: () => nav('tools/import/' + c.errJobId) }, 'Open the active job'));
  }
  card.append(el('div', { class: 'btn-row', style: 'margin-top:12px' }, go,
    el('span', { class: 'muted small', text: 'The import starts within about 20 seconds of the upload.' })), msg);
  return card;
}

function importJobsCard() {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Imports' }),
      tip('Every import, newest first. Amber means it is waiting on you. Click a row to open it.'),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn btn-small', onclick: () => loadImportJobs(true) }, '↻ Refresh')));
  if (IMP.jobsErr) card.append(el('p', { class: 'msg msg-err', text: IMP.jobsErr }));
  if (IMP.jobs === null) { card.append(skeletonRows(4, 24)); return card; }
  if (!IMP.jobs.length) {
    card.append(emptyState('No imports yet', 'Start one above.'));
    return card;
  }
  card.append(buildTable(
    [{ label: 'Status' }, { label: 'Rep' }, { label: 'Started' },
      { label: 'Questions', tip: 'Questions waiting for an answer. Open the import to answer them.' },
      { label: 'Progress' }],
    IMP.jobs.map((j) => {
      const p = j.progress || {};
      return {
        rowClass: 'clickable',
        onclick: () => nav('tools/import/' + j.id),
        cells: [
          importStatusBadge(j.status),
          el('span', {}, j.target_email || el('span', { class: 'mono-sm', text: truncate(j.target_user_id, 13) }),
            el('span', { class: 'cell-sub', text: 'by ' + (j.created_by_email || '—') })),
          relTimeEl(j.created_at),
          j.open_question_count > 0
            ? el('span', { class: 'badge badge-warning', text: intFmt(j.open_question_count) + ' waiting' })
            : el('span', { class: 'muted', text: '—' }),
          el('span', { class: 'params-cell', text: truncate(p.line || '—', 110), title: p.line || null }),
        ],
      };
    })));
  if (IMP.jobs.some((j) => IMPORT_LIVE_STATUSES.includes(j.status))) {
    card.append(el('p', { class: 'muted small', style: 'margin-top:8px', text: 'Refreshes every 15 seconds while an import is running.' }));
  }
  return card;
}

// ---- detail view -------------------------------------------------------------
// Plain-English surfaces (overhaul, v15). Every word here is for someone who has
// never seen the CLI, the SPEC or a terminal: the rep is named by first name,
// Westgate by name, and no internal identifier (question kinds, bucket names,
// rule ids, provenance values) reaches the screen. Those stay in report.txt.
const IMPORT_STATUS_WORDS = {
  queued: 'Queued', running: 'Working', awaiting_input: 'Needs an answer', awaiting_review: 'Needs your approval',
  approved: 'Approved', inserting: 'Writing deals', done: 'Done', failed: 'Failed', aborted: 'Stopped',
};
const IMPORT_PHASE_WORDS = {
  claimed: 'Picked up', download: 'Files', validate: 'Checks', parse: 'Reading the report', dedupe: 'Known deals',
  login: 'Signing in', scrape: 'Reading the dashboard', listing: 'Reading the sales report', transform: 'Sorting deals', report: 'Report', review: 'Your approval',
  insert: 'Writing', reconcile: 'Checking', done: 'Done',
};

// The rep's first name, from the target email (the roster carries no name).
function importRepName(email) {
  const local = String(email || '').split('@')[0];
  const first = local.split(/[._\-+]/).filter(Boolean)[0] || local;
  const word = first.replace(/[^A-Za-z]/g, '');
  // A name has at least three letters and a vowel; anything else (initials, handles) falls back to the email.
  if (!word || word.length < 3 || !/[aeiouy]/i.test(word)) return email ? String(email) : 'the rep';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function importHealth(job) {
  if (IMPORT_TERMINAL_STATUSES.includes(job.status)) {
    return { cls: 'muted small', text: 'Finished ' + relTime(job.updated_at) };
  }
  if (job.status === 'queued') {
    return { cls: 'health-wait', text: 'Waiting for the runner to pick this up (it checks every 20 seconds).' };
  }
  const hb = job.heartbeat_at ? Date.parse(job.heartbeat_at) : NaN;
  if (isNaN(hb)) return { cls: 'health-bad', text: 'Runner offline: it never checked in on this job.' };
  const age = Date.now() - hb;
  if (age > IMPORT_RUNNER_STALE_MS) {
    return { cls: 'health-bad', text: 'Runner offline. Last seen ' + relTime(job.heartbeat_at) + '. The job carries on when it is back.' };
  }
  return { cls: 'health-ok', text: 'Runner online, checked in ' + relTime(job.heartbeat_at) };
}

function importPaintHealth(d) {
  if (!d || !d.data || !d.healthEl || !d.healthEl.isConnected) return;
  const h = importHealth(d.data.job);
  d.healthEl.className = 'imp-health ' + h.cls;
  d.healthEl.textContent = h.text + (d.err ? ' · refresh failed: ' + d.err : '');
}

function importCountsChips(counts) {
  const entries = Object.entries(counts || {}).filter(([, v]) => v !== null && typeof v !== 'object');
  if (!entries.length) return null;
  return el('div', { class: 'count-chips' }, entries.map(([k, v]) =>
    el('span', {}, el('b', { text: humanize(k) + ' ' }), typeof v === 'number' ? intFmt(v) : String(v))));
}

function importPhaseTrack(job) {
  const cur = job.phase || (job.progress && job.progress.phase) || null;
  const idx = IMPORT_PHASES.indexOf(cur);
  const track = el('div', { class: 'phase-track' });
  if (idx === -1) {
    track.append(el('span', { class: 'phase-chip current', text: cur ? (IMPORT_PHASE_WORDS[cur] || humanize(cur)) : (job.status === 'queued' ? 'Queued' : '—') }));
    return track;
  }
  IMPORT_PHASES.forEach((ph, i) => {
    track.append(el('span', { class: 'phase-chip' + (i < idx ? ' past' : i === idx ? ' current' : ''), text: IMPORT_PHASE_WORDS[ph] || ph }));
  });
  return track;
}

function toolsImportDetail(routeJobId) {
  const d = IMP.detail && IMP.detail.jobId === routeJobId ? IMP.detail : null;
  const root = el('div', {});
  root.append(el('div', { class: 'row', style: 'margin-bottom:12px' },
    el('button', { class: 'btn btn-small', onclick: () => nav('tools/import') }, '← All imports'),
    el('button', { class: 'btn btn-small', disabled: !d || d.busy, onclick: importRefreshDetail }, '↻ Refresh')));
  if (!d || !d.data) {
    if (d && d.err) root.append(el('p', { class: 'msg msg-err', text: d.err }));
    else root.append(skeletonRows(6, 22));
    return root;
  }
  const { job, target_email: targetEmail, questions, report_text_url: reportUrl, report_text_status: reportStatus } = d.data;
  const email = targetEmail || job.target_user_id;
  const rep = importRepName(targetEmail);
  const report = job.report && typeof job.report === 'object' ? job.report : null;
  const p = job.progress || {};
  const purgedAt = typeof p.purged_at === 'string' ? p.purged_at : null;
  const screen = { rep, email, job, questions: questions || [], reportUrl, reportStatus, purgedAt };

  // -- header --
  const health = importHealth(job);
  d.healthEl = el('p', { class: 'imp-health ' + health.cls, text: health.text + (d.err ? ' · refresh failed: ' + d.err : '') });
  root.append(el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Import for ' + rep }), importStatusBadge(job.status),
      el('span', { class: 'muted small', text: email })),
    el('dl', { class: 'agg-grid', style: 'margin-bottom:12px' },
      el('div', { class: 'agg-item' }, el('dt', { text: 'Started' }), el('dd', {}, relTimeEl(job.created_at))),
      el('div', { class: 'agg-item' }, el('dt', { text: 'By' }), el('dd', { text: job.created_by_email || '—' })),
      el('div', { class: 'agg-item' }, el('dt', { text: 'Sales report' }), el('dd', { text: importBasename(job.pdf_history_path), title: job.pdf_history_path })),
      el('div', { class: 'agg-item' }, el('dt', { text: 'Commission report' }), el('dd', { text: job.pdf_commission_path ? importBasename(job.pdf_commission_path) : 'none uploaded', title: job.pdf_commission_path || null }))),
    d.healthEl));

  // -- progress (only while the job is moving; a finished job shows its outcome instead) --
  if (!IMPORT_TERMINAL_STATUSES.includes(job.status)) {
    root.append(el('div', { class: 'card' },
      el('div', { class: 'card-title' }, el('h2', { text: 'Progress' })),
      importPhaseTrack(job),
      el('p', { class: 'imp-line', text: p.line || 'Nothing to report yet.' }),
      el('div', { class: 'row', style: 'gap:10px' }, importCountsChips(p.counts),
        el('span', { class: 'muted small' }, 'updated ', relTimeEl(p.updated_at || job.updated_at)))));
  }

  // -- failed / stopped --
  if (job.status === 'failed') root.append(importFailedCard(job, report, screen));
  else if (job.status === 'aborted') {
    root.append(el('div', { class: 'callout callout-warning' },
      el('div', { class: 'callout-body' },
        el('strong', { text: 'This import was stopped. Nothing was written to ' + rep + '’s book.' }),
        el('p', { class: 'small', text: job.error_detail && /operator|panel|review|outlier|scrape/i.test(job.error_detail) ? 'Stopped from this panel.' : (job.error_detail || 'Stopped.') }),
        el('p', { class: 'small', style: 'margin-top:6px', text: 'To try again, start a new import with the same PDFs.' }))));
  }

  // -- questions --
  const open = (questions || []).filter((q) => !q.answered_at);
  const answered = (questions || []).filter((q) => q.answered_at);
  if (open.length || (answered.length && job.status !== 'awaiting_review' && job.status !== 'done')) {
    const finished = IMPORT_TERMINAL_STATUSES.includes(job.status);
    const qCard = el('div', { class: 'card' },
      el('div', { class: 'card-title' }, el('h2', { text: open.length ? (open.length === 1 ? 'One question for you' : intFmt(open.length) + ' questions for you') : 'Questions' }),
        open.length && !finished ? el('span', { class: 'badge badge-warning', text: 'the import is paused' }) : null));
    if (open.length) {
      if (finished) qCard.append(el('p', { class: 'muted small', style: 'margin-bottom:10px', text: 'Still open when the import ended. They cannot be answered now; a new import asks again.' }));
      for (const q of open) qCard.append(importQuestionCard(q, d, finished, rep));
    }
    if (answered.length) {
      qCard.append(el('div', { style: open.length ? 'margin-top:12px' : '' },
        importExpandable('Answered', answered.length, () => el('div', { class: 'q-answers' }, answered.map((q) => importAnsweredQuestion(q, rep))))));
    }
    root.append(qCard);
  }

  // -- the review, the outcome, or the report for the in-between states --
  if (job.status === 'awaiting_review') root.append(importReviewCard(report, screen));
  if (job.status === 'done') root.append(importResultsCard(report, screen));
  if (report && job.status !== 'awaiting_review' && job.status !== 'done') {
    root.append(el('div', { class: 'card' },
      el('div', { class: 'card-title' }, el('h2', { text: job.status === 'failed' ? 'The report as it stood' : 'The approved report' })),
      importReportLink(reportUrl, reportStatus, purgedAt),
      importExpandable('Report', 1, () => importRenderReport(report, screen), { countText: 'show' })));
  }

  // -- actions --
  root.append(importActionsCard(job, screen));
  return root;
}

function importReportLink(url, status, purgedAt) {
  if (url) {
    return el('div', { class: 'btn-row', style: 'margin-bottom:12px' },
      el('a', { class: 'btn btn-small', href: url, target: '_blank', rel: 'noopener' }, '⬇ Full report (text file)'),
      el('span', { class: 'muted small', text: 'Every deal, line by line. Link good for one hour.' }));
  }
  if (status === 'missing' || purgedAt) {
    return el('p', { class: 'muted small', style: 'margin-bottom:12px', text: 'The full text report is gone from storage' + (purgedAt ? ' (files purged ' + relTime(purgedAt) + ')' : '') + '. The summary below stays with the job.' });
  }
  if (status === 'sign_failed') {
    return el('p', { class: 'msg msg-err', style: 'margin-bottom:12px', text: 'Could not make a download link right now. Refresh to retry.' });
  }
  return null;
}

// ---- shared bits ---------------------------------------------------------------------------
function importExpandable(title, count, buildBody, opts = {}) {
  const clean = !count;
  const head = el('button', { class: 'check-head', type: 'button' },
    opts.badge || null,
    el('span', { class: 'strong', text: title }),
    el('span', { class: 'muted', text: clean ? (opts.noneText || 'none') : (opts.countText !== undefined ? opts.countText : intFmt(count) + (opts.unit ? ' ' + opts.unit : '')) }),
    el('span', { class: 'grow' }),
    el('span', { class: 'muted', text: clean ? '' : '▾' }));
  const body = el('div', { class: 'check-body hidden' });
  if (opts.plain) body.append(el('p', { class: 'check-plain', text: opts.plain }));
  let built = false;
  head.addEventListener('click', () => {
    if (clean) return;
    if (!built) { body.append(buildBody()); built = true; }
    body.classList.toggle('hidden');
  });
  if (clean) head.style.opacity = '0.6';
  return el('div', { class: 'check-card' }, head, body);
}

// rows: plain objects · cols: [{key, label, cls?, fmt?}]
function importObjTable(rows, cols) {
  const fmt = (c, v, r) => {
    if (c.fmt) return c.fmt(v, r);
    if (v === null || v === undefined) return '—';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : '—';
    if (typeof v === 'object') return truncate(JSON.stringify(v), 120);
    if (typeof v === 'number' && /volume|price|amount|commission|total|paid|sum/.test(c.key)) return money(v);
    if (/date/.test(c.key) && typeof v === 'string') return fmtISODate(v);
    return String(v);
  };
  return buildTable(cols.map((c) => ({ label: c.label, cls: c.cls || null })),
    rows.map((r) => ({ cells: cols.map((c) => fmt(c, r[c.key], r)) })));
}

function importKV(label, value) {
  return el('div', { class: 'agg-item' }, el('dt', { text: label }), el('dd', {}, value == null ? '—' : value));
}

async function importCopyText(text, what) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
    else {
      const ta = el('textarea', { style: 'position:fixed;left:-9999px;top:0' });
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('ok', 'Copied ' + (what || 'the list') + '.');
  } catch (e) {
    toast('err', 'Could not copy: ' + (e && e.message ? e.message : 'clipboard blocked'));
  }
}

const importPct = (r) => (r == null ? '—' : Number(r) + '%');
const importTypeWord = (t) => (t === 'new' || t === 'N' ? 'new sale' : t === 'upgrade' || t === 'U' ? 'upgrade' : t ? String(t) : '—');

// What Westgate did about a deal's commission, in words. paid = {state, amount, rate}.
function importPaidWords(paid) {
  if (!paid || !paid.state) return '—';
  const at = paid.rate != null ? ' at ' + importPct(paid.rate) : '';
  switch (paid.state) {
    case 'paid': return 'Paid ' + money(paid.amount) + at;
    case 'not_paid': return 'NOT PAID' + (paid.amount != null ? ' (would be ' + money(paid.amount) + at + ')' : '');
    case 'pending': return 'Not paid yet' + (paid.amount != null ? ' (' + money(paid.amount) + at + ' due)' : '');
    case 'chargeback': return 'Charged back' + (paid.amount != null ? ' (' + money(paid.amount) + ')' : '');
    case 'review': return 'On the report without a rate';
    case 'not_on_report': return 'Not on the commission report';
    case 'no_report': return 'No commission report uploaded';
    case 'unknown': return 'Not checked yet';
    default: return String(paid.state);
  }
}

// The facts table beside a question: one row per deal. Columns with nothing in them are dropped.
function importFactsTable(rows, opts = {}) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return null;
  const cols = [
    { key: 'label', label: '', get: (f) => f._label || null },
    { key: 'account', label: 'Account', get: (f) => f.account ? el('span', { class: 'mono-sm', text: f.account }) : null },
    { key: 'owner', label: 'Owner', get: (f) => f.owner || null },
    { key: 'deal_date', label: 'Date', get: (f) => f.deal_date ? fmtISODate(f.deal_date) : null },
    { key: 'volume', label: 'Volume', cls: 'num', get: (f) => f.volume == null ? null : money(f.volume) },
    { key: 'deal_type', label: 'Type', get: (f) => f.deal_type ? importTypeWord(f.deal_type) + (f.financed === true ? ', financed' : f.financed === false ? ', paid in full' : '') : (f.financed === true ? 'financed' : f.financed === false ? 'paid in full' : null) },
    { key: 'status_desc', label: 'Westgate status', get: (f) => f.status_desc || null },
    { key: 'paid', label: 'Westgate paid', get: (f) => (f.paid && f.paid.state && f.paid.state !== 'no_report' && f.paid.state !== 'unknown') ? importPaidWords(f.paid) : null },
  ].filter((c) => list.some((f) => c.get(f) != null));
  const t = buildTable(cols.map((c) => ({ label: c.label, cls: c.cls || null })),
    list.map((f) => ({ cells: cols.map((c) => { const v = c.get(f); return v == null ? '—' : v; }) })), { noCollapse: true });
  const wrap = el('div', { class: 'q-facts' }, t);
  if (opts.more) wrap.append(el('p', { class: 'muted small', style: 'margin:4px 0 0', text: 'and ' + intFmt(opts.more) + ' more' }));
  return wrap;
}

// ---- questions: one renderer, plain copy per kind ---------------------------------------
// Each entry: headline(pl, rep) ≤ 12 words · meaning(pl, rep) one line or null ·
// button(optionKey, runnerLabel, pl, rep) ≤ 8 words · done(key, answer, pl, rep) one sentence.
const IMPORT_BLOCKING_WORDS = [
  [/negative volume/i, 'Its volume is negative.'],
  [/zero\/null volume|zero volume/i, 'It has no volume.'],
  [/empty owner_names|no owner/i, 'It has no owner name.'],
  [/missing dashboard details/i, 'The dashboard returned no details for it.'],
  [/unknown origin type/i, 'The sales report marks it with a type we do not import, yet it carries money.'],
];
function importBlockingWords(reason) {
  const r = String(reason || '');
  for (const [re, words] of IMPORT_BLOCKING_WORDS) if (re.test(r)) return words;
  return r ? r.split('\n')[0] : 'It could not be sorted into a deal.';
}
const importDivisionWord = (key, label) => (key === '__RAW__' ? 'kept as Westgate names it' : (label || key));
const IMPORT_Q = {
  division: {
    headline: (pl) => 'Westgate calls this market “' + (pl.context && pl.context.division || pl.key) + '”. Which app market is it?',
    meaning: (pl) => (pl.context && pl.context.count ? intFmt(pl.context.count) + (pl.context.count === 1 ? ' deal uses it.' : ' deals use it.') : null),
    button: (key, label) => (key === '__RAW__' ? 'Keep Westgate’s name as is' : label),
    done: (key, answer, pl, rep, label) => 'Westgate’s “' + key + '” market is ' + importDivisionWord(answer, label) + '.',
  },
  status: {
    headline: (pl, rep) => (pl.context && pl.context.listing_only
      ? 'Cancelled on the sales report. Did ' + rep + ' get paid on it?'
      : 'Westgate status “' + (pl.context && pl.context.status_desc || pl.key) + '”: did ' + rep + ' get paid on these?'),
    meaning: (pl) => (pl.context && pl.context.listing_only ? 'The dashboard has nothing for it, so there is no status to go on.' : null),
    button: (key, label, pl, rep) => (key === 'cancelled' ? 'No. Cancelled, no commission' : key === 'earned' ? 'Yes. ' + rep + ' keeps the commission' : label),
    done: (key, answer, pl, rep) => '“' + key + '” deals are ' + (answer === 'cancelled' ? 'cancelled, no commission.' : answer === 'earned' ? 'earned; ' + rep + ' keeps the commission.' : String(answer) + '.'),
  },
  mismatch: {
    headline: () => 'The sales report and the dashboard disagree on this deal.',
    meaning: (pl) => {
      const c = pl.context || {};
      const bits = [];
      if (c.volume && c.volume.mismatch) bits.push('Volume: report ' + money(c.volume.pdf) + ', dashboard ' + money(c.volume.dashboard) + '.');
      if (c.type && c.type.mismatch) bits.push('Type: report ' + importTypeWord(c.type.pdf) + ', dashboard ' + importTypeWord(c.type.dashboard) + '.');
      return bits.join(' ') || null;
    },
    button: (key, label) => (key === 'pdf' ? 'Use the sales report' : key === 'dashboard' ? 'Use the dashboard' : key === 'skip' ? 'Leave this deal out' : label),
    done: (key, answer) => 'Deal ' + key + ': ' + (answer === 'pdf' ? 'the sales report’s numbers were used.' : answer === 'dashboard' ? 'the dashboard’s numbers were used.' : 'left out.'),
  },
  blocking: {
    headline: () => 'This deal cannot be imported as it stands.',
    meaning: (pl) => importBlockingWords(pl.context && pl.context.reason),
    button: (key, label) => (key === 'skip' ? 'Leave this deal out' : key === 'abort' ? 'Stop the import' : label),
    done: (key, answer) => (answer === 'abort' ? 'The import was stopped at deal ' + key + '.' : 'Deal ' + key + ' was left out.'),
  },
  penderLiveness: {
    headline: (pl) => 'Westgate status “' + (pl.context && pl.context.status_desc || pl.key) + '”: are these financed deals still live?',
    meaning: () => 'No payment schedule on file, so we cannot tell.',
    button: (key, label) => (key === 'live' ? 'Still live, commission pending' : key === 'terminal' ? 'Dead, no commission' : label),
    done: (key, answer) => '“' + key + '” financed deals are ' + (answer === 'live' ? 'still live.' : 'dead, no commission.'),
  },
  dashboardDealType: {
    headline: () => 'Is this deal a new sale or an upgrade?',
    meaning: () => 'The sales report does not list it and the dashboard does not say.',
    button: (key, label) => (key === 'new' ? 'New sale' : key === 'upgrade' ? 'Upgrade' : label),
    done: (key, answer) => 'Deal ' + key + ' is ' + (answer === 'new' ? 'a new sale.' : 'an upgrade.'),
  },
  dashboardPenderStatus: {
    headline: () => 'Was this deal financed, or paid in full at signing?',
    meaning: (pl) => (pl.context && pl.context.listing_only
      ? 'The dashboard has nothing for it. The sales report shows the down payment complete, which fits either.'
      : 'The sales report does not list it and the dashboard does not say.'),
    button: (key, label) => (key === 'pender' ? 'Financed' : key === 'non-pender' ? 'Paid in full at signing' : label),
    done: (key, answer) => 'Deal ' + key + ' was ' + (answer === 'pender' ? 'financed.' : 'paid in full at signing.'),
  },
  tradeEquity: {
    headline: () => 'The price is higher than the volume on this new deal.',
    meaning: (pl) => (pl.context ? 'Price ' + money(pl.context.purchase_price) + ', volume ' + money(pl.context.volume) + '. The app needs them equal.' : 'The app needs them equal.'),
    button: (key, label) => (key === 'align' ? 'Set the price to the volume' : key === 'abort' ? 'Stop the import' : label),
    done: (key, answer) => (answer === 'abort' ? 'The import was stopped at deal ' + key + '.' : 'Deal ' + key + ': the price was set to the volume.'),
  },
  tombstoneDealType: {
    headline: () => 'Was this dead deal a new sale or an upgrade?',
    meaning: () => 'Never paid and gone from the dashboard. It is recorded as cancelled.',
    button: (key, label) => (key === 'new' ? 'New sale' : key === 'upgrade' ? 'Upgrade' : label),
    done: (key, answer) => 'Dead deal ' + key + ' is recorded as ' + (answer === 'new' ? 'a new sale.' : 'an upgrade.'),
  },
  tombstoneCancelReason: {
    headline: (pl) => (pl.context && pl.context.listing_only ? 'Why was this deal cancelled?' : 'Why did this dead deal never pay?'),
    meaning: (pl) => (pl.context && pl.context.listing_only
      ? 'Cancelled on the sales report, not a rescission. Either way it is recorded with no commission.'
      : 'Either way it is recorded as cancelled with no commission.'),
    button: (key, label) => (key === 'unpaid_pender' ? 'The down payment never finished' : key === 'rescission' ? 'The customer rescinded' : label),
    done: (key, answer) => 'Dead deal ' + key + ': ' + (answer === 'unpaid_pender' ? 'the down payment never finished.' : answer === 'rescission' ? 'the customer rescinded.' : String(answer) + '.'),
  },
  cookie: {
    headline: () => 'The runner needs a fresh dashboard sign-in.',
    meaning: (pl) => pl.reason || null,
    button: (key, label) => label,
    done: () => 'A dashboard sign-in was pasted and used once.',
  },
  cookieRetry: {
    headline: () => 'That paste had no sign-in in it.',
    meaning: (pl) => pl.reason || null,
    button: (key, label) => (key === 'retry' ? 'Try again' : key === 'give_up' ? 'Give up' : label),
    done: (key, answer) => (answer === 'give_up' ? 'You gave up on the dashboard sign-in, so the import stopped.' : 'You asked for another try at the dashboard sign-in.'),
  },
  scrapeIncomplete: {
    headline: (pl) => intFmt(pl.count) + (pl.count === 1 ? ' account could not be pulled from the dashboard.' : ' accounts could not be pulled from the dashboard.'),
    meaning: () => null,
    button: (key, label) => (key === 'retry' ? 'Try again now' : key === 'proceed' ? 'Go on without them' : label),
    done: (key, answer, pl) => (pl && pl.count ? intFmt(pl.count) + ' accounts' : 'Some accounts') + ' the dashboard would not return were ' + (answer === 'retry' ? 'retried.' : 'left out.'),
  },
  unparsedRow: {
    headline: (pl) => 'Line ' + ((pl.context && pl.context.line) || String(pl.key || '').replace(/^line-/, '')) + ' of the sales report could not be read.',
    meaning: () => null,
    button: (key, label) => (key === 'skip' ? 'Skip this line' : key === 'abort' ? 'Stop the import' : label),
    done: (key, answer) => 'Line ' + String(key).replace(/^line-/, '') + ' of the sales report was ' + (answer === 'skip' ? 'skipped.' : 'where the import stopped.'),
  },
  splitShellReview: {
    headline: (pl) => 'Westgate paid ' + money(pl.context && pl.context.shell_paid) + ' on a paperwork twin of ' + ((pl.context && pl.context.kept_account) || 'another deal') + '.',
    meaning: (pl) => (pl.context ? 'Added to the kept deal it would be ' + importPct(pl.context.implied_rate) + ' of ' + money(pl.context.kept_volume) + ', not ' + importPct(pl.context.kept_rate) + '.' : null),
    button: (key, label) => (key === 'fold_with_flag' ? 'Add it to the kept deal, flagged' : key === 'own_deal' ? 'Separate deal, I will enter it' : key === 'leave' ? 'Leave it out' : label),
    done: (key, answer, pl) => {
      const amt = pl && pl.context && pl.context.shell_paid != null ? 'The ' + money(pl.context.shell_paid) + ' payment' : 'The payment';
      const kept = pl && pl.context && pl.context.kept_account ? ' deal ' + pl.context.kept_account : ' the kept deal';
      return amt + ' on ' + key + ' was ' + (answer === 'fold_with_flag' ? 'added to' + kept + ' and flagged.' : answer === 'own_deal' ? 'set aside to enter by hand as its own deal.' : 'left out.');
    },
  },
  cancelledButPaid: {
    headline: (pl, rep) => 'Cancelled, but Westgate paid ' + money(pl.paid_amount != null ? pl.paid_amount : (pl.context && pl.context.paid_amount)) + '. Did ' + rep + ' keep it?',
    meaning: () => null,
    button: (key, label, pl, rep) => (key === 'keep_earned' ? 'Yes, ' + rep + ' kept it: count it earned' : key === 'keep_cancelled' ? 'No: cancelled, no commission' : label),
    done: (key, answer, pl, rep) => {
      const amt = pl && (pl.paid_amount != null ? pl.paid_amount : (pl.context && pl.context.paid_amount));
      return 'Deal ' + key + ': ' + (answer === 'keep_earned' ? rep + ' kept ' + (amt != null ? 'the ' + money(amt) : 'the payment') + ', counted earned.' : 'cancelled, no commission.');
    },
  },
};
const IMPORT_Q_FALLBACK = {
  headline: (pl) => pl.title || 'A question from the import',
  meaning: (pl) => pl.question || null,
  button: (key, label) => label || key,
  done: (key, answer) => 'Deal ' + key + ': ' + String(answer) + '.',
};
function importQ(kind) { return IMPORT_Q[kind] || IMPORT_Q_FALLBACK; }

function importQuestionFacts(q) {
  const pl = q.payload || {};
  if (q.kind === 'splitShellReview' && (pl.facts || pl.kept_facts)) {
    const rows = [];
    if (pl.facts) rows.push(Object.assign({ _label: 'Paperwork twin' }, pl.facts));
    if (pl.kept_facts) rows.push(Object.assign({ _label: 'Kept deal' }, pl.kept_facts));
    return importFactsTable(rows);
  }
  if (q.kind === 'scrapeIncomplete' && Array.isArray(pl.accounts) && pl.accounts.length) {
    return el('div', { class: 'q-facts' }, buildTable([{ label: 'Account' }, { label: 'What the dashboard said' }, { label: 'Tries', cls: 'num' }],
      pl.accounts.map((a) => ({ cells: [el('span', { class: 'mono-sm', text: a.account }), a.reason || '—', intFmt(a.attempts)] })), { noCollapse: true }));
  }
  if (q.kind === 'unparsedRow' && pl.context && pl.context.masked) {
    return el('p', { class: 'mono-sm q-line', text: String(pl.context.masked) });
  }
  if (Array.isArray(pl.rows) && pl.rows.length) return importFactsTable(pl.rows, { more: pl.more || 0 });
  if (pl.facts) return importFactsTable([pl.facts]);
  // Older payloads (before the facts arrived): the account alone.
  const acct = pl.context && pl.context.account;
  return acct ? importFactsTable([{ account: String(acct) }]) : null;
}

// One renderer for every kind: headline, one line, the facts, consequence-labeled buttons.
function importQuestionCard(q, d, readOnly, rep) {
  const pl = q.payload || {};
  const copy = importQ(q.kind);
  const card = el('div', { class: 'q-card ' + (readOnly ? 'q-answered' : 'q-open') });
  card.append(el('p', { class: 'q-title', text: copy.headline(pl, rep) }));
  const meaning = copy.meaning(pl, rep);
  if (meaning) card.append(el('p', { class: 'q-meaning', text: meaning }));
  const facts = importQuestionFacts(q);
  if (facts) card.append(facts);
  if (q.kind === 'cookie' && Array.isArray(pl.instructions) && pl.instructions.length) {
    card.append(el('ol', { class: 'q-details' }, pl.instructions.map((t) => el('li', { text: String(t) }))));
    if (pl.attempt) card.append(el('p', { class: 'muted small', style: 'margin-bottom:8px', text: 'Try ' + pl.attempt + ' of 3.' }));
  }

  const msg = el('p', { class: 'msg' });
  if (d && d.msgs && d.msgs[q.id]) setMsg(msg, 'err', d.msgs[q.id]);
  const options = Array.isArray(q.options) ? q.options.filter((o) => o && typeof o.key === 'string') : [];
  if (readOnly) {
    card.append(el('p', { class: 'muted small', text: 'Never answered: the import ended first.' }));
    return card;
  }
  if (options.length) {
    const group = el('div', { class: 'opt-group' });
    const buttons = [];
    for (const o of options) {
      const isAbort = o.key === 'abort' || o.key === 'give_up';
      const b = el('button', { class: 'btn opt-btn' + (isAbort ? ' btn-danger-outline' : '') }, copy.button(o.key, String(o.label || o.key), pl, rep));
      b.addEventListener('click', () => {
        if (!isAbort) { importSendAnswer(q, o.key, msg, buttons); return; }
        confirmModal({
          title: o.key === 'give_up' ? 'Give up on the sign-in and stop the import?' : 'Stop the import here?',
          danger: true,
          confirmLabel: 'Stop the import',
          body: 'Nothing has been written to ' + rep + '’s book. To try again you start a new import.',
          onConfirm: () => importSendAnswer(q, o.key, msg, buttons),
        });
      });
      buttons.push(b);
      group.append(b);
    }
    card.append(group);
  } else {
    // Free text (the pasted sign-in). Never prefilled, kept only in memory until sent; the
    // runner erases the answer once read and the panel never shows it again.
    const isCookie = q.kind === 'cookie';
    const ta = el('textarea', { rows: '4', style: 'width:100%', class: 'edit-area', autocomplete: 'off', spellcheck: 'false',
      placeholder: isCookie ? 'Paste the copied text here' : 'Type the answer' });
    ta.value = (d && d.drafts && d.drafts[q.id]) || '';
    ta.addEventListener('input', () => { if (d && d.drafts) d.drafts[q.id] = ta.value; });
    const send = el('button', { class: 'btn btn-primary btn-small' }, isCookie ? 'Paste' : 'Send');
    send.addEventListener('click', () => {
      const text = ta.value.trim();
      if (!text) { setMsg(msg, 'err', isCookie ? 'Paste the copied text first.' : 'Type an answer first.'); return; }
      importSendAnswer(q, ta.value, msg, [send, ta]);
    });
    card.append(ta, el('div', { class: 'btn-row' }, send));
  }
  card.append(msg);
  return card;
}

async function importSendAnswer(q, answer, msgEl, controls) {
  if (q._preview) { toast('ok', 'Preview only: nothing was sent.'); return; }
  const d = IMP.detail;
  for (const c of controls) c.disabled = true;
  setMsg(msgEl, 'info', 'Sending…');
  try {
    await adminApi('answer_import_question', { question_id: q.id, answer });
    if (d) { delete d.drafts[q.id]; delete d.msgs[q.id]; }
    toast('ok', 'Sent. The import continues within about 10 seconds.');
    await importRefreshDetail();
  } catch (e) {
    if (e.handled) return;
    const text = e.code === 'already_answered' ? 'Already answered, by another admin or a moment ago. Refreshing.'
      : e.code === 'invalid_answer' ? 'Not accepted: ' + e.message
        : e.code === 'job_terminal' ? 'This import has already ended. Refreshing.'
          : e.code === 'question_not_found' ? 'This question is gone (the runner restarted and asks again). Refreshing.'
            : e.message;
    if (d) d.msgs[q.id] = text;
    setMsg(msgEl, 'err', text);
    for (const c of controls) c.disabled = false;
    if (['already_answered', 'job_terminal', 'question_not_found'].includes(e.code)) importRefreshDetail();
  }
}

// One plain sentence per decision. q may be an answered import_questions row, or a bare
// {kind, key, answer} from the report (no payload, no who/when).
function importDecisionSentence(q, rep) {
  const pl = q.payload || {};
  const key = pl.key != null ? String(pl.key) : String(q.key);
  const a = q.answer;
  let answer = a;
  let label = null;
  if (Array.isArray(q.options)) {
    const o = q.options.find((x) => x && x.key === a);
    if (o) label = String(o.label || o.key);
  }
  if (a && typeof a === 'object') answer = a.redacted || a.consumed ? 'consumed' : JSON.stringify(a);
  return importQ(q.kind).done(key, answer, pl, rep, label);
}

function importAnsweredQuestion(q, rep) {
  return el('div', { class: 'q-sentence' },
    el('span', { text: importDecisionSentence(q, rep) }),
    q.answered_at ? el('span', { class: 'muted small' }, ' · ' + (q.answered_by_email || 'someone') + ', ', relTimeEl(q.answered_at)) : null);
}

// The "Your decisions this run" list: answered questions (with who/when) first, then any
// decision the report carries that no question row explains (an older run).
function importDecisionsList(report, questions, rep) {
  const answered = (questions || []).filter((q) => q.answered_at);
  const seen = new Set(answered.map((q) => q.kind + ' ' + (q.payload && q.payload.key)));
  const extra = (report && Array.isArray(report.decisions) ? report.decisions : []).filter((x) => !seen.has(x.kind + ' ' + x.key));
  const items = answered.map((q) => importAnsweredQuestion(q, rep))
    .concat(extra.map((x) => el('div', { class: 'q-sentence' }, el('span', { text: importDecisionSentence(x, rep) }))));
  return items;
}

// ---- word maps for the review and done screens ------------------------------------------
const IMPORT_RULE_WORDS = {
  cancel_reason_iff_cancelled: ['A cancelled deal has a cancel reason, and only a cancelled deal has one.', 'cancel reason and cancelled flag disagree'],
  cancel_reason_enum: ['Every cancel reason is one the app knows.', 'unknown cancel reason'],
  nonpender_is_earned: ['A deal paid in full at signing counts as earned.', 'paid in full at signing but not counted earned'],
  pending_requires_pender: ['Only a financed deal can be pending.', 'pending but not financed'],
  unpaid_pender_is_cancelled: ['A financed deal that never finished its down payment is marked cancelled.', 'never paid its down payment but not marked cancelled'],
  commission_source_enum: ['Every commission says where its number came from.', 'commission has no known origin'],
  computed_amount_matches: ['Every estimated commission equals volume times rate.', 'estimated commission is not volume times rate'],
  upgrade_existing_owner_null: ['An upgrade never carries the existing-owner mark.', 'an upgrade carrying the existing-owner mark'],
  volume_and_rate_positive: ['Volume and rate are both above zero.', 'volume or rate is zero'],
  required_fields_present: ['Every deal has its account, date, owner and every required field.', 'a required field is missing'],
  pender_has_final_payment_date: ['Every financed deal has a final payment date.', 'no final payment date'],
  volume_derivation_consistent: ['The volume matches the price the app derives it from.', 'volume does not match its price'],
  unpaid_is_terminal: ['A never-paid financed deal is truly dead, not still open.', 'marked never-paid while it may still be open'],
};
const importRuleWords = (name) => (IMPORT_RULE_WORDS[name] ? IMPORT_RULE_WORDS[name][0] : humanize(name));
const importRuleFail = (name) => (IMPORT_RULE_WORDS[name] ? IMPORT_RULE_WORDS[name][1] : humanize(name));

// Report-only classes (deals Westgate paid on that this import does not carry), in plain words.
function importRoWords(rep, targeted) {
  return {
    already_on_account: ['Already in ' + rep + '’s book', targeted ? 'Left as they are.' : rep + ' entered these before the import. Westgate’s paid amounts are not on them yet.'],
    absent_from_listing: ['Not in the sales report', 'Paid, but the sales report does not list them. A targeted import adds them.'],
    excluded_by_gate: ['Not a deal we import', 'Not a sale, or no volume.'],
    split_shell: ['Split payments on deals already counted', 'Paperwork twins of imported deals.'],
    could_not_scrape: ['Not on the dashboard', 'Listed with the deals to enter by hand.'],
    operator_skipped: ['Left out by your answer', 'You chose to leave these out.'],
    not_targeted: ['Outside this run’s account list', 'A full import picks them up.'],
    unclassified: ['Unexplained', 'We could not say why these are missing. Do not approve until this is understood.'],
    unknown: ['Unexplained', 'We could not say why these are missing. Do not approve until this is understood.'],
    legacy: ['Paid on, but not matched to a deal', 'This run predates the per-deal explanation. The full text report has the details.'],
  };
}
const IMPORT_RO_ORDER = ['already_on_account', 'absent_from_listing', 'excluded_by_gate', 'split_shell', 'could_not_scrape', 'operator_skipped', 'not_targeted', 'unclassified', 'unknown', 'legacy'];
// Older reports carry no class at all: never call those "unexplained".
const importRoClass = (x) => (x.class === undefined || x.class === null ? 'legacy' : (x.class || 'unknown'));
const importJobTargeted = (job) => !!(job && job.params && Array.isArray(job.params.accounts) && job.params.accounts.length);
// The paid state of a report-only row from its report status (the row carries no facts block).
function importRoPaid(row) {
  const st = String(row.status || row.bucket || '');
  if (/^IMPORT/.test(st)) return { state: 'paid', amount: row.amount, rate: null };
  if (/pending/i.test(st)) return { state: 'pending', amount: row.amount, rate: null };
  if (/notpaid/i.test(st)) return { state: 'not_paid', amount: row.amount, rate: null };
  if (/CHARGEBACK/i.test(st)) return { state: 'chargeback', amount: row.amount, rate: null };
  if (/REVIEW/i.test(st)) return { state: 'review', amount: null, rate: null };
  return { state: row.amount != null ? 'paid' : 'review', amount: row.amount, rate: null };
}
function importShellOutcome(row) {
  const r = String(row.reason || '');
  if (/own deal/i.test(r)) return 'to enter by hand as its own deal';
  if (/left unassigned/i.test(r)) return 'left out';
  if (/fold/i.test(r)) return 'added to the kept deal';
  if (/awaiting/i.test(r)) return 'waiting on your answer';
  const m = /split sibling of (\d+)/i.exec(r);
  return m ? 'twin of ' + m[1] : '';
}
function importRoTable(rows, cls) {
  const cols = [{ label: 'Account' }, { label: 'Westgate paid' }];
  if (cls === 'split_shell') cols.push({ label: 'Outcome' });
  if (cls === 'excluded_by_gate') cols.push({ label: 'Why' });
  return buildTable(cols, rows.map((x) => {
    const cells = [el('span', { class: 'mono-sm', text: String(x.account) }), importPaidWords(importRoPaid(x))];
    if (cls === 'split_shell') cells.push(importShellOutcome(x));
    if (cls === 'excluded_by_gate') cells.push(importGateWords(x.reason));
    return { cells };
  }), { noCollapse: true });
}
function importGateWords(reason) {
  const r = String(reason || '');
  const bits = [];
  if (/Sale=N/.test(r)) bits.push('not a sale');
  if (/\$0 gross/.test(r)) bits.push('no volume');
  if (/negative gross/.test(r)) bits.push('negative volume');
  if (/type E/.test(r)) bits.push('not a sale type we import');
  return bits.join(', ') || 'not a sale, or no volume';
}

// "Deals Westgate paid on that aren't in this import": one expandable per class, plain words.
function importReportOnlySection(cm, rep, opts = {}) {
  const wrap = el('div', {});
  const rows = cm && Array.isArray(cm.report_only) ? cm.report_only : [];
  const words = importRoWords(rep, opts.targeted);
  for (const cls of IMPORT_RO_ORDER) {
    const mine = rows.filter((x) => importRoClass(x) === cls);
    if (!mine.length) continue;
    const bad = cls === 'unclassified' || cls === 'unknown';
    wrap.append(importExpandable(words[cls][0], mine.length, () => importRoTable(mine, cls),
      { plain: words[cls][1], badge: bad ? severityBadge('error') : null }));
  }
  if (!rows.length) wrap.append(el('p', { class: 'muted small', text: opts.emptyText || 'None. Every deal Westgate paid on is in this import.' }));
  return wrap;
}

function importReconWords(rep) {
  return {
    imported: 'Imported',
    excluded_by_gate: 'Not a sale, or no volume',
    excluded_D: 'Paperwork rows, not sales',
    already_on_account: 'Already in ' + rep + '’s book',
    operator_skipped: 'Left out by your answer',
    could_not_scrape: 'Not on the dashboard',
    not_targeted: 'Outside this run’s account list',
    unparsed: 'Lines we could not read (skipped by your answer)',
  };
}
// "Every row of the sales report, accounted for."
function importReconciliation(lr, rep) {
  const wrap = el('div', {});
  if (!lr) {
    wrap.append(el('p', { class: 'muted small', text: 'This run predates the row-by-row check.' }));
    return wrap;
  }
  const lost = Array.isArray(lr.unaccounted) ? lr.unaccounted : [];
  if (!lr.complete || !lr.tie_out || lost.length) {
    const n = lost.length || '?';
    wrap.append(el('div', { class: 'callout callout-danger' }, el('div', { class: 'callout-body' },
      el('strong', { text: 'STOP: we lost track of ' + (lost.length ? intFmt(n) + (lost.length === 1 ? ' row' : ' rows') : 'some rows') + ', do not approve' }),
      lost.length ? el('p', { class: 'mono-sm', text: lost.join(', ') }) : el('p', { class: 'small', text: 'The row counts do not add up to the report.' }))));
  } else {
    wrap.append(el('p', { class: 'msg msg-ok', style: 'margin:0 0 8px', text: 'All ' + intFmt(lr.total_rows) + ' rows accounted for.' }));
  }
  const words = importReconWords(rep);
  const counts = lr.counts || {};
  const b = lr.buckets || {};
  const listCols = {
    excluded_by_gate: [{ key: 'account', label: 'Account' }, { key: 'flags', label: 'Why', fmt: (f) => importGateWords(Array.isArray(f) ? f.join(' ') : f) }],
    excluded_D: [{ key: 'account', label: 'Account' }, { key: 'money_bearing', label: 'Carries money' }],
    already_on_account: [{ key: 'account', label: 'Account' }],
    operator_skipped: [{ key: 'account', label: 'Account' }],
    could_not_scrape: [{ key: 'account', label: 'Account' }, { key: 'reason', label: 'What the dashboard said' }],
    not_targeted: [{ key: 'account', label: 'Account' }],
    unparsed: [{ key: 'line', label: 'Line', cls: 'num' }],
  };
  const rows = Object.keys(words).filter((k) => counts[k]).map((k) => ({
    cells: [words[k], intFmt(counts[k]), listCols[k] && Array.isArray(b[k]) && b[k].length
      ? el('button', { class: 'btn-link', onclick: (e) => {
        const tr = e.target.closest('tr');
        if (tr.nextSibling && tr.nextSibling.classList && tr.nextSibling.classList.contains('imp-sub')) { tr.nextSibling.remove(); return; }
        const sub = el('tr', { class: 'imp-sub' }, el('td', { colspan: '3' }, importObjTable(b[k], listCols[k])));
        tr.after(sub);
      } }, 'show')
      : ''],
  }));
  wrap.append(buildTable([{ label: 'Where each row went' }, { label: 'Rows', cls: 'num' }, { label: '' }], rows, { noCollapse: true }));
  if (lr.imported_pdf_absent && lr.imported_pdf_absent.length) {
    wrap.append(el('p', { class: 'muted small', style: 'margin-top:6px', text: 'Plus ' + intFmt(lr.imported_pdf_absent.length) + ' imported from the dashboard alone (not in the sales report): ' + lr.imported_pdf_absent.join(', ') }));
  }
  if (lr.report_groups && !lr.report_groups.tie_out) {
    wrap.append(el('p', { class: 'msg msg-err', style: 'margin-top:8px', text: 'STOP: the commission report’s rows do not all add up. Do not approve.' }));
  }
  return wrap;
}

// The "things to glance at" list shared by the review and done screens: [{title, count, build}].
function importGlanceItems(r, rep) {
  const items = [];
  const cm = r.commission || {};
  const xc = cm.cross_checks || {};
  const con = r.contract || {};
  const pend = r.penders || {};
  const san = r.sanity || {};
  const flagWords = (flags) => (Array.isArray(flags) ? flags : []).map((f) => f === 'multi-rate' ? 'paid in more than one line' : f === 'amount-vs-volume' ? 'amount does not match the report’s volume' : f === 'kept-earned' ? 'you counted it earned' : /^kept-advance/.test(f) ? 'an advance was kept on a never-paid deal' : String(f)).join('; ');
  const flagged = (cm.imported && Array.isArray(cm.imported.rows) ? cm.imported.rows : []).filter((x) => Array.isArray(x.flags) && x.flags.length);
  const add = (title, rows, cols, plain) => { if (rows && rows.length) items.push({ title, count: rows.length, build: () => importObjTable(rows, cols), plain }); };
  add('Paid amounts worth a second look', flagged, [{ key: 'account', label: 'Account' }, { key: 'owner', label: 'Owner' }, { key: 'imported_amount', label: 'Westgate paid', cls: 'num' }, { key: 'computed_amount', label: 'Standard rate would be', cls: 'num' }, { key: 'flags', label: 'Why', fmt: flagWords }],
    'The paid amount is on the deal. The note is for you to chase with accounting.');
  add('Westgate charged back these deals', cm.chargeback_review, [{ key: 'account', label: 'Account' }, { key: 'suggested_amount', label: 'Net on the report', cls: 'num' }, { key: 'cancelled', label: 'Cancelled' }],
    'Not imported with a paid amount. Check each by hand.');
  add('Paid by Westgate, but the paperwork says cancelled', xc.import_but_cancelled, [{ key: 'account', label: 'Account' }, { key: 'report_amount', label: 'Westgate paid', cls: 'num' }, { key: 'cancel_reason', label: 'Cancel reason', fmt: (v) => v === 'unpaid_pender' ? 'down payment never finished' : v === 'rescission' ? 'customer rescinded' : (v || '—') }],
    'Imported as cancelled with no commission.');
  add('Looks earned, but Westgate has not paid', xc.skip_notpaid_earned, [{ key: 'account', label: 'Account' }, { key: 'computed_amount', label: 'Standard-rate estimate', cls: 'num' }, { key: 'rate', label: 'Rate', fmt: importPct }],
    'Shown at the standard rate until a commission report pays them.');
  add('Volume on the commission report differs', xc.volume_mismatch, [{ key: 'account', label: 'Account' }, { key: 'deal_volume', label: 'Deal volume', cls: 'num' }, { key: 'report_volume', label: 'Report volume', cls: 'num' }],
    'The deal keeps the dashboard’s volume and Westgate’s paid amount.');
  add('Paid at an existing-owner rate', xc.existing_owner_rate, [{ key: 'account', label: 'Account' }, { key: 'rate', label: 'Rate', fmt: importPct }, { key: 'deal_date', label: 'Date' }],
    'The paid rate matches an existing-owner rate, so the deal is marked that way.');
  add('Not paid yet, but the report shows a rate', cm.rate_from_report, [{ key: 'account', label: 'Account' }, { key: 'rate', label: 'Report rate', fmt: importPct }, { key: 'amount_before', label: 'Standard rate', cls: 'num' }, { key: 'amount_after', label: 'At the report rate', cls: 'num' }],
    'That rate is used. The amount is still an estimate until Westgate pays.');
  add('Cancelled on paper, kept as earned by your answer', cm.kept_earned, [{ key: 'account', label: 'Account' }, { key: 'status_desc', label: 'Westgate status' }, { key: 'paid_amount', label: 'Westgate paid', cls: 'num' }, { key: 'by', label: 'Decided by' }]);
  add('Westgate’s payment overruled the paperwork', cm.arbitrated, [{ key: 'account', label: 'Account' }, { key: 'status_desc', label: 'Westgate status' }, { key: 'new_state', label: 'Now counted as' }]);
  add('Cancels close to the 90-day line', r.borderline, [{ key: 'account', label: 'Account' }, { key: 'gap', label: 'Days', cls: 'num' }, { key: 'call', label: 'Counted as', fmt: (v) => /cancel/i.test(String(v)) ? 'cancelled within 90 days' : 'a later default' }],
    'A cancel inside 90 days is a bad trade with no commission; later is a default the rep keeps. These sit near the line.');
  add('Data check notes', con.flags, [{ key: 'account', label: 'Account' }, { key: 'rule', label: 'Note', fmt: importRuleFail }],
    'Imported anyway; these never block.');
  add('Financed deals with no payment schedule', pend.sparse, [{ key: 'account', label: 'Account' }, { key: 'status_desc', label: 'Westgate status' }],
    'The dashboard shows no payment plan, so the final payment date is unknown.');
  const lo = r.listing_only && Array.isArray(r.listing_only.rows) ? r.listing_only.rows : [];
  if (lo.length) items.push({ title: 'Imported from the sales report only', count: lo.length, plain: 'The dashboard had nothing for these. Market, payment schedule and phone numbers are not in the sales report, so they are estimated or left empty.',
    build: () => importObjTable(lo, [{ key: 'account', label: 'Account' }, { key: 'owner', label: 'Owner' }, { key: 'deal_date', label: 'Date' }, { key: 'volume', label: 'Volume', cls: 'num' },
      { key: 'deal_type', label: 'Type', fmt: (v, row) => importTypeWord(v) + (row.financed ? ', financed' : ', paid in full') }, { key: 'cancelled', label: 'Counted as', fmt: (v, row) => (v ? 'cancelled' : row.commission_status || '—') },
      { key: 'paid_state', label: 'Westgate paid', fmt: (v) => importPaidWords({ state: v }) }]) });
  if (Array.isArray(san.zero_volume) && san.zero_volume.length) items.push({ title: 'Deals with no volume', count: san.zero_volume.length, build: () => el('p', { class: 'mono-sm', text: san.zero_volume.join(', ') }) });
  if (Array.isArray(san.empty_owners) && san.empty_owners.length) items.push({ title: 'Deals with no owner', count: san.empty_owners.length, build: () => el('p', { class: 'mono-sm', text: san.empty_owners.join(', ') }) });
  return items;
}
function importGlanceList(items) {
  if (!items.length) return el('p', { class: 'muted small', text: 'Nothing. Every deal looks the way the paperwork says.' });
  return el('div', {}, items.map((it) => importExpandable(it.title, it.count, it.build, { plain: it.plain })));
}

// ---- the four bands (review and done share them) ---------------------------------------
// DONE (green): what the import took care of. NEEDS YOUR ATTENTION (amber, open, highlighted):
// only what leaves the book inexact. WORTH A GLANCE (grey, closed): optional reading, never a
// thing left. FYI (grey): estimates, decisions, the full report.
function importBand(kind, title, countText, body, opts = {}) {
  const open = !!opts.open;
  const bodyEl = el('div', { class: 'imp-band-body' + (open ? '' : ' hidden') }, body);
  const chev = el('span', { class: 'imp-band-chev', text: open ? '▾' : '▸' });
  const head = el('button', { class: 'imp-band-head', type: 'button' },
    el('span', { text: title }), el('span', { class: 'imp-band-count', text: countText }), chev);
  head.addEventListener('click', () => { bodyEl.classList.toggle('hidden'); chev.textContent = bodyEl.classList.contains('hidden') ? '▸' : '▾'; });
  return el('div', { class: 'imp-band imp-band-' + kind }, head, bodyEl);
}

// One short line, with an optional list behind "Show".
function importBullet(text, buildList, opts = {}) {
  const li = el('li', { class: opts.cls || null });
  li.append(el('span', { text: text }));
  if (buildList) {
    const holder = el('div', { class: 'imp-show-body hidden' });
    let built = false;
    const btn = el('button', { class: 'btn-link', type: 'button' }, 'Show');
    btn.addEventListener('click', () => {
      if (!built) { holder.append(buildList()); built = true; }
      holder.classList.toggle('hidden');
      btn.textContent = holder.classList.contains('hidden') ? 'Show' : 'Hide';
    });
    li.append(' ', btn, holder);
  }
  if (opts.actions && opts.actions.length) li.append(el('div', { class: 'btn-row' }, opts.actions));
  return li;
}
const importPlural = (n, one, many) => intFmt(n) + ' ' + (n === 1 ? one : many);

// The page line: "<Rep>'s book: N deals. This import added K." (the roster's current count when
// it is loaded; otherwise the import's own numbers).
function importHeadline(screen, k, verb) {
  const roster = (C.users || []).find((u) => u.user_id === screen.job.target_user_id);
  const book = roster && typeof roster.deal_count === 'number' ? roster.deal_count : null;
  if (book == null) return el('p', { class: 'imp-lead', text: 'This import ' + verb + ' ' + importPlural(k, 'deal', 'deals') + ' to ' + screen.rep + '’s book.' });
  return el('p', { class: 'imp-lead', text: screen.rep + '’s book: ' + importPlural(book, 'deal', 'deals') + '. This import ' + verb + ' ' + intFmt(k) + '.' });
}

// Numbers shared by both screens.
function importReportNumbers(r) {
  const cm = r.commission || null;
  const lr = r.listing_reconciliation || null;
  const counts = r.counts || {};
  const rc = lr && lr.counts ? lr.counts : {};
  const rob = cm && cm.report_only_by_class ? cm.report_only_by_class : {};
  const alreadyN = rc.already_on_account != null ? rc.already_on_account : (rob.already_on_account || 0);
  const paperworkN = (rc.excluded_by_gate || 0) + (rc.excluded_D || 0) + (rc.unparsed || 0) + (lr ? 0 : (r.excluded_d || []).length);
  const rules = r.contract && Array.isArray(r.contract.by_rule) ? r.contract.by_rule : [];
  const failedRules = rules.filter((x) => x.severity !== 'flag' && x.fail > 0);
  const left = cm && cm.left_computed ? cm.left_computed : {};
  const leftN = (left.skip_notpaid || 0) + (left.skip_pending || 0) + (left.zero_rate || 0) + (left.missing_from_report || 0);
  const ro = cm && Array.isArray(cm.report_only) ? cm.report_only : [];
  return {
    cm, lr, counts, alreadyN, paperworkN, rules, failedRules, leftN, ro,
    unexplained: ro.filter((x) => importRoClass(x) === 'unclassified' || importRoClass(x) === 'unknown'),
    absent: ro.filter((x) => importRoClass(x) === 'absent_from_listing').map((x) => String(x.account)),
    preEntered: ro.filter((x) => importRoClass(x) === 'already_on_account'),
    leftShells: ro.filter((x) => importRoClass(x) === 'split_shell' && /left unassigned/i.test(String(x.reason || ''))),
    tombN: Array.isArray(r.tombstones) ? r.tombstones.length : 0,
    foldedN: cm && Array.isArray(cm.folded) ? cm.folded.length : 0,
    flaggedN: cm && Array.isArray(cm.flagged_shells) ? cm.flagged_shells.length : 0,
  };
}

// DONE bullets, shared: `will` = true on the review (future tense).
function importDoneBullets(r, screen, will, extra) {
  const n = importReportNumbers(r);
  const rep = screen.rep;
  const cm = n.cm;
  const ul = el('ul', { class: 'imp-bullets' });
  const c = n.counts;
  const breakdown = intFmt(c.earned) + ' earned, ' + intFmt(c.pending) + ' pending, ' + intFmt(c.cancelled) + ' cancelled';
  if (extra && extra.importedLine) ul.append(extra.importedLine);
  else ul.append(importBullet((will ? 'Will import ' : 'Imported ') + importPlural(c.total || 0, 'deal', 'deals') + ': ' + breakdown + '.'));
  if (cm) {
    const imp = cm.imported || {};
    ul.append(importBullet((will ? 'Applies' : 'Applied') + ' Westgate’s paid amounts to ' + importPlural(imp.count || 0, 'deal', 'deals') + ', ' + money(imp.total) + '.',
      (imp.rows || []).length ? () => importObjTable(imp.rows, [{ key: 'account', label: 'Account' }, { key: 'owner', label: 'Owner' }, { key: 'imported_amount', label: 'Westgate paid', cls: 'num' }, { key: 'imported_rate', label: 'Rate', fmt: importPct }, { key: 'computed_amount', label: 'Standard rate would be', cls: 'num' }]) : null));
  }
  if (n.alreadyN) {
    const list = n.lr && n.lr.buckets && Array.isArray(n.lr.buckets.already_on_account) && n.lr.buckets.already_on_account.length ? n.lr.buckets.already_on_account : null;
    ul.append(importBullet((will ? 'Leaves ' : 'Left ') + importPlural(n.alreadyN, 'deal', 'deals') + ' already in the app as ' + (n.alreadyN === 1 ? 'it is.' : 'they are.'),
      list ? () => importObjTable(list, [{ key: 'account', label: 'Account' }]) : null));
  }
  if (n.paperworkN) {
    const b = n.lr && n.lr.buckets ? n.lr.buckets : {};
    ul.append(importBullet((will ? 'Skips ' : 'Skipped ') + importPlural(n.paperworkN, 'row', 'rows') + ' that ' + (n.paperworkN === 1 ? 'is not a sale.' : 'are not sales.'), () => el('div', {},
      (b.excluded_by_gate || []).length ? importObjTable(b.excluded_by_gate, [{ key: 'account', label: 'Account' }, { key: 'flags', label: 'Why', fmt: (f) => importGateWords(Array.isArray(f) ? f.join(' ') : f) }]) : null,
      (b.excluded_D || []).length ? importObjTable(b.excluded_D, [{ key: 'account', label: 'Paperwork row' }, { key: 'money_bearing', label: 'Carries money' }]) : null,
      (b.unparsed || []).length ? importObjTable(b.unparsed, [{ key: 'line', label: 'Line we could not read', cls: 'num' }]) : null,
      !n.lr && (r.excluded_d || []).length ? importObjTable(r.excluded_d, [{ key: 'account', label: 'Paperwork row' }, { key: 'date', label: 'Date' }, { key: 'volume', label: 'Volume', cls: 'num' }]) : null)));
  }
  if (n.foldedN || n.flaggedN) {
    ul.append(importBullet((will ? 'Folds ' : 'Folded ') + importPlural(n.foldedN + n.flaggedN, 'split payment', 'split payments') + ' into ' + (n.foldedN + n.flaggedN === 1 ? 'its deal' : 'their deals') + (n.flaggedN ? ', ' + intFmt(n.flaggedN) + ' flagged for a glance.' : '.'), () => el('div', {},
      n.foldedN ? importObjTable(cm.folded.map((f) => ({ kept_account: f.kept_account, shells: f.shells.map((s) => s.account + ' ' + money(s.amount)).join(', '), sum: f.sum })), [{ key: 'kept_account', label: 'Deal' }, { key: 'shells', label: 'Payments added' }, { key: 'sum', label: 'Commission now', cls: 'num' }]) : null,
      n.flaggedN ? importObjTable(cm.flagged_shells, [{ key: 'kept_account', label: 'Deal' }, { key: 'account', label: 'Payment on' }, { key: 'amount', label: 'Added', cls: 'num' }, { key: 'implied_rate', label: 'Rate it implies', fmt: importPct }]) : null)));
  }
  if (n.tombN) {
    ul.append(importBullet((will ? 'Records ' : 'Recorded ') + importPlural(n.tombN, 'never-paid deal', 'never-paid deals') + ' as cancelled at $0, so the book stays complete.',
      () => importObjTable(r.tombstones, [{ key: 'account', label: 'Account' }, { key: 'owner', label: 'Owner' }, { key: 'deal_date', label: 'Date' }, { key: 'volume', label: 'Volume', cls: 'num' }, { key: 'amount', label: 'Would have paid', cls: 'num' }])));
  }
  if (n.lr && n.lr.complete && n.lr.tie_out && !(n.lr.unaccounted || []).length) {
    ul.append(importBullet('Every one of the ' + intFmt(n.lr.total_rows) + ' sales-report rows is accounted for.', () => importReconciliation(n.lr, rep)));
  }
  if (n.rules.length && !n.failedRules.length) {
    const post = r.post_contract;
    ul.append(importBullet('Passed ' + intFmt(n.rules.length) + ' of ' + intFmt(n.rules.length) + ' data checks' + (post && post.ok === true ? ' on every landed deal.' : '.'),
      () => buildTable([{ label: 'Check' }, { label: 'Result' }], n.rules.map((x) => ({ cells: [importRuleWords(x.name), x.fail > 0 ? intFmt(x.fail) + ' worth a glance' : 'passed'] })), { noCollapse: true })));
  }
  const prior = Array.isArray(r.prior_decisions) ? r.prior_decisions : [];
  if (prior.length) {
    ul.append(importBullet((will ? 'Reuses ' : 'Reused ') + importPlural(prior.length, 'decision', 'decisions') + ' from your last import.', () => el('div', {},
      el('div', { class: 'q-answers' }, prior.map((d) => el('div', { class: 'q-sentence' }, el('span', { text: importDecisionSentence(d, rep) }),
        el('span', { class: 'muted small', text: ' · from the import of ' + (d.at ? fmtISODate(String(d.at).slice(0, 10)) : 'an earlier date') + (d.by ? ', by ' + d.by : '') })))),
      el('p', { class: 'muted small', style: 'margin:8px 0 0', text: 'To answer them again: stop this import and start a new one with “Ask me everything again” ticked.' }))));
  }
  return ul;
}

// STOP items shared by both screens (each leaves the book inexact or blocks the import).
function importStopItems(r, screen, isDone) {
  const n = importReportNumbers(r);
  const items = [];
  const stop = (line, body) => items.push({ line, body, stop: true });
  if (n.lr && (!n.lr.complete || !n.lr.tie_out || (n.lr.unaccounted || []).length)) {
    const lost = n.lr.unaccounted || [];
    stop('STOP: we lost track of ' + (lost.length ? importPlural(lost.length, 'row', 'rows') : 'some rows') + ', do not approve.', lost.length ? el('p', { class: 'mono-sm', text: lost.join(', ') }) : null);
  }
  if (n.failedRules.length && r.contract) {
    const v = r.contract.violations || [];
    stop('STOP: ' + importPlural(v.length, 'deal fails', 'deals fail') + ' a data check. The import will be refused.', importObjTable(v, [{ key: 'account', label: 'Account' }, { key: 'rule', label: 'What failed', fmt: importRuleFail }]));
  }
  const pc = r.post_contract;
  if (isDone && pc && pc.ok === false) {
    stop('STOP: ' + importPlural((pc.violations || []).length, 'deal landed', 'deals landed') + ' with a data problem. Open each from Users and correct it.', importObjTable(pc.violations || [], [{ key: 'account', label: 'Account' }, { key: 'rule', label: 'What failed', fmt: importRuleFail }]));
  } else if (isDone && pc && pc.ok === null) {
    stop('STOP: could not re-check what landed. Run the integrity check for ' + screen.rep + '.', null);
  }
  if (n.cm && n.cm.parse && n.cm.parse.self_validation_pass === false) stop('STOP: the commission report’s lines do not add up to its total.', null);
  if (n.lr && n.lr.report_groups && n.lr.report_groups.tie_out === false) stop('STOP: the commission report’s rows do not all add up.', null);
  if (r.employee_guard && r.employee_guard.status && r.employee_guard.status !== 'match') stop('STOP: the two PDFs belong to different reps.', null);
  if (n.unexplained.length) stop('STOP: Westgate paid on ' + importPlural(n.unexplained.length, 'deal', 'deals') + ' we cannot explain.', importRoTable(n.unexplained, 'unknown'));
  return items;
}

function importAttentionBody(items, emptyLine) {
  if (!items.length) return el('p', { class: 'msg msg-ok', style: 'margin:0', text: emptyLine });
  const ol = el('ol', { class: 'imp-todo' });
  for (const it of items) {
    const li = el('li', { class: it.stop ? 'imp-stop' : null }, el('div', { class: 'imp-todo-line', text: it.line }));
    if (it.body) li.append(it.body);
    if (it.actions && it.actions.length) li.append(el('div', { class: 'btn-row' }, it.actions));
    ol.append(li);
  }
  return ol;
}

function importGlanceBand(r, screen) {
  const items = importGlanceItems(r, screen.rep);
  return importBand('glance', 'Worth a glance', importPlural(items.length, 'list', 'lists') + ', optional', importGlanceList(items));
}

// FYI lines shared by both screens; `more` are extra {text, build?} lines the caller adds.
function importFyiBand(r, screen, more) {
  const n = importReportNumbers(r);
  const rep = screen.rep;
  const ul = el('ul', { class: 'imp-bullets' });
  if (!n.cm) ul.append(importBullet('No commission report was uploaded, so every commission is the standard-rate estimate.'));
  else if (n.leftN) ul.append(importBullet(importPlural(n.leftN, 'deal', 'deals') + ' Westgate has not paid yet ' + (n.leftN === 1 ? 'shows' : 'show') + ' the standard-rate estimate. The next commission report updates ' + (n.leftN === 1 ? 'it.' : 'them.')));
  for (const m of (more || [])) ul.append(importBullet(m.text, m.build || null, { actions: m.actions || null }));
  const decisions = importDecisionsList(r, screen.questions, rep);
  ul.append(importBullet('Your decisions this run: ' + intFmt(decisions.length) + '.', decisions.length ? () => el('div', { class: 'q-answers' }, decisions) : null));
  if (n.ro.length) ul.append(importBullet('Deals Westgate paid on that are not in this import: ' + intFmt(n.ro.length) + '.', () => importReportOnlySection(n.cm, rep, { targeted: importJobTargeted(screen.job) })));
  const skippedLo = r.listing_only && Array.isArray(r.listing_only.skipped) ? r.listing_only.skipped : [];
  if (skippedLo.length) ul.append(importBullet(importPlural(skippedLo.length, 'account', 'accounts') + ' asked for but not built from the sales report.', () => importObjTable(skippedLo, [{ key: 'account', label: 'Account' }, { key: 'reason', label: 'Why' }])));
  const extras = [
    ['Recovered from the dashboard alone', r.pdf_absent, [{ key: 'account', label: 'Account' }]],
    ['Sales split across contracts', r.split_groups, [{ key: 'accounts', label: 'Accounts' }, { key: 'asymmetry', label: 'Legs disagree' }]],
    ['Asked for, but not a deal', r.targeted_excluded, [{ key: 'account', label: 'Account' }, { key: 'reasons', label: 'Why', fmt: (v) => (Array.isArray(v) ? v.map((x) => x === '$0-volume' ? 'no volume' : x === 'non-sale' ? 'not a sale' : x === 'type-E' ? 'not a sale type we import' : x).join(', ') : '—') }]],
  ];
  for (const [label, rows, cols] of extras) if (Array.isArray(rows) && rows.length) ul.append(importBullet(label + ': ' + intFmt(rows.length) + '.', () => importObjTable(rows, cols)));
  const link = importReportLink(screen.reportUrl, screen.reportStatus, screen.purgedAt);
  if (link) ul.append(el('li', {}, link));
  if (r.finished_at) ul.append(importBullet('Finished ' + fmtDateTime(r.finished_at) + '.'));
  return importBand('fyi', 'FYI', importPlural(ul.children.length, 'note', 'notes'), ul, { open: true });
}

// ---- the review -------------------------------------------------------------------------
function importRenderReport(r, screen) {
  const n = importReportNumbers(r);
  const root = el('div', {});
  root.append(importBand('done', 'Done', importPlural(n.counts.total || 0, 'deal', 'deals'), importDoneBullets(r, screen, true), { open: true }));

  const items = importStopItems(r, screen, false);
  const open = (screen.questions || []).filter((q) => !q.answered_at);
  if (open.length) items.push({ line: importPlural(open.length, 'question', 'questions') + ' waiting for your answer.', body: el('div', {}, open.map((q) => importQuestionCard(q, IMP.detail || { drafts: {}, msgs: {} }, false, screen.rep))) });
  root.append(importBand('attention', 'Needs your attention', String(items.length), importAttentionBody(items, 'Nothing. Ready to approve.'), { open: true }));

  root.append(importGlanceBand(r, screen));

  const more = [];
  if ((r.could_not_scrape || []).length) more.push({ text: importPlural(r.could_not_scrape.length, 'deal', 'deals') + ' could not be pulled from the dashboard. After the import, enter ' + (r.could_not_scrape.length === 1 ? 'it' : 'them') + ' by hand.',
    build: () => importObjTable(r.could_not_scrape, [{ key: 'account', label: 'Account' }, { key: 'owner', label: 'Owner' }, { key: 'deal_date', label: 'Date' }, { key: 'volume', label: 'Volume', cls: 'num' }, { key: 'report_amount', label: 'Westgate paid', cls: 'num' }, { key: 'reason', label: 'What the dashboard said' }]) });
  if (n.absent.length) more.push({ text: importPlural(n.absent.length, 'deal', 'deals') + ' Westgate paid on ' + (n.absent.length === 1 ? 'is' : 'are') + ' not in the sales report. A targeted import after this one adds ' + (n.absent.length === 1 ? 'it.' : 'them.'), build: () => el('p', { class: 'mono-sm', text: n.absent.join(', ') }) });
  root.append(importFyiBand(r, screen, more));
  return root;
}

function importReviewCard(report, screen) {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Ready for your approval' }),
      el('span', { class: 'badge badge-warning', text: 'nothing written yet' })));
  if (!report) {
    card.append(el('p', { class: 'msg msg-err', text: 'The report is still being written. Refresh in a moment.' }));
    return card;
  }
  card.append(importHeadline(screen, (report.counts && report.counts.total) || 0, 'will add'));
  card.append(importRenderReport(report, screen));
  return card;
}

// ---- done ---------------------------------------------------------------------------------
function importResultsCard(report, screen) {
  const { rep, job } = screen;
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Done' }), el('span', { class: 'badge badge-success', text: 'imported' })));
  if (!report) {
    card.append(el('p', { class: 'msg msg-err', text: 'The import finished but left no report.' }));
    return card;
  }
  if (report.nothing_to_import) {
    card.append(el('p', { class: 'imp-lead', text: 'Nothing to import: ' + rep + '’s book already had every deal in the report (' + intFmt(report.already_present) + ').' }));
    card.append(importReportLink(screen.reportUrl, screen.reportStatus, screen.purgedAt));
    return card;
  }
  const n = importReportNumbers(report);
  const ins = report.insert || {};
  const rec = report.reconcile || {};
  const cm = n.cm;
  card.append(importHeadline(screen, ins.inserted || 0, 'added'));

  // 1. DONE
  const c = n.counts;
  const importedLine = importBullet('Imported ' + importPlural(ins.inserted || 0, 'deal', 'deals') + ': ' + intFmt(c.earned) + ' earned, ' + intFmt(c.pending) + ' pending, ' + intFmt(c.cancelled) + ' cancelled.' +
    (ins.already_present ? ' ' + importPlural(ins.already_present, 'was', 'were') + ' already there and skipped.' : ''));
  card.append(importBand('done', 'Done', importPlural(ins.inserted || 0, 'deal', 'deals'), importDoneBullets(report, screen, false, { importedLine }), { open: true }));

  // 2. NEEDS YOUR ATTENTION
  const items = importStopItems(report, screen, true);
  const manual = Array.isArray(rec.manual_entry) ? rec.manual_entry.map(String) : [];
  const byAcct = new Map((report.could_not_scrape || []).map((x) => [String(x.account), x]));
  const manualRows = manual.map((a) => Object.assign({ account: a }, byAcct.get(a) || {}));
  if (manualRows.length) {
    const lines = manualRows.map((m) => [m.account, m.owner || '', m.deal_date ? fmtISODate(m.deal_date) : '', m.volume == null ? '' : money(m.volume), m.report_amount != null ? 'Westgate paid ' + money(m.report_amount) : ''].filter(Boolean).join(' · '));
    items.push({
      line: importPlural(manualRows.length, 'deal', 'deals') + ' we could not get from the dashboard.',
      body: buildTable([{ label: 'Account' }, { label: 'Owner' }, { label: 'Date' }, { label: 'Volume', cls: 'num' }, { label: 'Westgate paid' }],
        manualRows.map((m) => ({ cells: [el('span', { class: 'mono-sm', text: m.account }), m.owner || '—', m.deal_date ? fmtISODate(m.deal_date) : '—', m.volume == null ? '—' : money(m.volume), m.report_amount != null ? money(m.report_amount) : '—'] })), { noCollapse: true }),
      actions: [
        importFollowUpButton(job, rep, 'Import from the sales report', { mode: 'listing_only', accounts: manual }, 'the deals the dashboard could not return, built from the sales report'),
        el('button', { class: 'btn btn-small', onclick: () => importCopyText('Deals to add for ' + rep + ':\n' + lines.join('\n'), 'the list for ' + rep) }, 'Copy list for ' + rep),
      ],
    });
  }
  if (n.absent.length) {
    items.push({
      line: importPlural(n.absent.length, 'deal', 'deals') + ' Westgate paid on ' + (n.absent.length === 1 ? 'is' : 'are') + ' not in the sales report.',
      body: el('p', { class: 'mono-sm', text: n.absent.join(', ') }),
      actions: [importTargetedFollowUp(job, rep, n.absent)],
    });
  }
  const preEntered = importJobTargeted(job) ? [] : n.preEntered;
  if (preEntered.length) {
    const total = preEntered.reduce((s, x) => s + (Number(x.amount) || 0), 0);
    items.push({
      line: importPlural(preEntered.length, 'deal', 'deals') + ' ' + rep + ' entered by hand may not match what Westgate paid, ' + money(total) + '. Reconcile: coming next.',
      body: importRoTable(preEntered, 'already_on_account'),
      actions: [el('button', { class: 'btn btn-small', onclick: () => importCopyText('Deals ' + rep + ' entered by hand, with what Westgate paid:\n' + preEntered.map((x) => x.account + ' · ' + importPaidWords(importRoPaid(x))).join('\n'), 'the list') }, 'Copy list')],
    });
  }
  const shellLines = [];
  for (const s of (rec.own_deal_shells || (cm && cm.own_deal_shells) || [])) shellLines.push(money(s.amount) + ' on ' + s.account + ': enter it by hand as its own deal.');
  for (const s of n.leftShells) shellLines.push(money(s.amount) + ' on ' + s.account + ': left out by your answer.');
  if (shellLines.length) {
    items.push({
      line: importPlural(shellLines.length, 'split payment', 'split payments') + ' not folded into any deal.',
      body: el('ul', { class: 'imp-plain-list' }, shellLines.map((t) => el('li', { text: t }))),
      actions: [el('button', { class: 'btn btn-small', onclick: () => importCopyText('Split payments for ' + rep + ':\n' + shellLines.join('\n'), 'the list') }, 'Copy list')],
    });
  }
  card.append(importBand('attention', 'Needs your attention', String(items.length), importAttentionBody(items, 'Nothing. This book is exact.'), { open: true }));

  // 3. WORTH A GLANCE
  card.append(importGlanceBand(report, screen));

  // 4. FYI
  const more = [{ text: 'The report you approved.', build: () => importRenderReport(report, screen) }];
  card.append(importFyiBand(report, screen, more));
  return card;
}

// A follow-up import that reuses this job's PDFs (B2 items 1 and 2): a targeted import for deals
// paid on but missing from the sales report, or a listing-only import for deals the dashboard could
// not return. When the parent's files are gone (purged), the create form opens prefilled instead.
function importFollowUpButton(job, rep, label, params, what) {
  const btn = el('button', { class: 'btn btn-small btn-primary' }, label + ' (' + intFmt(params.accounts.length) + ')');
  btn.addEventListener('click', async () => {
    if (job._preview) { toast('ok', 'Preview only: nothing was started.'); return; }
    btn.disabled = true;
    try {
      const resp = await adminApi('create_import_job', { target_user_id: job.target_user_id, params: Object.assign({}, params, { parent_job_id: job.id }) });
      toast('ok', 'Started: ' + what + '. It gets going within about 20 seconds.');
      IMP.jobs = null;
      nav('tools/import/' + resp.job.id);
    } catch (e) {
      btn.disabled = false;
      if (e.handled) return;
      if (e.code === 'parent_files_missing' || e.code === 'parent_not_found') {
        IMP.create = importFreshCreate();
        IMP.create.targetId = job.target_user_id;
        IMP.create.accounts = params.accounts.join(', ');
        IMP.create.mode = params.mode || null;
        IMP.create.note = 'This import’s files are gone, so upload both PDFs again. Prefilled for ' + rep + ' with ' + importPlural(params.accounts.length, 'account', 'accounts') + ': ' + what + '.';
        nav('tools/import');
        return;
      }
      toast('err', e.code === 'job_active' ? 'Another import for ' + rep + ' is still running. Wait for it to finish.' : e.message);
    }
  });
  return btn;
}
function importTargetedFollowUp(job, rep, accounts) {
  return importFollowUpButton(job, rep, 'Start a targeted import', { accounts }, 'the deals Westgate paid on that the sales report does not list');
}

// ---- failed ------------------------------------------------------------------------------
const IMPORT_FAIL_WORDS = {
  contract_violation: ['Some deals failed a data check, so nothing was written.', 'Fix the cause (often an answer to a question), then start a new import with the same PDFs.'],
  insert_failed: ['Writing stopped partway. Some deals may already be on the book.', 'Start a new import with the same PDFs. Deals already on the book are skipped, never duplicated.'],
  commission_parse_failed: ['The commission report could not be read. Nothing was written.', 'Export it again from Westgate and start a new import.'],
  pdf_parse_failed: ['The sales report could not be read. Nothing was written.', 'Export it again from Westgate and start a new import.'],
  pdf_missing: ['An uploaded PDF could not be opened. Nothing was written.', 'Upload it again in a new import.'],
  scrape_no_session: ['The dashboard sign-in could not be refreshed. Nothing was written.', 'Start a new import. If the automatic sign-in fails again, the runner asks you for one.'],
  no_session: ['No dashboard sign-in worked after three tries. Nothing was written.', 'Check the runner’s Westgate login, then start a new import.'],
  scrape_incomplete: ['Some accounts could not be pulled from the dashboard. Nothing was written.', 'Start a new import; the runner asks what to do about them.'],
  employee_mismatch: ['The two PDFs belong to different reps. Nothing was written.', 'Check the files and start a new import.'],
  target_user_missing: ['The target account no longer exists.', 'Nothing to do.'],
  resume_checkpoint_missing: ['The runner restarted mid-write and its saved plan was gone.', 'Check what landed on the book before starting a new import.'],
  job_state_lost: ['The job changed under the runner.', 'Check the book, then start a new import if needed.'],
  db_read_failed: ['The database could not be read. Nothing was written.', 'Start a new import.'],
  runner_crash: ['The runner hit an unexpected error.', 'Start a new import. If it happens again, the runner’s logs have the cause.'],
  runner_bug: ['The runner hit an unexpected error.', 'Start a new import. If it happens again, the runner’s logs have the cause.'],
};
const IMPORT_FAIL_DEFAULT_WORDS = ['This import stopped.', 'Nothing is written before approval. Start a new import with the same PDFs.'];

function importFailedCard(job, report, screen) {
  const rep = screen.rep;
  const words = IMPORT_FAIL_WORDS[job.error_code] || IMPORT_FAIL_DEFAULT_WORDS;
  const v = report && report.contract && Array.isArray(report.contract.violations) ? report.contract.violations : [];
  const body = el('div', { class: 'callout-body' },
    el('strong', { text: 'This import failed. ' + words[0] }),
    v.length ? el('div', { style: 'margin-top:8px' },
      el('p', { class: 'small strong', text: intFmt(v.length) + (v.length === 1 ? ' deal was refused:' : ' deals were refused:') }),
      importObjTable(v, [{ key: 'account', label: 'Account' }, { key: 'rule', label: 'What failed', fmt: importRuleFail }])) : null,
    el('p', { class: 'small', style: 'margin-top:8px' }, el('b', { text: 'What to do: ' }), words[1]),
    job.error_detail ? importExpandable('Technical detail (for the developer)', 1, () => el('pre', { class: 'imp-detail-pre', text: String(job.error_detail) }), { countText: 'show' }) : null);
  return el('div', { class: 'callout callout-danger' }, body);
}

// ---- actions: approve / stop / purge ------------------------------------------------------
function importActionsCard(job, screen) {
  const { rep, email, purgedAt } = screen;
  const card = el('div', { class: 'card' }, el('div', { class: 'card-title' }, el('h2', { text: 'Actions' })));
  const row = el('div', { class: 'btn-row' });
  const p = job.progress || {};
  const n = typeof p.counts === 'object' && p.counts && typeof p.counts.to_insert === 'number' ? p.counts.to_insert
    : (job.report && job.report.counts && typeof job.report.counts.total === 'number' ? job.report.counts.total : null);
  const dealsWord = n == null ? 'these deals' : intFmt(n) + (n === 1 ? ' deal' : ' deals');

  if (job.status === 'awaiting_review') {
    const approve = el('button', { class: 'btn btn-primary' }, '✓ Approve: import ' + dealsWord + ' for ' + rep);
    approve.addEventListener('click', () => {
      if (job._preview) { toast('ok', 'Preview only: nothing was approved.'); return; }
      confirmModal({
        title: 'Import ' + dealsWord + ' into ' + rep + '’s book?',
        typed: 'IMPORT',
        confirmLabel: 'Approve',
        body: el('div', {},
          el('p', { text: 'Writing starts right away and cannot be stopped or undone from here. Deals already on the book are skipped.' })),
        onConfirm: async () => {
          try {
            await adminApi('approve_import_job', { job_id: job.id, confirm: 'IMPORT' });
          } catch (e) {
            if (e.code === 'not_awaiting_review') { importRefreshDetail(); throw new Error(e.message); }
            throw e;
          }
          toast('ok', 'Approved. Writing ' + rep + '’s deals now.');
          importRefreshDetail();
        },
      });
    });
    row.append(approve);
  }

  if (IMPORT_ABORTABLE_STATUSES.includes(job.status)) {
    const abort = el('button', { class: 'btn btn-danger-outline' }, '⏹ Stop this import');
    abort.addEventListener('click', () => {
      if (job._preview) { toast('ok', 'Preview only.'); return; }
      const why = job.status === 'queued' ? 'It is removed from the queue.'
        : job.status === 'awaiting_review' ? 'The report is discarded.'
          : 'The runner stops within about 30 seconds.';
      confirmModal({
        title: 'Stop this import?',
        danger: true,
        confirmLabel: 'Stop it',
        body: el('div', {}, el('p', { text: why + ' Nothing has been written to ' + rep + '’s book. To try again, start a new import.' })),
        onConfirm: async () => {
          try {
            await adminApi('abort_import_job', { job_id: job.id });
          } catch (e) {
            if (e.code === 'not_abortable') { importRefreshDetail(); throw new Error(e.message); }
            throw e;
          }
          toast('ok', 'Stopping.');
          importRefreshDetail();
        },
      });
    });
    row.append(abort);
  } else if (job.status === 'approved' || job.status === 'inserting') {
    row.append(el('span', { class: 'muted small', text: 'Writing has started and runs to the end.' }));
  }

  if (IMPORT_TERMINAL_STATUSES.includes(job.status)) {
    if (purgedAt) {
      row.append(el('span', { class: 'muted small' }, 'Files removed ', relTimeEl(purgedAt), '.'));
    } else {
      const purge = el('button', { class: 'btn btn-danger-outline' }, '🗑 Remove the files');
      purge.addEventListener('click', () => {
        if (job._preview) { toast('ok', 'Preview only.'); return; }
        confirmModal({
          title: 'Remove this import’s files?',
          danger: true,
          confirmLabel: 'Remove files',
          body: el('div', {}, el('p', { text: 'Deletes the uploaded PDFs and the text report from storage. This page keeps its summary. ' + rep + '’s book is not touched. This cannot be undone.' })),
          onConfirm: async () => {
            const resp = await adminApi('purge_import_job', { job_id: job.id });
            toast('ok', 'Removed ' + intFmt(resp && resp.deleted) + ' file(s).');
            importRefreshDetail();
          },
        });
      });
      row.append(purge);
    }
  }
  if (!row.childNodes.length) row.append(el('span', { class: 'muted small', text: 'Nothing to do right now.' }));
  card.append(row);
  return card;
}

// ---- preview: every screen from made-up data (#/tools/import/preview) ----------------------
// Admin-gated like the whole panel; not linked from anywhere. Nothing here is real or sent.
function importPreviewFixtures() {
  const rep = 'Jane';
  const email = 'jane.example@example.com';
  const F = (over) => Object.assign({ account: '10000000001', owner: 'Pat Example', deal_date: '2025-03-14', volume: 24000, deal_type: 'new', financed: true,
    status_desc: 'OPEN-OPEN-GOOD-ESCROW', in_sales_report: true, on_dashboard: true, paid: { state: 'paid', amount: 2400, rate: 10 } }, over || {});
  const t = new Date(Date.now() - 3600 * 1000).toISOString();
  const opt = (pairs) => pairs.map(([key, label]) => ({ key, label }));
  const qs = [
    { kind: 'division', payload: { key: 'CONCIERGE EXPERIENCES', context: { division: 'CONCIERGE EXPERIENCES', count: 14 }, rows: [F(), F({ account: '10000000002', owner: 'Sam Example', volume: 9000, deal_type: 'upgrade', financed: false, paid: { state: 'not_paid', amount: 540, rate: 6 } })], more: 12 },
      options: opt([['OWNER REFERRAL', 'Owner Referral'], ['WESTGATE RESORTS MARKETING', 'Westgate Resorts Marketing'], ['V.O.A.', 'VOA'], ['IN HOUSE', 'In House'], ['MAILOUT', 'Mailout'], ['__RAW__', 'store raw as-is']]) },
    { kind: 'status', payload: { key: 'CANCEL-MAILOUT', context: { status_desc: 'CANCEL-MAILOUT', count: 2 }, rows: [F({ status_desc: 'CANCEL-MAILOUT', paid: { state: 'not_paid', amount: 2400, rate: 10 } }), F({ account: '10000000003', owner: 'Lee Example', status_desc: 'CANCEL-MAILOUT', paid: { state: 'paid', amount: 1200, rate: 10 } })], more: 0 },
      options: opt([['cancelled', 'cancelled (rep not paid)'], ['earned', 'earned (later default, rep keeps it)']]) },
    { kind: 'mismatch', payload: { key: '10000000001', context: { account: '10000000001', volume: { pdf: 24000, dashboard: 22000, mismatch: true }, type: { pdf: 'N', dashboard: 'U', mismatch: true } }, facts: F() },
      options: opt([['pdf', 'use PDF value'], ['dashboard', 'use dashboard value'], ['skip', 'skip this deal (do not import)']]) },
    { kind: 'blocking', payload: { key: '10000000004', context: { account: '10000000004', reason: 'negative volume (-19000)' }, facts: F({ account: '10000000004', volume: -19000, deal_type: 'upgrade', paid: { state: 'unknown' } }) },
      options: opt([['skip', 'skip this deal (do not import)'], ['abort', 'abort the run (I will investigate)']]) },
    { kind: 'penderLiveness', payload: { key: 'PENDING-HOLD', context: { status_desc: 'PENDING-HOLD', count: 1 }, rows: [F({ status_desc: 'PENDING-HOLD', paid: { state: 'pending', amount: 1440, rate: 6 } })], more: 0 },
      options: opt([['live', 'live open pender (pending, commission stands)'], ['terminal', 'terminal / unpaid (cancelled, $0)']]) },
    { kind: 'dashboardDealType', payload: { key: '10000000005', context: { account: '10000000005', contract_origin: null }, facts: F({ account: '10000000005', deal_date: null, deal_type: null, financed: null, in_sales_report: false }) },
      options: opt([['new', 'new'], ['upgrade', 'upgrade']]) },
    { kind: 'dashboardPenderStatus', payload: { key: '10000000005', context: { account: '10000000005', fdp_set: false, has_schedule: false }, facts: F({ account: '10000000005', deal_date: null, financed: null, in_sales_report: false }) },
      options: opt([['pender', 'pender (financed)'], ['non-pender', 'full-down (paid in full at signing)']]) },
    { kind: 'tradeEquity', payload: { key: '10000000001', context: { account: '10000000001', purchase_price: 26000, volume: 24000 }, facts: F() },
      options: opt([['align', 'align basis'], ['abort', 'abort the run (I will investigate)']]) },
    { kind: 'tombstoneDealType', payload: { key: '10000000006', context: { account: '10000000006', contract_origin: null }, facts: F({ account: '10000000006', owner: 'Kim Example', status_desc: null, on_dashboard: false, deal_type: null, paid: { state: 'not_paid', amount: 900, rate: 6 } }) },
      options: opt([['new', 'new'], ['upgrade', 'upgrade']]) },
    { kind: 'tombstoneCancelReason', payload: { key: '10000000006', context: { account: '10000000006', pdf_absent: false, full_down: 'Y' }, facts: F({ account: '10000000006', owner: 'Kim Example', status_desc: null, on_dashboard: false, financed: false, paid: { state: 'not_paid', amount: 900, rate: 6 } }) },
      options: opt([['unpaid_pender', 'unpaid pender'], ['rescission', 'rescission']]) },
    { kind: 'cookie', payload: { key: 'cookie-1', title: 'The runner needs a fresh dashboard sign-in.', reason: 'Automatic sign-in failed: the dashboard rejected the login.', attempt: 1,
      instructions: ['In Chrome, sign in to the Westgate dashboard with your own login and open the owner utilization console.', 'Search any account.', 'Open DevTools (F12), Network tab. Right-click a request named "owner-util-services", then Copy, Copy as cURL.', 'Paste the copied text below. Only the Cookie line is kept, and it is erased from the database as soon as the runner reads it.'] }, options: null },
    { kind: 'cookieRetry', payload: { key: 'cookie-retry-1', reason: 'The pasted text did not contain a usable sign-in (try 1).', attempt: 1 },
      options: opt([['retry', 'Try again'], ['give_up', 'Give up']]) },
    { kind: 'scrapeIncomplete', payload: { key: 'scrape-incomplete-1', count: 2, accounts: [{ account: '10000000007', reason: 'HTTP 500', attempts: 4 }, { account: '10000000008', reason: 'timed out', attempts: 4 }] },
      options: opt([['retry', 'retry now'], ['proceed', 'proceed without them']]) },
    { kind: 'unparsedRow', payload: { key: 'line-212', context: { line: 212, masked: '10000000009  03/14/2025  E*****, P**  $24,000.00  ?  ...' } },
      options: opt([['skip', 'skip this row'], ['abort', 'abort the run']]) },
    { kind: 'splitShellReview', payload: { key: '10000000010', context: { kept_account: '10000000001', shell_account: '10000000010', kept_paid: 2400, shell_paid: 1000, kept_rate: 10, kept_volume: 24000, implied_rate: 14.2 },
      facts: F({ account: '10000000010', volume: 0, deal_type: 'upgrade', financed: false, status_desc: 'CANCEL-DOWNGRADE', paid: { state: 'paid', amount: 1000, rate: 10 } }), kept_facts: F() },
      options: opt([['fold_with_flag', 'fold it into the kept deal and FLAG it'], ['own_deal', 'it is its own deal'], ['leave', 'leave it unassigned']]) },
    { kind: 'cancelledButPaid', payload: { key: '10000000011', paid_amount: 2546, paid_rate: 10, context: { account: '10000000011', status_desc: 'CANCEL-BAD TRADE-PENDING-ESCROW', paid_amount: 2546, paid_rate: 10, contract_date: '2025-01-09', deal_type: 'upgrade', source: 'pdf_absent' },
      facts: F({ account: '10000000011', owner: 'Ray Example', deal_date: '2025-01-09', volume: 25460, deal_type: 'upgrade', status_desc: 'CANCEL-BAD TRADE-PENDING-ESCROW', paid: { state: 'paid', amount: 2546, rate: 10 } }) },
      options: opt([['keep_earned', 'late default: rep kept the money'], ['keep_cancelled', 'stranded payment; $0']]) },
  ].map((q, i) => Object.assign({ id: 9000 + i, asked_at: t, answered_at: null, _preview: true }, q));
  const answers = { division: 'IN HOUSE', status: 'earned', mismatch: 'dashboard', blocking: 'skip', penderLiveness: 'terminal', dashboardDealType: 'upgrade', dashboardPenderStatus: 'pender',
    tradeEquity: 'align', tombstoneDealType: 'new', tombstoneCancelReason: 'unpaid_pender', cookie: { consumed: true }, cookieRetry: 'retry', scrapeIncomplete: 'proceed', unparsedRow: 'skip', splitShellReview: 'fold_with_flag', cancelledButPaid: 'keep_earned' };
  const answered = qs.map((q, i) => Object.assign({}, q, { id: 9100 + i, answered_at: t, answered_by_email: 'admin@example.com', answer: answers[q.kind] }));

  const report = {
    version: 1, generated_at: t, reference_date: '2026-09-10', target: { email, id: 'u-preview' },
    rules: { rate_new: 14, rate_upgrade: 10, rate_voa: 12, rate_pender: 6, bad_trade_cancel_days: 90 },
    counts: { total: 128, earned: 101, pending: 9, cancelled: 18, cancelled_rescission: 11, cancelled_unpaid: 7 },
    totals: { earned: { volume: 2413000, commission: 231640 }, pending: { volume: 178000, commission: 10680 }, cancelled: { volume: 402000 } },
    deal_type: { new: 77, upgrade: 51 }, market_source: [{ source: 'IN HOUSE', count: 90 }, { source: 'OWNER REFERRAL', count: 38 }], voa_rate_applied: 0,
    penders: { total: 24, came_good: 8, unpaid: 7, with_schedule: 21, sparse: [{ account: '10000000012', status_desc: 'PENDING-HOLD' }] },
    split_groups: [{ accounts: ['10000000001', '10000000010'], asymmetry: false }],
    bad_trade_reclass: { count: 2, commission_moved: 3200 },
    borderline: [{ account: '10000000013', gap: 95, payments: 1, classified: 'earned', call: 'later default' }],
    decisions: answered.map((q) => ({ kind: q.kind, key: q.payload.key, answer: typeof q.answer === 'object' ? 'consumed' : q.answer })),
    prior_decisions: [{ kind: 'division', key: 'RESORT PROGRAM', answer: 'OWNER REFERRAL', from: 'job-earlier', by: 'admin@example.com', at: '2026-09-01T00:00:00Z' }, { kind: 'status', key: 'CANCEL-ODD', answer: 'cancelled', from: 'job-earlier', by: 'admin@example.com', at: '2026-09-01T00:00:00Z' }],
    listing_only: { mode: false, rows: [{ account: '10000000032', owner: 'Ash Example', deal_date: '2025-02-01', deal_type: 'new', financed: false, volume: 12000, cancelled: false, commission_status: 'earned', paid_state: 'paid', estimated: ['market_source: not in the sales report (left empty)'] }], skipped: [{ account: '10000000033', reason: 'not in the sales report' }] },
    tombstones: [{ account: '10000000006', owner: 'Kim Example', deal_date: '2024-11-02', deal_type: 'new', volume: 15000, rate: 6, amount: 900, cancel_reason: 'unpaid_pender' }],
    could_not_scrape: [{ account: '10000000007', deal_date: '2025-02-01', owner: 'Ash Example', volume: 12000, report_bucket: 'IMPORT', report_amount: 1200, reason: 'scrape error: HTTP 500 (4 attempts)' }, { account: '10000000014', deal_date: '2024-08-19', owner: 'Val Example', volume: 30000, report_bucket: null, report_amount: null, reason: 'no match on the dashboard' }],
    targeted_excluded: [], excluded_d: [{ account: '10000000015', owner: 'Dee Example', date: '05/05/2025', volume: 0, sale: 'N', money_bearing: false }],
    pdf_absent: [{ account: '10000000005', provenance: {} }],
    contract: { ok: true, total: 128, by_rule: Object.keys(IMPORT_RULE_WORDS).map((name) => ({ name, spec: '', severity: name === 'volume_and_rate_positive' || name === 'pender_has_final_payment_date' ? 'flag' : 'abort', pass: name === 'pender_has_final_payment_date' ? 127 : 128, fail: name === 'pender_has_final_payment_date' ? 1 : 0 })),
      violations: [], flags: [{ account: '10000000012', rule: 'pender_has_final_payment_date', spec: '', message: '' }] },
    sanity: { zero_volume: [], empty_owners: [] },
    employee_guard: { status: 'match', salesPerson: '11111', employeeNumber: '11111' },
    listing_reconciliation: { total_rows: 140, buckets: { imported: [], excluded_by_gate: [{ account: '10000000016', flags: ['Sale=N'] }], excluded_D: [{ account: '10000000015', origin: 'D', money_bearing: false }], already_on_account: [{ account: '10000000017' }], operator_skipped: [{ account: '10000000004', decision: 'skip' }], could_not_scrape: [{ account: '10000000007', reason: 'HTTP 500' }, { account: '10000000014', reason: 'no match' }], not_targeted: [], unparsed: [{ line: 212, decision: 'skip' }] },
      imported_pdf_absent: ['10000000005'], unaccounted: [], counts: { imported: 127, excluded_by_gate: 6, excluded_D: 1, already_on_account: 2, operator_skipped: 1, could_not_scrape: 2, not_targeted: 0, unparsed: 1 }, tie_out: true, complete: true,
      report_groups: { total: 131, matched: 118, report_only: 13, tie_out: true } },
    commission: {
      employee: '11111', parse: { data_lines: 260, accounts: 131, voa_excluded: 0, self_validation_pass: true, sum_amounts: 240110, grand_total: 240110 },
      buckets: { IMPORT: 110, 'SKIP-notpaid': 12, 'SKIP-pending': 6, 'CHARGEBACK-REVIEW': 2, REVIEW: 1 },
      matching: { deals: 128, matched: 118, missing_from_report: 10, report_only: 13 },
      imported: { count: 104, total: 229400, rows: [{ account: '10000000001', owner: 'Pat Example', computed_rate: 14, imported_rate: 10, computed_amount: 3360, imported_amount: 2400, flags: ['amount-vs-volume'] }, { account: '10000000018', owner: 'Jo Example', computed_rate: 10, imported_rate: 10, computed_amount: 1500, imported_amount: 1500, flags: [] }] },
      left_computed: { skip_notpaid: 9, skip_pending: 5, zero_rate: 1, missing_from_report: 10 },
      missing_from_report_accounts: ['10000000019', '10000000020'],
      report_only_by_class: { already_on_account: 6, absent_from_listing: 3, excluded_by_gate: 2, split_shell: 2 },
      folded: [{ kept_account: '10000000021', shells: [{ account: '10000000022', amount: 1100 }], kept_paid: 1100, sum: 2200, rate: 10, volume: 22000 }],
      flagged_shells: [{ kept_account: '10000000001', account: '10000000010', amount: 1000, implied_rate: 14.2 }],
      own_deal_shells: [], rate_from_report: [{ account: '10000000023', rate: 7, bucket: 'SKIP-notpaid', amount_before: 900, amount_after: 1050 }],
      split_shell_review: [], kept_earned: [{ account: '10000000011', status_desc: 'CANCEL-BAD TRADE-PENDING-ESCROW', paid_amount: 2546, paid_rate: 10, source: 'pdf_absent', by: 'admin@example.com' }],
      cancelled_but_paid: [], chargeback_review: [{ account: '10000000024', suggested_amount: -640, rate: 10, cancelled: true, cancel_reason: 'rescission', lines: [] }],
      arbitrated: [], cross_checks: { import_but_cancelled: [{ account: '10000000025', report_amount: 1300, rate: 10, cancel_reason: 'rescission' }], skip_notpaid_earned: [{ account: '10000000026', computed_amount: 2100, rate: 14 }], volume_mismatch: [], existing_owner_rate: [], existing_owner_pre_era_skipped: 0 },
      report_only: [
        { account: '10000000017', bucket: 'IMPORT', status: 'IMPORT', amount: 1700, split_shell: null, class: 'already_on_account', reason: 'in the app already' },
        { account: '10000000027', bucket: 'IMPORT', status: 'IMPORT', amount: 2300, split_shell: null, class: 'already_on_account', reason: 'in the app already' },
        { account: '10000000028', bucket: 'IMPORT', status: 'IMPORT', amount: 1806, split_shell: null, class: 'absent_from_listing', reason: 'paid but not in the all-deals report' },
        { account: '10000000016', bucket: 'IMPORT', status: 'IMPORT', amount: 600, split_shell: null, class: 'excluded_by_gate', reason: 'listing row fails the include gate: Sale=N' },
        { account: '10000000029', bucket: 'IMPORT', status: 'IMPORT', amount: 1000, split_shell: null, class: 'split_shell', reason: 'split sibling of 10000000030: left unassigned by the operator (paid 1000)' },
      ],
    },
  };
  const done = Object.assign({}, report, { insert: { attempted: 128, inserted: 126, already_present: 2 },
    reconcile: { imported_total: 126, earned: 100, pending: 9, cancelled: 17, cancelled_rescission: 10, cancelled_unpaid: 7, promised: 128, manual_entry: ['10000000007', '10000000014'], own_deal_shells: [], tombstoned: 1 },
    post_contract: { ok: true, checked: 126, violations: [], flags: 1 }, finished_at: t });
  const failedReport = Object.assign({}, report, { contract: Object.assign({}, report.contract, { ok: false, violations: [{ account: '10000000031', rule: 'unpaid_is_terminal', spec: '', message: '' }] }) });
  const job = (over) => Object.assign({ id: 'preview', target_user_id: 'u-preview', status: 'awaiting_review', created_at: t, created_by_email: 'admin@example.com', pdf_history_path: 'jobs/preview/history.pdf', pdf_commission_path: 'jobs/preview/commission.pdf', progress: { counts: { to_insert: 128 } }, _preview: true }, over || {});
  return { rep, email, qs, answered, report, done, failedReport, job };
}

function toolsImportPreview() {
  const fx = importPreviewFixtures();
  const root = el('div', {});
  const screen = (job, extra) => Object.assign({ rep: fx.rep, email: fx.email, job, questions: fx.answered, reportUrl: null, reportStatus: 'missing', purgedAt: null }, extra || {});
  root.append(el('div', { class: 'row', style: 'margin-bottom:12px' }, el('button', { class: 'btn btn-small', onclick: () => nav('tools/import') }, '← All imports'),
    el('span', { class: 'badge badge-neutral', text: 'preview' }), el('span', { class: 'muted small', text: 'Every import screen from made-up data. Nothing here is real, and nothing is sent.' })));
  const fakeDetail = { drafts: {}, msgs: {} };
  root.append(el('div', { class: 'card' }, el('div', { class: 'card-title' }, el('h2', { text: 'Questions, every kind' })),
    fx.qs.map((q) => importQuestionCard(q, fakeDetail, false, fx.rep))));
  root.append(el('div', { class: 'card' }, el('div', { class: 'card-title' }, el('h2', { text: 'Answered, every kind' })),
    el('div', { class: 'q-answers' }, fx.answered.map((q) => importAnsweredQuestion(q, fx.rep)))));
  root.append(importReviewCard(fx.report, screen(fx.job())));
  root.append(importActionsCard(fx.job(), screen(fx.job())));
  root.append(importResultsCard(fx.done, screen(fx.job({ status: 'done' }))));
  root.append(el('div', { class: 'card' }, el('div', { class: 'card-title' }, el('h2', { text: 'Done, with nothing left' })),
    importResultsCard(Object.assign({}, fx.done, { commission: null, could_not_scrape: [], reconcile: Object.assign({}, fx.done.reconcile, { manual_entry: [] }), borderline: [], tombstones: [], pdf_absent: [], split_groups: [], penders: Object.assign({}, fx.done.penders, { sparse: [] }), contract: Object.assign({}, fx.done.contract, { flags: [] }), decisions: [] }),
      screen(fx.job({ status: 'done' }), { questions: [] }))));
  root.append(el('div', { class: 'card' }, el('div', { class: 'card-title' }, el('h2', { text: 'Failed' })),
    importFailedCard(fx.job({ status: 'failed', error_code: 'contract_violation', error_detail: 'App data-model contract failed (1 violation(s)). Nothing inserted.' }), fx.failedReport, screen(fx.job({ status: 'failed' }))),
    el('div', { style: 'margin-top:12px' }, importFailedCard(fx.job({ status: 'failed', error_code: 'runner_crash', error_detail: 'TypeError: cannot read properties of undefined' }), null, screen(fx.job({ status: 'failed' }))))));
  return root;
}

// ---------------------------------------------------------------------------
// LOG
// ---------------------------------------------------------------------------
function paramsCompact(p) {
  if (!p || typeof p !== 'object') return '—';
  const entries = Object.entries(p);
  if (!entries.length) return '—';
  return entries.map(([k, v]) =>
    k + '=' + (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v))).join('  ');
}

function viewLog() {
  const wrap = el('div', {});
  wrap.append(el('div', { class: 'page-head' },
    el('h1', { text: 'Log' }),
    el('button', { class: 'btn btn-small', onclick: () => loadLog(false) }, '↻ Refresh')));
  wrap.append(purpose('Every change an admin has made through this panel, newest first. Params carry field names and counts — the values themselves live in each deal’s history.'));
  if (C.logErr) wrap.append(el('p', { class: 'msg msg-err', text: C.logErr }));
  if (C.log === null) { wrap.append(skeletonRows(8, 20)); return wrap; }
  const rows = C.log.rows;
  if (!rows.length) {
    wrap.append(emptyState('No admin actions recorded yet', 'Every mutation made through this panel lands here with who did it and when.'));
    return wrap;
  }
  wrap.append(buildTable(
    [{ label: 'When' }, { label: 'Admin' }, { label: 'Action' }, { label: 'Target' }, { label: 'Params' }],
    rows.map((r) => {
      const target = r.target_email
        || (r.target_user_id ? truncate(r.target_user_id, 13) : null)
        || r.target_id || '—';
      const compact = paramsCompact(r.params);
      return {
        rowClass: r.target_user_id ? 'clickable' : null,
        onclick: r.target_user_id ? () => nav('user/' + r.target_user_id + '/overview') : null,
        cells: [
          relTimeEl(r.created_at),
          // Snapshot email survives account deletion (the server COALESCEs
          // live-join → write-time snapshot); the marker says why there's no
          // live account behind it.
          el('span', {},
            r.admin_email || truncate(r.admin_user_id || '—', 13),
            r.admin_deleted ? el('span', { class: 'muted small', text: ' (deleted account)' }) : null),
          el('span', { class: 'badge badge-neutral', text: r.action }),
          el('span', { text: target, title: r.target_user_id || null }),
          el('span', { class: 'params-cell', text: truncate(compact, 160), title: compact === '—' ? null : compact }),
        ],
      };
    })));
  if (C.log.nextBefore) {
    wrap.append(el('div', { class: 'pager' },
      el('button', { class: 'btn btn-small', onclick: () => loadLog(true) }, 'Load older')));
  }
  return wrap;
}

// ---------------------------------------------------------------------------
// SETTINGS (Scanning · App · Admins)
// ---------------------------------------------------------------------------
function viewSettings() {
  const wrap = el('div', {});
  wrap.append(el('div', { class: 'page-head' }, el('h1', { text: 'Settings' })));
  wrap.append(purpose('App-wide controls: scanning and its cost ceilings, what users see in the app, and who can use this panel.'));
  if (C.configErr) wrap.append(el('p', { class: 'msg msg-err', text: C.configErr }));
  wrap.append(settingsScanning());
  wrap.append(settingsDepartments());
  wrap.append(settingsApp());
  wrap.append(settingsAdmins());
  return wrap;
}

function settingsScanning() {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Scanning' })));
  const cfg = C.config;
  if (!cfg) { card.append(skeletonRows(3, 20)); return card; }

  // -- kill switch --
  // unknown ≠ default: scanning_enabled === undefined means the backend did
  // not return the key — explicit unknown state, control disabled, never a
  // fallback OFF (or ON).
  const toggle = el('input', { type: 'checkbox' });
  const hint = el('p', { class: 'field-hint' });
  const syncToggle = () => {
    const v = C.config.scanning_enabled;
    toggle.checked = v === true;
    toggle.disabled = typeof v !== 'boolean';
    if (typeof v !== 'boolean') {
      hint.className = 'msg msg-err';
      hint.textContent = 'Unknown — the backend did not return scanning_enabled. Control disabled.';
    } else if (v) {
      hint.className = 'field-hint';
      hint.textContent = 'Scanning is on. Flipping this off makes every scan fail, for every user, until it’s re-enabled.';
    } else {
      hint.className = 'msg msg-err';
      hint.textContent = 'Scanning is currently DISABLED — every scan fails until re-enabled.';
    }
  };
  syncToggle();
  toggle.addEventListener('change', () => {
    syncToggle(); // revert; only the confirm applies the change
    if (typeof C.config.scanning_enabled !== 'boolean') return;
    const disabling = C.config.scanning_enabled;
    confirmModal({
      title: disabling ? 'Disable scanning for ALL users?' : 'Re-enable scanning?',
      danger: disabling,
      confirmLabel: disabling ? 'Disable scanning' : 'Enable scanning',
      body: disabling
        ? 'Every scan attempt, by every user, will fail with a “temporarily unavailable” message until this is turned back on. Use it for cost emergencies or a bad model day.'
        : 'Scanning resumes immediately for all users (their daily caps still apply).',
      onConfirm: async () => {
        await adminApi('set_config', { key: 'scanning_enabled', value: !disabling });
        const resp = await adminApi('get_config');
        C.config = normalizeConfig(resp);
        toast('ok', C.config.scanning_enabled === true ? 'Scanning enabled.' : 'Scanning disabled.');
        C.dashboard = null; // overview callouts are stale now
        render();
      },
    });
  });
  card.append(el('div', { class: 'setting-row' },
    el('label', { class: 'switch' }, toggle, el('span', { class: 'slider' })),
    el('div', { class: 'setting-main' },
      el('span', { class: 'strong' }, 'Scanning enabled ', tip('The kill switch. OFF = extract-deal refuses every request app-wide. Cost controls fail open, but this switch is checked first on every scan.')),
      hint)));

  // -- default cap --
  const capKnown = typeof cfg.default_daily_scan_cap === 'number';
  const capInput = el('input', { type: 'number', min: '0', step: '1', class: 'input-small', value: capKnown ? String(cfg.default_daily_scan_cap) : '', placeholder: capKnown ? null : 'unknown', disabled: !capKnown });
  const capMsg = el('span', { class: 'msg' });
  const capSave = el('button', { class: 'btn btn-primary btn-small', disabled: !capKnown }, 'Save');
  capSave.addEventListener('click', async () => {
    const raw = capInput.value.trim();
    const n = Number(raw);
    if (raw === '' || !Number.isInteger(n) || n < 0) { setMsg(capMsg, 'err', 'Enter a non-negative whole number.'); return; }
    capSave.disabled = true;
    setMsg(capMsg, 'info', 'Saving…');
    try {
      await adminApi('set_config', { key: 'default_daily_scan_cap', value: n });
      const resp = await adminApi('get_config');
      C.config = normalizeConfig(resp);
      capInput.value = typeof C.config.default_daily_scan_cap === 'number' ? String(C.config.default_daily_scan_cap) : '';
      setMsg(capMsg, 'ok', 'Saved.');
    } catch (e) {
      if (!e.handled) setMsg(capMsg, 'err', e.message);
    }
    capSave.disabled = false;
  });
  card.append(el('div', { class: 'setting-row' },
    el('div', { class: 'setting-main' },
      el('span', { class: 'strong' }, 'Default daily scan cap ', tip('How many scans a user may run per rolling 24 hours unless they have a personal override (set on their user page). Blocked attempts don’t count against it.')),
      el('span', { class: capKnown ? 'field-hint' : 'msg msg-err', text: capKnown ? 'Applies to every user without a per-user override.' : 'Unknown — the backend did not return default_daily_scan_cap. Control disabled.' }),
      el('div', { class: 'row' }, capInput, capSave, capMsg))));

  // -- monthly budget --
  const budKnown = typeof cfg.monthly_budget_usd === 'number';
  const budInput = el('input', { type: 'number', min: '0', step: '1', class: 'input-small', value: budKnown ? String(cfg.monthly_budget_usd) : '', placeholder: budKnown ? null : 'unknown', disabled: !budKnown });
  const budMsg = el('span', { class: 'msg' });
  const budSave = el('button', { class: 'btn btn-primary btn-small', disabled: !budKnown }, 'Save');
  budSave.addEventListener('click', async () => {
    const raw = budInput.value.trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0) { setMsg(budMsg, 'err', 'Enter a non-negative dollar amount.'); return; }
    budSave.disabled = true;
    setMsg(budMsg, 'info', 'Saving…');
    try {
      await adminApi('set_config', { key: 'monthly_budget_usd', value: n });
      const resp = await adminApi('get_config');
      C.config = normalizeConfig(resp);
      budInput.value = typeof C.config.monthly_budget_usd === 'number' ? String(C.config.monthly_budget_usd) : '';
      setMsg(budMsg, 'ok', 'Saved.');
      C.dashboard = null;
    } catch (e) {
      if (!e.handled) setMsg(budMsg, 'err', e.message);
    }
    budSave.disabled = false;
  });
  card.append(el('div', { class: 'setting-row' },
    el('div', { class: 'setting-main' },
      el('span', { class: 'strong' }, 'Monthly budget (USD) ', tip('The automatic cost stop. When the month’s estimated Claude spend reaches this number, scanning is blocked for everyone until the calendar month rolls over (UTC) or you raise the ceiling. Users see the same “temporarily unavailable” message as the kill switch.')),
      el('span', { class: budKnown ? 'field-hint' : 'msg msg-err', text: budKnown
        ? 'What happens when it’s exceeded: every scan is refused with a “temporarily unavailable” message — no data is lost, and scanning resumes automatically next month or when the budget is raised.'
        : 'Unknown — the backend did not return monthly_budget_usd. Control disabled.' }),
      el('div', { class: 'row' }, '$', budInput, budSave, budMsg))));
  return card;
}

// client_config parsers — unknown ≠ default: an unparseable key renders an
// explicit unknown state with its composer disabled.
function ccBroadcast() {
  const v = C.clientConfig ? C.clientConfig.broadcast : undefined;
  if (!v || typeof v !== 'object') return undefined;
  if (typeof v.active !== 'boolean' || !Number.isInteger(v.id) || typeof v.message !== 'string' || typeof v.severity !== 'string') return undefined;
  return v;
}
function ccMinBuild() {
  const v = C.clientConfig ? C.clientConfig.min_build : undefined;
  if (!v || typeof v !== 'object') return undefined;
  if (!Number.isInteger(v.nag) || !Number.isInteger(v.blocking) || typeof v.update_url !== 'string') return undefined;
  return v;
}
function ccWhatsNew() {
  const v = C.clientConfig ? C.clientConfig.whats_new : undefined;
  if (!v || typeof v !== 'object') return undefined;
  if (!Array.isArray(v.items)) return undefined;
  // VERSION-keyed (current shape) or legacy BUILD-keyed (a pre-re-key row) —
  // both render, so the composer is never disabled against the old live
  // value; it always WRITES version-keyed.
  if (typeof v.version === 'string') return v;
  if (Number.isInteger(v.build)) return v;
  return undefined;
}

// R19: the departments a rep can pick in setup and the rates each starts
// with. Only new reps are affected; nothing is deleted from here.
const DEPT_RATES = [['new', 'New Owner'], ['upgrade', 'Upgrade'], ['voa', 'VOA'], ['pender', 'Pender']];

function deptIdFromLabel(label, taken) {
  let base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = base ? 'd_' + base : '';
  base = base.slice(0, 32);
  if (!base) return '';
  let id = base;
  for (let i = 2; taken.has(id); i++) {
    const suffix = '_' + i;
    id = base.slice(0, 32 - suffix.length) + suffix;
  }
  return id;
}

function settingsDepartments() {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Departments' }),
      tip('The departments a rep can pick during setup, and the rates each one starts with.')));
  if (C.clientConfigErr) card.append(el('p', { class: 'msg msg-err', text: C.clientConfigErr }));
  if (!C.clientConfig) { card.append(skeletonRows(3, 20)); return card; }

  // rows: stored ones keep their id; added ones get theirs at save time
  const rows = departmentItems().map((it) => ({
    id: it.id,
    labelIn: el('input', { type: 'text', maxlength: '60', value: it.label || '' }),
    rateIns: DEPT_RATES.map(([k]) => el('input', { type: 'number', min: '0', max: '100', step: '0.01', class: 'input-small', style: 'width:76px', value: String((it.rates || {})[k] ?? '') })),
  }));
  const list = el('div', {});
  const paintRow = (r) => el('div', { class: 'setting-row' },
    el('div', { class: 'field', style: 'flex:1;min-width:140px' }, el('label', { text: 'Label' }), r.labelIn),
    DEPT_RATES.map(([, text], i) => el('div', { class: 'field' }, el('label', { text }), r.rateIns[i])));
  rows.forEach((r) => list.append(paintRow(r)));

  const addBtn = el('button', { class: 'btn btn-small' }, 'Add department');
  addBtn.addEventListener('click', () => {
    const r = {
      id: null,
      labelIn: el('input', { type: 'text', maxlength: '60', value: '' }),
      rateIns: DEPT_RATES.map(() => el('input', { type: 'number', min: '0', max: '100', step: '0.01', class: 'input-small', style: 'width:76px', value: '' })),
    };
    rows.push(r);
    list.append(paintRow(r));
    r.labelIn.focus();
  });
  const saveBtn = el('button', { class: 'btn btn-primary btn-small' }, 'Save');
  const msg = el('p', { class: 'msg' });
  saveBtn.addEventListener('click', () => {
    const taken = new Set(rows.filter((r) => r.id).map((r) => r.id));
    const items = rows.map((r) => {
      const label = r.labelIn.value.trim();
      let id = r.id;
      if (!id) { id = deptIdFromLabel(label, taken); taken.add(id); }
      const rates = {};
      DEPT_RATES.forEach(([k], i) => {
        const raw = r.rateIns[i].value.trim();
        rates[k] = raw === '' ? null : Number(raw);
      });
      return { id, label, rates };
    });
    confirmModal({
      title: 'Save departments?',
      confirmLabel: 'Save',
      body: 'These rates only apply to reps who finish setup from now on. No existing rep’s rates or deals change.',
      onConfirm: async () => {
        await adminApi('set_client_config', { key: 'departments', value: { items } });
        toast('ok', 'Departments saved.');
        loadClientConfig(true);
      },
    });
  });
  card.append(list, el('div', { class: 'btn-row' }, addBtn, saveBtn), msg);
  return card;
}

function settingsApp() {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'App' }),
      tip('What users see inside the app: an announcement banner, forced/suggested update gates, and the “What’s new” popup. The app refreshes these on every launch and foreground.')));
  if (C.clientConfigErr) card.append(el('p', { class: 'msg msg-err', text: C.clientConfigErr }));
  if (!C.clientConfig) { card.append(skeletonRows(4, 20)); return card; }

  // ---- broadcast composer ----
  const bc = ccBroadcast();
  const bcWrap = el('div', { class: 'setting-row' });
  const bcMain = el('div', { class: 'setting-main' },
    el('span', { class: 'strong' }, 'Broadcast banner ', tip('A banner shown at the top of the app for every user — for announcements or incident notices. Users can dismiss it; publishing again re-shows it to everyone, including those who dismissed the previous one.')));
  if (!bc) {
    bcMain.append(el('span', { class: 'msg msg-err', text: 'Unknown — the backend value for “broadcast” is missing or malformed. Composer disabled.' }));
  } else {
    const statusLine = el('span', { class: 'field-hint', text: bc.active
      ? 'LIVE now (id ' + bc.id + ', ' + bc.severity + '): “' + truncate(bc.message, 80) + '”'
      : 'No banner is live. Last id: ' + bc.id + '.' });
    const msgInput = el('textarea', { rows: '2', style: 'width:100%', placeholder: 'Announcement text — one or two short sentences.' });
    msgInput.value = bc.message || '';
    const sevSel = el('select', {},
      el('option', { value: 'info', text: 'info — blue, general announcement' }),
      el('option', { value: 'warning', text: 'warning — amber, heads-up' }),
      el('option', { value: 'critical', text: 'critical — red, incident' }));
    sevSel.value = ['info', 'warning', 'critical'].includes(bc.severity) ? bc.severity : 'info';
    const preview = el('div', { class: 'bc-preview bc-info' });
    const syncPreview = () => {
      preview.className = 'bc-preview bc-' + sevSel.value;
      preview.textContent = '';
      preview.append(
        el('span', { text: sevSel.value === 'critical' ? '⛔' : sevSel.value === 'warning' ? '⚠' : 'ℹ' }),
        el('span', { text: msgInput.value.trim() || '(banner text)' }),
        el('span', { style: 'margin-left:auto;opacity:.6', text: '✕' }));
    };
    syncPreview();
    msgInput.addEventListener('input', syncPreview);
    sevSel.addEventListener('change', syncPreview);
    const bcMsg = el('p', { class: 'msg' });
    const publishBtn = el('button', { class: 'btn btn-primary btn-small' }, 'Publish banner');
    const offBtn = el('button', { class: 'btn btn-small', disabled: !bc.active }, 'Take down');
    publishBtn.addEventListener('click', () => {
      const text = msgInput.value.trim();
      if (!text) { setMsg(bcMsg, 'err', 'Write the banner text first.'); return; }
      confirmModal({
        title: 'Publish this banner to every user?',
        confirmLabel: 'Publish',
        body: 'It appears at the top of the app for everyone on their next launch or foreground. Publishing bumps the banner id (' + bc.id + ' → ' + (bc.id + 1) + '), so even users who dismissed a previous banner see this one.',
        onConfirm: async () => {
          await adminApi('set_client_config', {
            key: 'broadcast',
            value: { active: true, id: bc.id + 1, message: text, severity: sevSel.value },
          });
          toast('ok', 'Banner published.');
          loadClientConfig(true);
        },
      });
    });
    offBtn.addEventListener('click', () => {
      confirmModal({
        title: 'Take the banner down?',
        confirmLabel: 'Take down',
        body: 'The banner disappears from the app on each user’s next launch or foreground. The message is kept in the composer.',
        onConfirm: async () => {
          await adminApi('set_client_config', {
            key: 'broadcast',
            value: { active: false, id: bc.id, message: msgInput.value.trim(), severity: sevSel.value },
          });
          toast('ok', 'Banner taken down.');
          loadClientConfig(true);
        },
      });
    });
    bcMain.append(statusLine, msgInput, el('div', { class: 'row' }, sevSel, publishBtn, offBtn),
      el('span', { class: 'field-hint', text: 'Live preview (roughly how the app renders it):' }), preview, bcMsg);
  }
  bcWrap.append(bcMain);
  card.append(bcWrap);

  // ---- version gates ----
  const mb = ccMinBuild();
  const mbWrap = el('div', { class: 'setting-row' });
  const mbMain = el('div', { class: 'setting-main' },
    el('span', { class: 'strong' }, 'Version gates ', tip('Compare against the app’s native build number. Below “nag”: a dismissible “update available” banner. Below “blocking”: a full-screen “Update required” wall — the app is unusable until updated. 0 disables a gate.')));
  if (!mb) {
    mbMain.append(el('span', { class: 'msg msg-err', text: 'Unknown — the backend value for “min_build” is missing or malformed. Controls disabled.' }));
  } else {
    const nagIn = el('input', { type: 'number', min: '0', step: '1', class: 'input-small', value: String(mb.nag) });
    const blockIn = el('input', { type: 'number', min: '0', step: '1', class: 'input-small', value: String(mb.blocking) });
    const urlIn = el('input', { type: 'url', style: 'width:100%', placeholder: 'https://testflight.apple.com/join/…', value: mb.update_url || '' });
    const mbMsg = el('p', { class: 'msg' });
    const mbSave = el('button', { class: 'btn btn-primary btn-small' }, 'Save gates');
    mbSave.addEventListener('click', () => {
      const nag = Number(nagIn.value); const blocking = Number(blockIn.value);
      if (!Number.isInteger(nag) || nag < 0 || !Number.isInteger(blocking) || blocking < 0) {
        setMsg(mbMsg, 'err', 'Both gates must be non-negative whole build numbers.');
        return;
      }
      confirmModal({
        title: 'Save version gates?',
        confirmLabel: 'Save gates',
        body: blocking > 0
          ? 'Every install with a build number below ' + blocking + ' becomes UNUSABLE until updated (full-screen wall). Builds below ' + nag + ' see a dismissible update banner. Double-check the numbers against TestFlight before saving.'
          : 'Builds below ' + nag + ' see a dismissible update banner. No blocking wall is set.',
        onConfirm: async () => {
          await adminApi('set_client_config', { key: 'min_build', value: { nag, blocking, update_url: urlIn.value.trim() } });
          toast('ok', 'Version gates saved.');
          loadClientConfig(true);
        },
      });
    });
    mbMain.append(
      el('span', { class: 'field-hint', text: 'The current build number is in App Store Connect → TestFlight → the newest build’s “Build” column. The app fails open: a dev build with no build number is never gated.' }),
      el('div', { class: 'row' },
        el('span', { class: 'small', text: 'Nag below' }), nagIn,
        el('span', { class: 'small', text: 'Block below' }), blockIn,
        mbSave),
      el('label', { class: 'field' }, 'Update URL (the TestFlight link the Update button opens)', urlIn),
      mbMsg);
  }
  mbWrap.append(mbMain);
  card.append(mbWrap);

  // ---- what's-new composer (VERSION-keyed — the EAS Update re-key) ----
  const wn = ccWhatsNew();
  const wnWrap = el('div', { class: 'setting-row' });
  const wnMain = el('div', { class: 'setting-main' },
    el('span', { class: 'strong' }, 'What’s new ', tip('A one-time “What’s new” popup. It shows once to each user after they receive this version — whether it arrived as an App Store/TestFlight install or as an over-the-air fix. Write it when you release.')));
  if (!wn) {
    wnMain.append(el('span', { class: 'msg msg-err', text: 'Unknown — the backend value for “whats_new” is missing or malformed. Composer disabled.' }));
  } else {
    // The memory-jog: what's live RIGHT NOW, before composing the next one.
    const publishedLine = el('span', { class: 'field-hint', text:
      !Array.isArray(wn.items) || wn.items.length === 0
        ? 'Currently published: none yet'
        : typeof wn.version === 'string'
          ? 'Currently published: v' + wn.version + ' · ' + wn.items.length + ' item(s)'
          : 'Currently published: legacy build ' + wn.build + ' · ' + wn.items.length + ' item(s) — ignored by version-keyed apps' });
    // Prefill from a version-keyed row; a LEGACY build-keyed row prefills
    // empty (the next save publishes version-keyed — apps ignore old rows).
    const versionIn = el('input', { type: 'text', class: 'input-small', placeholder: '1.1.0',
      value: typeof wn.version === 'string' ? wn.version : '' });
    const itemsIn = el('textarea', { rows: '4', style: 'width:100%', placeholder: 'One bullet per line' });
    itemsIn.value = (wn.items || []).join('\n');
    const wnMsg = el('p', { class: 'msg' });
    const wnSave = el('button', { class: 'btn btn-primary btn-small' }, 'Save what’s-new');
    wnSave.addEventListener('click', async () => {
      const version = versionIn.value.trim();
      // Semver-ish: digits.digits.digits — matches the app's marketing version.
      if (!/^\d+\.\d+\.\d+$/.test(version)) { setMsg(wnMsg, 'err', 'Version must look like 1.1.0 (the app’s marketing version).'); return; }
      const items = itemsIn.value.split('\n').map((s) => s.trim()).filter(Boolean);
      wnSave.disabled = true;
      setMsg(wnMsg, 'info', 'Saving…');
      try {
        await adminApi('set_client_config', { key: 'whats_new', value: { version, items } });
        setMsg(wnMsg, 'ok', 'Saved — users on v' + version + ' see ' + items.length + ' bullet(s), once each.');
        loadClientConfig(true);
      } catch (e) {
        if (!e.handled) setMsg(wnMsg, 'err', e.message);
      }
      wnSave.disabled = false;
    });
    wnMain.append(
      publishedLine,
      el('div', { class: 'row' },
        el('span', { class: 'small', text: 'Version (e.g. 1.1.0) ' },
          tip('The app’s marketing version this note belongs to — shown once to each user after they receive this version. Find it in app.json (“version”) or Settings inside the app. Not the TestFlight build number.')),
        versionIn, wnSave),
      itemsIn, wnMsg);
  }
  wnWrap.append(wnMain);
  card.append(wnWrap);
  return card;
}

function settingsAdmins() {
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'Admins' }),
      tip('Who can sign in to this panel. Admin accounts can read and edit EVERY user’s data, delete accounts, and change every setting on this page.')));
  if (C.adminsErr) card.append(el('p', { class: 'msg msg-err', text: C.adminsErr }));
  if (C.admins === null) { card.append(skeletonRows(3, 20)); return card; }

  card.append(buildTable(
    [{ label: 'Email' }, { label: 'Added' }, { label: 'Note' }, { label: '' }],
    (C.admins || []).map((aRow) => {
      const isSelf = aRow.user_id === state.sessionUserId;
      const removeBtn = el('button', {
        class: 'btn btn-danger-outline btn-small',
        disabled: isSelf,
        title: isSelf ? 'You cannot remove your own admin access — another admin must do it.' : null,
      }, 'Remove…');
      removeBtn.addEventListener('click', () => {
        confirmModal({
          title: 'Remove admin access for ' + (aRow.email || aRow.user_id) + '?',
          danger: true,
          confirmLabel: 'Remove admin',
          body: 'They immediately lose access to this panel and every privileged action. Their normal app account is untouched.',
          onConfirm: async () => {
            await adminApi('remove_admin', { user_id: aRow.user_id });
            toast('ok', 'Admin removed.');
            loadAdmins(true);
            if (C.users) loadUsers(true);
          },
        });
      });
      return {
        cells: [
          el('span', {}, aRow.email || el('span', { class: 'mono-sm', text: aRow.user_id }), isSelf ? el('span', { class: 'badge badge-accent', text: 'you' }) : null),
          relTimeEl(aRow.created_at),
          aRow.note || '—',
          removeBtn,
        ],
      };
    })));

  const emailIn = el('input', { type: 'email', placeholder: 'user@example.com', style: 'min-width:220px' });
  const addBtn = el('button', { class: 'btn btn-primary btn-small' }, 'Add admin…');
  const addMsg = el('p', { class: 'msg' });
  addBtn.addEventListener('click', () => {
    const email = emailIn.value.trim();
    if (!email) { setMsg(addMsg, 'err', 'Enter the email of an existing app account.'); return; }
    confirmModal({
      title: 'Grant admin access to ' + email + '?',
      danger: true,
      confirmLabel: 'Grant admin access',
      body: 'Admin access is TOTAL: this person will be able to read and edit every user’s deals and personal data, delete accounts permanently, disable scanning app-wide, and add or remove other admins. Only grant it to someone you trust with everything.',
      onConfirm: async () => {
        try {
          await adminApi('add_admin', { email });
          toast('ok', email + ' is now an admin.');
          emailIn.value = '';
          loadAdmins(true);
          if (C.users) loadUsers(true);
        } catch (e) {
          const msgs = {
            user_not_found: 'No app account exists with that email — they must sign up in the app first.',
            already_admin: 'That user is already an admin.',
          };
          throw new Error(msgs[e.code] || e.message);
        }
      },
    });
  });
  card.append(el('div', { class: 'row', style: 'margin-top:14px' }, emailIn, addBtn), addMsg);
  return card;
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
window.DT.init();
})();

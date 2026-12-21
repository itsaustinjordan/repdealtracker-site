/* Deal Tracker Admin v3 - the deal page (#/deal/{id}). Registers 'deal' in
   DT.screens (core.js), lit as Reps in the shell. The deal at arm's length: the
   head, one board of six figures, the scan, the deal in the app's own words,
   what changed, and the support ids folded at the foot. Edit turns the page into
   fields in place; it saves exactly what is typed through update_deal, works
   nothing out again and needs CONFIRM typed. Loaded after reps.js; reaches the
   backend only through DT.adminApi. Days are Eastern time, his day. */
(() => {
'use strict';
const {
  state, adminApi, el, intFmt, money, fmtDateTime, fmtDur, truncate, valueEq, toast,
  confirmModal, openLightbox, ensureUsers, accountById, icon, ET, setMsg,
} = window.DT;
const C = state.cache;

// ---------------------------------------------------------------------------
// The columns: the app's own labels, how each is typed, and how each reads
// ---------------------------------------------------------------------------
const LABELS = {
  account_number: 'Account #', deal_date: 'Sale date', deal_type: 'Deal type', existing_owner: 'Existing owner',
  market_source: 'Market source', resort: 'Resort', unit_size: 'Unit size', site_origin: 'Site',
  owner_names: 'Owners', phone_numbers: 'Phone', purchase_price: 'Purchase price', upg_amount: 'Upgrade amount',
  commission_rate: 'Commission rate', down_payment: 'Down payment', closing_cost: 'Closing cost',
  interval_dues: 'Interval dues', amount_received_today: 'Amount received', down_payment_required: 'DP required',
  amount_received_breakdown: 'Amount received breakdown', annual_rate: 'Annual rate', months_financed: 'Months financed',
  monthly_payment: 'Monthly payment', representative_number: 'Rep #', manager_number: 'Manager #',
  closing_officer_number: 'Closing officer #', pender_final_payment_date: 'Final pender date',
  paid_in_full_date: 'Paid in full date', balance_remaining: 'Pender balance', additional_payments_due: 'Payment schedule',
  volume: 'Volume', commission_amount: 'Commission', commission_status: 'Commission status',
  commission_source: 'Commission source', pender_status: 'Status', cancelled: 'Cancelled', cancel_reason: 'Cancel reason',
  entry_method: 'Entry method', notes: 'Notes', source_image_ref: 'Photo', scan_event_id: 'Scan record',
  import_metadata: 'Import details', date_logged: 'Saved at',
};
const labelOf = (col) => LABELS[col] || (col.charAt(0).toUpperCase() + col.slice(1).replace(/_/g, ' '));

// Mirrors the server's DEALS_COLUMNS (admin-api). id and user_id can never be edited.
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

// What a select shows for each stored value.
const CHOICES = {
  deal_type: { new: 'New', upgrade: 'Upgrade' },
  commission_status: { pending: 'Pending', earned: 'Earned' },
  commission_source: { computed: 'Auto', manual: 'Manual', imported: 'Imported' },
  entry_method: { scanned: 'Scanned', manual: 'Typed' },
  cancel_reason: { '': 'None', rescission: 'Cancelled', unpaid_pender: 'Unpaid' },
  pender_status: { true: 'Pender', false: 'Full down' },
  cancelled: { true: 'Yes', false: 'No' },
  existing_owner: { '': 'Not set', true: 'Yes', false: 'No' },
};

// NOT NULL columns whose input type can produce null: blank blocks the save here
// instead of round-tripping a 23502.
const NOT_NULL_COLS = ['volume', 'commission_rate', 'commission_amount',
  'down_payment_required', 'balance_remaining', 'date_logged'];

// Mirror of the server's IMPORTED_GUARD_FIELDS.
const GUARD_FIELDS = ['commission_rate', 'commission_amount', 'commission_status',
  'commission_source', 'volume', 'purchase_price', 'upg_amount'];

const MONEY_COLS = ['purchase_price', 'upg_amount', 'volume', 'down_payment', 'closing_cost',
  'interval_dues', 'down_payment_required', 'balance_remaining', 'amount_received_today',
  'commission_amount', 'monthly_payment'];
const PCT_COLS = ['commission_rate', 'annual_rate'];
const DATE_COLS = ['deal_date', 'paid_in_full_date', 'pender_final_payment_date'];

// The extraction-prompt field roster, in the order a read again compares them.
const EXTRACTED_FIELDS = ['deal_date', 'site_origin', 'account_number', 'owner_names',
  'phone_numbers', 'resort', 'unit_size', 'market_source', 'purchase_price', 'down_payment',
  'closing_cost', 'interval_dues', 'amount_received_today', 'amount_received_breakdown',
  'additional_payments_due', 'annual_rate', 'months_financed', 'monthly_payment',
  'representative_number', 'upg_amount', 'manager_number', 'closing_officer_number'];

// The edit form: every editable column, in cards.
const EDIT_GROUPS = [
  ['Owners and contact', ['owner_names', 'phone_numbers']],
  ['Deal', ['account_number', 'deal_date', 'deal_type', 'existing_owner', 'market_source', 'resort', 'unit_size']],
  ['Purchase terms', ['purchase_price', 'upg_amount', 'down_payment', 'closing_cost', 'interval_dues', 'amount_received_today',
    'down_payment_required', 'annual_rate', 'months_financed', 'monthly_payment']],
  ['Commission and status', ['volume', 'commission_rate', 'commission_amount', 'commission_status', 'commission_source',
    'pender_status', 'cancelled', 'cancel_reason']],
  ['Pender', ['pender_final_payment_date', 'paid_in_full_date', 'balance_remaining', 'additional_payments_due']],
  ['Personnel', ['representative_number', 'manager_number', 'closing_officer_number']],
  ['Notes', ['notes']],
  ['Record', ['site_origin', 'amount_received_breakdown', 'entry_method', 'date_logged', 'source_image_ref', 'scan_event_id', 'import_metadata']],
];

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
      out = Number.isFinite(n) ? { value: n } : { error: 'Not a number' };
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
      try { out = { value: JSON.parse(s) }; } catch (e) { out = { error: 'Not valid JSON' }; }
    }
  } else {
    const s = String(raw);
    out = { value: s.trim() === '' ? null : s };
  }
  if (!out.error && out.value === null && NOT_NULL_COLS.includes(col)) {
    out = { error: 'Cannot be empty' };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Words for dates and money (days are Eastern time)
// ---------------------------------------------------------------------------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: ET });
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' })
  .replace(' AM', ' am').replace(' PM', ' pm');
const dayShort = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });

// A plain date, from "2026-12-10" or the schedule's "12/10/2026": no clock, no time zone.
function ymd(s) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (iso) return [+iso[1], +iso[2], +iso[3]];
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || ''));
  return us ? [+us[3], +us[1], +us[2]] : null;
}
function plainDay(s, withWeekday) {
  const p = ymd(s);
  if (!p) return s ? String(s) : '';
  const base = MONTHS[p[1] - 1] + ' ' + p[2] + ', ' + p[0];
  return withWeekday ? weekdayOf(p).slice(0, 3) + ', ' + base : base;
}
const weekdayOf = (p) => new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
function plainShort(s, withYear) {
  const p = ymd(s);
  return p ? MONTHS[p[1] - 1] + ' ' + p[2] + (withYear ? ', ' + p[0] : '') : '';
}
// The review compares two schedules: years show on both sides if any payment on either falls outside the sale's year.
function scheduleYears(saleDate, oldV, newV) {
  const year = (ymd(saleDate) || ymd(todayKey()))[0];
  return [oldV, newV].some((v) => Array.isArray(v) && v.some((p) => { const d = ymd(p.date); return d && d[0] !== year; }));
}
const daysUntil = (s) => {
  const p = ymd(s);
  return p ? Math.round((Date.UTC(p[0], p[1] - 1, p[2]) - Date.parse(todayKey())) / 86400000) : null;
};

const dollars = (n) => (n == null || n === '' ? '' : Number.isInteger(Number(n)) ? '$' + intFmt(Number(n)) : money(n));

// The app's friendly names for a market source (lib/marketSource.ts), matched without case.
const SOURCES = { 'V.O.A.': 'VOA', 'WESTGATE RESORTS MARKETING': 'Hospitality', 'OWNER REFERRAL': 'Owner Referral', 'ON PROPERTY': 'On Property', 'IN HOUSE': 'On Property', MAILOUT: 'Mailout' };
const sourceName = (raw) => (raw ? SOURCES[String(raw).toUpperCase()] || raw : '');

// One value as it reads on the page; '' when there is nothing to say.
function show(col, v, withYear) {
  if (v === null || v === undefined || v === '') return '';
  if (MONEY_COLS.includes(col)) return dollars(v);
  if (PCT_COLS.includes(col)) return v + '%';
  if (col === 'deal_date') return plainDay(v, true);
  if (DATE_COLS.includes(col)) return plainDay(v);
  if (col === 'date_logged') return fmtDateTime(v);
  if (col === 'market_source') return sourceName(v);
  if (col === 'additional_payments_due') return Array.isArray(v) ? v.map((p) => plainShort(p.date, withYear) + ' ' + dollars(p.amount)).join(', ') : '';
  if (col === 'owner_names' || col === 'phone_numbers') return Array.isArray(v) ? v.join(', ') : '';
  if (CHOICES[col] && CHOICES[col][String(v)] !== undefined) return CHOICES[col][String(v)];
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return Array.isArray(v) && !v.length ? '' : truncate(JSON.stringify(v), 60);
  return String(v);
}

// ---------------------------------------------------------------------------
// The page's state: one deal at a time, built when he arrives and dropped when he leaves
// ---------------------------------------------------------------------------
let D = null;
const makeD = (id) => ({
  id, s: 'loading', msg: '', data: null, rep: undefined, actions: undefined, edit: null,
  replay: { s: 'idle' }, support: false, toChanged: false,
});

function repaint(d) {
  if (D !== d || state.route.name !== 'deal') return;
  const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.dl-edit');
  if (!(d.edit && typing)) window.DT.render();
  // Opened from a line of a log (#/deal/{id}/changed): once the page has everything, What changed comes into view.
  if (d.toChanged && d.s === 'ok' && d.rep !== undefined && d.actions !== undefined) {
    d.toChanged = false;
    scrollToKey(document, 'changed');
  }
}

const pickDeal = (resp, was) => ({
  deal: (resp && resp.deal) || (was && was.deal) || {},
  audit: (resp && resp.audit) || (was && was.audit) || [],
  scan_event: resp ? (resp.scan_event || null) : (was ? was.scan_event : null),
  image_url: resp && typeof resp.image_url === 'string' ? resp.image_url : null,
  image_status: resp && typeof resp.image_status === 'string' ? resp.image_status : null,
});

async function load(d, quiet) {
  try {
    const resp = await adminApi('get_deal', { deal_id: d.id });
    if (D !== d) return;
    d.data = pickDeal(resp, d.data);
    d.s = 'ok';
  } catch (e) {
    if (e.handled || D !== d || quiet) return;
    d.s = e.code === 'deal_not_found' ? 'gone' : 'err';
    d.msg = e.message;
  }
  repaint(d);
  if (d.s === 'ok') loadAround(d);
}

// The rep's name, and the panel's own log of edits (so a change can say where it was made).
function loadAround(d) {
  const uid = d.data.deal.user_id;
  ensureUsers().then(() => { d.rep = accountById(uid); }, () => { d.rep = null; })
    .then(() => repaint(d));
  adminApi('list_admin_actions', { target_user_id: uid, limit: 500 }).then((r) => {
    d.actions = { rows: (r.actions || []).filter((a) => a.target_id === d.id), reaches: r.next_before ? Date.parse(r.next_before) : 0 };
  }, (e) => { if (!e.handled) d.actions = null; }).then(() => repaint(d));
}

const repName = (u) => (u ? window.DT.repName(u) : '');

// ---------------------------------------------------------------------------
// Where he came from, and back to the same place on it
// ---------------------------------------------------------------------------
const PLACES = {
  today: 'Today', users: 'Reps', problems: 'Problems', messages: 'Messages', stats: 'Trends',
  updates: 'Updates', tools: 'Tools', activity: 'Activity log', log: 'Admin log', settings: 'Settings', more: 'More',
};
const isDealHash = (h) => /^#\/?deal\//.test(h || '');
let from = null; // { href } as the hash was when he opened this deal
let seen = location.hash;
let lastY = 0;
let leftY = 0;

function backOf() {
  if (D && D.edit) return { href: '#/deal/' + D.id, label: 'Cancel' };
  const uid = D && D.data ? D.data.deal.user_id : null;
  const own = D && D.rep ? repName(D.rep) : '';
  if (from) {
    const parts = from.href.replace(/^#\/?/, '').split('/');
    if (parts[0] === 'user') {
      const u = accountById(parts[1]);
      return { href: from.href, label: repName(u) || 'Rep' };
    }
    if (Object.hasOwn(PLACES, parts[0])) return { href: parts[0] === 'problems' ? '#/problems/keep' : from.href, label: PLACES[parts[0]] };
  }
  return uid && own ? { href: '#/user/' + uid, label: own } : { href: '#/users', label: 'Reps' };
}

function settleScroll(y) {
  const go = () => { if (Math.abs(window.scrollY - y) > 2 && document.documentElement.scrollHeight >= y + window.innerHeight) window.scrollTo(0, y); };
  requestAnimationFrame(go);
  setTimeout(go, 200);
  setTimeout(go, 600);
}

window.addEventListener('scroll', () => { if (state.route.name !== 'deal') lastY = window.scrollY; }, { passive: true });
window.addEventListener('hashchange', () => {
  const old = seen;
  seen = location.hash;
  if (isDealHash(seen) && !isDealHash(old)) {
    from = { href: old };
    leftY = lastY;
    window.scrollTo(0, 0);
  } else if (!isDealHash(seen) && isDealHash(old)) {
    if (from && seen === from.href) settleScroll(leftY);
    from = null;
    D = null;
    document.body.classList.remove('dl-editing');
  }
});

// ---------------------------------------------------------------------------
// What changed: the deal's history in plain sentences. Who made a change is only
// said when the panel's own log shows it (a panel edit) or covers it (then it was
// the app). Never a guessed name.
// ---------------------------------------------------------------------------
const changedNames = (a) => {
  const oldR = a.old_row || {};
  const newR = a.new_row || {};
  return [...new Set(Object.keys(oldR).concat(Object.keys(newR)))].filter((k) => !valueEq(oldR[k], newR[k]) && k !== 'updated_at').sort();
};
const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

function whoOf(d, a, names, kinds) {
  if (!d.actions) return '';
  const at = Date.parse(a.changed_at);
  const hit = d.actions.rows.find((x) => kinds.includes(x.action) && Math.abs(Date.parse(x.created_at) - at) < 120000
    && (x.action === 'restore_deal' || (x.params && Array.isArray(x.params.fields_changed) && valueEq([...x.params.fields_changed].sort(), names))));
  if (hit) return 'in the panel';
  return !d.actions.reaches || at >= d.actions.reaches ? 'in the app' : '';
}

// One changed field as a clause: words in quotes, lists joined with "and", notes never quoted.
function clause(k, i, oldV, newV) {
  const label = i ? lowerFirst(labelOf(k)) : labelOf(k);
  if (k === 'notes') return label + (!show(k, oldV) ? ' added' : !show(k, newV) ? ' cleared' : ' changed');
  const say = (v) => {
    const t = Array.isArray(v) && ['owner_names', 'phone_numbers'].includes(k) ? v.map((x) => '“' + x + '”').join(' and ')
      : show(k, v);
    if (!t) return 'empty';
    return typeof v === 'string' && !DATE_COLS.includes(k) && k !== 'date_logged' && !CHOICES[k] ? '“' + t + '”' : t;
  };
  return label + ' ' + say(oldV) + ' to ' + say(newV);
}

function history(d) {
  const deal = d.data.deal;
  const out = [];
  let born = false;
  for (const a of d.data.audit) {
    if (a.action === 'UPDATE') {
      const names = changedNames(a);
      if (!names.length) continue;
      const oldR = a.old_row || {};
      const newR = a.new_row || {};
      const shown = names.slice(0, 4).map((k, i) => clause(k, i, oldR[k], newR[k]));
      const rest = names.length - shown.length;
      const text = shown.length > 1 ? shown.slice(0, -1).join(', ') + (rest ? ', ' + shown[shown.length - 1] : ' and ' + shown[shown.length - 1]) : shown[0];
      const who = whoOf(d, a, names, ['update_deal']);
      const matched = oldR.commission_source !== 'imported' && newR.commission_source === 'imported';
      out.push({ at: a.changed_at, kind: 'update', names, text: (matched ? 'Matched to payroll. ' : '') + text + (rest ? ' and ' + rest + ' more' : '') + (who ? ', ' + who : '') + '.' });
    } else if (a.action === 'DELETE') {
      const who = whoOf(d, a, [], []);
      out.push({ at: a.changed_at, kind: 'delete', names: [], text: 'Deleted' + (who ? ', ' + who : '') + '.' });
      born = true;
    } else if (a.action === 'INSERT') {
      const first = a.new_row || {};
      const imported = first.commission_source === 'imported';
      const base = born ? 'Restored' : imported ? 'Added by an import' : first.entry_method === 'scanned' ? 'Saved from a scan' : first.entry_method === 'manual' ? 'Typed' : '';
      if (base) {
        const who = imported && !born ? '' : whoOf(d, a, [], ['restore_deal']);
        out.push({ at: a.changed_at, kind: 'insert', names: [], text: base + (who ? (base === 'Typed' ? ' ' : ', ') + who : '') + '.' });
      }
      born = true;
    }
  }
  return out.reverse();
}

// ---------------------------------------------------------------------------
// The board: six figures chosen by the deal's state
// ---------------------------------------------------------------------------
function boardOf(d, hist) {
  const deal = d.data.deal;
  const dead = !!deal.cancelled;
  const unpaid = dead && deal.cancel_reason === 'unpaid_pender';
  const earned = deal.commission_status === 'earned';
  const cells = [];
  cells.push({ k: 'purchase_price', label: 'Volume', value: dollars(deal.volume) || '-', strike: dead,
    sub: [deal.deal_type === 'upgrade' ? 'Upgrade' : 'New deal', sourceName(deal.market_source)].filter(Boolean).join(' · ') });

  const rate = deal.commission_rate == null ? '' : deal.commission_rate + '%';
  let csub; let ctone = '';
  if (dead) csub = unpaid ? 'Marked unpaid, commission not earned.' : 'Deal cancelled, commission not earned.';
  else if (deal.commission_source === 'imported') { csub = 'Imported, set from payroll'; ctone = earned ? 'good' : ''; }
  else if (deal.commission_source === 'manual') { csub = [rate, 'Manual'].filter(Boolean).join(', '); ctone = earned ? 'good' : 'warn'; }
  else { csub = [rate, earned ? 'earned' : 'pending'].filter(Boolean).join(', '); ctone = earned ? 'good' : 'warn'; }
  cells.push({ k: 'commission_rate', label: 'Commission', value: dollars(deal.commission_amount) || '-', strike: dead, tone: dead ? '' : earned ? 'good' : '', sub: csub, subTone: dead ? '' : ctone });

  if (!deal.pender_status) {
    const parts = [[deal.closing_cost, 'closing'], [deal.interval_dues, 'dues']].filter(([n]) => Number(n) > 0).map(([n, w]) => dollars(n) + ' ' + w);
    cells.push({ k: 'down_payment', label: 'Down payment', value: dollars(deal.down_payment) || '-', sub: parts.join(', ') });
    cells.push({ k: 'amount_received_today', label: 'Amount received', value: dollars(deal.amount_received_today) || '-', sub: deal.down_payment_required > 0 ? 'DP required ' + dollars(deal.down_payment_required) : '' });
  } else {
    const days = daysUntil(deal.pender_final_payment_date);
    if (dead) cells.push({ k: 'pender_final_payment_date', label: 'Final payment', value: plainShort(deal.pender_final_payment_date) || '-', sub: unpaid ? 'Unpaid' : 'Cancelled' });
    else if (earned) cells.push({ k: 'paid_in_full_date', label: 'Paid in full', value: plainShort(deal.paid_in_full_date) || 'Paid', sub: 'Commission earned', subTone: 'good' });
    else cells.push({ k: 'pender_final_payment_date', label: 'Final payment', value: plainShort(deal.pender_final_payment_date) || '-',
      sub: days == null ? '' : days < 0 ? Math.abs(days) + 'd overdue' : days === 0 ? 'Due today' : 'In ' + days + ' day' + (days === 1 ? '' : 's'), subTone: days != null && days < 0 ? 'bad' : 'warn' });
    cells.push({ k: 'balance_remaining', label: 'Pender balance', value: dollars(earned && !dead ? 0 : deal.balance_remaining) || '-',
      sub: deal.amount_received_today != null ? dollars(deal.amount_received_today) + ' received' : '' });
  }

  const sale = ymd(deal.deal_date);
  cells.push({ k: 'deal_date', label: 'Sale date', value: plainShort(deal.deal_date) || '-',
    sub: sale ? weekdayOf(sale) + (sale[0] !== +todayKey().slice(0, 4) ? ', ' + sale[0] : '') : '' });

  const last = hist.find((h) => h.kind === 'update');
  const saved = deal.date_logged || (hist.length ? hist[hist.length - 1].at : null);
  const first = last ? last.names.slice(0, 2).map(labelOf) : [];
  cells.push(last ? { k: '@changed', label: 'Last change', value: dayShort(last.at),
    sub: first.join(', ') + (last.names.length > 2 ? ' and ' + (last.names.length - 2) + ' more' : '') }
    : { k: '@changed', label: 'Saved', value: saved ? dayShort(saved) : '-', sub: 'Not changed since' });
  return cells;
}

// ---------------------------------------------------------------------------
// Building the page
// ---------------------------------------------------------------------------
const skel = (w) => el('span', { class: 'skeleton dl-sk', style: w ? 'width:' + w + 'px' : null });
const pill = (cls, text) => el('span', { class: 'rp-pill ' + cls, text });

function scrollToKey(root, k) {
  const target = root.querySelector('[data-k="' + k + '"]');
  if (!target) return;
  target.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 1600);
}

function backLink(label, onclick, href) {
  return el('a', { class: 'dl-back', href: href || '#', onclick }, icon('back', true), label);
}

function failedPage(d) {
  const back = backOf();
  const wrap = el('div', { class: 'dl-page' }, backLink(back.label, null, back.href));
  if (d.s === 'gone') {
    const rep = from && /^#\/?user\//.test(from.href) ? from.href.replace(/^#\/?user\/([^/]+).*$/, '$1') : '';
    wrap.append(el('section', { class: 'dl-card dl-fail' },
      el('p', { text: 'This deal no longer exists. It may have been deleted.' }),
      el('a', { class: 'rp-btn sm', href: rep ? '#/user/' + rep + '/deleted' : '#/users' }, rep ? 'Open deleted deals' : 'Back to reps')));
  } else {
    wrap.append(el('section', { class: 'dl-card dl-fail' },
      el('p', { text: 'Could not load this deal.' }),
      el('button', { class: 'rp-btn sm', type: 'button', onclick: () => { d.s = 'loading'; window.DT.render(); load(d); } }, 'Try again')));
  }
  return wrap;
}

function viewDeal(route) {
  const id = route.args[0];
  if (!D || D.id !== id) return el('div', { class: 'dl-page' }, el('div', { class: 'dl-wait' }, skel(220), skel(), skel(160)));
  const d = D;
  if (d.s === 'loading') return el('div', { class: 'dl-page' }, el('div', { class: 'dl-wait' }, skel(220), skel(), skel(160)));
  if (d.s !== 'ok') return failedPage(d);
  document.body.classList.toggle('dl-editing', !!d.edit);
  return d.edit ? editPage(d) : readPage(d);
}

const ownersOf = (deal) => (Array.isArray(deal.owner_names) ? deal.owner_names.filter((o) => typeof o === 'string' && o.trim()) : []);
const andList = (names) => (names.length ? 'and ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' : '') + names[names.length - 1] : '');

function readPage(d) {
  const deal = d.data.deal;
  const hist = history(d);
  const owners = ownersOf(deal);
  const back = backOf();
  const page = el('div', { class: 'dl-page' }, backLink(back.label, null, back.href));

  const repLink = d.rep ? el('a', { href: '#/user/' + deal.user_id, text: repName(d.rep) })
    : d.rep === null ? el('a', { href: '#/user/' + deal.user_id, text: 'Open the rep' }) : skel(110);
  const status = deal.cancelled ? pill('', deal.cancel_reason === 'unpaid_pender' ? 'Unpaid' : 'Cancelled')
    : pill(deal.commission_status === 'earned' ? 'pay' : 'warn', deal.pender_status ? 'Pender' : 'Full down');
  const origin = deal.commission_source === 'imported' ? 'Imported' : deal.entry_method === 'manual' ? 'Typed' : 'From a scan';
  page.append(el('div', { class: 'dl-top' },
    el('div', { class: 'dl-who' },
      el('h1', {}, owners[0] || 'No owner', owners.length > 1 ? el('span', { class: 'dl-and-mac', text: ' ' + andList(owners.slice(1)) }) : null),
      owners.length > 1 ? el('div', { class: 'dl-also', text: andList(owners.slice(1)) }) : null,
      el('div', { class: 'dl-meta' }, repLink, d.rep ? '’s deal' : null, deal.account_number ? [el('span', { class: 'dl-dot', text: ' · ' }), el('br', { class: 'dl-br' }), 'Account # ' + deal.account_number] : null),
      el('div', { class: 'rp-pills' }, status, pill('line', origin))),
    el('button', { class: 'rp-btn', type: 'button', onclick: () => { d.edit = { values: {}, confirm: '', force: false, msg: '', saving: false }; window.DT.render(); window.scrollTo(0, 0); } }, 'Edit')));

  const board = el('section', { class: 'dl-board', 'aria-label': 'The deal in six figures' }, boardOf(d, hist).map((c) => {
    const tap = () => (c.k === '@changed' ? scrollToKey(page, 'changed') : scrollToKey(page, c.k));
    return el('button', { class: 'dl-bc', type: 'button', onclick: tap },
      el('span', { class: 'dl-bl', text: c.label }),
      el('b', { class: (c.strike ? 'strike ' : '') + (c.tone || ''), text: c.value }),
      el('span', { class: 'dl-bs ' + (c.subTone || ''), text: c.sub || '' }));
  }));

  const left = el('div', { class: 'dl-col l' }, board, dealCard(d, hist));
  const right = el('div', { class: 'dl-col r' }, scanCard(d), changedCard(d, hist), supportCard(d));
  page.append(el('div', { class: 'dl-cols' }, left, right));
  return page;
}

// ---- the deal in the app's own words -------------------------------------------
function dealCard(d, hist) {
  const deal = d.data.deal;
  const lastNames = (hist.find((h) => h.kind === 'update') || { names: [] }).names;
  const row = (col, label, value, extra) => el('div', { class: 'dl-r' + (lastNames.includes(col) ? ' chg' : ''), 'data-k': col },
    el('span', { text: label }),
    el('b', {}, lastNames.includes(col) ? el('i', { class: 'dl-mk', text: 'changed' }) : null, extra ? el('span', { class: extra, text: value }) : value));
  const rows = (cols) => cols.flatMap((col) => {
    if ((col === 'upg_amount' || col === 'down_payment_required') && !(Number(deal[col]) > 0)) return [];
    if (col === 'phone_numbers') return (Array.isArray(deal.phone_numbers) ? deal.phone_numbers : []).map((p) => row(col, 'Phone', String(p)));
    const v = show(col, deal[col]);
    return v ? [row(col, labelOf(col), v)] : [];
  });
  const group = (title, list) => (list.length ? el('div', { class: 'dl-g' }, el('h4', { text: title }), list) : null);
  const schedule = Array.isArray(deal.additional_payments_due) ? deal.additional_payments_due : [];
  const pender = deal.pender_status ? [
    group('Pender', rows(['pender_final_payment_date', 'paid_in_full_date', 'balance_remaining'])),
    group('Payment schedule', schedule.map((p) => el('div', { class: 'dl-r' }, el('span', { text: plainDay(p.date) }), el('b', { text: dollars(p.amount) })))),
  ] : [];
  return el('section', { class: 'dl-card dl-deal' },
    el('h3', { text: 'The deal' }),
    el('div', { class: 'dl-two' },
      group('Deal', rows(['account_number', 'deal_date', 'deal_type', 'existing_owner', 'market_source', 'resort', 'unit_size', 'phone_numbers'])),
      group('Purchase terms', rows(['purchase_price', 'upg_amount', 'commission_rate', 'down_payment', 'closing_cost', 'interval_dues',
        'amount_received_today', 'down_payment_required', 'annual_rate', 'months_financed', 'monthly_payment'])),
      pender,
      group('Personnel', rows(['representative_number', 'manager_number', 'closing_officer_number'])),
      deal.notes ? el('div', { class: 'dl-g' }, el('h4', { text: 'Notes' }), el('p', { class: 'dl-notes', 'data-k': 'notes', text: deal.notes })) : null));
}

// ---- the scan ------------------------------------------------------------------
function scanCard(d) {
  const deal = d.data.deal;
  if (deal.entry_method === 'manual' || !(d.data.image_url || deal.source_image_ref)) return null;
  const status = d.data.image_status;
  const missing = status === 'missing';
  const when = (d.data.scan_event && d.data.scan_event.created_at) || deal.date_logged;
  const card = el('section', { class: 'dl-card dl-scan' });
  const shown = d.data.image_url && !d.imgFailed;
  const failedPhoto = () => el('p', { class: 'dl-s', text: 'Could not show the photo. Try again.' });
  const tryAgain = el('button', { class: 'rp-link', type: 'button', onclick: () => { d.imgFailed = false; load(d, true); } }, 'Try again');

  let photo;
  if (shown) {
    const img = el('img', { src: d.data.image_url, alt: 'The scan' });
    img.addEventListener('error', () => { d.imgFailed = true; window.DT.render(); });
    photo = el('button', { class: 'dl-thumb', type: 'button', 'aria-label': 'Open full size', onclick: () => openLightbox(d.data.image_url) }, img);
  } else photo = el('div', { class: 'dl-thumb empty' });

  const acts = el('div', { class: 'dl-acts' });
  const text = el('div', { class: 'dl-tx' }, el('b', { text: 'The scan' }), when ? el('span', { class: 'dl-s', text: dayShort(when) + ' at ' + clockTime(when) }) : null);
  if (shown) acts.append(el('button', { class: 'rp-link', type: 'button', onclick: () => openLightbox(d.data.image_url) }, 'Open full size'));
  if (!missing) acts.append(el('button', { class: 'rp-link', type: 'button', disabled: d.replay.s === 'running' || d.replay.s === 'ask', onclick: () => { d.replay = { s: 'ask' }; window.DT.render(); } }, 'Read it again'));
  if (!shown && !missing) text.append(failedPhoto(), el('div', { class: 'dl-acts' }, tryAgain));
  if (missing) {
    text.append(el('p', { class: 'dl-s', text: 'The photo was deleted with the deal. Restoring the deal did not bring it back.' }),
      el('button', { class: 'rp-btn sm', type: 'button', onclick: () => clearPointer(d) }, 'Clear the photo'));
  }
  text.append(acts);
  card.append(el('div', { class: 'dl-sc' }, photo, text));
  const replay = replayBlock(d);
  if (replay) card.append(replay);
  return card;
}

function clearPointer(d) {
  confirmModal({
    title: 'Clear the missing photo?',
    confirmLabel: 'Clear it',
    body: 'The photo is already gone. This stops the panel and the app (View Original Form) from offering it. It is logged like any change.',
    onConfirm: async () => {
      await adminApi('update_deal', { deal_id: d.id, fields: { source_image_ref: null } });
      toast('ok', 'Photo cleared.');
      load(d, true);
    },
  });
}

async function runReplay(d) {
  d.replay = { s: 'running' };
  window.DT.render();
  try {
    d.replay = { s: 'done', res: await adminApi('replay_extraction', { deal_id: d.id }) };
  } catch (e) {
    if (e.handled) return;
    d.replay = { s: 'err', msg: e.message };
  }
  repaint(d);
}

function replayBlock(d) {
  const R = d.replay;
  if (R.s === 'idle') return null;
  if (R.s === 'ask') {
    return el('div', { class: 'dl-ask' },
      el('p', { text: 'Costs about 1 to 3 cents. Changes nothing.' }),
      el('div', { class: 'rp-btns' },
        el('button', { class: 'rp-btn sm pri', type: 'button', onclick: () => runReplay(d) }, 'Read it again'),
        el('button', { class: 'rp-btn sm', type: 'button', onclick: () => { d.replay = { s: 'idle' }; window.DT.render(); } }, 'Cancel')));
  }
  if (R.s === 'running') return el('div', { class: 'dl-ask' }, el('p', { text: 'Reading it again…' }), skel(), skel(180));
  if (R.s === 'err') return el('div', { class: 'dl-ask' }, el('p', { class: 'dl-bad', text: 'Could not read it again. Nothing was changed.' }));
  const r = R.res;
  const stored = r.stored_fields || {};
  const read = r.replayed_fields || {};
  const differ = EXTRACTED_FIELDS.filter((f) => !valueEq(stored[f] === undefined ? null : stored[f], read[f] === undefined ? null : read[f]));
  const meta = [r.prompt_version ? 'Prompt ' + r.prompt_version : '',
    r.input_tokens == null || r.output_tokens == null ? '' : intFmt(r.input_tokens) + ' in, ' + intFmt(r.output_tokens) + ' out',
    r.est_cost_usd == null ? '' : 'about $' + Number(r.est_cost_usd).toFixed(4)].filter(Boolean).join(' · ');
  return el('div', { class: 'dl-read' },
    el('h4', { text: 'Read today' }),
    meta ? el('p', { class: 'dl-s', text: meta }) : null,
    differ.map((f) => el('div', { class: 'dl-diffrow' },
      el('span', { text: labelOf(f) }),
      el('span', { class: 'o', text: show(f, stored[f]) || 'empty' }),
      el('b', { text: show(f, read[f]) || 'empty' }))),
    el('p', { class: 'dl-s', text: differ.length ? 'The rest match.' : 'Everything reads the same.' }));
}

// ---- what changed --------------------------------------------------------------
function changedCard(d, hist) {
  return el('section', { class: 'dl-card dl-changed', 'data-k': 'changed' },
    el('h3', { text: 'What changed' }),
    hist.length ? hist.map((h) => el('div', { class: 'dl-chg' },
      el('span', { class: 'w' }, dayShort(h.at), el('br'), clockTime(h.at)),
      el('span', { text: h.text })))
      : el('p', { class: 'dl-s', text: 'No history for this deal.' }));
}

// ---- for support ---------------------------------------------------------------
async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  } catch (e) { toast('err', 'Could not copy.'); }
}

function supportCard(d) {
  const deal = d.data.deal;
  const ev = d.data.scan_event;
  const rows = [['Deal id', deal.id], ['Rep id', deal.user_id]];
  if (deal.scan_event_id) rows.push(['Scan id', deal.scan_event_id]);
  if (deal.scan_event_id && !ev) rows.push(['How the scan was read', 'The record of how this scan was read no longer exists.']);
  if (ev) {
    rows.push(['Read', fmtDateTime(ev.created_at)], ['Status', ev.status || ''], ['Model', ev.model || ''], ['Prompt', ev.prompt_version || ''],
      ['Tokens in and out', (ev.input_tokens == null ? '' : intFmt(ev.input_tokens)) + ' and ' + (ev.output_tokens == null ? '' : intFmt(ev.output_tokens))],
      ['Time taken', fmtDur(ev.duration_ms)], ['Error', ev.error_code || '']);
  }
  const det = el('details', { class: 'dl-card dl-support' },
    el('summary', {}, el('span', { text: deal.scan_event_id ? 'For support: ids and how the scan was read' : 'For support: ids' }), icon('right', true)),
    el('div', { class: 'dl-sup' }, rows.filter((r) => r[1]).map(([k, v]) => {
      const btn = el('button', { class: 'rp-link', type: 'button', text: 'Copy' });
      btn.addEventListener('click', () => copyText(String(v), btn));
      return el('div', { class: 'dl-srow' }, el('span', { text: k }), el('code', { text: String(v) }), btn);
    })));
  det.open = d.support;
  det.addEventListener('toggle', () => { d.support = det.open; });
  return det;
}

// ---------------------------------------------------------------------------
// Edit: fields in place, then one review that says what will change
// ---------------------------------------------------------------------------
// The payment schedule: one row per payment. A date that is not touched keeps the text it
// was stored with, so a row that did not change never shows as a change. The value still
// goes through the same JSON parse as before.
function scheduleControl(raw, edit, col, onChange) {
  let list;
  try { list = JSON.parse(raw || '[]'); } catch (e) { list = []; }
  if (!Array.isArray(list)) list = [];
  const isoOf = (t) => { const p = ymd(t); return p ? p[0] + '-' + String(p[1]).padStart(2, '0') + '-' + String(p[2]).padStart(2, '0') : ''; };
  const rows = list.map((item) => ({ base: item, date: isoOf(item && item.date), amount: item && item.amount != null ? String(item.amount) : '' }));
  const root = el('div', { class: 'dl-pays' });
  const emit = () => {
    const out = rows.map((r) => {
      const item = Object.assign({}, r.base);
      const same = r.base.date !== undefined && isoOf(r.base.date) === r.date;
      const p = ymd(r.date);
      // SPEC 3.5b: a touched or new date is always written MM/DD/YYYY.
      item.date = same ? r.base.date : !p ? '' : String(p[1]).padStart(2, '0') + '/' + String(p[2]).padStart(2, '0') + '/' + p[0];
      item.amount = r.amount.trim() === '' ? null : Number.isFinite(Number(r.amount)) ? (String(r.base.amount) === r.amount.trim() ? r.base.amount : Number(r.amount)) : r.amount;
      return item;
    });
    edit.values[col] = JSON.stringify(out, null, 2);
    onChange();
  };
  const paint = () => {
    root.replaceChildren(...rows.map((r, i) => {
      const date = el('input', { type: 'date', 'aria-label': 'Payment date' });
      date.value = r.date;
      date.addEventListener('input', () => { r.date = date.value; emit(); });
      const amt = el('input', { type: 'number', step: 'any', 'aria-label': 'Payment amount', placeholder: 'Amount' });
      amt.value = r.amount;
      amt.addEventListener('input', () => { r.amount = amt.value; emit(); });
      return el('div', { class: 'dl-pay' }, date, amt,
        el('button', { class: 'rp-link', type: 'button', onclick: () => { rows.splice(i, 1); paint(); emit(); } }, 'Remove'));
    }), el('button', { class: 'rp-link dl-addpay', type: 'button', onclick: () => { rows.push({ base: {}, date: '', amount: '' }); paint(); emit(); } }, 'Add a payment'));
  };
  paint();
  return root;
}

const scheduleError = (v) => (Array.isArray(v) && v.some((p) => !p || !ymd(p.date) || typeof p.amount !== 'number') ? 'Each payment needs a date and an amount' : '');

function fieldInput(col, raw, imported, edit, onChange) {
  const t = FIELD_TYPES[col] || 'text';
  let input;
  if (col === 'additional_payments_due') return scheduleControl(raw, edit, col, onChange);
  if (Array.isArray(t) || t === 'bool' || t === 'bool-null') {
    const opts = Array.isArray(t) ? t : t === 'bool' ? ['true', 'false'] : ['', 'true', 'false'];
    input = el('select', {}, opts.map((o) => el('option', { value: o, text: (CHOICES[col] && CHOICES[col][o]) || o })));
    // a stored value outside the list shows as itself, never as a valid-looking choice
    if (raw !== '' && !opts.includes(raw)) input.prepend(el('option', { value: raw, text: raw + ' (current)' }));
    else if (raw === '' && !opts.includes('')) input.prepend(el('option', { value: '', text: 'Not set' }));
    input.value = raw;
  } else if (t === 'lines' || col === 'notes') {
    input = el('textarea', { rows: '3', class: 'dl-text', placeholder: col === 'notes' ? '' : 'One per line', 'aria-label': labelOf(col) });
    input.value = raw;
  } else if (t === 'json') {
    input = el('textarea', { rows: '4', class: 'edit-area', 'aria-label': labelOf(col) });
    input.value = raw;
  } else {
    input = el('input', { type: t === 'date' ? 'date' : t === 'number' ? 'number' : 'text', step: t === 'number' ? 'any' : null });
    input.value = raw;
  }
  if (GUARD_FIELDS.includes(col) && imported) input.classList.add('guard-field');
  input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => { edit.values[col] = input.value; onChange(); });
  return input;
}

function cancelEdit(d) {
  if (!d.edit || d.edit.saving) return;
  const leave = () => { d.edit = null; window.DT.render(); };
  if (!d.edit.count) { leave(); return; }
  confirmModal({ title: 'Discard these changes?', body: 'What you typed will be lost.', confirmLabel: 'Discard', cancelLabel: 'Keep changing', danger: true, onConfirm: async () => leave() });
}

// A save that the server refused changed nothing. Anything else (a dropped connection, a bare
// gateway error) may have landed, so the panel says it cannot tell and reads the deal again.
const REFUSED = {
  imported_guard: 'Tick Change it anyway to change a payroll figure.',
  deal_not_found: 'This deal no longer exists. It may have been deleted.',
};
const REFUSED_CODES = ['imported_guard', 'unknown_field', 'immutable_field', 'invalid_value', 'deal_not_found', 'bad_params', 'deal_query_failed', 'deal_update_failed'];

function editPage(d) {
  const deal = d.data.deal;
  const edit = d.edit;
  const imported = deal.commission_source === 'imported';
  const owners = ownersOf(deal);
  const page = el('div', { class: 'dl-page dl-edit' },
    backLink('Cancel', (e) => { e.preventDefault(); cancelEdit(d); }),
    el('h1', { class: 'dl-etitle', text: 'Changing ' + (owners[0] || 'this deal') }),
    el('p', { class: 'dl-lede', text: 'Change what is wrong. The panel saves exactly what you type and works nothing out.' }));
  const jump = el('button', { class: 'dl-jump', type: 'button', hidden: true, onclick: () => review.scrollIntoView({ block: 'start', behavior: 'smooth' }) });
  page.append(jump);

  const wasEls = new Map();
  const inputs = new Map();
  const errEls = new Map();
  let stayEl = null;
  const fields = el('div', { class: 'dl-fields' });
  let penderCard = null;
  for (const [title, cols] of EDIT_GROUPS) {
    const body = el('div', {});
    for (const col of cols) {
      const raw = col in edit.values ? edit.values[col] : encodeFieldValue(col, deal[col]);
      const input = fieldInput(col, raw, imported, edit, () => paintReview());
      const was = el('span', { class: 'dl-was' });
      const stay = col === 'purchase_price' && deal.deal_type === 'new' ? el('span', { class: 'dl-was' }) : null;
      if (stay) stayEl = stay;
      const err = el('span', { class: 'dl-err' });
      wasEls.set(col, was);
      errEls.set(col, err);
      inputs.set(col, input);
      body.append(el('label', { class: 'dl-f' + (input.tagName === 'TEXTAREA' || input.classList.contains('dl-pays') ? ' wide' : '') + (col === 'notes' ? ' bare' : '') },
        col === 'notes' ? null : el('span', { class: 'dl-fl', text: labelOf(col) }), input, was, stay, err));
    }
    const card = title === 'Record'
      ? el('details', { class: 'dl-card dl-more' }, el('summary', {}, el('span', { text: title }), icon('right', true)), body)
      : el('section', { class: 'dl-card' }, el('h3', { text: title }), body);
    if (title === 'Pender') penderCard = card;
    fields.append(card);
  }

  const count = el('h3', {});
  const diffBox = el('div', {});
  const say = el('p', { class: 'dl-say' });
  const confirmInput = el('input', { type: 'text', class: 'confirm-input', placeholder: 'CONFIRM', autocomplete: 'off', spellcheck: 'false' });
  confirmInput.value = edit.confirm;
  const saveBtn = el('button', { class: 'rp-btn pri', type: 'button' });
  const keepBtn = el('button', { class: 'rp-btn', type: 'button', onclick: () => window.scrollTo({ top: 0 }) }, 'Keep changing');
  const saveMsg = el('p', { class: 'msg' });
  if (edit.msg) setMsg(saveMsg, 'err', edit.msg);
  confirmInput.addEventListener('input', () => { edit.confirm = confirmInput.value; paintReview(); });

  let forceRow = null;
  if (imported) {
    const forceCheck = el('input', { type: 'checkbox' });
    forceCheck.checked = edit.force;
    forceCheck.addEventListener('change', () => { edit.force = forceCheck.checked; paintReview(); });
    forceRow = el('label', { class: 'force-row' }, forceCheck, ' Change it anyway');
  }

  function computePending() {
    const pending = {};
    const errors = {};
    for (const col of Object.keys(edit.values)) {
      const res = parseFieldValue(col, edit.values[col]);
      const bad = res.error || (col === 'additional_payments_due' ? scheduleError(res.value) : '');
      if (bad) { errors[col] = bad; continue; }
      const orig = deal[col] === undefined ? null : deal[col];
      if (!valueEq(res.value, orig)) pending[col] = res.value;
    }
    return { pending, errors };
  }

  function paintReview() {
    const { pending, errors } = computePending();
    const keys = Object.keys(pending);
    const n = keys.length;
    edit.count = n;
    count.textContent = n ? n + (n === 1 ? ' change' : ' changes') : 'No changes yet';
    jump.hidden = !n;
    jump.textContent = n + (n === 1 ? ' change' : ' changes') + ', go to the review';
    if (penderCard) penderCard.hidden = (edit.values.pender_status !== undefined ? edit.values.pender_status : encodeFieldValue('pender_status', deal.pender_status)) !== 'true';
    for (const [col, was] of wasEls) {
      const changed = col in pending;
      was.textContent = changed ? 'was ' + (show(col, deal[col]) || 'empty') : '';
      inputs.get(col).classList.toggle('changed', changed);
      errEls.get(col).textContent = errors[col] || '';
    }
    if (stayEl) {
      stayEl.textContent = 'purchase_price' in pending
        ? [['volume', 'Volume'], ['commission_amount', 'Commission']].filter(([c]) => !(c in pending) && dollars(deal[c])).map(([c, w]) => w + ' stays ' + dollars(deal[c]) + '.').join(' ')
        : '';
    }
    diffBox.replaceChildren(...keys.map((k) => {
      const years = k === 'additional_payments_due' && scheduleYears(deal.deal_date, deal[k], pending[k]);
      return el('div', { class: 'dl-d' },
        el('span', { text: labelOf(k) }),
        el('span', {}, el('s', { text: show(k, deal[k], years) || 'empty' }), ' ', el('b', { text: show(k, pending[k], years) || 'empty' })));
    }));
    const stays = [['volume', 'volume'], ['commission_amount', 'commission']].filter(([c]) => !(c in pending)).map(([c, w]) => w + ' stays ' + (dollars(deal[c]) || 'as it is'));
    const route = imported ? '.' : ', or have the rep change the deal in the app, which works it out again.';
    say.textContent = !n ? '' : stays.length === 2
      ? 'Only this changes. Nothing is worked out again, so ' + stays.join(' and ') + '. If they should follow, change them too' + route
      : stays.length ? 'Only this changes. Nothing is worked out again, so ' + stays[0] + '. If it should follow, change it too' + route
        : 'Only this changes. Nothing is worked out again. If the other figures should follow, change them too' + route;
    if (n && 'additional_payments_due' in pending) {
      const held = [['pender_final_payment_date', 'the final payment date'], ['balance_remaining', 'the pender balance']]
        .filter(([c]) => !(c in pending)).map(([c, w]) => w + ' stays ' + (show(c, deal[c]) || 'empty'));
      if (held.length) say.textContent += ' The schedule does not move other figures: ' + held.join(' and ') + '.';
    }
    const guardTouched = imported && keys.some((k) => GUARD_FIELDS.includes(k));
    if (forceRow) forceRow.classList.toggle('force-needed', guardTouched && !edit.force);
    saveBtn.textContent = n > 1 ? 'Save ' + n + ' changes' : 'Save 1 change';
    saveBtn.disabled = edit.saving || !n || Object.keys(errors).length > 0 || edit.confirm !== 'CONFIRM' || (guardTouched && !edit.force);
    return { pending, errors };
  }

  saveBtn.addEventListener('click', async () => {
    const { pending, errors } = paintReview();
    if (Object.keys(errors).length || !Object.keys(pending).length || edit.confirm !== 'CONFIRM') return;
    edit.saving = true;
    saveBtn.disabled = true;
    setMsg(saveMsg, 'info', 'Saving…');
    const params = { deal_id: d.id, fields: pending };
    if (edit.force) params.force_imported = true;
    try {
      const resp = await adminApi('update_deal', params);
      d.data.deal = (resp && resp.deal) || d.data.deal;
      d.edit = null;
      toast('ok', 'Deal saved.');
      window.DT.render();
      load(d, true); // pull the fresh history
    } catch (e) {
      edit.saving = false;
      if (e.handled) return;
      if (REFUSED_CODES.includes(e.code)) {
        edit.msg = 'Nothing changed. ' + (REFUSED[e.code] || 'This could not be saved: ' + e.message);
        setMsg(saveMsg, 'err', edit.msg);
        paintReview();
        return;
      }
      // the server may have saved before the answer was lost: read the deal again
      try {
        d.data = pickDeal(await adminApi('get_deal', { deal_id: d.id }), d.data);
        edit.msg = 'The panel could not tell whether this saved. It has read the deal again. Check the changes against what is stored now.';
      } catch (e2) {
        if (e2.handled) return;
        edit.msg = 'The panel could not tell whether this saved, and could not read the deal again. Check the deal before saving again.';
      }
      window.DT.render();
    }
  });

  const review = el('aside', { class: 'dl-review' },
    count,
    imported ? el('div', { class: 'warn-imported' },
      el('strong', { text: 'This deal came from payroll. ' }),
      'Its money and commission match what payroll paid. Change them only if payroll was wrong, or the two will no longer match.') : null,
    diffBox, say, forceRow,
    el('label', { class: 'dl-cf' }, el('span', { text: 'Type CONFIRM to save' }), confirmInput),
    el('div', { class: 'rp-btns' }, saveBtn, keepBtn),
    saveMsg);
  page.append(el('div', { class: 'dl-cols' }, fields, review));
  paintReview();
  return page;
}

// the phone's top bar says Cancel while a deal is being changed, and asks before dropping typing
document.addEventListener('click', (e) => {
  if (D && D.edit && state.route.name === 'deal' && e.target instanceof Element && e.target.closest('.top-back')) {
    e.preventDefault();
    cancelEdit(D);
  }
});

window.DT.dealLabel = labelOf; // the logs name a deal's fields in the same words
window.DT.screens.deal = {
  nav: 'reps',
  back: backOf,
  view: viewDeal,
  onRoute: (route) => {
    const id = route.args[0];
    if (!D || D.id !== id) { D = makeD(id); load(D); }
    if (route.args[1] === 'changed') { D.toChanged = true; repaint(D); }
  },
};
})();

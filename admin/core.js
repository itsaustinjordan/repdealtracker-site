/* Deal Tracker Admin v3 — core: constants, API, state, router, UI primitives
   (toasts, modals, drawer shell, lightbox, tooltips, tables, charts). The
   shell (rail, tab bar, top bar, search, theme) lives in shell.js; each screen
   is its own file that registers in DT.screens; sign-in and the deal drawer
   are views.js (all loaded after this file) and reach everything through the
   DT namespace. Plain JS, no build step; the
   only dependency is supabase-js from the CDN (loaded before this file). */
(() => {
'use strict';

// ---------------------------------------------------------------------------
// Constants (publishable values only — never place a secret key in this file)
// ---------------------------------------------------------------------------
const LIVE = {
  url: 'https://ouqvavmnmbaowlmfwrqz.supabase.co',
  key: 'sb_publishable_WqsHiMmX0ED47-y2I-KkKw_NJZXq3HU',
};
// The local copy of the backend (supabase start on this Mac; the CLI's
// default publishable key). Used only when the page itself is served from
// this Mac AND ?backend=local was opened once (?backend=live goes back).
// A page on the real site can never reach it.
const LOCAL = { url: 'http://127.0.0.1:54321', key: 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH' };
const BACKEND = (() => {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return LIVE;
  try {
    const want = new URLSearchParams(location.search).get('backend');
    if (want === 'local') localStorage.setItem('dt.backend', 'local');
    if (want === 'live') localStorage.removeItem('dt.backend');
    if (localStorage.getItem('dt.backend') !== 'local') return LIVE;
  } catch { return LIVE; }
  document.documentElement.dataset.backend = 'local';
  return LOCAL;
})();
const SUPABASE_URL = BACKEND.url;
const SUPABASE_ANON_KEY = BACKEND.key;
const ADMIN_API = SUPABASE_URL + '/functions/v1/admin-api';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ---------------------------------------------------------------------------
// State — auth/view + per-tab caches (kept across route changes so
// back/forward is instant; each view refreshes explicitly).
// ---------------------------------------------------------------------------
const state = {
  view: 'loading',          // loading | signin | denied | panel
  signinMsg: '',
  route: { name: 'today', args: [] },
  baseRoute: null,          // last non-drawer route (drawer renders over it)
  sessionUserId: null,      // for cannot-remove-self affordances
  sessionEmail: null,       // the account chip in the shell
  cache: {
    live: null,             // shell.js: dashboard_stats + the update wall (rail foot, Today)
    today: null,            // today.js: the figures on Today
    users: null,            // list_users rows, reps only (setRoster)
    demoUser: null,         // the demo account's row: not a rep, so never in users
    usersErr: '',
    usersQuery: '',
    usersSort: { key: 'created_at', dir: 'desc' },
    config: null,           // normalized app_config (read by the sign-in probe and Settings)
    clientConfig: null,     // raw get_client_config rows → map (Reps and Settings)
    activity: null,         // activity.js: the Activity log's list and filters
    log: null, logErr: '',
    tables: null, tablesErr: '',
    integrity: null, integrityErr: '', integrityRunning: false,
    storage: null, storageErr: '', storageRunning: false,
    dealsIndex: null,       // { at: epoch-ms, rows } — 5 min TTL (global search)
  },
  detail: null,             // user-detail working state (per open user)
  drawer: null,             // deal-drawer working state (per open deal)
  toolsTab: 'integrity',
};

// ---------------------------------------------------------------------------
// API helper — every admin-api call goes through here
// ---------------------------------------------------------------------------
class ApiError extends Error {
  constructor(code, message, handled) {
    super(message);
    this.code = code;
    this.handled = !!handled; // true when the error already routed to a screen
  }
}

async function adminApi(action, params = {}) {
  const { data: { session } } = await db.auth.getSession();
  if (!session) {
    resetToSignin('Your session has expired. Please sign in again.');
    throw new ApiError('unauthorized', 'Not signed in', true);
  }
  state.sessionUserId = session.user ? session.user.id : null;
  state.sessionEmail = session.user ? session.user.email : null;
  let res;
  try {
    res = await fetch(ADMIN_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + session.access_token,
        'apikey': SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(Object.assign({ action }, params)),
    });
  } catch (e) {
    throw new ApiError('network', 'Could not reach the server. Check your connection.');
  }
  let body = null;
  try { body = await res.json(); } catch (e) { /* non-JSON body */ }
  if (!res.ok) {
    const code = (body && body.code) || String(res.status);
    const message = (body && body.error) || ('Request failed (HTTP ' + res.status + ')');
    if (res.status === 401) {
      // supabase-js auto-refreshes tokens, so a 401 here means the session is
      // genuinely invalid — sign out and return to the sign-in screen.
      await db.auth.signOut().catch(() => {});
      resetToSignin('Your session has expired. Please sign in again.');
      throw new ApiError(code, message, true);
    }
    if (res.status === 403 && code === 'not_admin') {
      state.view = 'denied';
      render();
      throw new ApiError(code, message, true);
    }
    throw new ApiError(code, message);
  }
  return body;
}

// ---------------------------------------------------------------------------
// DOM + formatting helpers
// ---------------------------------------------------------------------------
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat(2)) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

function setMsg(target, kind, text) {
  target.className = target.className.replace(/\bmsg-(ok|err|info)\b/g, '').trim();
  target.classList.add(kind === 'ok' ? 'msg-ok' : kind === 'err' ? 'msg-err' : 'msg-info');
  target.textContent = text;
}

const intFmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-US'));
const money = (n) => (n == null ? ''
  : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const fmtCost = (n) => (n == null ? '' : '$' + Number(n).toFixed(4));
const pctFmt = (n) => (n == null ? '' : (Number(n) * 100).toFixed(1) + '%');

function fmtBytes(n) {
  if (n == null) return '';
  const v = Number(n);
  if (v >= 1024 * 1024 * 1024) return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  if (v >= 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  if (v >= 1024) return Math.round(v / 1024) + ' KB';
  return v + ' B';
}

// Plain DATE columns (deal_date etc.) — reformat the ISO string directly.
// new Date('YYYY-MM-DD') parses as UTC and can render the PRIOR day in
// negative-offset timezones; never route plain dates through Date.
function fmtISODate(v) {
  if (!v) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  return m ? m[2] + '/' + m[3] + '/' + m[1] : String(v);
}

function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleString([], {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function utcStr(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

// Relative time ("2h ago") with the exact timestamp on hover — timestamps
// render through relTimeEl() so every one carries the hover detail.
function relTime(iso) {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (isNaN(t)) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 0) return 'just now';
  const unit = (n, one) => n + ' ' + one + (n === 1 ? '' : 's') + ' ago';
  if (s < 60) return unit(s, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return unit(m, 'minute');
  const h = Math.round(m / 60);
  if (h < 24) return unit(h, 'hour');
  const d = Math.round(h / 24);
  if (d < 30) return unit(d, 'day');
  const mo = Math.round(d / 30);
  if (mo < 12) return unit(mo, 'month');
  return unit(Math.round(mo / 12), 'year');
}

function relTimeEl(iso) {
  return el('span', { title: iso ? fmtDateTime(iso) + ' · ' + utcStr(iso) : null, text: relTime(iso) });
}

function fmtDur(ms) {
  if (ms == null) return '';
  const n = Number(ms);
  if (isNaN(n)) return '';
  return n >= 1000 ? (n / 1000).toFixed(1) + 's' : n + 'ms';
}

function humanize(key) { return String(key).replace(/_/g, ' '); }

function truncate(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Compact single value for diffs / params — never multiline, always short.
function fmtVal(v) {
  if (v === null || v === undefined) return '∅';
  if (typeof v === 'string') return truncate(v, 60) || '""';
  if (typeof v === 'object') return truncate(JSON.stringify(v), 60);
  return String(v);
}

const valueEq = (a, b) =>
  JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);

const num = (v) => (v == null ? 0 : Number(v) || 0);

// The ? tooltip (CLARITY RULE): a plain-English explanation on hover,
// keyboard focus, or tap. The BUBBLE is one shared element appended to
// <body>, position:fixed and JS-placed from the trigger's
// getBoundingClientRect (the chart-tooltip pattern): an absolutely-
// positioned ::after inside .table-wrap { overflow:auto } (or any clipping
// ancestor) gets cut off, while a body-level fixed element escapes every
// clip WITHOUT loosening the overflow containment. Never a horizontal-
// overflow source: display:none at rest, width capped to the viewport
// (§9 clamp, in CSS), and position clamped here.
function tip(text) {
  return el('button', { class: 'tip', type: 'button', 'data-tip': text, 'aria-label': text, text: '?' });
}

let tipBubble = null;
let tipTrigger = null;     // the .tip currently showing
let tipShownByTap = false; // tap toggles; hover never does

function hideTipBubble() {
  if (tipBubble) tipBubble.style.display = 'none';
  tipTrigger = null;
  tipShownByTap = false;
}

function showTipBubble(trigger, byTap) {
  const text = trigger.getAttribute('data-tip');
  if (!text) return;
  if (!tipBubble) {
    tipBubble = el('div', { class: 'tip-bubble', role: 'tooltip' });
    document.body.append(tipBubble);
  }
  tipBubble.textContent = text;
  tipBubble.style.display = 'block';
  // Measure AFTER the text is set, then clamp into the viewport.
  const r = trigger.getBoundingClientRect();
  const bw = tipBubble.offsetWidth;
  const bh = tipBubble.offsetHeight;
  let left = r.left + r.width / 2 - bw / 2;
  left = Math.max(12, Math.min(left, window.innerWidth - bw - 12));
  let top = r.top - bh - 8;        // prefer above the trigger
  if (top < 8) top = r.bottom + 8; // flip below near the viewport top
  tipBubble.style.left = left + 'px';
  tipBubble.style.top = top + 'px';
  tipTrigger = trigger;
  tipShownByTap = !!byTap;
}

// Delegated once, document-wide. Hover uses pointer events gated to
// mouse/pen so a TAP doesn't pre-show via synthetic hover and instantly
// re-hide on its click; touch gets show-on-tap, toggle-off on re-tap,
// dismiss on outside tap or any scroll.
document.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  const t = e.target instanceof Element ? e.target.closest('.tip') : null;
  if (t) showTipBubble(t, false);
});
document.addEventListener('pointerout', (e) => {
  if (e.pointerType === 'touch') return;
  if (e.target instanceof Element && e.target.closest('.tip')) hideTipBubble();
});
document.addEventListener('focusin', (e) => {
  const t = e.target instanceof Element ? e.target.closest('.tip') : null;
  if (t) showTipBubble(t, false);
});
document.addEventListener('focusout', (e) => {
  if (e.target instanceof Element && e.target.closest('.tip')) hideTipBubble();
});
document.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target.closest('.tip') : null;
  if (t) {
    if (tipTrigger === t && tipShownByTap) hideTipBubble();
    else showTipBubble(t, true);
  } else if (tipTrigger) {
    hideTipBubble();
  }
});
// Any scroll (including inside .table-wrap — capture phase) moves the
// trigger out from under the fixed bubble; hide rather than track.
document.addEventListener('scroll', () => { if (tipTrigger) hideTipBubble(); }, true);

// get_config → typed map. Every consumer routes through configToMap /
// normalizeConfig; a key missing from the map means UNKNOWN — the caller
// must render an explicit unknown state and disable the control, never
// substitute a default (a kill switch must not render OFF as a parse
// fallback).
function configToMap(resp) {
  const rows = (resp && Array.isArray(resp.config)) ? resp.config : [];
  const map = {};
  for (const row of rows) {
    if (row && typeof row.key === 'string' && 'value' in row) map[row.key] = row.value;
  }
  return map;
}

function normalizeConfig(resp) {
  const map = configToMap(resp);
  return {
    // undefined = unknown (key absent or wrong type), distinct from false / a number
    scanning_enabled: typeof map.scanning_enabled === 'boolean' ? map.scanning_enabled : undefined,
    default_daily_scan_cap: (typeof map.default_daily_scan_cap === 'number' && Number.isFinite(map.default_daily_scan_cap))
      ? map.default_daily_scan_cap : undefined,
    monthly_budget_usd: (typeof map.monthly_budget_usd === 'number' && Number.isFinite(map.monthly_budget_usd))
      ? map.monthly_budget_usd : undefined,
  };
}

// ---------------------------------------------------------------------------
// Toasts — top-right queue; info/success auto-dismiss, errors persist.
// ---------------------------------------------------------------------------
const toastsEl = document.getElementById('toasts');
function toast(kind, text) {
  const t = el('div', { class: 'toast ' + (kind === 'ok' ? 'toast-ok' : kind === 'err' ? 'toast-err' : '') },
    el('span', { class: 'toast-text', text }),
    el('button', { class: 'toast-x', text: '✕', onclick: () => t.remove() }));
  toastsEl.append(t);
  if (kind !== 'err') setTimeout(() => t.remove(), 4200);
}

// ---------------------------------------------------------------------------
// Modal layer (shared confirm + free-form) — layered over everything.
// Typed confirms: destructive acts require the literal word before the
// button enables, and the body states consequences plainly.
// ---------------------------------------------------------------------------
const layerEl = document.getElementById('layer');

function openLayer(contentEl, onBackdrop) {
  const wrap = el('div', {});
  const backdrop = el('div', { class: 'layer-backdrop', onclick: () => { if (onBackdrop) onBackdrop(); } });
  wrap.append(backdrop, contentEl);
  layerEl.append(wrap);
  return wrap;
}

// confirmModal({title, body (Node|string), danger, typed, confirmLabel, cancelLabel, onConfirm})
// onConfirm may return a promise; the button shows progress and the modal
// closes on resolve (a throw keeps it open and surfaces the message).
function confirmModal(opts) {
  const msg = el('p', { class: 'msg' });
  const confirmBtn = el('button', {
    class: 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary'),
    disabled: !!opts.typed,
  }, opts.confirmLabel || 'Confirm');
  let typedInput = null;
  if (opts.typed) {
    typedInput = el('input', { type: 'text', class: 'confirm-input', placeholder: opts.typed, autocomplete: 'off', spellcheck: 'false' });
    typedInput.addEventListener('input', () => { confirmBtn.disabled = typedInput.value !== opts.typed; });
  }
  const modal = el('div', { class: 'modal' },
    el('h3', { text: opts.title }),
    el('div', { class: 'modal-body' },
      typeof opts.body === 'string' ? el('p', { text: opts.body }) : opts.body,
      opts.typed ? el('label', { class: 'field' },
        'Type ' + opts.typed + ' to confirm:',
        typedInput) : null),
    msg,
    el('div', { class: 'modal-actions' },
      el('button', { class: 'btn', onclick: () => wrap.remove() }, opts.cancelLabel || 'Cancel'),
      confirmBtn));
  const wrap = openLayer(modal, () => wrap.remove());
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    setMsg(msg, 'info', 'Working…');
    try {
      await opts.onConfirm();
      wrap.remove();
    } catch (e) {
      if (e && e.handled) { wrap.remove(); return; }
      setMsg(msg, 'err', (e && e.message) || 'Failed.');
      confirmBtn.disabled = opts.typed ? typedInput.value !== opts.typed : false;
    }
  });
  if (typedInput) typedInput.focus();
  return wrap;
}

// Zoomable image lightbox (click toggles zoom, Esc/✕/backdrop closes).
function openLightbox(url) {
  const img = el('img', { src: url, alt: 'Scanned deal form' });
  const box = el('div', { class: 'lightbox' }, img);
  const x = el('button', { class: 'lightbox-x', text: '✕' });
  const wrap = el('div', {}, box, x);
  layerEl.append(wrap);
  const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc);
  x.addEventListener('click', close);
  box.addEventListener('click', (e) => {
    if (e.target === box) { close(); return; } // backdrop click closes
    box.classList.toggle('zoomed'); // image click toggles zoom
  });
}

// ---------------------------------------------------------------------------
// Table builder — data-label per cell (mobile card-collapse) + sticky head.
// cols: [{label, cls, tip}] · rows: arrays of Nodes/strings aligned to cols.
// ---------------------------------------------------------------------------
function buildTable(cols, rows, opts = {}) {
  const thead = el('thead', {}, el('tr', {}, cols.map((c) =>
    el('th', { class: c.cls || null },
      c.node ? c.node : c.label,
      c.tip ? [' ', tip(c.tip)] : null))));
  const tbody = el('tbody', {}, rows.map((r) => {
    const tr = el('tr', { class: r.rowClass || null, onclick: r.onclick || null });
    r.cells.forEach((cell, i) => {
      const td = el('td', { class: cols[i] && cols[i].cls || null, 'data-label': cols[i] ? cols[i].label : '' });
      if (cell != null) td.append(cell.nodeType ? cell : document.createTextNode(String(cell)));
      tr.append(td);
    });
    return tr;
  }));
  const table = el('table', { class: opts.noCollapse ? null : 'collapse' }, thead, tbody);
  if (opts.tfoot) table.append(opts.tfoot);
  return el('div', { class: 'table-wrap' }, table);
}

function skeletonRows(n, h) {
  const wrap = el('div', {});
  for (let i = 0; i < n; i++) wrap.append(el('div', { class: 'skeleton skel-line', style: h ? 'height:' + h + 'px' : null }));
  return wrap;
}

function emptyState(title, body) {
  return el('div', { class: 'empty' }, el('strong', { text: title }), el('span', { text: body }));
}

// ---------------------------------------------------------------------------
// SVG charts — hand-rolled line/area with hover tooltips.
// series: [{label, color (css var name or color), points: [{x, y}]}] where x
// is a label (date). All series share the x domain of the first series.
// ---------------------------------------------------------------------------
let chartTipEl = null;
function chartTip(html, cx, cy) {
  if (!chartTipEl) {
    chartTipEl = el('div', { class: 'chart-tooltip' });
    document.body.append(chartTipEl);
  }
  chartTipEl.innerHTML = '';
  chartTipEl.append(html);
  chartTipEl.style.left = Math.min(cx + 14, window.innerWidth - 180) + 'px';
  chartTipEl.style.top = (cy + 14) + 'px';
  chartTipEl.style.display = 'block';
}
function hideChartTip() { if (chartTipEl) chartTipEl.style.display = 'none'; }

function lineChart(series, opts = {}) {
  const W = opts.width || 720, H = opts.height || 200, PADL = 34, PADR = 8, PADT = 10, PADB = opts.fontSize ? opts.fontSize + 14 : 20;
  const FS = opts.fontSize || 10;
  const xs = series[0] ? series[0].points.map((p) => p.x) : [];
  const n = xs.length;
  // The top of the scale is three round steps (0, 5, 10, 15), not a third of the largest value.
  const top = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.y)));
  const raw = top / 3, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const stepY = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((v) => v >= raw));
  const maxY = stepY * 3;
  const x = (i) => (n <= 1 ? PADL : PADL + (i * (W - PADL - PADR)) / (n - 1));
  const y = (v) => PADT + (H - PADT - PADB) * (1 - v / maxY);
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  // Uniform scaling (no preserveAspectRatio:none): stretching would distort
  // the axis text. Width tracks the container; height follows the ratio.
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

  const mk = (name, attrs) => {
    const node = document.createElementNS(svgNS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };

  // y gridlines (4) + labels
  for (let g = 0; g <= 3; g++) {
    const v = stepY * g;
    const gy = y(v);
    svg.append(mk('line', { x1: PADL, x2: W - PADR, y1: gy, y2: gy, stroke: 'var(--border)', 'stroke-width': 1 }));
    const label = mk('text', { x: PADL - 6, y: gy + 3.5, 'text-anchor': 'end', 'font-size': FS, fill: 'var(--text-3)' });
    label.textContent = String(v);
    svg.append(label);
  }
  // x labels: evenly spaced, the first and the last day always named (MM-DD)
  const marks = Math.min(n, opts.labels || 5);
  for (let k = 0; k < marks; k++) {
    const i = marks === 1 ? 0 : Math.round((k * (n - 1)) / (marks - 1));
    const label = mk('text', { x: x(i), y: H - 5, 'text-anchor': k === 0 ? 'start' : k === marks - 1 ? 'end' : 'middle', 'font-size': FS, fill: 'var(--text-3)' });
    label.textContent = opts.xFormat ? opts.xFormat(xs[i]) : String(xs[i]).slice(5);
    svg.append(label);
  }

  for (const s of series) {
    const pts = s.points.map((p, i) => x(i) + ',' + y(p.y)).join(' ');
    if (s.area && n > 1) {
      const area = mk('polygon', {
        points: PADL + ',' + y(0) + ' ' + pts + ' ' + x(n - 1) + ',' + y(0),
        fill: s.color, 'fill-opacity': 0.12, stroke: 'none',
      });
      svg.append(area);
    }
    svg.append(mk('polyline', {
      points: pts, fill: 'none', stroke: s.color, 'stroke-width': 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    }));
  }

  // hover: nearest x index → tooltip with every series' value + marker line
  const hover = mk('line', { x1: 0, x2: 0, y1: PADT, y2: H - PADB, stroke: 'var(--text-3)', 'stroke-width': 1, 'stroke-dasharray': '3 3', visibility: 'hidden' });
  svg.append(hover);
  svg.addEventListener('mousemove', (e) => {
    if (!n) return;
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - PADL) / (W - PADL - PADR)) * (n - 1))));
    hover.setAttribute('x1', x(i));
    hover.setAttribute('x2', x(i));
    hover.setAttribute('visibility', 'visible');
    const box = el('div', {}, el('div', { class: 'strong', text: opts.xFormat ? opts.xFormat(xs[i]) : xs[i] }),
      series.map((s) => el('div', {},
        el('span', { class: 'swatch', style: 'background:' + s.color + ';display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px' }),
        s.label + ': ' + (opts.yFormat ? opts.yFormat(s.points[i].y) : s.points[i].y))));
    chartTip(box, e.clientX, e.clientY);
  });
  svg.addEventListener('mouseleave', () => { hover.setAttribute('visibility', 'hidden'); hideChartTip(); });

  const wrap = el('div', { class: 'chart-card' });
  wrap.append(svg);
  if (!opts.noLegend && series.length > 1) {
    wrap.append(el('div', { class: 'chart-legend' }, series.map((s) =>
      el('span', {}, el('span', { class: 'swatch', style: 'background:' + s.color }), s.label))));
  }
  return wrap;
}

// Zero-fill a per-day array over the trailing N Eastern days (the server buckets by Eastern day).
// rows: [{date|day: 'YYYY-MM-DD', ...}]; blank(dayStr) builds an empty row.
function zeroFillDays(rows, days, keyField, blank) {
  const byDay = new Map(rows.map((r) => [String(r[keyField] || '').slice(0, 10), r]));
  const out = [];
  const today = Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }));
  for (let i = days - 1; i >= 0; i--) {
    const key = new Date(today - i * 86400000).toISOString().slice(0, 10);
    out.push(byDay.get(key) || blank(key));
  }
  return out;
}

// ---------------------------------------------------------------------------
// CSV + JSON download helpers (client-side export)
// ---------------------------------------------------------------------------
function downloadBlob(name, mime, content) {
  const blob = new Blob([content], { type: mime });
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

function toCSV(rows) {
  if (!rows.length) return '';
  // Column order: union of keys in first-seen order (deals share a schema,
  // so this is effectively the table's column order).
  const cols = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(',')].concat(rows.map((r) => cols.map((c) => esc(r[c])).join(','))).join('\n');
}

// ---------------------------------------------------------------------------
// Hash router — #/today, #/users, #/user/{id}/{tab}, #/deal/{id}, #/stats,
// #/tools/{tab}, #/activity, #/log, #/settings, #/updates, #/more. Back/forward + refresh
// work; the deal drawer layers over the remembered base route. route.name is the
// screen drawn; route.nav is the rail item it lights.
// ---------------------------------------------------------------------------
const NAV_OF = { today: 'today', more: 'more' };

// A screen in its own file registers in DT.screens (set up in the namespace
// below): DT.screens[name] = { nav, view(route), onRoute(route), leave() }.
// Every screen but Today and More is registered, and says which rail item it lights.
function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const parts = h.split('/').filter(Boolean).map(decodeURIComponent);
  const hash = parts[0];
  const own = Object.hasOwn(window.DT.screens, hash) ? window.DT.screens[hash] : null;
  if (own) return { name: hash, args: parts.slice(1), nav: own.nav || hash };
  if (hash === 'deal') return { name: 'deal', args: parts.slice(1) };
  if (Object.hasOwn(NAV_OF, hash)) return { name: hash, args: parts.slice(1), nav: NAV_OF[hash] };
  return { name: 'today', args: [], nav: 'today' };
}

function nav(path) {
  const target = '#/' + path.replace(/^#?\/?/, '');
  if (location.hash === target) { handleRoute(); return; }
  location.hash = target; // hashchange → handleRoute
}

function handleRoute() {
  const route = parseHash();
  state.route = route;
  if (route.name !== 'deal') state.baseRoute = route;
  if (state.view === 'panel') render();
  // View data hooks live in views.js (DT.onRoute).
  if (state.view === 'panel' && DT.onRoute) DT.onRoute(route);
}

window.addEventListener('hashchange', handleRoute);

db.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT' && state.view !== 'signin') resetToSignin('');
});

function resetToSignin(msg) {
  state.view = 'signin';
  state.signinMsg = msg || '';
  state.detail = null;
  state.drawer = null;
  for (const k of Object.keys(state.cache)) state.cache[k] = /Err$|Query$/.test(k) ? '' : null;
  state.cache.usersQuery = '';
  state.cache.usersSort = { key: 'created_at', dir: 'desc' };
  layerEl.textContent = '';
  render();
}

// ---------------------------------------------------------------------------
// Caches the global search (shell.js) and the views read through
// ---------------------------------------------------------------------------
const DEALS_INDEX_TTL = 5 * 60 * 1000;

async function ensureDealsIndex() {
  const c = state.cache.dealsIndex;
  if (c && Date.now() - c.at < DEALS_INDEX_TTL) return c.rows;
  const resp = await adminApi('list_deals_index');
  const rows = (resp && resp.deals) || [];
  state.cache.dealsIndex = { at: Date.now(), rows };
  return rows;
}

async function ensureUsers() {
  if (state.cache.users) return state.cache.users;
  return setRoster((await adminApi('list_users')).users);
}

// The demo account is one account the server marks (is_demo). Its scans count
// but it is not a rep: C.users holds the reps, C.demoUser the demo account, and
// it goes by one name everywhere, never its own name or email.
const DEMO_NAME = 'Demo account';
// A name inside a sentence: the demo account takes its article, a rep's name stays as it is.
const inSentence = (name) => (name === DEMO_NAME ? 'the demo account' : name);
function setRoster(rows) {
  state.cache.demoUser = rows.find((u) => u.is_demo) || null;
  state.cache.users = rows.filter((u) => !u.is_demo);
  return state.cache.users;
}
const repName = (u) => (u.is_demo ? DEMO_NAME
  : [u.first_name, u.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ') || u.email || 'A rep');
const accounts = () => (state.cache.users || []).concat(state.cache.demoUser || []);
const accountById = (id) => accounts().find((u) => u.user_id === id) || null;
// Every account's name by id, the demo account's too; null until the roster has loaded.
const rosterNames = () => (state.cache.users ? new Map(accounts().map((u) => [u.user_id, repName(u)])) : null);

// ---------------------------------------------------------------------------
// Top-level render — the chrome is shell.js, the panel content views.js
// ---------------------------------------------------------------------------
const appEl = document.getElementById('app');

function render() {
  DT.renderChrome();
  appEl.textContent = '';
  if (state.view === 'loading') {
    appEl.append(el('div', { class: 'stack' },
      el('div', { class: 'skeleton skel-line', style: 'width:220px' }),
      el('div', { class: 'skeleton skel-block' })));
    return;
  }
  if (state.view === 'signin') { appEl.append(DT.viewSignin()); return; }
  if (state.view === 'denied') { appEl.append(DT.viewDenied()); return; }
  appEl.append(DT.viewPanel());
}

// ---------------------------------------------------------------------------
// Boot + auth flow
// ---------------------------------------------------------------------------
async function init() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) { resetToSignin(''); return; }
  state.sessionUserId = session.user ? session.user.id : null;
  state.sessionEmail = session.user ? session.user.email : null;
  probe();
}

// With a session, get_config doubles as the "is this an admin?" probe.
async function probe() {
  state.view = 'loading';
  render();
  try {
    const resp = await adminApi('get_config');
    state.cache.config = normalizeConfig(resp);
    state.view = 'panel';
    handleRoute();
  } catch (e) {
    if (!e.handled) resetToSignin('Could not reach the admin API: ' + e.message);
  }
}

// ---------------------------------------------------------------------------
// A phone's app, the way every screen names it: "1.2.2 r25", the store
// version and the update number admin-api adds from the update id. Without a
// number, a short note says why. `ph` is a phone row (or a rep's `app`), null
// when the rep's phone has never reported (updates before r22 do not).
// `latest` is admin-api's latest_update_number. `key` groups and filters.
// ---------------------------------------------------------------------------
function appLabel(ph, latest) {
  if (!ph) return { key: 'old', text: 'Too old to report', note: '', full: 'Too old to report', n: null, latest: false };
  const v = ph.app_version || 'Unknown version';
  const n = typeof ph.update_number === 'number' ? ph.update_number : null;
  // a store build always reports an update id (its built-in code has one too); only a dev or test build has none
  const note = n !== null ? '' : ph.is_embedded ? 'no update yet' : !ph.update_id ? 'test build' : 'update not listed';
  const text = n !== null ? v + ' r' + n : v;
  return { key: n !== null ? text : v + '|' + note, text, note, full: note ? text + ', ' + note : text, n, latest: n !== null && n === latest };
}

// ---------------------------------------------------------------------------
// Namespace for views.js
// ---------------------------------------------------------------------------
window.DT = {
  screens: {},
  db, state, adminApi,
  el, setMsg, tip, toast,
  intFmt, money, fmtCost, pctFmt, fmtBytes, fmtISODate, fmtDateTime, utcStr,
  relTime, relTimeEl, fmtDur, humanize, truncate, fmtVal, valueEq, num,
  configToMap, normalizeConfig, appLabel,
  confirmModal, openLayer, openLightbox,
  buildTable, skeletonRows, emptyState,
  lineChart, zeroFillDays,
  downloadBlob, toCSV,
  nav, render, probe, resetToSignin,
  ensureUsers, ensureDealsIndex, setRoster, repName, accountById, rosterNames, accounts, DEMO_NAME, inSentence,
  init,
  // shell.js, today.js and views.js assign these:
  onRoute: null, renderChrome: null, viewSignin: null, viewDenied: null, viewPanel: null,
};
const DT = window.DT;
})();

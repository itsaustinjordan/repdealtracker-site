/* Deal Tracker Admin v3 — views: sign-in, the deal drawer and the panel
   dispatch (every other screen is its own file and registers in DT.screens).
   Loaded last, after core.js; talks to the backend only through DT.adminApi
   and renders through DT's primitives. */
(() => {
'use strict';
const {
  db, state, adminApi,
  el, setMsg, tip, toast,
  intFmt, money, fmtCost, fmtISODate, fmtDateTime, utcStr,
  fmtDur, humanize, truncate, fmtVal, valueEq,
  confirmModal, openLightbox,
  buildTable, skeletonRows,
  nav, render, probe,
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
    return v && typeof v === 'object' ? 'present (' + Object.keys(v).length + ' keys)' : '';
  }
  if (v === null || v === undefined) return '';
  if (MONEY_COLS.includes(col)) return money(v);
  if (PCT_COLS.includes(col)) return String(v) + '%';
  if (ISO_DATE_COLS.includes(col)) return fmtISODate(v);
  if (col === 'date_logged') return fmtDateTime(v);
  if (col === 'owner_names' || col === 'phone_numbers') {
    return Array.isArray(v) && v.length ? v.join(', ') : '';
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

function changedFieldNames(a) {
  if (a.action !== 'UPDATE') return [];
  const oldR = a.old_row || {};
  const newR = a.new_row || {};
  const keys = new Set(Object.keys(oldR).concat(Object.keys(newR)));
  return [...keys].filter((k) => !valueEq(oldR[k], newR[k])).sort();
}

// ---------------------------------------------------------------------------
// Loaders (cache-backed; force = refetch)
// ---------------------------------------------------------------------------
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
  if (!route) return 'today';
  return [route.name].concat(route.args).map(encodeURIComponent).join('/');
}

let lastScreen = null;
window.DT.onRoute = (route) => {
  const screens = window.DT.screens;
  if (lastScreen && lastScreen !== route.name && route.name !== 'deal' && screens[lastScreen] && screens[lastScreen].leave) {
    screens[lastScreen].leave();
  }
  if (route.name !== 'deal') lastScreen = route.name;
  if (Object.hasOwn(screens, route.name) && screens[route.name].onRoute) screens[route.name].onRoute(route);
  if (route.name === 'today') window.DT.loadToday(false);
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
// Deal drawer loaders
// ---------------------------------------------------------------------------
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
      el('div', { class: 'signin-brand' }, window.DT.brandMark(), el('span', {}, 'Deal Tracker', el('small', { text: 'Panel' }))),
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
      el('div', { class: 'signin-brand' }, window.DT.brandMark(), el('span', {}, 'Deal Tracker', el('small', { text: 'Panel' }))),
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
  const own = Object.hasOwn(window.DT.screens, base.name) ? window.DT.screens[base.name] : null;
  if (own) wrap.append(own.view(base));
  else if (base.name === 'more') wrap.append(window.DT.viewMore());
  else wrap.append(window.DT.viewToday());
  if (r.name === 'deal' && state.drawer) wrap.append(viewDrawer());
  return wrap;
};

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
    el('span', { class: 'badge badge-outline', text: deal.entry_method || '' })));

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
          body: 'The photo itself is already gone. This only removes the dead reference from the deal record, so this panel and the app (“View Original”) stop advertising an image that doesn’t exist. The change is logged like any deal edit.',
          onConfirm: async () => {
            await adminApi('update_deal', { deal_id: dr.dealId, fields: { source_image_ref: null } });
            toast('ok', 'Stale image pointer cleared.');
            loadDrawer(dr.dealId); // refetch: no-image drawer + the fresh audit row
          },
        });
      });
      imgPanel.append(el('div', { style: 'max-width:240px' },
        el('p', { class: 'muted small', text: 'The photo was removed when this deal was deleted. The restore recovered the record, not the image.' }),
        clearBtn));
    } else {
      imgPanel.append(el('p', { class: 'muted small', text: 'Preview couldn’t be created. Reopen to retry.' }));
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
          body: 'Runs the current production prompt on the stored image and shows the result next to what’s saved. Useful for judging whether a re-scan would read better today. Costs roughly $0.01 to $0.03 in API spend. Nothing about the deal is changed.',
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
        ['Status', ev.status || ''],
        ['Model', ev.model || ''],
        ['Prompt', ev.prompt_version || ''],
        ['Tokens in / out', (ev.input_tokens == null ? '' : intFmt(ev.input_tokens)) + ' / ' + (ev.output_tokens == null ? '' : intFmt(ev.output_tokens))],
        ['Duration', fmtDur(ev.duration_ms)],
        ['Error', ev.error_code || ''],
      ];
      root.append(el('dl', { class: 'agg-grid' }, items.map(([k, v]) =>
        el('div', { class: 'agg-item' }, el('dt', { text: k }), el('dd', { text: v })))));
    }
  }

  root.append(el('h4', { class: 'group-head', text: 'History' }));
  const audit = dr.data.audit || [];
  if (!audit.length) {
    root.append(el('p', { class: 'muted small', text: 'No audit history (predates the audit trigger, history exists from 2026-07-16).' }));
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
      el('strong', { text: 'Diagnostic only. Nothing was changed' }),
      ['Prompt ' + (r.prompt_version || 'unknown'), (r.input_tokens == null || r.output_tokens == null ? null : intFmt(r.input_tokens) + ' in / ' + intFmt(r.output_tokens) + ' out tokens'), r.est_cost_usd == null ? null : 'est. ' + fmtCost(r.est_cost_usd)].filter(Boolean).join(' · '))));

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
  card.append(el('p', { class: 'muted small', style: 'margin-top:8px', text: diffs === 0 ? 'The fresh read matches every stored field exactly.' : diffs + ' field(s) read differently. Stored values may have been hand-corrected after scanning. A difference is not automatically an error.' }));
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
        grid.append(el('span', { class: 'mono-sm ro-val', text: deal[col] == null ? '' : String(deal[col]) }));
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
      'Server edits do NOT recompute derived fields (volume, commission, pender dates). If you change inputs, update derived fields here yourself, or have the rep edit in the app, which recomputes.'));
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
      ' Force this edit (force_imported). Required when changing commission-adjacent fields');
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
    } catch (e) {
      edit.saving = false;
      cancelBtn.disabled = false;
      if (e.handled) return;
      const msgs = {
        imported_guard: 'Blocked: this deal’s commission figures are imported payroll truth. Check the force box to proceed (imported_guard).',
        unknown_field: 'The server rejected a field name (unknown_field): ' + e.message,
        immutable_field: 'id and user_id can never be edited (immutable_field).',
        invalid_value: 'A value doesn’t fit its column: ' + e.message,
        deal_not_found: 'This deal no longer exists. It may have been deleted.',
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
// Boot
// ---------------------------------------------------------------------------
window.DT.init();
})();

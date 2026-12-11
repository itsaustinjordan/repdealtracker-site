/* Deal Tracker Admin v3, Settings: scanning and its limits, the update wall,
   the departments, and who is an admin. Registers in DT.screens (core.js).
   Every part has its own loading, ready and failed state. A change opens out
   in place, asks once, says what will change, then says what happened; a
   failed change says nothing changed and keeps what was typed. The banner and
   what's new moved to Messages. DT.openOut is the open-out confirm that Tools
   shares. Loaded after shell.js. */
(() => {
'use strict';
const {
  state, adminApi, el, normalizeConfig, configToMap, relTimeEl, initialsOf, ensureUsers,
} = window.DT;
const C = state.cache;

// ---------------------------------------------------------------------------
// The open-out confirm (shared with Tools). cfg: { ask, will: [lines], typed: 'WORD',
// confirm: label, danger, run() -> the sentence that says what happened,
// errorWords(e) -> a plain line for a code it knows, after() }. A failed run keeps
// what was typed and says nothing changed.
// ---------------------------------------------------------------------------
const refused = (e, own) => 'Nothing changed. ' + (e.code === 'network' ? e.message : own || 'Try again.');

function openOut(slot, cfg) {
  const close = () => slot.replaceChildren();
  const msg = el('p', { class: 'out-msg', role: 'status' });
  const go = el('button', { class: 'btn ' + (cfg.danger ? 'btn-danger' : 'btn-primary'), type: 'button' }, cfg.confirm);
  const typed = cfg.typed ? el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' }) : null;
  const node = el('div', { class: 'out' },
    el('p', { class: 'out-ask', text: cfg.ask }),
    cfg.will && cfg.will.length ? el('ul', { class: 'out-will' }, cfg.will.map((t) => el('li', { text: t }))) : null,
    typed ? el('label', { class: 'out-typed' }, 'Type ' + cfg.typed + ' to confirm', typed) : null,
    msg,
    el('div', { class: 'out-btns' }, go, el('button', { class: 'btn quiet', type: 'button', onclick: close }, 'Cancel')));
  const sync = () => { go.disabled = typed ? typed.value !== cfg.typed : false; };
  if (typed) typed.addEventListener('input', sync);
  sync();
  go.addEventListener('click', async () => {
    node.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    msg.className = 'out-msg';
    msg.textContent = 'Working…';
    try {
      const said = await cfg.run();
      node.replaceChildren(el('p', { class: 'out-done', role: 'status', text: said }),
        el('div', { class: 'out-btns' }, el('button', { class: 'btn quiet', type: 'button', onclick: close }, 'Close')));
      if (cfg.after) cfg.after();
    } catch (e) {
      if (e.handled) return;
      node.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      sync();
      msg.className = 'out-msg err';
      msg.textContent = refused(e, cfg.errorWords && cfg.errorWords(e));
    }
  });
  slot.replaceChildren(node);
  if (typed) typed.focus();
}

window.DT.openOut = openOut;

// ---------------------------------------------------------------------------
// Reads: { s: 'loading' | 'ok' | 'err', v }
// ---------------------------------------------------------------------------
const part = () => ({ s: 'loading', v: null });
const S = { config: part(), client: part(), admins: part() };
const said = {}; // the line a saved limit shows until the card is drawn again from scratch
const slots = new Map(); // card name -> { body, out, build }
let leadEl = null;

const FEEDS = { config: ['scan', 'lead'], client: ['wall', 'dept', 'lead'], admins: ['admins'] };

async function fill(key, work) {
  const p = (S[key] = part());
  FEEDS[key].forEach(paint);
  try {
    p.v = await work();
    p.s = 'ok';
  } catch (e) {
    if (e.handled) return;
    p.s = 'err';
  }
  if (S[key] === p) FEEDS[key].forEach(paint);
}
// Reps reads the same two caches (the default limit, the departments): keep them current.
const loadConfig = () => fill('config', async () => (C.config = normalizeConfig(await adminApi('get_config'))));
const loadClient = () => fill('client', async () => (C.clientConfig = configToMap(await adminApi('get_client_config'))));
const loadAdmins = () => fill('admins', async () => (await adminApi('list_admins')).admins || []);
const LOADERS = { config: loadConfig, client: loadClient, admins: loadAdmins };

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const skeleton = (w) => el('span', { class: 'skeleton st-sk', style: w ? 'width:' + w + 'px' : null });
const retry = (key) => el('button', { class: 'st-retry', type: 'button', onclick: LOADERS[key] }, 'Try again');
const failed = (key) => el('p', { class: 'st-state' }, 'Could not load. ', retry(key));

// A card draws its body from one read; its changes open in its own slot below the body.
function card(name, title, about, key, build) {
  const body = el('div', { class: 'st-body' });
  const out = el('div', { class: 'st-slot' });
  slots.set(name, { body, out, key, build });
  paint(name);
  return el('section', { class: 'st-card' }, el('h3', { text: title }), about ? el('p', { class: 'st-about', text: about }) : null, body, out);
}

function paint(name) {
  if (name === 'lead') { paintLead(); return; }
  const c = slots.get(name);
  if (!c) return;
  const r = S[c.key];
  c.body.replaceChildren(...(r.s === 'loading' ? [skeleton(), el('br'), skeleton(180)] : r.s === 'err' ? [failed(c.key)] : [].concat(c.build(r.v, c.out))));
}

const wallOf = (map) => {
  const v = map.min_build;
  return v && typeof v === 'object' && Number.isInteger(v.nag) && Number.isInteger(v.blocking) && typeof v.update_url === 'string' ? v : undefined;
};
const departmentsOf = (map) => {
  const v = map.departments;
  return v && Array.isArray(v.items) ? v.items : [];
};

function paintLead() {
  if (!leadEl) return;
  const a = S.config;
  const b = S.client;
  if (a.s === 'loading' || b.s === 'loading') { leadEl.replaceChildren(skeleton(260)); return; }
  if (a.s === 'err' || b.s === 'err') { leadEl.replaceChildren(); return; }
  const parts = [];
  if (typeof a.v.scanning_enabled === 'boolean') parts.push(a.v.scanning_enabled ? 'Scanning is on.' : 'Scanning is off.');
  const wall = wallOf(b.v);
  if (wall) parts.push(wall.blocking > 0 ? 'The update wall is on for builds below ' + wall.blocking + '.' : 'There is no update wall.');
  leadEl.textContent = parts.join(' ');
}

const row = (title, hint, control, extra, below) => el('div', { class: 'st-row' },
  el('div', { class: 'st-tx' }, el('div', { class: 'st-t', text: title }), hint ? el('div', { class: 'st-s' + (hint.bad ? ' bad' : ''), text: hint.text || hint }) : null, extra),
  control ? el('div', { class: 'st-ctl' }, control) : null,
  below || null);

// A line under a field: what happened to the last save.
const say = (kind, text) => el('span', { class: 'st-say ' + kind, role: 'status', text });
const afterLive = () => { C.today = null; window.DT.loadLive(true); }; // Today and the rail's lines are stale now

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------
function scanBuild(cfg, out) {
  const on = cfg.scanning_enabled;
  const known = typeof on === 'boolean';
  const toggle = el('input', { type: 'checkbox', 'aria-label': 'Scanning', disabled: !known });
  toggle.checked = on === true;
  toggle.addEventListener('change', () => {
    toggle.checked = on === true; // only the confirm applies the change
    if (!known) return;
    openOut(scanSlot, on ? {
      ask: 'Turn scanning off for every rep?', confirm: 'Turn scanning off', danger: true,
      will: ['Every scan by every rep fails with a “temporarily unavailable” message until you turn it back on.', 'Use it for a cost emergency or a bad model day.'],
      run: async () => { await adminApi('set_config', { key: 'scanning_enabled', value: false }); return 'Scanning is off.'; },
      after: () => { afterLive(); loadConfig(); },
    } : {
      ask: 'Turn scanning back on?', confirm: 'Turn scanning on',
      will: ['Scanning starts again at once for every rep. Their daily limits still apply.'],
      run: async () => { await adminApi('set_config', { key: 'scanning_enabled', value: true }); return 'Scanning is on.'; },
      after: () => { afterLive(); loadConfig(); },
    });
  });
  const sw = el('label', { class: 'switch' }, toggle, el('span', { class: 'slider' }));
  const scanSlot = el('div', { class: 'st-slot' }); // the scanning ask opens right under its switch

  return [
    row('Scanning',
      !known ? { bad: true, text: 'The server did not say whether scanning is on, so this control is off.' }
        : on ? 'Scanning is on. Turning it off stops every scan for every rep until you turn it back on.'
          : { bad: true, text: 'Scanning is off. Every scan fails until you turn it back on.' }, sw, null, scanSlot),
    limitRow('cap', 'Daily scan limit', cfg.default_daily_scan_cap, 'default_daily_scan_cap',
      'How many scans a rep can make in a rolling 24 hours, unless you set a personal limit on their page. Stopped attempts do not count.',
      false, 'Enter a whole number, zero or more.'),
    limitRow('budget', 'Monthly budget (USD)', cfg.monthly_budget_usd, 'monthly_budget_usd',
      'When the month’s estimated Claude cost reaches this, every scan is refused until the month rolls over (UTC) or you raise it. Nothing is lost.',
      true, 'Enter a dollar amount, zero or more.'),
  ];
}

// A number saved in place: no confirm, one line says what happened.
function limitRow(name, title, value, key, hint, dollars, invalid) {
  const known = typeof value === 'number';
  const input = el('input', { type: 'number', min: '0', step: dollars ? 'any' : '1', inputmode: 'decimal', 'aria-label': title, value: known ? String(value) : '', disabled: !known });
  const result = el('span', { class: 'st-saysp' }, said[name] ? say(said[name].kind, said[name].text) : null);
  const save = el('button', { class: 'btn btn-primary', type: 'button', disabled: !known }, 'Save');
  save.addEventListener('click', async () => {
    const raw = input.value.trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0 || (!dollars && !Number.isInteger(n))) { result.replaceChildren(say('bad', invalid)); return; }
    save.disabled = true;
    result.replaceChildren(say('', 'Saving…'));
    try {
      await adminApi('set_config', { key, value: n });
      said[name] = { kind: 'ok', text: 'Saved.' };
      if (dollars) afterLive();
      loadConfig();
    } catch (e) {
      if (e.handled) return;
      save.disabled = false;
      result.replaceChildren(say('bad', refused(e)));
    }
  });
  return row(title, known ? hint : { bad: true, text: 'The server did not return this value, so this control is off.' },
    el('div', { class: 'st-inline' }, dollars ? el('span', { class: 'st-unit', text: '$' }) : null, input, save), result);
}

// ---------------------------------------------------------------------------
// The update wall
// ---------------------------------------------------------------------------
function wallBuild(map, out) {
  const wall = wallOf(map);
  if (!wall) return [el('p', { class: 'st-s bad', text: 'The server did not return the update wall, so these controls are off.' })];
  const nag = el('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: String(wall.nag), 'aria-label': 'Banner below build' });
  const block = el('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: String(wall.blocking), 'aria-label': 'Wall below build' });
  const url = el('input', { type: 'url', placeholder: 'https://testflight.apple.com/join/', value: wall.update_url || '', 'aria-label': 'Update link' });
  const result = el('span', { class: 'st-saysp' });
  const save = el('button', { class: 'btn btn-primary', type: 'button' }, 'Save the update wall');
  save.addEventListener('click', () => {
    const n = Number(nag.value);
    const b = Number(block.value);
    if (nag.value.trim() === '' || block.value.trim() === '' || !Number.isInteger(n) || n < 0 || !Number.isInteger(b) || b < 0) {
      result.replaceChildren(say('bad', 'Both numbers must be whole build numbers, zero or more.'));
      return;
    }
    result.replaceChildren();
    openOut(out, {
      ask: 'Save the update wall?', confirm: 'Save the update wall', danger: b > 0,
      will: (b > 0
        ? ['Every phone on a build below ' + b + ' stops working until it updates. It sees a full-screen wall.', 'Check the numbers against TestFlight first.']
        : ['There is no wall.']).concat(n > 0 ? ['Phones on a build below ' + n + ' see an update banner they can close.'] : []),
      run: async () => {
        await adminApi('set_client_config', { key: 'min_build', value: { nag: n, blocking: b, update_url: url.value.trim() } });
        return 'Saved the update wall.';
      },
      after: () => { afterLive(); loadClient(); },
    });
  });
  return [
    el('div', { class: 'st-row' }, el('div', { class: 'st-tx' },
      el('div', { class: 'st-s', text: 'A phone on a build below the first number sees an update banner it can close. Below the second number it sees a full-screen wall and cannot use the app until it updates. Zero turns a number off.' }),
      el('div', { class: 'st-s', text: 'The newest build number is in App Store Connect, under TestFlight, in the Build column. A dev build with no build number is never blocked.' }))),
    el('div', { class: 'st-fields' },
      el('label', { class: 'st-field' }, 'Banner below build', nag),
      el('label', { class: 'st-field' }, 'Wall below build', block),
      el('label', { class: 'st-field wide' }, 'Update link (the page the Update button opens)', url)),
    el('div', { class: 'st-btns' }, save, result),
  ];
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------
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

function deptBuild(map, out) {
  const rateIn = (v) => el('input', { type: 'number', min: '0', max: '100', step: '0.01', inputmode: 'decimal', value: v == null ? '' : String(v) });
  // stored ones keep their id; added ones get theirs at save time
  const rows = departmentsOf(map).map((it) => ({
    id: it.id,
    labelIn: el('input', { type: 'text', maxlength: '60', value: it.label || '' }),
    rateIns: DEPT_RATES.map(([k]) => rateIn((it.rates || {})[k])),
  }));
  const list = el('div', { class: 'st-depts' });
  const paintRow = (r) => el('div', { class: 'st-dept' },
    el('label', { class: 'st-field wide' }, 'Label', r.labelIn),
    DEPT_RATES.map(([, text], i) => el('label', { class: 'st-field' }, text, r.rateIns[i])));
  rows.forEach((r) => list.append(paintRow(r)));
  const add = el('button', { class: 'btn quiet', type: 'button' }, 'Add department');
  add.addEventListener('click', () => {
    const r = { id: null, labelIn: el('input', { type: 'text', maxlength: '60', value: '' }), rateIns: DEPT_RATES.map(() => rateIn('')) };
    rows.push(r);
    list.append(paintRow(r));
    r.labelIn.focus();
  });
  const save = el('button', { class: 'btn btn-primary', type: 'button' }, 'Save');
  save.addEventListener('click', () => {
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
    openOut(out, {
      ask: 'Save the departments?', confirm: 'Save',
      will: ['These rates only apply to reps who finish setup from now on.', 'No existing rep’s rates or deals change.'],
      run: async () => { await adminApi('set_client_config', { key: 'departments', value: { items } }); return 'Saved the departments.'; },
      after: loadClient,
    });
  });
  return [list, el('div', { class: 'st-btns' }, add, save)];
}

// ---------------------------------------------------------------------------
// Admins
// ---------------------------------------------------------------------------
const reloadRoster = () => { C.users = null; ensureUsers().catch(() => {}); };

function adminsBuild(admins, out) {
  const rows = admins.map((a) => {
    const self = a.user_id === state.sessionUserId;
    const who = a.email || a.user_id;
    const remove = el('button', { class: 'btn quiet', type: 'button', disabled: self, title: self ? 'You cannot remove your own access. Another admin must.' : null }, 'Remove');
    remove.addEventListener('click', () => openOut(out, {
      ask: 'Remove admin access for ' + who + '?', confirm: 'Remove admin', danger: true,
      will: ['They lose access to this panel at once.', 'Their app account is not touched.'],
      run: async () => { await adminApi('remove_admin', { user_id: a.user_id }); return 'Removed ' + who + ' as an admin.'; },
      after: () => { loadAdmins(); reloadRoster(); },
    }));
    return el('div', { class: 'st-person' },
      el('span', { class: 'st-av', text: initialsOf(who) }),
      el('div', { class: 'st-tx' },
        el('div', { class: 'st-t' }, who, self ? el('span', { class: 'st-you', text: 'You' }) : null),
        el('div', { class: 'st-s' }, 'Added ', relTimeEl(a.created_at), a.note ? '. ' + a.note : '')),
      remove);
  });
  const email = el('input', { type: 'email', placeholder: 'rep@example.com', autocomplete: 'off', 'aria-label': 'Email of the new admin' });
  const result = el('span', { class: 'st-saysp' });
  const add = el('button', { class: 'btn btn-primary', type: 'button' }, 'Add admin');
  add.addEventListener('click', () => {
    const who = email.value.trim();
    if (!who) { result.replaceChildren(say('bad', 'Enter the email of an existing app account.')); return; }
    result.replaceChildren();
    openOut(out, {
      ask: 'Give admin access to ' + who + '?', confirm: 'Give admin access', danger: true,
      will: ['An admin can read and change every rep’s deals and personal data, delete accounts, turn scanning off, and add or remove other admins.', 'Only give it to someone you trust with all of that.'],
      run: async () => { await adminApi('add_admin', { email: who }); return who + ' is now an admin.'; },
      errorWords: (e) => ({ user_not_found: 'No app account has that email. They need to sign up in the app first.', already_admin: 'That account is already an admin.' }[e.code] || null),
      after: () => { email.value = ''; loadAdmins(); reloadRoster(); },
    });
  });
  return [el('div', { class: 'st-people' }, rows), el('div', { class: 'st-inline add' }, email, add), result];
}

// ===========================================================================
// Registration
// ===========================================================================
function viewSettings() {
  slots.clear();
  leadEl = el('p', { class: 'st-lead' });
  const page = el('div', { class: 'st-page' },
    el('div', { class: 'st-head' }, el('h1', { text: 'Settings' })),
    leadEl,
    el('div', { class: 'st-cols' },
      el('div', { class: 'st-col' },
        card('scan', 'Scanning and limits', null, 'config', scanBuild),
        card('wall', 'Update wall', 'A safety tool, apart from messages. It stops old builds from running.', 'client', wallBuild)),
      el('div', { class: 'st-col' },
        card('dept', 'Departments', 'The departments a rep can pick in setup, and the rates each one starts with.', 'client', deptBuild),
        card('admins', 'Admins', 'Who can sign in to this panel. An admin can read and change every rep’s data and every setting here.', 'admins', adminsBuild))));
  paintLead();
  return page;
}

window.DT.screens.settings = {
  nav: 'settings',
  view: viewSettings,
  // Every visit reads the switches again: a stale kill switch is worse than a spinner.
  onRoute() {
    Object.keys(said).forEach((k) => delete said[k]);
    loadConfig();
    loadClient();
    loadAdmins();
  },
};
})();

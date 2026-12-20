/* Deal Tracker Admin v3, Tools: the data checks, storage, table sizes, Import
   and the full log of an admin's changes. Registers 'tools' and 'log' in
   DT.screens (core.js); Import is import.js. Every read has its own loading and
   failed state; a change opens out in place (DT.openOut, settings.js), asks once
   and says what happened. Loaded after settings.js. */
(() => {
'use strict';
const {
  state, adminApi, el, intFmt, money, fmtBytes, fmtISODate, relTimeEl, humanize,
  nav, render, openLightbox, buildTable, skeletonRows, emptyState, ensureUsers, openOut,
} = window.DT;
const C = state.cache;

const TABS = [['integrity', 'Data checks'], ['storage', 'Storage'], ['data', 'Table sizes'], ['import', 'Import'], ['log', 'Log']];
const ABOUT = {
  integrity: 'Read-only checks over every deal in the database, from the app’s business rules. Nothing is changed. Each finding is something to look at, and some, like the chargeback list, are expected data and not errors.',
  storage: 'What the stored scan photos add up to, rep by rep, and which photos no longer belong to any deal. Those are usually scans whose batch was never confirmed. The bar is the 1 GB storage allowance.',
  data: 'Database table sizes, and pruning for the audit history. Scan history is the billing record and is never pruned.',
  import: 'Bring a rep’s Westgate history into their book. A runner does the work. You answer its questions and approve before anything is written.',
  log: 'Every change an admin has made through this panel, newest first. Each deal’s own history holds the values.',
};
const GB = 1024 * 1024 * 1024;
const notes = {}; // the line a finished change leaves above its card: { storage, prune }

// Draws again while Tools or the log (or a deal opened over them) is on screen.
function rerender() {
  if (state.view !== 'panel') return;
  const r = state.route;
  const active = r.name === 'deal' ? (state.baseRoute ? state.baseRoute.name : '') : r.name;
  if (active === 'tools' || active === 'log' || r.name === 'deal') render();
}

// A failure in the panel's own words: the network line as it is, never the server's text.
const plain = (e, own) => (e.code === 'network' ? e.message : own);

// ---------------------------------------------------------------------------
// Reads and runs. The cache keys are core.js's, so signing out clears them.
// A read with no answer yet is null with no error; a failed one has its error line.
// ---------------------------------------------------------------------------
async function loadTables(force) {
  if (C.tables && !force) return;
  C.tablesErr = '';
  if (force) C.tables = null;
  rerender();
  try {
    C.tables = (await adminApi('admin_stats_tables')).tables || [];
  } catch (e) {
    if (e.handled) return;
    C.tablesErr = plain(e, 'Could not load the table sizes.');
  }
  rerender();
}

async function loadLog(more) {
  C.logErr = '';
  const prev = more && C.log ? C.log : null;
  if (!more) { C.log = null; rerender(); }
  const params = { limit: 100 };
  if (prev && prev.nextBefore) params.before = prev.nextBefore;
  try {
    const resp = await adminApi('list_admin_actions', params);
    const rows = (resp && resp.actions) || [];
    // the names of reps and the titles of messages, so each change reads as a sentence; if either fails the sentence says "a rep" or "a message"
    await ensureUsers().catch(() => {});
    const titles = prev ? prev.titles : await adminApi('messages_list').then((r) => new Map((r.messages || []).map((m) => [String(m.id), m.title])), () => new Map());
    C.log = { rows: prev ? prev.rows.concat(rows) : rows, titles, nextBefore: (resp && resp.next_before) || null };
  } catch (e) {
    if (e.handled) return;
    C.logErr = plain(e, 'Could not load the log.');
  }
  rerender();
}

async function runIntegrity() {
  C.integrityRunning = true;
  C.integrityErr = '';
  rerender();
  try {
    await ensureUsers();
    C.integrity = await adminApi('integrity_check', {});
  } catch (e) {
    if (!e.handled) C.integrityErr = plain(e, 'The checks could not run. Nothing changed.');
  }
  C.integrityRunning = false;
  rerender();
}

async function runStorage() {
  C.storageRunning = true;
  C.storageErr = '';
  rerender();
  try {
    C.storage = await adminApi('storage_report');
    C.storage._selected = new Set();
  } catch (e) {
    if (!e.handled) C.storageErr = plain(e, 'The report could not run. Nothing changed.');
  }
  C.storageRunning = false;
  rerender();
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
const TAGS = { error: ['Fix', 'bad'], warn: ['Look at', 'warn'] };
const tag = (sev) => { const [word, tone] = TAGS[sev] || ['For reference', 'gray']; return el('span', { class: 'tw-tag ' + tone, text: word }); };
const repName = (u) => [u.first_name, u.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ') || u.email || u.user_id;
const retryBtn = (text, work) => el('button', { class: 'tw-retry', type: 'button', onclick: work }, text);
const failedCard = (line, work) => el('section', { class: 'tw-card' }, el('p', { class: 'tw-state' }, line + ' ', retryBtn('Try again', work)));
const loadingCard = (rows, h) => el('section', { class: 'tw-card' }, skeletonRows(rows, h));
const card = (title, ...kids) => el('section', { class: 'tw-card' }, title ? el('h3', { text: title }) : null, ...kids);
const note = (text) => (text ? el('p', { class: 'tw-note', role: 'status', text }) : null);
const run = (label, work, busy, busyLabel) => el('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: work }, busy ? busyLabel : label);

// ---------------------------------------------------------------------------
// Data checks
// ---------------------------------------------------------------------------
function integrityTab() {
  const parts = [el('div', { class: 'tw-bar' }, run('Run all checks', runIntegrity, C.integrityRunning, 'Running…'),
    C.integrity ? el('span', { class: 'tw-s', text: intFmt(C.integrity.total_deals) + ' deals examined' }) : null)];
  if (C.integrityRunning) return parts.concat(loadingCard(5, 26));
  if (C.integrityErr) parts.push(failedCard(C.integrityErr, runIntegrity));
  else if (!C.integrity) parts.push(card(null, el('p', { class: 'tw-state', text: 'Not run yet. Run all checks to examine every deal. It takes a few seconds.' })));
  else parts.push(integrityChecks(C.integrity));
  return parts;
}

// The checks, one card each. Findings are grouped by rep.
function integrityChecks(resp) {
  const nameById = new Map((C.users || []).map((u) => [u.user_id, repName(u)]));
  const root = el('div', { class: 'tw-checks' });
  for (const check of (resp.checks || [])) {
    const clean = check.count === 0;
    const unit = check.id === 'duplicate_accounts' ? 'accounts' : 'deals';
    const head = el('button', { class: 'check-head tw-ch', type: 'button' },
      el('span', { class: 'tw-ch1' }, clean ? null : tag(check.severity), el('span', { class: 'strong', text: check.title })),
      el('span', { class: 'tw-ch2' }, el('span', { class: 'muted', text: clean ? 'None found' : intFmt(check.count) + ' ' + unit }), clean ? null : el('span', { class: 'tw-show', text: 'Show' })));
    const body = el('div', { class: 'check-body hidden' });
    body.append(el('p', { class: 'check-plain', text: check.plain_english }));
    const rows = Array.isArray(check.rows) ? check.rows : [];
    if (rows.length) {
      // columns are the union of the rows' keys minus the ids, in the order first seen
      const cols = [];
      for (const r of rows) for (const k of Object.keys(r)) {
        if (k === 'id' || k === 'user_id') continue;
        if (!cols.includes(k)) cols.push(k);
      }
      const grouped = [...rows.reduce((m, r) => { const k = r.user_id || ''; (m.get(k) || m.set(k, []).get(k)).push(r); return m; }, new Map())];
      for (const [uid, groupRows] of grouped) {
        body.append(el('p', { class: 'small strong', style: 'margin:10px 0 6px', text: nameById.get(uid) || 'A rep' }));
        body.append(buildTable(
          cols.map((c) => ({ label: humanize(c), cls: typeof groupRows[0][c] === 'number' ? 'num' : null })),
          groupRows.map((r) => ({
            rowClass: 'clickable',
            onclick: () => nav('deal/' + r.id),
            cells: cols.map((c) => {
              const v = r[c];
              if (v === null || v === undefined) return '';
              if (typeof v === 'boolean') return v ? 'Yes' : 'No';
              if (/amount|volume|price|expected/.test(c)) return money(v);
              if (/date/.test(c)) return fmtISODate(v);
              return String(v);
            }),
          }))));
      }
      if (check.count > rows.length && check.id !== 'source_distribution') {
        body.append(el('p', { class: 'muted small', style: 'margin-top:6px', text: 'Showing the first ' + rows.length + ' of ' + intFmt(check.count) + '.' }));
      }
    } else if (!clean && check.id !== 'source_distribution') {
      body.append(el('p', { class: 'muted small', text: 'No row detail came back.' }));
    }
    head.addEventListener('click', () => body.classList.toggle('hidden'));
    root.append(el('div', { class: 'check-card' + (clean ? ' tw-clean' : '') }, head, body));
  }
  return root;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------
function storageTab() {
  const parts = [el('div', { class: 'tw-bar' }, run('Run storage report', runStorage, C.storageRunning, 'Counting photos…'))];
  if (C.storageRunning) return parts.concat(loadingCard(5, 24));
  if (C.storageErr) return parts.concat(failedCard(C.storageErr, runStorage));
  if (!C.storage) return parts.concat(card(null, el('p', { class: 'tw-state', text: 'Not run yet. Run the storage report to count the stored photos. It takes a few seconds.' })));
  const s = C.storage;
  const used = s.bucket.total_bytes / GB;

  parts.push(card('Stored photos',
    el('div', { class: 'tw-fig' }, el('b', { text: fmtBytes(s.bucket.total_bytes) }), el('small', { text: 'in ' + intFmt(s.bucket.object_count) + (s.bucket.object_count === 1 ? ' photo' : ' photos') })),
    el('div', { class: 'progress' + (used >= 0.8 ? ' warn' : '') }, el('span', { style: 'width:' + Math.min(100, used * 100).toFixed(2) + '%' })),
    el('p', { class: 'tw-s', text: (used * 100).toFixed(1) + '% of the 1 GB storage allowance' })));

  const nameById = new Map((C.users || []).map((u) => [u.user_id, repName(u)]));
  const perUser = card('Per rep', el('p', { class: 'tw-s', text: 'Each rep’s share of the stored photos, against the same 1 GB allowance.' }));
  for (const u of (s.per_user || [])) {
    perUser.append(el('div', { class: 'user-bar-row' },
      el('span', { text: nameById.get(u.user_id) || u.email || u.user_id, style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }),
      el('div', { class: 'progress' }, el('span', { style: 'width:' + Math.min(100, (u.total_bytes / GB) * 100).toFixed(2) + '%' })),
      el('span', { class: 'tw-s', text: fmtBytes(u.total_bytes) + ', ' + intFmt(u.object_count) + (u.object_count === 1 ? ' photo' : ' photos') })));
  }
  if (!(s.per_user || []).length) perUser.append(emptyState('No photos stored', 'Nothing has been uploaded yet.'));
  parts.push(perUser);

  const orphans = s.orphans || [];
  const selected = s._selected || (s._selected = new Set());
  const slot = el('div', { class: 'tw-slot' });
  const oCard = card('Photos with no deal (' + intFmt(orphans.length) + ')',
    el('p', { class: 'tw-s', text: 'Photos that no live deal points at and no restorable deleted deal claims. A very recent one can be a scan in progress right now, so leave anything newer than a day alone.' }),
    note(notes.storage));
  if (typeof s.protected_restorable === 'number' && s.protected_restorable > 0) {
    oCard.append(el('p', { class: 'tw-s', text: intFmt(s.protected_restorable) + ' more ' + (s.protected_restorable === 1 ? 'photo is' : 'photos are') + ' protected and not listed. They belong to restorable deleted deals and stay until that deletion history is pruned.' }));
  }
  if (!orphans.length) {
    oCard.append(emptyState('Nothing to clear', 'Every stored photo belongs to a live deal.'));
  } else {
    const del = el('button', { class: 'btn btn-danger-outline', type: 'button', disabled: selected.size === 0 }, 'Delete selected (' + selected.size + ')');
    const syncDel = () => { del.disabled = selected.size === 0; del.textContent = 'Delete selected (' + selected.size + ')'; };
    oCard.append(el('div', { class: 'tw-photos' }, orphans.map((o) => {
      const cb = el('input', { type: 'checkbox', 'aria-label': 'Select this photo' });
      cb.checked = selected.has(o.path);
      cb.addEventListener('change', () => { if (cb.checked) selected.add(o.path); else selected.delete(o.path); syncDel(); });
      const none = () => el('span', { class: 'tw-nopic', text: 'No preview' });
      let pic = none();
      if (o.signed_url) {
        pic = el('img', { class: 'orphan-thumb', src: o.signed_url, alt: '', title: 'Click to view', style: 'cursor:zoom-in' });
        pic.addEventListener('click', () => openLightbox(o.signed_url));
        pic.addEventListener('error', () => pic.replaceWith(none()));
      }
      const fresh = o.created_at && (Date.now() - Date.parse(o.created_at)) < 24 * 3600 * 1000;
      return el('div', { class: 'tw-photo' }, cb, pic,
        el('div', { class: 'tw-pt' },
          el('div', { class: 'strong', text: nameById.get(o.owner_folder) || o.email || o.owner_folder }),
          el('div', { class: 'tw-s' }, fmtBytes(o.size) + ', ', relTimeEl(o.created_at), fresh ? el('span', { class: 'tw-recent', text: 'recent' }) : null)));
    })));
    del.addEventListener('click', () => {
      const paths = [...selected].slice(0, 100);
      openOut(slot, {
        ask: 'Delete ' + paths.length + (paths.length === 1 ? ' photo' : ' photos') + ' with no deal?', confirm: 'Delete photos', danger: true, typed: 'DELETE',
        will: ['Permanently removes these photos from storage. They belong to no live deal. Photos of restorable deleted deals are protected until their history is pruned.',
          'If one is a scan happening right now (uploaded within the last day and marked recent), that rep loses the photo on the deal they are about to save.',
          'The server checks every path again and refuses anything a live deal or a restorable deletion still claims. This cannot be undone.'],
        run: async () => {
          const resp = await adminApi('delete_orphans', { paths, confirm: 'DELETE' });
          const skipped = (resp.skipped || []).length;
          notes.storage = 'Deleted ' + intFmt(resp.deleted) + (resp.deleted === 1 ? ' photo' : ' photos') + (skipped ? '. ' + skipped + ' skipped because they are in use now' : '') + '.';
          return notes.storage;
        },
        after: runStorage,
      });
    });
    oCard.append(el('div', { class: 'tw-btns' }, del), slot);
  }
  parts.push(oCard);
  return parts;
}

// ---------------------------------------------------------------------------
// Table sizes
// ---------------------------------------------------------------------------
function dataTab() {
  if (C.tablesErr && !C.tables) return [failedCard(C.tablesErr, () => loadTables(true))];
  if (C.tables === null) return [loadingCard(6, 18)];
  const parts = [el('div', { class: 'tw-bar' }, el('button', { class: 'btn quiet', type: 'button', onclick: () => loadTables(true) }, 'Refresh'))];
  if (C.tablesErr) parts.push(failedCard(C.tablesErr, () => loadTables(true)));
  parts.push(card('Table sizes',
    el('p', { class: 'tw-s', text: 'Row counts and on-disk size, with indexes, for every app table.' }),
    buildTable([{ label: 'Table' }, { label: 'Rows', cls: 'num' }, { label: 'On disk', cls: 'num' }],
      C.tables.map((t) => ({ cells: [el('span', { class: 'mono-sm', text: t.table_name }), intFmt(t.row_count), fmtBytes(t.total_bytes)] })), { noCollapse: true })));

  const slot = el('div', { class: 'tw-slot' });
  const months = el('input', { type: 'number', min: '3', step: '1', value: '12', inputmode: 'numeric', 'aria-label': 'Months' });
  const go = el('button', { class: 'btn btn-danger-outline', type: 'button' }, 'Prune');
  const bad = el('p', { class: 'tw-bad', role: 'status' });
  go.addEventListener('click', () => {
    const m = Number(months.value);
    bad.textContent = '';
    if (!Number.isInteger(m) || m < 3) { bad.textContent = 'Months must be a whole number of at least 3.'; return; }
    openOut(slot, {
      ask: 'Prune audit history older than ' + m + ' months?', confirm: 'Prune rows', danger: true, typed: 'PRUNE',
      will: ['Permanently deletes every audit history row older than ' + m + ' months. This cannot be undone.',
        'Restore snapshots older than the cutoff are destroyed with it. Deals deleted before the cutoff can never be restored again, and their photos become photos with no deal.'],
      run: async () => {
        const resp = await adminApi('prune_table', { table: 'audit_log', older_than_months: m, confirm: 'PRUNE' });
        notes.prune = 'Pruned ' + intFmt(resp.deleted) + (resp.deleted === 1 ? ' row' : ' rows') + ' from the audit history.';
        return notes.prune;
      },
      after: () => loadTables(true),
    });
  });
  parts.push(card('Prune history',
    el('p', { class: 'tw-s', text: 'Deletes audit history older than the cutoff, and the cutoff cannot be under 3 months. Pruning destroys the restore snapshots for deals deleted before the cutoff, and those deals become permanently unrestorable.' }),
    note(notes.prune),
    el('div', { class: 'tw-inline' }, 'Older than', months, 'months', go), bad, slot));
  return parts;
}

// ---------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------
// "today at 9:40 pm", "yesterday at 9:40 pm", "Dec 8 at 9:40 pm": his day, Eastern time.
const ET = window.DT.ET;
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ET });
function whenWords(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.round((Date.parse(etDay(new Date().toISOString())) - Date.parse(etDay(iso))) / 86400000);
  const day = days === 0 ? 'today' : days === 1 ? 'yesterday' : d.toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' }).replace(' AM', ' am').replace(' PM', ' pm');
  return day + ' at ' + time;
}

function logTab() {
  if (C.logErr && !C.log) return [failedCard(C.logErr, () => loadLog(false))];
  if (C.log === null) return [loadingCard(8, 20)];
  const parts = [el('div', { class: 'tw-bar' }, el('button', { class: 'btn quiet', type: 'button', onclick: () => loadLog(false) }, 'Refresh'))];
  if (C.logErr) parts.push(failedCard(C.logErr, () => loadLog(true)));
  const rows = C.log.rows.filter((a) => !window.DT.changeSteps.has(a.action));
  if (!rows.length) return parts.concat(emptyState('No changes yet', 'Every change made through this panel lands here, with who made it and when.'));
  const names = new Map((C.users || []).map((u) => [u.user_id, repName(u)]));
  const titles = C.log.titles || new Map();
  parts.push(el('section', { class: 'tw-card tw-log' }, rows.map((a) => {
    const who = names.get(a.admin_user_id) || a.admin_email || 'An admin';
    const kids = [el('div', { class: 'tw-lt', text: window.DT.changeSentence(a, names, titles) }),
      el('div', { class: 'tw-s', text: who + (a.admin_deleted ? ' (account deleted)' : '') + ', ' + whenWords(a.created_at) })];
    return a.target_user_id ? el('a', { class: 'tw-lrow', href: '#/user/' + a.target_user_id + '/overview' }, ...kids) : el('div', { class: 'tw-lrow' }, ...kids);
  })));
  if (C.log.nextBefore) parts.push(el('div', { class: 'tw-bar' }, el('button', { class: 'btn quiet', type: 'button', onclick: () => loadLog(true) }, 'Load older')));
  return parts;
}

// ===========================================================================
// Registration
// ===========================================================================
const tabOf = (base) => (base.name === 'log' ? 'log' : TABS.some(([id]) => id === base.args[0]) ? base.args[0] : state.toolsTab);

function viewTools() {
  // a deal opened over Tools leaves the tools route underneath
  const base = state.route.name === 'deal' ? (state.baseRoute || state.route) : state.route;
  const tab = tabOf(base);
  const chips = el('div', { class: 'tw-chips', role: 'tablist' }, TABS.map(([id, label]) =>
    el('button', { class: 'tw-chip' + (tab === id ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(tab === id), onclick: () => nav(id === 'log' ? 'log' : 'tools/' + id) }, label)));
  const page = el('div', { class: 'tw-page' }, el('div', { class: 'tw-head' }, el('h1', { text: 'Tools' })), chips);
  // the chosen tab scrolls into view when the row is wider than the phone
  requestAnimationFrame(() => {
    const on = chips.querySelector('.on');
    if (on) chips.scrollLeft = Math.max(0, on.offsetLeft - (chips.clientWidth - on.offsetWidth) / 2);
  });
  if (ABOUT[tab]) page.append(el('p', { class: 'tw-about', text: ABOUT[tab] }));
  const body = { integrity: integrityTab, storage: storageTab, data: dataTab, log: logTab, import: () => [window.DT.toolsImport.view(base)] }[tab];
  page.append(el('div', { class: 'tw-body' }, ...body()));
  return page;
}

const leave = () => window.DT.toolsImport.leave();

function onTools(route) {
  const tab = tabOf(route);
  if (route.name === 'tools') state.toolsTab = tab;
  if (tab === 'data') loadTables(false);
  if (tab === 'log' && C.log === null) loadLog(false);
  // tools/import is the list and the start form (15 s list poll); tools/import/<job> is one job (5 s poll while live).
  if (tab === 'import') window.DT.toolsImport.onRoute(route.args[1] || null); else leave();
}

window.DT.screens.tools = { nav: 'tools', view: viewTools, onRoute: onTools, leave };
window.DT.screens.log = { nav: 'tools', view: viewTools, onRoute: onTools, leave };
})();

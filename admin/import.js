/* Deal Tracker Admin v3, Tools > Import: the SPEC 3.11b import as a background
   job (list and start, one job's questions, review and result). Moved from
   views.js unchanged in what it does; tools.js draws the Tools page around it.
   Loaded after core.js; reaches the backend only through DT.adminApi. */
(() => {
'use strict';
const {
  state, adminApi, el, setMsg, toast,
  intFmt, money, fmtBytes, fmtISODate, fmtDateTime, relTime, relTimeEl, humanize, truncate,
  confirmModal, buildTable, skeletonRows, emptyState,
  nav, render, ensureUsers,
} = window.DT;
const C = state.cache;

// A failure in the panel's own words: the network line as it is, never the server's text.
const plain = (e, own) => (e && e.code === 'network' ? e.message : own);

// Draws again while Tools (or a deal opened over it) is on screen.
function rerender() {
  if (state.view !== 'panel') return;
  const r = state.route;
  const active = r.name === 'deal' ? (state.baseRoute ? state.baseRoute.name : '') : r.name;
  if (active === 'tools' || r.name === 'deal') render();
}

function severityBadge(sev) {
  const cls = sev === 'error' ? 'badge-danger' : sev === 'warn' ? 'badge-warning' : 'badge-neutral';
  return el('span', { class: 'badge ' + cls, text: sev });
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
  return el('span', { class: 'badge ' + cls, text: IMPORT_STATUS_WORDS[status] || humanize(status || '') });
}

function importBasename(p) { return p ? String(p).split('/').pop() : ''; }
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
  rerender();
  try {
    const resp = await adminApi('list_import_jobs', { limit: 50 });
    IMP.jobs = (resp && resp.jobs) || [];
    IMP.jobsSig = importJobsSig(IMP.jobs);
  } catch (e) {
    if (e.handled) return;
    IMP.jobs = IMP.jobs || [];
    IMP.jobsErr = plain(e, 'Could not load the imports. Try again.');
  }
  rerender();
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
    if (sig !== IMP.jobsSig) { IMP.jobs = jobs; IMP.jobsSig = sig; IMP.jobsErr = ''; rerender(); }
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
    d.err = plain(e, 'Could not load this import. Try again.');
  } finally {
    if (IMP.detail === d) d.busy = false;
  }
  rerender();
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
      rerender();
    } else {
      importPaintHealth(d); // "last seen" keeps counting even when nothing else moved
    }
    if (IMPORT_TERMINAL_STATUSES.includes(resp.job.status)) importStopDetailPoll();
  } catch (e) {
    if (IMP.detail !== d) return;
    if (e.handled) { importStopDetailPoll(); return; }
    d.err = plain(e, 'Could not refresh this import. Try again.');
    importPaintHealth(d);
  } finally {
    if (IMP.detail === d) d.busy = false;
  }
}

function importOnRoute(jobId) {
  if (C.users === null && !IMP.usersErr) {
    ensureUsers().then(() => rerender()).catch((e) => { if (!e.handled) { IMP.usersErr = plain(e, 'Could not load the reps. Try again.'); rerender(); } });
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
      if (xhr.status >= 200 && xhr.status < 300) resolve(); else reject(new Error('Upload failed.'));
    });
    xhr.addEventListener('error', () => reject(new Error('Upload failed.')));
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
  const target = window.DT.accountById(c.targetId);
  if (!target) { c.err = 'Choose the rep first.'; rerender(); return; }
  if (!c.history) { c.err = 'Choose the sales report PDF. It is required.'; rerender(); return; }
  for (const f of [c.history, c.commission]) {
    if (f && !/\.pdf$/i.test(f.name)) { c.err = 'Only PDF files are accepted: “' + f.name + '” does not end in .pdf.'; rerender(); return; }
  }
  if (c.commission && c.commission.name === c.history.name && c.commission.size === c.history.size) {
    c.err = 'The commission report must be a different file from the sales report.';
    rerender();
    return;
  }
  const targeted = importParseAccounts(c.accounts);
  if (targeted.bad.length) { c.err = 'Account numbers are 6 to 14 digits each. Not accepted: ' + targeted.bad.slice(0, 5).join(', ') + (targeted.bad.length > 5 ? '…' : ''); rerender(); return; }
  c.busy = true;
  c.uploads = {
    history: { pct: 0, status: 'Waiting', el: null },
    commission: c.commission ? { pct: 0, status: 'Waiting', el: null } : null,
  };
  rerender();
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
    toast('ok', 'Import started for ' + importRepName(target.is_demo ? window.DT.DEMO_NAME : target.email) + '. It gets going within about 20 seconds.');
    IMP.create = importFreshCreate();
    IMP.jobs = null;
    if (job && job.id) nav('tools/import/' + job.id); else nav('tools/import');
  } catch (e) {
    c.busy = false;
    c.uploads = null;
    if (e.handled) return;
    if (e.code === 'job_active') {
      c.err = 'Another import for this rep is still running. Wait for it to finish.';
      try { await loadImportJobs(true); } catch (e2) { /* the list refresh is best-effort */ }
      const active = importFindActiveJob(c.targetId);
      c.errJobId = active ? active.id : null;
    } else if (e.code === 'missing_upload') {
      c.err = 'The upload did not land. Choose the file again and retry.';
    } else if (e.code === 'user_not_found') {
      c.err = 'That user no longer exists. Refresh the roster and choose again.';
    } else {
      c.err = plain(e, 'Nothing was started. Try again.');
    }
    rerender();
  }
}

// ---- list + create view -----------------------------------------------------
function toolsImport() {
  const root = el('div', {});
  root.append(importCreateCard());
  root.append(importJobsCard());
  return root;
}

function importCreateCard() {
  const c = IMP.create;
  const card = el('div', { class: 'card' },
    el('div', { class: 'card-title' }, el('h2', { text: 'New import' })));

  card.append(el('div', { class: 'callout callout-info', style: 'margin-bottom:14px' },
    el('div', { class: 'callout-body imp-intro' },
      el('strong', { text: 'What an import does' }),
      'It reads the rep’s Westgate sales report, looks each deal up on the dashboard, sorts every deal (new or upgrade, financed or paid in full, earned, pending or cancelled), prices the commission, and builds a report for you. Nothing is written until you approve that report. Until then the import can be stopped at any time.',
      el('ol', {},
        el('li', {}, el('b', { text: 'Sales report PDF (required): ' }), 'the rep’s all-deals export from the Westgate dashboard.'),
        el('li', {}, el('b', { text: 'Commission report PDF (optional): ' }), 'the rep’s paid-commission report. With it, every deal Westgate paid on carries the paid amount instead of an estimate.')))));

  // -- target user --
  const sel = el('select', { disabled: c.busy || C.users === null, style: 'min-width:260px;max-width:100%' });
  sel.append(el('option', { value: '', text: C.users === null ? (IMP.usersErr ? 'Roster failed to load' : 'Loading users…') : 'Choose the rep' }));
  const roster = (C.users || []).slice().sort((a, b) => (a.email || '').localeCompare(b.email || '')).concat(C.demoUser || []);
  for (const u of roster) {
    sel.append(el('option', { value: u.user_id, text: (u.is_demo ? window.DT.DEMO_NAME : u.email || u.user_id) + ' · ' + intFmt(u.deal_count) + ' deals' + (u.banned ? ' · banned' : '') }));
  }
  sel.value = c.targetId;
  if (sel.value !== c.targetId) { c.targetId = ''; sel.value = ''; }
  sel.addEventListener('change', () => { c.targetId = sel.value; c.err = ''; c.errJobId = null; });
  card.append(el('div', { class: 'field', style: 'margin-bottom:12px' },
    el('span', {}, el('span', { class: 'strong', text: 'Rep' }), el('span', { class: 'tw-hint', text: 'Whose book the deals go into after approval. One import at a time per rep.' })),
    sel,
    IMP.usersErr ? el('span', { class: 'msg msg-err', text: IMP.usersErr }) : null));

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
      rerender();
    });
    const choose = el('button', { class: 'btn btn-small', disabled: c.busy, onclick: () => input.click() }, file ? 'Change file' : 'Choose PDF');
    const clear = file ? el('button', { class: 'btn btn-ghost btn-small', disabled: c.busy, onclick: () => { c[kind] = null; rerender(); } }, 'Remove') : null;
    const row = el('div', { class: 'upload-row' },
      el('div', { class: 'upload-name' },
        el('span', { class: 'strong', text: label }), el('span', { class: 'tw-hint', text: tipText }),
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
    el('span', {}, el('span', { class: 'strong', text: 'Only these accounts (optional)' }), el('span', { class: 'tw-hint', text: 'Leave empty to import everything in the sales report. List account numbers to import only those: the case for deals Westgate paid on that the sales report does not list. The sales report is still required; a listed account it does not carry is taken from the dashboard alone.' })),
    acctIn));

  // -- ask everything again (B2 item 3) --
  const again = el('input', { type: 'checkbox', disabled: c.busy });
  again.checked = !!c.ignorePrior;
  again.addEventListener('change', () => { c.ignorePrior = again.checked; });
  card.append(el('label', { class: 'field', style: 'flex-direction:row;align-items:center;gap:8px;margin:0 0 12px' }, again,
    el('span', {}, el('span', { class: 'strong', text: 'Ask me everything again' }), el('span', { class: 'tw-hint', text: 'Normally an answer you gave on an earlier import of this rep (a market, a status, a deal) is reused without asking. Tick this to be asked everything again.' }))));

  // -- submit + inline errors --
  const go = el('button', { class: 'btn btn-primary', disabled: c.busy || !c.history || !c.targetId }, c.busy ? 'Uploading…' : 'Upload and start the import');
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
      el('span', { class: 'grow' }),
      el('button', { class: 'btn btn-small', onclick: () => loadImportJobs(true) }, 'Refresh')),
    el('p', { class: 'tw-hint', text: 'Every import, newest first. Amber means it is waiting on you. Open one to see it.' }));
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
            el('span', { class: 'cell-sub', text: 'by ' + (j.created_by_email || '') })),
          relTimeEl(j.created_at),
          j.open_question_count > 0
            ? el('span', { class: 'badge badge-warning', text: intFmt(j.open_question_count) + ' waiting' })
            : el('span', { class: 'muted', text: '' }),
          el('span', { class: 'params-cell', text: truncate(p.line || '', 110), title: p.line || null }),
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
  if (email === window.DT.DEMO_NAME) return email;
  const local = String(email || '').split('@')[0];
  const first = local.split(/[._\-+]/).filter(Boolean)[0] || local;
  const word = first.replace(/[^A-Za-z]/g, '');
  // A name has at least three letters and a vowel; anything else (initials, handles) falls back to the email.
  if (!word || word.length < 3 || !/[aeiouy]/i.test(word)) return email ? String(email) : 'the rep';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

// A dollar amount inside a sentence: words when the server sent none, never a gap.
const amt = (v) => money(v) || 'an unknown amount';

function importHealth(job) {
  if (IMPORT_TERMINAL_STATUSES.includes(job.status)) {
    return { cls: 'muted small', text: job.updated_at ? 'Finished ' + relTime(job.updated_at) : 'Finished' };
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
    track.append(el('span', { class: 'phase-chip current', text: cur ? (IMPORT_PHASE_WORDS[cur] || humanize(cur)) : (job.status === 'queued' ? 'Queued' : '') }));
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
    el('button', { class: 'btn btn-small', onclick: () => nav('tools/import') }, 'All imports'),
    el('button', { class: 'btn btn-small', disabled: !d || d.busy, onclick: importRefreshDetail }, 'Refresh')));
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
      el('div', { class: 'agg-item' }, el('dt', { text: 'By' }), el('dd', { text: job.created_by_email || '' })),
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
      el('a', { class: 'btn btn-small', href: url, target: '_blank', rel: 'noopener' }, 'Full report (text file)'),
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
    if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (Array.isArray(v)) return v.length ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : '';
    if (typeof v === 'object') return truncate(JSON.stringify(v), 120);
    if (typeof v === 'number' && /volume|price|amount|commission|total|paid|sum/.test(c.key)) return money(v);
    if (/date/.test(c.key) && typeof v === 'string') return fmtISODate(v);
    return String(v);
  };
  return buildTable(cols.map((c) => ({ label: c.label, cls: c.cls || null })),
    rows.map((r) => ({ cells: cols.map((c) => fmt(c, r[c.key], r)) })));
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
    toast('err', 'Could not copy.');
  }
}

const importPct = (r) => (r == null ? '' : Number(r) + '%');
const importTypeWord = (t) => (t === 'new' || t === 'N' ? 'new sale' : t === 'upgrade' || t === 'U' ? 'upgrade' : t ? String(t) : '');

// What Westgate did about a deal's commission, in words. paid = {state, amount, rate}.
function importPaidWords(paid) {
  if (!paid || !paid.state) return '';
  const at = paid.rate != null ? ' at ' + importPct(paid.rate) : '';
  switch (paid.state) {
    case 'paid': return 'Paid ' + amt(paid.amount) + at;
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
    list.map((f) => ({ cells: cols.map((c) => { const v = c.get(f); return v == null ? '' : v; }) })), { noCollapse: true });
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
      if (c.volume && c.volume.mismatch) bits.push('Volume: report ' + amt(c.volume.pdf) + ', dashboard ' + amt(c.volume.dashboard) + '.');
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
    meaning: (pl) => (pl.context ? 'Price ' + amt(pl.context.purchase_price) + ', volume ' + amt(pl.context.volume) + '. The app needs them equal.' : 'The app needs them equal.'),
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
    headline: (pl) => 'Westgate paid ' + amt(pl.context && pl.context.shell_paid) + ' on a paperwork twin of ' + ((pl.context && pl.context.kept_account) || 'another deal') + '.',
    meaning: (pl) => (pl.context && pl.context.implied_rate != null && pl.context.kept_rate != null ? 'Added to the kept deal it would be ' + importPct(pl.context.implied_rate) + ' of ' + amt(pl.context.kept_volume) + ', not ' + importPct(pl.context.kept_rate) + '.' : null),
    button: (key, label) => (key === 'fold_with_flag' ? 'Add it to the kept deal, flagged' : key === 'own_deal' ? 'Separate deal, I will enter it' : key === 'leave' ? 'Leave it out' : label),
    done: (key, answer, pl) => {
      const amt = pl && pl.context && pl.context.shell_paid != null ? 'The ' + money(pl.context.shell_paid) + ' payment' : 'The payment';
      const kept = pl && pl.context && pl.context.kept_account ? ' deal ' + pl.context.kept_account : ' the kept deal';
      return amt + ' on ' + key + ' was ' + (answer === 'fold_with_flag' ? 'added to' + kept + ' and flagged.' : answer === 'own_deal' ? 'set aside to enter by hand as its own deal.' : 'left out.');
    },
  },
  cancelledButPaid: {
    headline: (pl, rep) => 'Cancelled, but Westgate paid ' + amt(pl.paid_amount != null ? pl.paid_amount : (pl.context && pl.context.paid_amount)) + '. Did ' + rep + ' keep it?',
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
      pl.accounts.map((a) => ({ cells: [el('span', { class: 'mono-sm', text: a.account }), a.reason || '', intFmt(a.attempts)] })), { noCollapse: true }));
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
      : e.code === 'invalid_answer' ? 'That answer was not accepted. Choose again.'
        : e.code === 'job_terminal' ? 'This import has already ended. Refreshing.'
          : e.code === 'question_not_found' ? 'This question is gone (the runner restarted and asks again). Refreshing.'
            : plain(e, 'Not saved. Try again.');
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
  add('Paid by Westgate, but the paperwork says cancelled', xc.import_but_cancelled, [{ key: 'account', label: 'Account' }, { key: 'report_amount', label: 'Westgate paid', cls: 'num' }, { key: 'cancel_reason', label: 'Cancel reason', fmt: (v) => v === 'unpaid_pender' ? 'down payment never finished' : v === 'rescission' ? 'customer rescinded' : (v || '') }],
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
      { key: 'deal_type', label: 'Type', fmt: (v, row) => importTypeWord(v) + (row.financed ? ', financed' : ', paid in full') }, { key: 'cancelled', label: 'Counted as', fmt: (v, row) => (v ? 'cancelled' : row.commission_status || '') },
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
  const roster = window.DT.accountById(screen.job.target_user_id);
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
    ul.append(importBullet((will ? 'Applies' : 'Applied') + ' Westgate’s paid amounts to ' + importPlural(imp.count || 0, 'deal', 'deals') + ', ' + amt(imp.total) + '.',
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
      n.foldedN ? importObjTable(cm.folded.map((f) => ({ kept_account: f.kept_account, shells: f.shells.map((s) => s.account + ' ' + amt(s.amount)).join(', '), sum: f.sum })), [{ key: 'kept_account', label: 'Deal' }, { key: 'shells', label: 'Payments added' }, { key: 'sum', label: 'Commission now', cls: 'num' }]) : null,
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
    ['Asked for, but not a deal', r.targeted_excluded, [{ key: 'account', label: 'Account' }, { key: 'reasons', label: 'Why', fmt: (v) => (Array.isArray(v) ? v.map((x) => x === '$0-volume' ? 'no volume' : x === 'non-sale' ? 'not a sale' : x === 'type-E' ? 'not a sale type we import' : x).join(', ') : '') }]],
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
        manualRows.map((m) => ({ cells: [el('span', { class: 'mono-sm', text: m.account }), m.owner || '', m.deal_date ? fmtISODate(m.deal_date) : '', m.volume == null ? '' : money(m.volume), m.report_amount != null ? money(m.report_amount) : ''] })), { noCollapse: true }),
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
      line: importPlural(preEntered.length, 'deal', 'deals') + ' ' + rep + ' entered by hand may not match what Westgate paid, ' + amt(total) + '. Reconcile: coming next.',
      body: importRoTable(preEntered, 'already_on_account'),
      actions: [el('button', { class: 'btn btn-small', onclick: () => importCopyText('Deals ' + rep + ' entered by hand, with what Westgate paid:\n' + preEntered.map((x) => x.account + ' · ' + importPaidWords(importRoPaid(x))).join('\n'), 'the list') }, 'Copy list')],
    });
  }
  const shellLines = [];
  for (const s of (rec.own_deal_shells || (cm && cm.own_deal_shells) || [])) shellLines.push(amt(s.amount) + ' on ' + s.account + ': enter it by hand as its own deal.');
  for (const s of n.leftShells) shellLines.push(amt(s.amount) + ' on ' + s.account + ': left out by your answer.');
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
      toast('err', e.code === 'job_active' ? 'Another import for ' + rep + ' is still running. Wait for it to finish.' : plain(e, 'Nothing started. Try again.'));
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
    const approve = el('button', { class: 'btn btn-primary' }, 'Approve: import ' + dealsWord + ' for ' + rep);
    approve.addEventListener('click', () => {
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
            if (e.code === 'not_awaiting_review') { importRefreshDetail(); throw new Error('This import is no longer waiting for review.'); }
            throw e.handled ? e : new Error(plain(e, 'Nothing changed. Try again.'));
          }
          toast('ok', 'Approved. Writing ' + rep + '’s deals now.');
          importRefreshDetail();
        },
      });
    });
    row.append(approve);
  }

  if (IMPORT_ABORTABLE_STATUSES.includes(job.status)) {
    const abort = el('button', { class: 'btn btn-danger-outline' }, 'Stop this import');
    abort.addEventListener('click', () => {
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
            if (e.code === 'not_abortable') { importRefreshDetail(); throw new Error('This import can no longer be stopped.'); }
            throw e.handled ? e : new Error(plain(e, 'Nothing changed. Try again.'));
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
      const purge = el('button', { class: 'btn btn-danger-outline' }, 'Remove the files');
      purge.addEventListener('click', () => {
        confirmModal({
          title: 'Remove this import’s files?',
          danger: true,
          confirmLabel: 'Remove files',
          body: el('div', {}, el('p', { text: 'Deletes the uploaded PDFs and the text report from storage. This page keeps its summary. ' + rep + '’s book is not touched. This cannot be undone.' })),
          onConfirm: async () => {
            let resp;
            try {
              resp = await adminApi('purge_import_job', { job_id: job.id });
            } catch (e) {
              throw e.handled ? e : new Error(plain(e, 'Nothing changed. Try again.'));
            }
            toast('ok', 'Removed ' + intFmt(resp && resp.deleted) + (resp && resp.deleted === 1 ? ' file.' : ' files.'));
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

window.DT.toolsImport = {
  view: (base) => (base.args[1] ? toolsImportDetail(base.args[1]) : toolsImport()),
  onRoute: importOnRoute,
  leave: importLeave,
};
})();

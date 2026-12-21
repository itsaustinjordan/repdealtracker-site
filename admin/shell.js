/* Deal Tracker Admin v3 — shell: the rail on the Mac, the tab bar and top bar
   on the phone, the account menu, light and dark, the live lines, and search
   (Cmd K). Loaded after core.js; reaches the backend only through
   DT.adminApi. Screens are views.js and today.js. */
(() => {
'use strict';
const {
  db, state, adminApi, el, intFmt, money, fmtISODate, configToMap,
  openLayer, ensureUsers, ensureDealsIndex, accountById, rosterNames, DEMO_NAME,
} = window.DT;
const C = state.cache;

const ET = 'America/New_York';

// ---------------------------------------------------------------------------
// Icons (Feather paths, drawn inline so nothing loads from outside)
// ---------------------------------------------------------------------------
const ICON_PATHS = {
  today: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  reps: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  problems: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  messages: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  trends: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>',
  updates: '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
  tools: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  settings: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  more: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
  activity: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  log: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  signout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  right: '<polyline points="9 18 15 12 9 6"/>',
  back: '<polyline points="15 18 9 12 15 6"/>',
  person: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
};

function icon(name, small) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', small ? 'i s' : 'i');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICON_PATHS[name];
  return svg;
}

// The scan corners with the blue light: the app's mark.
function brandMark() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('width', '36');
  svg.setAttribute('height', '36');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<rect width="36" height="36" rx="11" fill="#0B0C10" stroke="rgba(255,255,255,.18)"/><path d="M10 14v-2.5A1.5 1.5 0 0 1 11.5 10H14M22 10h2.5a1.5 1.5 0 0 1 1.5 1.5V14M26 22v2.5a1.5 1.5 0 0 1-1.5 1.5H22M14 26h-2.5a1.5 1.5 0 0 1-1.5-1.5V22" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/><rect x="9" y="16.8" width="18" height="2.4" rx="1.2" fill="#3D6BFF"/>';
  return svg;
}

// "Thursday, December 10" in his day: Eastern time, not the server's.
const etLong = () => new Date().toLocaleDateString('en-US', { timeZone: ET, weekday: 'long', month: 'long', day: 'numeric' });

// ---------------------------------------------------------------------------
// Navigation model
// ---------------------------------------------------------------------------
const DAILY = [['today', 'Today'], ['reps', 'Reps'], ['problems', 'Problems'], ['messages', 'Messages']];
const WORKSHOP = [['activity', 'Activity log'], ['trends', 'Trends'], ['updates', 'Updates'], ['tools', 'Tools'], ['settings', 'Settings']];
const TABS = DAILY.concat([['more', 'More']]);
const HASH = {
  today: 'today', reps: 'users', problems: 'problems', messages: 'messages',
  activity: 'activity', trends: 'stats', updates: 'updates', tools: 'tools', settings: 'settings', more: 'more',
};
const LABEL = Object.fromEntries(DAILY.concat(WORKSHOP, [['more', 'More']]));

// What More says about each place (the question each answers).
const MORE_ROWS = [
  ['activity', 'What has every rep done? Scans, deals, plans, messages and errors, line by line.'],
  ['trends', 'How are scans, cost, speed and signups moving over weeks?'],
  ['updates', 'Which update is each phone on, and has everyone moved?'],
  ['tools', 'Import, the data checks, storage, and table sizes.'],
  ['settings', 'The switches: scanning, the update wall, the daily limit and budget, department rates, who is an admin.'],
];

const shellEl = document.getElementById('shell');
const railNav = document.getElementById('railnav');
const railFoot = document.getElementById('railfoot');
const topbar = document.getElementById('topbar');
const tabbar = document.getElementById('tabbar');
const findBtn = document.getElementById('rail-find');

const navLink = (id, cls) => el('a', { href: '#/' + HASH[id], class: cls || null, 'data-nav': id },
  icon(id), el('span', { text: LABEL[id] }));

// The rail is built once so the light can slide from one view to the next.
const railHl = el('i', { class: 'hl' });
railNav.append(railHl);
for (const [id] of DAILY) railNav.append(navLink(id));
railNav.append(el('div', { class: 'grp', text: 'Workshop' }));
for (const [id] of WORKSHOP) railNav.append(navLink(id));

findBtn.append(icon('search'), el('span', { text: 'Find a rep or a deal' }), el('kbd', { text: '⌘K' }));
findBtn.addEventListener('click', () => openSearch());

function activeNav() {
  const r = state.route;
  if (r.name === 'deal') return 'reps';
  return r.nav;
}

function placeLight(link, animate) {
  if (!link) return;
  if (!animate) railHl.style.transition = 'none';
  railHl.style.transform = 'translateY(' + link.offsetTop + 'px)';
  if (!animate) { railHl.offsetHeight; railHl.style.transition = ''; }
}

let lastPlaced = null;
function paintRail(active) {
  let on = null;
  for (const a of railNav.querySelectorAll('a')) {
    const is = a.dataset.nav === active;
    a.classList.toggle('on', is);
    if (is) on = a;
  }
  railHl.style.opacity = on ? '' : '0'; // More has no rail item, so no item is lit
  placeLight(on, lastPlaced !== null);
  lastPlaced = active;
}
window.addEventListener('resize', () => placeLight(railNav.querySelector('a.on'), false));

// ---------------------------------------------------------------------------
// Light and dark, the account chip and its menu
// ---------------------------------------------------------------------------
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('dt-admin-theme', next); } catch (e) { /* private mode */ }
}

async function signOut() {
  await db.auth.signOut().catch(() => {});
  window.DT.resetToSignin('');
}

function initialsOf(name) {
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2)).toUpperCase();
}

// His name comes from the roster, and is kept in this browser so the next visit
// shows it from the first paint. Never made from the email: until a name is known
// the chip is a plain person mark with no word beside it.
const NAME_KEY = 'dt-admin-name';
function savedName() {
  try {
    const s = JSON.parse(localStorage.getItem(NAME_KEY));
    return s && s.id === state.sessionUserId ? s : null;
  } catch (e) { return null; }
}

// The roster is read once on entering the panel so every screen shows the same chip.
let rosterAsked = false;
function me() {
  const mine = accountById(state.sessionUserId);
  const part = (k) => (mine && typeof mine[k] === 'string' ? mine[k].trim() : '');
  let first = part('first_name');
  let last = part('last_name');
  if (first || last) {
    try { localStorage.setItem(NAME_KEY, JSON.stringify({ id: state.sessionUserId, first, last })); } catch (e) { /* private mode */ }
  } else if (!mine && savedName()) {
    ({ first, last } = savedName());
  }
  const full = [first, last].filter(Boolean).join(' ');
  return { name: first || last, initials: full ? initialsOf(full) : null };
}

let menuOpen = false;
document.addEventListener('click', (e) => {
  if (menuOpen && !(e.target instanceof Element && e.target.closest('.acct'))) { menuOpen = false; paintTop(); }
});

// ---------------------------------------------------------------------------
// The live lines (the rail's foot). Today's Switches card reads the same.
// ---------------------------------------------------------------------------
// One load shared by the rail and Today: dashboard_stats and the update wall.
function loadLive(force) {
  if (C.live && !force) return C.live.promise;
  const live = { dash: null, wall: undefined, err: '', promise: null };
  // A read that replaces good figures lands only when it has them.
  const keep = C.live && C.live.dash;
  if (!keep) C.live = live;
  live.promise = (async () => {
    try {
      const [dash, cc] = await Promise.all([adminApi('dashboard_stats'), adminApi('get_client_config')]);
      live.dash = dash;
      const gate = configToMap(cc).min_build;
      live.wall = gate && Number.isFinite(gate.blocking) ? gate.blocking > 0 : null;
      C.live = live;
    } catch (e) {
      if (e.handled) return live;
      live.err = e.message;
    }
    paintFoot();
    return live;
  })();
  return live.promise;
}

const whole = (n) => (n < 10 ? n.toFixed(2).replace(/\.00$/, '') : String(Math.round(n)));
const dollars = (n) => '$' + whole(n);

function liveLines() {
  const L = C.live;
  if (!L || (!L.dash && !L.err)) return null;
  if (L.err) return [['bad', 'Could not load']];
  const d = L.dash;
  const scan = d.scanning_enabled === true ? ['good', 'Scanning is on']
    : d.scanning_enabled === false ? ['bad', 'Scanning is off'] : ['warn', 'Scanning state unknown'];
  const wall = L.wall === true ? ['warn', 'Update wall is on']
    : L.wall === false ? ['off', 'No update wall'] : ['warn', 'Update wall unknown'];
  const budget = d.monthly_budget_usd == null ? ['warn', 'Budget unknown']
    : [d.budget_tripped ? 'bad' : 'off', 'Budget ' + dollars(d.mtd_cost_usd) + ' of ' + dollars(d.monthly_budget_usd)];
  return [scan, wall, budget];
}

function paintFoot() {
  railFoot.textContent = '';
  const lines = liveLines();
  const card = el('a', { class: 'switchcard', href: '#/settings' });
  if (!lines) card.append(el('div', { class: 'skeleton skel-line' }), el('div', { class: 'skeleton skel-line' }), el('div', { class: 'skeleton skel-line' }));
  else for (const [kind, text] of lines) card.append(el('div', {}, el('i', { class: 'dot ' + kind }), text));
  const who = me();
  railFoot.append(card, el('div', { class: 'me' },
    el('span', { class: 'av' }, who.initials || icon('person')),
    who.name ? el('span', { text: who.name }) : null,
    el('span', { class: 'sp' }),
    el('button', { type: 'button', title: 'Light or dark', 'aria-label': 'Light or dark', onclick: toggleTheme }, icon('moon')),
    el('button', { type: 'button', title: 'Sign out', 'aria-label': 'Sign out', onclick: signOut }, icon('signout'))));
}

// ---------------------------------------------------------------------------
// Phone: the top bar and the tab bar
// ---------------------------------------------------------------------------
// A sub-page shows a back link in the phone top bar instead of the screen name.
// Any screen can ask for one: give its DT.screens entry a back(route) that
// returns { href: '#/parent', label: 'Parent' } on a sub-page and null on the
// screen itself.
function backOf(r) {
  const screen = window.DT.screens[r.name];
  return screen && screen.back ? screen.back(r) : null;
}

function paintTop() {
  topbar.textContent = '';
  const r = state.route;
  const who = me();
  const back = backOf(r);
  const lead = back
    ? el('a', { class: 'top-back', href: back.href }, icon('back'), back.label)
    : el('div', { class: 'top-title' },
      el('h1', { text: r.name === 'log' ? window.DT.LOG_NAMES.log : LABEL[activeNav()] }),
      r.name === 'today' ? window.DT.todayDateLine() : null);
  const menu = el('div', { class: 'acct-menu' },
    who.name ? el('p', { text: who.name }) : null,
    el('button', { type: 'button', onclick: toggleTheme }, icon('moon'), 'Light or dark'),
    el('button', { type: 'button', onclick: signOut }, icon('signout'), 'Sign out'));
  menu.hidden = !menuOpen;
  topbar.append(lead,
    el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Find a rep or a deal', onclick: () => openSearch() }, icon('search')),
    el('div', { class: 'acct' },
      el('button', { class: 'iconbtn me-b', type: 'button', 'aria-label': 'Account', 'aria-expanded': String(menuOpen), onclick: () => { menuOpen = !menuOpen; paintTop(); } }, who.initials || icon('person')),
      menu));
}

// A count on a nav item (the rail and the phone bar), absent at zero. A screen
// sets it with DT.setBadge(id, n) and it shows on every place, at once.
const badges = {};
function paintBadges() {
  for (const a of document.querySelectorAll('#railnav a[data-nav], #tabbar a[data-nav]')) {
    const n = badges[a.dataset.nav] || 0;
    const had = a.querySelector('.nav-badge');
    if (had) had.remove();
    if (n > 0) a.append(el('span', { class: 'nav-badge', text: String(n) }));
  }
}
function setBadge(id, n) { badges[id] = n; paintBadges(); }

function paintTabs(active) {
  const lit = TABS.some(([id]) => id === active) ? active : 'more';
  tabbar.textContent = '';
  for (const [id] of TABS) tabbar.append(navLink(id, id === lit ? 'on' : null));
}

function renderChrome() {
  shellEl.dataset.view = state.view;
  if (state.view !== 'panel') { topbar.textContent = ''; tabbar.textContent = ''; return; }
  if (!C.live) loadLive(false);
  if (!rosterAsked) {
    rosterAsked = true;
    ensureUsers().then(() => { paintFoot(); paintTop(); }, () => { rosterAsked = false; });
  }
  const active = activeNav();
  paintRail(active);
  paintTabs(active);
  paintBadges();
  paintTop();
  paintFoot();
}

// A new place starts at its top; closing a deal keeps the list where it was.
let lastPlace = '';
window.addEventListener('hashchange', () => {
  const base = state.route.name === 'deal' ? state.baseRoute : state.route;
  const place = base ? base.name + '/' + base.args[0] : '';
  if (place !== lastPlace) window.scrollTo(0, 0);
  lastPlace = place;
});

// ---------------------------------------------------------------------------
// More (the phone's fifth tab)
// ---------------------------------------------------------------------------
window.DT.viewMore = () => {
  const row = (id, text, href) => el('a', { class: 'more-row', href: '#/' + (href || HASH[id]) },
    el('span', { class: 'more-ico' }, icon(id)),
    el('div', { class: 'tx' }, el('div', { class: 't', text: LABEL[id] || window.DT.LOG_NAMES[id] }), el('div', { class: 's', text })),
    icon('right', true));
  return el('div', { class: 'more' },
    el('section', { class: 'card more-list' },
      MORE_ROWS.flatMap(([id, text]) => [row(id, text),
        id === 'activity' ? row('log', 'Every change an admin has made through this panel, newest first.', 'log') : null])));
};

// ---------------------------------------------------------------------------
// Search (Cmd K): reps from the cached roster, deals from list_deals_index
// (cached 5 min), debounced and grouped. Every word typed has to be in the
// name, so "John App" finds "John M Appleseed".
// ---------------------------------------------------------------------------
function wordsMatch(haystack, query) {
  const hay = haystack.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => hay.includes(w));
}

// At most one search overlay can ever exist: Cmd K (or a button) while it is
// open refocuses and selects the existing input instead of stacking a second
// palette. The isConnected check covers a wrap removed by an outside path
// (e.g. the sign-out layer clear) without close() running; its stale document
// keydown listener is detached before a fresh overlay is built.
let searchOverlay = null; // { wrap, input, close }

function openSearch() {
  if (searchOverlay) {
    if (searchOverlay.wrap.isConnected) {
      searchOverlay.input.focus();
      searchOverlay.input.select();
      return;
    }
    searchOverlay.close();
  }
  const input = el('input', { type: 'text', placeholder: 'Find a rep or a deal', autocomplete: 'off', spellcheck: 'false' });
  const results = el('div', { class: 'search-results' },
    el('p', { class: 'search-empty', text: 'A rep’s name or email, a deal’s owner, or an account number.' }));
  const modal = el('div', { class: 'search-modal' },
    el('div', { class: 'search-input-row' }, icon('search'), input, el('kbd', { text: 'esc' }),
      el('button', { class: 'search-cancel', type: 'button', text: 'Cancel', onclick: () => close() })),
    results);
  const wrap = openLayer(modal, () => close());
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey);
    // only clear the guard if it still points at THIS overlay — a stale
    // close() run late must not unguard a newer one
    if (searchOverlay && searchOverlay.close === close) searchOverlay = null;
  };

  let hits = [];
  let sel = 0;
  let debounceTimer = null;
  let searchSeq = 0;

  const renderHits = () => {
    results.textContent = '';
    if (!input.value.trim()) {
      results.append(el('p', { class: 'search-empty', text: 'A rep’s name or email, a deal’s owner, or an account number.' }));
      return;
    }
    if (!hits.length) {
      results.append(el('p', { class: 'search-empty', text: 'Nothing matches.' }));
      return;
    }
    let lastGroup = '';
    hits.forEach((h, i) => {
      if (h.group !== lastGroup) {
        results.append(el('div', { class: 'search-group', text: h.group }));
        lastGroup = h.group;
      }
      const btn = el('button', { class: 'search-hit' + (i === sel ? ' sel' : ''), onclick: () => { close(); h.go(); } },
        el('span', { class: 'hit-main' }, h.label),
        el('span', { class: 'hit-sub', text: h.sub || '' }));
      results.append(btn);
    });
  };

  const runSearch = async () => {
    const q = input.value.trim();
    const seq = ++searchSeq;
    if (!q) { hits = []; renderHits(); return; }
    try {
      const [users, deals] = await Promise.all([ensureUsers(), ensureDealsIndex()]);
      if (seq !== searchSeq) return; // stale response
      const nameById = rosterNames();
      const userHits = users
        .filter((u) => wordsMatch([u.first_name, u.last_name, u.email].filter(Boolean).join(' '), q))
        .slice(0, 6)
        .map((u) => ({
          group: 'Reps',
          label: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email || u.user_id,
          sub: [[u.first_name, u.last_name].filter(Boolean).length ? u.email : '', intFmt(u.deal_count) + (u.deal_count === 1 ? ' deal' : ' deals')].filter(Boolean).join(' · '),
          go: () => window.DT.nav('user/' + u.user_id + '/overview'),
        }));
      // The demo account is found by its one name, in a group of its own: it is not a rep.
      const demo = C.demoUser && wordsMatch(DEMO_NAME, q) ? [{
        group: 'Not a rep', label: DEMO_NAME, sub: intFmt(C.demoUser.deal_count) + (C.demoUser.deal_count === 1 ? ' deal' : ' deals'),
        go: () => window.DT.nav('user/' + C.demoUser.user_id + '/overview'),
      }] : [];
      const dealHits = deals
        .filter((d) => {
          if (String(d.id).toLowerCase() === q.toLowerCase()) return true;
          const owners = Array.isArray(d.owner_names) ? d.owner_names : [];
          return wordsMatch(owners.filter((o) => typeof o === 'string').concat(typeof d.account_number === 'string' ? [d.account_number] : []).join(' '), q);
        })
        .slice(0, 10)
        .map((d) => {
          const owners = Array.isArray(d.owner_names) ? d.owner_names : [];
          const owner = typeof owners[0] === 'string' ? owners[0] : '(no owner)';
          return {
            group: 'Deals',
            label: owner + (d.cancelled ? ' · cancelled' : ''),
            sub: [d.deal_date ? fmtISODate(d.deal_date) : '', d.volume == null ? '' : money(d.volume), nameById.get(d.user_id)].filter(Boolean).join(' · '),
            go: () => window.DT.nav('deal/' + d.id),
          };
        });
      hits = userHits.concat(demo, dealHits);
      sel = 0;
      renderHits();
    } catch (e) {
      if (e && e.handled) { close(); return; }
      if (seq !== searchSeq) return;
      results.textContent = '';
      results.append(el('p', { class: 'search-empty msg-err', text: 'Search did not work. Try again.' }));
    }
  };

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runSearch, 200);
  });
  const onKey = (e) => {
    if (e.key === 'Escape') { close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(hits.length - 1, sel + 1); renderHits(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); renderHits(); }
    else if (e.key === 'Enter' && hits[sel]) { close(); hits[sel].go(); }
  };
  document.addEventListener('keydown', onKey);
  searchOverlay = { wrap, input, close };
  input.focus();
}

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && state.view === 'panel') {
    e.preventDefault();
    openSearch();
  }
});

Object.assign(window.DT, { renderChrome, setBadge, loadLive, liveLines, initialsOf, icon, brandMark, etLong, dollars, ET });
})();

/* Deal Tracker Admin v3 — views: sign-in and the panel dispatch (every other
   screen, the deal page included, is its own file and registers in DT.screens).
   Loaded last, after core.js; talks to the backend only through DT.adminApi
   and renders through DT's primitives. */
(() => {
'use strict';
const { db, state, el, setMsg, probe } = window.DT;

// ---------------------------------------------------------------------------
// Routing hooks
// ---------------------------------------------------------------------------
let lastScreen = null;
window.DT.onRoute = (route) => {
  const screens = window.DT.screens;
  // opening a deal does not leave the screen it was opened from
  if (lastScreen && lastScreen !== route.name && route.name !== 'deal' && screens[lastScreen] && screens[lastScreen].leave) {
    screens[lastScreen].leave();
  }
  if (route.name !== 'deal') lastScreen = route.name;
  if (Object.hasOwn(screens, route.name) && screens[route.name].onRoute) screens[route.name].onRoute(route);
  if (route.name === 'today') window.DT.loadToday(false);
};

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
  const own = Object.hasOwn(window.DT.screens, r.name) ? window.DT.screens[r.name] : null;
  return el('div', {}, own ? own.view(r) : r.name === 'more' ? window.DT.viewMore() : window.DT.viewToday());
};

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
window.DT.init();
})();

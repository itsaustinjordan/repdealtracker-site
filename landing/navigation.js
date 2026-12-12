'use strict';

(() => {
  // Relative links keep local previews self-contained. Use the existing public
  // routes when these pages are served on the production domain.
  if (['repdealtracker.app', 'www.repdealtracker.app'].includes(location.hostname)) {
    for (const link of document.querySelectorAll('a[href]')) {
      const route = /^(index|support|privacy|terms)\.html(#.*)?$/.exec(link.getAttribute('href'));
      if (route) link.href = '/' + (route[1] === 'index' ? '' : route[1]) + (route[2] || '');
    }
  }

  const menu = document.querySelector('.menu');
  const header = document.querySelector('.nav');
  const setOpen = open => {
    menu.setAttribute('aria-expanded', String(open));
    header.classList.toggle('open', open);
  };
  menu.addEventListener('click', () => setOpen(!header.classList.contains('open')));
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && header.classList.contains('open')) {
      setOpen(false);
      menu.focus();
    }
  });

  const updateHeader = () => header.classList.toggle('stuck', scrollY > 25);
  addEventListener('scroll', updateHeader, {passive: true});
  updateHeader();
})();

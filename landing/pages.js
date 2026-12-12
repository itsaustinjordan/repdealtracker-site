'use strict';

(() => {
  const compact = matchMedia('(max-width: 900px)');
  const list = document.querySelector('.contents details');
  const header = document.querySelector('.nav');
  const links = [...list.querySelectorAll('a')];
  const sections = links.map(link => document.getElementById(link.hash.slice(1)));

  function setLayout() {
    list.open = !compact.matches;
  }
  setLayout();
  compact.addEventListener('change', setLayout);
  list.addEventListener('click', event => {
    if (compact.matches && event.target.closest('a')) list.open = false;
  });

  let current;
  function markSection() {
    const edge = header.offsetHeight + 56;
    let active = 0;
    for (let i = 1; i < sections.length; i++) {
      if (sections[i].getBoundingClientRect().top > edge) break;
      active = i;
    }
    // Several short sections can share the final screen.
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) {
      const index = links.findIndex(link => link.hash === location.hash);
      active = index >= active && sections[index].getBoundingClientRect().top < innerHeight
        ? index : links.length - 1;
    }
    if (links[active] === current) return;
    if (current) current.removeAttribute('aria-current');
    current = links[active];
    current.setAttribute('aria-current', 'location');
  }
  addEventListener('scroll', markSection, {passive: true});
  addEventListener('resize', markSection);
  addEventListener('hashchange', markSection);
  addEventListener('pageshow', markSection);
  markSection();
})();

// Light or dark, before the page is painted. A classic script in <head>: a
// module would run after the first paint and flash the other colours.
// The reader's choice is kept on this device; until there is one, the page
// follows the system.
(() => {
  const KEY = 'hormuz-theme';
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: light)');
  const saved = () => {
    try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; }
    catch { return null; }                // storage can be blocked
  };
  const button = () => document.getElementById('theme');
  // The 3D view is written in English, with lang="en"; the map is in either.
  function face() {
    const ja = root.lang === 'ja';
    if (button()) {
      button().textContent = root.dataset.theme === 'light'
        ? (ja ? '☾ 暗い画面にする' : '☾ Dark mode') : (ja ? '☀ 明るい画面にする' : '☀ Light mode');
    }
  }
  document.addEventListener('langchange', face);
  function apply(theme) {
    const changed = root.dataset.theme !== theme;
    root.dataset.theme = theme;
    face();
    if (changed) document.dispatchEvent(new Event('themechange'));
  }
  const now = () => saved() || (system.matches ? 'light' : 'dark');
  apply(now());
  system.addEventListener('change', () => apply(now()));
  document.addEventListener('DOMContentLoaded', () => {
    apply(now());
    button().addEventListener('click', () => {
      const next = root.dataset.theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem(KEY, next); } catch { /* this visit only */ }
      apply(next);
    });
  });
})();

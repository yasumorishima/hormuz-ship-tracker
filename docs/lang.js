// Japanese or English, before the page is painted. A classic script in <head>,
// for the reason theme.js is one. A link's #ja or ?lang= comes first, then the
// reader's last choice on this device, then the browser's language.
//
// Words that differ stand in the page twice, as lang="ja" and lang="en", and
// the style sheet shows one of them. What cannot hold two (options, labels for
// screen readers) carries data-ja / data-en, or data-label-ja / data-label-en.
(() => {
  const KEY = 'hormuz-lang';
  const root = document.documentElement;
  const known = v => (v === 'ja' || v === 'en' ? v : null);
  const saved = () => { try { return known(localStorage.getItem(KEY)); } catch { return null; } };
  const asked = () => known(new URLSearchParams(location.search).get('lang'))
    || (location.hash === '#ja' ? 'ja' : null);
  root.lang = asked() || saved() || (/^ja/i.test(navigator.language) ? 'ja' : 'en');

  function fill() {
    const l = root.lang;
    for (const el of document.querySelectorAll('[data-ja]')) el.textContent = el.dataset[l];
    for (const el of document.querySelectorAll('[data-label-ja]')) {
      el.setAttribute('aria-label', el.dataset[l === 'ja' ? 'labelJa' : 'labelEn']);
    }
    document.title = l === 'ja' ? 'ホルムズ海峡の船とレーダー' : 'Strait of Hormuz — ships and radar';
  }
  function set(l) {
    if (root.lang === l) return;
    root.lang = l;
    fill();
    document.dispatchEvent(new Event('langchange'));
  }
  addEventListener('hashchange', () => { if (asked()) set(asked()); });
  document.addEventListener('DOMContentLoaded', () => {
    fill();
    document.getElementById('lang').addEventListener('click', () => {
      const next = root.lang === 'ja' ? 'en' : 'ja';
      try { localStorage.setItem(KEY, next); } catch { /* this visit only */ }
      if (asked()) history.replaceState(null, '', location.pathname);   // the link's wish is over
      set(next);
    });
  });
})();

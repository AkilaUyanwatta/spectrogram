// Registers the service worker so the app can be installed and used offline.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed to register:', err));
  });
}

// First visit only: the other tabs hop one after another, left to right like a
// rising scale, so it's clear the app has more than the page you landed on.
(function introduceTabs() {
  const KEY = 'ui.tabsIntroduced.v1';
  try {
    if (localStorage.getItem(KEY)) return;
    localStorage.setItem(KEY, '1');
  } catch (e) { return; }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const start = () => {
    const tabs = [...document.querySelectorAll('#appNav .tab:not([aria-current="page"])')];
    tabs.forEach((tab, i) => {
      tab.style.animationDelay = `${i * 110}ms`;
      tab.classList.add('hop');
      tab.addEventListener('animationend', () => { tab.classList.remove('hop'); tab.style.animationDelay = ''; }, { once: true });
    });
  };
  window.addEventListener('load', () => setTimeout(start, 700));
})();

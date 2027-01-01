// Registers the service worker so the app can be installed and used offline.
if ('serviceWorker' in navigator) {
  const loadedAt = Date.now();
  // When an update finishes installing just after the app opened, reload once so
  // the whole page comes from the new version straight away.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && Date.now() - loadedAt < 15000 && !sessionStorage.getItem('sw-reloaded')) {
      sessionStorage.setItem('sw-reloaded', '1');
      location.reload();
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed to register:', err));
  });
}

// Whenever the app is opened or refreshed (not when moving between its own tabs),
// the other tabs hop one after another, left to right like a rising scale, so it's
// clear the app has more than the page you landed on.
(function introduceTabs() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const nav = performance.getEntriesByType('navigation')[0];
  const type = nav ? nav.type : 'navigate';
  if (type === 'back_forward') return;
  const appBase = location.href.replace(/[^/]*([?#].*)?$/, '');
  const fromOwnTab = type === 'navigate' && document.referrer.startsWith(appBase);
  if (fromOwnTab) return;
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

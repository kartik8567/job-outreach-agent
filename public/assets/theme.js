// Tabler light theme by default; dark when the system asks for it. A classic (non-module) script in <head>,
// so the theme is set before the first paint and a dark-mode user never sees a white flash.
(() => {
  const m = window.matchMedia('(prefers-color-scheme: dark)');
  const set = () => document.documentElement.setAttribute('data-bs-theme', m.matches ? 'dark' : 'light');
  set();
  m.addEventListener('change', set);
})();

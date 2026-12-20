const dark = matchMedia('(prefers-color-scheme: dark)');
function sync() {
  const root = document.documentElement;
  const preferred = root.dataset.theme;
  root.classList.toggle('dark', preferred ? preferred === 'dark' : dark.matches);
}
dark.addEventListener('change', sync);
new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
sync();

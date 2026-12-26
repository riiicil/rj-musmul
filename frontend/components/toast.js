export function showToast(message, tone = 'info') {
  const region = document.getElementById('toastRegion');
  if (!region) {
    return;
  }
  const el = document.createElement('div');
  const toneClass =
    tone === 'ok'
      ? 'toast toast--ok'
      : tone === 'warn'
        ? 'toast toast--warn'
        : tone === 'err'
          ? 'toast toast--err'
          : 'toast';
  el.className = toneClass;
  el.textContent = String(message || '');
  region.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
  }, 2660);
  setTimeout(() => {
    if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
  }, 2800);
}

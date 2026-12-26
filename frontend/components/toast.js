export function showToast(message) {
  const region = document.getElementById('toastRegion');
  if (!region) {
    return;
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = String(message || '');
  region.appendChild(el);
  setTimeout(() => {
    if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
  }, 2800);
}

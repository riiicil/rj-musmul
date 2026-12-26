export function openInfoModal({ title, body, onOpenChange }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');

  backdrop.innerHTML = `
    <div class="modal-panel">
      <div class="modal-title"></div>
      <div class="modal-body"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn--primary" data-action="close">Close</button>
      </div>
    </div>
  `;

  backdrop.querySelector('.modal-title').textContent = String(title || 'Notice');
  backdrop.querySelector('.modal-body').textContent = String(body || '');

  const close = () => {
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    if (typeof onOpenChange === 'function') {
      onOpenChange(false);
    }
  };

  backdrop.querySelector('[data-action="close"]').addEventListener('click', close);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      close();
    }
  });

  document.body.appendChild(backdrop);
  if (typeof onOpenChange === 'function') {
    onOpenChange(true);
  }
  return close;
}

import { openInfoModal } from '../components/dialog_modal.js';
import { ICONS } from '../components/icons.js';
import { setModalOverlayDelta } from '../router.js';

export function renderDeckPage(container) {
  const header = document.createElement('div');
  header.className = 'page-header';
  header.innerHTML = `
    <div>
      <h1 class="page-title">Deck</h1>
      <p class="page-subtitle">Isolated multi-account browser workspace (Phase 1 ready).</p>
    </div>
  `;

  const card = document.createElement('section');
  card.className = 'card empty-state';
  card.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;color:var(--accent-text);">
      ${ICONS.deck}
      <strong>Phase 0 Shell Ready</strong>
    </div>
    <p style="color:var(--text-secondary);">
      Account containers, fail-closed WireGuard routing, privacy isolation, and smart downloads
      will mount inside this workspace in Phase 1.
    </p>
    <div style="display:flex;gap:8px;margin-top:4px;">
      <button type="button" class="btn btn--primary" id="deckOverlayTestBtn">Verify Overlay Guard</button>
    </div>
  `;

  card.querySelector('#deckOverlayTestBtn').addEventListener('click', () => {
    openInfoModal({
      title: 'Overlay Guard Active',
      body: 'Opening any dialog notifies Electron Main Process to hide active WebContentsView instances so native browser panes never cover shell modals.',
      onOpenChange: (open) => {
        void setModalOverlayDelta(open ? 1 : -1);
      }
    });
  });

  container.appendChild(header);
  container.appendChild(card);
}

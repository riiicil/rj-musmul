// Authoritative WebContentsView stage bounds clamping and modal/route auto-hide guard.
// Resolves R-01: native child views sit above HTML DOM in Electron, so every modal,
// dropdown, or non-Deck route must detach the active view immediately.

export const TITLEBAR_HEIGHT = 36;
export const ICON_RAIL_WIDTH = 48;
export const HUD_FOOTER_HEIGHT = 46;
export const DEFAULT_SIDEBAR_WIDTH = 0;
export const DEFAULT_TOOLBAR_HEIGHT = 0;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageInsets {
  titlebarHeight: number;
  railWidth: number;
  sidebarWidth: number;
  toolbarHeight: number;
  footerHeight: number;
}

export interface ManagedView {
  setBounds(rect: Rect): void;
  setVisible?(visible: boolean): void;
  webContents?: {
    invalidate?: () => void;
    isDestroyed?: () => boolean;
  };
}

export interface BoundsHost {
  getContentBounds(): { width: number; height: number };
  addChildView(view: ManagedView): void;
  removeChildView(view: ManagedView): void;
}

export interface BoundsControllerState {
  activeRoute: string;
  overlayOpen: boolean;
  overlayCount: number;
  attached: boolean;
  hasActiveView: boolean;
  insets: StageInsets;
  lastBounds: Rect | null;
}

function safeInt(value: number | undefined, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

export function normalizeInsets(insets?: Partial<StageInsets>): StageInsets {
  return {
    titlebarHeight: safeInt(insets?.titlebarHeight, TITLEBAR_HEIGHT),
    railWidth: safeInt(insets?.railWidth, ICON_RAIL_WIDTH),
    sidebarWidth: safeInt(insets?.sidebarWidth, DEFAULT_SIDEBAR_WIDTH),
    toolbarHeight: safeInt(insets?.toolbarHeight, DEFAULT_TOOLBAR_HEIGHT),
    footerHeight: safeInt(insets?.footerHeight, HUD_FOOTER_HEIGHT)
  };
}

/**
 * Compute clamped stage bounds strictly inside the window, below titlebar/toolbar,
 * right of icon rail/sidebar, and above the HUD footer.
 */
export function clampBounds(
  windowWidth: number,
  windowHeight: number,
  insets?: Partial<StageInsets>
): Rect {
  const safeW = safeInt(windowWidth, 0);
  const safeH = safeInt(windowHeight, 0);
  const resolved = normalizeInsets(insets);

  const left = Math.min(safeW, resolved.railWidth + resolved.sidebarWidth);
  const top = Math.min(safeH, resolved.titlebarHeight + resolved.toolbarHeight);
  const bottomLimit = Math.max(top, safeH - resolved.footerHeight);

  const width = Math.max(0, safeW - left);
  const height = Math.max(0, bottomLimit - top);

  return { x: left, y: top, width, height };
}

export class DeckBoundsController {
  private host: BoundsHost | null = null;
  private activeView: ManagedView | null = null;
  private activeRoute = 'deck';
  private overlayOpen = false;
  private overlayCount = 0;
  private insets: StageInsets;
  private attached = false;
  private lastBounds: Rect | null = null;

  constructor(insets?: Partial<StageInsets>) {
    this.insets = normalizeInsets(insets);
  }

  setHost(host: BoundsHost | null): void {
    if (this.host && this.attached && this.activeView) {
      this.safeRemove(this.host, this.activeView);
      this.attached = false;
    }
    this.host = host;
    this.syncBounds();
  }

  setActiveView(view: ManagedView | null): void {
    if (this.activeView === view) {
      this.syncBounds();
      return;
    }
    if (this.host && this.attached && this.activeView) {
      this.safeRemove(this.host, this.activeView);
      this.attached = false;
    }
    this.activeView = view;
    this.syncBounds();
  }

  setRoute(route: string): void {
    const next = typeof route === 'string' && route.trim() ? route.trim() : 'deck';
    if (this.activeRoute === next) {
      return;
    }
    this.activeRoute = next;
    this.syncBounds();
  }

  setOverlayOpen(open: boolean): void {
    const next = Boolean(open);
    if (this.overlayOpen === next) {
      return;
    }
    this.overlayOpen = next;
    this.syncBounds();
  }

  pushOverlay(): void {
    this.overlayCount += 1;
    this.syncBounds();
  }

  popOverlay(): void {
    this.overlayCount = Math.max(0, this.overlayCount - 1);
    this.syncBounds();
  }

  setInsets(partial: Partial<StageInsets>): void {
    this.insets = normalizeInsets({ ...this.insets, ...partial });
    this.syncBounds();
  }

  detachAll(): void {
    if (this.host && this.attached && this.activeView) {
      this.safeRemove(this.host, this.activeView);
    }
    this.attached = false;
    this.lastBounds = null;
  }

  syncBounds(): void {
    if (!this.host || !this.activeView) {
      this.attached = false;
      this.lastBounds = null;
      return;
    }

    const shouldHide =
      this.activeRoute !== 'deck' || this.overlayOpen || this.overlayCount > 0;
    if (shouldHide) {
      if (this.attached) {
        this.safeRemove(this.host, this.activeView);
        this.attached = false;
      }
      this.lastBounds = null;
      return;
    }

    const content = this.host.getContentBounds();
    const bounds = clampBounds(content.width, content.height, this.insets);
    if (bounds.width <= 0 || bounds.height <= 0) {
      if (this.attached) {
        this.safeRemove(this.host, this.activeView);
        this.attached = false;
      }
      this.lastBounds = bounds;
      return;
    }

    const wasAttached = this.attached;
    if (!this.attached) {
      this.host.addChildView(this.activeView);
      this.attached = true;
    }
    this.activeView.setBounds(bounds);
    try {
      this.activeView.setVisible?.(true);
    } catch {
      // Ignore setVisible errors during view teardown.
    }
    if (!wasAttached) {
      try {
        if (!this.activeView.webContents?.isDestroyed?.()) {
          this.activeView.webContents?.invalidate?.();
        }
      } catch {
        // Ignore invalidate errors on mock/disposed views.
      }
    }
    this.lastBounds = bounds;
  }

  getState(): BoundsControllerState {
    return {
      activeRoute: this.activeRoute,
      overlayOpen: this.overlayOpen,
      overlayCount: this.overlayCount,
      attached: this.attached,
      hasActiveView: this.activeView !== null,
      insets: { ...this.insets },
      lastBounds: this.lastBounds ? { ...this.lastBounds } : null
    };
  }

  private safeRemove(host: BoundsHost, view: ManagedView): void {
    try {
      view.setVisible?.(false);
    } catch {
      // Ignore setVisible errors during teardown.
    }
    try {
      host.removeChildView(view);
    } catch {
      // Ignore already-detached or destroyed host errors during teardown.
    }
  }
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  TITLEBAR_HEIGHT,
  ICON_RAIL_WIDTH,
  HUD_FOOTER_HEIGHT,
  clampBounds,
  DeckBoundsController
} = require('../../electron/dist/deck/bounds.js');
const {
  MIN_ZOOM_FACTOR,
  MAX_ZOOM_FACTOR,
  DEFAULT_ZOOM_FACTOR,
  clampZoomFactor,
  partitionForAccount,
  shouldAutoSleep
} = require('../../electron/dist/deck/deckManager.js');

function makeFakeHost(width, height) {
  const events = [];
  const children = new Set();
  return {
    events,
    children,
    size: { width, height },
    getContentBounds() {
      return { width: this.size.width, height: this.size.height };
    },
    addChildView(view) {
      children.add(view);
      events.push(['add', view.id]);
    },
    removeChildView(view) {
      children.delete(view);
      events.push(['remove', view.id]);
    }
  };
}

function makeFakeView(id) {
  return {
    id,
    boundsHistory: [],
    setBounds(rect) {
      this.boundsHistory.push(rect);
    }
  };
}

test('clampBounds clamps strictly inside titlebar, icon rail, sidebar, toolbar, and HUD footer', () => {
  assert.deepEqual(clampBounds(1000, 700), {
    x: ICON_RAIL_WIDTH,
    y: TITLEBAR_HEIGHT,
    width: 1000 - ICON_RAIL_WIDTH,
    height: 700 - TITLEBAR_HEIGHT - HUD_FOOTER_HEIGHT
  });

  // Expanded sidebar and toolbar with fractional DPI dimensions.
  assert.deepEqual(
    clampBounds(1280.9, 820.7, { sidebarWidth: 240.6, toolbarHeight: 40.4 }),
    { x: 288, y: 76, width: 992, height: 698 }
  );

  // Tiny/negative/NaN windows clamp to zero area safely without negative widths/heights.
  assert.deepEqual(clampBounds(20, 30), { x: 20, y: 30, width: 0, height: 0 });
  assert.deepEqual(clampBounds(-50, Number.NaN), { x: 0, y: 0, width: 0, height: 0 });
});

test('DeckBoundsController detaches on non-deck routes, overlays, nested push/pop, and zero size', () => {
  const host = makeFakeHost(1000, 700);
  const viewA = makeFakeView('a');
  const viewB = makeFakeView('b');
  const ctrl = new DeckBoundsController();

  ctrl.setHost(host);
  ctrl.setActiveView(viewA);
  assert.equal(ctrl.getState().attached, true);
  assert.equal(host.children.has(viewA), true);
  assert.deepEqual(viewA.boundsHistory.at(-1), { x: 48, y: 36, width: 952, height: 618 });

  // Switch active view detaches previous and attaches next.
  ctrl.setActiveView(viewB);
  assert.equal(host.children.has(viewA), false);
  assert.equal(host.children.has(viewB), true);

  // Switching route off deck hides view immediately.
  ctrl.setRoute('settings');
  assert.equal(ctrl.getState().attached, false);
  assert.equal(host.children.size, 0);

  // Returning to deck reattaches cleanly.
  ctrl.setRoute('deck');
  assert.equal(ctrl.getState().attached, true);
  assert.equal(host.children.has(viewB), true);

  // Overlay flag and nested push/pop guard modal stacking.
  ctrl.setOverlayOpen(true);
  assert.equal(ctrl.getState().attached, false);
  ctrl.pushOverlay();
  ctrl.setOverlayOpen(false);
  assert.equal(ctrl.getState().attached, false, 'nested overlayCount > 0 keeps view hidden');
  ctrl.popOverlay();
  assert.equal(ctrl.getState().attached, true);

  // Resize updates bounds; zero-size detaches safely.
  host.size = { width: 1200, height: 800 };
  ctrl.syncBounds();
  assert.deepEqual(viewB.boundsHistory.at(-1), { x: 48, y: 36, width: 1152, height: 718 });

  host.size = { width: 40, height: 40 };
  ctrl.syncBounds();
  assert.equal(ctrl.getState().attached, false);

  // detachAll removes view even when restored.
  host.size = { width: 1000, height: 700 };
  ctrl.syncBounds();
  assert.equal(ctrl.getState().attached, true);
  ctrl.detachAll();
  assert.equal(ctrl.getState().attached, false);
  assert.equal(host.children.size, 0);
});

test('DeckManager pure helpers clamp zoom, sanitize partitions, and evaluate auto-sleep', () => {
  assert.equal(clampZoomFactor(0.1), MIN_ZOOM_FACTOR);
  assert.equal(clampZoomFactor(5.0), MAX_ZOOM_FACTOR);
  assert.equal(clampZoomFactor(Number.NaN), DEFAULT_ZOOM_FACTOR);
  assert.equal(clampZoomFactor(1.156), 1.16);

  assert.equal(partitionForAccount('acc-01'), 'persist:acc-acc-01');
  assert.equal(partitionForAccount('my/acc:1'), 'persist:acc-my_acc_1');
  assert.throws(() => partitionForAccount('   '), /Account ID/);

  const now = 1_000_000;
  assert.equal(shouldAutoSleep(now - 60_000, now, 30_000, false, false), true);
  assert.equal(shouldAutoSleep(now - 10_000, now, 30_000, false, false), false);
  assert.equal(shouldAutoSleep(now - 60_000, now, 30_000, true, false), false);
  assert.equal(shouldAutoSleep(now - 60_000, now, 30_000, false, true), false);
  assert.equal(shouldAutoSleep(now - 60_000, now, 0, false, false), false);
  assert.equal(shouldAutoSleep(null, now, 30_000, false, false), false);
});

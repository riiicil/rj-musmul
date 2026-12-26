import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
const BODY_HTML = BODY_MATCH ? BODY_MATCH[1] : '';

function setupDom() {
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_HTML;
  const overlayEvents = [];
  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\Users\\test\\AppData\\Local\\.rjmusmul',
      dbSchemaVersion: 1,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 0 },
      routeLabel: 'Direct',
      activeViews: 0,
      maxViews: 8
    }),
    setOverlayOpen: async (open) => {
      overlayEvents.push(Boolean(open));
      return Boolean(open);
    },
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    }
  };
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: bridge
  };
  globalThis.rjMusmul = bridge;
  return { doc, overlayEvents };
}

test('titlebar displays Musmul, nav is progressive (deck+settings only), and HUD stays minimal', () => {
  const { doc } = setupDom();
  const brand = doc.getElementById('appTitleBrand');
  assert.ok(brand);
  assert.equal(brand.textContent.trim(), 'Musmul');

  const navRoutes = doc
    .querySelectorAll('.nav-btn[data-route]')
    .map((el) => el.getAttribute('data-route'));
  assert.deepEqual(navRoutes, ['deck', 'settings']);

  const hudPills = doc.querySelectorAll('#hudFooter .status-pill');
  assert.ok(hudPills.length <= 3, `Expected <= 3 HUD pills, got ${hudPills.length}`);
});

test('router switches routes cleanly and notifies overlay state for non-deck views', async () => {
  const { doc, overlayEvents } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo, setModalOverlayDelta } = await import('../../frontend/router.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(doc.getElementById('appVersionTag').textContent, 'v0.1.0-dev.0');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Deck');

  navigateTo('settings');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Settings');
  assert.equal(doc.getElementById('diagDb').textContent, 'WAL / v1');

  navigateTo('deck');
  await setModalOverlayDelta(1);
  await setModalOverlayDelta(-1);

  assert.equal(overlayEvents[0], false);
  assert.ok(overlayEvents.includes(true));
  assert.equal(overlayEvents[overlayEvents.length - 1], false);
});

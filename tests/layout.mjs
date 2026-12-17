import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(EXT, 'tests', 'artifacts');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PORT = 8772;
const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${(req.headers.host ?? '').split(':')[0]} page</title></head><body><h1>${req.headers.host}</h1></body></html>`);
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-site-blocker-layout-'));
const args = [
  `--disable-extensions-except=${EXT}`,
  `--load-extension=${EXT}`,
  `--host-resolver-rules=MAP *.distract.test 127.0.0.1, MAP distract.test 127.0.0.1, MAP *.other.test 127.0.0.1, MAP other.test 127.0.0.1, MAP *.safe.test 127.0.0.1, MAP safe.test 127.0.0.1`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1400,1100'
];

async function launch() {
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium', headless: true, viewport: null, args
  });
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker');
  return { context, sw };
}

async function waitFor(fn, { timeout = 5000, interval = 50, message = 'condition' } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${message}`);
}

const { context, sw } = await launch();
const extId = new URL(sw.url()).host;
const baseUrl = `chrome-extension://${extId}`;
const errors = [];
const watch = (page, name) => {
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console: ${m.text()}`); });
};

const safePage = await context.newPage();
watch(safePage, 'safePage');
await safePage.goto(`http://www.safe.test:${PORT}/`, { waitUntil: 'domcontentloaded' });

// Helper page for state setup.
const helper = await context.newPage();
await helper.goto(`${baseUrl}/popup/popup.html`);
await waitFor(() => helper.evaluate(() => document.documentElement.dataset.ready === 'true'), { message: 'helper ready' });

const initial = ['stackoverflow.com', 'reddit.com', 'youtube.com', 'x.com', 'mercadolibre.com.ar', 'bbc.co.uk', 'example.com'];
for (const site of initial) {
  const r = await helper.evaluate((s) => chrome.runtime.sendMessage({ type: 'ADD_SITE', site: s }), site);
  assert.equal(r.ok, true, `add ${site}`);
  assert.equal(r.added, true, `added ${site}`);
}
const stored = await sw.evaluate(() => chrome.storage.local.get(['enabled', 'sites']));
assert.deepEqual(stored.sites, [...initial].sort((a, b) => a.localeCompare(b, 'es')));
assert.equal(stored.enabled, true);
assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length, 7);

/* ── Real popup layout with many sites ─────────────────────────────── */

const cdp = await context.newCDPSession(helper);
const targets = new Map();
cdp.on('Target.targetCreated', (e) => targets.set(e.targetInfo.targetId, e.targetInfo));
cdp.on('Target.targetInfoChanged', (e) => targets.set(e.targetInfo.targetId, e.targetInfo));
cdp.on('Target.targetDestroyed', (e) => targets.delete(e.targetId));
await cdp.send('Target.setDiscoverTargets', { discover: true });

class Popup {
  constructor(targetId, sessionId) {
    this.sessionId = sessionId;
    this.nextId = 1;
    this.pending = new Map();
    this.onMessage = (event) => {
      if (event.sessionId !== this.sessionId) return;
      const msg = JSON.parse(event.message);
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message)); else waiter.resolve(msg.result);
    };
    cdp.on('Target.receivedMessageFromTarget', this.onMessage);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      cdp.send('Target.sendMessageToTarget', { sessionId: this.sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  }
  async screenshot(name) {
    await sleep(400);
    const r = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
  }
  async close() {
    cdp.off('Target.receivedMessageFromTarget', this.onMessage);
    await cdp.send('Target.detachFromTarget', { sessionId: this.sessionId }).catch(() => {});
  }
}

async function openActionPopup(activePage) {
  await activePage.bringToFront();
  await sleep(150);
  const before = new Set([...targets.values()].filter((t) => t.url.startsWith(`${baseUrl}/popup/popup.html`)).map((t) => t.targetId));
  await sw.evaluate(() => chrome.action.openPopup());
  const target = await waitFor(() => [...targets.values()].find((t) => t.url.startsWith(`${baseUrl}/popup/popup.html`) && !before.has(t.targetId)), { message: 'popup target' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const popup = new Popup(target.targetId, sessionId);
  await waitFor(() => popup.eval(`document.documentElement.dataset.ready === 'true' && document.getAnimations().every((a) => a.playState === 'finished')`), { message: 'popup ready + animations done' });
  return popup;
}

const metricsExpr = `JSON.stringify((() => {
  const footer = document.querySelector('.footer').getBoundingClientRect();
  const list = document.getElementById('site-list');
  const action = document.getElementById('current-action').getBoundingClientRect();
  const card = document.getElementById('current-card').getBoundingClientRect();
  return {
    innerWidth, innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    bodyScrollHeight: document.body.scrollHeight,
    footerBottom: Math.round(footer.bottom), footerTop: Math.round(footer.top),
    listHidden: list.hidden, listClientHeight: list.clientHeight, listScrollHeight: list.scrollHeight,
    sites: [...list.querySelectorAll('.site-name')].map((n) => n.textContent),
    actionText: document.getElementById('current-action').textContent,
    actionRight: Math.round(action.right), actionWidth: Math.round(action.width), cardRight: Math.round(card.right), cardWidth: Math.round(card.width),
    domain: document.getElementById('current-domain').textContent,
    meta: document.getElementById('current-meta').textContent,
    paused: document.getElementById('hero').classList.contains('is-paused'),
    noteHidden: document.getElementById('list-paused-note').hidden,
    avatarLetters: [...document.querySelectorAll('.site-avatar')].map((n) => n.textContent),
    count: document.getElementById('site-count').textContent
  };
})())`;

let popup = await openActionPopup(safePage);
let metrics = JSON.parse(await popup.eval(metricsExpr));
console.log(`Active + 7 sites: ${metrics.scrollHeight}px tall, list ${metrics.listClientHeight}/${metrics.listScrollHeight}px`);
assert.equal(metrics.scrollWidth, metrics.innerWidth, 'no horizontal overflow');
assert.ok(metrics.scrollHeight <= 600, 'content fits Chrome popup max height');
assert.ok(metrics.listScrollHeight > metrics.listClientHeight, 'site list scrolls internally');
assert.deepEqual(metrics.sites, [...initial].sort((a, b) => a.localeCompare(b, 'es')));
assert.equal(metrics.actionText, 'Bloquear este sitio');
assert.equal(metrics.count, '7');
assert.ok(metrics.actionRight <= metrics.cardRight, 'action stays inside card');
await popup.screenshot('popup-many-active.png');

// Scroll the list to the bottom and make sure the last site is reachable.
await popup.eval(`(() => { const l = document.getElementById('site-list'); l.scrollTop = l.scrollHeight; return true; })()`);
await popup.screenshot('popup-many-scrolled.png');

// Pause with many sites: note appears, layout must still fit.
await popup.eval(`(() => { document.getElementById('global-toggle').click(); return true; })()`);
await waitFor(async () => JSON.parse(await popup.eval(metricsExpr)).paused, { message: 'paused render' });
await sleep(300);
metrics = JSON.parse(await popup.eval(metricsExpr));
console.log(`Paused + 7 sites: ${metrics.scrollHeight}px tall, no horizontal overflow`);
assert.equal(metrics.paused, true);
assert.equal(metrics.noteHidden, false);
assert.equal(metrics.scrollWidth, metrics.innerWidth, 'paused: no horizontal overflow');
assert.ok(metrics.scrollHeight <= 600, 'paused: content fits Chrome popup max height');
assert.equal(metrics.actionText, 'Añadir a la lista');
assert.ok(metrics.actionRight <= metrics.cardRight, 'paused: action stays inside card');
await popup.screenshot('popup-many-paused.png');
await popup.eval('window.close(); true').catch(() => {});
await popup.close().catch(() => {});
await sleep(200);

/* ── Direct popup page: keyboard + accessible names + typing ──────── */

const direct = await context.newPage();
watch(direct, 'direct');
await direct.setViewportSize({ width: 376, height: 600 });
await direct.goto(`${baseUrl}/popup/popup.html`);
await waitFor(() => direct.evaluate(() => document.documentElement.dataset.ready === 'true'), { message: 'direct popup ready' });
await sleep(300);

const directLayout = () => direct.evaluate(() => {
  const footer = document.querySelector('.footer').getBoundingClientRect();
  return {
    innerWidth, innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    footerBottom: Math.round(footer.bottom)
  };
});
let dl = await directLayout();
console.log('Direct 376x600 paused + 7 sites:', JSON.stringify(dl));
assert.equal(dl.innerWidth, 376);
assert.equal(dl.innerHeight, 600);
assert.ok(dl.scrollHeight <= 600, 'direct 600: paused + 7 sites fits without outer scroll');
assert.ok(dl.footerBottom <= 600, 'direct 600: footer visible');
await direct.screenshot({ path: path.join(SHOTS, 'popup-600-paused-7-sites.png') });

assert.equal(await direct.getAttribute('html', 'lang'), 'es');
const toggle = direct.getByRole('switch', { name: 'Bloqueo global' });
assert.equal(await toggle.count(), 1);
assert.equal(await toggle.isChecked(), false, 'paused from real popup test');
// Focus + Space toggles the switch natively.
await toggle.focus();
await direct.keyboard.press('Space');
await waitFor(() => direct.evaluate(() => !document.getElementById('hero').classList.contains('is-paused')), { message: 'keyboard resume' });
await sleep(300);
assert.equal(await toggle.isChecked(), true);
dl = await directLayout();
console.log('Direct 376x600 active + 7 sites:', JSON.stringify(dl));
assert.ok(dl.scrollHeight <= 600, 'direct 600: active + 7 sites fits without outer scroll');
assert.ok(dl.footerBottom <= 600, 'direct 600: footer visible when active');
await direct.screenshot({ path: path.join(SHOTS, 'popup-600-active-7-sites.png') });
let state = await sw.evaluate(() => chrome.storage.local.get(['enabled', 'sites']));
assert.equal(state.enabled, true);
assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length, 7);
assert.equal(await direct.evaluate(() => document.activeElement?.id), 'global-toggle', 'focus stays on switch after Space');
await direct.keyboard.press('Space');
await waitFor(() => direct.evaluate(() => document.getElementById('hero').classList.contains('is-paused')), { message: 'keyboard pause' });
assert.equal(await toggle.isChecked(), false);
assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length, 0);
await direct.keyboard.press('Space');
await waitFor(() => direct.evaluate(() => !document.getElementById('hero').classList.contains('is-paused')), { message: 'keyboard resume again' });
assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length, 7);

// Accessible names for form controls.
const input = direct.getByRole('textbox', { name: 'Añadir un sitio' });
assert.equal(await input.count(), 1);
assert.equal(await input.getAttribute('placeholder'), 'ej. youtube.com');
assert.equal(await direct.getByRole('button', { name: 'Añadir', exact: true }).count(), 1);
const removeNames = await direct.locator('.remove-btn').evaluateAll((btns) => btns.map((b) => b.getAttribute('aria-label')));
assert.equal(removeNames.length, 7);
assert.ok(removeNames.some((n) => n === 'Quitar youtube.com de la lista'));
assert.equal(await direct.getByRole('button', { name: 'Quitar youtube.com de la lista' }).count(), 1);

// Real keyboard typing + Enter adds a site, keeps focus, clears the field.
await input.focus();
await direct.keyboard.type('https://www.distract.test/some/path?x=1');
await direct.keyboard.press('Enter');
await waitFor(() => direct.evaluate(() => [...document.querySelectorAll('.site-name')].some((n) => n.textContent === 'distract.test')), { message: 'site added with keyboard' });
assert.equal(await input.inputValue(), '');
assert.equal(await direct.evaluate(() => document.activeElement?.id), 'site-input');
assert.equal(await direct.evaluate(() => document.querySelectorAll('.site-item').length), 8);
state = await sw.evaluate(() => chrome.storage.local.get(['enabled', 'sites']));
assert.ok(state.sites.includes('distract.test'));
assert.equal((await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length, 8);
await direct.screenshot({ path: path.join(SHOTS, 'popup-direct-8-sites.png'), fullPage: true });

// Keyboard: Tab from input reaches the Añadir button and then the first remove button.
await input.focus();
await direct.keyboard.press('Tab');
assert.equal(await direct.evaluate(() => document.activeElement?.id), 'add-button');
await direct.keyboard.press('Tab');
assert.equal(await direct.evaluate(() => document.activeElement?.className), 'remove-btn');
await direct.keyboard.press('Tab');
assert.equal(await direct.evaluate(() => document.activeElement?.className), 'remove-btn');

assert.deepEqual(errors, [], 'no page errors');
console.log('Layout, keyboard and accessibility checks passed.');
await direct.close();
await helper.close();
await context.close();

/* ── Persistence across a full browser restart (same profile) ─────── */

const second = await launch();
const sw2 = second.sw;
const context2 = second.context;
const persisted = await sw2.evaluate(() => chrome.storage.local.get(['enabled', 'sites']));
assert.equal(persisted.enabled, true);
assert.ok(persisted.sites.includes('distract.test'));
const rulesAfterRestart = await waitFor(async () => {
  const rules = await sw2.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  return rules.length === persisted.sites.length ? rules : null;
}, { message: 'rules restored after restart' });
assert.equal(rulesAfterRestart.length, 8);

const page2 = await context2.newPage();
await page2.goto(`http://www.distract.test:${PORT}/after-restart`, { waitUntil: 'domcontentloaded' }).catch(() => {});
await sleep(400);
assert.match(page2.url(), /\/blocked\/blocked\.html\?site=www\.distract\.test/);
assert.equal(await page2.locator('#site-name').textContent(), `www.distract.test:${PORT}`);
console.log('Persistence after restart passed. Blocked URL:', page2.url());

await context2.close();
server.close();

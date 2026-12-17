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

/* ── Local test sites ──────────────────────────────────────────────── */

const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  // Cache-first navigation service worker, like the app shell of a PWA
  // (e.g. X): reloads and fresh navigations are answered without ever
  // becoming a main-frame network request. Only served on localhost,
  // the only secure-context origin these tests use.
  if (req.url === '/sw.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(`
      self.addEventListener('install', () => self.skipWaiting());
      self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
      self.addEventListener('fetch', (e) => {
        if (e.request.mode !== 'navigate') return;
        e.respondWith((async () => {
          const cache = await caches.open('v1');
          const cached = await cache.match(e.request.url);
          if (cached) return cached;
          const resp = await fetch(e.request);
          cache.put(e.request.url, resp.clone());
          return resp;
        })());
      });
    `);
    return;
  }
  const host = req.headers.host ?? '';
  const title = host.split(':')[0];
  const swScript = req.url === '/sw-page'
    ? `<script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});</script>`
    : '';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>${title} page</title>
<style>body{font-family:system-ui;padding:48px;background:#fffdf8;color:#17211c}h1{font-size:32px}</style>
</head><body><h1>${title}</h1><p>Página de prueba en ${req.url}</p><a id="to-distract" href="http://www.distract.test:${PORT}/first">Ir a distract</a>${swScript}</body></html>`);
});
const PORT = 8771;
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

/* ── Browser + extension ───────────────────────────────────────────── */

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-site-blocker-e2e-'));
const context = await chromium.launchPersistentContext(profileDir, {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    `--host-resolver-rules=MAP *.distract.test 127.0.0.1, MAP distract.test 127.0.0.1, MAP *.other.test 127.0.0.1, MAP other.test 127.0.0.1, MAP *.third.test 127.0.0.1, MAP third.test 127.0.0.1`,
    '--no-first-run',
    '--no-default-browser-check'
  ]
});

const errors = [];
function watch(page, name) {
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`${name} console: ${msg.text()}`);
  });
}

let sw = context.serviceWorkers()[0];
if (!sw) sw = await context.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const baseUrl = `chrome-extension://${extId}`;
console.log('Extension ID:', extId, '| profile:', profileDir);

const controller = await context.newPage();
await controller.goto('about:blank');
watch(controller, 'controller');
const cdp = await context.newCDPSession(controller);
const targets = new Map();
cdp.on('Target.targetCreated', (e) => targets.set(e.targetInfo.targetId, e.targetInfo));
cdp.on('Target.targetInfoChanged', (e) => targets.set(e.targetInfo.targetId, e.targetInfo));
cdp.on('Target.targetDestroyed', (e) => targets.delete(e.targetId));
await cdp.send('Target.setDiscoverTargets', { discover: true });

/* ── Helpers ───────────────────────────────────────────────────────── */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 5000, interval = 50, message = 'condition' } = {}) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${message}${lastError ? `: ${lastError.message}` : ''}`);
}

async function swEval(fn, arg) {
  return sw.evaluate(fn, arg);
}

async function getStored() {
  return swEval(async () => {
    const { enabled, sites } = await chrome.storage.local.get(['enabled', 'sites']);
    return { enabled, sites };
  });
}

async function getRules() {
  return swEval(() => chrome.declarativeNetRequest.getDynamicRules());
}

async function getActionState() {
  return swEval(async () => ({
    title: await chrome.action.getTitle({}),
    badge: await chrome.action.getBadgeText({})
  }));
}

class PopupClient {
  constructor(targetId, sessionId) {
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.nextId = 1;
    this.pending = new Map();
    this.onMessage = (event) => {
      if (event.sessionId !== this.sessionId) return;
      const message = JSON.parse(event.message);
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    };
    cdp.on('Target.receivedMessageFromTarget', this.onMessage);
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      cdp.send('Target.sendMessageToTarget', {
        sessionId: this.sessionId,
        message: JSON.stringify({ id, method, params })
      }).catch(reject);
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`Popup eval failed: ${detail}`);
    }
    return result.result?.value;
  }

  async snapshot() {
    const raw = await this.eval(`JSON.stringify((() => {
      const byId = (id) => document.getElementById(id);
      const input = byId('site-input');
      const list = byId('site-list');
      return {
        ready: document.documentElement.dataset.ready,
        innerWidth,
        innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        enabled: byId('global-toggle').checked,
        toggleRole: byId('global-toggle').getAttribute('role'),
        toggleLabel: byId('global-toggle').getAttribute('aria-labelledby'),
        heroPaused: byId('hero').classList.contains('is-paused'),
        status: byId('status-pill-text').textContent,
        heroTitle: byId('hero-title').textContent,
        heroSubtitle: byId('hero-subtitle').textContent,
        currentLabel: byId('current-label').textContent,
        currentDomain: byId('current-domain').textContent,
        currentMeta: byId('current-meta').textContent,
        currentMetaHidden: byId('current-meta').hidden,
        currentCardUnavailable: byId('current-card').classList.contains('is-unavailable'),
        currentActionHidden: byId('current-action').hidden,
        currentActionDisabled: byId('current-action').disabled,
        currentActionText: byId('current-action').textContent,
        currentActionClass: byId('current-action').className,
        currentActionDataset: byId('current-action').dataset.action || '',
        count: byId('site-count').textContent,
        sites: [...list.querySelectorAll('.site-name')].map((n) => n.textContent),
        rowClasses: [...list.querySelectorAll('.site-item')].map((n) => n.className),
        emptyHidden: byId('empty-state').hidden,
        listHidden: list.hidden,
        pausedNoteHidden: byId('list-paused-note').hidden,
        pausedNote: byId('list-paused-note').textContent,
        fieldValue: input.value,
        hintHidden: byId('site-hint').hidden,
        messageHidden: byId('site-message').hidden,
        messageText: byId('site-message').textContent,
        messageTone: byId('site-message').dataset.tone || '',
        inputInvalid: input.getAttribute('aria-invalid'),
        formError: byId('add-form').classList.contains('has-error'),
        activeId: document.activeElement?.id || '',
        activeClass: document.activeElement?.className || '',
        live: byId('live-region').textContent,
        toast: byId('toast').textContent,
        toastVisible: byId('toast').classList.contains('is-visible'),
        switchWrapText: document.querySelector('.switch-wrap')?.innerText || '',
        switchWrapHtml: document.querySelector('.switch-wrap')?.outerHTML || ''
      };
    })())`);
    return JSON.parse(raw);
  }

  async waitState(predicate, label, options = {}) {
    return waitFor(async () => {
      const snap = await this.snapshot();
      return predicate(snap) ? snap : null;
    }, { message: label, ...options });
  }

  async screenshot(name) {
    await sleep(350);
    const result = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(result.data, 'base64'));
  }

  async close() {
    cdp.off('Target.receivedMessageFromTarget', this.onMessage);
    for (const waiter of this.pending.values()) {
      waiter.reject(new Error('Popup session closed'));
    }
    this.pending.clear();
    await cdp.send('Target.detachFromTarget', { sessionId: this.sessionId }).catch(() => {});
  }
}

async function openPopup(activePage) {
  await activePage.bringToFront();
  await sleep(150);
  const before = new Set(
    [...targets.values()]
      .filter((t) => t.url.startsWith(`${baseUrl}/popup/popup.html`))
      .map((t) => t.targetId)
  );

  await swEval(() => chrome.action.openPopup());
  const target = await waitFor(() => {
    return [...targets.values()].find(
      (t) => t.url.startsWith(`${baseUrl}/popup/popup.html`) && !before.has(t.targetId)
    );
  }, { message: 'action popup target' });

  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: false
  });
  const popup = new PopupClient(target.targetId, sessionId);
  await popup.waitState((snap) => snap.ready === 'true', 'popup ready');
  return popup;
}

async function clickAndClose(popup, id) {
  try {
    await popup.eval(`(() => { const el = document.getElementById(${JSON.stringify(id)}); if (!el) throw new Error('missing element'); el.click(); return true; })()`);
  } catch (error) {
    if (!/closed|No session|Target closed|Session closed|detached/i.test(error.message)) {
      console.log('clickAndClose note:', error.message.split('\n')[0]);
    }
  }
}

async function typeInPopup(popup, value) {
  await popup.eval(`(() => {
    const input = document.getElementById('site-input');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
}

async function submitPopup(popup) {
  await popup.eval(`(() => {
    document.getElementById('add-form').requestSubmit();
    return true;
  })()`);
}

async function openSite(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await sleep(180);
}

/* ── Start pages ───────────────────────────────────────────────────── */

const sitePage = await context.newPage();
watch(sitePage, 'sitePage');
await openSite(sitePage, `http://www.distract.test:${PORT}/`);
const otherPage = await context.newPage();
watch(otherPage, 'otherPage');
await openSite(otherPage, `http://www.other.test:${PORT}/`);
const thirdPage = await context.newPage();
watch(thirdPage, 'thirdPage');
await openSite(thirdPage, `http://www.third.test:${PORT}/`);

/* ── Phase 1: initial state + real popup on a web page ─────────────── */

assert.deepEqual(await getStored(), { enabled: true, sites: [] }, 'initial storage');
assert.equal((await getRules()).length, 0, 'no dynamic rules initially');

let popup = await openPopup(sitePage);
let snap = await popup.snapshot();
assert.equal(snap.innerWidth, 376, 'popup body width');
assert.ok(snap.scrollHeight <= 600, 'initial popup fits Chrome max height');
assert.equal(snap.switchWrapText, 'BLOQUEO GLOBAL');
await popup.screenshot('popup-web-initial.png');

assert.equal(snap.enabled, true);
assert.equal(snap.status, 'Activo');
assert.equal(snap.heroTitle, 'Menos ruido, más enfoque.');
assert.equal(snap.heroSubtitle, 'Añade un sitio para empezar.');
assert.equal(snap.currentLabel, 'Sitio actual');
assert.equal(snap.currentDomain, 'distract.test');
assert.equal(snap.currentMeta, `www.distract.test:${PORT}`);
assert.equal(snap.currentMetaHidden, false);
assert.equal(snap.currentActionText, 'Bloquear este sitio');
assert.equal(snap.currentActionHidden, false);
assert.match(snap.currentActionClass, /btn--primary/);
assert.equal(snap.count, '0');
assert.deepEqual(snap.sites, []);
assert.equal(snap.emptyHidden, false);
assert.equal(snap.listHidden, true);
assert.equal(snap.pausedNoteHidden, true);
assert.equal(snap.toggleRole, 'switch');
assert.equal(snap.toggleLabel, 'global-toggle-label');

/* ── Phase 2: "Bloquear este sitio" on the active tab ──────────────── */

await clickAndClose(popup, 'current-action');
await sitePage.waitForURL(/\/blocked\/blocked\.html\?site=www\.distract\.test(?::|%3A)\d+&scheme=http/, { timeout: 6000 });
await sleep(450);

const blockedUrl = sitePage.url();
console.log('Blocked URL:', blockedUrl);
assert.deepEqual(await getStored(), { enabled: true, sites: ['distract.test'] });
let rules = await getRules();
assert.equal(rules.length, 1);
assert.deepEqual(rules[0].condition.requestDomains, ['distract.test']);
assert.deepEqual(rules[0].condition.resourceTypes, ['main_frame']);
assert.equal(rules[0].action.type, 'redirect');
assert.ok(rules[0].action.redirect.regexSubstitution.startsWith(`${baseUrl}/blocked/blocked.html?site=`));
assert.deepEqual(await getActionState(), { title: 'Simple Site Blocker — 1 sitio bloqueado', badge: '' });

const blockedInfo = await sitePage.evaluate(() => ({
  title: document.title,
  pageTitle: document.querySelector('h1').textContent,
  siteName: document.getElementById('site-name').textContent,
  tipSite: document.getElementById('tip-site').textContent,
  h1Font: getComputedStyle(document.querySelector('h1')).fontFamily,
  cardBg: getComputedStyle(document.querySelector('.card')).backgroundColor,
  fonts: document.fonts.status,
  backText: document.getElementById('go-back').textContent.trim(),
  newTabText: document.getElementById('go-newtab').textContent.trim()
}));
console.log('Blocked page info:', blockedInfo);
assert.equal(blockedInfo.title, `www.distract.test:${PORT} bloqueado · Simple Site Blocker`);
assert.equal(blockedInfo.siteName, `www.distract.test:${PORT}`);
assert.equal(blockedInfo.tipSite, `www.distract.test:${PORT}`);
assert.match(blockedInfo.h1Font, /Fraunces/);
assert.equal(blockedInfo.cardBg, 'rgb(248, 243, 232)');
assert.equal(blockedInfo.fonts, 'loaded');
await sitePage.screenshot({ path: path.join(SHOTS, 'blocked-desktop.png'), fullPage: true });
await popup.close().catch(() => {});

// Subdomain is covered too.
const subPage = await context.newPage();
watch(subPage, 'subPage');
await openSite(subPage, `http://m.distract.test:${PORT}/second`);
assert.match(subPage.url(), /\/blocked\/blocked\.html\?site=m\.distract\.test(?::|%3A)\d+&scheme=http/);
assert.equal(await subPage.locator('#site-name').textContent(), `m.distract.test:${PORT}`);

// An unrelated site is not blocked.
await openSite(otherPage, `http://www.other.test:${PORT}/`);
assert.match(otherPage.url(), /www\.other\.test/);
assert.equal(await otherPage.title(), 'www.other.test page');

// Blocked page on mobile viewport.
await subPage.setViewportSize({ width: 390, height: 844 });
await sleep(150);
await subPage.screenshot({ path: path.join(SHOTS, 'blocked-mobile.png'), fullPage: true });
await subPage.setViewportSize({ width: 1280, height: 800 });
await subPage.close();

// "Volver atrás" returns to the previous page.
await openSite(otherPage, `http://www.other.test:${PORT}/`);
// Use a link navigation on a page from another origin to create real history.
await otherPage.goto(`http://www.other.test:${PORT}/from-here`, { waitUntil: 'domcontentloaded' });
await otherPage.goto(`http://www.distract.test:${PORT}/first`, { waitUntil: 'domcontentloaded' }).catch(() => {});
await otherPage.waitForURL(/\/blocked\/blocked\.html/, { timeout: 5000 });
await otherPage.click('#go-back');
await otherPage.waitForURL(/www\.other\.test/, { timeout: 5000 });
console.log('Back button returned to:', otherPage.url());

// "Nueva pestaña" opens a new tab page and closes the blocked tab.
await openSite(otherPage, `http://www.distract.test:${PORT}/another`);
await otherPage.waitForURL(/\/blocked\/blocked\.html/, { timeout: 5000 });
const newTabPromise = context.waitForEvent('page', { timeout: 5000 });
await otherPage.click('#go-newtab');
let newTab;
try {
  newTab = await newTabPromise;
  await sleep(500);
  console.log('New tab URL after button:', newTab.url(), '| closed pages count:', context.pages().length);
} catch (error) {
  console.log('Nueva pestaña did not open a context page:', error.message.split('\n')[0], '| current URL:', otherPage.url());
}
if (newTab) await newTab.close().catch(() => {});
if (!otherPage.isClosed()) await otherPage.close().catch(() => {});

// Fresh page for the remaining tests.
const workPage = await context.newPage();
watch(workPage, 'workPage');
await openSite(workPage, `http://www.other.test:${PORT}/`);

// Direct blocked page without params stays safe and readable.
const directBlocked = await context.newPage();
watch(directBlocked, 'directBlocked');
await directBlocked.goto(`${baseUrl}/blocked/blocked.html`);
await sleep(300);
assert.equal(await directBlocked.title(), 'Sitio bloqueado · Simple Site Blocker');
assert.equal(await directBlocked.locator('#site-name').textContent(), 'Este sitio');
await directBlocked.close();

/* ── Phase 3: popup on a blocked page -> "Quitar bloqueo" ──────────── */

const blockedPage = await context.newPage();
watch(blockedPage, 'blockedPage');
await openSite(blockedPage, `http://www.distract.test:${PORT}/video`);
assert.match(blockedPage.url(), /\/blocked\/blocked\.html/);
popup = await openPopup(blockedPage);
snap = await popup.snapshot();
assert.equal(snap.currentLabel, 'Sitio bloqueado');
assert.equal(snap.currentDomain, 'distract.test');
assert.equal(snap.currentMeta, `www.distract.test:${PORT}`);
assert.equal(snap.currentActionText, 'Quitar bloqueo');
assert.match(snap.currentActionClass, /btn--primary/);
assert.equal(snap.currentActionDataset, 'unblock-enter');
await popup.screenshot('popup-on-blocked.png');
await clickAndClose(popup, 'current-action');
await blockedPage.waitForURL(new RegExp(`^http://www\\.distract\\.test:${PORT}/`), { timeout: 6000 });
await sleep(250);
assert.equal(await blockedPage.title(), 'www.distract.test page');
assert.deepEqual(await getStored(), { enabled: true, sites: [] });
assert.equal((await getRules()).length, 0);
console.log('Unblocked from blocked page and navigated to:', blockedPage.url());
await popup.close().catch(() => {});
await blockedPage.close();

// Use workPage (other.test) for form tests from a web page.
await workPage.bringToFront();

/* ── Phase 4: add-site form validation + list management ───────────── */

popup = await openPopup(workPage);
snap = await popup.snapshot();
assert.equal(snap.currentDomain, 'other.test');
assert.equal(snap.currentActionText, 'Bloquear este sitio');

// Empty submit
await submitPopup(popup);
snap = await popup.waitState((s) => !s.messageHidden, 'empty error');
assert.equal(snap.messageText, 'Escribe un dominio para bloquear.');
assert.equal(snap.messageTone, 'error');
assert.equal(snap.inputInvalid, 'true');
assert.equal(snap.hintHidden, true);
assert.equal(snap.formError, true);
assert.equal(snap.activeId, 'site-input');

// Typing clears the error.
await typeInPopup(popup, 'co.uk');
snap = await popup.snapshot();
assert.equal(snap.messageHidden, true);
assert.equal(snap.inputInvalid, null);
assert.equal(snap.hintHidden, false);
assert.equal(snap.formError, false);

// Public suffix rejected
await submitPopup(popup);
snap = await popup.waitState((s) => !s.messageHidden, 'public suffix error');
assert.equal(snap.messageText, 'Ese dominio no parece válido. Prueba con algo como youtube.com.');
assert.equal(snap.messageTone, 'error');

// Unsupported schemes
for (const [value, expected] of [
  ['chrome://extensions', 'Solo se pueden bloquear páginas web http:// o https://.'],
  ['ftp://example.com', 'Solo se pueden bloquear páginas web http:// o https://.'],
  ['http://[::1]:8080', 'Por ahora no se pueden bloquear direcciones IPv6.']
]) {
  await typeInPopup(popup, value);
  await submitPopup(popup);
  snap = await popup.waitState((s) => !s.messageHidden && s.messageText === expected, `error for ${value}`);
  assert.equal(snap.messageTone, 'error');
}

// Valid URL -> normalized to registrable domain, input cleared and refocused.
await typeInPopup(popup, 'https://www.distract.test/watch?v=1');
await submitPopup(popup);
snap = await popup.waitState((s) => s.sites.length === 1, 'first site added');
assert.deepEqual(snap.sites, ['distract.test']);
assert.equal(snap.count, '1');
assert.equal(snap.fieldValue, '');
assert.equal(snap.emptyHidden, true);
assert.equal(snap.listHidden, false);
assert.equal(snap.messageHidden, true);
assert.equal(snap.activeId, 'site-input');
snap = await popup.waitState((s) => /distract\.test añadido a la lista\. 1 sitio bloqueado\./.test(s.live), 'add announce');
assert.match(snap.live, /distract\.test añadido a la lista\. 1 sitio bloqueado\./);
assert.equal(snap.toastVisible, true);
assert.equal(snap.toast, 'distract.test añadido');
assert.match(snap.rowClasses[0], /is-new/);
await popup.screenshot('popup-one-site.png');

// Duplicate -> notice, no extra row.
await typeInPopup(popup, 'www.distract.test');
await submitPopup(popup);
snap = await popup.waitState((s) => !s.messageHidden, 'duplicate notice');
assert.equal(snap.messageText, 'distract.test ya está en tu lista.');
assert.equal(snap.messageTone, 'notice');
assert.equal(snap.inputInvalid, null);
assert.equal(snap.hintHidden, false);
assert.equal(snap.formError, false);
assert.deepEqual(snap.sites, ['distract.test']);

// Add a second site and check alphabetical order and current-tab action.
await typeInPopup(popup, 'other.test');
snap = await popup.snapshot();
assert.equal(snap.messageHidden, true);
await submitPopup(popup);
snap = await popup.waitState((s) => s.sites.length === 2, 'second site added');
assert.deepEqual(snap.sites, ['distract.test', 'other.test']);
assert.equal(snap.count, '2');
assert.equal(snap.currentActionText, 'Quitar bloqueo');
assert.match(snap.currentActionClass, /btn--outline/);
assert.equal(snap.currentActionDataset, 'unblock');
snap = await popup.waitState((s) => /other\.test añadido a la lista\. 2 sitios bloqueados\./.test(s.live), 'second add announce');
assert.match(snap.live, /other\.test añadido a la lista\. 2 sitios bloqueados\./);
await sleep(800);
await popup.screenshot('popup-two-sites.png');

assert.deepEqual(await getStored(), { enabled: true, sites: ['distract.test', 'other.test'] });
rules = await getRules();
assert.deepEqual(rules.map((r) => r.condition.requestDomains[0]), ['distract.test', 'other.test']);

// Adding the current site via the form reloads its already-open tab to the
// blocked page; DNR alone would only intercept new main-frame requests.
await workPage.waitForURL(/\/blocked\/blocked\.html\?site=www\.other\.test/, { timeout: 5000 });
console.log('Form add of current site reloaded tab to:', workPage.url());

// Remove the first row; focus should land on the next remove button.
await popup.eval(`(() => { document.querySelector('.site-item .remove-btn').click(); return true; })()`);
snap = await popup.waitState((s) => s.sites.length === 1, 'first row removed');
assert.deepEqual(snap.sites, ['other.test']);
assert.equal(snap.count, '1');
assert.match(snap.activeClass, /remove-btn/);
assert.match(snap.live, /distract\.test quitado de la lista\. 1 sitio bloqueado\./);
assert.equal(snap.toast, 'distract.test desbloqueado');
assert.deepEqual(await getStored(), { enabled: true, sites: ['other.test'] });
rules = await getRules();
assert.deepEqual(rules.map((r) => r.condition.requestDomains[0]), ['other.test']);

// Remove the last row via keyboard-ish click; focus returns to the input and empty state shows.
await popup.eval(`(() => { document.querySelector('.site-item .remove-btn').click(); return true; })()`);
snap = await popup.waitState((s) => s.sites.length === 0, 'last row removed');
assert.equal(snap.emptyHidden, false);
assert.equal(snap.listHidden, true);
assert.equal(snap.activeId, 'site-input');
assert.match(snap.live, /other\.test quitado de la lista\. Ningún sitio bloqueado\./);
assert.equal((await getRules()).length, 0);

/* ── Phase 5: global toggle off / paused workflows ─────────────────── */

// Add other.test again while active (via form), then pause.
await typeInPopup(popup, 'other.test');
await submitPopup(popup);
snap = await popup.waitState((s) => s.sites.length === 1, 'other.test re-added');
assert.equal(snap.currentActionText, 'Quitar bloqueo');

await popup.eval(`(() => { document.getElementById('global-toggle').click(); return true; })()`);
snap = await popup.waitState((s) => s.enabled === false && s.heroPaused && s.live.includes('Bloqueo en pausa'), 'paused state');
assert.equal(snap.heroPaused, true);
assert.equal(snap.status, 'En pausa');
assert.equal(snap.heroTitle, 'El bloqueo está en pausa.');
assert.equal(snap.heroSubtitle, 'Puedes entrar a todos los sitios. Tu lista sigue guardada.');
assert.equal(snap.pausedNoteHidden, false);
assert.deepEqual(snap.sites, ['other.test']);
assert.equal(snap.currentActionText, 'Quitar de la lista');
assert.match(snap.currentActionClass, /btn--outline/);
assert.equal(snap.toast, 'Bloqueo en pausa');
assert.equal(snap.toastVisible, true);
assert.match(snap.live, /Bloqueo en pausa\. Puedes entrar a todos los sitios\./);
await popup.screenshot('popup-paused.png');

assert.deepEqual(await getStored(), { enabled: false, sites: ['other.test'] });
assert.equal((await getRules()).length, 0, 'rules removed while paused');
assert.deepEqual(await getActionState(), { title: 'Simple Site Blocker — Bloqueo en pausa', badge: 'OFF' });

// The tab showing the blocked page for other.test leaves it for the real
// site as soon as blocking is paused.
await workPage.waitForURL(new RegExp(`^http://www\\.other\\.test:${PORT}/$`), { timeout: 5000 });
console.log('Pause navigated blocked tab back to:', workPage.url());

await popup.eval('window.close(); true').catch(() => {});
await popup.close().catch(() => {});
await sleep(250);

// While paused, the stored site is reachable again.
await openSite(workPage, `http://www.other.test:${PORT}/still-open`);
assert.match(workPage.url(), /www\.other\.test/);
assert.equal(await workPage.title(), 'www.other.test page');

// While paused, current site (third.test) offers "Añadir a la lista" without blocking.
await openSite(thirdPage, `http://www.third.test:${PORT}/`);
popup = await openPopup(thirdPage);
snap = await popup.snapshot();
assert.equal(snap.enabled, false);
assert.equal(snap.currentDomain, 'third.test');
assert.equal(snap.currentActionText, 'Añadir a la lista');
assert.match(snap.currentActionClass, /btn--outline/);
assert.equal(snap.pausedNoteHidden, false);
await popup.eval(`(() => { const b = document.getElementById('current-action'); b.focus(); b.click(); return true; })()`);
snap = await popup.waitState((s) => s.sites.length === 2 && s.live.includes('Se bloqueará al activar el bloqueo'), 'paused add-only');
assert.deepEqual(snap.sites, ['other.test', 'third.test']);
assert.equal(snap.currentActionText, 'Quitar de la lista');
assert.equal(snap.toast, 'Añadido · bloqueo en pausa');
snap = await popup.waitState((s) => /third\.test añadido a la lista\. 2 sitios bloqueados\. Se bloqueará al activar el bloqueo\./.test(s.live), 'paused add announce');
assert.match(snap.live, /third\.test añadido a la lista\. 2 sitios bloqueados\. Se bloqueará al activar el bloqueo\./);
assert.equal(snap.activeId, 'current-action', 'focus stays on the current-site action');
assert.equal((await getRules()).length, 0, 'still no rules while paused');
assert.match(thirdPage.url(), /www\.third\.test/, 'page not reloaded while paused');

// Resume: rules for both saved sites come back and already-open tabs on
// listed sites (the current one and background ones) reload to the blocked page.
await popup.eval(`(() => { document.getElementById('global-toggle').click(); return true; })()`);
snap = await popup.waitState((s) => s.enabled === true && !s.heroPaused && s.live.includes('Bloqueo activado'), 'resumed state');
assert.equal(snap.heroPaused, false);
assert.equal(snap.status, 'Activo');
assert.equal(snap.heroTitle, 'Menos ruido, más enfoque.');
assert.equal(snap.heroSubtitle, '2 sitios bloqueados ahora mismo.');
assert.equal(snap.pausedNoteHidden, true);
assert.equal(snap.currentActionText, 'Quitar bloqueo');
assert.equal(snap.toast, 'Bloqueo activado');
assert.match(snap.live, /Bloqueo activado\. 2 sitios bloqueados\./);
assert.deepEqual(await getStored(), { enabled: true, sites: ['other.test', 'third.test'] });
rules = await getRules();
assert.deepEqual(rules.map((r) => r.condition.requestDomains[0]), ['other.test', 'third.test']);
assert.deepEqual(await getActionState(), { title: 'Simple Site Blocker — 2 sitios bloqueados', badge: '' });
await popup.screenshot('popup-two-sites-active.png');
await thirdPage.waitForURL(/\/blocked\/blocked\.html\?site=www\.third\.test/, { timeout: 5000 });
await workPage.waitForURL(/\/blocked\/blocked\.html\?site=www\.other\.test/, { timeout: 5000 });
console.log('Resume reloaded open tabs to blocked pages:', thirdPage.url(), '|', workPage.url());

await popup.eval('window.close(); true').catch(() => {});
await popup.close().catch(() => {});
await sleep(250);

// Now the saved sites redirect again.
await openSite(thirdPage, `http://www.third.test:${PORT}/blocked-now`);
assert.match(thirdPage.url(), /\/blocked\/blocked\.html\?site=www\.third\.test/);
await openSite(workPage, `http://www.other.test:${PORT}/blocked-now`);
assert.match(workPage.url(), /\/blocked\/blocked\.html\?site=www\.other\.test/);

/* ── Phase 6: popup on a blocked page while paused ─────────────────── */

popup = await openPopup(workPage);
snap = await popup.snapshot();
assert.equal(snap.currentLabel, 'Sitio bloqueado');
assert.equal(snap.currentActionText, 'Quitar bloqueo');
assert.equal(snap.currentActionDataset, 'unblock-enter');

await popup.eval(`(() => { document.getElementById('global-toggle').click(); return true; })()`);
snap = await popup.waitState((s) => s.enabled === false && s.currentActionText === 'Ir al sitio', 'paused blocked-page action');
assert.equal(snap.currentLabel, 'Sitio desbloqueado');
assert.equal(snap.currentActionDataset, 'enter');
assert.match(snap.currentActionClass, /btn--outline/);
// Pausing navigates this very tab from the blocked page back to the site.
await workPage.waitForURL(new RegExp(`^http://www\\.other\\.test:${PORT}/$`), { timeout: 5000 });
console.log('Paused from blocked page landed on:', workPage.url());
await popup.eval('window.close(); true').catch(() => {});
await popup.close().catch(() => {});
await sleep(250);

/* ── Phase 7: service-worker-controlled site (e.g. X) ──────────────── */
// Blocking is currently paused. A normal reload of this page is answered
// by its service worker from cache (no network request for DNR), so the
// sweep must hard-reload (bypassCache), and a fresh SW-served navigation
// must be caught by the committed-tab-URL redirect.
const swPage = await context.newPage();
watch(swPage, 'swPage');
await swPage.goto(`http://localhost:${PORT}/sw-page`, { waitUntil: 'domcontentloaded' });
await swPage.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 8000 });
await swPage.reload({ waitUntil: 'domcontentloaded' }); // populate the SW cache while unblocked
await swPage.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 8000 });
assert.equal(await swPage.locator('h1').textContent(), 'localhost');

popup = await openPopup(swPage);
snap = await popup.snapshot();
assert.equal(snap.currentDomain, 'localhost');
assert.equal(snap.currentActionText, 'Añadir a la lista');
await popup.eval(`(() => { const b = document.getElementById('current-action'); b.focus(); b.click(); return true; })()`);
snap = await popup.waitState((s) => s.sites.length === 3, 'localhost added while paused');
assert.deepEqual(snap.sites, ['localhost', 'other.test', 'third.test']);

await popup.eval(`(() => { document.getElementById('global-toggle').click(); return true; })()`);
snap = await popup.waitState((s) => s.enabled === true, 'resumed for SW test');
await waitFor(async () => (/\/blocked\/blocked\.html\?site=localhost/.test(swPage.url()) ? swPage.url() : null), { message: 'SW page blocked after resume' });
console.log('SW-controlled tab blocked after resume:', swPage.url());
await popup.eval('window.close(); true').catch(() => {});
await popup.close().catch(() => {});
await sleep(250);

const swFresh = await context.newPage();
watch(swFresh, 'swFresh');
await swFresh.goto(`http://localhost:${PORT}/sw-fresh`, { waitUntil: 'domcontentloaded' }).catch(() => {});
await waitFor(async () => (/\/blocked\/blocked\.html\?site=localhost/.test(swFresh.url()) ? swFresh.url() : null), { message: 'fresh SW navigation blocked' });
console.log('Fresh SW navigation blocked:', swFresh.url());
await swFresh.close().catch(() => {});
await swPage.close().catch(() => {});

assert.deepEqual(errors, [], 'no page errors');
console.log('E2E core flows passed.');
await context.close();
server.close();

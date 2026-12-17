import { MAX_SITES, getBlockedPageInfo, getSiteFromUrl, normalizeSiteInput, sanitizeSites, sortSites } from './lib/domains.js';

const STORAGE_KEYS = ['enabled', 'sites'];
const DEFAULT_STATE = Object.freeze({ enabled: true, sites: [] });
const ALLOWED_MESSAGES = new Set(['GET_STATE', 'SET_ENABLED', 'ADD_SITE', 'REMOVE_SITE']);

// Captures the scheme (1) and host, including an optional port, (2). The whole
// URL is matched so regexSubstitution replaces it completely instead of
// appending the original path to the extension URL.
const REDIRECT_REGEX = '^(https?)://(?:[^/?#@]*@)?([^/?#]+)(?:[/?#].*)?$';
const BLOCKED_PAGE_URL = chrome.runtime.getURL('blocked/blocked.html');

class UserError extends Error {
  constructor(code) {
    super(code);
    this.name = 'UserError';
    this.code = code;
  }
}

// The queue is a concurrency primitive, not application state: every handler
// reads from chrome.storage and writes back through commitState().
let operationQueue = Promise.resolve();

async function enqueue(task) {
  const previous = operationQueue;
  let release;
  operationQueue = new Promise((resolve) => {
    release = resolve;
  });

  await previous;
  try {
    return await task();
  } finally {
    release();
  }
}

function normalizeState(value) {
  const enabled = typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_STATE.enabled;
  return { enabled, sites: sanitizeSites(value?.sites) };
}

async function readState() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS);
  return normalizeState(stored);
}

async function ensureState() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS);
  const state = normalizeState(stored);

  const storedSites = Array.isArray(stored.sites) ? stored.sites : null;
  const needsWrite = stored.enabled !== state.enabled
    || !storedSites
    || storedSites.length !== state.sites.length
    || storedSites.some((site, index) => site !== state.sites[index]);

  if (needsWrite) {
    await chrome.storage.local.set(state);
  }

  return state;
}

function buildRules(sites) {
  return sites.map((site, index) => ({
    id: index + 1,
    priority: 1,
    action: {
      type: 'redirect',
      redirect: {
        regexSubstitution: `${BLOCKED_PAGE_URL}?site=\\2&scheme=\\1`
      }
    },
    condition: {
      regexFilter: REDIRECT_REGEX,
      requestDomains: [site],
      resourceTypes: ['main_frame']
    }
  }));
}

async function syncRules(state) {
  if (state.sites.length > MAX_SITES) {
    throw new UserError('LIMIT_REACHED');
  }

  const addRules = state.enabled ? buildRules(state.sites) : [];
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existingRules.map((rule) => rule.id);

  if (removeRuleIds.length === 0 && addRules.length === 0) return;

  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds,
    addRules
  });
}

async function updateActionUi(state) {
  const count = state.sites.length;
  const countLabel = count === 1 ? '1 sitio bloqueado' : `${count} sitios bloqueados`;

  let title = 'Simple Site Blocker — Bloqueo en pausa';
  if (state.enabled) {
    title = count === 0 ? 'Simple Site Blocker — Sin sitios bloqueados' : `Simple Site Blocker — ${countLabel}`;
  }

  await chrome.action.setTitle({ title });

  if (state.enabled) {
    await chrome.action.setBadgeText({ text: '' });
  } else {
    await chrome.action.setBadgeBackgroundColor({ color: '#5E6A63' });
    await chrome.action.setBadgeText({ text: 'OFF' });
  }
}

// Sites that became blocked by this transition: every listed site when
// blocking is switched back on, otherwise only the newly added ones.
function newlyBlockedSites(previous, next) {
  if (!next.enabled) return [];
  if (!previous.enabled) return next.sites;
  return next.sites.filter((site) => !previous.sites.includes(site));
}

async function listOpenTabs() {
  try {
    return await chrome.tabs.query({});
  } catch (error) {
    console.warn('Simple Site Blocker: no se pudieron listar las pestañas', error);
    return [];
  }
}

// DNR rules only intercept new main-frame requests, so a page that is already
// open (including SPA views, which never issue one) would keep working until
// the next reload. Reload open tabs on newly blocked sites so the redirect
// applies immediately. Discarded tabs are skipped: they reload — and get
// redirected — when brought to the foreground.
//
// The reload must bypass the cache (a hard reload): sites with a service
// worker (e.g. X) answer a normal reload from the worker's cache without any
// network request for DNR to redirect, so they would survive it untouched.
async function reloadNewlyBlockedTabs(sites) {
  if (sites.length === 0) return;

  const blockedSites = new Set(sites);
  const tabs = await listOpenTabs();

  await Promise.allSettled(
    tabs
      .filter((tab) => typeof tab.id === 'number' && !tab.discarded)
      .map(async (tab) => {
        const info = getSiteFromUrl(tab.url);
        if (!info || !blockedSites.has(info.site)) return;
        await chrome.tabs.reload(tab.id, { bypassCache: true });
      })
  );
}

// Sites that stopped being blocked by this transition: every listed site
// when blocking is paused, otherwise only the removed ones.
function newlyUnblockedSites(previous, next) {
  const removed = previous.sites.filter((site) => !next.sites.includes(site));
  if (previous.enabled && !next.enabled) {
    return [...new Set([...next.sites, ...removed])];
  }
  return removed;
}

// Mirror image of reloadNewlyBlockedTabs(): removing the DNR rules does not
// take a tab off the blocked page it is already showing, which would strand
// the user there even while blocking is paused. Navigate those tabs back to
// the (now reachable) site origin.
async function leaveReleasedBlockedTabs(sites) {
  if (sites.length === 0) return;

  const releasedSites = new Set(sites);
  const tabs = await listOpenTabs();

  await Promise.allSettled(
    tabs
      .filter((tab) => typeof tab.id === 'number' && !tab.discarded)
      .map(async (tab) => {
        const info = getBlockedPageInfo(tab.url, BLOCKED_PAGE_URL);
        if (!info || !releasedSites.has(info.site)) return;
        await chrome.tabs.update(tab.id, { url: `${info.scheme}://${info.host}/` });
      })
  );
}

async function commitState(nextState) {
  const state = normalizeState(nextState);
  const previous = await readState().catch(() => ({ enabled: DEFAULT_STATE.enabled, sites: [] }));

  // updateDynamicRules() is atomic, so a rejected rule set leaves the previous
  // rules untouched. Storage is only updated after the rules are live.
  await syncRules(state);

  try {
    await chrome.storage.local.set(state);
  } catch (error) {
    await syncRules(previous).catch((rollbackError) => {
      console.warn('Simple Site Blocker: no se pudieron restaurar las reglas', rollbackError);
    });
    throw error;
  }

  await updateActionUi(state).catch((error) => {
    console.warn('Simple Site Blocker: no se pudo actualizar el icono', error);
  });

  await reloadNewlyBlockedTabs(newlyBlockedSites(previous, state));
  await leaveReleasedBlockedTabs(newlyUnblockedSites(previous, state));

  return state;
}

async function bootstrapState() {
  const state = await ensureState();
  await syncRules(state);
  await updateActionUi(state);
  return state;
}

async function handleMessage(message) {
  switch (message.type) {
    case 'GET_STATE': {
      return { state: await readState() };
    }

    case 'SET_ENABLED': {
      const current = await readState();
      const enabled = Boolean(message.enabled);
      if (current.enabled === enabled) return { state: current };

      const state = await commitState({ ...current, enabled });
      return { state };
    }

    case 'ADD_SITE': {
      const parsed = normalizeSiteInput(message.site);
      if (!parsed.ok) throw new UserError(parsed.code);

      const current = await readState();
      if (current.sites.includes(parsed.site)) {
        return { state: current, added: false, site: parsed.site };
      }

      if (current.sites.length >= MAX_SITES) {
        throw new UserError('LIMIT_REACHED');
      }

      const sites = sortSites([...current.sites, parsed.site]);
      const state = await commitState({ ...current, sites });
      return { state, added: true, site: parsed.site };
    }

    case 'REMOVE_SITE': {
      const parsed = normalizeSiteInput(message.site);
      const site = parsed.ok ? parsed.site : '';
      const current = await readState();

      if (!site || !current.sites.includes(site)) {
        return { state: current, removed: false, site };
      }

      const sites = current.sites.filter((item) => item !== site);
      const state = await commitState({ ...current, sites });
      return { state, removed: true, site };
    }

    default:
      throw new UserError('UNKNOWN');
  }
}

function runBootstrap() {
  return enqueue(bootstrapState).catch((error) => {
    console.error('Simple Site Blocker: no se pudo inicializar el estado', error);
  });
}

// Service-worker-controlled navigations may never become a main-frame
// network request (the worker answers from its cache, or fetches internally
// with a non-main-frame type that DNR redirect rules do not match), so a
// fresh tab or an SPA navigation on such a site can slip past the rules.
// Catch the committed tab URL instead and send the tab to the blocked page.
const tabRedirectsInFlight = new Set();

function blockedPageTargetForUrl(urlString, state) {
  if (!state.enabled) return null;

  const info = getSiteFromUrl(urlString);
  if (!info || !state.sites.includes(info.site)) return null;

  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return null;
  }

  const scheme = parsed.protocol === 'http:' ? 'http' : 'https';
  return `${BLOCKED_PAGE_URL}?site=${parsed.host}&scheme=${scheme}`;
}

async function redirectTabIfBlocked(tabId, urlString) {
  if (tabRedirectsInFlight.has(tabId)) return;
  tabRedirectsInFlight.add(tabId);

  try {
    const state = await readState();
    const target = blockedPageTargetForUrl(urlString, state);
    if (!target) return;

    // The tab may already have moved on while the state was being read.
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.url !== urlString) return;

    await chrome.tabs.update(tabId, { url: target });
  } catch (error) {
    console.warn('Simple Site Blocker: no se pudo redirigir la pestaña bloqueada', error);
  } finally {
    tabRedirectsInFlight.delete(tabId);
  }
}

// Top-level registration: Chrome only replays events to listeners registered
// synchronously while the service worker script is evaluated.
void runBootstrap();

chrome.runtime.onInstalled.addListener(() => {
  void runBootstrap();
});

chrome.runtime.onStartup.addListener(() => {
  void runBootstrap();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (typeof changeInfo.url !== 'string') return;
  void redirectTabIfBlocked(tabId, changeInfo.url);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !ALLOWED_MESSAGES.has(message.type)) {
    return false;
  }

  (async () => {
    try {
      const payload = await enqueue(() => handleMessage(message));
      sendResponse({ ok: true, ...payload });
    } catch (error) {
      if (!(error instanceof UserError)) {
        console.error('Simple Site Blocker: error al procesar el mensaje', error);
      }
      sendResponse({ ok: false, error: error instanceof UserError ? error.code : 'UNKNOWN' });
    }
  })();

  return true;
});

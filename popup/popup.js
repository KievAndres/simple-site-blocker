import {
  MAX_SITES,
  getBlockedPageInfo,
  getSiteFromUrl,
  normalizeSiteInput
} from '../lib/domains.js';

const BLOCKED_PAGE_URL = chrome.runtime.getURL('blocked/blocked.html');
const TONE_CLASSES = ['tone-0', 'tone-1', 'tone-2', 'tone-3', 'tone-4'];

const ERROR_COPY = {
  EMPTY: 'Escribe un dominio para bloquear.',
  INVALID: 'Ese dominio no parece válido. Prueba con algo como youtube.com.',
  UNSUPPORTED_SCHEME: 'Solo se pueden bloquear páginas web http:// o https://.',
  IPV6_UNSUPPORTED: 'Por ahora no se pueden bloquear direcciones IPv6.',
  LIMIT_REACHED: `Has alcanzado el límite de ${MAX_SITES} sitios.`,
  UNKNOWN: 'No se pudo completar la acción. Inténtalo de nuevo.'
};

const el = {
  app: document.getElementById('app'),
  hero: document.getElementById('hero'),
  statusPillText: document.getElementById('status-pill-text'),
  heroTitle: document.getElementById('hero-title'),
  heroSubtitle: document.getElementById('hero-subtitle'),
  globalToggle: document.getElementById('global-toggle'),
  currentCard: document.getElementById('current-card'),
  currentLabel: document.getElementById('current-label'),
  currentDomain: document.getElementById('current-domain'),
  currentMeta: document.getElementById('current-meta'),
  currentAvatar: document.getElementById('current-avatar'),
  currentAvatarLetter: document.getElementById('current-avatar-letter'),
  currentAction: document.getElementById('current-action'),
  addForm: document.getElementById('add-form'),
  siteInput: document.getElementById('site-input'),
  addButton: document.getElementById('add-button'),
  siteHint: document.getElementById('site-hint'),
  siteMessage: document.getElementById('site-message'),
  siteCount: document.getElementById('site-count'),
  listPausedNote: document.getElementById('list-paused-note'),
  emptyState: document.getElementById('empty-state'),
  siteList: document.getElementById('site-list'),
  siteItemTemplate: document.getElementById('site-item-template'),
  toast: document.getElementById('toast'),
  liveRegion: document.getElementById('live-region')
};

const state = {
  enabled: true,
  sites: [],
  tabInfo: null,
  pending: false,
  highlightSite: null
};

let toastTimer = 0;

/* ── Helpers ────────────────────────────────────────────────────────── */

async function sendMessage(message) {
  let response;
  try {
    response = await chrome.runtime.sendMessage(message);
  } catch (error) {
    console.error('Simple Site Blocker: fallo de mensajería', error);
    throw Object.assign(new Error('UNKNOWN'), { code: 'UNKNOWN' });
  }

  if (!response || response.ok !== true) {
    throw Object.assign(new Error(response?.error || 'UNKNOWN'), {
      code: response?.error || 'UNKNOWN'
    });
  }

  return response;
}

function getErrorCopy(error) {
  return ERROR_COPY[error?.code] ?? ERROR_COPY.UNKNOWN;
}

function countLabel(count) {
  if (count === 0) return 'Ningún sitio bloqueado';
  return count === 1 ? '1 sitio bloqueado' : `${count} sitios bloqueados`;
}

function avatarLetter(site) {
  const first = site.replace(/^xn--/i, '').charAt(0);
  return (first || '?').toUpperCase();
}

function avatarTone(site) {
  let hash = 0;
  for (const character of site) {
    hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  }
  return hash % TONE_CLASSES.length;
}

function clearTones(node) {
  node.classList.remove(...TONE_CLASSES);
}

function originUrl(info) {
  const scheme = info.scheme === 'http' ? 'http' : 'https';
  return `${scheme}://${info.host}/`;
}

function applyState(next) {
  state.enabled = Boolean(next?.enabled);
  state.sites = Array.isArray(next?.sites) ? next.sites : [];
}

/* ── Reading the active tab ─────────────────────────────────────────── */

function tabInfoFromTab(tab) {
  if (!tab || typeof tab.url !== 'string') return { kind: 'unavailable' };

  const base = { tabId: tab.id, windowId: tab.windowId };

  const blocked = getBlockedPageInfo(tab.url, BLOCKED_PAGE_URL);
  if (blocked) return { kind: 'blocked', ...base, ...blocked };

  if (tab.url.startsWith(BLOCKED_PAGE_URL)) {
    return { kind: 'unavailable', ...base };
  }

  const info = getSiteFromUrl(tab.url);
  if (!info) return { kind: 'unavailable', ...base };

  let parsed;
  try {
    parsed = new URL(tab.url);
  } catch {
    return { kind: 'unavailable', ...base };
  }

  return {
    kind: 'web',
    ...base,
    site: info.site,
    hostname: info.hostname,
    host: parsed.host,
    scheme: parsed.protocol === 'http:' ? 'http' : 'https'
  };
}

async function getActiveTabInfo() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabInfoFromTab(tab);
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo leer la pestaña activa', error);
    return { kind: 'unavailable' };
  }
}

/* ── Rendering ──────────────────────────────────────────────────────── */

function render(options = {}) {
  if (options.highlightSite) state.highlightSite = options.highlightSite;
  renderHero();
  renderCurrentSite();
  renderList();
  state.highlightSite = null;
}

function renderHero() {
  const { enabled, sites } = state;

  el.hero.classList.toggle('is-paused', !enabled);
  el.statusPillText.textContent = enabled ? 'Activo' : 'En pausa';

  if (enabled) {
    el.heroTitle.textContent = 'Menos ruido, más enfoque.';
    el.heroSubtitle.textContent = sites.length === 0
      ? 'Añade un sitio para empezar.'
      : `${countLabel(sites.length)} ahora mismo.`;
  } else {
    el.heroTitle.textContent = 'El bloqueo está en pausa.';
    el.heroSubtitle.textContent = sites.length === 0
      ? 'No se bloqueará ningún sitio mientras esté desactivado.'
      : 'Puedes entrar a todos los sitios. Tu lista sigue guardada.';
  }

  el.globalToggle.checked = enabled;
}

function getCurrentAction(info, inList) {
  if (info.kind === 'blocked') {
    // While paused the site is reachable without removing it from the list.
    return inList && state.enabled
      ? { id: 'unblock-enter', label: 'Quitar bloqueo', variant: 'btn--primary' }
      : { id: 'enter', label: 'Ir al sitio', variant: 'btn--outline' };
  }

  if (inList) {
    return {
      id: 'unblock',
      label: state.enabled ? 'Quitar bloqueo' : 'Quitar de la lista',
      variant: 'btn--outline'
    };
  }

  if (state.enabled) {
    return { id: 'block', label: 'Bloquear este sitio', variant: 'btn--primary' };
  }

  return { id: 'add-only', label: 'Añadir a la lista', variant: 'btn--outline' };
}

function renderCurrentSite() {
  const info = state.tabInfo;
  const globe = el.currentAvatar.querySelector('svg');
  clearTones(el.currentAvatar);

  if (!info || info.kind === 'unavailable') {
    el.currentCard.classList.add('is-unavailable');
    el.currentLabel.textContent = 'Sitio actual';
    el.currentDomain.textContent = 'Esta página no se puede bloquear';
    el.currentDomain.removeAttribute('title');
    el.currentMeta.textContent = 'Funciona en páginas web http y https.';
    el.currentMeta.hidden = false;
    el.currentMeta.removeAttribute('title');

    el.currentAvatarLetter.hidden = true;
    el.currentAvatarLetter.textContent = '';
    globe.toggleAttribute('hidden', false);

    el.currentAction.hidden = true;
    el.currentAction.disabled = true;
    delete el.currentAction.dataset.action;
    return;
  }

  const inList = state.sites.includes(info.site);
  const action = getCurrentAction(info, inList);

  el.currentCard.classList.remove('is-unavailable');
  if (info.kind === 'blocked') {
    el.currentLabel.textContent = inList && state.enabled ? 'Sitio bloqueado' : 'Sitio desbloqueado';
  } else {
    el.currentLabel.textContent = 'Sitio actual';
  }
  el.currentDomain.textContent = info.site;
  el.currentDomain.title = info.site;

  globe.toggleAttribute('hidden', true);
  el.currentAvatarLetter.hidden = false;
  el.currentAvatarLetter.textContent = avatarLetter(info.site);
  el.currentAvatar.classList.add(`tone-${avatarTone(info.site)}`);

  const showHost = Boolean(info.host) && info.host !== info.site;
  el.currentMeta.textContent = showHost ? info.host : '';
  el.currentMeta.hidden = !showHost;
  if (showHost) {
    el.currentMeta.title = info.host;
  } else {
    el.currentMeta.removeAttribute('title');
  }

  el.currentAction.hidden = false;
  el.currentAction.disabled = state.pending;
  el.currentAction.className = `btn btn--sm ${action.variant}`;
  el.currentAction.dataset.action = action.id;
  el.currentAction.textContent = action.label;
}

function renderList() {
  const { sites } = state;

  el.siteCount.textContent = String(sites.length);
  el.listPausedNote.hidden = state.enabled || sites.length === 0;
  el.emptyState.hidden = sites.length > 0;
  el.siteList.hidden = sites.length === 0;
  el.siteList.replaceChildren();

  for (const site of sites) {
    const fragment = el.siteItemTemplate.content.cloneNode(true);
    const item = fragment.querySelector('.site-item');
    item.dataset.domain = site;

    const avatar = item.querySelector('.site-avatar');
    avatar.textContent = avatarLetter(site);
    avatar.classList.add(`tone-${avatarTone(site)}`);

    const name = item.querySelector('.site-name');
    name.textContent = site;
    name.title = site;

    const removeButton = item.querySelector('.remove-btn');
    removeButton.disabled = state.pending;
    removeButton.setAttribute('aria-label', `Quitar ${site} de la lista`);

    if (state.highlightSite === site) {
      item.classList.add('is-new');
      item.addEventListener('animationend', () => item.classList.remove('is-new'), { once: true });
    }

    el.siteList.append(fragment);
  }
}

function setBusy(busy) {
  state.pending = busy;

  el.addButton.disabled = busy;
  el.addForm.classList.toggle('is-busy', busy);

  const unavailable = !state.tabInfo || state.tabInfo.kind === 'unavailable';
  el.currentAction.disabled = busy || unavailable || el.currentAction.hidden;

  for (const button of el.siteList.querySelectorAll('.remove-btn')) {
    button.disabled = busy;
  }
}

function announce(message) {
  el.liveRegion.textContent = '';
  window.requestAnimationFrame(() => {
    el.liveRegion.textContent = message;
  });
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  el.toast.textContent = message;
  el.toast.classList.add('is-visible');
  el.app.classList.add('has-toast');
  toastTimer = window.setTimeout(() => {
    el.toast.classList.remove('is-visible');
    el.app.classList.remove('has-toast');
  }, 2300);
}

function clearFieldMessage() {
  if (el.siteMessage.hidden && !el.addForm.classList.contains('has-error')) return;

  el.siteMessage.hidden = true;
  el.siteMessage.textContent = '';
  el.siteMessage.removeAttribute('data-tone');
  el.siteHint.hidden = false;
  el.addForm.classList.remove('has-error');
  el.siteInput.removeAttribute('aria-invalid');
}

function showFieldMessage(message, tone) {
  el.siteMessage.textContent = message;
  el.siteMessage.dataset.tone = tone;
  el.siteMessage.hidden = false;
  el.siteHint.hidden = tone === 'error';
  el.addForm.classList.toggle('has-error', tone === 'error');

  if (tone === 'error') {
    el.siteInput.setAttribute('aria-invalid', 'true');
  } else {
    el.siteInput.removeAttribute('aria-invalid');
  }

  el.siteInput.focus();
}

/* ── Actions ────────────────────────────────────────────────────────── */

async function onToggleChange() {
  const desired = el.globalToggle.checked;

  if (state.pending) {
    el.globalToggle.checked = state.enabled;
    return;
  }

  if (desired === state.enabled) return;

  setBusy(true);

  try {
    const response = await sendMessage({ type: 'SET_ENABLED', enabled: desired });
    applyState(response.state);

    const count = response.state.sites.length;
    if (response.state.enabled) {
      announce(`Bloqueo activado. ${count === 0 ? 'Añade un sitio para empezar.' : `${countLabel(count)}.`}`);
      showToast('Bloqueo activado');
    } else {
      announce('Bloqueo en pausa. Puedes entrar a todos los sitios.');
      showToast('Bloqueo en pausa');
    }
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo cambiar el bloqueo', error);
    el.globalToggle.checked = state.enabled;
    showToast('No se pudo cambiar el bloqueo');
    announce('No se pudo cambiar el bloqueo. Inténtalo de nuevo.');
  } finally {
    setBusy(false);
    render();
  }
}

async function onAddSubmit(event) {
  event.preventDefault();
  if (state.pending) return;

  clearFieldMessage();

  const parsed = normalizeSiteInput(el.siteInput.value);
  if (!parsed.ok) {
    showFieldMessage(ERROR_COPY[parsed.code] ?? ERROR_COPY.INVALID, 'error');
    return;
  }

  if (state.sites.includes(parsed.site)) {
    showFieldMessage(`${parsed.site} ya está en tu lista.`, 'notice');
    el.siteInput.select();
    return;
  }

  setBusy(true);

  try {
    const response = await sendMessage({ type: 'ADD_SITE', site: parsed.site });

    if (!response.added) {
      showFieldMessage(`${response.site} ya está en tu lista.`, 'notice');
      el.siteInput.select();
      return;
    }

    applyState(response.state);
    el.siteInput.value = '';
    render({ highlightSite: response.site });
    el.siteInput.focus();

    const summary = `${response.site} añadido a la lista. ${countLabel(response.state.sites.length)}.`;
    if (response.state.enabled) {
      announce(summary);
      showToast(`${response.site} añadido`);
    } else {
      announce(`${summary} Se bloqueará al activar el bloqueo.`);
      showToast('Añadido · bloqueo en pausa');
    }
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo añadir el sitio', error);
    showFieldMessage(getErrorCopy(error), 'error');
  } finally {
    setBusy(false);
  }
}

async function onRemoveSite(button) {
  if (state.pending) return;

  const item = button.closest('.site-item');
  const site = item?.dataset.domain;
  if (!site) return;

  const buttons = [...el.siteList.querySelectorAll('.remove-btn')];
  const index = buttons.indexOf(button);
  let focusTarget = button;

  setBusy(true);

  try {
    const response = await sendMessage({ type: 'REMOVE_SITE', site });
    applyState(response.state);
    render();

    const remaining = [...el.siteList.querySelectorAll('.remove-btn')];
    focusTarget = remaining.length > 0
      ? remaining[Math.min(index, remaining.length - 1)]
      : el.siteInput;

    if (response.removed) {
      announce(`${response.site} quitado de la lista. ${countLabel(response.state.sites.length)}.`);
      showToast(
        response.state.enabled
          ? `${response.site} desbloqueado`
          : `${response.site} quitado de la lista`
      );
    }
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo quitar el sitio', error);
    focusTarget = button.isConnected ? button : el.siteInput;
    showToast('No se pudo quitar el sitio');
    announce('No se pudo quitar el sitio. Inténtalo de nuevo.');
  } finally {
    setBusy(false);
    if (focusTarget?.isConnected) focusTarget.focus();
  }
}

async function leavePopupAfter(action) {
  await action();
  window.close();
}

async function onCurrentActionClick() {
  const info = state.tabInfo;
  if (!info || info.kind === 'unavailable' || state.pending) return;

  const action = getCurrentAction(info, state.sites.includes(info.site));
  const actionWasFocused = document.activeElement === el.currentAction;
  setBusy(true);

  try {
    switch (action.id) {
      case 'block': {
        const response = await sendMessage({ type: 'ADD_SITE', site: info.site });
        applyState(response.state);

        if (response.state.enabled) {
          // The background already reloads open tabs on newly blocked
          // sites, including this one; reload here only if the site was
          // already listed and nothing changed.
          await leavePopupAfter(async () => {
            if (!response.added) {
              await chrome.tabs.reload(info.tabId, { bypassCache: true });
            }
          });
          return;
        }

        render({ highlightSite: response.added ? response.site : null });
        if (response.added) {
          announce(`${response.site} añadido a la lista. ${countLabel(response.state.sites.length)}. Se bloqueará al activar el bloqueo.`);
          showToast('Añadido · bloqueo en pausa');
        }
        break;
      }

      case 'add-only': {
        const response = await sendMessage({ type: 'ADD_SITE', site: info.site });
        applyState(response.state);
        render({ highlightSite: response.added ? response.site : null });

        if (response.added) {
          announce(`${response.site} añadido a la lista. ${countLabel(response.state.sites.length)}. Se bloqueará al activar el bloqueo.`);
          showToast('Añadido · bloqueo en pausa');
        }
        break;
      }

      case 'unblock': {
        const response = await sendMessage({ type: 'REMOVE_SITE', site: info.site });
        applyState(response.state);

        if (response.removed && response.state.enabled) {
          await leavePopupAfter(async () => {
            await chrome.tabs.reload(info.tabId);
          });
          return;
        }

        render();
        if (response.removed) {
          announce(`${response.site} quitado de la lista. ${countLabel(response.state.sites.length)}.`);
          showToast(
            response.state.enabled
              ? `${response.site} desbloqueado`
              : `${response.site} quitado de la lista`
          );
        }
        break;
      }

      case 'unblock-enter': {
        const response = await sendMessage({ type: 'REMOVE_SITE', site: info.site });
        applyState(response.state);
        // The background already navigates released blocked-page tabs to
        // the site origin; navigate here only if nothing was removed.
        await leavePopupAfter(async () => {
          if (!response.removed) {
            await chrome.tabs.update(info.tabId, { url: originUrl(info) });
          }
        });
        return;
      }

      case 'enter': {
        await leavePopupAfter(async () => {
          await chrome.tabs.update(info.tabId, { url: originUrl(info) });
        });
        return;
      }

      default:
        break;
    }
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo completar la acción del sitio actual', error);
    render();
    showToast('No se pudo completar la acción');
    announce('No se pudo completar la acción. Inténtalo de nuevo.');
  } finally {
    setBusy(false);
    if (actionWasFocused && !el.currentAction.hidden && el.currentAction.isConnected) {
      el.currentAction.focus();
    }
  }
}

function bindEvents() {
  el.globalToggle.addEventListener('change', () => {
    void onToggleChange();
  });

  el.addForm.addEventListener('submit', (event) => {
    void onAddSubmit(event);
  });

  el.siteInput.addEventListener('input', clearFieldMessage);

  el.currentAction.addEventListener('click', () => {
    void onCurrentActionClick();
  });

  el.siteList.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('.remove-btn') : null;
    if (target) void onRemoveSite(target);
  });
}

async function init() {
  bindEvents();

  try {
    const [response, tabInfo] = await Promise.all([
      sendMessage({ type: 'GET_STATE' }),
      getActiveTabInfo()
    ]);

    applyState(response.state);
    state.tabInfo = tabInfo;
    render();
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo cargar el estado', error);
    state.tabInfo = await getActiveTabInfo();
    render();
    showToast('No se pudo cargar la lista');
    announce('No se pudo cargar la lista de sitios. Inténtalo de nuevo.');
  } finally {
    document.documentElement.dataset.ready = 'true';
  }
}

void init();

import { parseBlockedSiteParam } from '../lib/host.js';

const params = new URLSearchParams(window.location.search);
const hostInfo = parseBlockedSiteParam(params.get('site'));

const siteName = document.getElementById('site-name');
const tipSite = document.getElementById('tip-site');
const goBackButton = document.getElementById('go-back');
const newTabButton = document.getElementById('go-newtab');

if (hostInfo) {
  document.title = `${hostInfo.host} bloqueado · Simple Site Blocker`;
  siteName.textContent = hostInfo.host;
  tipSite.textContent = hostInfo.host;
}

async function openNewTab() {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab) {
      await chrome.tabs.create({
        url: 'chrome://newtab/',
        index: tab.index + 1,
        windowId: tab.windowId
      });
      await chrome.tabs.remove(tab.id);
      return;
    }
  } catch (error) {
    console.error('Simple Site Blocker: no se pudo abrir una pestaña nueva', error);
  }

  // Fallback for environments where chrome.tabs is unavailable.
  window.location.replace('about:blank');
}

goBackButton.addEventListener('click', () => {
  if (window.history.length > 1) {
    window.history.back();
  } else {
    void openNewTab();
  }
});

newTabButton.addEventListener('click', () => {
  void openNewTab();
});

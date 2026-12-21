// Background service worker: side panel, context menu, and 2-way auth session sync.

const MENU_ID = 'check-selection';

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  const title = chrome.i18n?.getMessage('contextMenuCheck') || 'Check with Stellar AI Detector';
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title,
      contexts: ['selection'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  chrome.storage.session.set({
    pending: {
      text: info.selectionText || '',
      sourceUrl: tab.url || '',
      extractionMode: 'selection',
      autoCheck: true,
      at: Date.now(),
    },
  });
});

// Notify open side panel when a Stellar auth/verify tab completes so 2-way SSO unlocks immediately.
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab?.url) return;
  if (tab.url.startsWith('https://detector.stellar-insights.com/')) {
    chrome.runtime.sendMessage({ type: 'AUTH_SESSION_UPDATED' }).catch(() => {});
  }
});

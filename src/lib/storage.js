// Extension storage helpers.
// Settings and local check history live in chrome.storage.local (never sync).
// Short-lived rotating access tokens live ONLY in chrome.storage.session (RAM-only).
import { API_BASE_URL, DEFAULT_SETTINGS, clampSabMinWords } from './config.js';

const HISTORY_MAX = 20;

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  // baseUrl is a constant. Any value stored by an older version is ignored.
  const { baseUrl: _legacyBaseUrl, ...stored } = settings || {};
  const merged = { ...DEFAULT_SETTINGS, ...stored, baseUrl: API_BASE_URL };
  merged.sabMinWords = clampSabMinWords(merged.sabMinWords);
  return merged;
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch, baseUrl: API_BASE_URL };
  next.sabMinWords = clampSabMinWords(next.sabMinWords);
  const { baseUrl: _constant, ...toStore } = next;
  await chrome.storage.local.set({ settings: toStore });
  return next;
}

export async function getHistory() {
  const { history } = await chrome.storage.local.get('history');
  return history || [];
}

// Keeps the score and an 80-character preview, never the full text.
export async function addHistory(entry) {
  const list = await getHistory();
  list.unshift({ ...entry, preview: (entry.preview || '').slice(0, 80), at: Date.now() });
  await chrome.storage.local.set({ history: list.slice(0, HISTORY_MAX) });
}

export async function clearHistory() {
  await chrome.storage.local.remove('history');
}

export async function getSessionToken() {
  const { extAuth } = await chrome.storage.session.get('extAuth');
  return extAuth || null;
}

export async function setSessionToken(data) {
  await chrome.storage.session.set({ extAuth: data });
  return data;
}

export async function clearSessionToken() {
  await chrome.storage.session.remove('extAuth');
}

// Set when the user signed out but the server could not be reached, so the shared
// cookie may still be valid. While set, the panel does not sign back in on its own.
export async function getSignedOutFlag() {
  const { signedOut } = await chrome.storage.session.get('signedOut');
  return Boolean(signedOut);
}

export async function setSignedOutFlag(on) {
  if (on) await chrome.storage.session.set({ signedOut: true });
  else await chrome.storage.session.remove('signedOut');
}

export function isHostExcluded(host, excludedHosts = []) {
  if (!host) return true;
  const h = host.toLowerCase();
  return excludedHosts.some((entry) => entry.toLowerCase() === h);
}

export async function toggleHostExclusion(host) {
  if (!host) return [];
  const h = host.toLowerCase();
  const settings = await getSettings();
  const current = Array.isArray(settings.excludedHosts) ? settings.excludedHosts : [];
  const exists = current.some((x) => x.toLowerCase() === h);
  const next = exists ? current.filter((x) => x.toLowerCase() !== h) : [...current, h];
  await saveSettings({ excludedHosts: next });
  return next;
}

export async function takePending() {
  const { pending } = await chrome.storage.session.get('pending');
  if (pending) await chrome.storage.session.remove('pending');
  return pending || null;
}

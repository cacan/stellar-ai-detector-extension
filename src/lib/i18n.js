// Bilingual EN + HR i18n helper.
// Uses chrome.i18n.getUILanguage() when set to 'auto', or explicit 'en' / 'hr'.

let activeLang = 'en';
const bundles = { en: {}, hr: {} };

export function detectUiLang(preference = 'auto') {
  if (preference === 'en' || preference === 'hr') return preference;
  const nav = (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) || (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return String(nav).toLowerCase().startsWith('hr') ? 'hr' : 'en';
}

export async function initI18n(preference = 'auto') {
  activeLang = detectUiLang(preference);
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    await Promise.all(['en', 'hr'].map(async (lang) => {
      try {
        const res = await fetch(chrome.runtime.getURL(`_locales/${lang}/messages.json`));
        if (res.ok) bundles[lang] = await res.json();
      } catch {
        // Fallback to chrome.i18n.getMessage
      }
    }));
  }
  return activeLang;
}

export function setMessagesForTest(lang, map) {
  bundles[lang] = map;
}

export function setActiveLang(preference) {
  activeLang = detectUiLang(preference);
  return activeLang;
}

export function getActiveLang() {
  return activeLang;
}

export function t(key, vars = {}) {
  const entry = bundles[activeLang]?.[key] || bundles.en?.[key];
  let str = entry?.message;
  if (!str && typeof chrome !== 'undefined' && chrome.i18n?.getMessage) {
    str = chrome.i18n.getMessage(key);
  }
  if (!str) str = key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

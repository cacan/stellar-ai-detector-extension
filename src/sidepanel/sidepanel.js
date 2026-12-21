import { API_BASE_URL, DEFAULT_SETTINGS, LIMITS } from '../lib/config.js';
import {
  LANG_LABELS,
  bandFor,
  countWords,
  detectLanguage,
  flagSentences,
  markRuns,
  normaliseInput,
  technicalHintsSummary,
  zonesFor,
} from '../lib/scoring.js';
import {
  ScorerError,
  health,
  logout,
  mintExtensionToken,
  requestMagicLink,
  scoreText,
  submitFeedback,
  trimBase,
} from '../lib/api.js';
import {
  addHistory,
  clearHistory,
  getHistory,
  getSettings,
  getSignedOutFlag,
  isHostExcluded,
  saveSettings,
  setSignedOutFlag,
  takePending,
  toggleHostExclusion,
} from '../lib/storage.js';
import { getActiveLang, initI18n, setActiveLang, t } from '../lib/i18n.js';
import { normalizePublicUrl, redactPii } from '../lib/redact.js';
import { cleanExtractedText, grabFromPageInTab } from '../lib/extractor.js';
import {
  extractTimedTranscriptFromResult,
  findTimestampForSentence,
  formatTimestamp,
  formatTranscriptText,
  grabYouTubeTranscriptInTab,
  seekVideoInTab,
  truncateTranscript,
} from '../lib/youtube.js';
import {
  PLATFORM_LABELS,
  classifyPageUrl,
  grabPodcastTranscriptInTab,
  grabSocialPostInTab,
  grabVideoCaptionsInTab,
  parseVttOrSrt,
} from '../lib/site-extractors.js';
import { startDivPickerInTab } from '../content/div-picker.js';

const $ = (id) => document.getElementById(id);

const state = {
  settings: { ...DEFAULT_SETTINGS, baseUrl: API_BASE_URL },
  user: null,
  langOverride: null,
  extractionMode: 'auto',
  sourceUrl: null,   // URL of the page the current text was extracted from; null for typed or pasted text
  sourceHost: null,  // host of sourceUrl
  activeHost: null,  // host of the active tab; only labels the privacy toggle, never sent
  running: null,
  last: null,
  pendingFeedbackLabel: null,
  pickerTabId: null,
  mediaContext: null, // { kind, platform, tabId, tracks, selectedTrackId, isAuto, cues }
};

/* ---------- theme & i18n ---------- */
const darkQuery = matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const pref = state.settings.theme || 'dark';
  const dark = pref === 'dark' || (pref === 'auto' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const sun = $('themeIconSun');
  const moon = $('themeIconMoon');
  if (sun && moon) {
    sun.hidden = !dark;
    moon.hidden = dark;
  }
  document.querySelectorAll('[data-theme-choice]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.themeChoice === pref));
  });
}
darkQuery.addEventListener('change', applyTheme);

function applyI18n() {
  const lang = getActiveLang();
  document.documentElement.lang = lang;
  $('langToggleBtn').textContent = lang.toUpperCase();
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((node) => {
    node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((node) => {
    node.setAttribute('title', t(node.dataset.i18nTitle));
  });
  document.querySelectorAll('[data-i18n-tip]').forEach((node) => {
    const msg = t(node.dataset.i18nTip);
    node.dataset.tip = msg;
    node.setAttribute('aria-label', msg);
  });
  if (state.last) {
    const langLabel = LANG_LABELS[state.last.lang] || 'English';
    setInfoTip('scoreInfoBtn', explainBand(state.last.band, langLabel));
    const th = technicalHintsSummary(state.last.r.technicalHints);
    if (th) {
      const explain = th.rhythmEvaluated
        ? t('techHintsExplain')
        : `${t('techHintsExplain')} ${t('techHintsRhythmSkipped')}`;
      setInfoTip('techInfoBtn', explain);
    }
  }
  document.querySelectorAll('[data-lang-choice]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.langChoice === (state.settings.uiLang || 'auto')));
  });
  updatePrivacyToggleUi();
  updateCounts();
  document.querySelectorAll('.plan-opt__yr[data-yearly]').forEach((node) => {
    node.textContent = t('quotaWallYearlyHint', { yearly: node.dataset.yearly });
  });
  updateQuotaUi();
}

/* ---------- helpers ---------- */
let toastTimer;
function toast(msg) {
  const box = $('toast');
  box.textContent = msg;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 2800);
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'style') node.style.cssText = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function showInputError(msg, { permission = false } = {}) {
  const box = $('inputError');
  box.replaceChildren(msg);
  if (permission) {
    box.append(' ', el('button', { class: 'linkbtn', type: 'button', id: 'grantBtn' }, t('grantPagesBtn')));
    $('grantBtn').addEventListener('click', grantPages);
  }
  box.hidden = !msg;
  $('input').setAttribute('aria-invalid', msg && !permission ? 'true' : 'false');
}

function showAuthError(msg) {
  const box = $('authError');
  box.textContent = msg || '';
  box.hidden = !msg;
}

function setStatus(kind) {
  const chip = $('statusChip');
  chip.dataset.state = kind;
  const key = kind === 'ok' ? 'statusOnline' : kind === 'down' ? 'statusOffline' : 'statusChecking';
  $('statusText').textContent = t(key);
}

function planDisplayLabel(plan) {
  switch (plan) {
    case 'starter': return t('planLabelStarter');
    case 'pro': return t('planLabelPro');
    case 'business': return t('planLabelBusiness');
    case 'superadmin': return t('planLabelAdmin');
    default: return t('planLabelTrial');
  }
}

function getQuotaNumbers() {
  if (!state.user) return { remaining: 0, limit: 200 };
  const limit = state.user.trial_quota_total || 200;
  const remaining = state.user.trial_quota_remaining ?? Math.max(0, limit - (state.user.trial_quota_used || 0));
  return { remaining: Math.max(0, remaining), limit };
}

function isQuotaExhausted() {
  return Boolean(state.user) && state.user.plan !== 'superadmin' && getQuotaNumbers().remaining <= 0;
}

function syncQuotaWall() {
  const wall = $('quotaWall');
  if (!wall) return;
  const exhausted = isQuotaExhausted();
  wall.hidden = !exhausted;
  if (exhausted) {
    const { limit } = getQuotaNumbers();
    const badge = $('quotaWallBadge');
    if (badge) badge.textContent = `${t('quotaWallBadge')} (0/${limit.toLocaleString()})`;
    $('checkBtn').hidden = true;
    $('busy').hidden = true;
    $('inputError').hidden = true;
    $('result').hidden = true;
    $('historyBlock').hidden = true;
  } else {
    $('checkBtn').hidden = Boolean(state.running);
  }
}

function updateQuotaUi() {
  const pill = $('quotaPill');
  const headerLogout = $('headerSignOutBtn');
  if (headerLogout) {
    headerLogout.hidden = !state.user;
    if (state.user) {
      headerLogout.setAttribute('title', `${t('settingsSignOut')} (${state.user.email})`);
    }
  }
  if (!state.user) {
    pill.hidden = true;
    syncQuotaWall();
    return;
  }
  if (state.user.plan === 'superadmin') {
    pill.textContent = t('planLabelAdmin');
    pill.dataset.quotaState = 'ok';
    pill.setAttribute('title', t('planLabelAdmin'));
    pill.hidden = false;
    syncQuotaWall();
    return;
  }
  const { remaining, limit } = getQuotaNumbers();
  const label = planDisplayLabel(state.user.plan);
  pill.textContent = `${label} · ${remaining.toLocaleString()}/${limit.toLocaleString()}`;
  pill.dataset.quotaState = remaining <= 0 ? 'empty' : remaining <= 10 ? 'low' : 'ok';
  pill.setAttribute('title', `${label}: ${t('quotaPill', { remaining, limit })}`);
  pill.hidden = false;
  syncQuotaWall();
}

function showView(name) {
  $('viewAuth').hidden = name !== 'auth';
  $('viewMain').hidden = name !== 'main';
  $('viewSettings').hidden = name !== 'settings';
}

/* ---------- auth (2-way SSO) ---------- */
// auto = true for refreshes the user did not ask for (panel open, window focus).
async function refreshSession({ silent = false, auto = false } = {}) {
  if (!silent) showAuthError('');
  if (auto && (await getSignedOutFlag())) {
    state.user = null;
    updateQuotaUi();
    showView('auth');
    return false;
  }
  if (!auto) await setSignedOutFlag(false);
  try {
    const session = await mintExtensionToken(state.settings.baseUrl);
    state.user = session.user;
    updateQuotaUi();
    showView('main');
    setStatus('ok');
    return true;
  } catch (err) {
    state.user = null;
    updateQuotaUi();
    showView('auth');
    if (err instanceof ScorerError && err.kind === 'auth') {
      if (!silent) showAuthError(t('authNotSignedIn'));
    } else {
      showAuthError(errorMessage(err));
    }
    return false;
  }
}

/* ---------- active tab & URL privacy ---------- */
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// Only labels the per-site privacy toggle. It never sets the URL sent with a check.
async function syncActiveTabHost() {
  try {
    const tab = await activeTab();
    const norm = normalizePublicUrl(tab?.url);
    state.activeHost = norm ? new URL(norm).hostname : null;
  } catch {
    state.activeHost = null;
  }
  updatePrivacyToggleUi();
}

// The toggle follows the page the text came from, or the active tab when there is none.
function privacyHost() {
  return state.sourceHost || state.activeHost;
}

function setSource(rawUrl) {
  const norm = rawUrl ? normalizePublicUrl(rawUrl) : null;
  state.sourceUrl = norm;
  state.sourceHost = norm ? new URL(norm).hostname : null;
  updatePrivacyToggleUi();
}

function updatePrivacyToggleUi() {
  const chk = $('sitePrivacyToggle');
  const lbl = $('sitePrivacyLabel');
  const host = privacyHost();
  if (!host) {
    chk.checked = true;
    chk.disabled = true;
    lbl.textContent = t('privacySiteUnavailable');
  } else {
    chk.disabled = false;
    chk.checked = isHostExcluded(host, state.settings.excludedHosts);
    lbl.textContent = t('privacySiteToggle', { host });
  }
}

function effectiveSourceUrl() {
  if (!state.sourceUrl || !state.sourceHost) return null;
  if (isHostExcluded(state.sourceHost, state.settings.excludedHosts)) return null;
  return state.sourceUrl;
}

/* ---------- counts & language ---------- */
function currentLang(text) {
  if (state.langOverride) return state.langOverride;
  const d = detectLanguage(text);
  return d.lang === 'other' ? 'en' : d.lang;
}

function updateCounts() {
  const text = $('input').value;
  const words = countWords(text);
  const chars = text.length;
  $('wordCount').textContent = t(words === 1 ? 'wordCountSingular' : 'wordCountPlural', { count: words.toLocaleString() });
  $('charCount').textContent = t('charCount', { count: chars.toLocaleString(), max: LIMITS.maxChars.toLocaleString() });

  const lg = $('langGuess');
  lg.replaceChildren();
  if (words >= 5) {
    const d = detectLanguage(text);
    const lang = currentLang(text);
    const label = `${LANG_LABELS[lang]}${state.langOverride ? '' : d.lang === 'other' ? ` (${t('langNotRecognised')})` : ''}`;
    const btn = el('button', { class: 'linkbtn', type: 'button', title: t('langSwitchTitle') }, label);
    btn.addEventListener('click', () => {
      state.langOverride = currentLang($('input').value) === 'en' ? 'hr' : 'en';
      updateCounts();
    });
    lg.append(btn);
  }
  if (!state.running) showInputError('');
}

/* ---------- extraction ---------- */
const ALL_SITES = { origins: ['http://*/*', 'https://*/*'] };

async function grantPages() {
  const ok = await chrome.permissions.request(ALL_SITES).catch(() => false);
  if (ok) {
    showInputError('');
    toast(t('toastPermissionGranted'));
  }
}

function setMediaContext(ctx) {
  state.mediaContext = ctx || null;
  const bar = $('mediaBar');
  if (!bar) return;
  if (!ctx) {
    bar.hidden = true;
    $('mediaTrackSelect').hidden = true;
    $('mediaAsrNote').hidden = true;
    return;
  }
  const siteLabel = PLATFORM_LABELS[ctx.platform] || ctx.platform;
  const kindLabel = ctx.isAuto ? t('ytCaptionAuto') : t('ytCaptionManual');
  $('mediaSourceBadge').textContent = `${siteLabel} (${(ctx.lang || 'auto').toUpperCase()}, ${kindLabel})`;

  const select = $('mediaTrackSelect');
  select.replaceChildren();
  const tracks = Array.isArray(ctx.tracks) ? ctx.tracks : [];
  if (tracks.length > 1) {
    for (const tr of tracks) {
      const id = tr.vssId || tr.id || '';
      const opt = el('option', { value: id }, tr.label || tr.languageCode || id);
      if (id && id === ctx.selectedTrackId) opt.selected = true;
      select.append(opt);
    }
    select.hidden = false;
  } else {
    select.hidden = true;
  }

  $('mediaAsrNote').hidden = !ctx.isAuto;
  bar.hidden = false;
}

function setInput(text, { mode = 'auto', sourceUrl = null, mediaContext = null } = {}) {
  $('input').value = text;
  state.langOverride = null;
  state.extractionMode = mode;
  setSource(sourceUrl);
  setMediaContext(mediaContext);
  updateCounts();
}

async function applyMediaResult(route, tab, mediaRes) {
  const siteLabel = PLATFORM_LABELS[route.platform] || route.platform;
  if (!mediaRes?.ok) {
    setMediaContext(null);
    if (route.kind === 'youtube') {
      return showInputError(t(mediaRes?.errorCode === 'no_captions' ? 'errYoutubeNoCaptions' : 'errYoutubeFetchFailed'));
    }
    return showInputError(t('errVideoNoCaptions', { site: siteLabel }));
  }

  const timed = extractTimedTranscriptFromResult(mediaRes, parseVttOrSrt);
  const { text, truncated } = truncateTranscript(timed.text, LIMITS.maxChars);
  if (!text) {
    setMediaContext(null);
    return showInputError(route.kind === 'youtube' ? t('errYoutubeNoCaptions') : t('errVideoNoCaptions', { site: siteLabel }));
  }

  const selectedTrackId = mediaRes.selectedVssId || mediaRes.selectedTrackId || '';
  setInput(text, {
    mode: 'auto',
    sourceUrl: mediaRes.url || tab.url,
    mediaContext: {
      kind: route.kind,
      platform: route.platform,
      tabId: tab.id,
      lang: mediaRes.lang || '',
      isAuto: Boolean(mediaRes.isAuto),
      tracks: Array.isArray(mediaRes.tracks) ? mediaRes.tracks : [],
      selectedTrackId,
      cues: timed.cues,
    },
  });

  if (route.kind === 'youtube') {
    toast(t(truncated ? 'toastYoutubeTookTruncated' : 'toastYoutubeTook', {
      words: countWords(text).toLocaleString(),
      lang: (mediaRes.lang || 'auto').toUpperCase(),
      kind: t(mediaRes.isAuto ? 'ytCaptionAuto' : 'ytCaptionManual'),
      max: LIMITS.maxChars.toLocaleString(),
    }));
  } else {
    toast(t(truncated ? 'toastVideoTookTruncated' : 'toastVideoTook', {
      words: countWords(text).toLocaleString(),
      site: siteLabel,
      lang: (mediaRes.lang || 'auto').toUpperCase(),
      max: LIMITS.maxChars.toLocaleString(),
    }));
  }
}

async function switchMediaTrack(trackId) {
  const ctx = state.mediaContext;
  if (!ctx || !ctx.tabId || !trackId) return;
  try {
    const fn = ctx.kind === 'youtube' ? grabYouTubeTranscriptInTab : grabVideoCaptionsInTab;
    const args = ctx.kind === 'youtube' ? [trackId] : [ctx.platform, trackId];
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: ctx.tabId },
      world: 'MAIN',
      func: fn,
      args,
    });
    await applyMediaResult({ kind: ctx.kind, platform: ctx.platform }, { id: ctx.tabId, url: state.sourceUrl }, res?.result);
  } catch {
    toast(t('errYoutubeFetchFailed'));
  }
}

async function takeFrom(mode) {
  document.querySelectorAll('[data-source]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.source === mode)));
  const tab = await activeTab();
  if (!tab?.id) return showInputError(t('errNoTab'));

  try {
    if (mode === 'div_picker') {
      state.pickerTabId = tab.id;
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: startDivPickerInTab,
        args: [{ hint: t('pickerHint'), wordsLabel: getActiveLang() === 'hr' ? 'rijeci' : 'words' }],
      });
      toast(t('toastPickerActive'));
      return;
    }

    if (mode === 'auto') {
      const route = classifyPageUrl(tab.url);
      if (route?.kind === 'youtube') {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          func: grabYouTubeTranscriptInTab,
          args: [null],
        });
        await applyMediaResult(route, tab, res?.result);
        return;
      }

      if (route?.kind === 'video') {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          func: grabVideoCaptionsInTab,
          args: [route.platform, null],
        });
        await applyMediaResult(route, tab, res?.result);
        return;
      }

      if (route?.kind === 'podcast') {
        const siteLabel = PLATFORM_LABELS[route.platform] || route.platform;
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: grabPodcastTranscriptInTab,
          args: [route.platform],
        });
        const pod = res?.result;
        if (!pod?.ok) {
          return showInputError(t('errPodcastNoTranscript', { site: siteLabel }));
        }
        const cleaned = formatTranscriptText(pod.segments || []);
        const { text } = truncateTranscript(cleaned, LIMITS.maxChars);
        if (!text) return showInputError(t('errPodcastNoTranscript', { site: siteLabel }));
        setInput(text, { mode: 'auto', sourceUrl: pod.url || tab.url });
        toast(t('toastPodcastTook', {
          words: countWords(text).toLocaleString(),
          site: siteLabel,
          kind: t(pod.sourceKind === 'transcript' ? 'podcastKindTranscript' : 'podcastKindDescription'),
        }));
        return;
      }

      if (route?.kind === 'social') {
        const siteLabel = PLATFORM_LABELS[route.platform] || route.platform;
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: grabSocialPostInTab,
          args: [route.platform],
        });
        const soc = res?.result;
        if (!soc?.ok) {
          return showInputError(t('errSocialEmpty', { site: siteLabel }));
        }
        const cleaned = cleanExtractedText(soc.text || '');
        const { text } = truncateTranscript(cleaned, LIMITS.maxChars);
        if (!text) return showInputError(t('errSocialEmpty', { site: siteLabel }));
        setInput(text, { mode: 'auto', sourceUrl: soc.url || tab.url });
        if ((soc.itemCount || 0) > 1) {
          toast(t('toastSocialThreadTook', {
            words: countWords(text).toLocaleString(),
            site: siteLabel,
            count: soc.itemCount,
          }));
        } else {
          toast(t('toastSocialTook', {
            words: countWords(text).toLocaleString(),
            site: siteLabel,
          }));
        }
        return;
      }
    }

    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: grabFromPageInTab,
      args: [mode],
    });
    const text = cleanExtractedText(res?.result?.text || '');
    if (!text) {
      return showInputError(t(mode === 'selection' ? 'errEmptySelection' : 'errEmptyPage'));
    }
    setInput(text, { mode, sourceUrl: res?.result?.url || tab.url });
    toast(t('toastWordsTook', { words: countWords(text).toLocaleString(), mode: t(mode === 'selection' ? 'modeSelection' : 'modeAuto') }));
  } catch (err) {
    const msg = String(err?.message || err);
    if (/cannot be scripted|chrome:\/\/|webstore|extensions gallery|edge:\/\//i.test(msg)) {
      return showInputError(t('errRestrictedPage'));
    }
    return showInputError(t('errNeedsPermission'), { permission: true });
  }
}

/* ---------- scoring ---------- */
function errorMessage(err) {
  if (!(err instanceof ScorerError)) return String(err?.message || err);
  switch (err.kind) {
    case 'offline': return t('errOffline');
    case 'timeout': return t('errTimeout');
    case 'cancelled': return t('errCancelled');
    case 'auth': return t('errAuth');
    case 'payment': return t('errPayment');
    case 'rate': return err.retryAfter ? t('errRate', { wait: err.retryAfter }) : t('errRateGeneric');
    case 'overload': return err.retryAfter ? t('errOverload', { wait: err.retryAfter }) : t('errOverloadGeneric');
    case 'input': return t('errTooManyChars', { max: LIMITS.maxChars.toLocaleString(), chars: $('input').value.length.toLocaleString() });
    default: return err.message;
  }
}

async function runCheck() {
  if (state.running) return;
  const text = normaliseInput($('input').value);
  const words = countWords(text);
  if (words === 0) return showInputError(t('errEmptyInput'));
  if (words < LIMITS.minWords) return showInputError(t('errTooShort', { words, min: LIMITS.minWords }));
  if (text.length > LIMITS.maxChars) return showInputError(t('errTooManyChars', { max: LIMITS.maxChars.toLocaleString(), chars: text.length.toLocaleString() }));
  if (words > LIMITS.maxWords) return showInputError(t('errTooManyWords', { max: LIMITS.maxWords.toLocaleString(), words: words.toLocaleString() }));
  showInputError('');

  const ctrl = new AbortController();
  state.running = ctrl;
  $('checkBtn').hidden = true;
  $('busy').hidden = false;

  try {
    const sourceUrl = effectiveSourceUrl();
    const result = await scoreText(state.settings, text, {
      signal: ctrl.signal,
      lang: state.langOverride || 'auto',
      extractionMode: state.extractionMode,
      sourceUrl,
      paragraphs: true,
      windows: true,
    });
    if (result.usage && state.user) {
      state.user.trial_quota_remaining = result.usage.remaining;
      state.user.trial_quota_used = (result.usage.limit || 200) - result.usage.remaining;
      updateQuotaUi();
    }
    const lang = (!state.langOverride && result.serverBand?.lang) || currentLang(text);
    renderResult(text, words, lang, result, sourceUrl);
    setStatus('ok');
    if (state.settings.keepHistory) {
      await addHistory({ pct: result.pct, band: bandFor(result).id, words, preview: text.replace(/\s+/g, ' ') });
      renderHistory();
    }
  } catch (err) {
    if (err instanceof ScorerError && err.kind === 'cancelled') {
      toast(t('errCancelled'));
    } else if (err instanceof ScorerError && err.kind === 'payment') {
      if (state.user) {
        state.user.trial_quota_remaining = 0;
        state.user.trial_quota_used = state.user.trial_quota_total || 200;
      }
      updateQuotaUi();
    } else if (err instanceof ScorerError && err.kind === 'auth') {
      state.user = null;
      updateQuotaUi();
      showView('auth');
      showAuthError(t('errAuth'));
    } else {
      showInputError(errorMessage(err));
      if (err?.kind === 'offline' || err?.kind === 'timeout') setStatus('down');
    }
  } finally {
    state.running = null;
    $('checkBtn').hidden = isQuotaExhausted();
    $('busy').hidden = true;
  }
}

/* ---------- result rendering ---------- */
function drawMeter(zones, score, {
  meterId = 'meter',
  legendId = 'meterLegend',
  pinId = 'meterPin',
  labels = null,
} = {}) {
  const meter = $(meterId);
  meter.querySelectorAll('.meter__zone').forEach((z) => z.remove());
  const legend = $(legendId);
  legend.replaceChildren();
  const zoneLabels = labels || { human: t('bandHuman'), mixed: t('bandMixed'), ai: t('bandAi'), none: '' };
  let from = 0;
  zones.forEach((z, i) => {
    const to = i === zones.length - 1 ? 1 : Math.max(from, Math.min(1, z.to));
    const widthPct = (to - from) * 100;
    meter.insertBefore(
      el('span', { class: `meter__zone meter__zone--${z.band}`, style: `width:${widthPct.toFixed(2)}%` }),
      $(pinId),
    );
    if (zoneLabels[z.band]) {
      legend.append(el('span', {}, zoneLabels[z.band]));
    }
    from = to;
  });
  return Math.max(0, Math.min(100, score * 100));
}

function bandLabel(bandId) {
  return {
    human: t('bandHuman'),
    mixed: t('bandMixed'),
    ai: t('bandAi'),
    short: t('bandShort'),
    none: t('bandNone'),
  }[bandId] || t('bandNone');
}

function setInfoTip(id, text) {
  const btn = $(id);
  if (!btn) return;
  const msg = text || '';
  btn.dataset.tip = msg;
  btn.setAttribute('aria-label', msg || 'Info');
}

function explainBand(band, langLabel) {
  switch (band.id) {
    case 'ai': return t('explainAi', { lang: langLabel });
    case 'human': return t('explainHuman', { lang: langLabel });
    case 'mixed': return t('explainMixed');
    case 'short': return t('explainShort');
    default: return t('explainNoBand');
  }
}

function renderTechnicalHints(r) {
  const card = $('techCard');
  const th = technicalHintsSummary(r.technicalHints);
  if (!th) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const bandMap = { low: 'human', moderate: 'mixed', high: 'ai' };
  const labelMap = { low: t('techHintsLow'), moderate: t('techHintsModerate'), high: t('techHintsHigh') };
  card.dataset.band = bandMap[th.level] || 'mixed';
  $('techScoreNum').textContent = String(th.score);
  $('techScoreBand').textContent = labelMap[th.level] || th.level;
  $('techMeter').setAttribute('aria-valuenow', String(th.score));

  const techZones = [{ band: 'human', to: 0.2 }, { band: 'mixed', to: 0.5 }, { band: 'ai', to: 1 }];
  const target = drawMeter(techZones, th.score / 100, {
    meterId: 'techMeter',
    legendId: 'techMeterLegend',
    pinId: 'techMeterPin',
    labels: { human: t('techHintsLow'), mixed: t('techHintsModerate'), ai: t('techHintsHigh') },
  });
  const pin = $('techMeterPin');
  pin.style.left = '0%';
  requestAnimationFrame(() => { pin.style.left = `${target.toFixed(1)}%`; });

  const explain = th.rhythmEvaluated
    ? t('techHintsExplain')
    : `${t('techHintsExplain')} ${t('techHintsRhythmSkipped')}`;
  setInfoTip('techInfoBtn', explain);

  const chips = $('techChips');
  chips.replaceChildren();
  if (th.counts && typeof th.counts === 'object') {
    chips.hidden = false;
    const entries = Object.entries(th.counts).slice(0, 6);
    if (entries.length === 0) {
      chips.append(el('span', { class: 'chip' }, t('techHintsClean')));
    } else {
      for (const [kind, count] of entries) {
        chips.append(el('span', { class: 'chip chip--note' }, `${count}x ${kind}`));
      }
    }
  } else {
    chips.hidden = true;
  }
}

function drawGaugeSvg(pct, bandId, bandText, zones, techMarker = null) {
  const svg = $('gaugeSvg');
  if (!svg) return;
  const cx = 120;
  const cy = 112;
  const START = 200;
  const END = -20;
  const ang = (v) => START - ((START - END) * v) / 100;
  const pt = (r, a) => [cx + r * Math.cos((a * Math.PI) / 180), cy - r * Math.sin((a * Math.PI) / 180)];
  const arc = (r, v0, v1) => {
    const a0 = ang(v0);
    const a1 = ang(v1);
    const [x0, y0] = pt(r, a0);
    const [x1, y1] = pt(r, a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a0 - a1 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const clamped = Math.min(99, Math.max(1, Math.round(pct)));
  const colorMap = { human: '#10b981', mixed: '#f59e0b', ai: '#f43f5e' };
  const activeColor = colorMap[bandId] || '#38bdf8';
  const [mx0, my0] = pt(104, ang(0));
  const [mx1, my1] = pt(104, ang(100));
  const trackCol = document.documentElement.dataset.theme === 'light' ? '#cbd5e1' : '#1e2c44';
  const inkCol = document.documentElement.dataset.theme === 'light' ? '#0f172a' : '#f8fafc';
  const mutedCol = document.documentElement.dataset.theme === 'light' ? '#475569' : '#94a3b8';

  const ns = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}, text = null) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text != null) node.textContent = String(text);
    return node;
  };
  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'extGaugeGrad', x1: '0', x2: '1' });
  grad.append(
    svgEl('stop', { offset: '0', 'stop-color': '#10b981' }),
    svgEl('stop', { offset: '1', 'stop-color': activeColor }),
  );
  defs.append(grad);

  const children = [defs];
  let prev2 = 0;
  for (const z of zones) {
    const from = prev2;
    const to = Math.round(z.to * 100);
    prev2 = to;
    children.push(svgEl('path', {
      d: arc(100, from, to),
      stroke: colorMap[z.band] || '#334a6d',
      'stroke-width': '3',
      fill: 'none',
    }));
  }
  children.push(
    svgEl('path', { d: arc(84, 0, 100), stroke: trackCol, 'stroke-width': '14', 'stroke-linecap': 'round', fill: 'none' }),
    svgEl('path', { d: arc(84, 0, clamped), stroke: 'url(#extGaugeGrad)', 'stroke-width': '14', 'stroke-linecap': 'round', fill: 'none' }),
  );
  if (techMarker && typeof techMarker.score === 'number' && techMarker.score > 0) {
    const mVal = Math.min(100, Math.max(0, techMarker.score));
    const [dx, dy] = pt(100, ang(mVal));
    const sz = 5.5;
    const mColor = { low: '#10b981', moderate: '#f59e0b', high: '#f43f5e' }[techMarker.level] || '#f59e0b';
    const diamond = svgEl('polygon', {
      points: `${dx.toFixed(2)},${(dy - sz).toFixed(2)} ${(dx + sz).toFixed(2)},${dy.toFixed(2)} ${dx.toFixed(2)},${(dy + sz).toFixed(2)} ${(dx - sz).toFixed(2)},${dy.toFixed(2)}`,
      fill: mColor,
      stroke: inkCol,
      'stroke-width': '1.5',
    });
    diamond.append(svgEl('title', {}, `AI Technical Hints: ${techMarker.score}/100`));
    children.push(diamond);
  }
  const pctText = svgEl('text', {
    x: cx,
    y: cy + 2,
    'text-anchor': 'middle',
    fill: inkCol,
    'font-size': '32',
    'font-weight': '700',
    'font-family': 'Fira Code,Consolas,monospace',
  });
  pctText.append(document.createTextNode(String(clamped)), svgEl('tspan', { 'font-size': '15', fill: mutedCol }, '%'));
  children.push(
    pctText,
    svgEl('text', { x: cx, y: cy + 23, 'text-anchor': 'middle', fill: mutedCol, 'font-size': '11', 'font-weight': '600' }, bandText),
    svgEl('text', { x: mx0 + 6, y: my0 + 16, 'text-anchor': 'middle', fill: mutedCol, 'font-size': '10' }, '0'),
    svgEl('text', { x: mx1 - 6, y: my1 + 16, 'text-anchor': 'middle', fill: mutedCol, 'font-size': '10' }, '100'),
  );
  svg.replaceChildren(...children);
}

function renderResult(text, words, lang, r, sourceUrl) {
  const band = bandFor(r);
  const langLabel = LANG_LABELS[lang] || 'English';
  state.last = { text, r, band, lang, words, sourceUrl };

  $('result').hidden = false;
  $('scoreCard').dataset.band = band.id;
  $('scoreNum').textContent = Math.min(99, Math.max(1, Math.round(r.pct)));
  $('scoreBand').textContent = bandLabel(band.id);

  const zones = zonesFor(r);
  const thSum = technicalHintsSummary(r.technicalHints);
  drawGaugeSvg(r.pct, band.id, bandLabel(band.id), zones, thSum && thSum.score > 0 ? thSum : null);
  const target = drawMeter(zones, r.score);
  const pin = $('meterPin');
  pin.style.left = '0%';
  requestAnimationFrame(() => { pin.style.left = `${target.toFixed(1)}%`; });

  setInfoTip('scoreInfoBtn', explainBand(band, langLabel));

  const modeKey = state.extractionMode === 'div_picker' ? 'modePicker' : state.extractionMode === 'selection' ? 'modeSelection' : 'modeAuto';
  const chips = $('scoreChips');
  chips.replaceChildren(
    el('span', { class: 'chip' }, t(words === 1 ? 'wordCountSingular' : 'wordCountPlural', { count: words.toLocaleString() })),
    el('span', { class: 'chip' }, langLabel),
    el('span', { class: 'chip' }, t(modeKey)),
  );
  if (r.windowed) chips.append(el('span', { class: 'chip' }, t('chipWindows', { count: r.nWindows })));
  if (r.spread > 0.25) {
    const partsBtn = el('button', { type: 'button', class: 'chip chip--note' }, t('chipPartsDiffer'));
    partsBtn.style.cursor = 'pointer';
    partsBtn.addEventListener('click', () => {
      const fold = $('detailsFold');
      if (fold) {
        fold.open = true;
        fold.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    chips.append(partsBtn);
  }
  if (thSum && (thSum.level === 'moderate' || thSum.level === 'high')) {
    const cls = thSum.level === 'high' ? 'chip chip--tech-high' : 'chip chip--tech-mod';
    const markerBtn = el('button', { type: 'button', class: cls }, t('chipTechHintsMarker', { score: thSum.score }));
    markerBtn.addEventListener('click', () => {
      $('techCard')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    chips.append(markerBtn);
  }

  renderTechnicalHints(r);

  // Three-hills distribution
  const probs = $('probs');
  probs.replaceChildren();
  const rows = [
    [t('distHuman'), r.probs.human, 'var(--score-human)'],
    [t('distHumanized'), r.probs.humanized_ai, 'var(--score-mixed)'],
    [t('distRawAi'), r.probs.raw_ai, 'var(--score-ai)'],
  ];
  for (const [label, v, color] of rows) {
    probs.append(el('div', { class: 'prob' },
      el('span', {}, label),
      el('span', { class: 'prob__bar' }, el('i', { style: `width:${(v * 100).toFixed(1)}%;background:${color}` })),
      el('span', { class: 'prob__val' }, `${Math.round(v * 100)}%`)));
  }

  // Paragraph breakdown (scorer-v3)
  const paraCard = $('paragraphsCard');
  const paraList = $('paragraphsList');
  paraList.replaceChildren();
  const paras = Array.isArray(r.paragraphs) ? r.paragraphs : [];
  paraCard.hidden = paras.length === 0;
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    const pPct = Math.round((p.score || 0) * 100);
    const borderCol = pPct >= 68 ? 'var(--bad)' : pPct >= 49 ? 'var(--warn)' : 'var(--ok)';
    paraList.append(el('div', { class: 'para-item', style: `border-left-color:${borderCol}` },
      el('div', { class: 'para-item__head' },
        el('span', {}, `#${i + 1} (${p.words || countWords(p.text || '')} w)`),
        el('span', {}, `${pPct}%`)),
      el('p', { class: 'para-item__text' }, p.text || '')));
  }

  // Flagged sentences
  const list = $('flagsList');
  list.replaceChildren();
  const flagged = r.sentences ? flagSentences(r.sentences, Math.max(1, Math.ceil(r.nWindows / 2))) : [];
  if (!r.sentences) {
    $('flagsIntro').textContent = t('flagsSkipped', { max: LIMITS.sentenceMaxWords.toLocaleString() });
    $('flagsIntro').hidden = false;
  } else if (flagged.length === 0) {
    $('flagsIntro').textContent = t('flagsNone');
    $('flagsIntro').hidden = false;
  } else {
    $('flagsIntro').textContent = '';
    $('flagsIntro').hidden = true;
    for (const f of flagged) {
      const seekSec = state.mediaContext?.cues?.length
        ? findTimestampForSentence(text, f.text, state.mediaContext.cues)
        : null;
      const seekBtn = seekSec != null
        ? el('button', {
          type: 'button',
          class: 'chip flag-seek',
          title: t('flagSeekTitle', { time: formatTimestamp(seekSec) }),
        }, `▶ ${formatTimestamp(seekSec)}`)
        : null;
      if (seekBtn) {
        const targetTabId = state.mediaContext.tabId;
        seekBtn.addEventListener('click', () => {
          chrome.scripting.executeScript({
            target: { tabId: targetTabId },
            world: 'MAIN',
            func: seekVideoInTab,
            args: [seekSec],
          }).catch(() => {});
        });
      }
      list.append(el('li', {}, el('span', {}, f.text), seekBtn, el('span', { class: 'chip chip--ai' }, String(Math.round(f.score * 100)))));
    }
  }

  const doc = $('docView');
  doc.replaceChildren();
  for (const run of markRuns(text, flagged)) {
    doc.append(run.mark ? el('mark', {}, run.text) : document.createTextNode(run.text));
  }

  drawStrip(text, r);
  const detailsFold = $('detailsFold');
  if (detailsFold) {
    detailsFold.open = Boolean(r.windows.length >= 2 && (r.spread > 0.25 || r.serverBand?.mixed_signal_guard));
  }
  $('result').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

function drawStrip(text, r) {
  const box = $('strip');
  box.replaceChildren();
  $('stripBlock').hidden = r.windows.length < 2;
  if (r.windows.length < 2) return;
  const limit = r.serverBand?.aiAbove ?? null;
  for (const w of r.windows) {
    const bar = el('button', {
      class: `strip__bar${limit != null && w.score > limit ? ' is-high' : ''}`,
      type: 'button',
      style: `height:${Math.max(8, w.score * 100)}%`,
    });
    bar.addEventListener('click', () => {
      const doc = $('docView');
      doc.replaceChildren(
        document.createTextNode(text.slice(0, w.start)),
        el('mark', { class: 'mark--window' }, text.slice(w.start, w.end)),
        document.createTextNode(text.slice(w.end)),
      );
      $('textFold').open = true;
      doc.querySelector('mark')?.scrollIntoView({ block: 'center' });
    });
    box.append(bar);
  }
  if (limit != null) box.append(el('span', { class: 'strip__limit', style: `bottom:${limit * 100}%` }));
}

async function copyResult() {
  const s = state.last;
  if (!s) return;
  const th = technicalHintsSummary(s.r.technicalHints);
  const lines = [
    `Stellar AI Detector: ${s.r.pct.toFixed(1)} / 100 (${bandLabel(s.band.id)})`,
    ...(th ? [`${t('techHintsTitle')}: ${th.score} / 100`] : []),
    `${s.words} words | ${LANG_LABELS[s.lang] || 'English'}`,
    t('calloutBody'),
  ];
  await navigator.clipboard.writeText(lines.join('\n'));
  toast(t('toastCopied'));
}

/* ---------- redacted feedback modal ---------- */
function openFeedbackModal(label) {
  if (!state.last) return;
  state.pendingFeedbackLabel = label;
  const { redacted, counts } = redactPii(state.last.text);
  $('modalEmailBadge').textContent = t('modalMaskedEmails', { count: counts.emails });
  $('modalPhoneBadge').textContent = t('modalMaskedPhones', { count: counts.phones });
  $('modalRedactedText').value = redacted;
  $('modalUserNote').value = '';
  $('feedbackModal').hidden = false;
  $('modalRedactedText').focus();
}

async function confirmFeedback() {
  if (!state.last || !state.pendingFeedbackLabel) return;
  const text = $('modalRedactedText').value.trim();
  if (!text) return;
  const btn = $('modalConfirmBtn');
  btn.disabled = true;
  // Re-check the per-site exclusion now: the user may have switched it on after the check.
  const srcHost = state.last.sourceUrl ? new URL(state.last.sourceUrl).hostname : null;
  const feedbackUrl = srcHost && !isHostExcluded(srcHost, state.settings.excludedHosts) ? state.last.sourceUrl : null;
  try {
    await submitFeedback(state.settings, {
      text,
      user_label: state.pendingFeedbackLabel,
      user_note: redactPii($('modalUserNote').value.trim()).redacted,
      ai_score: state.last.r.score,
      band_id: state.last.r.serverBand?.id || null,
      lang: state.last.lang,
      source_url: feedbackUrl,
      server_version: state.last.r.serverVersion || '3.1.0',
      model_version: state.last.r.modelVersion || 'scorer-v3',
    });
    $('feedbackModal').hidden = true;
    toast(t('toastFeedbackSent'));
  } catch (err) {
    toast(errorMessage(err));
  } finally {
    btn.disabled = false;
  }
}

/* ---------- history & settings ---------- */
function scoreColor(band) {
  return { human: 'var(--score-human)', mixed: 'var(--score-mixed)', ai: 'var(--score-ai)' }[band] || 'var(--raised)';
}

async function renderHistory() {
  const list = $('historyList');
  const items = state.settings.keepHistory ? await getHistory() : [];
  $('historyBlock').hidden = items.length === 0;
  list.replaceChildren();
  for (const h of items.slice(0, 6)) {
    const when = new Date(h.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    list.append(el('li', {},
      el('span', { class: 'history__num', style: `background:${scoreColor(h.band)}` }, String(Math.round(h.pct))),
      el('span', { class: 'history__text' }, el('b', {}, h.preview || '...'), el('span', {}, `${h.words} | ${when}`))));
  }
}

function openSettings(open) {
  if (!open) {
    showView(state.user ? 'main' : 'auth');
    return;
  }
  showView('settings');
  $('keepHistory').checked = state.settings.keepHistory;
  $('excludedCountLabel').textContent = t('settingsExcludedTitle', { count: (state.settings.excludedHosts || []).length });
  $('accountText').textContent = state.user
    ? t('settingsSignedInAs', {
      email: state.user.email,
      remaining: state.user.trial_quota_remaining ?? 0,
      total: state.user.trial_quota_total ?? 200,
    })
    : t('settingsNotSignedIn');
  $('settingsSignInBtn').hidden = Boolean(state.user);
  $('openDashboardBtn').hidden = !state.user;
  $('signOutBtn').hidden = !state.user;
  $('siteAccessRow').hidden = true;
  chrome.permissions.contains(ALL_SITES).then((has) => { $('siteAccessRow').hidden = !has; }, () => {});
  applyTheme();
  applyI18n();
}

/* ---------- wiring ---------- */
function wire() {
  $('input').addEventListener('input', () => {
    // Typed or pasted text no longer belongs to the extracted page: send no URL with it.
    if (state.sourceUrl || state.extractionMode !== 'auto') {
      state.extractionMode = 'auto';
      setSource(null);
    }
    if (state.mediaContext) setMediaContext(null);
    updateCounts();
  });
  $('mediaTrackSelect')?.addEventListener('change', (e) => {
    switchMediaTrack(e.target.value);
  });
  $('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runCheck(); }
  });
  $('checkBtn').addEventListener('click', runCheck);
  $('cancelBtn').addEventListener('click', () => state.running?.abort());
  $('copyBtn').addEventListener('click', copyResult);

  // Quota wall upgrade CTAs
  document.querySelectorAll('[data-upgrade-plan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const plan = btn.dataset.upgradePlan || 'pro';
      chrome.tabs.create({
        url: `${trimBase(state.settings.baseUrl)}/admin/plan?plan=${encodeURIComponent(plan)}&interval=month&src=extension_quota_wall`,
      });
    });
  });
  $('quotaWallAllPlansBtn')?.addEventListener('click', () => {
    const path = getActiveLang() === 'hr' ? '/hr/cijene' : '/en/pricing';
    chrome.tabs.create({ url: `${trimBase(state.settings.baseUrl)}${path}?src=extension_quota_wall` });
  });
  $('quotaWallRefreshBtn')?.addEventListener('click', async () => {
    const ok = await refreshSession({ silent: true });
    if (ok && !isQuotaExhausted()) {
      await renderHistory();
      toast(t('quotaWallRefreshed'));
    } else if (ok) {
      toast(t('errPayment'));
    }
  });

  document.querySelectorAll('[data-source]').forEach((b) => {
    b.addEventListener('click', () => takeFrom(b.dataset.source));
  });

  $('sitePrivacyToggle').addEventListener('change', async () => {
    const host = privacyHost();
    if (!host) return;
    const excludedHosts = await toggleHostExclusion(host);
    state.settings = await getSettings();
    state.settings.excludedHosts = excludedHosts;
    updatePrivacyToggleUi();
  });

  $('themeToggleBtn').addEventListener('click', async () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    const next = isDark ? 'light' : 'dark';
    state.settings = await saveSettings({ theme: next });
    applyTheme();
  });

  $('langToggleBtn').addEventListener('click', async () => {
    const next = getActiveLang() === 'en' ? 'hr' : 'en';
    state.settings = await saveSettings({ uiLang: next });
    setActiveLang(next);
    applyI18n();
  });

  $('statusChip').addEventListener('click', () => {
    health(state.settings).then(() => { setStatus('ok'); toast(t('statusOnline')); }, (e) => { setStatus('down'); toast(errorMessage(e)); });
  });

  // Auth gate
  $('googleSignInBtn').addEventListener('click', () => {
    const lang = getActiveLang();
    chrome.tabs.create({ url: `${trimBase(state.settings.baseUrl)}/api/v1/auth/google/start?lang=${lang}` });
  });
  $('openWebSignIn').addEventListener('click', () => {
    const lang = getActiveLang();
    chrome.tabs.create({ url: `${trimBase(state.settings.baseUrl)}/${lang}/` });
  });
  $('checkSessionBtn').addEventListener('click', () => refreshSession({ silent: false }));
  $('sendMagicBtn').addEventListener('click', async () => {
    const email = $('magicEmailInput').value.trim();
    if (!email || !email.includes('@')) {
      $('magicStatus').textContent = t('authInvalidEmail');
      return;
    }
    $('magicStatus').textContent = t('authChecking');
    try {
      await requestMagicLink(state.settings.baseUrl, email, getActiveLang());
      $('magicStatus').textContent = t('authMagicSent');
    } catch (err) {
      $('magicStatus').textContent = errorMessage(err);
    }
  });

  // Info tooltips (click/tap toggle + outside/Esc close)
  const closeInfoTips = (except = null) => {
    document.querySelectorAll('.info-tip.is-open').forEach((b) => {
      if (b !== except) b.classList.remove('is-open');
    });
  };
  document.querySelectorAll('.info-tip').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !btn.classList.contains('is-open');
      closeInfoTips(btn);
      btn.classList.toggle('is-open', willOpen);
    });
  });
  document.addEventListener('click', () => closeInfoTips());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeInfoTips();
  });

  // Feedback modal
  document.querySelectorAll('[data-feedback-label]').forEach((b) => {
    b.addEventListener('click', () => openFeedbackModal(b.dataset.feedbackLabel));
  });
  $('modalCancelBtn').addEventListener('click', () => { $('feedbackModal').hidden = true; });
  $('modalConfirmBtn').addEventListener('click', confirmFeedback);

  // Settings
  $('openSettings').addEventListener('click', () => openSettings(true));
  $('closeSettings').addEventListener('click', () => {
    openSettings(false);
    refreshSession({ silent: true, auto: true });
  });
  $('openDashboardBtn').addEventListener('click', () => {
    const path = getActiveLang() === 'hr' ? '/hr/nadzorna-ploca' : '/en/dashboard';
    chrome.tabs.create({ url: `${trimBase(state.settings.baseUrl)}${path}` });
  });
  $('openWebsiteBtn')?.addEventListener('click', () => {
    const lang = getActiveLang();
    chrome.tabs.create({ url: `https://detector.stellar-insights.com/${lang}/` });
  });
  $('openGithubBtn')?.addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://github.com/cacan/stellar-ai-detector-extension' });
  });
  const handleSignOut = async () => {
    let serverOk = true;
    try {
      await logout(state.settings);
    } catch (err) {
      // A 401 means the session was already gone, which is still a completed sign-out.
      serverOk = err instanceof ScorerError && err.kind === 'auth';
    }
    await setSignedOutFlag(!serverOk);
    await clearHistory();
    state.user = null;
    state.last = null;
    $('result').hidden = true;
    updateQuotaUi();
    await renderHistory();
    openSettings(false);
    showView('auth');
    toast(t(serverOk ? 'toastSignedOut' : 'toastSignedOutLocal'));
  };
  $('headerSignOutBtn').addEventListener('click', handleSignOut);
  $('signOutBtn').addEventListener('click', handleSignOut);
  $('settingsSignInBtn').addEventListener('click', () => openSettings(false));

  document.querySelectorAll('[data-theme-choice]').forEach((b) => {
    b.addEventListener('click', async () => {
      state.settings = await saveSettings({ theme: b.dataset.themeChoice });
      applyTheme();
    });
  });
  document.querySelectorAll('[data-lang-choice]').forEach((b) => {
    b.addEventListener('click', async () => {
      const choice = b.dataset.langChoice;
      state.settings = await saveSettings({ uiLang: choice });
      setActiveLang(choice);
      applyI18n();
    });
  });
  $('keepHistory').addEventListener('change', async (e) => {
    state.settings = await saveSettings({ keepHistory: e.target.checked });
    if (!e.target.checked) await clearHistory();
    renderHistory();
  });
  $('clearExcludedBtn').addEventListener('click', async () => {
    state.settings = await saveSettings({ excludedHosts: [] });
    $('excludedCountLabel').textContent = t('settingsExcludedTitle', { count: 0 });
    updatePrivacyToggleUi();
  });
  $('revokeSitesBtn').addEventListener('click', async () => {
    const removed = await chrome.permissions.remove(ALL_SITES).catch(() => false);
    if (removed) {
      $('siteAccessRow').hidden = true;
      toast(t('toastSitesRevoked'));
    }
  });
  $('clearHistory').addEventListener('click', async () => {
    await clearHistory();
    renderHistory();
    toast(t('toastHistoryCleared'));
  });

  // Runtime messages from DIV Box Picker & background auth relay
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender?.id !== chrome.runtime.id) return;
    if (msg?.type === 'DIV_PICKER_RESULT') {
      if (state.pickerTabId && sender?.tab?.id !== state.pickerTabId) return;
      state.pickerTabId = null;
      const text = cleanExtractedText(msg.text || '');
      if (!text) return showInputError(t('errEmptyPage'));
      setInput(text, { mode: 'div_picker', sourceUrl: msg.sourceUrl });
      toast(t('toastWordsTook', { words: countWords(text).toLocaleString(), mode: t('modePicker') }));
    } else if (msg?.type === 'DIV_PICKER_CANCELLED') {
      if (state.pickerTabId && sender?.tab?.id !== state.pickerTabId) return;
      state.pickerTabId = null;
      toast(t('toastPickerCancelled'));
    } else if (msg?.type === 'AUTH_SESSION_UPDATED' && !state.user) {
      refreshSession({ silent: true });
    }
  });

  chrome.tabs.onActivated.addListener(() => { syncActiveTabHost(); });
  window.addEventListener('focus', () => {
    syncActiveTabHost();
    if (!state.user) refreshSession({ silent: true, auto: true });
  });
  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes.pending?.newValue) handlePending();
  });
}

async function handlePending() {
  const pending = await takePending();
  if (!pending?.text) return;
  const text = normaliseInput(pending.text);
  setInput(text, { mode: pending.extractionMode || 'selection', sourceUrl: pending.sourceUrl });
  if (pending.autoCheck && state.user) runCheck();
}

async function init() {
  state.settings = await getSettings();
  await initI18n(state.settings.uiLang);
  applyTheme();
  applyI18n();
  $('versionLine').textContent = `Stellar AI Detector v${chrome.runtime.getManifest().version}`;
  wire();
  await syncActiveTabHost();
  await renderHistory();
  await refreshSession({ silent: true, auto: true });
  health(state.settings).then(() => setStatus('ok'), () => setStatus('down'));
  await handlePending();
}

init();

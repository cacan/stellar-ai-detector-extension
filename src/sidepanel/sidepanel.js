import { API_BASE_URL, DEFAULT_SETTINGS, LIMITS, clampSabMinWords } from '../lib/config.js';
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
import {
  SPOT_A_BOT_LIMITS,
  classifySpotABotUrl,
  expandThreadStepInTab,
  grabCommentsInTab,
  groupCommentsByAuthor,
  highlightAuthorCommentsInTab,
  rankScoredAuthors,
  spotABotPageKey,
  startPostPickerInTab,
} from '../lib/spot-a-bot.js';

const $ = (id) => document.getElementById(id);

let resultSectionEl = null;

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
  mainMode: 'text',   // 'text' | 'sab'
  spotABot: {
    route: null,
    tabId: null,
    url: null,
    scan: null,
    selectedKeys: new Set(),
    activeAuthorKey: null,
    scored: [],
    running: null,
    autoExpand: true,
    expanding: null,
  },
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
    document.querySelectorAll('.para-item__edit-btn').forEach((b) => { b.textContent = t('paraEditBtn'); });
    document.querySelectorAll('.para-item__cancel-btn').forEach((b) => { b.textContent = t('paraCancelBtn'); });
    document.querySelectorAll('.para-item__resubmit-btn').forEach((b) => {
      if (!b.disabled) b.textContent = t('paraResubmitBtn');
    });
    document.querySelectorAll('.para-item__history').forEach((node) => {
      if (!node.hidden && node.dataset.before != null && node.dataset.after != null) {
        node.textContent = t('paraBeforeAfter', {
          before: node.dataset.before,
          after: node.dataset.after,
          delta: node.dataset.delta || '0%',
        });
      }
    });
  }
  document.querySelectorAll('[data-lang-choice]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.langChoice === (state.settings.uiLang || 'auto')));
  });
  updatePrivacyToggleUi();
  updateCounts();
  renderSpotABotUi();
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
    parkResultHome();
    if (resultSectionEl) resultSectionEl.hidden = true;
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
    syncSpotABotTab(tab);
  } catch {
    state.activeHost = null;
    syncSpotABotTab(null);
  }
  updatePrivacyToggleUi();
}

/* ---------- Spot-a-bot ---------- */
function parkResultHome() {
  const anchor = $('resultHomeAnchor');
  const resultEl = resultSectionEl || $('result');
  if (anchor && resultEl && anchor.parentNode && resultEl.previousElementSibling !== anchor) {
    anchor.after(resultEl);
  }
  const banner = $('sabActiveBanner');
  if (banner) banner.hidden = true;
}

function ensureResultConnected() {
  const resultEl = resultSectionEl || $('result');
  if (resultEl && !resultEl.isConnected) {
    parkResultHome();
  }
  return resultEl;
}

function setMainMode(mode) {
  const next = mode === 'sab' ? 'sab' : 'text';
  state.mainMode = next;

  const textPanel = $('textCheckPanel');
  const sabSection = $('spotABotSection');
  const sabBtn = $('sabModeBtn');
  const historyBlock = $('historyBlock');

  if (sabBtn) sabBtn.setAttribute('aria-pressed', String(next === 'sab'));
  if (next === 'sab') {
    document.querySelectorAll('[data-source]').forEach((b) => {
      if (b.dataset.source !== 'spot_a_bot') b.setAttribute('aria-pressed', 'false');
    });
    if (!state.spotABot.activeAuthorKey) {
      parkResultHome();
      const resEl = ensureResultConnected();
      if (resEl) resEl.hidden = true;
    }
  } else {
    parkResultHome();
  }
  if (textPanel) textPanel.hidden = next !== 'text';
  if (sabSection) sabSection.hidden = next !== 'sab';
  if (historyBlock) {
    historyBlock.hidden = next === 'sab' || isQuotaExhausted() || !state.settings.keepHistory;
  }
}

function spotABotBandLabel(band) {
  switch (band?.id) {
    case 'ai': return t('bandAi');
    case 'mixed': return t('bandMixed');
    case 'human': return t('bandHuman');
    case 'short': return t('bandShort');
    default: return t('bandNone');
  }
}

function spotABotMinWords() {
  return clampSabMinWords(state.settings?.sabMinWords);
}

function spotABotQuotaCap() {
  return state.user?.plan === 'superadmin'
    ? Infinity
    : getQuotaNumbers().remaining;
}

function showSpotABotMessage(msg, { permission = false, kind = 'warn' } = {}) {
  const box = $('sabMessage');
  if (!box) return;
  if (!msg) {
    box.replaceChildren();
    box.hidden = true;
    return;
  }
  box.dataset.kind = kind;
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('class', 'sab-msg__icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('width', '15');
  icon.setAttribute('height', '15');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '2.1');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');
  const tri = document.createElementNS(ns, 'path');
  tri.setAttribute('d', 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z');
  const l1 = document.createElementNS(ns, 'line');
  l1.setAttribute('x1', '12'); l1.setAttribute('y1', '9'); l1.setAttribute('x2', '12'); l1.setAttribute('y2', '13');
  const l2 = document.createElementNS(ns, 'line');
  l2.setAttribute('x1', '12'); l2.setAttribute('y1', '17'); l2.setAttribute('x2', '12.01'); l2.setAttribute('y2', '17');
  icon.append(tri, l1, l2);

  const textSpan = el('span', { class: 'sab-msg__text' }, msg);
  if (permission) {
    textSpan.append(' ', el('button', { class: 'linkbtn', type: 'button', id: 'sabGrantBtn' }, t('grantPagesBtn')));
  }
  box.replaceChildren(icon, textSpan);
  if (permission) {
    $('sabGrantBtn')?.addEventListener('click', grantPages);
  }
  box.hidden = false;
}

async function highlightSpotABotAuthor(authorKey, authorName) {
  if (!state.spotABot.tabId || !authorKey) return;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: state.spotABot.tabId },
      func: highlightAuthorCommentsInTab,
      args: [authorKey],
    });
    if (res?.result?.count) {
      toast(t('sabHighlighted', { count: res.result.count, author: authorName }));
    }
  } catch {
    // Tab navigated away or cannot be scripted.
  }
}

function toggleSpotABotAuthor(item) {
  if (!item || !item.result) return;
  if (state.spotABot.activeAuthorKey === item.authorKey) {
    state.spotABot.activeAuthorKey = null;
    parkResultHome();
    if (resultSectionEl) resultSectionEl.hidden = true;
    renderSpotABotUi();
    return;
  }

  state.spotABot.activeAuthorKey = item.authorKey;
  const normUrl = normalizePublicUrl(state.spotABot.url);
  const host = normUrl ? new URL(normUrl).hostname : null;
  const sourceUrl = normUrl && host && !isHostExcluded(host, state.settings.excludedHosts) ? normUrl : null;
  const lang = item.result.serverBand?.lang || currentLang(item.text);

  parkResultHome();
  renderResult(item.text, item.wordCount, lang, item.result, sourceUrl, { scroll: false, modeLabelKey: 'sabTitle' });
  renderSpotABotUi();
  document.querySelector('.sab-item--open')?.scrollIntoView({
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'nearest',
  });
}

function selectSpotABotPreset(mode) {
  const scan = state.spotABot.scan;
  if (!scan) return;
  const quotaCap = spotABotQuotaCap();
  const limit = Number.isFinite(quotaCap) ? Math.max(0, quotaCap) : scan.eligible.length;
  let picked;
  if (mode === 'all') {
    picked = scan.eligible.slice(0, limit);
  } else if (mode === 'untested') {
    const scoredKeys = new Set((state.spotABot.scored || []).map((s) => s.authorKey));
    picked = scan.eligible.filter((a) => !scoredKeys.has(a.authorKey)).slice(0, limit);
  } else {
    const cap = Math.max(0, Math.min(Number(mode) || 0, scan.eligible.length, limit));
    picked = scan.eligible.slice(0, cap);
  }
  state.spotABot.selectedKeys = new Set(picked.map((a) => a.authorKey));
  renderSpotABotUi();
}

function syncSpotABotTab(tab) {
  const section = $('spotABotSection');
  if (!section) return;
  const route = classifySpotABotUrl(tab?.url);
  if (!route || !tab?.id) {
    if (state.spotABot.running) {
      state.spotABot.running.abort();
      state.spotABot.running = null;
    }
    parkResultHome();
    state.spotABot.route = null;
    state.spotABot.tabId = null;
    state.spotABot.url = null;
    state.spotABot.scan = null;
    state.spotABot.selectedKeys = new Set();
    state.spotABot.activeAuthorKey = null;
    state.spotABot.scored = [];
    const sabBtn = $('sabModeBtn');
    if (sabBtn) {
      sabBtn.classList.remove('btn--sab-ready');
      sabBtn.setAttribute('title', t('sabBtnTitle'));
    }
    setMainMode(state.mainMode);
    renderSpotABotUi();
    return;
  }

  const samePage =
    state.spotABot.tabId === tab.id &&
    spotABotPageKey(state.spotABot.url) === spotABotPageKey(tab.url);
  if (samePage && state.spotABot.route?.platform === route.platform) {
    // Keep existing DOM and state untouched (prevents window.focus from rebuilding
    // #sabResults between mousedown and click).
    return;
  }

  if (state.spotABot.running) {
    state.spotABot.running.abort();
    state.spotABot.running = null;
  }
  parkResultHome();
  state.spotABot.scan = null;
  state.spotABot.selectedKeys = new Set();
  state.spotABot.activeAuthorKey = null;
  state.spotABot.scored = [];
  showSpotABotMessage('');

  state.spotABot.route = route;
  state.spotABot.tabId = tab.id;
  state.spotABot.url = tab.url;
  $('sabPlatformPill').textContent = route.label;
  const sabBtn = $('sabModeBtn');
  if (sabBtn) {
    sabBtn.classList.add('btn--sab-ready');
    sabBtn.setAttribute('title', `${t('sabBtnTitle')} (${route.label})`);
  }
  setMainMode(state.mainMode);
  renderSpotABotUi();
}

function spotABotSelectedTargets() {
  const scan = state.spotABot.scan;
  if (!scan) return [];
  const cap = spotABotQuotaCap();
  return scan.eligible
    .filter((a) => state.spotABot.selectedKeys.has(a.authorKey))
    .slice(0, Number.isFinite(cap) ? Math.max(0, cap) : scan.eligible.length);
}

function renderSpotABotUi() {
  const section = $('spotABotSection');
  if (!section) return;

  const { route, scan, scored, running, expanding, autoExpand, selectedKeys, activeAuthorKey } = state.spotABot;
  const pillEl = $('sabPlatformPill');
  const pickPostBtn = $('sabPickPostBtn');
  const scanBtn = $('sabScanBtn');
  const expandWrap = $('sabAutoExpandWrap');
  const expandToggle = $('sabAutoExpandToggle');
  const supportedBox = $('sabSupportedBox');
  const summaryEl = $('sabSummary');
  const candDetails = $('sabCandidatesDetails');
  const candSummary = $('sabCandidatesSummary');
  const candList = $('sabCandidatesList');
  const actionBar = $('sabActionBar');
  const analyzeBtn = $('sabAnalyzeBtn');
  const cancelBtn = $('sabCancelBtn');
  const resultsEl = $('sabResults');
  const tooShortDetails = $('sabTooShortDetails');
  const tooShortSummary = $('sabTooShortSummary');
  const tooShortList = $('sabTooShortList');

  const resultNode = resultSectionEl || $('result');

  if (!route) {
    parkResultHome();
    if (pillEl) pillEl.hidden = true;
    if (pickPostBtn) pickPostBtn.hidden = true;
    if (scanBtn) scanBtn.hidden = true;
    if (expandWrap) expandWrap.hidden = true;
    if (summaryEl) summaryEl.hidden = true;
    if (supportedBox) supportedBox.hidden = false;
    candDetails.hidden = true;
    actionBar.hidden = true;
    resultsEl.hidden = true;
    tooShortDetails.hidden = true;
    showSpotABotMessage('');
    return;
  }

  if (pillEl) pillEl.hidden = false;
  if (pickPostBtn) pickPostBtn.hidden = route.platform !== 'linkedin' && route.platform !== 'facebook';
  if (scanBtn) {
    scanBtn.hidden = false;
    scanBtn.classList.toggle('is-loading', Boolean(expanding));
  }
  if (expandWrap) expandWrap.hidden = route.platform === 'hackernews';
  if (expandToggle) {
    expandToggle.checked = autoExpand !== false;
    expandToggle.disabled = Boolean(running || expanding);
  }
  if (summaryEl) summaryEl.hidden = false;
  if (supportedBox) supportedBox.hidden = true;

  if (!scan) {
    parkResultHome();
    summaryEl.textContent = t('sabLead', { min: spotABotMinWords() });
    candDetails.hidden = true;
    if (expanding) {
      actionBar.hidden = false;
      analyzeBtn.hidden = true;
      cancelBtn.hidden = false;
    } else {
      actionBar.hidden = true;
    }
    resultsEl.hidden = true;
    tooShortDetails.hidden = true;
    return;
  }

  if (scan.totalComments === 0) {
    parkResultHome();
    summaryEl.textContent = t(scan.needsScroll ? 'sabNeedsScroll' : 'sabNoComments');
    candDetails.hidden = true;
    if (expanding) {
      actionBar.hidden = false;
      analyzeBtn.hidden = true;
      cancelBtn.hidden = false;
    } else {
      actionBar.hidden = true;
    }
    resultsEl.hidden = true;
    tooShortDetails.hidden = true;
    return;
  }

  summaryEl.textContent = t('sabScanSummary', {
    comments: scan.totalComments.toLocaleString(),
    authors: scan.totalAuthors.toLocaleString(),
    eligible: scan.eligible.length.toLocaleString(),
    min: spotABotMinWords(),
  });

  if (scan.eligible.length > 0) {
    const scoredKeys = new Set(scored.map((s) => s.authorKey));
    const untestedCount = scan.eligible.filter((a) => !scoredKeys.has(a.authorKey)).length;
    const untestedBtn = $('sabSelUntested');
    if (untestedBtn) untestedBtn.disabled = Boolean(running) || untestedCount === 0;
    const allBtn = $('sabSelAll');
    if (allBtn) allBtn.disabled = Boolean(running);

    candDetails.hidden = false;
    candSummary.textContent = t('sabCandidatesSummary', {
      selected: selectedKeys.size.toLocaleString(),
      total: scan.eligible.length.toLocaleString(),
    });
    candList.replaceChildren();
    for (const cand of scan.eligible) {
      const isScored = scoredKeys.has(cand.authorKey);
      const cb = el('input', { type: 'checkbox' });
      cb.checked = selectedKeys.has(cand.authorKey);
      cb.disabled = Boolean(running);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedKeys.add(cand.authorKey);
        else selectedKeys.delete(cand.authorKey);
        renderSpotABotUi();
      });
      candList.append(
        el(
          'label',
          { class: `sab-cand-row${isScored ? ' is-scored' : ''}` },
          cb,
          el('span', { class: 'sab-cand-name' }, isScored ? `✓ ${cand.authorName}` : cand.authorName),
          el('span', { class: 'sab-cand-meta' }, t('sabAuthorMeta', { comments: cand.commentCount, words: cand.wordCount })),
        ),
      );
    }
  } else {
    candDetails.hidden = true;
  }

  const targets = spotABotSelectedTargets();
  if (running || expanding) {
    actionBar.hidden = false;
    analyzeBtn.hidden = true;
    cancelBtn.hidden = false;
  } else if (scan.eligible.length > 0) {
    actionBar.hidden = false;
    analyzeBtn.hidden = false;
    analyzeBtn.disabled = targets.length === 0;
    analyzeBtn.textContent = t('sabAnalyzeSelectedBtn', { count: targets.length });
    cancelBtn.hidden = true;
  } else {
    actionBar.hidden = true;
  }

  if (scored.length > 0) {
    const ranked = rankScoredAuthors(scored);
    // Park #result before clearing resultsEl so it is never detached and lost.
    parkResultHome();
    resultsEl.replaceChildren();
    let mountedResult = false;

    for (const item of ranked) {
      const bandId = item.band?.id || 'none';
      const pct = Math.max(0, Math.min(100, Math.round(item.result.score * 100)));
      const jumpBtn = el('button', { class: 'sab-inspect', type: 'button' }, t('sabJumpBtn'));
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        highlightSpotABotAuthor(item.authorKey, item.authorName);
      });

      const isOpen = item.authorKey === activeAuthorKey;
      const chevron = el('span', { class: 'sab-chevron', 'aria-hidden': 'true' }, '▸');
      const row = el(
        'div',
        {
          class: 'sab-row',
          role: 'button',
          tabindex: '0',
          'aria-expanded': String(isOpen),
          title: t('sabHighlightTitle'),
        },
        el(
          'div',
          { class: 'sab-row__top' },
          chevron,
          el('span', { class: 'sab-rank' }, `#${item.rank}`),
          el('span', { class: 'sab-author' }, item.authorName),
          el('span', { class: 'sab-score' }, `${pct}/100`),
        ),
        el('div', { class: 'sab-bar', 'data-band': bandId }, el('i', { style: `width:${pct}%` })),
        el(
          'div',
          { class: 'sab-row__bottom' },
          el('span', { class: 'sab-meta' }, t('sabAuthorMeta', { comments: item.commentCount, words: item.wordCount })),
          el('span', { class: 'sab-band', 'data-band': bandId }, spotABotBandLabel(item.band)),
          jumpBtn,
        ),
      );

      row.addEventListener('click', () => toggleSpotABotAuthor(item));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleSpotABotAuthor(item);
        }
      });

      const detail = el('div', { class: 'sab-item__detail' });
      detail.hidden = !isOpen;
      if (isOpen && resultNode) {
        detail.append(resultNode);
        resultNode.hidden = false;
        mountedResult = true;
      }

      const itemWrap = el('div', { class: `sab-item${isOpen ? ' sab-item--open' : ''}` }, row, detail);
      resultsEl.append(itemWrap);
    }
    if (!mountedResult && state.mainMode === 'sab' && resultNode) {
      resultNode.hidden = true;
    }
    resultsEl.hidden = false;
  } else {
    parkResultHome();
    if (state.mainMode === 'sab' && resultNode) resultNode.hidden = true;
    resultsEl.hidden = true;
  }

  if (scan.tooShort.length > 0) {
    tooShortSummary.textContent = t('sabTooShortSummary', {
      count: scan.tooShort.length,
      min: spotABotMinWords(),
    });
    tooShortList.replaceChildren();
    for (const u of scan.tooShort.slice(0, 40)) {
      tooShortList.append(el('li', {}, `${u.authorName} (${t('sabAuthorMeta', { comments: u.commentCount, words: u.wordCount })})`));
    }
    tooShortDetails.hidden = false;
  } else {
    tooShortDetails.hidden = true;
  }
}

async function runSpotABotScan() {
  const { route, tabId } = state.spotABot;
  if (!route || !tabId) return;
  if (state.spotABot.running) {
    state.spotABot.running.abort();
    state.spotABot.running = null;
  }
  if (state.spotABot.expanding) {
    state.spotABot.expanding.abort();
    state.spotABot.expanding = null;
  }
  showSpotABotMessage('');
  $('sabScanBtn').disabled = true;

  const sleepAbortable = (ms, signal) => new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

  if (state.spotABot.autoExpand && route.platform !== 'hackernews') {
    const expCtrl = new AbortController();
    state.spotABot.expanding = expCtrl;
    const actionBar = $('sabActionBar');
    const analyzeBtn = $('sabAnalyzeBtn');
    const cancelBtn = $('sabCancelBtn');
    const progressEl = $('sabProgress');
    if (actionBar) actionBar.hidden = false;
    if (analyzeBtn) analyzeBtn.hidden = true;
    if (cancelBtn) cancelBtn.hidden = false;
    if (progressEl) {
      progressEl.hidden = false;
      progressEl.textContent = t('sabExpandingProgress', { count: 0 });
    }
    renderSpotABotUi();

    try {
      const started = Date.now();
      let prevLoaded = -1;
      let prevClicked = 0;
      let settledOnce = false;
      let scrollRetries = 0;
      let stagnant = 0;
      const MAX_ROUNDS = 18;
      const MAX_MS = 15000;
      for (let round = 0; round < MAX_ROUNDS && Date.now() - started < MAX_MS; round++) {
        if (expCtrl.signal.aborted) break;
        const [stepRes] = await chrome.scripting.executeScript({
          target: { tabId },
          func: expandThreadStepInTab,
          args: [route.platform, round],
        });
        const step = stepRes?.result;
        if (!step?.ok) break;
        const loaded = Number(step.loadedCount || 0);
        if (progressEl) progressEl.textContent = t('sabExpandingProgress', { count: loaded });
        if (step.scrolled) {
          if (loaded > prevLoaded) {
            prevLoaded = loaded;
            scrollRetries = 0;
          } else {
            scrollRetries++;
            if (scrollRetries > 2) break;
          }
          await sleepAbortable(1100, expCtrl.signal);
          continue;
        }
        if (step.skippedFeed) break;
        if (!step.clicked) {
          if (prevClicked > 0 && !settledOnce) {
            settledOnce = true;
            await sleepAbortable(900, expCtrl.signal);
            continue;
          }
          break;
        }
        prevClicked = step.clicked;
        if (loaded <= prevLoaded) stagnant++;
        else stagnant = 0;
        prevLoaded = loaded;
        if (stagnant >= 2) break;
        await sleepAbortable(650, expCtrl.signal);
      }
    } catch {
      // Fall through to grabCommentsInTab so permission/script errors report consistently.
    } finally {
      state.spotABot.expanding = null;
      if (cancelBtn) cancelBtn.hidden = true;
    }
  }

  const scanProgressEl = $('sabProgress');
  const scanActionBar = $('sabActionBar');
  const scanAnalyzeBtn = $('sabAnalyzeBtn');
  if (scanActionBar) scanActionBar.hidden = false;
  if (scanAnalyzeBtn) scanAnalyzeBtn.hidden = true;
  if (scanProgressEl) {
    scanProgressEl.hidden = false;
    scanProgressEl.textContent = t('sabScanningProgress');
  }

  let raw = null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: grabCommentsInTab,
      args: [route.platform],
    });
    raw = res?.result;
  } catch (err) {
    const msg = String(err?.message || err);
    if (/cannot be scripted|chrome:\/\/|webstore|extensions gallery|edge:\/\//i.test(msg)) {
      showSpotABotMessage(t('errRestrictedPage'), { kind: 'error' });
    } else {
      showSpotABotMessage(t('errNeedsPermission'), { permission: true, kind: 'error' });
    }
    if (scanProgressEl) {
      scanProgressEl.hidden = true;
      scanProgressEl.textContent = '';
    }
    $('sabScanBtn').disabled = false;
    renderSpotABotUi();
    return;
  }

  try {
    if (!raw?.ok) {
      showSpotABotMessage(t('sabNoComments'));
      return;
    }
    const grouped = groupCommentsByAuthor(raw.comments, {
      minWords: spotABotMinWords(),
      maxChars: SPOT_A_BOT_LIMITS.maxCharsPerAuthor,
    });
    parkResultHome();
    state.spotABot.scan = {
      ...grouped,
      needsScroll: Boolean(raw.needsScroll),
      commentsContainerFound: Boolean(raw.commentsContainerFound),
    };
    const defaultCap = Math.max(0, Math.min(grouped.eligible.length, SPOT_A_BOT_LIMITS.defaultSelected, spotABotQuotaCap()));
    state.spotABot.selectedKeys = new Set(grouped.eligible.slice(0, defaultCap).map((a) => a.authorKey));
    state.spotABot.activeAuthorKey = null;
    state.spotABot.scored = [];
    if (resultSectionEl) resultSectionEl.hidden = true;
    if ($('sabActiveBanner')) $('sabActiveBanner').hidden = true;
    if ($('sabCandidatesDetails')) $('sabCandidatesDetails').open = true;
    renderSpotABotUi();
    if (grouped.eligible.length === 0 && grouped.totalComments > 0) {
      showSpotABotMessage(t('sabNoneEligible', { min: spotABotMinWords() }));
    }
  } finally {
    $('sabScanBtn').disabled = false;
    if (!state.spotABot.running && scanProgressEl) {
      scanProgressEl.hidden = true;
      scanProgressEl.textContent = '';
    }
    renderSpotABotUi();
  }
}

async function runSpotABotAnalyze() {
  const { scan, route, url } = state.spotABot;
  if (!scan || !route || state.spotABot.running) return;
  if (isQuotaExhausted()) {
    syncQuotaWall();
    return;
  }

  const targets = spotABotSelectedTargets();
  if (targets.length === 0) return;

  const ctrl = new AbortController();
  parkResultHome();
  state.spotABot.running = ctrl;
  state.spotABot.activeAuthorKey = null;
  if ($('sabActiveBanner')) $('sabActiveBanner').hidden = true;
  if ($('sabCandidatesDetails')) $('sabCandidatesDetails').open = false;
  showSpotABotMessage('');

  const progressEl = $('sabProgress');
  progressEl.hidden = false;
  renderSpotABotUi();

  const normUrl = normalizePublicUrl(url);
  const host = normUrl ? new URL(normUrl).hostname : null;
  const sourceUrl = normUrl && host && !isHostExcluded(host, state.settings.excludedHosts) ? normUrl : null;

  try {
    for (let i = 0; i < targets.length; i++) {
      if (ctrl.signal.aborted) break;
      const author = targets[i];
      progressEl.textContent = t('sabProgress', { current: i + 1, total: targets.length });

      const result = await scoreText(state.settings, author.text, {
        signal: ctrl.signal,
        lang: 'auto',
        extractionMode: 'auto',
        sourceUrl,
        paragraphs: true,
        windows: true,
      });

      if (result.usage && state.user) {
        state.user.trial_quota_remaining = result.usage.remaining;
        state.user.trial_quota_used = (result.usage.limit || 200) - result.usage.remaining;
        updateQuotaUi();
      }

      const existingIdx = state.spotABot.scored.findIndex((s) => s.authorKey === author.authorKey);
      const entry = { ...author, result };
      if (existingIdx >= 0) state.spotABot.scored[existingIdx] = entry;
      else state.spotABot.scored.push(entry);
      renderSpotABotUi();
    }
    if (state.spotABot.scored.length > 0 && !ctrl.signal.aborted) {
      toast(t('sabDoneToast', { count: state.spotABot.scored.length }));
    }
  } catch (err) {
    if (err instanceof ScorerError && err.kind === 'cancelled') {
      // Keep partial folded leaderboard.
    } else if (err instanceof ScorerError && err.kind === 'payment') {
      if (state.user) {
        state.user.trial_quota_remaining = 0;
        updateQuotaUi();
      }
      showSpotABotMessage(t('errPayment'), { kind: 'error' });
    } else {
      showSpotABotMessage(errorMessage(err), { kind: 'error' });
    }
  } finally {
    state.spotABot.running = null;
    progressEl.hidden = true;
    progressEl.textContent = '';
    renderSpotABotUi();
  }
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
  setMainMode('text');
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
    parkResultHome();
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

function renderResult(text, words, lang, r, sourceUrl, { scroll = true, modeLabelKey = null } = {}) {
  const resultEl = ensureResultConnected();
  if (!resultEl) return;
  const band = bandFor(r);
  const langLabel = LANG_LABELS[lang] || 'English';
  state.last = { text, r, band, lang, words, sourceUrl };

  resultEl.hidden = false;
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

  const modeKey = modeLabelKey
    || (state.extractionMode === 'div_picker' ? 'modePicker' : state.extractionMode === 'selection' ? 'modeSelection' : 'modeAuto');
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

  // Paragraph breakdown (scorer-v3) with inline edit & single-paragraph re-check
  const paraCard = $('paragraphsCard');
  const paraList = $('paragraphsList');
  paraList.replaceChildren();
  const paras = Array.isArray(r.paragraphs) ? r.paragraphs : [];
  paraCard.hidden = paras.length === 0;
  for (let i = 0; i < paras.length; i++) {
    paraList.append(renderParagraphItem(paras[i], i));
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
  if (scroll) {
    resultEl.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
}

function renderParagraphItem(p, index) {
  if (typeof p.originalScore !== 'number') p.originalScore = p.score || 0;
  const item = el('div', { class: 'para-item' });
  const labelSpan = el('span', {});
  const editBtn = el('button', { type: 'button', class: 'para-item__edit-btn' }, t('paraEditBtn'));
  const deltaSpan = el('span', { class: 'para-item__delta', hidden: '' });
  const scoreSpan = el('span', {});
  const textP = el('p', { class: 'para-item__text' });
  const historyDiv = el('div', { class: 'para-item__history', hidden: '' });

  const textarea = el('textarea', { class: 'textarea para-item__textarea', spellcheck: 'true' });
  const wordsMeta = el('span', { class: 'meta' });
  const cancelBtn = el('button', { type: 'button', class: 'btn btn--compact para-item__cancel-btn' }, t('paraCancelBtn'));
  const resubmitBtn = el('button', { type: 'button', class: 'btn btn--compact btn--primary para-item__resubmit-btn' }, t('paraResubmitBtn'));
  const errP = el('p', { class: 'para-item__error', hidden: '' });

  const editor = el('div', { class: 'para-item__editor', hidden: '' },
    textarea,
    el('div', { class: 'para-item__actions' },
      wordsMeta,
      el('div', { class: 'para-item__btns' }, cancelBtn, resubmitBtn)),
    errP);

  function syncView() {
    const pct = Math.round((p.score || 0) * 100);
    const borderCol = pct >= 68 ? 'var(--bad)' : pct >= 49 ? 'var(--warn)' : 'var(--ok)';
    item.style.borderLeftColor = borderCol;
    labelSpan.textContent = `#${index + 1} (${p.words || countWords(p.text || '')} w)`;
    scoreSpan.textContent = `${pct}%`;
    textP.textContent = p.text || '';
    if (p.edited) {
      const origPct = Math.round((p.originalScore || 0) * 100);
      const origDiff = pct - origPct;
      deltaSpan.textContent = origDiff > 0 ? `+${origDiff}%` : `${origDiff}%`;
      deltaSpan.className = `para-item__delta ${origDiff < 0 ? 'para-item__delta--down' : origDiff > 0 ? 'para-item__delta--up' : 'para-item__delta--same'}`;
      deltaSpan.hidden = false;

      const beforePct = Math.round((typeof p.beforeScore === 'number' ? p.beforeScore : (p.originalScore || 0)) * 100);
      const stepDiff = pct - beforePct;
      const stepDelta = stepDiff > 0 ? `+${stepDiff}%` : `${stepDiff}%`;
      historyDiv.dataset.before = String(beforePct);
      historyDiv.dataset.after = String(pct);
      historyDiv.dataset.delta = stepDelta;
      historyDiv.textContent = t('paraBeforeAfter', { before: beforePct, after: pct, delta: stepDelta });
      historyDiv.className = `para-item__history ${stepDiff < 0 ? 'para-item__history--down' : stepDiff > 0 ? 'para-item__history--up' : 'para-item__history--same'}`;
      historyDiv.hidden = false;
    } else {
      deltaSpan.hidden = true;
      historyDiv.hidden = true;
    }
  }

  function updateEditorWords() {
    wordsMeta.textContent = `${countWords(textarea.value)} w`;
  }

  function closeEditor() {
    editor.hidden = true;
    textP.hidden = false;
    editBtn.disabled = false;
    errP.hidden = true;
    errP.textContent = '';
  }

  function openEditor() {
    textarea.value = p.text || '';
    updateEditorWords();
    errP.hidden = true;
    errP.textContent = '';
    textP.hidden = true;
    editor.hidden = false;
    editBtn.disabled = true;
    textarea.focus();
  }

  async function submitEditedParagraph() {
    const editedText = normaliseInput(textarea.value);
    if (!editedText) {
      errP.textContent = t('paraEmptyErr');
      errP.hidden = false;
      return;
    }
    errP.hidden = true;
    errP.textContent = '';
    resubmitBtn.disabled = true;
    cancelBtn.disabled = true;
    textarea.disabled = true;
    resubmitBtn.textContent = t('paraResubmitting');
    try {
      const res = await scoreText(state.settings, editedText, {
        lang: state.last?.lang || 'auto',
        extractionMode: state.extractionMode,
        sourceUrl: null,
        paragraphs: false,
        windows: false,
      });
      if (res.usage && state.user) {
        state.user.trial_quota_remaining = res.usage.remaining;
        state.user.trial_quota_used = (res.usage.limit || 200) - res.usage.remaining;
        updateQuotaUi();
      }
      p.beforeScore = p.score || 0;
      p.text = editedText;
      p.words = countWords(editedText);
      p.score = res.score;
      p.edited = true;
      syncView();
      closeEditor();
      toast(t('paraUpdatedToast', { num: index + 1, pct: Math.round(res.score * 100) }));
    } catch (err) {
      if (err instanceof ScorerError && err.kind === 'payment') {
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
        errP.textContent = errorMessage(err);
        errP.hidden = false;
      }
    } finally {
      resubmitBtn.disabled = false;
      cancelBtn.disabled = false;
      textarea.disabled = false;
      resubmitBtn.textContent = t('paraResubmitBtn');
    }
  }

  editBtn.addEventListener('click', openEditor);
  cancelBtn.addEventListener('click', closeEditor);
  resubmitBtn.addEventListener('click', submitEditedParagraph);
  textarea.addEventListener('input', updateEditorWords);
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeEditor();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submitEditedParagraph();
    }
  });

  syncView();
  item.append(
    el('div', { class: 'para-item__head' },
      labelSpan,
      el('div', { class: 'para-item__right' }, editBtn, deltaSpan, scoreSpan)),
    textP,
    historyDiv,
    editor);
  return item;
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
  const sabMinInput = $('sabMinWordsInput');
  if (sabMinInput) sabMinInput.value = String(spotABotMinWords());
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
    if (b.dataset.source === 'spot_a_bot') return;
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

  // Spot-a-bot (4th top source button)
  $('sabModeBtn')?.addEventListener('click', () => {
    setMainMode('sab');
    renderSpotABotUi();
    if (state.spotABot.route && !state.spotABot.scan && !state.spotABot.running) {
      runSpotABotScan();
    }
  });
  $('sabPickPostBtn')?.addEventListener('click', async () => {
    const { route, tabId } = state.spotABot;
    if (!route || !tabId) return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: startPostPickerInTab,
        args: [{ hint: t('sabPickerHint') }],
      });
      toast(t('sabPickerActive'));
    } catch (err) {
      const msg = String(err?.message || err);
      if (/cannot be scripted|chrome:\/\/|webstore|extensions gallery|edge:\/\//i.test(msg)) {
        showSpotABotMessage(t('errRestrictedPage'), { kind: 'error' });
      } else {
        showSpotABotMessage(t('errNeedsPermission'), { permission: true, kind: 'error' });
      }
    }
  });
  $('sabAutoExpandToggle')?.addEventListener('change', (e) => {
    state.spotABot.autoExpand = Boolean(e.target.checked);
  });
  $('sabScanBtn')?.addEventListener('click', runSpotABotScan);
  $('sabAnalyzeBtn')?.addEventListener('click', runSpotABotAnalyze);
  $('sabCancelBtn')?.addEventListener('click', () => {
    state.spotABot.running?.abort();
    state.spotABot.expanding?.abort();
  });
  $('sabSelTop5')?.addEventListener('click', () => selectSpotABotPreset(5));
  $('sabSelTop10')?.addEventListener('click', () => selectSpotABotPreset(10));
  $('sabSelAll')?.addEventListener('click', () => selectSpotABotPreset('all'));
  $('sabSelUntested')?.addEventListener('click', () => selectSpotABotPreset('untested'));
  $('sabSelNone')?.addEventListener('click', () => selectSpotABotPreset(0));
  $('sabActiveJumpBtn')?.addEventListener('click', () => {
    const key = state.spotABot.activeAuthorKey;
    const item = state.spotABot.scored.find((x) => x.authorKey === key);
    if (item) highlightSpotABotAuthor(item.authorKey, item.authorName);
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
    parkResultHome();
    if (resultSectionEl) resultSectionEl.hidden = true;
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
  $('sabMinWordsInput')?.addEventListener('change', async (e) => {
    const nextMin = clampSabMinWords(e.target.value);
    e.target.value = String(nextMin);
    state.settings = await saveSettings({ sabMinWords: nextMin });
    renderSpotABotUi();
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
    } else if (msg?.type === 'SAB_POST_PICKED') {
      if (state.spotABot.tabId && sender?.tab?.id !== state.spotABot.tabId) return;
      runSpotABotScan();
    } else if (msg?.type === 'SAB_POST_PICKER_CANCELLED') {
      if (state.spotABot.tabId && sender?.tab?.id !== state.spotABot.tabId) return;
      toast(t('sabPickerCancelled'));
    } else if (msg?.type === 'AUTH_SESSION_UPDATED' && !state.user) {
      refreshSession({ silent: true });
    }
  });

  chrome.tabs.onActivated.addListener(() => { syncActiveTabHost(); });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url && tab?.active) syncActiveTabHost();
  });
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
  resultSectionEl = $('result');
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

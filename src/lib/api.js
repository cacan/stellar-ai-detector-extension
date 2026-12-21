// Stellar AI Detector API client.
// Auth model: shared HttpOnly stellar_session cookie mints a short-lived (15 min)
// rotating st_ext_... token via POST /api/v1/auth/extension-token, stored only in
// chrome.storage.session (RAM).
import { LIMITS } from './config.js';
import { fromServer } from './scoring.js';
import { clearSessionToken, getSessionToken, setSessionToken } from './storage.js';

export class ScorerError extends Error {
  constructor(kind, message, detail, retryAfter = null) {
    super(message);
    this.kind = kind; // offline | timeout | cancelled | auth | payment | rate | overload | server | input
    this.detail = detail;
    this.retryAfter = retryAfter;
  }
}

export function trimBase(url) {
  return (url || '').trim().replace(/\/+$/, '');
}

async function rawFetch(url, { method = 'GET', body, token, credentials = 'omit', signal } = {}, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort('timeout'), LIMITS.requestTimeoutMs);
  const onAbort = () => ctrl.abort('cancelled');
  signal?.addEventListener('abort', onAbort);
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      credentials,
      cache: 'no-store',
    });
  } catch (err) {
    if (ctrl.signal.reason === 'timeout') throw new ScorerError('timeout', 'Request timed out.');
    if (ctrl.signal.reason === 'cancelled') throw new ScorerError('cancelled', 'Check cancelled.');
    throw new ScorerError('offline', 'Cannot reach Stellar API.', String(err));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  if (res.status === 401 || res.status === 403) throw new ScorerError('auth', 'Session expired. Sign in again.');
  if (res.status === 413) throw new ScorerError('input', 'Text exceeds maximum allowed length.');
  if (res.status === 402) throw new ScorerError('payment', 'Trial quota exhausted.');
  if (res.status === 429) {
    const wait = Number(res.headers.get('Retry-After')) || null;
    throw new ScorerError('rate', wait ? `Rate limit reached. Try again in ${wait} s.` : 'Rate limit reached.', null, wait);
  }
  if (res.status === 503) {
    const wait = Number(res.headers.get('Retry-After')) || null;
    throw new ScorerError('overload', wait ? `Scorer queue is busy. Retry in ${wait} s.` : 'Scorer queue is busy.', null, wait);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ScorerError('server', `Server returned ${res.status}.`, text.slice(0, 300));
  }
  try {
    return await res.json();
  } catch {
    throw new ScorerError('server', 'Server returned invalid JSON.');
  }
}

export async function mintExtensionToken(baseUrl, { signal, fetchImpl = fetch, storage = { set: setSessionToken, clear: clearSessionToken } } = {}) {
  try {
    const data = await rawFetch(
      `${trimBase(baseUrl)}/api/v1/auth/extension-token`,
      { method: 'POST', credentials: 'include', signal },
      fetchImpl,
    );
    const session = {
      accessToken: data.access_token,
      expiresAt: (data.expires_at || 0) * 1000,
      user: data.user || null,
      baseUrl: trimBase(baseUrl),
    };
    await storage.set(session);
    return session;
  } catch (err) {
    if (err instanceof ScorerError && err.kind === 'auth') {
      await storage.clear();
    }
    throw err;
  }
}

export async function ensureAccessToken(
  settings,
  { forceRefresh = false, signal, fetchImpl = fetch, storage = { get: getSessionToken, set: setSessionToken, clear: clearSessionToken } } = {},
) {
  const base = trimBase(settings.baseUrl);
  if (!forceRefresh) {
    const cached = await storage.get();
    if (
      cached &&
      cached.accessToken &&
      cached.baseUrl === base &&
      cached.expiresAt - Date.now() > LIMITS.tokenRefreshSkewMs
    ) {
      return cached;
    }
  }
  return mintExtensionToken(base, { signal, fetchImpl, storage });
}

export async function requestMagicLink(baseUrl, email, lang = 'en', { signal, fetchImpl = fetch } = {}) {
  return rawFetch(
    `${trimBase(baseUrl)}/api/v1/auth/magic-link`,
    { method: 'POST', body: { email, lang, surface: 'extension' }, signal },
    fetchImpl,
  );
}

export async function logout(settings, { signal, fetchImpl = fetch, storage = { get: getSessionToken, clear: clearSessionToken } } = {}) {
  const cached = await storage.get().catch(() => null);
  try {
    await rawFetch(
      `${trimBase(settings.baseUrl)}/api/v1/auth/logout`,
      { method: 'POST', token: cached?.accessToken, credentials: 'include', signal },
      fetchImpl,
    );
  } finally {
    await storage.clear();
  }
}

export function health(settings, { signal, fetchImpl = fetch } = {}) {
  return rawFetch(`${trimBase(settings.baseUrl)}/api/v1/health`, { signal }, fetchImpl);
}

async function authedCall(settings, path, opts, deps = {}) {
  const session = await ensureAccessToken(settings, { signal: opts.signal, ...deps });
  try {
    return await rawFetch(`${trimBase(settings.baseUrl)}${path}`, { ...opts, token: session.accessToken }, deps.fetchImpl);
  } catch (err) {
    if (err instanceof ScorerError && err.kind === 'auth') {
      const refreshed = await ensureAccessToken(settings, { forceRefresh: true, signal: opts.signal, ...deps });
      return rawFetch(`${trimBase(settings.baseUrl)}${path}`, { ...opts, token: refreshed.accessToken }, deps.fetchImpl);
    }
    throw err;
  }
}

export async function fetchMe(settings, { signal, ...deps } = {}) {
  return authedCall(settings, '/api/v1/me', { method: 'GET', signal }, deps);
}

export async function scoreText(
  settings,
  text,
  { signal, lang = 'auto', extractionMode = 'auto', sourceUrl = null, paragraphs = true, windows = true, ...deps } = {},
) {
  if (!text.trim()) throw new ScorerError('input', 'There is no text to check.');
  const body = {
    text,
    lang,
    paragraphs,
    windows,
    extraction_mode: extractionMode,
  };
  if (sourceUrl) body.source_url = sourceUrl;

  const response = await authedCall(settings, '/api/v1/score', { method: 'POST', body, signal }, deps);
  if (!response || typeof response.ai_score !== 'number' || response.ai_score < 0 || response.ai_score > 1) {
    throw new ScorerError('server', 'Server response has no valid ai_score.');
  }
  return fromServer(response);
}

export async function submitFeedback(settings, payload, { signal, ...deps } = {}) {
  return authedCall(
    settings,
    '/api/v1/feedback',
    {
      method: 'POST',
      body: {
        ...payload,
        surface: 'extension',
      },
      signal,
    },
    deps,
  );
}

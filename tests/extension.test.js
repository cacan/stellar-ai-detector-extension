import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { redactPii, normalizePublicUrl } from '../src/lib/redact.js';
import { isShortHeadingBlock } from '../src/lib/extractor.js';
import { API_BASE_URL, clampSabMinWords } from '../src/lib/config.js';
import { setActiveLang, setMessagesForTest, t } from '../src/lib/i18n.js';

// Provide a minimal global chrome stub before importing api.js/storage.js in Node.
const memorySession = new Map();
const memoryLocal = new Map();
globalThis.chrome = {
  storage: {
    session: {
      async get(key) { return { [key]: memorySession.get(key) }; },
      async set(obj) { for (const [k, v] of Object.entries(obj)) memorySession.set(k, v); },
      async remove(key) { memorySession.delete(key); },
    },
    local: {
      async get(key) { return { [key]: memoryLocal.get(key) }; },
      async set(obj) { for (const [k, v] of Object.entries(obj)) memoryLocal.set(k, v); },
      async remove(key) { memoryLocal.delete(key); },
    },
  },
};

const { mintExtensionToken, scoreText, ScorerError } = await import('../src/lib/api.js');
const { cleanPickedText, socialSelectorsForHost } = await import('../src/content/div-picker.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = path.resolve(HERE, '..', '_locales');

test('EN and HR locales have identical keys, non-empty strings, and zero em/en dashes', () => {
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en', 'messages.json'), 'utf8'));
  const hr = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'hr', 'messages.json'), 'utf8'));

  const enKeys = Object.keys(en).sort();
  const hrKeys = Object.keys(hr).sort();
  assert.deepEqual(hrKeys, enKeys);

  for (const [lang, bundle] of [['en', en], ['hr', hr]]) {
    for (const key of enKeys) {
      const msg = bundle[key]?.message;
      assert.equal(typeof msg, 'string', `${lang}.${key} must be string`);
      assert.ok(msg.trim().length > 0, `${lang}.${key} must be non-empty`);
      assert.equal(/[\u2013\u2014]/.test(msg), false, `${lang}.${key} contains forbidden em/en dash: ${msg}`);
    }
  }

  setMessagesForTest('en', en);
  setMessagesForTest('hr', hr);
  setActiveLang('hr');
  assert.equal(t('bandAi'), 'Vjerojatno AI');
  setActiveLang('en');
  assert.equal(t('bandAi'), 'Likely AI');
});

test('redactPii masks emails and phones and counts them', () => {
  const res = redactPii('Contact ana@example.com or +385 91 555 0199 for details.');
  assert.equal(res.redacted, 'Contact [EMAIL] or [PHONE] for details.');
  assert.equal(res.counts.emails, 1);
  assert.equal(res.counts.phones, 1);
  assert.equal(res.totalMasked, 2);
});

test('normalizePublicUrl drops the whole query, fragment and credentials', () => {
  assert.equal(
    normalizePublicUrl('https://user:pw@Example.com/post?access_token=abc&email=ana%40example.com&page=2#top'),
    'https://example.com/post',
  );
  assert.equal(normalizePublicUrl('https://example.com:8443/a?b=1'), 'https://example.com:8443/a');
  assert.equal(normalizePublicUrl('chrome://extensions'), null);
});

test('normalizePublicUrl sends only the domain for webmail, document, chat and AI assistant hosts', () => {
  for (const [url, expected] of [
    ['https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/'],
    ['https://outlook.live.com/mail/0/inbox/id/AAA', 'https://outlook.live.com/'],
    ['https://mail.proton.me/u/0/inbox', 'https://mail.proton.me/'],
    ['https://company.sharepoint.com/sites/hr/salaries.aspx', 'https://company.sharepoint.com/'],
    ['https://www.notion.so/workspace/Private-Page-123', 'https://www.notion.so/'],
    ['https://chatgpt.com/c/1234-abcd', 'https://chatgpt.com/'],
    ['https://mailchimp.com/pricing', 'https://mailchimp.com/pricing'],
  ]) {
    assert.equal(normalizePublicUrl(url), expected, url);
  }
});

test('normalizePublicUrl sends nothing for local and private network hosts', () => {
  for (const url of [
    'http://127.0.0.1:51880/en/',
    'http://localhost:3000/',
    'https://localhost./x',
    'http://192.168.1.10/admin',
    'http://100.74.216.62:8040/health',
    'http://[fd12:3456::1]/wiki',
    'http://[fe80::1]/x',
    'http://[::1]/',
    'http://intranet/wiki/page',
    'https://nas.local/files',
    'https://node.tailnet-name.ts.net/x',
  ]) {
    assert.equal(normalizePublicUrl(url), null, url);
  }
  assert.equal(normalizePublicUrl('https://[2606:4700::1111]/x'), 'https://[2606:4700::1111]/x');
});

test('settings never carry a stored base URL and the manifest has no local dev host', async () => {
  const { getSettings, saveSettings } = await import('../src/lib/storage.js');
  memoryLocal.set('settings', { theme: 'light', baseUrl: 'http://192.0.2.1:8040' });
  assert.equal((await getSettings()).baseUrl, API_BASE_URL);
  const saved = await saveSettings({ uiLang: 'hr' });
  assert.equal(saved.baseUrl, API_BASE_URL);
  assert.equal('baseUrl' in memoryLocal.get('settings'), false);
  memoryLocal.clear();

  const root = path.resolve(HERE, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.host_permissions, ['https://detector.stellar-insights.com/*']);
});

test('api client mints rotating token, sends source_url + extraction_mode, refreshes on 401, and maps 402/429/503', async () => {
  memorySession.clear();
  let tokenVersion = 1;
  const calls = [];

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/api/v1/auth/extension-token')) {
      assert.equal(init.credentials, 'include');
      const tok = `st_ext_mock_${tokenVersion++}`;
      return new Response(JSON.stringify({
        access_token: tok,
        expires_at: Math.floor(Date.now() / 1000) + 900,
        user: { email: 'user@example.com', trial_quota_remaining: 199, trial_quota_total: 200 },
      }), { status: 200 });
    }
    if (url.endsWith('/api/v1/score')) {
      const auth = init.headers.Authorization;
      if (auth === 'Bearer st_ext_mock_1') {
        return new Response('expired', { status: 401 });
      }
      const body = JSON.parse(init.body);
      assert.equal(body.extraction_mode, 'div_picker');
      assert.equal(body.source_url, 'https://example.com/article');
      return new Response(JSON.stringify({
        ai_score: 0.81,
        server_version: '3.1.0',
        model_version: 'scorer-v3',
        n_windows: 1,
        windows: [],
        band: { id: 'likely_ai', lang: 'en', likely_ai_above: 0.677, likely_human_below: 0.5811 },
        usage: { remaining: 198, limit: 200, surface: 'extension' },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const settings = { baseUrl: 'https://detector.stellar-insights.com' };
  const minted = await mintExtensionToken(settings.baseUrl, { fetchImpl: mockFetch });
  assert.equal(minted.accessToken, 'st_ext_mock_1');

  const scored = await scoreText(settings, 'Sample text with enough words for scoring test.', {
    extractionMode: 'div_picker',
    sourceUrl: 'https://example.com/article',
    fetchImpl: mockFetch,
  });
  assert.equal(scored.pct, 81);
  assert.equal(scored.usage.surface, 'extension');
  assert.equal(calls.filter((c) => c.url.endsWith('/api/v1/auth/extension-token')).length, 2);

  for (const [status, kind] of [[402, 'payment'], [429, 'rate'], [503, 'overload']]) {
    const errFetch = async (url) => {
      if (url.endsWith('/api/v1/auth/extension-token')) {
        return new Response(JSON.stringify({ access_token: 'st_ext_ok', expires_at: Math.floor(Date.now() / 1000) + 900 }), { status: 200 });
      }
      return new Response('', { status, headers: { 'Retry-After': '7' } });
    };
    await assert.rejects(
      () => scoreText(settings, 'Another sample text.', { fetchImpl: errFetch }),
      (err) => err instanceof ScorerError && err.kind === kind,
    );
  }
});

test('div-picker socialSelectorsForHost matches major social platforms and cleanPickedText strips UI chrome', () => {
  assert.ok(socialSelectorsForHost('www.facebook.com').post.includes('[data-ad-preview="message"]'));
  assert.ok(socialSelectorsForHost('www.reddit.com').comment.includes('shreddit-comment [slot="comment"]'));
  assert.ok(socialSelectorsForHost('x.com').post.includes('[data-testid="tweetText"]'));
  assert.ok(socialSelectorsForHost('www.linkedin.com').comment.includes('.comments-comment-item__main-content'));
  assert.ok(socialSelectorsForHost('www.youtube.com').comment.includes('#content-text'));
  assert.ok(socialSelectorsForHost('bsky.app').post.includes('[data-testid="postText"]'));

  assert.equal(cleanPickedText('First paragraph.\n\nSecond paragraph. See less'), 'First paragraph.\n\nSecond paragraph.');
  assert.equal(cleanPickedText('Komentar na objavu.\nPrikaži više'), 'Komentar na objavu.');

  const t0 = performance.now();
  const redos = cleanPickedText(`${'\n'.repeat(200)}text${'\n \n'.repeat(100)}`);
  assert.equal(redos, 'text');
  assert.ok(performance.now() - t0 < 50, 'cleanPickedText must run in linear time without ReDoS');
});

test('manifest.json and package.json versions are valid SemVer and kept in lockstep', () => {
  const root = path.resolve(HERE, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
});

test('isShortHeadingBlock filters short non-sentence subheadings and keeps prose/full sentences', () => {
  assert.equal(isShortHeadingBlock('H3', 'Drugi napad u tri dana, u studenom se urušio i cestovni dio'), true);
  assert.equal(isShortHeadingBlock('H2', 'Putnici iz Krasnodarskog kraja prebacuju se na trajekte'), true);
  assert.equal(isShortHeadingBlock('H3', 'This heading is written as a complete sentence.'), false);
  assert.equal(isShortHeadingBlock('P', 'Short paragraph without a period'), false);
});

test('every DOM id referenced via $(...) in sidepanel.js exists in sidepanel.html', () => {
  const root = path.resolve(HERE, '..');
  const html = fs.readFileSync(path.join(root, 'src', 'sidepanel', 'sidepanel.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'sidepanel', 'sidepanel.js'), 'utf8');
  const htmlIds = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]));
  const dynamicIds = new Set(['grantBtn', 'sabGrantBtn']);
  const missing = [];
  for (const m of js.matchAll(/\$\('([^']+)'\)/g)) {
    const id = m[1];
    if (!htmlIds.has(id) && !dynamicIds.has(id) && !missing.includes(id)) {
      missing.push(id);
    }
  }
  assert.deepEqual(missing, [], `sidepanel.js references missing HTML IDs: ${missing.join(', ')}`);
});

test('clampSabMinWords and storage enforce minimum 50 words for Spot-a-bot', async () => {
  assert.equal(clampSabMinWords(0), 50);
  assert.equal(clampSabMinWords(-10), 50);
  assert.equal(clampSabMinWords(49), 50);
  assert.equal(clampSabMinWords(50), 50);
  assert.equal(clampSabMinWords(150), 150);
  assert.equal(clampSabMinWords(5000), 1000);
  assert.equal(clampSabMinWords('not-a-number'), 100);
  assert.equal(clampSabMinWords(undefined), 100);

  const { getSettings, saveSettings } = await import('../src/lib/storage.js');
  memoryLocal.clear();
  assert.equal((await getSettings()).sabMinWords, 100);
  await saveSettings({ sabMinWords: 20 });
  assert.equal((await getSettings()).sabMinWords, 50);
  await saveSettings({ sabMinWords: 75 });
  assert.equal((await getSettings()).sabMinWords, 75);
});

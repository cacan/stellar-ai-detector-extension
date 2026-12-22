// Strict per-site extractors for video platforms, podcasts, and social posts/threads.
// Every injected function (*InTab) is serialized by chrome.scripting.executeScript
// and MUST remain completely self-contained.

import { decodeHtmlEntities, isYouTubeVideoUrl } from './youtube.js';

export const PLATFORM_LABELS = {
  youtube: 'YouTube',
  vimeo: 'Vimeo',
  ted: 'TED',
  loom: 'Loom',
  coursera: 'Coursera',
  udemy: 'Udemy',
  dailymotion: 'Dailymotion',
  spotify: 'Spotify',
  apple_podcasts: 'Apple Podcasts',
  x: 'X',
  reddit: 'Reddit',
  linkedin: 'LinkedIn',
};

// Strictly routes known host + path combinations. Everything else returns null
// so non-matching pages stay on the default generic extractor untouched.
export function classifyPageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  if (isYouTubeVideoUrl(rawUrl)) return { kind: 'youtube', platform: 'youtube' };

  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;

  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  // Video & course platforms
  if ((host === 'vimeo.com' || host === 'www.vimeo.com') && /^\/\d+\/?/.test(path)) {
    return { kind: 'video', platform: 'vimeo' };
  }
  if (host === 'player.vimeo.com' && /^\/video\/\d+/.test(path)) {
    return { kind: 'video', platform: 'vimeo' };
  }
  if ((host === 'ted.com' || host === 'www.ted.com') && /^\/talks\/[^/?#]+/.test(path)) {
    return { kind: 'video', platform: 'ted' };
  }
  if ((host === 'loom.com' || host === 'www.loom.com') && /^\/(?:share|embed)\/[^/?#]+/.test(path)) {
    return { kind: 'video', platform: 'loom' };
  }
  if ((host === 'coursera.org' || host === 'www.coursera.org') && /^\/learn\/[^/]+\/lecture\/[^/]+/.test(path)) {
    return { kind: 'video', platform: 'coursera' };
  }
  if ((host === 'udemy.com' || host === 'www.udemy.com') && /^\/course\/[^/]+\/learn\/lecture\/\d+/.test(path)) {
    return { kind: 'video', platform: 'udemy' };
  }
  if ((host === 'dailymotion.com' || host === 'www.dailymotion.com') && /^\/video\/[^/?#]+/.test(path)) {
    return { kind: 'video', platform: 'dailymotion' };
  }

  // Podcast episode pages
  if (host === 'open.spotify.com' && /^\/episode\/[^/?#]+/.test(path)) {
    return { kind: 'podcast', platform: 'spotify' };
  }
  if (host === 'podcasts.apple.com' && /\/podcast\//.test(path) && u.searchParams.get('i')) {
    return { kind: 'podcast', platform: 'apple_podcasts' };
  }

  // Social single-post / thread pages
  if ((host === 'x.com' || host === 'www.x.com' || host === 'mobile.x.com' || host === 'twitter.com' || host === 'www.twitter.com' || host === 'mobile.twitter.com')
    && /^\/[^/]+\/status\/\d+/.test(path)) {
    return { kind: 'social', platform: 'x' };
  }
  if ((host === 'reddit.com' || host === 'www.reddit.com' || host === 'old.reddit.com' || host === 'new.reddit.com')
    && /^\/(?:r|user)\/[^/]+\/comments\/[^/]+/.test(path)) {
    return { kind: 'social', platform: 'reddit' };
  }
  if ((host === 'linkedin.com' || host === 'www.linkedin.com')
    && /^\/(?:posts|feed\/update|pulse)\//.test(path)) {
    return { kind: 'social', platform: 'linkedin' };
  }

  return null;
}

function parseClockToSec(clock) {
  const parts = String(clock || '').trim().replace(',', '.').split(':');
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    return Number.isFinite(m) && Number.isFinite(s) ? m * 60 + s : null;
  }
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    return Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) ? h * 3600 + m * 60 + s : null;
  }
  return null;
}

// Line-by-line O(n) WebVTT / SRT parser (no backtracking regexes).
export function parseVttOrSrt(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  const cues = [];

  let inSkipBlock = false;
  let currentStart = null;
  let currentLines = [];

  const flush = () => {
    if (currentStart != null && currentLines.length > 0) {
      const joined = currentLines.join(' ').replace(/<[^>]{1,64}>/g, '');
      const decoded = decodeHtmlEntities(joined).replace(/\s+/g, ' ').trim();
      if (decoded) cues.push({ startSec: currentStart, text: decoded });
    }
    currentStart = null;
    currentLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (!line) {
      flush();
      inSkipBlock = false;
      continue;
    }

    if (inSkipBlock) continue;

    if (i === 0 && line.startsWith('WEBVTT')) continue;
    if (line.startsWith('NOTE') || line.startsWith('STYLE') || line.startsWith('REGION')) {
      flush();
      inSkipBlock = true;
      continue;
    }

    if (line.includes('-->')) {
      flush();
      const arrowIdx = line.indexOf('-->');
      const left = line.slice(0, arrowIdx).trim();
      currentStart = parseClockToSec(left);
      continue;
    }

    if (currentStart != null) {
      currentLines.push(line);
      continue;
    }
    // Otherwise it is an SRT numeric cue index or VTT cue identifier; ignore.
  }

  flush();
  return cues;
}

// Executed inside a matched video platform tab (world: 'MAIN').
// MUST remain completely self-contained.
export async function grabVideoCaptionsInTab(platform, preferredTrackId = null) {
  const baseLangLocal = (code) => String(code || '').toLowerCase().split(/[-_]/)[0];

  const tracks = [];
  const seenSrc = new Set();

  // 1. Collect HTML5 <video><track> elements
  const videos = Array.from(document.querySelectorAll('video'));
  for (let vi = 0; vi < videos.length; vi++) {
    const video = videos[vi];
    const trackEls = Array.from(video.querySelectorAll('track'));
    for (let ti = 0; ti < trackEls.length; ti++) {
      const el = trackEls[ti];
      const kind = (el.getAttribute('kind') || 'subtitles').toLowerCase();
      if (kind !== 'captions' && kind !== 'subtitles') continue;
      const src = el.src || el.getAttribute('src') || '';
      if (!src || seenSrc.has(src)) continue;
      seenSrc.add(src);
      const lang = el.srclang || el.getAttribute('srclang') || '';
      const label = el.label || el.getAttribute('label') || (lang ? lang.toUpperCase() : `Track ${tracks.length + 1}`);
      tracks.push({
        id: `el_${vi}_${ti}`,
        languageCode: lang,
        isAuto: /auto/i.test(label),
        label,
        src,
        videoIdx: vi,
        trackIdx: ti,
      });
    }
  }

  // 2. Vimeo-specific player config tracks (only runs on Vimeo)
  if (platform === 'vimeo') {
    try {
      const vimeoTracks = window.vimeo?.clip_page_config?.player?.text_tracks;
      if (Array.isArray(vimeoTracks)) {
        for (let i = 0; i < vimeoTracks.length; i++) {
          const vt = vimeoTracks[i];
          const src = vt?.url || '';
          if (!src || seenSrc.has(src)) continue;
          seenSrc.add(src);
          const lang = vt?.lang || '';
          const label = vt?.label || (lang ? lang.toUpperCase() : `Track ${tracks.length + 1}`);
          tracks.push({
            id: `vimeo_${i}`,
            languageCode: lang,
            isAuto: Boolean(vt?.autogenerated),
            label,
            src,
            videoIdx: -1,
            trackIdx: -1,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  const publicTracks = tracks.slice(0, 25).map((t) => ({
    id: t.id,
    vssId: t.id,
    languageCode: t.languageCode,
    isAuto: t.isAuto,
    label: t.label,
  }));

  const pickTrack = (list, wantedId) => {
    if (list.length === 0) return null;
    if (wantedId) {
      const exact = list.find((t) => t.id === wantedId);
      if (exact) return exact;
    }
    const manual = list.filter((t) => !t.isAuto);
    const prefManual = manual.find((t) => {
      const b = baseLangLocal(t.languageCode);
      return b === 'en' || b === 'hr';
    });
    if (prefManual) return prefManual;
    if (manual.length > 0) return manual[0];
    const prefAuto = list.find((t) => {
      const b = baseLangLocal(t.languageCode);
      return b === 'en' || b === 'hr';
    });
    return prefAuto || list[0];
  };

  const chosen = pickTrack(tracks, preferredTrackId);
  if (chosen && chosen.src) {
    try {
      const absUrl = new URL(chosen.src, location.href).toString();
      const res = await fetch(absUrl, { credentials: 'include' });
      if (res.ok) {
        const raw = await res.text();
        if (raw && raw.trim()) {
          return {
            ok: true,
            platform,
            format: 'vtt',
            rawPayload: raw,
            lang: chosen.languageCode || '',
            isAuto: chosen.isAuto,
            tracks: publicTracks,
            selectedTrackId: chosen.id,
            url: location.href,
          };
        }
      }
    } catch {
      // fall through to in-memory textTracks / DOM fallback
    }
  }

  // 3. In-memory video.textTracks cues
  for (let vi = 0; vi < videos.length; vi++) {
    const ttList = videos[vi].textTracks;
    if (!ttList) continue;
    for (let ti = 0; ti < ttList.length; ti++) {
      const tt = ttList[ti];
      if (!tt || (tt.kind !== 'captions' && tt.kind !== 'subtitles')) continue;
      if (!tt.cues || tt.cues.length === 0) continue;
      const cues = [];
      for (let ci = 0; ci < tt.cues.length; ci++) {
        const c = tt.cues[ci];
        const t = (c?.text || '').trim();
        if (!t) continue;
        const startSec = typeof c.startTime === 'number' && Number.isFinite(c.startTime) ? c.startTime : null;
        cues.push({ startSec, text: t });
      }
      if (cues.length > 0) {
        return {
          ok: true,
          platform,
          format: 'cues',
          cues,
          lang: tt.language || '',
          isAuto: false,
          tracks: publicTracks,
          selectedTrackId: chosen?.id || '',
          url: location.href,
        };
      }
    }
  }

  // 4. Platform-scoped DOM transcript fallbacks
  const domSelectors = {
    ted: '[data-testid="transcript-cue"], .talk-transcript__fragment',
    loom: '[data-testid="transcript-segment"], .transcript-list-item',
    coursera: '.rc-Phrase, [data-testid="transcript-cue"]',
    udemy: '[data-purpose="cue-text"], [data-purpose="transcript-cue"]',
  };
  const sel = domSelectors[platform];
  if (sel) {
    const nodes = document.querySelectorAll(sel);
    const segments = [];
    for (const n of nodes) {
      const t = (n.innerText || n.textContent || '').trim();
      if (t) segments.push(t);
    }
    if (segments.length > 0) {
      return {
        ok: true,
        platform,
        format: 'segments',
        segments,
        lang: '',
        isAuto: false,
        tracks: [],
        selectedTrackId: '',
        url: location.href,
      };
    }
  }

  return { ok: false, platform, errorCode: 'no_captions', url: location.href };
}

// Executed inside a matched podcast episode tab (ISOLATED world).
// MUST remain completely self-contained.
export function grabPodcastTranscriptInTab(platform) {
  const collectTexts = (selector) => {
    const nodes = document.querySelectorAll(selector);
    const out = [];
    const seen = new Set();
    for (const n of nodes) {
      const t = (n.innerText || n.textContent || '').trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
    return out;
  };

  if (platform === 'spotify') {
    const transcript = collectTexts('[data-testid="transcript-line"], [data-testid="episode-transcript"] p');
    if (transcript.length > 0) {
      return { ok: true, platform, sourceKind: 'transcript', segments: transcript, url: location.href };
    }
    const desc = collectTexts('[data-testid="episode-description"]');
    if (desc.length > 0) {
      return { ok: true, platform, sourceKind: 'description', segments: desc, url: location.href };
    }
    return { ok: false, platform, errorCode: 'no_transcript', url: location.href };
  }

  if (platform === 'apple_podcasts') {
    const transcript = collectTexts('[data-testid="transcript-paragraph"], .transcript-paragraph');
    if (transcript.length > 0) {
      return { ok: true, platform, sourceKind: 'transcript', segments: transcript, url: location.href };
    }
    const desc = collectTexts('[data-testid="truncate-text"], .product-hero-desc');
    if (desc.length > 0) {
      return { ok: true, platform, sourceKind: 'description', segments: desc, url: location.href };
    }
    return { ok: false, platform, errorCode: 'no_transcript', url: location.href };
  }

  return { ok: false, platform, errorCode: 'no_transcript', url: location.href };
}

// Executed inside a matched social post/thread tab (ISOLATED world).
// MUST remain completely self-contained.
export function grabSocialPostInTab(platform) {
  const stripTrailingChrome = (raw) => {
    let s = String(raw || '').trim();
    const suffixes = ['See more', 'See less', 'Show more', 'Show less', 'Prikaži više', 'Prikaži manje'];
    for (const suf of suffixes) {
      if (s.toLowerCase().endsWith(suf.toLowerCase())) {
        s = s.slice(0, -suf.length).trim();
      }
    }
    return s;
  };

  if (platform === 'x') {
    const pathMatch = location.pathname.match(/^\/([^/]+)\/status\/\d+/i);
    const opHandle = pathMatch ? pathMatch[1].toLowerCase() : '';
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    const parts = [];
    const seen = new Set();

    const getAuthorHandle = (article) => {
      const userName = article.querySelector('[data-testid="User-Name"]');
      if (!userName) return '';
      const links = userName.querySelectorAll('a[href^="/"]');
      for (const a of links) {
        const href = (a.getAttribute('href') || '').trim();
        const m = href.match(/^\/([A-Za-z0-9_]{1,32})$/);
        if (m) return m[1].toLowerCase();
      }
      return '';
    };

    for (const article of articles) {
      const author = getAuthorHandle(article);
      if (parts.length > 0 && opHandle && author && author !== opHandle) {
        break;
      }
      if (opHandle && author && author !== opHandle) {
        continue;
      }
      const textNode = article.querySelector('[data-testid="tweetText"], [data-testid="longformRichTextComponent"]');
      const t = stripTrailingChrome(textNode ? (textNode.innerText || textNode.textContent || '') : '');
      if (t && !seen.has(t)) {
        seen.add(t);
        parts.push(t);
      }
    }

    if (parts.length === 0) {
      return { ok: false, platform, errorCode: 'empty_social', url: location.href };
    }
    return { ok: true, platform, text: parts.join('\n\n'), itemCount: parts.length, url: location.href };
  }

  if (platform === 'reddit') {
    const parts = [];
    const shreddit = document.querySelector('shreddit-post');
    const title = (shreddit?.getAttribute?.('post-title') || document.querySelector('h1')?.innerText || '').trim();
    if (title) parts.push(title);

    const bodyEl =
      document.querySelector('shreddit-post [slot="text-body"]') ||
      document.querySelector('[id$="-post-rtjson-content"]') ||
      document.querySelector('.expando .usertext-body .md');
    const body = stripTrailingChrome(bodyEl ? (bodyEl.innerText || bodyEl.textContent || '') : '');
    if (body && body !== title) parts.push(body);

    if (parts.length === 0) {
      return { ok: false, platform, errorCode: 'empty_social', url: location.href };
    }
    return { ok: true, platform, text: parts.join('\n\n'), itemCount: 1, url: location.href };
  }

  if (platform === 'linkedin') {
    const isPulse = /^\/pulse\//.test(location.pathname);
    const el = isPulse
      ? document.querySelector('article .reader-article-content, .article-content__body')
      : document.querySelector('[data-testid="expandable-text-box"], [data-test-id="main-feed-activity-card__commentary"], .feed-shared-update-v2__description, .update-components-text, .attributed-text-segment-list__content');
    let raw = '';
    if (el) {
      const clone = el.cloneNode(true);
      for (const btn of clone.querySelectorAll ? Array.from(clone.querySelectorAll('[data-testid="expandable-text-button"], button')) : []) {
        if (typeof btn.remove === 'function') btn.remove();
      }
      raw = clone.innerText || clone.textContent || '';
    }
    const text = stripTrailingChrome(raw);
    if (!text) {
      return { ok: false, platform, errorCode: 'empty_social', url: location.href };
    }
    return { ok: true, platform, text, itemCount: 1, url: location.href };
  }

  return { ok: false, platform, errorCode: 'empty_social', url: location.href };
}

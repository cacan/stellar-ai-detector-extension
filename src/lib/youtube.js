// YouTube subtitle/transcript extraction helpers and self-contained in-tab reader.
// grabYouTubeTranscriptInTab and seekVideoInTab are serialized via
// chrome.scripting.executeScript({ world: 'MAIN' }) and MUST NOT reference
// any module-level imports or helpers.

import { LIMITS } from './config.js';
import { cleanExtractedText } from './extractor.js';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

const STAGE_CUE_WORDS = new Set([
  'music',
  'applause',
  'laughter',
  'cheering',
  'singing',
  'sound',
  'noise',
  'audio',
  'inaudible',
  'glazba',
  'pljesak',
  'smijeh',
]);

export function extractYouTubeVideoId(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (u.pathname === '/watch') {
    const v = (u.searchParams.get('v') || '').trim();
    return v ? v : null;
  }
  const match = u.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/i);
  return match && match[1] ? match[1] : null;
}

export function isYouTubeVideoUrl(rawUrl) {
  return Boolean(extractYouTubeVideoId(rawUrl));
}

function baseLang(code) {
  return String(code || '').toLowerCase().split(/[-_]/)[0];
}

export function selectCaptionTrack(tracks, activeTrack = null) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;

  if (activeTrack?.vssId) {
    const byVss = tracks.find((t) => t && t.vssId === activeTrack.vssId);
    if (byVss) return byVss;
  }

  if (activeTrack?.languageCode) {
    const activeLang = String(activeTrack.languageCode).toLowerCase();
    const activeBase = baseLang(activeLang);
    const matches = tracks.filter(
      (t) => t && (String(t.languageCode || '').toLowerCase() === activeLang || baseLang(t.languageCode) === activeBase),
    );
    if (matches.length > 0) {
      if (activeTrack.kind) {
        const exactKind = matches.find((t) => (t.kind || '') === activeTrack.kind);
        if (exactKind) return exactKind;
      }
      const manualMatch = matches.find((t) => t.kind !== 'asr');
      if (manualMatch) return manualMatch;
      return matches[0];
    }
  }

  const manual = tracks.filter((t) => t && t.kind !== 'asr');
  const preferredManual = manual.find((t) => {
    const b = baseLang(t.languageCode);
    return b === 'en' || b === 'hr';
  });
  if (preferredManual) return preferredManual;
  if (manual.length > 0) return manual[0];

  const preferredAsr = tracks.find((t) => {
    if (!t) return false;
    const b = baseLang(t.languageCode);
    return b === 'en' || b === 'hr';
  });
  if (preferredAsr) return preferredAsr;

  return tracks[0];
}

export function decodeHtmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (m, entity) => {
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      default:
        if (entity.startsWith('#x')) {
          const code = parseInt(entity.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        if (entity.startsWith('#')) {
          const code = parseInt(entity.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return m;
    }
  });
}

// Linear-time stage-cue stripper with bounded scans and a fixed cue-word Set.
export function stripStageCues(str) {
  const s = String(str || '');
  if (!s) return '';
  let out = s.replace(/\[([^\]\n]{1,32})\]/g, (m, inner) => (
    STAGE_CUE_WORDS.has(inner.trim().toLowerCase()) ? ' ' : m
  ));
  out = out.replace(/\(([^)\n]{1,32})\)/g, (m, inner) => (
    STAGE_CUE_WORDS.has(inner.trim().toLowerCase()) ? ' ' : m
  ));
  if (out.includes('♪')) {
    out = out.replace(/♪[^♪\n]{0,60}♪/g, ' ').replace(/♪+/g, ' ');
  }
  return out;
}

export function parseJson3Timed(json) {
  const events = json?.events;
  if (!Array.isArray(events)) return [];
  const out = [];
  for (const ev of events) {
    if (!Array.isArray(ev?.segs)) continue;
    const text = ev.segs.map((s) => (typeof s?.utf8 === 'string' ? s.utf8 : '')).join('');
    if (!text.trim()) continue;
    const startSec = typeof ev.tStartMs === 'number' && Number.isFinite(ev.tStartMs) && ev.tStartMs >= 0
      ? ev.tStartMs / 1000
      : null;
    out.push({ startSec, text });
  }
  return out;
}

export function parseJson3Transcript(json) {
  return parseJson3Timed(json).map((c) => c.text);
}

function readAttrNumber(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}="([^"]{1,24})"`, 'i');
  const m = re.exec(attrs);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function parseXmlTimed(xml) {
  const raw = String(xml || '');
  if (!raw) return [];
  const out = [];
  const re = /<(text|p)\b([^>]{0,512})>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || '';
    const inner = (m[3] || '').replace(/<[^>]{1,128}>/g, '');
    const decoded = decodeHtmlEntities(inner);
    if (!decoded.trim()) continue;

    let startSec = null;
    if (tag === 'text') {
      startSec = readAttrNumber(attrs, 'start');
    } else {
      const tMs = readAttrNumber(attrs, 't');
      if (tMs != null) startSec = tMs / 1000;
    }
    out.push({ startSec, text: decoded });
  }
  return out;
}

export function parseXmlTranscript(xml) {
  return parseXmlTimed(xml).map((c) => c.text);
}

export function parseInnertubeTimed(json) {
  const out = [];
  const root = json?.actions || json;
  const seen = new WeakSet();

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    const renderer = node.transcriptSegmentRenderer;
    if (renderer?.snippet?.runs && Array.isArray(renderer.snippet.runs)) {
      const text = renderer.snippet.runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('');
      if (text.trim()) {
        const ms = Number(renderer.startMs);
        const startSec = Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
        out.push({ startSec, text });
      }
      return;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(root);
  return out;
}

export function parseInnertubeTranscript(json) {
  return parseInnertubeTimed(json).map((c) => c.text);
}

export function formatTranscriptText(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return '';
  const cleanedParts = [];
  for (const seg of segments) {
    const s = stripStageCues(seg)
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (s) cleanedParts.push(s);
  }
  return cleanExtractedText(cleanedParts.join(' '));
}

export function formatTimedTranscript(timedCues) {
  if (!Array.isArray(timedCues) || timedCues.length === 0) {
    return { text: '', cues: [] };
  }
  const chunks = [];
  const cues = [];
  let cursor = 0;
  let paraWords = 0;
  let prevEndPunct = false;
  let prevStartSec = null;

  for (const item of timedCues) {
    const cleaned = stripStageCues(item?.text || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;

    const startSec = (typeof item?.startSec === 'number' && Number.isFinite(item.startSec) && item.startSec >= 0)
      ? item.startSec
      : null;

    let sep = '';
    if (chunks.length > 0) {
      const gapSec = (prevStartSec != null && startSec != null) ? (startSec - prevStartSec) : 0;
      const shouldBreak =
        (paraWords >= 40 && prevEndPunct && gapSec >= 2.5) ||
        (paraWords >= 40 && gapSec >= 4.0) ||
        (paraWords >= 90 && prevEndPunct) ||
        paraWords >= 130;
      sep = shouldBreak ? '\n\n' : ' ';
      if (shouldBreak) paraWords = 0;
    }

    if (sep) {
      chunks.push(sep);
      cursor += sep.length;
    }
    const startOffset = cursor;
    const endOffset = startOffset + cleaned.length;
    chunks.push(cleaned);
    cursor = endOffset;

    if (startSec != null) {
      cues.push({ startOffset, endOffset, startSec });
      prevStartSec = startSec;
    }
    paraWords += cleaned.split(' ').length;
    prevEndPunct = /[.!?]["')\]]*$/.test(cleaned);
  }

  return { text: chunks.join(''), cues };
}

export function findTimestampForSentence(fullText, sentenceText, cues) {
  if (!fullText || !sentenceText || !Array.isArray(cues) || cues.length === 0) return null;
  const hay = String(fullText);
  const needleFull = String(sentenceText).trim();
  if (!needleFull) return null;

  let idx = hay.indexOf(needleFull);
  if (idx === -1 && needleFull.length > 48) {
    idx = hay.indexOf(needleFull.slice(0, 48).trim());
  }
  if (idx === -1) return null;

  // Binary search for the cue covering idx (or the closest preceding cue).
  let lo = 0;
  let hi = cues.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startOffset <= idx) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? cues[best].startSec : null;
}

export function formatTimestamp(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  }
  return `${String(m).padStart(2, '0')}:${ss}`;
}

export function truncateTranscript(text, maxChars = LIMITS.maxChars) {
  const s = String(text || '');
  if (s.length <= maxChars) return { text: s, truncated: false };

  const slice = s.slice(0, maxChars);
  const minBoundary = Math.floor(maxChars * 0.7);
  const windowStart = Math.max(minBoundary, maxChars - 1500);
  const tail = slice.slice(windowStart);

  let cutAt = -1;
  const sentenceRe = /[.!?]\s/g;
  let m;
  while ((m = sentenceRe.exec(tail)) !== null) {
    cutAt = windowStart + m.index + 1;
  }

  if (cutAt < minBoundary) {
    const lastSpace = slice.lastIndexOf(' ');
    cutAt = lastSpace > minBoundary ? lastSpace : maxChars;
  }

  return { text: slice.slice(0, cutAt).trim(), truncated: true };
}

export function extractTranscriptFromResult(result) {
  if (!result || !result.ok) return '';
  let segments = [];
  switch (result.format) {
    case 'json3':
      segments = parseJson3Transcript(result.rawPayload);
      break;
    case 'xml':
      segments = parseXmlTranscript(result.rawPayload);
      break;
    case 'innertube':
      segments = parseInnertubeTranscript(result.rawPayload);
      break;
    case 'cues':
      segments = Array.isArray(result.cues) ? result.cues.map((c) => c?.text || '') : [];
      break;
    case 'segments':
      segments = Array.isArray(result.segments) ? result.segments : [];
      break;
    default:
      segments = [];
  }
  return formatTranscriptText(segments);
}

export function extractTimedTranscriptFromResult(result, vttParser = null) {
  if (!result || !result.ok) return { text: '', cues: [] };
  let timed = [];
  switch (result.format) {
    case 'json3':
      timed = parseJson3Timed(result.rawPayload);
      break;
    case 'xml':
      timed = parseXmlTimed(result.rawPayload);
      break;
    case 'innertube':
      timed = parseInnertubeTimed(result.rawPayload);
      break;
    case 'vtt':
      timed = typeof vttParser === 'function' ? vttParser(result.rawPayload) : [];
      break;
    case 'cues':
      timed = Array.isArray(result.cues) ? result.cues : [];
      break;
    case 'segments':
      timed = Array.isArray(result.segments)
        ? result.segments.map((t) => ({ startSec: null, text: t }))
        : [];
      break;
    default:
      timed = [];
  }
  return formatTimedTranscript(timed);
}

// Executed inside the active YouTube tab via chrome.scripting.executeScript({ world: 'MAIN' }).
// MUST remain completely self-contained.
export async function grabYouTubeTranscriptInTab(preferredVssId = null) {
  const parseVideoId = (href) => {
    try {
      const u = new URL(href);
      if (u.pathname === '/watch') {
        const v = (u.searchParams.get('v') || '').trim();
        return v || null;
      }
      const m = u.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/i);
      return m && m[1] ? m[1] : null;
    } catch {
      return null;
    }
  };

  const baseLangLocal = (code) => String(code || '').toLowerCase().split(/[-_]/)[0];

  const pickTrack = (tracks, activeTrack, wantedVssId) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    if (wantedVssId) {
      const byWanted = tracks.find((t) => t && t.vssId === wantedVssId);
      if (byWanted) return byWanted;
    }
    if (activeTrack && activeTrack.vssId) {
      const byVss = tracks.find((t) => t && t.vssId === activeTrack.vssId);
      if (byVss) return byVss;
    }
    if (activeTrack && activeTrack.languageCode) {
      const activeLang = String(activeTrack.languageCode).toLowerCase();
      const activeBase = baseLangLocal(activeLang);
      const matches = tracks.filter(
        (t) => t && (String(t.languageCode || '').toLowerCase() === activeLang || baseLangLocal(t.languageCode) === activeBase),
      );
      if (matches.length > 0) {
        if (activeTrack.kind) {
          const exactKind = matches.find((t) => (t.kind || '') === activeTrack.kind);
          if (exactKind) return exactKind;
        }
        const manualMatch = matches.find((t) => t.kind !== 'asr');
        if (manualMatch) return manualMatch;
        return matches[0];
      }
    }
    const manual = tracks.filter((t) => t && t.kind !== 'asr');
    const prefManual = manual.find((t) => {
      const b = baseLangLocal(t.languageCode);
      return b === 'en' || b === 'hr';
    });
    if (prefManual) return prefManual;
    if (manual.length > 0) return manual[0];
    const prefAsr = tracks.find((t) => {
      if (!t) return false;
      const b = baseLangLocal(t.languageCode);
      return b === 'en' || b === 'hr';
    });
    if (prefAsr) return prefAsr;
    return tracks[0];
  };

  const trackLabel = (t) => {
    const rawName = t?.name?.simpleText || (Array.isArray(t?.name?.runs) ? t.name.runs.map((r) => r.text || '').join('') : '');
    const lang = (t?.languageCode || '').toUpperCase();
    const kind = t?.kind === 'asr' ? 'auto' : 'manual';
    return rawName ? `${rawName} (${kind})` : `${lang || 'AUTO'} (${kind})`;
  };

  const extractJsonObjectAfter = (source, marker) => {
    const idx = source.indexOf(marker);
    if (idx === -1) return null;
    const start = source.indexOf('{', idx + marker.length);
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(source.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  };

  const findTranscriptParams = (root) => {
    if (!root || typeof root !== 'object') return null;
    const stack = [root];
    const visited = new WeakSet();
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (visited.has(cur)) continue;
      visited.add(cur);
      if (cur.getTranscriptEndpoint && typeof cur.getTranscriptEndpoint.params === 'string') {
        return cur.getTranscriptEndpoint.params;
      }
      if (Array.isArray(cur)) {
        for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
      } else {
        const vals = Object.values(cur);
        for (let i = vals.length - 1; i >= 0; i--) {
          if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
        }
      }
    }
    return null;
  };

  const readYtCfg = (key) => {
    try {
      return window.ytcfg?.get?.(key);
    } catch {
      return undefined;
    }
  };

  const videoId = parseVideoId(location.href);
  if (!videoId) {
    return { ok: false, errorCode: 'no_captions', videoId: null, url: location.href };
  }

  const player = document.querySelector('#movie_player');
  let playerResponse = null;

  try {
    const pr = player?.getPlayerResponse?.();
    if (pr?.videoDetails?.videoId === videoId) playerResponse = pr;
  } catch {
    // ignore
  }

  if (!playerResponse) {
    const initPr = window.ytInitialPlayerResponse;
    if (initPr?.videoDetails?.videoId === videoId) playerResponse = initPr;
  }

  const apiKey = readYtCfg('INNERTUBE_API_KEY');
  const context = readYtCfg('INNERTUBE_CONTEXT');

  if (!playerResponse && apiKey && context) {
    try {
      const res = await fetch(`/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context, videoId }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.videoDetails?.videoId === videoId || data?.captions) playerResponse = data;
      }
    } catch {
      // ignore
    }
  }

  if (!playerResponse) {
    try {
      const res = await fetch(location.href, { credentials: 'include' });
      if (res.ok) {
        const html = await res.text();
        const parsed =
          extractJsonObjectAfter(html, 'var ytInitialPlayerResponse = ') ||
          extractJsonObjectAfter(html, 'window["ytInitialPlayerResponse"] = ');
        if (parsed?.videoDetails?.videoId === videoId || parsed?.captions) playerResponse = parsed;
      }
    } catch {
      // ignore
    }
  }

  let activeTrack = null;
  try {
    const t = player?.getOption?.('captions', 'track');
    if (t && typeof t === 'object') {
      activeTrack = {
        languageCode: t.languageCode || '',
        vssId: t.vssId || '',
        kind: t.kind || '',
      };
    }
  } catch {
    // ignore
  }

  const captionTracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (!Array.isArray(captionTracks) || captionTracks.length === 0) {
    return { ok: false, errorCode: 'no_captions', videoId, url: location.href };
  }

  const tracks = captionTracks.slice(0, 25).map((t) => ({
    vssId: t?.vssId || '',
    languageCode: t?.languageCode || '',
    isAuto: t?.kind === 'asr',
    label: trackLabel(t),
  }));

  const track = pickTrack(captionTracks, activeTrack, preferredVssId);
  if (!track || !track.baseUrl) {
    return { ok: false, errorCode: 'no_captions', videoId, url: location.href };
  }

  const lang = track.languageCode || '';
  const isAuto = track.kind === 'asr';
  const selectedVssId = track.vssId || '';
  const title = playerResponse?.videoDetails?.title || document.title || '';

  const baseResult = { videoId, title, url: location.href, lang, isAuto, tracks, selectedVssId };

  // Tier 1: timedtext json3
  try {
    const u = new URL(track.baseUrl, location.origin);
    u.searchParams.set('fmt', 'json3');
    const res = await fetch(u.toString(), { credentials: 'include' });
    if (res.ok) {
      const text = await res.text();
      if (text && text.trim()) {
        const data = JSON.parse(text);
        if (Array.isArray(data?.events) && data.events.length > 0) {
          return { ok: true, ...baseResult, format: 'json3', rawPayload: data };
        }
      }
    }
  } catch {
    // fall through
  }

  // Tier 2: timedtext XML
  try {
    const res = await fetch(track.baseUrl, { credentials: 'include' });
    if (res.ok) {
      const xml = await res.text();
      if (xml && (xml.includes('<text') || xml.includes('<p '))) {
        return { ok: true, ...baseResult, format: 'xml', rawPayload: xml };
      }
    }
  } catch {
    // fall through
  }

  // Tier 3: innertube get_transcript
  try {
    const params = findTranscriptParams(window.ytInitialData);
    if (params && apiKey && context) {
      const res = await fetch(`/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context, params }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.actions) && data.actions.length > 0) {
          return { ok: true, ...baseResult, format: 'innertube', rawPayload: data };
        }
      }
    }
  } catch {
    // fall through
  }

  // Tier 4: open transcript panel DOM
  try {
    const nodes = document.querySelectorAll('ytd-transcript-segment-renderer .segment-text, yt-formatted-string.segment-text');
    const segments = [];
    for (const n of nodes) {
      const t = (n.textContent || '').trim();
      if (t) segments.push(t);
    }
    if (segments.length > 0) {
      return { ok: true, ...baseResult, format: 'segments', segments };
    }
  } catch {
    // fall through
  }

  return { ok: false, errorCode: 'fetch_failed', videoId, url: location.href };
}

// Executed inside the active video tab via chrome.scripting.executeScript({ world: 'MAIN' }).
// MUST remain completely self-contained.
export function seekVideoInTab(seconds) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec < 0) return false;
  try {
    const ytPlayer = document.querySelector('#movie_player');
    if (ytPlayer && typeof ytPlayer.seekTo === 'function') {
      ytPlayer.seekTo(sec, true);
      if (typeof ytPlayer.playVideo === 'function') ytPlayer.playVideo();
      return true;
    }
    const video = document.querySelector('video');
    if (video) {
      video.currentTime = sec;
      const p = video.play && video.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

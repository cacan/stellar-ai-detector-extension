// Pure scoring helpers: no chrome.* and no network, so they run in Node tests too.
//
// The verdict comes only from the server (ai-slop-scorer 2.2.0+), never from
// limits kept here: the raw score means different things per language, and
// the server owns the calibrated limits (AGENT_API_INSTRUCTIONS_V2.md):
//   band: { id: likely_ai | unsure | likely_human | null, lang, lang_source,
//           likely_ai_above, likely_human_below }
// No verdict is given under 100 words (too_short), for languages other than
// EN and HR (id null), or when the server sends no band (before 2.2.0).

export const LANG_LABELS = { en: 'English', hr: 'Croatian', other: 'Other language' };

export const BANDS = {
  human: { id: 'human', label: 'Likely human' },
  mixed: { id: 'mixed', label: 'Unsure' },
  ai: { id: 'ai', label: 'Likely AI' },
  short: { id: 'short', label: 'Too short to judge' },
  none: { id: 'none', label: 'No verdict' },
};

const SERVER_BANDS = { likely_human: 'human', unsure: 'mixed', likely_ai: 'ai' };

// Normalises the server's band object. Returns null when it has no usable id.
export function parseServerBand(band) {
  if (!band || typeof band !== 'object' || !SERVER_BANDS[band.id]) return null;
  return {
    id: band.id,
    band: SERVER_BANDS[band.id],
    lang: band.lang === 'en' || band.lang === 'hr' ? band.lang : null,
    langSource: band.lang_source || null,
    aiAbove: typeof band.likely_ai_above === 'number' ? band.likely_ai_above : null,
    humanBelow: typeof band.likely_human_below === 'number' ? band.likely_human_below : null,
    mixedSignalGuard: !!band.mixed_signal_guard,
  };
}

export function bandFor(result) {
  if (result.tooShort) return BANDS.short;
  if (result.serverBand) return BANDS[result.serverBand.band];
  return BANDS.none;
}

// Meter zones in score units, from the server's limits. Without limits the
// meter is one neutral track. When mixedSignalGuard fired, collapse the green
// zone into orange so the horizontal pin matches the orange gauge & Unsure badge.
export function zonesFor(result) {
  const sb = result.serverBand;
  if (sb && sb.mixedSignalGuard && sb.aiAbove != null) {
    return [{ band: 'mixed', to: sb.aiAbove }, { band: 'ai', to: 1 }];
  }
  if (sb && sb.aiAbove != null && sb.humanBelow != null && sb.humanBelow < sb.aiAbove) {
    return [{ band: 'human', to: sb.humanBelow }, { band: 'mixed', to: sb.aiAbove }, { band: 'ai', to: 1 }];
  }
  return [{ band: 'none', to: 1 }];
}

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu;

export function countWords(text) {
  if (!text) return 0;
  const m = text.match(WORD_RE);
  return m ? m.length : 0;
}

const HR_WORDS = new Set(['je', 'i', 'u', 'na', 'se', 'da', 'za', 'su', 'od', 'što', 'koji', 'koja', 'koje', 'nije', 'ali', 'kao', 'sam', 'smo', 'ili', 'će', 'biti', 'iz', 'sa', 'ovo', 'to', 'kako', 'samo', 'još', 'već']);
const EN_WORDS = new Set(['the', 'and', 'of', 'to', 'is', 'in', 'that', 'it', 'for', 'was', 'with', 'as', 'on', 'are', 'this', 'be', 'at', 'by', 'not', 'or', 'from', 'have', 'an', 'they', 'we', 'you', 'but', 'which', 'their']);

// Returns { lang: 'en' | 'hr' | 'other', confident: boolean }.
// Shown before a check; the server makes its own guess for the bands, and the
// user can override it (sent as `lang`).
export function detectLanguage(text) {
  const words = (text.toLowerCase().match(WORD_RE) || []).slice(0, 1500);
  if (words.length === 0) return { lang: 'en', confident: false };
  let hr = 0;
  let en = 0;
  for (const w of words) {
    if (HR_WORDS.has(w)) hr++;
    if (EN_WORDS.has(w)) en++;
  }
  const diacritics = (text.match(/[čćžšđČĆŽŠĐ]/g) || []).length;
  hr += Math.min(diacritics, words.length) * 0.5;
  const share = Math.max(hr, en) / words.length;
  if (share < 0.06) return { lang: 'other', confident: false };
  return { lang: hr > en ? 'hr' : 'en', confident: share > 0.12 };
}

// One server response -> the panel's result. The server reads the whole text
// in 256-token windows (step 128, ended at a sentence, plain mean).
export function fromServer(r) {
  const windows = (r.windows || []).map((w) => ({ start: w.start, end: w.end, score: w.score }));
  const paragraphs = Array.isArray(r.paragraphs) ? r.paragraphs : null;
  const scores = windows.map((w) => w.score);
  const spread = scores.length > 1 ? Math.max(...scores) - Math.min(...scores) : 0;

  // Verdict, mixed_signal_guard, and class_probs come strictly from the server.
  // Never re-apply threshold guards or rescale probabilities on the client.
  const serverBand = parseServerBand(r.band);
  const probs = {
    human: r.class_probs?.human ?? 0,
    humanized_ai: r.class_probs?.humanized_ai ?? 0,
    raw_ai: r.class_probs?.raw_ai ?? 0,
  };

  return {
    score: r.ai_score,
    pct: Math.round(r.ai_score * 1000) / 10,
    probs,
    sentences: Array.isArray(r.sentences) ? r.sentences.map((s) => ({ text: s.text, score: s.score })) : null,
    lintEst: r.lint_est ?? 0,
    latencyMs: r.latency_ms || 0,
    provider: r.provider || r.scorer_node || '',
    serverVersion: r.server_version || '',
    modelVersion: r.model_version || '',
    // 2.0.0 had no server_version and silently scored only the first 512 tokens.
    truncatedOld: !r.server_version,
    windowed: (r.n_windows || 1) > 1,
    nWindows: r.n_windows || 1,
    maxWindow: r.max_window ?? r.ai_score,
    tooShort: !!r.too_short,
    tokens: r.tokens ?? null,
    paragraphs,
    usage: r.usage || null,
    serverBand,
    hasBandField: 'band' in r, // false before 2.2.0
    technicalHints: r.technical_hints || null,
    windows,
    spread,
  };
}

export function technicalHintsSummary(th) {
  if (!th || typeof th !== 'object' || typeof th.score !== 'number' || Number.isNaN(th.score)) {
    return null;
  }
  const score = Math.max(0, Math.min(100, Math.round(th.score)));
  const level = th.level === 'low' || th.level === 'moderate' || th.level === 'high'
    ? th.level
    : score >= 50 ? 'high' : score >= 20 ? 'moderate' : 'low';
  return {
    score,
    level,
    counts: th.counts && typeof th.counts === 'object' ? th.counts : null,
    rhythmEvaluated: !!th.rhythm_evaluated,
    clean: !!th.clean,
  };
}

// In-document ranking from the scorer guide: among sentences with 8+ words,
// flag the top 25% (at most 3 per pair of windows, at most 8 overall) whose
// score is strictly above the document's median sentence score.
// A fixed 0.50 sentence cut-off is wrong for this model.
export function flagSentences(sentences, windowPairs = 1) {
  const eligible = sentences.filter((s) => countWords(s.text) >= 8);
  if (eligible.length < 3) return [];
  const sorted = eligible.map((s) => s.score).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const cap = Math.min(Math.max(1, Math.floor(eligible.length * 0.25)), Math.min(8, 3 * windowPairs));
  return eligible
    .filter((s) => s.score > median)
    .sort((a, b) => b.score - a.score)
    .slice(0, cap);
}

// Splits the original text into plain and marked runs for display.
// Marks are found in order; a sentence the scorer normalised is skipped.
export function markRuns(text, flagged) {
  const marks = [];
  for (const f of flagged) {
    const idx = text.indexOf(f.text);
    if (idx >= 0) marks.push({ start: idx, end: idx + f.text.length, score: f.score });
  }
  marks.sort((a, b) => a.start - b.start);
  const runs = [];
  let pos = 0;
  for (const m of marks) {
    if (m.start < pos) continue;
    if (m.start > pos) runs.push({ text: text.slice(pos, m.start) });
    runs.push({ text: text.slice(m.start, m.end), mark: true, score: m.score });
    pos = m.end;
  }
  if (pos < text.length) runs.push({ text: text.slice(pos) });
  return runs;
}

// Cleans line breaks and extra plain spaces without stripping zero-width marks or NBSP,
// so server-side technical_hints can still detect invisible watermarks and unusual spaces.
export function normaliseInput(text) {
  return (text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

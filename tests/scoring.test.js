import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countWords, detectLanguage, bandFor, zonesFor, fromServer, parseServerBand, flagSentences, markRuns, normaliseInput, technicalHintsSummary,
} from '../src/lib/scoring.js';

const EN = 'The quarterly infrastructure migration completed ahead of schedule after we replaced the aging storage controller. Backup jobs that previously took three hours now finish in forty minutes. We kept the old array powered on for two weeks.';
const HR = 'Jučer sam bio u gradu i kupio sam novu knjigu. Nije bila skupa, ali je trgovina bila puna ljudi. Još je nisam počeo čitati jer sam umoran.';
const EN_BAND = { lang: 'en', lang_source: 'detected', likely_ai_above: 0.9244, likely_human_below: 0.2842 };
const srv = (extra) => fromServer({ ai_score: 0.5, server_version: '2.2.0', n_windows: 4, windows: [], too_short: false, ...extra });

test('counts words with diacritics and apostrophes', () => {
  assert.equal(countWords("Don't stop — čekaj još malo"), 5);
  assert.equal(countWords(''), 0);
});

test('detects English and Croatian', () => {
  assert.equal(detectLanguage(EN).lang, 'en');
  assert.equal(detectLanguage(HR).lang, 'hr');
  assert.equal(detectLanguage('Lorem ipsum dolor sit amet consectetur adipiscing').lang, 'other');
});

test('the verdict comes from the server band', () => {
  assert.equal(bandFor(srv({ band: { id: 'likely_ai', ...EN_BAND } })).id, 'ai');
  assert.equal(bandFor(srv({ band: { id: 'unsure', ...EN_BAND } })).id, 'mixed');
  assert.equal(bandFor(srv({ band: { id: 'likely_human', ...EN_BAND } })).id, 'human');
});

test('no verdict under 100 words, for other languages, or without bands', () => {
  assert.equal(bandFor(srv({ too_short: true, band: { id: 'likely_ai', ...EN_BAND } })).id, 'short');
  assert.equal(bandFor(srv({ band: { id: null, lang: 'other' } })).id, 'none');
  const old = srv({});
  assert.equal(old.hasBandField, false);
  assert.equal(bandFor(old).id, 'none');
});

test('meter zones use the server limits, else one neutral track', () => {
  const r = srv({ band: { id: 'unsure', lang: 'hr', lang_source: 'request', likely_ai_above: 0.9419, likely_human_below: 0.6427 } });
  assert.deepEqual(zonesFor(r).map((z) => z.to), [0.6427, 0.9419, 1]);
  assert.equal(r.serverBand.lang, 'hr');
  assert.deepEqual(zonesFor(srv({})).map((z) => z.band), ['none']);
});

test('parses only known band ids', () => {
  assert.equal(parseServerBand(null), null);
  assert.equal(parseServerBand({ id: 'maybe' }), null);
  assert.equal(parseServerBand({ id: 'unsure' }).band, 'mixed');
});

test('server response maps windows, spread and missing sentences', () => {
  const r = fromServer({ ai_score: 0.9, server_version: '2.2.0', n_windows: 5, max_window: 0.97,
    windows: [{ start: 0, end: 10, score: 0.8 }, { start: 5, end: 20, score: 0.99 }] });
  assert.equal(r.windowed, true);
  assert.equal(r.pct, 90);
  assert.equal(r.sentences, null);
  assert.ok(Math.abs(r.spread - 0.19) < 1e-9);
  assert.equal(fromServer({ ai_score: 0.2 }).truncatedOld, true);
});

test('flags top sentences above the median, never short ones', () => {
  const mk = (score, words = 10) => ({ text: Array(words).fill('word').join(' ') + score, score });
  const sents = [mk(0.1), mk(0.2), mk(0.3), mk(0.4), mk(0.5), mk(0.6), mk(0.7), mk(0.95, 3)];
  const f = flagSentences(sents);
  assert.equal(f.length, 1);
  assert.equal(f[0].score, 0.7);
});

test('mark runs rebuild the original text exactly', () => {
  const runs = markRuns(EN, [{ text: 'Backup jobs that previously took three hours now finish in forty minutes.', score: 0.9 }]);
  assert.equal(runs.map((r) => r.text).join(''), EN);
  assert.equal(runs.filter((r) => r.mark).length, 1);
});

test('normalise preserves zero-width marks and NBSP while collapsing extra blank lines', () => {
  assert.equal(normaliseInput('a\u200Bb  c\u00A0d\r\n\n\n\ne'), 'a\u200Bb c\u00A0d\n\ne');
});

test('fromServer and technicalHintsSummary map technical_hints safely', () => {
  const r = fromServer({
    ai_score: 0.39,
    server_version: '3.1.0',
    technical_hints: {
      score: 65,
      level: 'high',
      counts: { 'em-dash': 2 },
      rhythm_evaluated: false,
      clean: false,
    },
  });
  const th = technicalHintsSummary(r.technicalHints);
  assert.deepEqual(th, {
    score: 65,
    level: 'high',
    counts: { 'em-dash': 2 },
    rhythmEvaluated: false,
    clean: false,
  });
  const thPublic = technicalHintsSummary({ score: 65, level: 'high', rhythm_evaluated: false, clean: false });
  assert.equal(thPublic.counts, null);
  assert.equal(technicalHintsSummary(null), null);
});

test('fromServer trusts server band and class_probs verbatim without client thresholds', () => {
  const res = fromServer({
    ai_score: 0.3865,
    server_version: '3.3.1',
    n_windows: 3,
    too_short: false,
    band: { id: 'likely_human', lang: 'hr', likely_ai_above: 0.5343, likely_human_below: 0.4241 },
    class_probs: { human: 0.4339, humanized_ai: 0.1504, raw_ai: 0.4157 },
    windows: [
      { start: 0, end: 500, score: 0.872 },
      { start: 380, end: 900, score: 0.086 },
      { start: 760, end: 1300, score: 0.202 },
    ],
  });
  assert.equal(res.serverBand.id, 'likely_human');
  assert.equal(res.serverBand.mixedSignalGuard, false);
  assert.equal(bandFor(res).id, 'human');
  assert.equal(res.probs.human, 0.4339);
  assert.equal(res.probs.humanized_ai, 0.1504);
  assert.equal(res.probs.raw_ai, 0.4157);
  assert.deepEqual(zonesFor(res), [
    { band: 'human', to: 0.4241 },
    { band: 'mixed', to: 0.5343 },
    { band: 'ai', to: 1 },
  ]);
});

test('zonesFor omits green zone when server sends mixed_signal_guard true', () => {
  const res = fromServer({
    ai_score: 0.34,
    server_version: '3.3.1',
    n_windows: 3,
    too_short: false,
    band: { id: 'unsure', mixed_signal_guard: true, lang: 'hr', likely_ai_above: 0.5343, likely_human_below: 0.4241 },
    windows: [],
  });
  assert.equal(res.serverBand.mixedSignalGuard, true);
  assert.equal(bandFor(res).id, 'mixed');
  assert.deepEqual(zonesFor(res), [{ band: 'mixed', to: 0.5343 }, { band: 'ai', to: 1 }]);
});

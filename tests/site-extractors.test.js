import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyPageUrl,
  grabPodcastTranscriptInTab,
  grabSocialPostInTab,
  grabVideoCaptionsInTab,
  parseVttOrSrt,
} from '../src/lib/site-extractors.js';
import {
  extractTimedTranscriptFromResult,
  findTimestampForSentence,
  formatTimedTranscript,
  formatTimestamp,
  grabYouTubeTranscriptInTab,
  seekVideoInTab,
  stripStageCues,
} from '../src/lib/youtube.js';

test('classifyPageUrl strictly matches supported host + path routes and returns null for everything else', () => {
  assert.deepEqual(classifyPageUrl('https://www.youtube.com/watch?v=w2VIOjVAOf8'), { kind: 'youtube', platform: 'youtube' });
  assert.deepEqual(classifyPageUrl('https://vimeo.com/123456789'), { kind: 'video', platform: 'vimeo' });
  assert.deepEqual(classifyPageUrl('https://player.vimeo.com/video/987654'), { kind: 'video', platform: 'vimeo' });
  assert.deepEqual(classifyPageUrl('https://www.ted.com/talks/some_talk_slug'), { kind: 'video', platform: 'ted' });
  assert.deepEqual(classifyPageUrl('https://www.loom.com/share/abc123def'), { kind: 'video', platform: 'loom' });
  assert.deepEqual(classifyPageUrl('https://www.coursera.org/learn/ml/lecture/xyz/intro'), { kind: 'video', platform: 'coursera' });
  assert.deepEqual(classifyPageUrl('https://www.udemy.com/course/js/learn/lecture/12345'), { kind: 'video', platform: 'udemy' });
  assert.deepEqual(classifyPageUrl('https://www.dailymotion.com/video/x8abc12'), { kind: 'video', platform: 'dailymotion' });

  assert.deepEqual(classifyPageUrl('https://open.spotify.com/episode/4abc123'), { kind: 'podcast', platform: 'spotify' });
  assert.deepEqual(classifyPageUrl('https://podcasts.apple.com/us/podcast/my-show/id123?i=1000600'), { kind: 'podcast', platform: 'apple_podcasts' });

  assert.deepEqual(classifyPageUrl('https://x.com/drazen/status/1234567890'), { kind: 'social', platform: 'x' });
  assert.deepEqual(classifyPageUrl('https://twitter.com/user/status/999'), { kind: 'social', platform: 'x' });
  assert.deepEqual(classifyPageUrl('https://www.reddit.com/r/programming/comments/abc123/post_title/'), { kind: 'social', platform: 'reddit' });
  assert.deepEqual(classifyPageUrl('https://www.linkedin.com/posts/someone_topic-activity-12345'), { kind: 'social', platform: 'linkedin' });
  assert.deepEqual(classifyPageUrl('https://www.linkedin.com/pulse/some-article-author'), { kind: 'social', platform: 'linkedin' });

  // Negative cases: feeds, homepages, unrelated sites, non-episode podcast pages MUST stay null
  for (const url of [
    'https://www.youtube.com/',
    'https://vimeo.com/categories',
    'https://www.ted.com/talks',
    'https://www.loom.com/',
    'https://open.spotify.com/show/123',
    'https://podcasts.apple.com/us/podcast/my-show/id123',
    'https://x.com/home',
    'https://www.reddit.com/r/programming/',
    'https://www.linkedin.com/feed/',
    'https://www.index.hr/vijesti/clanak/12345.aspx',
    'https://en.wikipedia.org/wiki/Artificial_intelligence',
    'chrome://extensions',
  ]) {
    assert.equal(classifyPageUrl(url), null, url);
  }
});

test('parseVttOrSrt handles WebVTT, SRT, NOTE/STYLE blocks, inline tags, and runs in linear time', () => {
  const vtt = [
    'WEBVTT',
    '',
    'NOTE this is a comment',
    'spanning two lines',
    '',
    'STYLE',
    '::cue { color: white; }',
    '',
    '00:01.500 --> 00:03.000',
    '<c.cyan>Hello</c> &amp; welcome.',
    '',
    '01:02:03.250 --> 01:02:05.000 align:start',
    'Second <b>line</b> here.',
  ].join('\n');

  const vttCues = parseVttOrSrt(vtt);
  assert.equal(vttCues.length, 2);
  assert.equal(vttCues[0].startSec, 1.5);
  assert.equal(vttCues[0].text, 'Hello & welcome.');
  assert.equal(vttCues[1].startSec, 3723.25);
  assert.equal(vttCues[1].text, 'Second line here.');

  const srt = [
    '1',
    '00:00:10,500 --> 00:00:12,000',
    'First SRT cue.',
    '',
    '2',
    '00:00:12,500 --> 00:00:15,000',
    'Second SRT cue.',
  ].join('\n');

  const srtCues = parseVttOrSrt(srt);
  assert.equal(srtCues.length, 2);
  assert.equal(srtCues[0].startSec, 10.5);
  assert.equal(srtCues[1].startSec, 12.5);

  // Linear-time check on 10,000 lines
  const big = Array.from({ length: 2500 }, (_, i) => `${i + 1}\n00:01:02,000 --> 00:01:03,000\nLine number ${i}\n`).join('\n');
  const t0 = performance.now();
  const parsed = parseVttOrSrt(big);
  const elapsed = performance.now() - t0;
  assert.equal(parsed.length, 2500);
  assert.ok(elapsed < 100, `parseVttOrSrt took too long: ${elapsed.toFixed(1)}ms`);
});

test('stripStageCues strips known cues and stays linear on adversarial inputs', () => {
  assert.equal(stripStageCues('[Music] Hello (Applause) ♪la la♪ [keep this note]').replace(/\s+/g, ' ').trim(), 'Hello [keep this note]');

  const adversarial = `${'['.repeat(5000)}music${'('.repeat(5000)}applause${'♪'.repeat(2000)}end`;
  const t0 = performance.now();
  const out = stripStageCues(adversarial);
  const elapsed = performance.now() - t0;
  assert.ok(out.endsWith('end'));
  assert.ok(elapsed < 50, `stripStageCues took too long: ${elapsed.toFixed(1)}ms`);
});

test('formatTimedTranscript, findTimestampForSentence, and formatTimestamp map sentences to exact video times', () => {
  const timed = formatTimedTranscript([
    { startSec: 0, text: '[Music] Welcome to this video about writing.' },
    { startSec: 65, text: 'Here is the suspicious AI sentence that stands out clearly.' },
    { startSec: 3661, text: 'Thanks for watching until the end.' },
  ]);

  assert.equal(findTimestampForSentence(timed.text, 'Here is the suspicious AI sentence that stands out clearly.', timed.cues), 65);
  assert.equal(findTimestampForSentence(timed.text, 'Thanks for watching until the end.', timed.cues), 3661);
  assert.equal(findTimestampForSentence(timed.text, 'Sentence not in transcript.', timed.cues), null);

  assert.equal(formatTimestamp(0), '00:00');
  assert.equal(formatTimestamp(65), '01:05');
  assert.equal(formatTimestamp(3661), '1:01:01');

  const viaVtt = extractTimedTranscriptFromResult(
    { ok: true, format: 'vtt', rawPayload: 'WEBVTT\n\n00:12.000 --> 00:15.000\nHello from Vimeo.' },
    parseVttOrSrt,
  );
  assert.equal(viaVtt.text, 'Hello from Vimeo.');
  assert.equal(viaVtt.cues[0].startSec, 12);
});

test('formatTimedTranscript auto-paragraphs at sentence boundaries and long pauses while keeping exact offsets', () => {
  const words45 = Array.from({ length: 45 }, (_, i) => `word${i}`).join(' ');
  const words50 = Array.from({ length: 50 }, (_, i) => `next${i}`).join(' ');
  const timed = formatTimedTranscript([
    { startSec: 0, text: `${words45}.` },
    { startSec: 1.0, text: `${words50}.` },
    { startSec: 2.0, text: 'Second paragraph starts right here.' },
    { startSec: 3.0, text: `${words45} without ending punctuation` },
    { startSec: 8.5, text: 'Third paragraph after a long pause.' },
  ]);

  const paras = timed.text.split('\n\n');
  assert.equal(paras.length, 3);
  assert.equal(findTimestampForSentence(timed.text, 'Second paragraph starts right here.', timed.cues), 2.0);
  assert.equal(findTimestampForSentence(timed.text, 'Third paragraph after a long pause.', timed.cues), 8.5);
});

test('all injected *InTab functions are self-contained and compile cleanly when serialized', () => {
  for (const fn of [
    grabYouTubeTranscriptInTab,
    seekVideoInTab,
    grabVideoCaptionsInTab,
    grabPodcastTranscriptInTab,
    grabSocialPostInTab,
  ]) {
    const reconstructed = new Function(`return (${fn.toString()});`)();
    assert.equal(typeof reconstructed, 'function', `${fn.name} must serialize cleanly`);
  }
});

test('grabSocialPostInTab(x) unrolls consecutive OP thread posts and stops at another author reply', () => {
  const serialized = grabSocialPostInTab.toString();
  const reconstructed = new Function(`return (${serialized});`)();

  const makeArticle = (handle, text) => ({
    querySelector(sel) {
      if (sel === '[data-testid="User-Name"]') {
        return {
          querySelectorAll() {
            return [{ getAttribute: () => `/${handle}` }];
          },
        };
      }
      if (sel.includes('tweetText')) {
        return { innerText: text, textContent: text };
      }
      return null;
    },
  });

  const prevLocation = globalThis.location;
  const prevDocument = globalThis.document;
  try {
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: new URL('https://x.com/drazen/status/123456'),
    });
    globalThis.document = {
      querySelectorAll(sel) {
        if (sel === 'article[data-testid="tweet"]') {
          return [
            makeArticle('drazen', 'First post in my thread.'),
            makeArticle('drazen', 'Second post in my thread. Show more'),
            makeArticle('otheruser', 'A reply from someone else.'),
            makeArticle('drazen', 'Later reply after break.'),
          ];
        }
        return [];
      },
    };

    const res = reconstructed('x');
    assert.equal(res.ok, true);
    assert.equal(res.itemCount, 2);
    assert.equal(res.text, 'First post in my thread.\n\nSecond post in my thread.');
  } finally {
    if (prevLocation === undefined) delete globalThis.location;
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLocation });
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

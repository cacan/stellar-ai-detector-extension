import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeHtmlEntities,
  extractTranscriptFromResult,
  extractYouTubeVideoId,
  formatTranscriptText,
  grabYouTubeTranscriptInTab,
  isYouTubeVideoUrl,
  parseInnertubeTranscript,
  parseJson3Transcript,
  parseXmlTranscript,
  selectCaptionTrack,
  truncateTranscript,
} from '../src/lib/youtube.js';

test('extractYouTubeVideoId and isYouTubeVideoUrl match supported YouTube video URLs only', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=w2VIOjVAOf8'), 'w2VIOjVAOf8');
  assert.equal(extractYouTubeVideoId('https://youtube.com/watch?v=abc123&t=45s'), 'abc123');
  assert.equal(extractYouTubeVideoId('https://m.youtube.com/watch?feature=share&v=xyz789'), 'xyz789');
  assert.equal(extractYouTubeVideoId('https://music.youtube.com/watch?v=mus001'), 'mus001');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/shrt99'), 'shrt99');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/live42?si=test'), 'live42');

  assert.equal(isYouTubeVideoUrl('https://www.youtube.com/watch?v=w2VIOjVAOf8'), true);
  assert.equal(isYouTubeVideoUrl('https://www.youtube.com/'), false);
  assert.equal(isYouTubeVideoUrl('https://www.youtube.com/@channel'), false);
  assert.equal(isYouTubeVideoUrl('https://www.youtube.com/watch'), false);
  assert.equal(isYouTubeVideoUrl('https://studio.youtube.com/video/abc/edit'), false);
  assert.equal(isYouTubeVideoUrl('https://example.com/watch?v=w2VIOjVAOf8'), false);
  assert.equal(isYouTubeVideoUrl('chrome://extensions'), false);
  assert.equal(isYouTubeVideoUrl(''), false);
});

test('selectCaptionTrack follows active vssId, active language, manual EN/HR, then ASR priority', () => {
  const tracks = [
    { languageCode: 'de', vssId: 'a.de', kind: 'asr' },
    { languageCode: 'en', vssId: 'a.en', kind: 'asr' },
    { languageCode: 'fr', vssId: '.fr' },
    { languageCode: 'hr', vssId: '.hr' },
    { languageCode: 'en', vssId: '.en' },
  ];

  // Active vssId wins
  assert.equal(selectCaptionTrack(tracks, { vssId: 'a.de', languageCode: 'de' }).vssId, 'a.de');
  // Active languageCode prefers manual over ASR when kind omitted
  assert.equal(selectCaptionTrack(tracks, { languageCode: 'en' }).vssId, '.en');
  // Active languageCode with kind matches ASR when specified
  assert.equal(selectCaptionTrack(tracks, { languageCode: 'en', kind: 'asr' }).vssId, 'a.en');
  // Without active track, prefers manual EN/HR
  assert.equal(selectCaptionTrack(tracks).vssId, '.hr');
  // Without EN/HR manual, picks any manual
  assert.equal(selectCaptionTrack([tracks[0], tracks[1], tracks[2]]).vssId, '.fr');
  // Without any manual, picks EN/HR ASR over other ASR
  assert.equal(selectCaptionTrack([tracks[0], tracks[1]]).vssId, 'a.en');
  // Only other ASR left
  assert.equal(selectCaptionTrack([tracks[0]]).vssId, 'a.de');
  // Empty list
  assert.equal(selectCaptionTrack([]), null);
});

test('decodeHtmlEntities and transcript parsers extract clean segments from json3, xml, and innertube', () => {
  assert.equal(decodeHtmlEntities('Tom &amp; Jerry&#39;s &quot;show&quot; &#x21; &#65;'), 'Tom & Jerry\'s "show" ! A');

  const json3 = {
    events: [
      { tStartMs: 0, segs: [{ utf8: 'Hello ' }, { utf8: 'world.' }] },
      { tStartMs: 1000 },
      { tStartMs: 2000, segs: [{ utf8: '\n' }] },
      { tStartMs: 3000, segs: [{ utf8: 'Second line.' }] },
    ],
  };
  assert.deepEqual(parseJson3Transcript(json3), ['Hello world.', 'Second line.']);

  const xml = '<transcript><text start="0" dur="2">First &amp; foremost</text><text start="2" dur="2">don&#39;t stop</text></transcript>';
  assert.deepEqual(parseXmlTranscript(xml), ['First & foremost', "don't stop"]);

  const srv3 = '<timedtext><body><p t="0" d="1"><s>One</s> <s>two</s></p><p t="1" d="1">three</p></body></timedtext>';
  assert.deepEqual(parseXmlTranscript(srv3), ['One two', 'three']);

  const innertube = {
    actions: [
      {
        updateEngagementPanelAction: {
          content: {
            transcriptRenderer: {
              content: {
                transcriptSearchPanelRenderer: {
                  body: {
                    transcriptSegmentListRenderer: {
                      initialSegments: [
                        { transcriptSegmentRenderer: { snippet: { runs: [{ text: 'Alpha' }, { text: ' beta' }] } } },
                        { transcriptSegmentRenderer: { snippet: { runs: [{ text: 'Gamma' }] } } },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    ],
  };
  assert.deepEqual(parseInnertubeTranscript(innertube), ['Alpha beta', 'Gamma']);
});

test('formatTranscriptText removes stage cues and joins lines into clean prose', () => {
  const out = formatTranscriptText([
    '[Music]',
    'Welcome back\nto the channel.',
    '(Applause)',
    '♪ intro tune ♪',
    'Today we talk about AI narration.',
    '[Laughter]',
  ]);
  assert.equal(out, 'Welcome back to the channel. Today we talk about AI narration.');
});

test('truncateTranscript keeps short text intact and trims long text on sentence or word boundaries', () => {
  const short = truncateTranscript('Short sentence.', 100);
  assert.equal(short.truncated, false);
  assert.equal(short.text, 'Short sentence.');

  const sentenceLong = `${'Word '.repeat(18)}end. ${'More '.repeat(10)}`;
  const cutSentence = truncateTranscript(sentenceLong, 105);
  assert.equal(cutSentence.truncated, true);
  assert.ok(cutSentence.text.endsWith('end.'));
  assert.ok(cutSentence.text.length <= 105);

  const noPunct = 'alpha '.repeat(30).trim();
  const cutWord = truncateTranscript(noPunct, 100);
  assert.equal(cutWord.truncated, true);
  assert.ok(cutWord.text.length <= 100);
  assert.ok(!cutWord.text.endsWith('alph'));
});

test('extractTranscriptFromResult dispatches across supported formats', () => {
  assert.equal(
    extractTranscriptFromResult({
      ok: true,
      format: 'segments',
      segments: ['[Music]', 'Hello', 'from YouTube.'],
    }),
    'Hello from YouTube.',
  );
  assert.equal(extractTranscriptFromResult({ ok: false, errorCode: 'no_captions' }), '');
});

test('grabYouTubeTranscriptInTab is self-contained and works via json3 with mocked globals', async () => {
  // Ensure the serialized function compiles without referencing module-scope identifiers.
  const serialized = grabYouTubeTranscriptInTab.toString();
  const reconstructed = new Function(`return (${serialized});`)();
  assert.equal(typeof reconstructed, 'function');

  const prevLocation = globalThis.location;
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;

  try {
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: new URL('https://www.youtube.com/watch?v=w2VIOjVAOf8'),
    });
    globalThis.window = { ytInitialData: null };
    globalThis.document = {
      title: 'Test Video - YouTube',
      querySelector(sel) {
        if (sel === '#movie_player') {
          return {
            getPlayerResponse() {
              return {
                videoDetails: { videoId: 'w2VIOjVAOf8', title: 'Test Video' },
                captions: {
                  playerCaptionsTracklistRenderer: {
                    captionTracks: [
                      {
                        languageCode: 'en',
                        vssId: '.en',
                        baseUrl: 'https://www.youtube.com/api/timedtext?v=w2VIOjVAOf8&lang=en',
                      },
                    ],
                  },
                },
              };
            },
            getOption() {
              return null;
            },
          };
        }
        return null;
      },
      querySelectorAll() {
        return [];
      },
    };
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes('fmt=json3'));
      return new Response(
        JSON.stringify({ events: [{ segs: [{ utf8: 'This is a narration test.' }] }] }),
        { status: 200 },
      );
    };

    const res = await reconstructed();
    assert.equal(res.ok, true);
    assert.equal(res.videoId, 'w2VIOjVAOf8');
    assert.equal(res.lang, 'en');
    assert.equal(res.isAuto, false);
    assert.equal(res.format, 'json3');
    assert.equal(extractTranscriptFromResult(res), 'This is a narration test.');
  } finally {
    if (prevLocation === undefined) delete globalThis.location;
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLocation });
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
  }
});

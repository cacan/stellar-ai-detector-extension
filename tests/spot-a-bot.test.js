import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySpotABotUrl,
  cleanCommentText,
  expandThreadStepInTab,
  grabCommentsInTab,
  groupCommentsByAuthor,
  highlightAuthorCommentsInTab,
  rankScoredAuthors,
  spotABotPageKey,
  startPostPickerInTab,
} from '../src/lib/spot-a-bot.js';

function makeWords(n, prefix = 'word') {
  return Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');
}

function makeMockNode({
  tag = 'div',
  attrs = {},
  classes = [],
  text = '',
  children = [],
  matchesFn = null,
} = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const classSet = new Set(classes);
  let parent = null;

  const node = {
    tagName: tag.toUpperCase(),
    style: {},
    classList: {
      contains: (c) => classSet.has(c),
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
    },
    children,
    get parentNode() {
      return parent;
    },
    hasAttribute: (k) => attrMap.has(k),
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    removeAttribute: (k) => attrMap.delete(k),
    remove: () => {
      if (parent) {
        const idx = parent.children.indexOf(node);
        if (idx >= 0) parent.children.splice(idx, 1);
        parent = null;
      }
    },
    get innerText() {
      if (children.length === 0) return text;
      return `${text}${children.map((c) => c.innerText).join(' ')}`.trim();
    },
    get textContent() {
      return node.innerText;
    },
    matches(sel) {
      if (matchesFn) return matchesFn(sel, node);
      if (sel === 'shreddit-comment') return tag === 'shreddit-comment';
      if (sel === '.comment-holder') return classSet.has('comment-holder');
      if (sel === '.comment-content') return classSet.has('comment-content');
      if (sel === '.comment-read-more') return classSet.has('comment-read-more');
      if (sel === 'blockquote') return tag === 'blockquote';
      if (sel === 'a.profile-name') return tag === 'a' && classSet.has('profile-name');
      if (sel === 'a.author') return tag === 'a' && classSet.has('author');
      if (sel === '[slot="comment"]') return attrMap.get('slot') === 'comment';
      if (sel === '.commentarea .thing.comment') return classSet.has('comment');
      if (sel === '[data-stellar-sab-author]') return attrMap.has('data-stellar-sab-author');
      if (sel === '[data-stellar-sab-hl="1"]') return attrMap.get('data-stellar-sab-hl') === '1';
      return false;
    },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (ch.matches && ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) {
      if (sel === ':scope > .entry > .tagline a.author') {
        return node.querySelectorAll('a.author')[0] || null;
      }
      if (sel === ':scope > .entry > .usertext .usertext-body .md') {
        return node.querySelectorAll('.md')[0] || null;
      }
      return node.querySelectorAll(sel)[0] || null;
    },
    cloneNode(deep = true) {
      const clonedChildren = deep ? children.map((c) => c.cloneNode(true)) : [];
      return makeMockNode({
        tag,
        attrs: Object.fromEntries(attrMap.entries()),
        classes: Array.from(classSet),
        text,
        children: clonedChildren,
        matchesFn,
      });
    },
    scrollIntoViewCalled: false,
    scrollIntoView() {
      node.scrollIntoViewCalled = true;
    },
  };

  for (const ch of children) ch._setParent(node);
  node._setParent = (p) => { parent = p; };
  return node;
}

test('classifySpotABotUrl matches Reddit threads and Index.hr articles only', () => {
  assert.deepEqual(
    classifySpotABotUrl('https://www.reddit.com/r/croatia/comments/abc123/neka_rasprava/'),
    { platform: 'reddit', label: 'Reddit' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://old.reddit.com/r/programming/comments/xyz789/title/'),
    { platform: 'reddit', label: 'Reddit' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.index.hr/vijesti/clanak/uhicen-gradonacelnik/2871569.aspx'),
    { platform: 'index_hr', label: 'Index.hr' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://m.index.hr/sport/clanak/utakmica/123456.aspx'),
    { platform: 'index_hr', label: 'Index.hr' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.index.hr/clanak.aspx?id=2871569'),
    { platform: 'index_hr', label: 'Index.hr' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://news.ycombinator.com/item?id=51002442'),
    { platform: 'hackernews', label: 'Hacker News' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.linkedin.com/posts/someone_topic-activity-12345'),
    { platform: 'linkedin', label: 'LinkedIn' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.linkedin.com/feed/update/urn:li:activity:12345/'),
    { platform: 'linkedin', label: 'LinkedIn' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.linkedin.com/pulse/some-article-author'),
    { platform: 'linkedin', label: 'LinkedIn' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.linkedin.com/feed/'),
    { platform: 'linkedin', label: 'LinkedIn' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.linkedin.com/in/someone/recent-activity/all/'),
    { platform: 'linkedin', label: 'LinkedIn' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.facebook.com/'),
    { platform: 'facebook', label: 'Facebook' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.facebook.com/groups/tech/posts/12345/'),
    { platform: 'facebook', label: 'Facebook' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.facebook.com/permalink.php?story_fbid=1&id=2'),
    { platform: 'facebook', label: 'Facebook' },
  );

  for (const url of [
    'https://www.reddit.com/r/croatia/',
    'https://www.index.hr/vijesti',
    'https://www.index.hr/',
    'https://news.ycombinator.com/',
    'https://news.ycombinator.com/news',
    'https://news.ycombinator.com/item',
    'https://www.linkedin.com/in/someone/',
    'https://www.facebook.com/messages/t/123',
    'https://example.com/clanak/123',
    'chrome://extensions',
    null,
    '',
  ]) {
    assert.equal(classifySpotABotUrl(url), null, String(url));
  }
});

test('cleanCommentText strips URLs and Index.hr read-more noise', () => {
  const cleaned = cleanCommentText('Pogledaj https://example.com/test za vise.\n\nPročitajte cijeli komentar');
  assert.equal(cleaned, 'Pogledaj za vise.');
});

test('groupCommentsByAuthor groups, deduplicates, filters bots/deleted, keeps Novi korisnik distinct, and splits by 100 words', () => {
  const longA = makeWords(60, 'alpha');
  const longB = makeWords(55, 'beta');
  const shortText = makeWords(20, 'short');

  const res = groupCommentsByAuthor([
    { authorKey: 'alice', authorName: 'Alice', text: longA },
    { authorKey: 'alice', authorName: 'Alice', text: longA }, // duplicate
    { authorKey: 'alice', authorName: 'Alice', text: longB },
    { authorKey: 'automoderator', authorName: 'AutoModerator', text: makeWords(150, 'mod') },
    { authorKey: '[deleted]', authorName: '[deleted]', text: makeWords(150, 'del') },
    { authorKey: 'bob', authorName: 'Bob', text: '[deleted]' },
    { authorKey: 'idx:111', authorName: 'Novi korisnik', text: shortText },
    { authorKey: 'idx:222', authorName: 'Novi korisnik', text: makeWords(120, 'novi') },
  ]);

  assert.equal(res.totalAuthors, 3);
  assert.equal(res.totalComments, 4);
  assert.equal(res.eligible.length, 2);
  assert.equal(res.tooShort.length, 1);

  assert.equal(res.eligible[0].authorKey, 'alice');
  assert.equal(res.eligible[0].commentCount, 2);
  assert.equal(res.eligible[0].wordCount, 115);
  assert.equal(res.eligible[0].text, `${longA}\n\n${longB}`);
  assert.equal(res.eligible[1].authorKey, 'idx:222');
  assert.equal(res.eligible[1].wordCount, 120);
  assert.equal(res.tooShort[0].authorKey, 'idx:111');
});

test('rankScoredAuthors sorts descending by score and preserves server band', () => {
  const ranked = rankScoredAuthors([
    {
      authorKey: 'human',
      authorName: 'Human',
      wordCount: 150,
      result: { score: 0.12, tooShort: false, serverBand: { id: 'likely_human', band: 'human' } },
    },
    {
      authorKey: 'ai',
      authorName: 'BotLike',
      wordCount: 110,
      result: { score: 0.91, tooShort: false, serverBand: { id: 'likely_ai', band: 'ai' } },
    },
    {
      authorKey: 'unsure',
      authorName: 'Maybe',
      wordCount: 130,
      result: { score: 0.55, tooShort: false, serverBand: { id: 'unsure', band: 'mixed' } },
    },
  ]);

  assert.deepEqual(
    ranked.map((r) => [r.rank, r.authorKey, r.band.id]),
    [
      [1, 'ai', 'ai'],
      [2, 'unsure', 'mixed'],
      [3, 'human', 'human'],
    ],
  );
});

test('grabCommentsInTab and highlightAuthorCommentsInTab are self-contained and compile cleanly', () => {
  assert.doesNotThrow(() => new Function(`return (${grabCommentsInTab.toString()});`));
  assert.doesNotThrow(() => new Function(`return (${highlightAuthorCommentsInTab.toString()});`));
  assert.doesNotThrow(() => new Function(`return (${startPostPickerInTab.toString()});`));
});

test('grabCommentsInTab extracts Reddit shreddit-comment without blockquotes and Index.hr without absorbing nested replies', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    // 1. New Reddit mock (nested shreddit-comment + blockquote)
    const replyBody = makeMockNode({ attrs: { slot: 'comment' }, text: 'Reply comment text from bob.' });
    const replyComment = makeMockNode({ tag: 'shreddit-comment', attrs: { author: 'Bob' }, children: [replyBody] });
    const rootQuote = makeMockNode({ tag: 'blockquote', text: 'Quoted text that must be stripped.' });
    const rootBody = makeMockNode({ attrs: { slot: 'comment' }, text: 'Root text from alice.', children: [rootQuote] });
    const modBody = makeMockNode({ attrs: { slot: 'comment' }, text: 'I am a bot.' });
    const modComment = makeMockNode({ tag: 'shreddit-comment', attrs: { author: 'AutoModerator' }, children: [modBody] });
    const rootComment = makeMockNode({
      tag: 'shreddit-comment',
      attrs: { author: 'Alice' },
      children: [rootBody, replyComment],
    });
    const redditDoc = makeMockNode({ tag: 'div', children: [rootComment, modComment] });

    globalThis.document = redditDoc;
    globalThis.location = { href: 'https://www.reddit.com/r/croatia/comments/abc/test/' };

    const redditRes = grabCommentsInTab('reddit');
    assert.equal(redditRes.ok, true);
    assert.equal(redditRes.comments.length, 2);
    assert.equal(redditRes.comments[0].authorKey, 'alice');
    assert.equal(redditRes.comments[0].text, 'Root text from alice.');
    assert.equal(redditRes.comments[1].authorKey, 'bob');
    assert.equal(redditRes.comments[1].text, 'Reply comment text from bob.');

    // 2. Index.hr mock (root + nested reply + removed comment + read-more chrome)
    const idxReplyAuthor = makeMockNode({ tag: 'a', classes: ['profile-name'], attrs: { href: '/profil/p2' }, text: 'Novi korisnik' });
    const idxReplyContent = makeMockNode({ classes: ['comment-content'], text: 'Odgovor drugog korisnika.' });
    const idxReplyHolder = makeMockNode({ classes: ['comment-holder'], children: [idxReplyAuthor, idxReplyContent] });

    const idxRootAuthor = makeMockNode({ tag: 'a', classes: ['profile-name'], attrs: { href: '/profil/p1' }, text: 'Marko' });
    const idxReadMore = makeMockNode({ classes: ['comment-read-more'], text: 'Pročitajte cijeli komentar' });
    const idxRootContent = makeMockNode({ classes: ['comment-content'], text: 'Glavni komentar.', children: [idxReadMore] });
    const idxRootHolder = makeMockNode({
      classes: ['comment-holder', 'comment-root'],
      children: [idxRootAuthor, idxRootContent, idxReplyHolder],
    });

    const idxRemovedAuthor = makeMockNode({ tag: 'a', classes: ['profile-name'], attrs: { href: '/profil/p3' }, text: 'Obrisan' });
    const idxRemovedContent = makeMockNode({ classes: ['comment-content', 'removed'], text: 'Komentar je obrisan.' });
    const idxRemovedHolder = makeMockNode({ classes: ['comment-holder'], children: [idxRemovedAuthor, idxRemovedContent] });

    const idxContainer = makeMockNode({
      attrs: { id: 'comments-entry' },
      children: [idxRootHolder, idxRemovedHolder],
      matchesFn: (sel, n) => {
        if (sel === '#comments-entry') return n.getAttribute('id') === 'comments-entry';
        return false;
      },
    });
    const idxDoc = {
      querySelector: (sel) => (sel === '#comments-entry' ? idxContainer : null),
      querySelectorAll: (sel) => idxContainer.querySelectorAll(sel),
    };

    globalThis.document = idxDoc;
    globalThis.location = { href: 'https://www.index.hr/vijesti/clanak/test/123.aspx' };

    const idxRes = grabCommentsInTab('index_hr');
    assert.equal(idxRes.ok, true);
    assert.equal(idxRes.comments.length, 2);
    assert.equal(idxRes.comments[0].authorKey, 'idx:p1');
    assert.equal(idxRes.comments[0].text, 'Glavni komentar.');
    assert.equal(idxRes.comments[1].authorKey, 'idx:p2');
    assert.equal(idxRes.comments[1].authorName, 'Novi korisnik');
    assert.equal(idxRes.comments[1].text, 'Odgovor drugog korisnika.');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts Hacker News comments and strips quote lines', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const hnMatch = (sel, n) => {
      if (sel === 'tr.athing.comtr') return n.tagName === 'TR' && n.classList.contains('comtr');
      if (sel === '.comhead a.hnuser') return n.tagName === 'A' && n.classList.contains('hnuser');
      if (sel === '.comhead a[href^="user?id="]') return n.tagName === 'A' && String(n.getAttribute('href') || '').startsWith('user?id=');
      if (sel === '.comment .commtext') return n.classList.contains('commtext');
      if (sel === 'td.default') return n.tagName === 'TD' && n.classList.contains('default');
      if (sel === '.reply') return n.classList.contains('reply');
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '.comment-tree') return n.classList.contains('comment-tree');
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const author1 = makeMockNode({ tag: 'a', attrs: { href: 'user?id=landr0id' }, text: 'landr0id', matchesFn: hnMatch });
    const comm1 = makeMockNode({
      classes: ['commtext'],
      text: '> Quoted line\nReal Hacker News comment text.',
      matchesFn: hnMatch,
    });
    const td1 = makeMockNode({ tag: 'td', classes: ['default'], children: [author1, comm1], matchesFn: hnMatch });
    const row1 = makeMockNode({ tag: 'tr', classes: ['athing', 'comtr'], children: [td1], matchesFn: hnMatch });

    const authorDead = makeMockNode({ tag: 'a', attrs: { href: 'user?id=ghost' }, text: 'ghost', matchesFn: hnMatch });
    const commDead = makeMockNode({ classes: ['commtext'], text: '[dead]', matchesFn: hnMatch });
    const tdDead = makeMockNode({ tag: 'td', classes: ['default'], children: [authorDead, commDead], matchesFn: hnMatch });
    const rowDead = makeMockNode({ tag: 'tr', classes: ['athing', 'comtr'], children: [tdDead], matchesFn: hnMatch });

    const rowEmpty = makeMockNode({ tag: 'tr', classes: ['athing', 'comtr'], children: [], matchesFn: hnMatch });

    const root = makeMockNode({ classes: ['comment-tree'], children: [row1, rowDead, rowEmpty], matchesFn: hnMatch });
    globalThis.document = root;
    globalThis.location = { href: 'https://news.ycombinator.com/item?id=51002442' };

    const res = grabCommentsInTab('hackernews');
    assert.equal(res.ok, true);
    assert.equal(res.totalRawComments, 3);
    assert.equal(res.comments.length, 1);
    assert.equal(res.comments[0].authorKey, 'hn:landr0id');
    assert.equal(res.comments[0].authorName, 'landr0id');
    assert.equal(res.comments[0].text, 'Real Hacker News comment text.');
    assert.equal(td1.getAttribute('data-stellar-sab-author'), 'hn:landr0id');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts LinkedIn comments with nested reply isolation and slug keys', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const itemSel = 'article.comments-comment-entity, article.comments-comment-item, div.comments-comment-entity, div.comments-comment-item, [data-id^="urn:li:comment:"], .comment.comment-with-action';
    const liMatch = (sel, n) => {
      if (sel === itemSel) return n.tagName === 'ARTICLE' && (n.classList.contains('comments-comment-entity') || n.classList.contains('comments-comment-item'));
      if (sel === '.comments-comment-meta__description-title') return n.classList.contains('comments-comment-meta__description-title');
      if (sel === 'a.comments-comment-meta__description-container') return n.tagName === 'A' && n.classList.contains('comments-comment-meta__description-container');
      if (sel === '.comments-comment-item__main-content') return n.classList.contains('comments-comment-item__main-content');
      if (sel === '.comments-comment-item__see-more-button') return n.classList.contains('comments-comment-item__see-more-button');
      if (sel === 'button') return n.tagName === 'BUTTON';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '.comments-comments-list, .social-details-social-activity') return n.classList.contains('comments-comments-list');
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const replyName = makeMockNode({ classes: ['comments-comment-meta__description-title'], text: 'Bob Reply • 2nd', matchesFn: liMatch });
    const replyLink = makeMockNode({ tag: 'a', classes: ['comments-comment-meta__description-container'], attrs: { href: 'https://www.linkedin.com/in/bob-reply/' }, matchesFn: liMatch });
    const replyBody = makeMockNode({ classes: ['comments-comment-item__main-content'], text: 'Reply on LinkedIn.', matchesFn: liMatch });
    const replyArticle = makeMockNode({ tag: 'article', classes: ['comments-comment-item'], children: [replyName, replyLink, replyBody], matchesFn: liMatch });

    const rootName = makeMockNode({ classes: ['comments-comment-meta__description-title'], text: 'Alice Novak • 1st', matchesFn: liMatch });
    const rootLink = makeMockNode({ tag: 'a', classes: ['comments-comment-meta__description-container'], attrs: { href: 'https://www.linkedin.com/in/alice-novak/' }, matchesFn: liMatch });
    const seeMoreBtn = makeMockNode({ tag: 'button', classes: ['comments-comment-item__see-more-button'], text: '...see more', matchesFn: liMatch });
    const rootBody = makeMockNode({ classes: ['comments-comment-item__main-content'], text: 'Great insight on AI!', children: [seeMoreBtn], matchesFn: liMatch });
    const rootArticle = makeMockNode({ tag: 'article', classes: ['comments-comment-entity'], children: [rootName, rootLink, rootBody, replyArticle], matchesFn: liMatch });

    const list = makeMockNode({ classes: ['comments-comments-list'], children: [rootArticle], matchesFn: liMatch });
    globalThis.document = list;
    globalThis.location = { href: 'https://www.linkedin.com/posts/someone_topic-activity-12345' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.ok, true);
    assert.equal(res.totalRawComments, 2);
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'li:alice-novak');
    assert.equal(res.comments[0].authorName, 'Alice Novak');
    assert.equal(res.comments[0].text, 'Great insight on AI!');
    assert.equal(rootArticle.getAttribute('data-stellar-sab-author'), 'li:alice-novak');
    assert.equal(res.comments[1].authorKey, 'li:bob-reply');
    assert.equal(res.comments[1].authorName, 'Bob Reply');
    assert.equal(res.comments[1].text, 'Reply on LinkedIn.');
    assert.equal(replyArticle.getAttribute('data-stellar-sab-author'), 'li:bob-reply');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('spotABotPageKey ignores hashes and tracking query params while distinguishing thread IDs', () => {
  assert.equal(
    spotABotPageKey('https://www.index.hr/vijesti/clanak/test/2871569.aspx?index_ref=naslovnica#comments'),
    spotABotPageKey('https://www.index.hr/vijesti/clanak/test/2871569.aspx'),
  );
  assert.equal(
    spotABotPageKey('https://www.reddit.com/r/croatia/comments/abc/title/?utm_source=x#top'),
    spotABotPageKey('https://www.reddit.com/r/croatia/comments/abc/title/'),
  );
  assert.notEqual(
    spotABotPageKey('https://news.ycombinator.com/item?id=51000839'),
    spotABotPageKey('https://news.ycombinator.com/item?id=51002442'),
  );
  assert.notEqual(
    spotABotPageKey('https://www.index.hr/clanak.aspx?id=111'),
    spotABotPageKey('https://www.index.hr/clanak.aspx?id=222'),
  );
});

test('grabCommentsInTab extracts LinkedIn 2026 obfuscated React DOM inside a picked post root', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const reactMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === 'a[href*="/in/"], a[href*="/company/"]') {
        const h = String(n.getAttribute('href') || '');
        return n.tagName === 'A' && (h.includes('/in/') || h.includes('/company/'));
      }
      if (sel === '[data-testid*="expandable-text"], [dir="ltr"], p') {
        return n.tagName === 'P' || n.getAttribute('dir') === 'ltr';
      }
      if (sel === 'p') return n.tagName === 'P';
      if (sel === 'button') return n.tagName === 'BUTTON';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const opLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/avdo-halilovic/' }, text: 'Avdo Halilovic', matchesFn: reactMatch });
    const opP = makeMockNode({ tag: 'p', text: 'Na Airbnbu skoro svaki smjestaj ima 4,5 ili 5 zvjezdica. Pristojnost nije dokaz.', matchesFn: reactMatch });
    const opNoise = makeMockNode({ tag: 'p', text: 'Show translation', matchesFn: reactMatch });
    const opBlock = makeMockNode({ tag: 'div', children: [opLink, opP, opNoise], matchesFn: reactMatch });

    const cLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/stjepan-zlodi/' }, text: 'Stjepan Zlodi • 1st', matchesFn: reactMatch });
    const cP = makeMockNode({ tag: 'p', text: 'Kolega je nekada pricao kako bira knjige na Amazonu po recenzijama.', matchesFn: reactMatch });
    const cBlock = makeMockNode({ tag: 'div', children: [cLink, cP], matchesFn: reactMatch });

    const pickedPost = makeMockNode({ tag: 'div', attrs: { 'data-stellar-sab-root': '1' }, children: [opBlock, cBlock], matchesFn: reactMatch });
    const rootDoc = {
      body: pickedPost,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? pickedPost : null),
      querySelectorAll: (sel) => pickedPost.querySelectorAll(sel),
    };

    globalThis.document = rootDoc;
    globalThis.location = { href: 'https://www.linkedin.com/feed/' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.ok, true);
    assert.equal(res.hasPickedRoot, true);
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'li:avdo-halilovic');
    assert.equal(res.comments[0].text, 'Na Airbnbu skoro svaki smjestaj ima 4,5 ili 5 zvjezdica. Pristojnost nije dokaz.');
    assert.equal(res.comments[1].authorKey, 'li:stjepan-zlodi');
    assert.equal(res.comments[1].authorName, 'Stjepan Zlodi');
    assert.equal(res.comments[1].text, 'Kolega je nekada pricao kako bira knjige na Amazonu po recenzijama.');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts LinkedIn public /posts/ main post (OP) and comments (.comment.comment-with-action)', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const itemSel = 'article.comments-comment-entity, article.comments-comment-item, div.comments-comment-entity, div.comments-comment-item, [data-id^="urn:li:comment:"], .comment.comment-with-action';
    const pubMatch = (sel, n) => {
      if (sel === itemSel) return n.classList.contains('comment') && n.classList.contains('comment-with-action');
      if (sel === 'a.comment__author') return n.tagName === 'A' && n.classList.contains('comment__author');
      if (sel === '.comment__text') return n.classList.contains('comment__text');
      if (sel === '[data-test-id="main-feed-activity-card__commentary"]') return n.getAttribute('data-test-id') === 'main-feed-activity-card__commentary';
      if (sel === '[data-test-id="main-feed-activity-card__entity-lockup"] a[href*="/in/"]') {
        return n.tagName === 'A' && String(n.getAttribute('href') || '').includes('/in/') && Boolean(n.closest('[data-test-id="main-feed-activity-card__entity-lockup"]'));
      }
      if (sel === '[data-test-id="main-feed-activity-card__entity-lockup"]') {
        return n.getAttribute('data-test-id') === 'main-feed-activity-card__entity-lockup';
      }
      if (sel === 'button') return n.tagName === 'BUTTON';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '.comments-comment-item__see-more-button') return false;
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const opLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/paolo-bietolini/' }, text: 'Paolo Bietolini', matchesFn: pubMatch });
    const lockup = makeMockNode({ attrs: { 'data-test-id': 'main-feed-activity-card__entity-lockup' }, children: [opLink], matchesFn: pubMatch });
    const opBody = makeMockNode({ attrs: { 'data-test-id': 'main-feed-activity-card__commentary' }, text: 'How much of software engineering and DevOps can be automated?', matchesFn: pubMatch });

    const a1 = makeMockNode({ tag: 'a', classes: ['comment__author'], attrs: { href: 'https://www.linkedin.com/in/commenter-one/' }, text: 'Commenter One', matchesFn: pubMatch });
    const t1 = makeMockNode({ classes: ['comment__text'], text: 'Great point about software engineering and DevOps.', matchesFn: pubMatch });
    const c1 = makeMockNode({ classes: ['comment', 'comment-with-action'], children: [a1, t1], matchesFn: pubMatch });
    const page = makeMockNode({ children: [lockup, opBody, c1], matchesFn: pubMatch });

    globalThis.document = page;
    globalThis.location = { href: 'https://www.linkedin.com/posts/paolobietolini_test-share-123/' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'li:paolo-bietolini');
    assert.equal(res.comments[0].authorName, 'Paolo Bietolini');
    assert.equal(res.comments[0].text, 'How much of software engineering and DevOps can be automated?');
    assert.equal(res.comments[1].authorKey, 'li:commenter-one');
    assert.equal(res.comments[1].authorName, 'Commenter One');
    assert.equal(res.comments[1].text, 'Great point about software engineering and DevOps.');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab ignores inline @mention links in LinkedIn 2026 DOM and combines author totals', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const reactMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === 'a[href*="/in/"], a[href*="/company/"]') {
        const h = String(n.getAttribute('href') || '');
        return n.tagName === 'A' && (h.includes('/in/') || h.includes('/company/'));
      }
      if (sel === '[data-testid*="expandable-text"], [dir="ltr"], p') {
        return n.tagName === 'P' || n.getAttribute('dir') === 'ltr';
      }
      if (sel === 'p, [dir="ltr"], [data-testid*="expandable-text"]') {
        return n.tagName === 'P' || n.getAttribute('dir') === 'ltr';
      }
      if (sel === 'button') return n.tagName === 'BUTTON';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const m1 = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/jacob-funnell/' }, text: 'Jacob Funnell', matchesFn: reactMatch });
    const body1 = makeMockNode({
      tag: 'div',
      attrs: { dir: 'ltr' },
      text: ' I think your last point is particularly interesting. At Dyson we used to do peer reviews, gradual releases, post-publish validation and even had a deployment freeze over the Christmas period. And yet looking back I am not sure we ever fully integrated analytics into software development.',
      children: [m1],
      matchesFn: reactMatch,
    });
    const paoloHeader1 = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/paolo-bietolini/' }, text: 'Paolo Bietolini Author', matchesFn: reactMatch });
    const reply1 = makeMockNode({ tag: 'div', children: [paoloHeader1, body1], matchesFn: reactMatch });

    const m2 = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/chiejoung-p/' }, text: 'Chiejoung P.', matchesFn: reactMatch });
    const body2 = makeMockNode({
      tag: 'div',
      attrs: { dir: 'ltr' },
      text: ' I have not cracked it either unfortunately. I am also wondering whether we are approaching this from the wrong end. How can we expect a business to appreciate the value of proactive monitoring if neither of us can tell them how much money they lost due to undetected tracking issues in the past?',
      children: [m2],
      matchesFn: reactMatch,
    });
    const paoloHeader2 = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/paolo-bietolini/' }, text: 'Paolo Bietolini Author', matchesFn: reactMatch });
    const reply2 = makeMockNode({ tag: 'div', children: [paoloHeader2, body2], matchesFn: reactMatch });

    const pickedPost = makeMockNode({ tag: 'div', attrs: { 'data-stellar-sab-root': '1' }, children: [reply1, reply2], matchesFn: reactMatch });
    globalThis.document = {
      body: pickedPost,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? pickedPost : null),
      querySelectorAll: (sel) => pickedPost.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.linkedin.com/feed/' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.comments.length, 2);
    const grouped = groupCommentsByAuthor(res.comments);
    assert.equal(grouped.eligible.length, 1);
    assert.equal(grouped.eligible[0].authorKey, 'li:paolo-bietolini');
    assert.equal(grouped.eligible[0].commentCount, 2);
    assert.ok(grouped.eligible[0].wordCount >= 100, `Expected >= 100 combined words, got ${grouped.eligible[0].wordCount}`);
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts Facebook main post, comments, and isolates nested replies', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      if (sel === 'h2 a, h3 a, h4 a, strong a, a[role="link"]') return n.tagName === 'A' && n.getAttribute('role') === 'link';
      if (sel === 'a[role="link"], a[href]') return n.tagName === 'A' && (n.getAttribute('role') === 'link' || n.getAttribute('href') !== null);
      if (sel === '[dir="auto"]') return n.getAttribute('dir') === 'auto';
      if (sel === 'blockquote' || sel === 'button') return n.tagName === sel.toUpperCase();
      return false;
    };

    const replyAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/reply.user' }, text: 'Reply User', matchesFn: fbMatch });
    const replyBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Nested reply text on Facebook.', matchesFn: fbMatch });
    const replyArticle = makeMockNode({
      attrs: { role: 'article', 'aria-label': 'Reply by Reply User 1h' },
      children: [replyAuthor, replyBody],
      matchesFn: fbMatch,
    });

    const cAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/profile.php?id=999' }, text: 'Ana Horvat', matchesFn: fbMatch });
    const cBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Top level comment on Facebook.', matchesFn: fbMatch });
    const cArticle = makeMockNode({
      attrs: { role: 'article', 'aria-label': 'Comment by Ana Horvat 2h' },
      children: [cAuthor, cBody, replyArticle],
      matchesFn: fbMatch,
    });

    const opAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/ivan.kovac' }, text: 'Ivan Kovac', matchesFn: fbMatch });
    const opMsg = makeMockNode({ attrs: { 'data-ad-preview': 'message' }, text: 'Main Facebook post body text here.', matchesFn: fbMatch });
    const postArticle = makeMockNode({
      attrs: { role: 'article', 'data-stellar-sab-root': '1' },
      children: [opAuthor, opMsg, cArticle],
      matchesFn: fbMatch,
    });

    globalThis.document = {
      body: postArticle,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? postArticle : null),
      querySelectorAll: (sel) => postArticle.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.facebook.com/groups/tech/posts/12345/' };

    const res = grabCommentsInTab('facebook');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 3);
    assert.equal(res.comments[0].authorKey, 'fb:ivan.kovac');
    assert.equal(res.comments[0].text, 'Main Facebook post body text here.');
    assert.equal(res.comments[1].authorKey, 'fb:999');
    assert.equal(res.comments[1].authorName, 'Ana Horvat');
    assert.equal(res.comments[1].text, 'Top level comment on Facebook.');
    assert.equal(res.comments[2].authorKey, 'fb:reply.user');
    assert.equal(res.comments[2].text, 'Nested reply text on Facebook.');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts LinkedIn 2026 plain span/div comments without headlines or stopping early', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const plainMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === 'a[href*="/in/"], a[href*="/company/"]') {
        const h = String(n.getAttribute('href') || '');
        return n.tagName === 'A' && (h.includes('/in/') || h.includes('/company/'));
      }
      if (sel === 'p') return n.tagName === 'P';
      if (sel === 'button') return n.tagName === 'BUTTON';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const makeComment = (slug, headerText, bodyText) => {
      const link = makeMockNode({ tag: 'a', attrs: { href: `https://www.linkedin.com/in/${slug}/` }, text: headerText, matchesFn: plainMatch });
      const body = makeMockNode({ tag: 'span', text: `\n${bodyText}`, matchesFn: plainMatch });
      const inner = makeMockNode({ tag: 'div', children: [link, body], matchesFn: plainMatch });
      return makeMockNode({ tag: 'div', children: [inner], matchesFn: plainMatch });
    };

    const c1 = makeComment('marco-giordano', 'Marco Giordano\n1st', 'True that, I have been thinking the same! Good principles and unit tests should suffice for most applications.');
    const c2 = makeComment('jacob-funnell', 'Jacob Funnell\n1st', 'I do not think businesses fully understand that analytics requires maintenance and clear skills.');
    const c3 = makeComment('chiejoung-p', 'Chiejoung P. 2nd\nAudit, Track, Automate and Grow Your Business', 'Agreed what happens after delivery is out of our hands. Most implementations are one off projects.');

    const picked = makeMockNode({ tag: 'div', attrs: { 'data-stellar-sab-root': '1' }, children: [c1, c2, c3], matchesFn: plainMatch });
    globalThis.document = {
      body: picked,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? picked : null),
      querySelectorAll: (sel) => picked.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.linkedin.com/feed/' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.comments.length, 3);
    assert.equal(res.comments[0].authorKey, 'li:marco-giordano');
    assert.ok(res.comments[0].text.includes('unit tests should suffice'));
    assert.equal(res.comments[1].authorKey, 'li:jacob-funnell');
    assert.ok(res.comments[1].text.includes('analytics requires maintenance'));
    assert.equal(res.comments[2].authorKey, 'li:chiejoung-p');
    assert.equal(res.comments[2].authorName, 'Chiejoung P.');
    assert.ok(res.comments[2].text.includes('one off projects'));
    assert.ok(!res.comments[2].text.includes('Audit, Track, Automate'));
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab runs LinkedIn Pass 2 even when Pass 0 found the OP post and strips reaction/headline noise', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const matchFn = (sel, n) => {
      if (sel === '[data-test-id="main-feed-activity-card__commentary"]') return n.getAttribute('data-test-id') === 'main-feed-activity-card__commentary';
      if (sel === '[data-test-id="main-feed-activity-card__entity-lockup"] a[href*="/in/"]') {
        return n.tagName === 'A' && String(n.getAttribute('href') || '').includes('/in/') && Boolean(n.closest('[data-test-id="main-feed-activity-card__entity-lockup"]'));
      }
      if (sel === '[data-test-id="main-feed-activity-card__entity-lockup"]') return n.getAttribute('data-test-id') === 'main-feed-activity-card__entity-lockup';
      if (sel === 'a[href*="/in/"], a[href*="/company/"]') {
        const h = String(n.getAttribute('href') || '');
        return n.tagName === 'A' && (h.includes('/in/') || h.includes('/company/'));
      }
      if (sel === '[data-testid*="expandable-text"], [dir="ltr"], p') return n.tagName === 'P';
      if (sel === 'p') return n.tagName === 'P';
      if (sel === 'button' || sel === 'blockquote') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const opLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/paolo-bietolini/' }, text: 'Paolo Bietolini', matchesFn: matchFn });
    const lockup = makeMockNode({ attrs: { 'data-test-id': 'main-feed-activity-card__entity-lockup' }, children: [opLink], matchesFn: matchFn });
    const opBody = makeMockNode({
      attrs: { 'data-test-id': 'main-feed-activity-card__commentary' },
      text: 'How much of software engineering and DevOps makes sense in web analytics?',
      matchesFn: matchFn,
    });

    const cLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/joao-lima/' }, text: 'Joao Lima\n2nd', matchesFn: matchFn });
    const cHeadline = makeMockNode({ tag: 'p', text: 'Analytics Engineer | Dados de Marketing | BigQuery', matchesFn: matchFn });
    const cProse = makeMockNode({ tag: 'p', text: 'Really like the point about testing the container when someone else ships the website.', matchesFn: matchFn });
    const cReact = makeMockNode({ tag: 'p', text: 'Balazs Vajna and 19 others reacted', matchesFn: matchFn });
    const cCounts = makeMockNode({ tag: 'p', text: '16 comments16 comments', matchesFn: matchFn });
    const cRepost = makeMockNode({ tag: 'p', text: '1 repost1 repost', matchesFn: matchFn });
    const cBlock = makeMockNode({ tag: 'div', children: [cLink, cHeadline, cProse, cReact, cCounts, cRepost], matchesFn: matchFn });

    const page = makeMockNode({ tag: 'div', children: [lockup, opBody, cBlock], matchesFn: matchFn });
    globalThis.document = {
      body: page,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? null : page.querySelector(sel)),
      querySelectorAll: (sel) => page.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.linkedin.com/posts/paolobietolini_test/' };

    const res = grabCommentsInTab('linkedin');
    const joao = res.comments.find((c) => c.authorKey === 'li:joao-lima');
    assert.ok(joao, 'Expected Pass 2 to run and capture Joao Lima even though Pass 0 found the OP post');
    assert.equal(joao.text, 'Really like the point about testing the container when someone else ships the website.');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts bsk-verified LinkedIn 2026 [data-testid="expandable-text-box"] posts and comments', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const matchFn = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[data-testid="expandable-text-box"]') return n.getAttribute('data-testid') === 'expandable-text-box';
      if (sel === '[data-testid="expandable-text-button"]') return n.getAttribute('data-testid') === 'expandable-text-button';
      if (sel === 'a[href]') return n.tagName === 'A' && n.getAttribute('href') !== null;
      if (sel === 'button' || sel === 'blockquote') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const addContains = (node) => {
      node.contains = (other) => {
        if (other === node) return true;
        return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
      };
      for (const ch of node.children || []) addContains(ch);
      return node;
    };

    const opAuthor = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/analyticsnerd/' }, text: 'Himanshu Sharma\n\n • 1st', matchesFn: matchFn });
    const moreBtn = makeMockNode({ tag: 'button', attrs: { 'data-testid': 'expandable-text-button' }, text: '... more', matchesFn: matchFn });
    const opBox = makeMockNode({
      attrs: { 'data-testid': 'expandable-text-box' },
      text: 'Always treat closed, proprietary AI services as the biggest single point of failure.',
      children: [moreBtn],
      matchesFn: matchFn,
    });
    const opCard = makeMockNode({ tag: 'div', children: [opAuthor, opBox], matchesFn: matchFn });

    const cAuthor = makeMockNode({
      tag: 'a',
      attrs: { href: 'https://www.linkedin.com/in/kelvin-obakhavbaye-4107421b4/' },
      text: 'Kelvin Obakhavbaye Premium Profile 3rd+\nKelvin Obakhavbaye • 3rd+\nFounder @ch',
      matchesFn: matchFn,
    });
    const mention = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/analyticsnerd/' }, text: 'Himanshu Sharma', matchesFn: matchFn });
    const cBox = makeMockNode({
      attrs: { 'data-testid': 'expandable-text-box' },
      text: 'I talk about this a lot in my posts. This kind of vendor lock-in is a major risk for businesses. ',
      children: [mention],
      matchesFn: matchFn,
    });
    const cWrap = makeMockNode({ tag: 'div', children: [cAuthor, cBox], matchesFn: matchFn });
    const commentList = makeMockNode({ tag: 'div', attrs: { 'data-testid': 'abc-commentList' }, children: [cWrap], matchesFn: matchFn });

    const postRoot = addContains(makeMockNode({ tag: 'div', attrs: { 'data-stellar-sab-root': '1' }, children: [opCard, commentList], matchesFn: matchFn }));

    globalThis.document = {
      body: postRoot,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? postRoot : null),
      querySelectorAll: (sel) => postRoot.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.linkedin.com/feed/' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'li:analyticsnerd');
    assert.equal(res.comments[0].authorName, 'Himanshu Sharma');
    assert.equal(res.comments[0].text, 'Always treat closed, proprietary AI services as the biggest single point of failure.');
    assert.equal(res.comments[1].authorKey, 'li:kelvin-obakhavbaye-4107421b4');
    assert.equal(res.comments[1].authorName, 'Kelvin Obakhavbaye');
    assert.ok(res.comments[1].text.includes('vendor lock-in is a major risk'));
    assert.ok(!res.comments[1].text.includes('Founder @ch'));
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab maps Facebook feed posts without [role="article"] to per-post authors, parses reply aria-label, and collapses punctuation newlines', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      if (sel === 'h2 a, h3 a, h4 a, strong a, a[role="link"]') return n.tagName === 'A' && n.getAttribute('role') === 'link';
      if (sel === 'a[role="link"], a[href]') return n.tagName === 'A' && (n.getAttribute('role') === 'link' || n.getAttribute('href') !== null);
      if (sel === '[dir="auto"]') return n.getAttribute('dir') === 'auto';
      if (sel === 'blockquote' || sel === 'button') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const addContains = (node) => {
      node.contains = (other) => {
        if (other === node) return true;
        return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
      };
      for (const ch of node.children || []) addContains(ch);
      return node;
    };

    const firstPageLink = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/wrong.first.link' }, text: 'Wrong Top Link', matchesFn: fbMatch });

    const p1Author = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/first.author' }, text: 'First Author', matchesFn: fbMatch });
    const p1Msg = makeMockNode({ attrs: { 'data-ad-preview': 'message' }, text: 'First feed post not wrapped in role article.', matchesFn: fbMatch });
    const p1Card = makeMockNode({ tag: 'div', children: [p1Author, p1Msg], matchesFn: fbMatch });

    const p2Author = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/second.author' }, text: 'Second Author', matchesFn: fbMatch });
    const p2Msg = makeMockNode({ attrs: { 'data-ad-comet-preview': 'message' }, text: 'Second feed post also without role article.', matchesFn: fbMatch });
    const p2Card = makeMockNode({ tag: 'div', children: [p2Author, p2Msg], matchesFn: fbMatch });

    const replyBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Anica Sabo ne znamo \n, to je i problem \n, da su bar rekli.', matchesFn: fbMatch });
    const replyArticle = makeMockNode({
      attrs: { role: 'article', 'aria-label': "Reply by Mila San to Anica Sabo's comment 2 hours ago" },
      children: [replyBody],
      matchesFn: fbMatch,
    });

    const feed = addContains(makeMockNode({ tag: 'div', children: [firstPageLink, p1Card, p2Card, replyArticle], matchesFn: fbMatch }));
    globalThis.document = {
      body: feed,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? null : feed.querySelector(sel)),
      querySelectorAll: (sel) => feed.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.facebook.com/' };

    const res = grabCommentsInTab('facebook');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 3);
    assert.equal(res.comments[0].authorKey, 'fb:first.author');
    assert.equal(res.comments[0].authorName, 'First Author');
    assert.equal(res.comments[1].authorKey, 'fb:second.author');
    assert.equal(res.comments[1].authorName, 'Second Author');
    assert.equal(res.comments[2].authorName, 'Mila San');
    assert.equal(res.comments[2].authorKey, 'fb-name:mila san');
    assert.equal(res.comments[2].text, 'Anica Sabo ne znamo, to je i problem, da su bar rekli.');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab extracts Reddit shreddit-post OP body, combines OP replies, and skips is-comment-deleted comments', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const redditMatch = (sel, n) => {
      if (sel === 'shreddit-post') return n.tagName === 'SHREDDIT-POST';
      if (sel === 'shreddit-comment') return n.tagName === 'SHREDDIT-COMMENT';
      if (sel === '[slot="text-body"]') return n.getAttribute('slot') === 'text-body';
      if (sel === '[id$="-post-rtjson-content"]') return String(n.getAttribute('id') || '').endsWith('-post-rtjson-content');
      if (sel === '[slot="comment"]') return n.getAttribute('slot') === 'comment';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const opBody = makeMockNode({ attrs: { slot: 'text-body' }, text: 'Main OP post explaining the issue in detail.', matchesFn: redditMatch });
    const post = makeMockNode({ tag: 'shreddit-post', attrs: { author: 'Embarrassed-Way-1350' }, children: [opBody], matchesFn: redditMatch });

    const opReplyBody = makeMockNode({ attrs: { slot: 'comment' }, text: 'Follow-up reply from the same OP.', matchesFn: redditMatch });
    const opReply = makeMockNode({ tag: 'shreddit-comment', attrs: { author: 'Embarrassed-Way-1350' }, children: [opReplyBody], matchesFn: redditMatch });

    const deletedBody = makeMockNode({ attrs: { slot: 'comment' }, text: 'Should be skipped because deleted.', matchesFn: redditMatch });
    const deletedComment = makeMockNode({
      tag: 'shreddit-comment',
      attrs: { author: 'SomeDeletedUser', 'is-comment-deleted': '' },
      children: [deletedBody],
      matchesFn: redditMatch,
    });

    const otherBody = makeMockNode({ attrs: { slot: 'comment' }, text: 'Helpful comment from another user.', matchesFn: redditMatch });
    const otherComment = makeMockNode({ tag: 'shreddit-comment', attrs: { author: 'HelperBob' }, children: [otherBody], matchesFn: redditMatch });

    const page = makeMockNode({ children: [post, opReply, deletedComment, otherComment], matchesFn: redditMatch });
    globalThis.document = page;
    globalThis.location = { href: 'https://www.reddit.com/r/AntigravityGoogle/comments/1xzy3ko/test/' };

    const res = grabCommentsInTab('reddit');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 3);
    assert.equal(res.comments[0].authorKey, 'embarrassed-way-1350');
    assert.equal(res.comments[0].text, 'Main OP post explaining the issue in detail.');
    assert.equal(res.comments[1].authorKey, 'embarrassed-way-1350');
    assert.equal(res.comments[1].text, 'Follow-up reply from the same OP.');
    assert.equal(res.comments[2].authorKey, 'helperbob');
    assert.equal(post.getAttribute('data-stellar-sab-author'), 'embarrassed-way-1350');

    const grouped = groupCommentsByAuthor(res.comments, { minWords: 1 });
    const opEntry = grouped.eligible.find((e) => e.authorKey === 'embarrassed-way-1350');
    assert.ok(opEntry, 'OP should be grouped into one entry');
    assert.equal(opEntry.commentCount, 2);
    assert.ok(opEntry.text.includes('Main OP post explaining'));
    assert.ok(opEntry.text.includes('Follow-up reply from the same OP.'));
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('grabCommentsInTab ignores LinkedIn "X likes this" social-context header and picks the real post author', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  try {
    const matchFn = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[data-testid="expandable-text-box"]') return n.getAttribute('data-testid') === 'expandable-text-box';
      if (sel === '[data-testid="expandable-text-button"]') return n.getAttribute('data-testid') === 'expandable-text-button';
      if (sel === 'a[href]') return n.tagName === 'A' && n.getAttribute('href') !== null;
      if (sel === 'button' || sel === 'blockquote') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const addContains = (node) => {
      node.contains = (other) => {
        if (other === node) return true;
        return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
      };
      for (const ch of node.children || []) addContains(ch);
      return node;
    };

    const likerLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/marco-giordano/' }, text: 'Marco Giordano', matchesFn: matchFn });
    const likesSuffix = makeMockNode({ tag: 'span', text: ' likes this', matchesFn: matchFn });
    const socialHeader = makeMockNode({ tag: 'div', children: [likerLink, likesSuffix], matchesFn: matchFn });

    const realAuthorLink = makeMockNode({ tag: 'a', attrs: { href: 'https://www.linkedin.com/in/adarsha-d/' }, text: 'Adarsha D. • 2nd', matchesFn: matchFn });
    const authorLockup = makeMockNode({ tag: 'div', children: [realAuthorLink], matchesFn: matchFn });

    const postBody = makeMockNode({
      attrs: { 'data-testid': 'expandable-text-box' },
      text: 'At galanti.digital, we have been building AI agents for our own internal use.',
      matchesFn: matchFn,
    });

    const card = makeMockNode({
      tag: 'div',
      attrs: { 'data-stellar-sab-root': '1' },
      children: [socialHeader, authorLockup, postBody],
      matchesFn: matchFn,
    });
    const body = addContains(makeMockNode({
      tag: 'body',
      children: [card],
      matchesFn: matchFn,
    }));

    globalThis.document = {
      body,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? card : null),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.linkedin.com/feed/' };

    const res = grabCommentsInTab('linkedin');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 1);
    assert.equal(res.comments[0].authorKey, 'li:adarsha-d');
    assert.equal(res.comments[0].authorName, 'Adarsha D.');
    assert.ok(res.comments[0].text.includes('At galanti.digital'));
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('expandThreadStepInTab is self-contained and handles index_hr, linkedin, reddit, and facebook safely', () => {
  // Must compile cleanly with no outer closures.
  assert.doesNotThrow(() => new Function(`return (${expandThreadStepInTab.toString()});`)());

  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  const makeClickable = (opts) => {
    const node = makeMockNode(opts);
    node.clicks = 0;
    node.click = () => { node.clicks += 1; };
    return node;
  };

  try {
    // 1. Index.hr: scrolls when 0 holders, then clicks load-more/replies/read-more safely.
    let scrolled = false;
    const emptyContainer = makeMockNode({
      attrs: { id: 'comments-entry' },
      matchesFn: (sel, n) => sel === '#comments-entry' && n.getAttribute('id') === 'comments-entry',
    });
    emptyContainer.scrollIntoView = () => { scrolled = true; };
    globalThis.document = makeMockNode({ children: [emptyContainer], matchesFn: (sel, n) => sel === '#comments-entry' && n.getAttribute('id') === 'comments-entry' });
    globalThis.location = { href: 'https://www.index.hr/vijesti/clanak/test/2871576.aspx', pathname: '/vijesti/clanak/test/2871576.aspx' };
    const rScroll = expandThreadStepInTab('index_hr');
    assert.equal(rScroll.scrolled, true);
    assert.equal(scrolled, true);
    assert.equal(rScroll.clicked, 0);

    // Explicit 0-comment state must stop immediately without scrolling.
    let zeroScrolled = false;
    const zeroContainer = makeMockNode({
      attrs: { id: 'comments-entry' },
      text: 'KOMENTARI (0)\nTrenutno nema komentara.',
      matchesFn: (sel, n) => sel === '#comments-entry' && n.getAttribute('id') === 'comments-entry',
    });
    zeroContainer.scrollIntoView = () => { zeroScrolled = true; };
    globalThis.document = makeMockNode({
      children: [zeroContainer],
      matchesFn: (sel, n) => sel === '#comments-entry' && n.getAttribute('id') === 'comments-entry',
    });
    const rZero = expandThreadStepInTab('index_hr');
    assert.equal(rZero.scrolled, false);
    assert.equal(zeroScrolled, false);
    assert.equal(rZero.clicked, 0);
    assert.equal(rZero.loadedCount, 0);

    const idxMatch = (sel, n) => {
      if (sel === '#comments-entry') return n.getAttribute('id') === 'comments-entry';
      if (sel === '.comment-holder') return n.classList.contains('comment-holder');
      if (sel === '.btn-load-more-comments') return n.classList.contains('btn-load-more-comments');
      if (sel === '.btn-load-replies') return n.classList.contains('btn-load-replies');
      if (sel === '.comment-read-more') return n.classList.contains('comment-read-more');
      return false;
    };
    const holder1 = makeMockNode({ classes: ['comment-holder'], matchesFn: idxMatch });
    const moreCommentsBtn = makeClickable({ classes: ['btn-load-more-comments'], text: 'JOŠ 15 KOMENTARA', matchesFn: idxMatch });
    const moreRepliesBtn = makeClickable({ classes: ['btn-load-replies'], text: 'UČITAJTE JOŠ 2 ODGOVORA', matchesFn: idxMatch });
    const hideRepliesBtn = makeClickable({ classes: ['btn-load-replies'], text: 'SAKRIJ ODGOVORE', matchesFn: idxMatch });
    const readMoreBtn = makeClickable({ classes: ['comment-read-more'], text: 'Pročitajte cijeli komentar', matchesFn: idxMatch });
    const readLessBtn = makeClickable({ classes: ['comment-read-more'], text: 'Prikaži manje', matchesFn: idxMatch });
    const idxContainer = makeMockNode({
      attrs: { id: 'comments-entry' },
      children: [holder1, moreCommentsBtn, moreRepliesBtn, hideRepliesBtn, readMoreBtn, readLessBtn],
      matchesFn: idxMatch,
    });
    globalThis.document = makeMockNode({ children: [idxContainer], matchesFn: idxMatch });
    const rIdx1 = expandThreadStepInTab('index_hr');
    assert.equal(rIdx1.clicked, 3);
    assert.equal(moreCommentsBtn.clicks, 1);
    assert.equal(moreRepliesBtn.clicks, 1);
    assert.equal(hideRepliesBtn.clicks, 0);
    assert.equal(readMoreBtn.clicks, 1);
    assert.equal(readLessBtn.clicks, 0);
    // One-shot read-more must not be clicked again on second round.
    expandThreadStepInTab('index_hr');
    assert.equal(readMoreBtn.clicks, 1);

    // 2. LinkedIn: skips /feed/ without picked root, expands inside picked root.
    const liMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[data-testid="expandable-text-button"]') return n.getAttribute('data-testid') === 'expandable-text-button';
      if (sel === '[data-testid="expandable-text-box"]') return n.getAttribute('data-testid') === 'expandable-text-box';
      if (sel === 'button, [role="button"]') return n.tagName === 'BUTTON' || n.getAttribute('role') === 'button';
      return false;
    };
    const liNoRoot = makeMockNode({ matchesFn: liMatch });
    globalThis.document = liNoRoot;
    globalThis.location = { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' };
    const rLiSkip = expandThreadStepInTab('linkedin');
    assert.equal(rLiSkip.skippedFeed, true);
    assert.equal(rLiSkip.clicked, 0);

    const liMoreText = makeClickable({ tag: 'button', attrs: { 'data-testid': 'expandable-text-button' }, text: '... more', matchesFn: liMatch });
    const liLoadMore = makeClickable({ tag: 'button', text: 'Load more comments', matchesFn: liMatch });
    const liRoot = makeMockNode({ attrs: { 'data-stellar-sab-root': '1' }, children: [liMoreText, liLoadMore], matchesFn: liMatch });
    globalThis.document = makeMockNode({ children: [liRoot], matchesFn: liMatch });
    const rLi = expandThreadStepInTab('linkedin');
    assert.equal(rLi.clicked, 2);
    assert.equal(liMoreText.clicks, 1);
    assert.equal(liLoadMore.clicks, 1);

    // 3. Reddit: clicks button "3 more replies", never clicks <a href="..."> navigation link.
    const rdMatch = (sel, n) => {
      if (sel === 'button, [role="button"]') return n.tagName === 'BUTTON' || n.getAttribute('role') === 'button';
      if (sel === 'shreddit-comment, .commentarea .thing.comment') return n.tagName === 'SHREDDIT-COMMENT';
      return false;
    };
    const rdMoreBtn = makeClickable({ tag: 'button', text: '3 more replies', matchesFn: rdMatch });
    const rdNavLink = makeClickable({ tag: 'a', attrs: { role: 'button', href: '/r/test/comments/abc/deeper' }, text: 'View more comments', matchesFn: rdMatch });
    globalThis.document = makeMockNode({ children: [rdMoreBtn, rdNavLink], matchesFn: rdMatch });
    globalThis.location = { href: 'https://www.reddit.com/r/test/comments/abc/post/', pathname: '/r/test/comments/abc/post/' };
    const rRd = expandThreadStepInTab('reddit');
    assert.equal(rRd.clicked, 1);
    assert.equal(rdMoreBtn.clicks, 1);
    assert.equal(rdNavLink.clicks, 0);

    // 4. Facebook: skips / without picked root, clicks View more comments inside picked root.
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === 'button, [role="button"]') return n.tagName === 'BUTTON' || n.getAttribute('role') === 'button';
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      return false;
    };
    globalThis.document = makeMockNode({ matchesFn: fbMatch });
    globalThis.location = { href: 'https://www.facebook.com/', pathname: '/' };
    const rFbSkip = expandThreadStepInTab('facebook');
    assert.equal(rFbSkip.skippedFeed, true);

    const fbMore = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View more comments', matchesFn: fbMatch });
    const fbRoot = makeMockNode({ attrs: { 'data-stellar-sab-root': '1' }, children: [fbMore], matchesFn: fbMatch });
    globalThis.document = makeMockNode({ children: [fbRoot], matchesFn: fbMatch });
    const rFb = expandThreadStepInTab('facebook');
    assert.equal(rFb.clicked, 1);
    assert.equal(fbMore.clicks, 1);
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('Facebook grabCommentsInTab and expandThreadStepInTab scope automatically to the topmost open [role="dialog"] modal', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  const makeClickable = (opts) => {
    const node = makeMockNode(opts);
    node.clicks = 0;
    node.click = () => { node.clicks += 1; };
    return node;
  };

  const addContains = (node) => {
    node.contains = (other) => {
      if (other === node) return true;
      return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
    };
    for (const ch of node.children || []) addContains(ch);
    return node;
  };

  try {
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[role="dialog"]') return n.getAttribute('role') === 'dialog';
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      if (sel === '[data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === '[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('role') === 'article' || n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === 'h2 a, h3 a, h4 a, strong a, a[role="link"]') return n.tagName === 'A' && n.getAttribute('role') === 'link';
      if (sel === 'a[role="link"], a[href]') return n.tagName === 'A' && (n.getAttribute('role') === 'link' || n.getAttribute('href') !== null);
      if (sel === '[dir="auto"]') return n.getAttribute('dir') === 'auto';
      if (sel === 'button, [role="button"]') return n.tagName === 'BUTTON' || n.getAttribute('role') === 'button';
      if (sel === 'blockquote' || sel === 'button') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    // Background feed post + comment + expand button behind the modal
    const bgAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/bg.user' }, text: 'Background User', matchesFn: fbMatch });
    const bgMsg = makeMockNode({ attrs: { 'data-ad-preview': 'message' }, text: 'Wrong background feed post that should be ignored.', matchesFn: fbMatch });
    const bgCommentAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/bg.commenter' }, text: 'BG Commenter', matchesFn: fbMatch });
    const bgCommentBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Background comment behind overlay.', matchesFn: fbMatch });
    const bgComment = makeMockNode({ attrs: { role: 'article', 'aria-label': 'Comment by BG Commenter 1h' }, children: [bgCommentAuthor, bgCommentBody], matchesFn: fbMatch });
    const bgMore = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View more comments', matchesFn: fbMatch });
    const bgFeedPost = makeMockNode({ children: [bgAuthor, bgMsg, bgComment, bgMore], matchesFn: fbMatch });

    // Unrelated small popover dialog (no articles/messages)
    const emptyPopover = makeMockNode({ attrs: { role: 'dialog', 'aria-label': 'Notifications' }, matchesFn: fbMatch });
    emptyPopover.getBoundingClientRect = () => ({ width: 320, height: 300 });

    // Active post modal dialog
    const modalAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/silvestar.santak' }, text: 'Silvestar Santak', matchesFn: fbMatch });
    const modalMsg = makeMockNode({ attrs: { 'data-ad-preview': 'message' }, text: 'Jeste dabome!', matchesFn: fbMatch });
    const modalCAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/aleksandar.kovac' }, text: 'Aleksandar Kovac', matchesFn: fbMatch });
    const modalCBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Ovi sto su izasli iz IT industrije pre 2025.', matchesFn: fbMatch });
    const modalComment = makeMockNode({ attrs: { role: 'article', 'aria-label': 'Comment by Aleksandar Kovac 4h' }, children: [modalCAuthor, modalCBody], matchesFn: fbMatch });
    const modalMore = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View more comments', matchesFn: fbMatch });
    const modalDialog = makeMockNode({
      attrs: { role: 'dialog', 'aria-label': "Silvestar Santak's Post" },
      children: [modalAuthor, modalMsg, modalComment, modalMore],
      matchesFn: fbMatch,
    });
    modalDialog.getBoundingClientRect = () => ({ width: 700, height: 800 });

    const page = addContains(makeMockNode({ tag: 'body', children: [bgFeedPost, modalDialog, emptyPopover], matchesFn: fbMatch }));
    globalThis.document = {
      body: page,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? null : page.querySelector(sel)),
      querySelectorAll: (sel) => page.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.facebook.com/', pathname: '/' };

    const res = grabCommentsInTab('facebook');
    assert.equal(res.ok, true);
    assert.equal(res.hasPickedRoot, true);
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'fb:silvestar.santak');
    assert.equal(res.comments[1].authorKey, 'fb:aleksandar.kovac');

    const exp = expandThreadStepInTab('facebook');
    assert.equal(exp.skippedFeed, undefined);
    assert.equal(exp.clicked, 1);
    assert.equal(modalMore.clicks, 1);
    assert.equal(bgMore.clicks, 0);
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('Facebook modal captures Q&A "Answer by ..." and unlabeled [role="article"] comments and expands inside position:fixed modals', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  const makeClickable = (opts) => {
    const node = makeMockNode(opts);
    node.clicks = 0;
    node.offsetParent = null; // Simulate position:fixed overlay modal where offsetParent is null
    node.getBoundingClientRect = () => ({ width: 180, height: 24 });
    node.click = () => { node.clicks += 1; };
    return node;
  };

  const addContains = (node) => {
    node.contains = (other) => {
      if (other === node) return true;
      return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
    };
    for (const ch of node.children || []) addContains(ch);
    return node;
  };

  try {
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[role="dialog"]') return n.getAttribute('role') === 'dialog';
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      if (sel === '[data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === '[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('role') === 'article' || n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === 'h2 a, h3 a, h4 a, strong a, a[role="link"]') return n.tagName === 'A' && n.getAttribute('role') === 'link';
      if (sel === 'a[role="link"], a[href]') return n.tagName === 'A' && (n.getAttribute('role') === 'link' || n.getAttribute('href') !== null);
      if (sel === '[dir="auto"]') return n.getAttribute('dir') === 'auto';
      if (sel === 'button, [role="button"]') return n.tagName === 'BUTTON' || n.getAttribute('role') === 'button';
      if (sel === 'blockquote' || sel === 'button') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const opAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/thenextweb' }, text: 'The Next Web', matchesFn: fbMatch });
    const opMsg = makeMockNode({ attrs: { 'data-ad-preview': 'message' }, text: 'Oracle had 141,000 staff in May.', matchesFn: fbMatch });
    const opArticle = makeMockNode({ attrs: { role: 'article' }, children: [opAuthor, opMsg], matchesFn: fbMatch });

    const qaBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'I to je previse.', matchesFn: fbMatch });
    const qaArticle = makeMockNode({
      attrs: { role: 'article', 'aria-label': 'Answer by Anto Malbasic 14h' },
      children: [qaBody],
      matchesFn: fbMatch,
    });

    const unlabeledAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/toni.maric' }, text: 'Toni Maric', matchesFn: fbMatch });
    const unlabeledBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Evo ovo je odgovor na situaciju sa dev poslom.', matchesFn: fbMatch });
    const unlabeledArticle = makeMockNode({
      attrs: { role: 'article' },
      children: [unlabeledAuthor, unlabeledBody],
      matchesFn: fbMatch,
    });

    const prevBtn = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View previous comments', matchesFn: fbMatch });
    const more3Btn = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View 3 more comments', matchesFn: fbMatch });
    const hiddenBtn = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View more answers', matchesFn: fbMatch });
    hiddenBtn.getBoundingClientRect = () => ({ width: 0, height: 0 });

    const modal = makeMockNode({
      attrs: { role: 'dialog', 'aria-label': "Krunoslav's Post" },
      children: [opArticle, prevBtn, more3Btn, hiddenBtn, qaArticle, unlabeledArticle],
      matchesFn: fbMatch,
    });
    modal.getBoundingClientRect = () => ({ width: 700, height: 800 });

    const page = addContains(makeMockNode({ tag: 'body', children: [modal], matchesFn: fbMatch }));
    globalThis.document = {
      body: page,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? null : page.querySelector(sel)),
      querySelectorAll: (sel) => page.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.facebook.com/', pathname: '/' };

    const res = grabCommentsInTab('facebook');
    assert.equal(res.comments.length, 3);
    assert.equal(res.comments[0].authorKey, 'fb:thenextweb');
    assert.equal(res.comments[1].authorName, 'Anto Malbasic');
    assert.equal(res.comments[2].authorKey, 'fb:toni.maric');

    const exp = expandThreadStepInTab('facebook');
    assert.equal(exp.clicked, 2);
    assert.equal(prevBtn.clicks, 1);
    assert.equal(more3Btn.clicks, 1);
    assert.equal(hiddenBtn.clicks, 0);
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('Facebook switches from a background pickedRoot feed card to the newly opened [role="dialog"] modal automatically', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  const makeClickable = (opts) => {
    const node = makeMockNode(opts);
    node.clicks = 0;
    node.offsetParent = null;
    node.getBoundingClientRect = () => ({ width: 180, height: 24 });
    node.click = () => { node.clicks += 1; };
    return node;
  };

  const addContains = (node) => {
    node.contains = (other) => {
      if (other === node) return true;
      return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
    };
    for (const ch of node.children || []) addContains(ch);
    return node;
  };

  try {
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[role="dialog"]') return n.getAttribute('role') === 'dialog';
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      if (sel === '[data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === '[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('role') === 'article' || n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === 'h2 a, h3 a, h4 a, strong a, a[role="link"]') return n.tagName === 'A' && n.getAttribute('role') === 'link';
      if (sel === 'a[role="link"], a[href]') return n.tagName === 'A' && (n.getAttribute('role') === 'link' || n.getAttribute('href') !== null);
      if (sel === '[dir="auto"]') return n.getAttribute('dir') === 'auto';
      if (sel === 'button, [role="button"]') return n.tagName === 'BUTTON' || n.getAttribute('role') === 'button';
      if (sel === 'blockquote' || sel === 'button') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    // Background feed card was originally stamped as pickedRoot
    const feedAuthor = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/tin.franovic' }, text: 'Tin Franovic', matchesFn: fbMatch });
    const feedCommentBody = makeMockNode({ attrs: { dir: 'auto' }, text: 'Short preview comment in background feed.', matchesFn: fbMatch });
    const feedComment = makeMockNode({ attrs: { role: 'article', 'aria-label': 'Comment by Tin Franovic 3d' }, children: [feedAuthor, feedCommentBody], matchesFn: fbMatch });
    const feedMore = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View more comments', matchesFn: fbMatch });
    const backgroundPickedCard = makeMockNode({
      attrs: { 'data-stellar-sab-root': '1' },
      children: [feedComment, feedMore],
      matchesFn: fbMatch,
    });

    // Clicking "View more comments" opened the post modal overlay on top of the feed
    const mC1Author = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/ninoslav' }, text: 'Ninoslav Skrebenc', matchesFn: fbMatch });
    const mC1Body = makeMockNode({ attrs: { dir: 'auto' }, text: 'Sorry, al Asmon nije jedan obicni YTer.', matchesFn: fbMatch });
    const mC1 = makeMockNode({ attrs: { role: 'article', 'aria-label': 'Comment by Ninoslav Skrebenc 3d' }, children: [mC1Author, mC1Body], matchesFn: fbMatch });

    const mC2Author = makeMockNode({ tag: 'a', attrs: { role: 'link', href: 'https://www.facebook.com/matko' }, text: 'Matko Milic', matchesFn: fbMatch });
    const mC2Body = makeMockNode({ attrs: { dir: 'auto' }, text: 'Najcudniji lik na yt meni.', matchesFn: fbMatch });
    const mC2 = makeMockNode({ attrs: { role: 'article', 'aria-label': 'Comment by Matko Milic 3d' }, children: [mC2Author, mC2Body], matchesFn: fbMatch });

    const modalMore = makeClickable({ tag: 'div', attrs: { role: 'button' }, text: 'View 18 replies', matchesFn: fbMatch });
    const modal = makeMockNode({
      attrs: { role: 'dialog', 'aria-label': "Ivan's Post" },
      children: [mC1, mC2, modalMore],
      matchesFn: fbMatch,
    });
    modal.getBoundingClientRect = () => ({ width: 700, height: 820 });

    const page = addContains(makeMockNode({ tag: 'body', children: [backgroundPickedCard, modal], matchesFn: fbMatch }));
    globalThis.document = {
      body: page,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? backgroundPickedCard : page.querySelector(sel)),
      querySelectorAll: (sel) => page.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.facebook.com/', pathname: '/' };

    const exp = expandThreadStepInTab('facebook');
    assert.equal(exp.clicked, 1);
    assert.equal(modalMore.clicks, 1);
    assert.equal(feedMore.clicks, 0);

    const res = grabCommentsInTab('facebook');
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'fb:ninoslav');
    assert.equal(res.comments[1].authorKey, 'fb:matko');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('Facebook group post in main feed attributes to the actual author instead of the group name or external link card', () => {
  const origDoc = globalThis.document;
  const origLoc = globalThis.location;

  const addContains = (node) => {
    node.contains = (other) => {
      if (other === node) return true;
      return (node.children || []).some((ch) => (ch.contains ? ch.contains(other) : ch === other));
    };
    for (const ch of node.children || []) addContains(ch);
    return node;
  };

  try {
    const fbMatch = (sel, n) => {
      if (sel === '[data-stellar-sab-root="1"]') return n.getAttribute('data-stellar-sab-root') === '1';
      if (sel === '[role="dialog"]') return n.getAttribute('role') === 'dialog';
      if (sel === '[role="article"]') return n.getAttribute('role') === 'article';
      if (sel === '[data-ad-preview="message"], [data-ad-comet-preview="message"]') {
        return n.getAttribute('data-ad-preview') === 'message' || n.getAttribute('data-ad-comet-preview') === 'message';
      }
      if (sel === 'h2 a, h3 a, h4 a, strong a, a[role="link"]') return n.tagName === 'A' && n.getAttribute('role') === 'link';
      if (sel === 'a[role="link"], a[href]') return n.tagName === 'A' && (n.getAttribute('role') === 'link' || n.getAttribute('href') !== null);
      if (sel === '[dir="auto"]') return n.getAttribute('dir') === 'auto';
      if (sel === 'blockquote' || sel === 'button') return n.tagName === sel.toUpperCase();
      if (sel === '[data-stellar-sab-author]') return n.getAttribute('data-stellar-sab-author') !== null;
      return false;
    };

    const groupLink = makeMockNode({
      tag: 'a',
      attrs: { role: 'link', href: 'https://www.facebook.com/groups/itshowoff/' },
      text: 'IT Showoff',
      matchesFn: fbMatch,
    });
    const authorLink = makeMockNode({
      tag: 'a',
      attrs: { role: 'link', href: 'https://www.facebook.com/groups/itshowoff/user/1000999888/' },
      text: 'Johnny Dubravac',
      matchesFn: fbMatch,
    });
    const msg = makeMockNode({
      attrs: { 'data-ad-preview': 'message' },
      text: 'Nakon mjeseci rada, puno ideja i neprospavanih noci odlucili smo uciniti Lucy besplatnom.',
      matchesFn: fbMatch,
    });
    const extCard = makeMockNode({
      tag: 'a',
      attrs: { role: 'link', href: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fyoutube.com' },
      text: 'YOUTUBE.COM',
      matchesFn: fbMatch,
    });
    const card = makeMockNode({ children: [groupLink, authorLink, msg, extCard], matchesFn: fbMatch });
    const page = addContains(makeMockNode({ tag: 'body', children: [card], matchesFn: fbMatch }));

    globalThis.document = {
      body: page,
      querySelector: (sel) => (sel === '[data-stellar-sab-root="1"]' ? null : page.querySelector(sel)),
      querySelectorAll: (sel) => page.querySelectorAll(sel),
    };
    globalThis.location = { href: 'https://www.facebook.com/', pathname: '/' };

    const res = grabCommentsInTab('facebook');
    assert.equal(res.comments.length, 1);
    assert.equal(res.comments[0].authorName, 'Johnny Dubravac');
    assert.equal(res.comments[0].authorKey, 'fb:1000999888');
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

test('Spot-a-bot supports YouTube URL routing, page keys, comment extraction, and safe Auto-expand', () => {
  assert.deepEqual(
    classifySpotABotUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'),
    { platform: 'youtube', label: 'YouTube' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://m.youtube.com/shorts/abc123XYZ'),
    { platform: 'youtube', label: 'YouTube' },
  );
  assert.deepEqual(
    classifySpotABotUrl('https://www.youtube.com/live/liveStream1'),
    { platform: 'youtube', label: 'YouTube' },
  );
  assert.equal(classifySpotABotUrl('https://www.youtube.com/'), null);
  assert.equal(classifySpotABotUrl('https://www.youtube.com/results?search_query=ai'), null);

  assert.equal(
    spotABotPageKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=15s#comments'),
    spotABotPageKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
  );
  assert.notEqual(
    spotABotPageKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    spotABotPageKey('https://www.youtube.com/watch?v=otherVid123'),
  );

  const origDoc = globalThis.document;
  const origLoc = globalThis.location;
  const makeClickable = (opts) => {
    const node = makeMockNode(opts);
    node.clicks = 0;
    node.getBoundingClientRect = () => ({ width: 120, height: 24 });
    node.click = () => { node.clicks += 1; };
    return node;
  };

  try {
    const ytMatch = (sel, n) => {
      if (sel === '#comments') return n.getAttribute('id') === 'comments';
      if (sel === 'ytd-comments') return n.tagName === 'YTD-COMMENTS';
      if (sel === '#comments, ytd-comments') return n.getAttribute('id') === 'comments' || n.tagName === 'YTD-COMMENTS';
      if (sel === 'ytd-comment-view-model') return n.tagName === 'YTD-COMMENT-VIEW-MODEL';
      if (sel === 'ytd-comment-view-model, ytd-comment-renderer') return n.tagName === 'YTD-COMMENT-VIEW-MODEL' || n.tagName === 'YTD-COMMENT-RENDERER';
      if (sel === '#author-text') return n.getAttribute('id') === 'author-text';
      if (sel === '#content-text') return n.getAttribute('id') === 'content-text';
      if (sel === 'ytd-expander #more, tp-yt-paper-button#more') return n.getAttribute('id') === 'more';
      if (sel === '#more-replies button, #more-replies-sub-thread button') {
        return n.tagName === 'BUTTON' && Boolean(n.closest && (n.closest('#more-replies') || n.closest('#more-replies-sub-thread')));
      }
      if (sel === '#more-replies') return n.getAttribute('id') === 'more-replies';
      if (sel === '#more-replies-sub-thread') return n.getAttribute('id') === 'more-replies-sub-thread';
      if (sel === 'ytd-comment-replies-renderer') return n.tagName === 'YTD-COMMENT-REPLIES-RENDERER';
      if (sel === 'ytd-comment-replies-renderer ytd-continuation-item-renderer button') {
        return n.tagName === 'BUTTON' && Boolean(n.closest && n.closest('ytd-continuation-item-renderer'));
      }
      if (sel === 'ytd-continuation-item-renderer') return n.tagName === 'YTD-CONTINUATION-ITEM-RENDERER';
      if (sel === 'blockquote') return n.tagName === 'BLOCKQUOTE';
      return false;
    };

    // 1. Comments turned off stops immediately without scrolling.
    let offScrolled = false;
    const offBox = makeMockNode({ attrs: { id: 'comments' }, text: 'Comments are turned off. Learn more', matchesFn: ytMatch });
    offBox.scrollIntoView = () => { offScrolled = true; };
    globalThis.document = makeMockNode({ children: [offBox], matchesFn: ytMatch });
    globalThis.location = { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', pathname: '/watch' };
    const rOff = expandThreadStepInTab('youtube');
    assert.equal(rOff.scrolled, false);
    assert.equal(offScrolled, false);
    assert.equal(rOff.clicked, 0);

    // 2. Extraction + Auto-expand (oneShot on #more-replies so it never toggles closed).
    const a1 = makeMockNode({ tag: 'a', attrs: { id: 'author-text', href: '/@JetpackGamer456' }, text: '@JetpackGamer456', matchesFn: ytMatch });
    const b1 = makeMockNode({ attrs: { id: 'content-text' }, text: 'Rick rolling is the one meme that will never die.', matchesFn: ytMatch });
    const readMore = makeClickable({ tag: 'tp-yt-paper-button', attrs: { id: 'more' }, text: 'Read more', matchesFn: ytMatch });
    const c1 = makeMockNode({ tag: 'ytd-comment-view-model', children: [a1, b1, readMore], matchesFn: ytMatch });

    const replyToggle = makeClickable({ tag: 'button', text: '850 replies', matchesFn: ytMatch });
    const moreReplies = makeMockNode({ attrs: { id: 'more-replies' }, children: [replyToggle], matchesFn: ytMatch });
    const subToggle = makeClickable({ tag: 'button', text: '1 reply', matchesFn: ytMatch });
    const subRepliesWrap = makeMockNode({ attrs: { id: 'more-replies-sub-thread' }, children: [subToggle], matchesFn: ytMatch });
    const hideToggle = makeClickable({ tag: 'button', text: 'Hide replies', matchesFn: ytMatch });
    const hideWrap = makeMockNode({ attrs: { id: 'more-replies-sub-thread' }, children: [hideToggle], matchesFn: ytMatch });
    const contBtn = makeClickable({ tag: 'button', text: 'Show more replies', matchesFn: ytMatch });
    const cont = makeMockNode({ tag: 'ytd-continuation-item-renderer', children: [contBtn], matchesFn: ytMatch });
    const repliesRenderer = makeMockNode({ tag: 'ytd-comment-replies-renderer', children: [subRepliesWrap, hideWrap, cont], matchesFn: ytMatch });

    const a2 = makeMockNode({ tag: 'a', attrs: { id: 'author-text', href: '/@JetpackGamer456' }, text: '@JetpackGamer456', matchesFn: ytMatch });
    const b2 = makeMockNode({ attrs: { id: 'content-text' }, text: 'Still coming back every year to check the count.', matchesFn: ytMatch });
    const c2 = makeMockNode({ tag: 'ytd-comment-view-model', children: [a2, b2], matchesFn: ytMatch });

    const commentsRoot = makeMockNode({ attrs: { id: 'comments' }, children: [c1, moreReplies, repliesRenderer, c2], matchesFn: ytMatch });
    globalThis.document = makeMockNode({ children: [commentsRoot], matchesFn: ytMatch });

    const res = grabCommentsInTab('youtube');
    assert.equal(res.ok, true);
    assert.equal(res.comments.length, 2);
    assert.equal(res.comments[0].authorKey, 'yt:jetpackgamer456');
    assert.equal(res.comments[0].authorName, '@JetpackGamer456');
    assert.equal(c1.getAttribute('data-stellar-sab-author'), 'yt:jetpackgamer456');

    const exp1 = expandThreadStepInTab('youtube');
    assert.equal(exp1.clicked, 4);
    assert.equal(readMore.clicks, 1);
    assert.equal(replyToggle.clicks, 1);
    assert.equal(subToggle.clicks, 1);
    assert.equal(hideToggle.clicks, 0);
    assert.equal(contBtn.clicks, 1);

    const exp2 = expandThreadStepInTab('youtube', 1);
    assert.equal(readMore.clicks, 1);
    assert.equal(replyToggle.clicks, 1);
    assert.equal(subToggle.clicks, 1);
    assert.equal(hideToggle.clicks, 0);
    assert.equal(contBtn.clicks, 2);
    assert.equal(exp2.clicked, 1);

    // 3. Top-level infinite scroll continuation scrolls up to 4 times when clicked === 0, then stops.
    let topScrolls = 0;
    const topCont = makeMockNode({ tag: 'ytd-continuation-item-renderer', matchesFn: ytMatch });
    topCont.scrollIntoView = () => { topScrolls += 1; };
    const scrollOnlyRoot = makeMockNode({ attrs: { id: 'comments' }, children: [c1, topCont], matchesFn: ytMatch });
    globalThis.document = makeMockNode({ children: [scrollOnlyRoot], matchesFn: ytMatch });
    assert.equal(expandThreadStepInTab('youtube', 0).scrolled, true);
    assert.equal(expandThreadStepInTab('youtube', 1).scrolled, true);
    assert.equal(expandThreadStepInTab('youtube', 2).scrolled, true);
    assert.equal(expandThreadStepInTab('youtube', 3).scrolled, true);
    assert.equal(topScrolls, 4);
    assert.equal(expandThreadStepInTab('youtube', 4).scrolled, false);
    assert.equal(topScrolls, 4);
    // Reset counter on a fresh scan (round === 0).
    assert.equal(expandThreadStepInTab('youtube', 0).scrolled, true);
    assert.equal(topScrolls, 5);
  } finally {
    globalThis.document = origDoc;
    globalThis.location = origLoc;
  }
});

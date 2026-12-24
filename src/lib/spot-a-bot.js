// Spot-a-bot: comment-thread extraction, grouping, and ranking helpers.
// Pure helpers have no chrome.* or network dependencies so they run in Node tests.
// Every *InTab function is serialized by chrome.scripting.executeScript and MUST
// remain completely self-contained (no imports or outer closures).

import { bandFor, countWords } from './scoring.js';

export const SPOT_A_BOT_PLATFORMS = {
  reddit: 'Reddit',
  index_hr: 'Index.hr',
  hackernews: 'Hacker News',
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  youtube: 'YouTube',
};

export const SPOT_A_BOT_LIMITS = {
  minWords: 100,
  defaultSelected: 5,
  maxAuthorsPerRun: 10,
  maxCharsPerAuthor: 50000,
};

const IGNORED_AUTHORS = new Set([
  '',
  '[deleted]',
  '[removed]',
  'deleted',
  'automoderator',
]);

const IGNORED_BODIES = new Set([
  '',
  '[deleted]',
  '[removed]',
  'komentar je obrisan.',
]);

const INDEX_NOISE_SUFFIXES = [
  'pročitajte cijeli komentar',
  'procitajte cijeli komentar',
  'prikaži manje',
  'prikazi manje',
  '...see more',
  'see more',
  'see translation',
  'prikaži više',
  'prikazi vise',
];

// Matches supported comment-thread URLs only. Does NOT replace classifyPageUrl
// so normal article extraction on index.hr stays completely untouched.
export function classifySpotABotUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;

  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  if (
    (host === 'reddit.com' || host === 'www.reddit.com' || host === 'old.reddit.com' || host === 'new.reddit.com') &&
    /^\/(?:r|user)\/[^/]+\/comments\/[^/]+/.test(path)
  ) {
    return { platform: 'reddit', label: SPOT_A_BOT_PLATFORMS.reddit };
  }

  if (
    (host === 'index.hr' || host === 'www.index.hr' || host === 'm.index.hr') &&
    (/\/clanak\//i.test(path) || /^\/clanak\.aspx$/i.test(path))
  ) {
    return { platform: 'index_hr', label: SPOT_A_BOT_PLATFORMS.index_hr };
  }

  if (
    host === 'news.ycombinator.com' &&
    path === '/item' &&
    /^\d+$/.test(u.searchParams.get('id') || '')
  ) {
    return { platform: 'hackernews', label: SPOT_A_BOT_PLATFORMS.hackernews };
  }

  if (
    (host === 'linkedin.com' || host === 'www.linkedin.com') &&
    /^\/(?:feed(?:\/|$)|posts\/|pulse\/|in\/[^/]+\/recent-activity\/|company\/[^/]+\/posts\/)/.test(path)
  ) {
    return { platform: 'linkedin', label: SPOT_A_BOT_PLATFORMS.linkedin };
  }

  if (
    (host === 'facebook.com' || host === 'www.facebook.com' || host === 'm.facebook.com' || host === 'web.facebook.com') &&
    !/^\/(?:messages|login|settings|marketplace|notifications)(?:\/|$)/i.test(path) &&
    (path === '/' || /^\/(?:groups\/|posts\/|permalink\.php|story\.php|photo|watch|reel|share\/|[^/]+\/posts\/|[^/]+\/videos\/)/i.test(path))
  ) {
    return { platform: 'facebook', label: SPOT_A_BOT_PLATFORMS.facebook };
  }

  if (
    (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') &&
    (
      (path === '/watch' && /^[A-Za-z0-9_-]{6,}$/.test(u.searchParams.get('v') || '')) ||
      /^\/(?:shorts|live)\/[^/?#]+/.test(path)
    )
  ) {
    return { platform: 'youtube', label: SPOT_A_BOT_PLATFORMS.youtube };
  }

  return null;
}

// Canonical identity for the current comment-thread page so #hash or tracking
// query changes do not reset an active Spot-a-bot scan or leaderboard.
export function spotABotPageKey(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return '';
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  if (host === 'news.ycombinator.com' && path === '/item') {
    return `${u.origin}${path}?id=${u.searchParams.get('id') || ''}`;
  }
  if ((host === 'index.hr' || host === 'www.index.hr' || host === 'm.index.hr') && /^\/clanak\.aspx$/i.test(path)) {
    return `${u.origin}${path}?id=${u.searchParams.get('id') || ''}`;
  }
  if (
    (host === 'facebook.com' || host === 'www.facebook.com' || host === 'm.facebook.com' || host === 'web.facebook.com') &&
    /^\/(?:permalink|story)\.php$/i.test(path)
  ) {
    const fbid = u.searchParams.get('story_fbid') || '';
    const id = u.searchParams.get('id') || '';
    return `${u.origin}${path}?story_fbid=${fbid}&id=${id}`;
  }
  if (
    (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') &&
    path === '/watch'
  ) {
    return `${u.origin}${path}?v=${u.searchParams.get('v') || ''}`;
  }
  return `${u.origin}${path}`;
}

export function cleanCommentText(raw) {
  let s = String(raw || '').replace(/\r\n?/g, '\n');
  // Strip bare URLs so link-heavy comments do not skew word counts or scores.
  s = s.replace(/https?:\/\/[^\s<>()]+/gi, ' ');
  // Normalize whitespace line by line.
  s = s
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  const lower = s.toLowerCase();
  for (const suf of INDEX_NOISE_SUFFIXES) {
    if (lower.endsWith(suf)) {
      s = s.slice(0, -suf.length).trim();
      break;
    }
  }
  return s;
}

function truncateAtBoundary(text, maxChars) {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastBreak = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('. '), slice.lastIndexOf(' '));
  return (lastBreak > maxChars * 0.6 ? slice.slice(0, lastBreak) : slice).trim();
}

export function groupCommentsByAuthor(
  rawComments,
  { minWords = SPOT_A_BOT_LIMITS.minWords, maxChars = SPOT_A_BOT_LIMITS.maxCharsPerAuthor } = {},
) {
  const byKey = new Map();
  let totalComments = 0;

  for (const item of Array.isArray(rawComments) ? rawComments : []) {
    if (!item || typeof item !== 'object') continue;
    const authorName = String(item.authorName || item.author || '').trim();
    const authorKey = String(item.authorKey || authorName.toLowerCase()).trim();
    const normalizedAuthor = authorName.toLowerCase();
    const normalizedKey = authorKey.toLowerCase();

    if (IGNORED_AUTHORS.has(normalizedAuthor) || IGNORED_AUTHORS.has(normalizedKey)) continue;

    const cleaned = cleanCommentText(item.text);
    if (IGNORED_BODIES.has(cleaned.toLowerCase())) continue;

    let entry = byKey.get(authorKey);
    if (!entry) {
      entry = {
        authorKey,
        authorName: authorName || authorKey,
        seen: new Set(),
        comments: [],
      };
      byKey.set(authorKey, entry);
    }
    if (entry.seen.has(cleaned)) continue;
    entry.seen.add(cleaned);
    entry.comments.push(cleaned);
    totalComments++;
  }

  const eligible = [];
  const tooShort = [];

  for (const entry of byKey.values()) {
    const joined = truncateAtBoundary(entry.comments.join('\n\n'), maxChars);
    const wordCount = countWords(joined);
    const record = {
      authorKey: entry.authorKey,
      authorName: entry.authorName,
      commentCount: entry.comments.length,
      wordCount,
      text: joined,
    };
    if (wordCount >= minWords) eligible.push(record);
    else tooShort.push(record);
  }

  const byCommentsThenWords = (a, b) => b.commentCount - a.commentCount || b.wordCount - a.wordCount;
  const byWordsDesc = (a, b) => b.wordCount - a.wordCount || b.commentCount - a.commentCount;
  eligible.sort(byCommentsThenWords);
  tooShort.sort(byWordsDesc);

  return {
    eligible,
    tooShort,
    totalComments,
    totalAuthors: byKey.size,
  };
}

export function rankScoredAuthors(entries) {
  const list = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.result && typeof e.result.score === 'number')
    .map((e) => ({
      ...e,
      band: bandFor(e.result),
    }));

  list.sort((a, b) => {
    const diff = b.result.score - a.result.score;
    if (Math.abs(diff) > 1e-9) return diff;
    return (b.wordCount || 0) - (a.wordCount || 0);
  });

  return list.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}

// Executed inside the matched Reddit or Index.hr tab (ISOLATED world).
// MUST remain completely self-contained.
export function grabCommentsInTab(platform) {
  const ignored = new Set(['', '[deleted]', '[removed]', 'deleted', 'automoderator']);

  const extractCleanText = (node, removeSelectors) => {
    if (!node) return '';
    const clone = node.cloneNode(true);
    for (const sel of removeSelectors) {
      const junk = clone.querySelectorAll ? clone.querySelectorAll(sel) : [];
      for (const j of junk) {
        if (typeof j.remove === 'function') j.remove();
        else if (j.parentNode && typeof j.parentNode.removeChild === 'function') j.parentNode.removeChild(j);
      }
    }
    // Preserve paragraph/line breaks on detached DOM clones where innerText has no layout.
    if (typeof document !== 'undefined' && typeof document.createTextNode === 'function' && clone.querySelectorAll) {
      for (const br of Array.from(clone.querySelectorAll('br'))) {
        if (typeof br.replaceWith === 'function') br.replaceWith(document.createTextNode('\n'));
      }
      for (const blk of Array.from(clone.querySelectorAll('p, div, li'))) {
        if (typeof blk.appendChild === 'function') blk.appendChild(document.createTextNode('\n'));
      }
    }
    return String(clone.innerText || clone.textContent || '')
      .replace(/[ \t\u00A0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\s*\n+\s*([,.;:!?])/g, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  const clearOldStamps = () => {
    const prev = document.querySelectorAll('[data-stellar-sab-author]');
    for (const n of prev) n.removeAttribute('data-stellar-sab-author');
  };

  clearOldStamps();
  const comments = [];
  let totalRawComments = 0;

  if (platform === 'reddit') {
    const postNode = document.querySelector('shreddit-post');
    const shredditNodes = Array.from(document.querySelectorAll('shreddit-comment'));
    if (shredditNodes.length > 0 || postNode) {
      let hasOpPost = false;
      if (postNode) {
        const opAuthor = String(postNode.getAttribute('author') || '').trim();
        const opKey = opAuthor.toLowerCase();
        if (!ignored.has(opKey)) {
          const opBodyCandidates = [
            ...(postNode.querySelectorAll ? Array.from(postNode.querySelectorAll('[slot="text-body"]')) : []),
            ...(postNode.querySelectorAll ? Array.from(postNode.querySelectorAll('[id$="-post-rtjson-content"]')) : []),
          ];
          const opBodyNode = opBodyCandidates.find((n) => !n.closest || !n.closest('shreddit-comment')) || null;
          const opText = extractCleanText(opBodyNode, ['blockquote']);
          if (opText) {
            postNode.setAttribute('data-stellar-sab-author', opKey);
            comments.push({ authorKey: opKey, authorName: opAuthor, text: opText });
            hasOpPost = true;
          }
        }
      }

      totalRawComments = shredditNodes.length + (hasOpPost ? 1 : 0);
      for (const el of shredditNodes) {
        if (el.hasAttribute && el.hasAttribute('is-comment-deleted')) continue;
        const author = String(el.getAttribute('author') || '').trim();
        const authorKey = author.toLowerCase();
        if (ignored.has(authorKey)) continue;

        const candidates = Array.from(el.querySelectorAll('[slot="comment"]'));
        const bodyNode = candidates.find((n) => !n.closest || n.closest('shreddit-comment') === el);
        const text = extractCleanText(bodyNode, ['blockquote']);
        if (!text) continue;

        el.setAttribute('data-stellar-sab-author', authorKey);
        comments.push({ authorKey, authorName: author, text });
      }
      return {
        ok: true,
        platform,
        url: location.href,
        comments,
        totalRawComments,
        commentsContainerFound: true,
        needsScroll: comments.length === 0,
      };
    }

    // Fallback: old.reddit.com
    let hasOldOpPost = false;
    const oldPost = document.querySelector('.thing.link');
    if (oldPost) {
      const opAuthorEl = oldPost.querySelector
        ? oldPost.querySelector('.top-matter .tagline a.author')
        : null;
      const opAuthor = String(opAuthorEl ? (opAuthorEl.innerText || opAuthorEl.textContent || '') : '').trim();
      const opKey = opAuthor.toLowerCase();
      if (!ignored.has(opKey)) {
        const opBodyNode = oldPost.querySelector
          ? oldPost.querySelector('.expando .usertext-body .md')
          : null;
        const opText = extractCleanText(opBodyNode, ['blockquote']);
        if (opText) {
          oldPost.setAttribute('data-stellar-sab-author', opKey);
          comments.push({ authorKey: opKey, authorName: opAuthor, text: opText });
          hasOldOpPost = true;
        }
      }
    }

    const oldNodes = Array.from(document.querySelectorAll('.commentarea .thing.comment'));
    totalRawComments = oldNodes.length + (hasOldOpPost ? 1 : 0);
    for (const el of oldNodes) {
      const authorEl =
        (el.querySelector && el.querySelector(':scope > .entry > .tagline a.author')) ||
        (el.querySelector && el.querySelector('.entry .tagline a.author'));
      const author = String(authorEl ? (authorEl.innerText || authorEl.textContent || '') : '').trim();
      const authorKey = author.toLowerCase();
      if (ignored.has(authorKey)) continue;

      const bodyNode =
        (el.querySelector && el.querySelector(':scope > .entry > .usertext .usertext-body .md')) ||
        (el.querySelector && el.querySelector('.entry .usertext-body .md'));
      const text = extractCleanText(bodyNode, ['blockquote']);
      if (!text) continue;

      el.setAttribute('data-stellar-sab-author', authorKey);
      comments.push({ authorKey, authorName: author, text });
    }
    return {
      ok: true,
      platform,
      url: location.href,
      comments,
      totalRawComments,
      commentsContainerFound: Boolean(document.querySelector('.commentarea')),
      needsScroll: comments.length === 0,
    };
  }

  if (platform === 'index_hr') {
    const container =
      document.querySelector('#comments-entry') ||
      document.querySelector('.portal-comments-container') ||
      document.querySelector('#comments-container');

    if (!container) {
      return {
        ok: true,
        platform,
        url: location.href,
        comments: [],
        totalRawComments: 0,
        commentsContainerFound: false,
        needsScroll: true,
      };
    }

    const holders = Array.from(container.querySelectorAll('.comment-holder'));
    totalRawComments = holders.length;

    for (const holder of holders) {
      const own = (sel) => {
        const list = Array.from(holder.querySelectorAll(sel));
        return list.find((n) => !n.closest || n.closest('.comment-holder') === holder) || null;
      };

      const contentNode = own('.comment-content');
      if (!contentNode) continue;
      if (contentNode.classList && contentNode.classList.contains('removed')) continue;

      const profileLink = own('a.profile-name');
      const authorName = String(profileLink ? (profileLink.innerText || profileLink.textContent || '') : '').trim();
      const href = String(profileLink ? (profileLink.getAttribute('href') || '') : '').trim();
      const idMatch = href.match(/\/profil\/([^/?#]+)/i);
      const authorKey = idMatch
        ? `idx:${idMatch[1].toLowerCase()}`
        : `idx-name:${authorName.toLowerCase()}`;

      if (!authorName || ignored.has(authorName.toLowerCase())) continue;

      const text = extractCleanText(contentNode, ['blockquote', '.comment-read-more']);
      if (!text) continue;

      holder.setAttribute('data-stellar-sab-author', authorKey);
      comments.push({ authorKey, authorName, text });
    }

    return {
      ok: true,
      platform,
      url: location.href,
      comments,
      totalRawComments,
      commentsContainerFound: true,
      needsScroll: comments.length === 0,
    };
  }

  if (platform === 'hackernews') {
    const rows = Array.from(document.querySelectorAll('tr.athing.comtr'));
    totalRawComments = rows.length;

    for (const row of rows) {
      if (row.classList && row.classList.contains('noshow')) continue;

      const bodyNode = row.querySelector ? row.querySelector('.comment .commtext') : null;
      if (!bodyNode) continue;

      const authorEl = row.querySelector
        ? (row.querySelector('.comhead a.hnuser') || row.querySelector('.comhead a[href^="user?id="]'))
        : null;
      const authorName = String(authorEl ? (authorEl.innerText || authorEl.textContent || '') : '').trim();
      const authorKey = `hn:${authorName.toLowerCase()}`;
      if (!authorName || ignored.has(authorName.toLowerCase())) continue;

      const rawText = extractCleanText(bodyNode, ['blockquote', '.reply']);
      // Drop HN markdown quote lines starting with ">"
      const text = rawText
        .split('\n')
        .filter((line) => !/^\s*>/.test(line))
        .join('\n')
        .trim();
      if (!text || text === '[dead]' || text === '[flagged]') continue;

      const stampTarget = (row.querySelector && row.querySelector('td.default')) || row;
      stampTarget.setAttribute('data-stellar-sab-author', authorKey);
      comments.push({ authorKey, authorName, text });
    }

    return {
      ok: true,
      platform,
      url: location.href,
      comments,
      totalRawComments,
      commentsContainerFound: Boolean(document.querySelector('.comment-tree')) || rows.length > 0,
      needsScroll: false,
    };
  }

  if (platform === 'linkedin') {
    const pickedRoot = document.querySelector('[data-stellar-sab-root="1"]');
    let root = pickedRoot || null;
    if (!root) {
      try {
        const urn = new URL(location.href).searchParams.get('highlightedUpdateUrn');
        if (urn) {
          const allUrns = Array.from(document.querySelectorAll('[data-urn], [data-id]'));
          root = allUrns.find((n) => n.getAttribute('data-urn') === urn || n.getAttribute('data-id') === urn) || null;
        }
      } catch {
        root = null;
      }
    }
    if (!root) root = document;

    const itemSel = 'article.comments-comment-entity, article.comments-comment-item, div.comments-comment-entity, div.comments-comment-item, [data-id^="urn:li:comment:"], .comment.comment-with-action';
    const items = Array.from(root.querySelectorAll(itemSel));
    totalRawComments = items.length;

    const cleanLiName = (raw) => String(raw || '')
      .split('\n')[0]
      .replace(/\s+(?:Premium|Verified)\s+Profile\b.*$/i, '')
      .replace(/\s*[•·]?\s*(?:1st|2nd|3rd\+?)\s*$/i, '')
      .replace(/\s+(?:Author|Autor)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    const extractSlugKey = (href, name) => {
      const m = String(href || '').match(/\/(?:in|company)\/([^/?#]+)/i);
      return m ? `li:${m[1].toLowerCase()}` : `li-name:${name.toLowerCase()}`;
    };

    const seenPair = new Set();
    const pushUnique = (targetEl, authorKey, authorName, text) => {
      const sig = `${authorKey}::${text}`;
      if (!text || seenPair.has(sig)) return;
      seenPair.add(sig);
      if (targetEl && targetEl.setAttribute) {
        targetEl.setAttribute('data-stellar-sab-author', authorKey);
      }
      comments.push({ authorKey, authorName, text });
    };

    // Primary 2026 logged-in LinkedIn pass (verified live via bsk on tab 2146318449):
    // Every post body and comment/reply body is a [data-testid="expandable-text-box"] node.
    // Walking up to the nearest ancestor containing an /in/ or /company/ link OUTSIDE the
    // box maps each body to its exact author while ignoring inline @mentions, headlines,
    // and reaction/comment counters.
    const socialHeaderRe = /\b(?:commented(?:\s+on\s+this)?|liked\s+this|likes\s+this|reposted(?:\s+this)?|celebrates\s+this|loves\s+this|supports\s+this|finds\s+this\s+(?:insightful|funny)|replied\s+to\s+this|and\s+\d+\s+others?\s+(?:liked|commented|reposted)|je\s+komentirao|je\s+komentirala|se\s+sviđa|sviđa\s+se|je\s+podijelio|je\s+podijelila)\b/i;
    const isSocialContextLink = (a, bodyBox) => {
      const ownTxt = String(a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim();
      if (ownTxt && socialHeaderRe.test(ownTxt)) return true;
      let p = a.parentNode || a.parentElement;
      for (let step = 0; step < 2 && p && p !== document.body && p !== root; step++) {
        if (bodyBox && typeof p.contains === 'function' && p.contains(bodyBox)) break;
        const pTxt = String(p.innerText || p.textContent || '').replace(/\s+/g, ' ').trim();
        if (pTxt && pTxt.length < 160 && socialHeaderRe.test(pTxt)) return true;
        p = p.parentNode || p.parentElement;
      }
      return false;
    };
    const expandableBoxes = root.querySelectorAll
      ? Array.from(root.querySelectorAll('[data-testid="expandable-text-box"]'))
      : [];
    let expandableCount = 0;

    for (const box of expandableBoxes) {
      const rawText = extractCleanText(box, ['blockquote', 'button', '[data-testid="expandable-text-button"]']);
      const text = rawText
        .replace(/\s*(?:\.\.\.|…)\s*more\s*$/i, '')
        .replace(/\s*(?:see more|show translation|see translation|prikaži više|prikaži prijevod)\s*$/i, '')
        .trim();
      if (!text || text.length < 4) continue;

      let cur = box.parentNode || box.parentElement;
      let authorLink = null;
      let stampEl = box;
      for (let d = 0; d < 9 && cur && cur !== document.body; d++) {
        const allLinks = cur.querySelectorAll ? Array.from(cur.querySelectorAll('a[href]')) : [];
        const candidates = allLinks.filter((a) => {
          if (typeof box.contains === 'function' && box.contains(a)) return false;
          const href = String(a.getAttribute ? (a.getAttribute('href') || '') : (a.href || ''));
          if (!href.includes('/in/') && !href.includes('/company/')) return false;
          const txt = String(a.innerText || a.textContent || '').trim();
          if (!txt || txt.length < 2) return false;
          if (isSocialContextLink(a, box)) return false;
          return true;
        });
        if (candidates.length > 0) {
          const preceding = candidates.filter((a) => (
            typeof a.compareDocumentPosition === 'function'
              ? (a.compareDocumentPosition(box) & 4) !== 0
              : false
          ));
          const pool = preceding.length > 0 ? preceding : candidates;
          const bySlug = new Map();
          for (const cand of pool) {
            const cHref = String(cand.getAttribute ? (cand.getAttribute('href') || '') : (cand.href || ''));
            const cName = cleanLiName(String(cand.innerText || cand.textContent || ''));
            const cKey = extractSlugKey(cHref, cName);
            if (!bySlug.has(cKey)) bySlug.set(cKey, cand);
          }
          const distinct = Array.from(bySlug.values());
          authorLink = distinct[distinct.length - 1];
          stampEl = cur;
          break;
        }
        if (cur === root) break;
        cur = cur.parentNode || cur.parentElement;
      }

      if (!authorLink) continue;
      const rawName = String(authorLink.innerText || authorLink.textContent || '');
      const authorName = cleanLiName(rawName);
      if (!authorName || authorName.length < 2 || ignored.has(authorName.toLowerCase())) continue;
      const authorHref = String(authorLink.getAttribute ? (authorLink.getAttribute('href') || '') : (authorLink.href || ''));
      const authorKey = extractSlugKey(authorHref, authorName);

      const before = comments.length;
      pushUnique(stampEl, authorKey, authorName, text);
      if (comments.length > before) expandableCount++;
    }

    if (expandableCount > 0) {
      return {
        ok: true,
        platform,
        url: location.href,
        comments,
        totalRawComments: expandableBoxes.length,
        commentsContainerFound: true,
        hasPickedRoot: Boolean(pickedRoot),
        needsScroll: false,
      };
    }

    // Pass 0 (public /posts/ & classic LinkedIn): Main post (OP).
    const findOutsideComment = (selectors) => {
      for (const sel of selectors) {
        const list = root.querySelectorAll ? Array.from(root.querySelectorAll(sel)) : [];
        const hit = list.find((n) => !n.closest || !n.closest(itemSel));
        if (hit) return hit;
      }
      return null;
    };

    const opBodyNode = findOutsideComment([
      '[data-test-id="main-feed-activity-card__commentary"]',
      '.update-components-update-v2__commentary',
      '.feed-shared-update-v2__description',
      'article .reader-article-content',
      '.article-content__body',
    ]);
    if (opBodyNode) {
      const opLinkNode = findOutsideComment([
        '[data-test-id="main-feed-activity-card__entity-lockup"] a[href*="/in/"]',
        '[data-test-id="main-feed-activity-card__entity-lockup"] a[href*="/company/"]',
        '.update-components-actor__meta-link',
        '.update-components-actor__container-link',
        '.feed-shared-actor__container-link',
        'a[href*="/in/"]',
        'a[href*="/company/"]',
      ]);
      const opNameNode = findOutsideComment([
        '[data-test-id="main-feed-activity-card__entity-lockup"] a[href*="/in/"]',
        '[data-test-id="main-feed-activity-card__entity-lockup"] a[href*="/company/"]',
        '.update-components-actor__title span[aria-hidden="true"]',
        '.update-components-actor__name span[aria-hidden="true"]',
        '.feed-shared-actor__name',
      ]) || opLinkNode;

      const opName = cleanLiName(opNameNode ? (opNameNode.innerText || opNameNode.textContent || '') : '') || 'Post author';
      const opHref = String(opLinkNode ? (opLinkNode.getAttribute('href') || '') : '').trim();
      const opKey = extractSlugKey(opHref, opName);
      const opText = extractCleanText(opBodyNode, ['blockquote', 'button']);
      pushUnique(opBodyNode, opKey, opName, opText);
    }

    // Pass 1: classic / attribute-based LinkedIn comment markup.
    let pass1Count = 0;
    for (const item of items) {
      const own = (sel) => {
        const list = Array.from(item.querySelectorAll(sel));
        return list.find((n) => !n.closest || n.closest(itemSel) === item) || null;
      };

      const nameNode =
        own('a.comment__author') ||
        own('.comments-comment-meta__description-title') ||
        own('.comments-post-meta__name-text span[aria-hidden="true"]') ||
        own('.comments-post-meta__name-text');
      const authorName = cleanLiName(nameNode ? (nameNode.innerText || nameNode.textContent || '') : '');
      if (!authorName || ignored.has(authorName.toLowerCase())) continue;

      const linkNode =
        own('a.comment__author') ||
        own('a.comments-comment-meta__description-container') ||
        own('a.comments-post-meta__actor-link') ||
        own('a[href*="/in/"]') ||
        own('a[href*="/company/"]');
      const href = String(linkNode ? (linkNode.getAttribute('href') || '') : '').trim();
      const authorKey = extractSlugKey(href, authorName);

      const bodyNode =
        own('.comment__text') ||
        own('.comments-comment-item__main-content') ||
        own('.comments-comment-entity__content .update-components-text') ||
        own('.comments-comment-entity__content .attributed-text-segment-list__content') ||
        own('.update-components-text') ||
        own('.feed-shared-main-content--comment');
      if (!bodyNode) continue;

      const text = extractCleanText(bodyNode, ['blockquote', 'button', '.comments-comment-item__see-more-button']);
      const before = comments.length;
      pushUnique(item, authorKey, authorName, text);
      if (comments.length > before) pass1Count++;
    }

    // Pass 2: 2026 obfuscated React LinkedIn DOM structural fallback.
    // Runs whenever Pass 1 found 0 classic comments (even if Pass 0 found the OP post!)
    // OR when the user picked a specific post root.
    if (pass1Count === 0 || pickedRoot) {
      const uiNoiseRe = /^(?:like|comment|repost|send|share|reply|follow|following|connect|show translation|see translation|see more|see reply|see previous replies|\.\.\.\s*more|…\s*more|more|see \d+ more comments?|load more comments?|add a comment\.{0,3}|most relevant|recent|author|autor|promoted|edited|\(edited\)|sviđa mi se|komentiraj|odgovori|prati|prikaži više|prikaži prijevod)$/i;
      const socialHeaderRe = /\b(?:commented|liked this|likes this|reposted|reposted this|celebrates this|loves this|supports this|finds this insightful|funny|je komentirao|se sviđa|je podijelio)\s*$/i;
      const reactionLineRe = /\band\s+\d+\s+others?\s+reacted/i;
      const dupCountLineRe = /^(?:\d+\s*(?:comments?|reposts?|reactions?|likes?|komentara?)\s*)+$/i;
      const isJunkLine = (line) => {
        const s = line.trim();
        if (!s || s.length <= 2) return true;
        if (/^[\d.,+\s•·]+$/.test(s)) return true;
        if (/^(?:\(edited\)\s*)?\d+\s*[hdwmo]\s*$/i.test(s)) return true;
        if (/^[•·]?\s*(?:1st|2nd|3rd\+?)\s*$/i.test(s)) return true;
        if (dupCountLineRe.test(s)) return true;
        if (reactionLineRe.test(s)) return true;
        return uiNoiseRe.test(s);
      };

      const isInlineMention = (link) => {
        const lText = String(link.innerText || link.textContent || '').trim();
        const headerBadgeRe = /[•·]\s*(?:1st|2nd|3rd\+?)|\b(?:Author|Autor)\b/i;
        const proseHost = link.closest ? link.closest('p, [dir="ltr"], [data-testid*="expandable-text"]') : null;
        if (proseHost) {
          const pText = String(proseHost.innerText || proseHost.textContent || '').trim();
          if (pText.length > lText.length + 15 && !headerBadgeRe.test(pText)) return true;
        }
        const parent = link.parentNode;
        if (parent && parent.tagName === 'SPAN') {
          const pText = String(parent.innerText || parent.textContent || '').trim();
          if (pText.length > lText.length + 15 && !headerBadgeRe.test(pText)) return true;
        }
        return false;
      };

      const countAuthorSlugs = (node) => {
        const slugs = new Set();
        const links = node.querySelectorAll ? node.querySelectorAll('a[href*="/in/"], a[href*="/company/"]') : [];
        for (const a of links) {
          if (isInlineMention(a)) continue;
          const t = String(a.innerText || a.textContent || '').trim();
          if (!t || isSocialContextLink(a, null)) continue;
          const m = String(a.getAttribute('href') || '').match(/\/(?:in|company)\/([^/?#]+)/i);
          if (m) slugs.add(m[1].toLowerCase());
        }
        return slugs.size;
      };

      const collectProseLines = (container, authorName) => {
        const nodes = container.querySelectorAll
          ? Array.from(container.querySelectorAll('[data-testid*="expandable-text"], [dir="ltr"], p'))
          : [];
        const lines = [];
        const seenLine = new Set();
        for (const n of nodes) {
          const cloneText = extractCleanText(n, ['blockquote', 'button']);
          if (!cloneText) continue;
          for (const rawLine of cloneText.split('\n')) {
            const line = rawLine.trim();
            if (isJunkLine(line)) continue;
            if (authorName && line.toLowerCase() === authorName.toLowerCase()) continue;
            if (socialHeaderRe.test(line)) continue;
            // Skip short metadata/timestamp lines like "19h •" or "Co-founder • 2nd"
            if (/^\d+\s*[hdwmo]\s*[•·]/i.test(line)) continue;
            if (seenLine.has(line)) continue;
            seenLine.add(line);
            lines.push(line);
          }
        }
        return lines;
      };

      const authorLinks = root.querySelectorAll
        ? Array.from(root.querySelectorAll('a[href*="/in/"], a[href*="/company/"]'))
        : [];
      const seenBlocks = new Set();

      for (const a of authorLinks) {
        if (isInlineMention(a)) continue;
        const href = String(a.getAttribute('href') || '').trim();
        const rawText = String(a.innerText || a.textContent || '').trim();
        if (!rawText || rawText.length > 160) continue;
        if (isSocialContextLink(a, null)) continue;

        const authorName = cleanLiName(rawText);
        if (!authorName || authorName.length < 2 || ignored.has(authorName.toLowerCase())) continue;
        if (/^(?:see more|show translation|follow|like|comment|repost|send)$/i.test(authorName)) continue;

        const authorKey = extractSlugKey(href, authorName);

        // Climb to the HIGHEST ancestor containing only this single author header slug
        // so the full comment/post body is captured without swallowing sibling comments.
        let cur = a.parentNode;
        let chosen = null;
        let depth = 0;
        while (cur && cur !== root && cur !== document.body && depth < 12) {
          const slugCount = countAuthorSlugs(cur);
          if (slugCount > 1) break;
          if (slugCount === 1) chosen = cur;
          cur = cur.parentNode;
          depth++;
        }
        if (!chosen || seenBlocks.has(chosen)) continue;
        seenBlocks.add(chosen);

        // Build set of header/lockup lines from the author link itself to drop them from body.
        const headerLines = new Set(
          rawText
            .split('\n')
            .map((l) => l.trim().toLowerCase())
            .filter(Boolean),
        );
        headerLines.add(authorName.toLowerCase());

        // Prefer structured prose nodes first (cleanly omits author header and UI chrome).
        const bodyLines = [];
        const proseLines = collectProseLines(chosen, authorName);
        if (proseLines.length > 0) {
          for (const line of proseLines) {
            if (!headerLines.has(line.toLowerCase())) bodyLines.push(line);
          }
        } else {
          // Fallback: tag-agnostic extraction for plain <span>/<div> LinkedIn 2026 comments.
          const rawContainerText = extractCleanText(chosen, ['blockquote', 'button']);
          const seenLine = new Set();
          for (const rLine of rawContainerText.split('\n')) {
            let line = rLine.trim().replace(/\s*(?:\.\.\.|…)\s*more\s*$/i, '').trim();
            if (!line || isJunkLine(line)) continue;
            if (headerLines.has(line.toLowerCase())) continue;
            if (socialHeaderRe.test(line)) continue;
            if (/^\d+\s*[hdwmo]\s*[•·]/i.test(line)) continue;
            if (seenLine.has(line)) continue;
            seenLine.add(line);
            bodyLines.push(line);
          }
        }

        const filtered = bodyLines.filter((l, idx) => {
          if (/^.+\s*[•·]\s*(?:1st|2nd|3rd\+?)\s*$/i.test(l)) return false;
          // Drop leading one-line author job headline when actual post/comment prose follows.
          if (idx === 0 && bodyLines.length > 1 && /\s\|\s|\s@\s/.test(l) && l.length < 180) return false;
          return true;
        });
        const text = filtered.join('\n\n').trim();
        if (text.length < 8) continue;

        pushUnique(chosen, authorKey, authorName, text);
      }
      totalRawComments = Math.max(totalRawComments, comments.length);
    }

    return {
      ok: true,
      platform,
      url: location.href,
      comments,
      totalRawComments,
      commentsContainerFound: Boolean(pickedRoot || document.querySelector('.comments-comments-list, .social-details-social-activity')) || comments.length > 0,
      hasPickedRoot: Boolean(pickedRoot),
      needsScroll: comments.length === 0,
    };
  }

  if (platform === 'facebook') {
    const findActiveFbDialog = () => {
      const dialogs = document.querySelectorAll ? Array.from(document.querySelectorAll('[role="dialog"]')) : [];
      const matches = dialogs.filter((d) => {
        if (!d || d.hidden) return false;
        if (d.getAttribute && d.getAttribute('aria-hidden') === 'true') return false;
        if (typeof d.getBoundingClientRect === 'function') {
          const r = d.getBoundingClientRect();
          if (r && (r.width < 260 || r.height < 200)) return false;
        }
        return Boolean(d.querySelector && d.querySelector('[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'));
      });
      return matches.length > 0 ? matches[matches.length - 1] : null;
    };

    const pickedRoot = document.querySelector('[data-stellar-sab-root="1"]');
    const activeDialog = findActiveFbDialog();
    const pickedInsideDialog = Boolean(
      activeDialog && pickedRoot && typeof activeDialog.contains === 'function' && activeDialog.contains(pickedRoot),
    );
    const isScopedThread = Boolean(pickedRoot || activeDialog);
    const root = (activeDialog && !pickedInsideDialog) ? activeDialog : (pickedRoot || document);
    const commentLabelRe = /\b(?:comment|reply|answer|komentar|odgovor)\b/i;
    const fbNoiseRe = /^(?:like|reply|share|comment|see more|see less|see translation|view more comments?|view all \d+ replies?|top fan|author|autor|edited|follow|following|send|hide|report|sviđa mi se|odgovori|podijeli|komentiraj|prikaži više|prikaži manje|prikaži prijevod|uredjeno|uređeno)$/i;

    const ownsPostMessage = (el) => {
      if (!el || !el.querySelectorAll) return false;
      const msgs = Array.from(el.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"]'));
      return msgs.some((m) => !m.closest || m.closest('[role="article"]') === el);
    };

    const isCommentArticle = (el) => {
      if (!el) return false;
      const aria = String(el.getAttribute ? (el.getAttribute('aria-label') || '') : '');
      if (commentLabelRe.test(aria)) return true;
      const parentArticle = el.parentNode && el.parentNode.closest ? el.parentNode.closest('[role="article"]') : null;
      if (parentArticle) return true;
      if (isScopedThread && !ownsPostMessage(el)) return true;
      return false;
    };

    const authorFromAria = (aria) => {
      const m = String(aria || '').match(/^(?:comment|reply|answer|komentar|odgovor)\s+(?:by|od)\s+(.+?)(?:\s+to\s+.+|\s+\d+\s*(?:s|m|h|d|w|y|sec|min|hr|day|wk|ago)|$)/i);
      return m ? m[1].trim() : '';
    };

    const extractFbKey = (href, name) => {
      const raw = String(href || '').trim();
      const groupUserMatch = raw.match(/\/groups\/[^/?#]+\/user\/(\d+)/i);
      if (groupUserMatch) return `fb:${groupUserMatch[1]}`;
      const idMatch = raw.match(/[?&]id=(\d+)/);
      if (idMatch) return `fb:${idMatch[1]}`;
      const pathMatch = raw.match(/facebook\.com\/(?:people\/[^/]+\/(\d+)|([^/?#]+))/i) || raw.match(/^\/(?:people\/[^/]+\/(\d+)|([^/?#]+))/i);
      const slug = pathMatch ? (pathMatch[1] || pathMatch[2] || '').toLowerCase() : '';
      if (slug && slug !== 'profile.php' && slug !== 'groups' && slug !== 'permalink.php' && slug !== 'story.php') {
        return `fb:${slug}`;
      }
      return `fb-name:${String(name || '').toLowerCase()}`;
    };

    const seenPair = new Set();
    const pushUnique = (targetEl, authorKey, authorName, text) => {
      const sig = `${authorKey}::${text}`;
      if (!text || seenPair.has(sig)) return;
      seenPair.add(sig);
      if (targetEl && targetEl.setAttribute) {
        targetEl.setAttribute('data-stellar-sab-author', authorKey);
      }
      comments.push({ authorKey, authorName, text });
    };

    const isFbJunkLine = (line, authorName) => {
      const s = line.trim();
      if (!s || s.length <= 1) return true;
      if (/^[\d.,+\s·•]+$/.test(s)) return true;
      if (/^\d+\s*[smhdwy]\s*$/i.test(s)) return true;
      if (authorName && s.toLowerCase() === authorName.toLowerCase()) return true;
      return fbNoiseRe.test(s);
    };

    const isFbGroupLink = (href) => {
      const raw = String(href || '').trim();
      return /\/groups\/[^/?#]+\/?(?:[?#].*)?$/i.test(raw) && !/\/user\//i.test(raw);
    };

    const isFbNonAuthorLink = (href) => {
      const raw = String(href || '').trim().toLowerCase();
      if (!raw) return false;
      if (raw.includes('l.facebook.com')) return true;
      return /\/(?:hashtag|watch|reel|photo|events|marketplace|permalink\.php|story\.php|posts)(?:\/|[?#]|$)/i.test(raw);
    };

    const findFbAuthorLink = (scope, excludeNode) => {
      if (!scope || !scope.querySelectorAll) return null;
      const links = Array.from(scope.querySelectorAll('h2 a, h3 a, h4 a, strong a, a[role="link"]'));
      const candidates = links.filter((a) => {
        if (excludeNode && typeof excludeNode.contains === 'function' && excludeNode.contains(a)) return false;
        const href = String(a.getAttribute ? (a.getAttribute('href') || '') : '');
        if (isFbNonAuthorLink(href)) return false;
        const t = String(a.innerText || a.textContent || '').split('\n')[0].trim();
        if (!t || t.length < 2 || t.length > 80) return false;
        if (/^\d+\s*[smhdwy]$/i.test(t) || fbNoiseRe.test(t)) return false;
        return true;
      });
      if (candidates.length === 0) return null;
      const preceding = excludeNode
        ? candidates.filter((a) => (
          typeof a.compareDocumentPosition === 'function'
            ? (a.compareDocumentPosition(excludeNode) & 4) !== 0
            : false
        ))
        : [];
      const pool = preceding.length > 0 ? preceding : candidates;
      const nonGroup = pool.find((a) => !isFbGroupLink(a.getAttribute ? (a.getAttribute('href') || '') : ''));
      return nonGroup || pool[0];
    };

    // Pass 0: Main post (OP) messages outside comment articles.
    // On logged-in 2026 Facebook feeds, posts are often NOT wrapped in [role="article"],
    // so walk up from msg to find the enclosing post's author link outside msg.
    const msgNodes = root.querySelectorAll
      ? Array.from(root.querySelectorAll('[data-ad-preview="message"], [data-ad-comet-preview="message"]'))
      : [];
    for (const msg of msgNodes) {
      const encArticle = msg.closest ? msg.closest('[role="article"]') : null;
      if (encArticle && isCommentArticle(encArticle)) continue;

      let authorLink = null;
      let stampEl = msg;
      if (encArticle) {
        authorLink = findFbAuthorLink(encArticle, msg);
        stampEl = encArticle;
      } else {
        let cur = msg.parentNode || msg.parentElement;
        for (let d = 0; d < 10 && cur && cur !== document.body; d++) {
          const hit = findFbAuthorLink(cur, msg);
          if (hit) {
            authorLink = hit;
            stampEl = cur;
            break;
          }
          if (cur === root) break;
          cur = cur.parentNode || cur.parentElement;
        }
      }

      const opName = String(authorLink ? (authorLink.innerText || authorLink.textContent || '') : '')
        .split('\n')[0]
        .trim() || 'Post author';
      const opHref = authorLink ? (authorLink.getAttribute('href') || '') : '';
      const opKey = extractFbKey(opHref, opName);
      const rawText = extractCleanText(msg, ['blockquote', 'button']);
      const opText = rawText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => !isFbJunkLine(l, opName))
        .join('\n')
        .trim();
      pushUnique(stampEl, opKey, opName, opText);
    }

    // Pass 1: Comments and nested replies ([role="article"]).
    const articles = root.querySelectorAll ? Array.from(root.querySelectorAll('[role="article"]')) : [];
    const commentArticles = articles.filter((a) => isCommentArticle(a));
    totalRawComments = commentArticles.length + msgNodes.length;

    for (const item of commentArticles) {
      const ownAll = (sel) => {
        const list = item.querySelectorAll ? Array.from(item.querySelectorAll(sel)) : [];
        return list.filter((n) => !n.closest || n.closest('[role="article"]') === item);
      };

      const links = ownAll('a[role="link"], a[href]');
      const authorLink = links.find((a) => {
        const t = String(a.innerText || a.textContent || '').trim();
        if (!t || t.length > 80) return false;
        if (/^\d+\s*[smhdwy]$/i.test(t) || fbNoiseRe.test(t)) return false;
        return true;
      }) || null;

      const aria = String(item.getAttribute ? (item.getAttribute('aria-label') || '') : '');
      const authorName = String(authorLink ? (authorLink.innerText || authorLink.textContent || '') : '').split('\n')[0].trim()
        || authorFromAria(aria);
      if (!authorName || ignored.has(authorName.toLowerCase())) continue;

      const href = authorLink ? (authorLink.getAttribute('href') || '') : '';
      const authorKey = extractFbKey(href, authorName);

      const textNodes = ownAll('[dir="auto"]');
      const lines = [];
      const seenLine = new Set();
      for (const n of textNodes) {
        const raw = extractCleanText(n, ['blockquote', 'button']);
        for (const rLine of raw.split('\n')) {
          const line = rLine.trim();
          if (isFbJunkLine(line, authorName)) continue;
          if (seenLine.has(line)) continue;
          seenLine.add(line);
          lines.push(line);
        }
      }
      const text = lines.join('\n').trim();
      pushUnique(item, authorKey, authorName, text);
    }

    return {
      ok: true,
      platform,
      url: location.href,
      comments,
      totalRawComments,
      commentsContainerFound: Boolean(pickedRoot || activeDialog || articles.length > 0 || msgNodes.length > 0),
      hasPickedRoot: Boolean(pickedRoot || activeDialog),
      needsScroll: comments.length === 0,
    };
  }

  if (platform === 'youtube') {
    const container =
      document.querySelector('#comments') ||
      document.querySelector('ytd-comments') ||
      document;
    const viewModels = container.querySelectorAll
      ? Array.from(container.querySelectorAll('ytd-comment-view-model'))
      : [];
    const items = viewModels.length > 0
      ? viewModels
      : (container.querySelectorAll ? Array.from(container.querySelectorAll('ytd-comment-renderer')) : []);
    totalRawComments = items.length;

    const seenPair = new Set();
    for (const el of items) {
      const authorEl = el.querySelector
        ? (el.querySelector('#author-text') || el.querySelector('a[href^="/@"], a[href^="/channel/"]'))
        : null;
      const authorName = String(authorEl ? (authorEl.innerText || authorEl.textContent || '') : '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!authorName || ignored.has(authorName.toLowerCase())) continue;

      const href = String(authorEl && authorEl.getAttribute ? (authorEl.getAttribute('href') || '') : '').trim();
      const handleMatch = href.match(/\/@([^/?#]+)/i);
      const channelMatch = href.match(/\/channel\/([^/?#]+)/i);
      const authorKey = handleMatch
        ? `yt:${handleMatch[1].toLowerCase()}`
        : channelMatch
          ? `yt:${channelMatch[1].toLowerCase()}`
          : `yt-name:${authorName.toLowerCase()}`;

      const bodyNode = el.querySelector ? el.querySelector('#content-text') : null;
      const text = extractCleanText(bodyNode, ['blockquote']);
      if (!text) continue;

      const sig = `${authorKey}::${text}`;
      if (seenPair.has(sig)) continue;
      seenPair.add(sig);

      if (el.setAttribute) el.setAttribute('data-stellar-sab-author', authorKey);
      comments.push({ authorKey, authorName, text });
    }

    return {
      ok: true,
      platform,
      url: location.href,
      comments,
      totalRawComments,
      commentsContainerFound: Boolean(document.querySelector('#comments, ytd-comments')),
      needsScroll: comments.length === 0,
    };
  }

  return {
    ok: false,
    platform,
    url: location.href,
    comments: [],
    totalRawComments: 0,
    commentsContainerFound: false,
    needsScroll: false,
  };
}

// Executed inside the active tab to scroll to and briefly highlight one author's comments.
// MUST remain completely self-contained.
export function highlightAuthorCommentsInTab(authorKey) {
  const prev = document.querySelectorAll('[data-stellar-sab-hl="1"]');
  for (const el of prev) {
    el.style.outline = '';
    el.style.outlineOffset = '';
    el.style.backgroundColor = '';
    el.removeAttribute('data-stellar-sab-hl');
  }

  const all = Array.from(document.querySelectorAll('[data-stellar-sab-author]'));
  const matches = all.filter((el) => el.getAttribute('data-stellar-sab-author') === authorKey);
  if (matches.length === 0) return { ok: true, count: 0 };

  for (const el of matches) {
    el.style.outline = '2px solid #38bdf8';
    el.style.outlineOffset = '3px';
    el.style.backgroundColor = 'rgba(56, 189, 248, 0.08)';
    el.setAttribute('data-stellar-sab-hl', '1');
  }

  if (typeof matches[0].scrollIntoView === 'function') {
    matches[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  setTimeout(() => {
    for (const el of matches) {
      if (el.getAttribute('data-stellar-sab-hl') === '1') {
        el.style.outline = '';
        el.style.outlineOffset = '';
        el.style.backgroundColor = '';
        el.removeAttribute('data-stellar-sab-hl');
      }
    }
  }, 3500);

  return { ok: true, count: matches.length };
}

// Executed inside the active LinkedIn tab to let the user pick a specific post
// card (including all of its loaded comments) as the Spot-a-bot thread root.
// MUST remain completely self-contained.
export function startPostPickerInTab(labels) {
  const HOST_ID = '__stellar_sab_post_picker_host__';
  const CANCEL_EVENT = '__stellar_sab_picker_cancel__';
  if (document.getElementById(HOST_ID)) {
    window.dispatchEvent(new CustomEvent(CANCEL_EVENT));
    return { cancelled: true };
  }

  const hintText = labels?.hint || '↑/↓ resize | Click post | Esc';
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483640;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    [hidden] { display: none !important; }
    .box {
      position: fixed;
      border: 2px solid #38bdf8;
      background: rgba(56, 189, 248, 0.12);
      border-radius: 8px;
      pointer-events: none;
      transition: top 60ms ease-out, left 60ms ease-out, width 60ms ease-out, height 60ms ease-out;
      box-shadow: 0 0 0 1px rgba(10, 14, 23, 0.65);
    }
    .pill {
      position: fixed;
      background: #0a0e17;
      color: #f8fafc;
      border: 1px solid #38bdf8;
      border-radius: 999px;
      padding: 4px 10px;
      font: 600 12px/1.3 "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif;
      white-space: nowrap;
      pointer-events: none;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .pill .kind {
      color: #0a0e17;
      background: #38bdf8;
      border-radius: 999px;
      padding: 1px 7px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
  `;
  const box = document.createElement('div');
  box.className = 'box';
  box.hidden = true;
  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.hidden = true;
  const kindEl = document.createElement('span');
  kindEl.className = 'kind';
  kindEl.textContent = 'POST';
  const hintEl = document.createElement('span');
  hintEl.textContent = hintText;
  pill.append(kindEl, hintEl);
  shadow.append(style, box, pill);
  document.documentElement.append(host);

  let currentEl = null;
  let lastPointer = null;

  const isPostCard = (el) => {
    if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return false;
    if (el.matches && el.matches('[data-urn^="urn:li:activity:"], [data-id^="urn:li:activity:"], [data-view-name="feed-full-update"], .feed-shared-update-v2, .main-feed-activity-card, [role="listitem"], [aria-posinset], [data-pagelet^="FeedUnit"]')) {
      return true;
    }
    if (el.matches && el.matches('[role="dialog"]')) {
      if (el.querySelector && el.querySelector('[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
        return true;
      }
    }
    if (el.matches && el.matches('[role="article"]')) {
      const aria = String(el.getAttribute ? (el.getAttribute('aria-label') || '') : '');
      if (!/^(?:comment|reply|komentar|odgovor)\b/i.test(aria)) {
        if (el.querySelector && el.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
          return true;
        }
      }
    }
    const r = el.getBoundingClientRect();
    if (r.width < 280 || r.height < 120) return false;
    const hasAuthor = Boolean(el.querySelector && el.querySelector('a[href*="/in/"], a[href*="/company/"]'));
    const hasFbMessage = Boolean(el.querySelector && el.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]'));
    if (!hasAuthor && !hasFbMessage) return false;
    const btns = el.querySelectorAll ? Array.from(el.querySelectorAll('button, [role="button"]')) : [];
    let hasLike = false;
    let hasComment = false;
    for (const b of btns) {
      const txt = String(b.innerText || b.getAttribute('aria-label') || '').toLowerCase();
      if (/\blike\b|sviđa/.test(txt)) hasLike = true;
      if (/\bcomment\b|koment/.test(txt)) hasComment = true;
    }
    return hasLike && hasComment;
  };

  const snapToPost = (raw) => {
    let cur = raw;
    let fallback = raw;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isPostCard(cur)) return cur;
      if (cur.getBoundingClientRect && cur.getBoundingClientRect().height >= 120) {
        fallback = cur;
      }
      cur = cur.parentElement;
    }
    return fallback;
  };

  const draw = (el) => {
    if (!el) {
      box.hidden = true;
      pill.hidden = true;
      return;
    }
    const r = el.getBoundingClientRect();
    box.style.top = `${Math.max(0, r.top)}px`;
    box.style.left = `${Math.max(0, r.left)}px`;
    box.style.width = `${Math.max(0, r.width)}px`;
    box.style.height = `${Math.max(0, r.height)}px`;
    box.hidden = false;

    const pillTop = r.top > 36 ? r.top - 32 : Math.max(8, r.top + 8);
    pill.style.top = `${pillTop}px`;
    pill.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, r.left))}px`;
    pill.hidden = false;
  };

  const cleanup = () => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener(CANCEL_EVENT, onCancel);
    host.remove();
  };

  const onCancel = () => {
    cleanup();
    try {
      chrome.runtime.sendMessage({ type: 'SAB_POST_PICKER_CANCELLED' });
    } catch {
      // ignore
    }
  };

  const onMove = (e) => {
    lastPointer = e.target;
    const snapped = snapToPost(e.target);
    if (snapped !== currentEl) {
      currentEl = snapped;
      draw(currentEl);
    }
  };

  const onClick = (e) => {
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    const target = currentEl || snapToPost(e.target);
    if (target) {
      const prev = document.querySelectorAll('[data-stellar-sab-root]');
      for (const n of prev) n.removeAttribute('data-stellar-sab-root');
      target.setAttribute('data-stellar-sab-root', '1');
    }
    cleanup();
    try {
      chrome.runtime.sendMessage({ type: 'SAB_POST_PICKED', sourceUrl: location.href });
    } catch {
      // ignore
    }
  };

  const onKey = (e) => {
    if (!e.isTrusted) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === 'ArrowUp' && currentEl?.parentElement && currentEl.parentElement !== document.body) {
      e.preventDefault();
      e.stopPropagation();
      currentEl = currentEl.parentElement;
      draw(currentEl);
    } else if (e.key === 'ArrowDown' && lastPointer && currentEl) {
      e.preventDefault();
      e.stopPropagation();
      let step = lastPointer;
      while (step && step.parentElement && step.parentElement !== currentEl) {
        step = step.parentElement;
      }
      if (step && step.parentElement === currentEl) {
        currentEl = step;
        draw(currentEl);
      }
    }
  };

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener(CANCEL_EVENT, onCancel);
  return { active: true };
}

// Executed inside the active tab to click one round of "load more comments",
// "load more replies", and "read more" controls before scraping.
// MUST remain completely self-contained.
export function expandThreadStepInTab(platform, round = 0) {
  const isVisible = (el) => {
    if (!el || el.hidden || el.disabled) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (r && (r.width <= 0 || r.height <= 0)) return false;
    }
    return true;
  };

  const isSafeTarget = (el) => {
    if (!el) return false;
    if (el.tagName === 'A') {
      const href = String(el.getAttribute ? (el.getAttribute('href') || '') : '').trim();
      if (href && !href.startsWith('#') && !/^javascript:/i.test(href)) return false;
    }
    return true;
  };

  const safeClick = (el, oneShot = false) => {
    if (!isVisible(el) || !isSafeTarget(el)) return false;
    if (oneShot && el.getAttribute && el.getAttribute('data-stellar-sab-exp') === '1') return false;
    if (oneShot && el.setAttribute) el.setAttribute('data-stellar-sab-exp', '1');
    if (typeof el.click === 'function') {
      el.click();
      return true;
    }
    return false;
  };

  const textOf = (el) => String(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();

  if (platform === 'index_hr') {
    const container =
      document.querySelector('#comments-entry') ||
      document.querySelector('.portal-comments-container') ||
      document.querySelector('#comments-container');
    if (!container) return { ok: true, clicked: 0, scrolled: false, loadedCount: 0 };

    const holders = container.querySelectorAll ? container.querySelectorAll('.comment-holder') : [];
    if (holders.length === 0) {
      const cText = textOf(container);
      if (/\bkomentari\s*\(\s*0\s*\)|trenutno nema komentara/i.test(cText)) {
        return { ok: true, clicked: 0, scrolled: false, loadedCount: 0 };
      }
      if (typeof container.scrollIntoView === 'function') container.scrollIntoView({ block: 'center' });
      return { ok: true, clicked: 0, scrolled: true, loadedCount: 0 };
    }

    let clicked = 0;
    const maxClicks = 10;
    const moreComments = container.querySelectorAll ? Array.from(container.querySelectorAll('.btn-load-more-comments')) : [];
    for (const btn of moreComments) {
      if (clicked >= maxClicks) break;
      if (safeClick(btn, false)) clicked++;
    }

    const moreReplies = container.querySelectorAll ? Array.from(container.querySelectorAll('.btn-load-replies')) : [];
    for (const btn of moreReplies) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (/sakrij|manje|hide|less/i.test(txt)) continue;
      if (safeClick(btn, false)) clicked++;
    }

    const readMore = container.querySelectorAll ? Array.from(container.querySelectorAll('.comment-read-more')) : [];
    for (const btn of readMore) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (!/pročitaj|procitaj|više|vise|more/i.test(txt) || /manje|less/i.test(txt)) continue;
      if (safeClick(btn, true)) clicked++;
    }

    return { ok: true, clicked, scrolled: false, loadedCount: holders.length };
  }

  if (platform === 'linkedin') {
    const pickedRoot = document.querySelector('[data-stellar-sab-root="1"]');
    let root = pickedRoot || null;
    if (!root) {
      try {
        const urn = new URL(location.href).searchParams.get('highlightedUpdateUrn');
        if (urn) {
          const allUrns = Array.from(document.querySelectorAll('[data-urn], [data-id]'));
          root = allUrns.find((n) => n.getAttribute('data-urn') === urn || n.getAttribute('data-id') === urn) || null;
        }
      } catch {
        root = null;
      }
    }
    if (!root && /^\/feed(?:\/|$)/.test(location.pathname || '')) {
      const feedCount = document.querySelectorAll ? document.querySelectorAll('[data-testid="expandable-text-box"]').length : 0;
      return { ok: true, clicked: 0, scrolled: false, skippedFeed: true, loadedCount: feedCount };
    }
    if (!root) root = document;

    const liLoadRe = /^(?:load more comments?|see more comments?|show more comments?|see previous replies|load previous replies|see more replies|show more replies|see reply|see \d+ more (?:comments?|replies)|učitaj više komentara|prikaži prethodne odgovore)$/i;
    const liMoreRe = /^(?:(?:\.\.\.|…)\s*more|see more|prikaži više)$/i;
    let clicked = 0;
    const maxClicks = 8;

    const testBtns = root.querySelectorAll ? Array.from(root.querySelectorAll('[data-testid="expandable-text-button"]')) : [];
    for (const btn of testBtns) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (/less|manje/i.test(txt)) continue;
      if (safeClick(btn, true)) clicked++;
    }

    const buttons = root.querySelectorAll ? Array.from(root.querySelectorAll('button, [role="button"]')) : [];
    for (const btn of buttons) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (!txt || txt.length > 60) continue;
      if (liLoadRe.test(txt)) {
        if (safeClick(btn, false)) clicked++;
      } else if (liMoreRe.test(txt)) {
        if (safeClick(btn, true)) clicked++;
      }
    }

    const loadedCount = root.querySelectorAll
      ? root.querySelectorAll('[data-testid="expandable-text-box"], article.comments-comment-entity, article.comments-comment-item, .comment.comment-with-action').length
      : 0;
    return { ok: true, clicked, scrolled: false, loadedCount };
  }

  if (platform === 'reddit') {
    const rdLoadRe = /^(?:view more comments?|load more comments?|more replies|\d+\s+more repl(?:y|ies)|show more replies)$/i;
    const rdMoreRe = /^(?:read more|see more)$/i;
    let clicked = 0;
    const maxClicks = 8;

    const buttons = document.querySelectorAll ? Array.from(document.querySelectorAll('button, [role="button"]')) : [];
    for (const btn of buttons) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (!txt || txt.length > 60) continue;
      if (rdLoadRe.test(txt)) {
        if (safeClick(btn, false)) clicked++;
      } else if (rdMoreRe.test(txt)) {
        if (safeClick(btn, true)) clicked++;
      }
    }

    const loadedCount = document.querySelectorAll
      ? document.querySelectorAll('shreddit-comment, .commentarea .thing.comment').length
      : 0;
    return { ok: true, clicked, scrolled: false, loadedCount };
  }

  if (platform === 'facebook') {
    const findActiveFbDialog = () => {
      const dialogs = document.querySelectorAll ? Array.from(document.querySelectorAll('[role="dialog"]')) : [];
      const matches = dialogs.filter((d) => {
        if (!d || d.hidden) return false;
        if (d.getAttribute && d.getAttribute('aria-hidden') === 'true') return false;
        if (typeof d.getBoundingClientRect === 'function') {
          const r = d.getBoundingClientRect();
          if (r && (r.width < 260 || r.height < 200)) return false;
        }
        return Boolean(d.querySelector && d.querySelector('[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'));
      });
      return matches.length > 0 ? matches[matches.length - 1] : null;
    };

    const pickedRoot = document.querySelector('[data-stellar-sab-root="1"]');
    const activeDialog = findActiveFbDialog();
    const pickedInsideDialog = Boolean(
      activeDialog && pickedRoot && typeof activeDialog.contains === 'function' && activeDialog.contains(pickedRoot),
    );
    if (!pickedRoot && !activeDialog && (location.pathname || '') === '/') {
      const feedCount = document.querySelectorAll ? document.querySelectorAll('[role="article"]').length : 0;
      return { ok: true, clicked: 0, scrolled: false, skippedFeed: true, loadedCount: feedCount };
    }
    const root = (activeDialog && !pickedInsideDialog) ? activeDialog : (pickedRoot || document);
    const fbLoadRe = /^(?:view\s+(?:all\s+)?(?:\d+\s+)?(?:more|previous)\s+(?:comments?|replies|answers?)|view\s+(?:all\s+)?\d+\s+(?:more\s+)?(?:comments?|repl(?:y|ies)|answers?)|prikaži\s+(?:sve\s+)?(?:\d+\s+)?(?:više|prethodne?|još)?\s*(?:komentara?|odgovor[ae]?))$/i;
    const fbMoreRe = /^(?:see more|prikaži više)$/i;
    let clicked = 0;
    const maxClicks = 8;

    const buttons = root.querySelectorAll ? Array.from(root.querySelectorAll('button, [role="button"]')) : [];
    for (const btn of buttons) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (!txt || txt.length > 60) continue;
      if (fbLoadRe.test(txt)) {
        if (safeClick(btn, false)) clicked++;
      } else if (fbMoreRe.test(txt)) {
        if (safeClick(btn, true)) clicked++;
      }
    }

    const loadedCount = root.querySelectorAll
      ? root.querySelectorAll('[role="article"], [data-ad-preview="message"], [data-ad-comet-preview="message"]').length
      : 0;
    return { ok: true, clicked, scrolled: false, loadedCount };
  }

  if (platform === 'youtube') {
    const container =
      document.querySelector('#comments') ||
      document.querySelector('ytd-comments');
    if (!container) return { ok: true, clicked: 0, scrolled: false, loadedCount: 0 };

    if (round === 0 && container.removeAttribute) {
      container.removeAttribute('data-stellar-sab-scrolls');
    }

    const items = container.querySelectorAll
      ? container.querySelectorAll('ytd-comment-view-model, ytd-comment-renderer')
      : [];
    if (items.length === 0) {
      const cText = textOf(container);
      if (/comments are turned off|komentari su isključeni|\b0\s+(?:comments?|komentara)\b/i.test(cText)) {
        return { ok: true, clicked: 0, scrolled: false, loadedCount: 0 };
      }
      if (typeof container.scrollIntoView === 'function') container.scrollIntoView({ block: 'center' });
      return { ok: true, clicked: 0, scrolled: true, loadedCount: 0 };
    }

    let clicked = 0;
    const maxClicks = 20;

    const readMoreBtns = container.querySelectorAll
      ? Array.from(container.querySelectorAll('ytd-expander #more, tp-yt-paper-button#more'))
      : [];
    for (const btn of readMoreBtns) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (/less|manje/i.test(txt)) continue;
      if (safeClick(btn, true)) clicked++;
    }

    const moreReplyBtns = container.querySelectorAll
      ? Array.from(container.querySelectorAll('#more-replies button, #more-replies-sub-thread button'))
      : [];
    for (const btn of moreReplyBtns) {
      if (clicked >= maxClicks) break;
      const txt = textOf(btn);
      if (/hide|sakrij|less|manje/i.test(txt)) continue;
      const hostRenderer = btn.closest ? btn.closest('ytd-comment-replies-renderer') : null;
      if (hostRenderer && hostRenderer.getAttribute && hostRenderer.getAttribute('data-stellar-sab-exp') === '1') {
        continue;
      }
      if (safeClick(btn, true)) {
        if (hostRenderer && hostRenderer.setAttribute) hostRenderer.setAttribute('data-stellar-sab-exp', '1');
        clicked++;
      }
    }

    const contBtns = container.querySelectorAll
      ? Array.from(container.querySelectorAll('ytd-comment-replies-renderer ytd-continuation-item-renderer button'))
      : [];
    for (const btn of contBtns) {
      if (clicked >= maxClicks) break;
      if (safeClick(btn, false)) clicked++;
    }

    if (clicked === 0) {
      const scrollsDone = Number(container.getAttribute ? (container.getAttribute('data-stellar-sab-scrolls') || 0) : 0);
      const topConts = container.querySelectorAll
        ? Array.from(container.querySelectorAll('ytd-continuation-item-renderer'))
          .filter((el) => !el.closest || !el.closest('ytd-comment-replies-renderer'))
        : [];
      if (topConts.length > 0 && scrollsDone < 4) {
        if (container.setAttribute) container.setAttribute('data-stellar-sab-scrolls', String(scrollsDone + 1));
        const target = topConts[topConts.length - 1];
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'center' });
        } else if (typeof window !== 'undefined' && typeof window.scrollTo === 'function' && typeof document !== 'undefined' && document.documentElement) {
          window.scrollTo(0, document.documentElement.scrollHeight);
        }
        return { ok: true, clicked: 0, scrolled: true, loadedCount: items.length };
      }
    }

    return { ok: true, clicked, scrolled: false, loadedCount: items.length };
  }

  const hnCount = document.querySelectorAll ? document.querySelectorAll('tr.athing.comtr').length : 0;
  return { ok: true, clicked: 0, scrolled: false, loadedCount: hnCount };
}

// Interactive DIV Box Picker with social-network post/comment snapping.
// Note: startDivPickerInTab() is serialized by chrome.scripting.executeScript,
// so everything it calls at runtime MUST live inside startDivPickerInTab().

const SOCIAL_SELECTOR_RULES = [
  {
    match: /(^|\.)facebook\.com$/i,
    post: ['[data-ad-preview="message"]', '[data-ad-comet-preview="message"]'],
    comment: [],
  },
  {
    match: /(^|\.)reddit\.com$/i,
    post: ['shreddit-post [slot="text-body"]', '[id$="-post-rtjson-content"]', '.expando .usertext-body .md'],
    comment: ['shreddit-comment [slot="comment"]', '[data-testid="comment"]', '.comment .usertext-body .md'],
  },
  {
    match: /(^|\.)(x|twitter)\.com$/i,
    post: ['[data-testid="tweetText"]', '[data-testid="longformRichTextComponent"]'],
    comment: [],
  },
  {
    match: /(^|\.)linkedin\.com$/i,
    post: ['.feed-shared-update-v2__description', '.update-components-text', '.attributed-text-segment-list__content'],
    comment: ['.comments-comment-item__main-content', '.comments-comment-entity__content'],
  },
  {
    match: /(^|\.)youtube\.com$/i,
    post: ['#description-inline-expander'],
    comment: ['#content-text'],
  },
  {
    match: /(^|\.)bsky\.app$/i,
    post: ['[data-testid="postText"]'],
    comment: [],
  },
  {
    match: /(^|\.)news\.ycombinator\.com$/i,
    post: ['.toptext'],
    comment: ['.commtext'],
  },
  {
    match: /.*/,
    post: ['.status__content__text', '.e-content'],
    comment: [],
  },
];

export function socialSelectorsForHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  const matched = SOCIAL_SELECTOR_RULES.filter((r) => r.match.test(host));
  return {
    post: matched.flatMap((r) => r.post),
    comment: matched.flatMap((r) => r.comment),
  };
}

export function cleanPickedText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t\u00A0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\s+(?:See more|See less|Show more|Show less|Prikaži više|Prikaži manje|…\s*more)\s*$/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function startDivPickerInTab(labels) {
  const HOST_ID = '__stellar_div_picker_host__';
  const CANCEL_EVENT = '__stellar_picker_cancel__';
  if (document.getElementById(HOST_ID)) {
    window.dispatchEvent(new CustomEvent(CANCEL_EVENT));
    return { cancelled: true };
  }

  const hintText = labels?.hint || '↑/↓ resize | Click | Esc';
  const wordsSuffix = labels?.wordsLabel || 'words';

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
      border-radius: 6px;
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
    .pill .count {
      color: #38bdf8;
      font-family: "Fira Code", Consolas, monospace;
    }
    .pill .hint {
      color: #94a3b8;
      font-weight: 500;
    }
  `;

  const box = document.createElement('div');
  box.className = 'box';
  box.hidden = true;

  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.hidden = true;
  const kindSpan = document.createElement('span');
  kindSpan.className = 'kind';
  const countSpan = document.createElement('span');
  countSpan.className = 'count';
  const hintSpan = document.createElement('span');
  hintSpan.className = 'hint';
  hintSpan.textContent = hintText;
  pill.append(kindSpan, countSpan, hintSpan);

  shadow.append(style, box, pill);
  document.documentElement.appendChild(host);

  const hostname = location.hostname.toLowerCase();
  const isFacebook = /(^|\.)facebook\.com$/.test(hostname);
  const isSocialThread = isFacebook || /(^|\.)(reddit|linkedin)\.com$/.test(hostname);
  const siteRules = [
    { match: /(^|\.)facebook\.com$/, post: ['[data-ad-preview="message"]', '[data-ad-comet-preview="message"]'], comment: [] },
    { match: /(^|\.)reddit\.com$/, post: ['shreddit-post [slot="text-body"]', '[id$="-post-rtjson-content"]', '.expando .usertext-body .md'], comment: ['shreddit-comment [slot="comment"]', '[data-testid="comment"]', '.comment .usertext-body .md'] },
    { match: /(^|\.)(x|twitter)\.com$/, post: ['[data-testid="tweetText"]', '[data-testid="longformRichTextComponent"]'], comment: [] },
    { match: /(^|\.)linkedin\.com$/, post: ['.feed-shared-update-v2__description', '.update-components-text', '.attributed-text-segment-list__content'], comment: ['.comments-comment-item__main-content', '.comments-comment-entity__content'] },
    { match: /(^|\.)youtube\.com$/, post: ['#description-inline-expander'], comment: ['#content-text'] },
    { match: /(^|\.)bsky\.app$/, post: ['[data-testid="postText"]'], comment: [] },
    { match: /(^|\.)news\.ycombinator\.com$/, post: ['.toptext'], comment: ['.commtext'] },
    { match: /.*/, post: ['.status__content__text', '.e-content'], comment: [] },
  ].filter((r) => r.match.test(hostname));

  const postSelectors = siteRules.flatMap((r) => r.post);
  const commentSelectors = siteRules.flatMap((r) => r.comment);

  let currentTarget = null;
  let currentKind = 'Block';
  let shrinkStack = [];
  let pendingTarget = null;
  let rafId = 0;

  function fastCountWords(text) {
    const trimmed = String(text || '').slice(0, 50000).trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).length;
  }

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[ \t\u00A0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\s+(?:See more|See less|Show more|Show less|Prikaži više|Prikaži manje|…\s*more)\s*$/i, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // Zero-clone, zero-reflow recursive text walker (runs once on click).
  function extractCleanText(root, kind) {
    if (!root) return '';
    const skipTags = new Set([
      'SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'SVG', 'CANVAS',
      'VIDEO', 'AUDIO', 'BUTTON', 'FORM', 'NAV', 'FOOTER',
    ]);
    const blockTags = new Set([
      'P', 'DIV', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'BR', 'SECTION', 'ARTICLE', 'HEADER', 'TR', 'DD', 'DT', 'FIGCAPTION',
    ]);
    const out = [];

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        out.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (skipTags.has(node.tagName)) return;
      if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') return;
      if (node.getAttribute('role') === 'button' || node.getAttribute('contenteditable') === 'true') return;
      if (kind === 'Post' && node !== root) {
        if (node.tagName === 'SHREDDIT-COMMENT' || node.getAttribute('role') === 'article') return;
        const cls = typeof node.className === 'string' ? node.className : '';
        if (cls.includes('comments-comments-list') || cls.includes('comments-comment-item')) return;
      }

      const isBlock = blockTags.has(node.tagName);
      if (isBlock) out.push('\n');
      for (let child = node.firstChild; child; child = child.nextSibling) {
        walk(child);
      }
      if (isBlock) out.push('\n');
    }

    walk(root);
    return cleanText(out.join(''));
  }

  function findSocialCandidate(rawEl) {
    if (!(rawEl instanceof Element)) return null;

    for (const sel of postSelectors) {
      const hit = rawEl.closest(sel);
      if (hit) return { el: hit, kind: 'Post' };
    }
    for (const sel of commentSelectors) {
      const hit = rawEl.closest(sel);
      if (hit) return { el: hit, kind: 'Comment' };
    }

    if (isFacebook) {
      const article = rawEl.closest('[role="article"]');
      if (article) {
        const hasNestedComments = Boolean(article.querySelector('[role="article"]'));
        if (hasNestedComments) {
          const msg = article.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]');
          if (msg) return { el: msg, kind: 'Post' };
        } else {
          const dirBlocks = Array.from(article.querySelectorAll('div[dir="auto"], span[dir="auto"]'))
            .filter((n) => !n.closest('a, button, [role="button"], [contenteditable="true"]') && (n.textContent || '').trim().length >= 8);
          if (dirBlocks.length === 1) return { el: dirBlocks[0], kind: 'Comment' };
          if (dirBlocks.length > 1) {
            let ancestor = dirBlocks[0].parentElement;
            while (ancestor && ancestor !== article) {
              const containsAll = dirBlocks.every((b) => ancestor.contains(b));
              const hasButtons = Boolean(ancestor.querySelector('[role="button"], button'));
              if (containsAll && !hasButtons) return { el: ancestor, kind: 'Comment' };
              ancestor = ancestor.parentElement;
            }
            return { el: dirBlocks[0], kind: 'Comment' };
          }
        }
      }
    }
    return null;
  }

  function isTooBroad(el) {
    if (!el || el === document.body || el === document.documentElement) return true;
    if ((el.textContent || '').length > 80000) return true;
    if (isSocialThread && el.querySelectorAll('[role="article"], shreddit-comment, .comments-comment-item').length > 1) return true;
    return false;
  }

  function findCandidate(el) {
    if (!el || el.id === HOST_ID) return null;
    const social = findSocialCandidate(el);
    if (social) return social;

    let cur = el instanceof Element ? el : el.parentElement;
    let steps = 0;
    while (cur && cur !== document.documentElement && cur !== document.body && steps < 12) {
      steps += 1;
      if (cur.id === HOST_ID) return null;
      if (isTooBroad(cur)) break;
      const textLen = (cur.textContent || '').trim().length;
      if (textLen >= 20) {
        const rect = cur.getBoundingClientRect();
        if (rect.width >= 80 && rect.height >= 24) {
          return { el: cur, kind: 'Block' };
        }
      }
      cur = cur.parentElement;
    }
    return { el: el instanceof Element ? el : document.body, kind: 'Block' };
  }

  function updateOverlay(target, kind) {
    if (!target) {
      box.hidden = true;
      pill.hidden = true;
      return;
    }
    const rect = target.getBoundingClientRect();
    box.hidden = false;
    box.style.top = `${Math.max(0, rect.top)}px`;
    box.style.left = `${Math.max(0, rect.left)}px`;
    box.style.width = `${Math.max(0, rect.width)}px`;
    box.style.height = `${Math.max(0, rect.height)}px`;

    const words = fastCountWords(target.textContent);
    kindSpan.textContent = kind;
    countSpan.textContent = `${words.toLocaleString()} ${wordsSuffix}`;
    pill.hidden = false;
    const pillTop = rect.top > 36 ? rect.top - 32 : Math.min(window.innerHeight - 34, rect.bottom + 8);
    const pillLeft = Math.max(8, Math.min(window.innerWidth - 310, rect.left));
    pill.style.top = `${pillTop}px`;
    pill.style.left = `${pillLeft}px`;
  }

  function cleanup() {
    if (rafId) cancelAnimationFrame(rafId);
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener(CANCEL_EVENT, onExternalCancel);
    window.removeEventListener('pagehide', onExternalCancel);
    host.remove();
  }

  function onExternalCancel() {
    cleanup();
    try {
      chrome.runtime.sendMessage({ type: 'DIV_PICKER_CANCELLED' }).catch(() => {});
    } catch {
      // Extension context is gone (reloaded or removed); nothing to notify.
    }
  }

  function onMove(e) {
    pendingTarget = e.target;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const found = findCandidate(pendingTarget);
      if (found && found.el !== currentTarget) {
        currentTarget = found.el;
        currentKind = found.kind;
        shrinkStack = [];
        updateOverlay(currentTarget, currentKind);
      }
    });
  }

  function onClick(e) {
    // Ignore clicks dispatched by page scripts; only a real user click picks a block.
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    const target = currentTarget || findCandidate(e.target)?.el;
    const text = extractCleanText(target, currentKind);
    cleanup();
    chrome.runtime.sendMessage({
      type: 'DIV_PICKER_RESULT',
      text,
      sourceUrl: location.href,
    }).catch(() => {});
  }

  function onKey(e) {
    if (!e.isTrusted) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      chrome.runtime.sendMessage({ type: 'DIV_PICKER_CANCELLED' }).catch(() => {});
    } else if (e.key === 'ArrowUp' && currentTarget?.parentElement && currentTarget.parentElement !== document.documentElement) {
      e.preventDefault();
      e.stopPropagation();
      shrinkStack.push({ el: currentTarget, kind: currentKind });
      currentTarget = currentTarget.parentElement;
      currentKind = 'Block';
      updateOverlay(currentTarget, currentKind);
    } else if (e.key === 'ArrowDown' && shrinkStack.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      const prev = shrinkStack.pop();
      currentTarget = prev.el;
      currentKind = prev.kind;
      updateOverlay(currentTarget, currentKind);
    }
  }

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener(CANCEL_EVENT, onExternalCancel);
  window.addEventListener('pagehide', onExternalCancel);
  return { started: true };
}

// Readability-style main-content extractor and selection reader.
// Self-contained functions can be serialized into chrome.scripting.executeScript.

export function cleanExtractedText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t\u00A0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isShortHeadingBlock(tagName, text) {
  if (!/^H[1-3]$/i.test(String(tagName || ''))) return false;
  const t = String(text || '').trim();
  const words = t ? t.split(/\s+/).length : 0;
  return words < 20 && !/[.!?]$/.test(t);
}

// Executed inside the active tab via chrome.scripting.executeScript.
export function grabFromPageInTab(kind) {
  if (kind === 'selection') {
    const sel = window.getSelection();
    return { text: sel ? sel.toString() : '', title: document.title, url: location.href };
  }

  const skipSelector = [
    'nav', 'header', 'footer', 'aside', 'form', 'script', 'style', 'noscript',
    'button', 'dialog', '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
    '[aria-hidden="true"]', '[hidden]', '.sidebar', '.nav', '.menu', '.comments', '.advertisement', '.ad',
  ].join(', ');

  const isVisible = (el) => Boolean(el && el.getClientRects && el.getClientRects().length > 0);

  const scoreContainer = (el) => {
    if (!el || !isVisible(el)) return -1;
    let score = 0;
    const blocks = el.querySelectorAll('p, li, blockquote, dd, figcaption, h1, h2, h3');
    for (const b of blocks) {
      if (b.closest(skipSelector) && !b.closest('article, main, [role="main"]')) continue;
      if (!isVisible(b)) continue;
      const text = (b.innerText || '').trim();
      const words = text ? text.split(/\s+/).length : 0;
      if (words < 4) continue;
      score += words + (b.tagName === 'P' ? 8 : 2);
    }
    const linkChars = Array.from(el.querySelectorAll('a')).reduce((sum, a) => sum + (a.innerText || '').length, 0);
    const totalChars = Math.max(1, (el.innerText || '').length);
    const linkDensity = linkChars / totalChars;
    return score * (1 - Math.min(0.8, linkDensity));
  };

  const candidates = Array.from(
    document.querySelectorAll('article, main, [role="main"], [itemprop="articleBody"], section, div'),
  ).slice(0, 120);

  let bestRoot = document.querySelector('article') || document.querySelector('main, [role="main"]') || document.body;
  let bestScore = -1;
  for (const el of candidates) {
    if (el.closest(skipSelector)) continue;
    const s = scoreContainer(el);
    if (s > bestScore) {
      bestScore = s;
      bestRoot = el;
    }
  }

  const parts = [];
  const seen = new Set();
  for (const b of bestRoot.querySelectorAll('h1, h2, h3, p, li, blockquote, dd, figcaption')) {
    if (b.closest(skipSelector) && bestRoot !== b && !bestRoot.contains(b.closest('article, main'))) continue;
    if (b.querySelector('p, li, blockquote')) continue;
    if (!isVisible(b)) continue;
    const t = (b.innerText || '').trim();
    if (!t || seen.has(t)) continue;
    const words = t.split(/\s+/).length;
    if (/^H[1-3]$/.test(b.tagName) && words < 20 && !/[.!?]$/.test(t)) continue;
    if (words < 4 && !/^H[1-3]$/.test(b.tagName)) continue;
    seen.add(t);
    parts.push(t);
  }

  let text = parts.join('\n\n');
  if (text.split(/\s+/).length < 30 && bestRoot) {
    text = bestRoot.innerText || '';
  }
  return { text, title: document.title, url: location.href };
}

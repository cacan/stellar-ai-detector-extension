<p align="center">
  <img src="assets/banner.png" alt="Stellar AI Detector Chrome Extension banner" width="1280" />
</p>

<h1 align="center">Stellar AI Detector for Chrome</h1>

<p align="center">
  <strong>Calibrated AI writing detection for English and Croatian right inside your Chrome side panel.</strong><br />
  Free download | 200 free trial checks | No card needed | Zero raw-text storage
</p>

<p align="center">
  <a href="https://github.com/cacan/stellar-ai-detector-extension/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/cacan/stellar-ai-detector-extension?style=flat-square&color=38bdf8" /></a>
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-10b981?style=flat-square" />
  <img alt="Languages EN HR" src="https://img.shields.io/badge/i18n-EN%20%7C%20HR-0ea5e9?style=flat-square" />
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square" />
</p>

<p align="center">
  <a href="https://detector.stellar-insights.com/en/">Web App (EN)</a> &middot;
  <a href="https://detector.stellar-insights.com/hr/">Web App (HR)</a> &middot;
  <a href="https://detector.stellar-insights.com/en/extension">Extension Page</a> &middot;
  <a href="https://detector.stellar-insights.com/en/pricing">Pricing</a> &middot;
  <a href="https://detector.stellar-insights.com/en/privacy">Privacy</a> &middot;
  <a href="https://detector.stellar-insights.com/docs">API Docs</a> &middot;
  <a href="https://stellar-insights.com">Stellar Insights</a>
</p>

---

## Free Download & Chrome Install

1. Download the latest release ZIP: **[`stellar-ai-detector-extension.zip`](https://github.com/cacan/stellar-ai-detector-extension/releases/latest/download/stellar-ai-detector-extension.zip)**
2. Unzip it to a permanent folder on your computer.
3. Open `chrome://extensions` in Google Chrome.
4. Enable **Developer mode** in the top-right corner.
5. Click **Load unpacked** and select the unzipped folder containing `manifest.json`.
6. Press **`Alt+Shift+K`** (or click the toolbar icon) to open the side panel.
7. Sign in with **Google** or a **Magic Link** to unlock your **200 free trial checks** (no card needed).

## Features

- **Page Extraction with Heading Filter**: Scores the main article body from any web page while dropping short non-sentence subheadings and navigation clutter.
- **Spot-a-bot Thread Ranking**: Scan comment threads on **Reddit**, **Index.hr**, **Hacker News**, **LinkedIn**, **Facebook**, and **YouTube**, automatically expand hidden comments and replies, combine each author's loaded text (OP post + replies, default 100+ words, configurable down to 50), pick which authors to score, and unfold the full scoreboard inline per author. Usernames stay strictly local in your browser.
- **Social Post & Comment Picker**: Interactive DIV picker tailored for Reddit, Facebook, X/Twitter, LinkedIn, YouTube, Bluesky, Mastodon, and Hacker News. Use `ArrowUp` / `ArrowDown` to widen or narrow the selected block.
- **YouTube & Video Transcripts**: Extracts manual or auto-generated captions with language switching and timestamped sentence seek buttons.
- **Selection Scoring**: Right-click or use the side panel to score any highlighted text passage.
- **Calibrated Verdict & Breakdown**: 220-degree SVG gauge with server-authoritative verdict bands (`Likely human`, `Unsure`, `Likely AI`), three-class distribution (`Human`, `Humanized AI`, `Raw AI`), paragraph scores, and flagged sentence highlights.
- **AI Technical Hints**: Transparent rule-based stylistic markers displayed separately from the calibrated ML score.
- **Bilingual UI & Theme**: Full English (`en`) and Croatian (`hr`) localization with Stellar Dark (default), Light, and Auto themes.

## Privacy & Security

- **2-Way SSO, RAM-Only Token**: Sign in once on the web or in the extension. Short-lived HMAC extension tokens (`st_ext_...`) stay strictly in `chrome.storage.session` (RAM only) and are cleared on sign-out or browser close.
- **Zero Raw-Text Storage**: Ordinary scoring requests never store your submitted text.
- **Opt-In Redacted Feedback**: Submitting feedback always opens a client-side PII-redacted preview modal (`[EMAIL]`, `[PHONE]`) before anything is sent.
- **Minimal Permissions**: Production API host permission only (`https://detector.stellar-insights.com/*`); reading arbitrary pages uses optional host permissions granted on demand and revocable in Settings.
- **URL Privacy Rules**: Per-site exclusion toggle in the side panel, plus automatic exclusion for private/local/webmail domains.

## Repository Structure

```text
manifest.json          Chrome Manifest V3 configuration
package.json           Lockstep version metadata
_locales/              EN and HR chrome.i18n message catalogs
icons/                 Extension icons (16/32/48/128 px)
src/background/        Service worker, auth relay, context menus
src/content/           Social-aware DIV box picker
src/lib/               API client, scoring helpers, extractors, i18n, PII redactor
src/sidepanel/         Side panel UI (HTML, CSS, JS)
tests/                 Node built-in test suite
tools/                 Version bump and icon generation helpers
```

## Development & Tests

```bash
node --test tests/extension.test.js tests/scoring.test.js tests/site-extractors.test.js tests/spot-a-bot.test.js tests/youtube.test.js
```

All 64 unit tests run with Node's built-in test runner and require zero external dependencies.

To bump the version in lockstep across `manifest.json` and `package.json`:

```bash
node tools/bump_version.mjs patch
```

## Changelog

See [GitHub Releases](https://github.com/cacan/stellar-ai-detector-extension/releases) for full release notes and ZIP downloads.

### v0.2.68
- **Inline Paragraph Edit & Re-check**: Added **Edit** and single-paragraph **Re-check** controls inside **Paragraph Signal Guide** (`Ctrl+Enter` to submit, `Esc` to cancel).
- **Before → After score comparison**: Each re-checked paragraph displays a dedicated `Before → After` comparison line below the text plus a color-coded delta badge in the header (EN + HR).

### v0.2.61
- **Configurable Spot-a-bot minimum words**: Added a Settings input to adjust the minimum combined words per author (default `100`, hard minimum `50`).

### v0.2.60
- **Spot-a-bot Thread Ranking**: Added as the 4th top-level tab (`Page | Pick block | Selection | Spot-a-bot`) supporting **Reddit**, **Index.hr**, **Hacker News**, **LinkedIn**, and **Facebook**.
- **Auto-expand comments and replies**: Default-enabled checkbox with a live spinner loader and **Cancel** button. Safely expands hidden comments, replies, and `"read more"` text across Index.hr, LinkedIn, Reddit, and Facebook without clicking navigation links.
- **Live 2026 DOM accuracy**: LinkedIn `[data-testid="expandable-text-box"]` extractor (ignoring `@mentions`, headlines, and `"X likes this"` headers), Facebook `[role="dialog"]` modal auto-scoping with first-pick feed-to-modal handoff, Group Q&A `"Answer by ..."` support, group post author attribution, and Reddit `shreddit-post` OP merging.
- **Folded inline scoreboard & privacy**: Usernames stay strictly local in the browser; each author unfolds the full calibrated scoreboard inline without re-calling the API.

## Links

- Web App: https://detector.stellar-insights.com/en/
- Croatian Web App: https://detector.stellar-insights.com/hr/
- Extension Page: https://detector.stellar-insights.com/en/extension
- Privacy Policy: https://detector.stellar-insights.com/en/privacy
- Built by [Stellar Insights](https://stellar-insights.com)

## License

MIT License. See [LICENSE](LICENSE).

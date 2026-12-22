// Stellar AI Detector configuration and limits.

// The extension always talks to production. This is a constant, never a stored setting.
export const API_BASE_URL = 'https://detector.stellar-insights.com';

export const LIMITS = {
  minWords: 18,
  shortWords: 100,
  maxChars: 50000,
  maxWords: 100000,
  sentenceMaxWords: 3000,
  requestTimeoutMs: 25000,
  tokenRefreshSkewMs: 60000,
};

export const SAB_MIN_WORDS_FLOOR = 50;
export const SAB_MIN_WORDS_MAX = 1000;

export function clampSabMinWords(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 100;
  return Math.max(SAB_MIN_WORDS_FLOOR, Math.min(SAB_MIN_WORDS_MAX, Math.round(n)));
}

export const DEFAULT_SETTINGS = {
  theme: 'dark',       // dark | light | auto
  uiLang: 'auto',      // auto | en | hr
  keepHistory: true,   // local only, 80-char preview
  excludedHosts: [],   // per-site "do not record URL" hosts
  sabMinWords: 100,    // Spot-a-bot minimum words per author (floor: 50)
};

// URL privacy rules for the optional source_url sent with a check.
// The query string and fragment are always dropped for every site.
export const URL_PRIVACY = {
  // Hosts where the path itself is private (mailbox, document, chat or account ids).
  // For these only the domain is sent, for example "https://mail.google.com/".
  // "*" matches any run of characters, dots included. Add "example.com" and
  // "*.example.com" as two entries to cover a site and all of its subdomains.
  domainOnlyHosts: [
    // Webmail
    'mail.*', 'webmail.*', 'email.*', 'outlook.*', 'owa.*',
    '*.proton.me', 'app.tuta.com', 'app.fastmail.com', '*.icloud.com', '*.gmx.com', '*.gmx.net',
    // Documents, storage and workspaces
    'docs.google.com', 'drive.google.com', 'calendar.google.com', 'meet.google.com',
    'contacts.google.com', 'keep.google.com', 'photos.google.com', 'myaccount.google.com',
    'accounts.google.com', '*.sharepoint.com', 'onedrive.live.com', '*.office.com',
    '*.office365.com', 'dropbox.com', '*.dropbox.com', 'notion.so', '*.notion.so',
    '*.atlassian.net', 'app.asana.com', 'trello.com', 'app.clickup.com',
    // Chat and messaging
    'web.whatsapp.com', 'slack.com', '*.slack.com', 'teams.microsoft.com', 'teams.live.com',
    'discord.com', 'web.telegram.org', 'messenger.com', '*.messenger.com',
    // AI assistants (conversation ids live in the path)
    'chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com',
    'copilot.microsoft.com', 'chat.mistral.ai', 'chat.deepseek.com', '*.perplexity.ai',
  ],
  // Local and private network names. No URL is sent at all for these, and the same
  // goes for private IP ranges and single-label hosts such as "http://intranet/".
  neverSendHosts: [
    'localhost', '*.localhost', '*.local', '*.internal', '*.lan', '*.home.arpa',
    '*.corp', '*.intranet', '*.test', '*.ts.net',
  ],
};

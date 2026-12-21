// Client-side PII redaction (previewed before opt-in feedback) and URL privacy normalization.
// The server applies its own redaction and URL rules again as defense-in-depth.
import { URL_PRIVACY } from './config.js';

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_RE = /(^|[^\w])(\+?\d[\d\s\-()]{6,}\d)(?=$|[^\w])/g;

function compileHostPatterns(patterns) {
  return patterns.map((p) => {
    const escaped = String(p).toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`);
  });
}

const DOMAIN_ONLY_RES = compileHostPatterns(URL_PRIVACY.domainOnlyHosts);
const NEVER_SEND_RES = compileHostPatterns(URL_PRIVACY.neverSendHosts);

export function redactPii(text) {
  let emails = 0;
  let phones = 0;
  let redacted = String(text || '').replace(EMAIL_RE, () => {
    emails += 1;
    return '[EMAIL]';
  });
  redacted = redacted.replace(PHONE_RE, (_, prefix) => {
    phones += 1;
    return `${prefix}[PHONE]`;
  });
  return {
    redacted,
    counts: { emails, phones },
    totalMasked: emails + phones,
  };
}

function cleanHost(host) {
  return String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

function isPrivateIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [, a, b] = m.map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT, used by Tailscale and similar VPNs
  return false;
}

// Loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10) and IPv4-mapped addresses.
function isPrivateIpv6(host) {
  if (!host.includes(':')) return false;
  if (host === '::1' || host === '::') return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(host)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
  if (host.startsWith('::ffff:')) return true;
  return false;
}

// True when no URL may be sent at all: local names, private networks, single-label hosts.
export function isPrivateOrExcludedHost(host) {
  const h = cleanHost(host);
  if (!h) return true;
  if (isPrivateIpv4(h) || isPrivateIpv6(h)) return true;
  if (!h.includes('.') && !h.includes(':')) return true;
  return NEVER_SEND_RES.some((re) => re.test(h));
}

// True when only the domain may be sent (webmail, documents, chat, AI assistants).
export function isDomainOnlyHost(host) {
  const h = cleanHost(host);
  return DOMAIN_ONLY_RES.some((re) => re.test(h));
}

// Returns the URL that may leave the browser, or null when nothing may be sent.
// The query string, fragment and credentials are always dropped.
export function normalizePublicUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = cleanHost(parsed.hostname);
  if (isPrivateOrExcludedHost(host)) return null;

  const hostOut = host.includes(':') ? `[${host}]` : host;
  const port = parsed.port ? `:${parsed.port}` : '';
  const path = isDomainOnlyHost(host) ? '/' : parsed.pathname || '/';
  return `${parsed.protocol}//${hostOut}${port}${path}`;
}

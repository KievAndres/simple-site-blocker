import { getDomain, parse as parseDomain } from '../vendor/tldts.esm.min.js';
import { isValidHostname, parseBlockedSiteParam, trimHostname } from './host.js';

export const MAX_SITES = 1000;

const SUPPORTED_PROTOCOLS = new Set(['http:', 'https:']);
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const BLOCKED_SCHEME = /^(?:chrome|about|edge|file|view-source|ftp|ftps|javascript|data|mailto|tel|blob):/i;

/**
 * Popup/worker error codes mapped to friendly copy on the UI side.
 *
 * @typedef {'EMPTY' | 'INVALID' | 'UNSUPPORTED_SCHEME' | 'IPV6_UNSUPPORTED' | 'LIMIT_REACHED'} DomainErrorCode
 * @typedef {{ ok: true, site: string, hostname: string } | { ok: false, code: DomainErrorCode }} NormalizeResult
 */

/**
 * Reduces a hostname to the site the user means to block: the registrable
 * domain (eTLD+1) using the public suffix list. `www.youtube.com` and
 * `m.youtube.com` both become `youtube.com`; `bbc.co.uk` stays `bbc.co.uk`;
 * `localhost` and IPv4 addresses are kept as-is.
 *
 * @param {string} rawHostname
 * @returns {{ site: string, hostname: string } | null}
 */
function hostInfoFromHostname(rawHostname) {
  const hostname = trimHostname(rawHostname);
  if (!hostname || hostname.startsWith('[')) return null;
  if (!isValidHostname(hostname)) return null;

  const parsed = parseDomain(hostname, { allowPrivateDomains: true });

  if (parsed.isIp) {
    // IPv6 literals arrive wrapped in brackets and are not supported by DNR
    // requestDomains. IPv4 addresses are kept as they are.
    return hostname.includes(':') ? null : { site: hostname, hostname };
  }

  if (hostname === 'localhost') {
    return { site: 'localhost', hostname };
  }

  // No registrable domain means the input is a bare public suffix (e.g.
  // "co.uk") or a single label (e.g. "youtube") — both would be dangerous or
  // surprising to block.
  if (!parsed.domain) return null;

  const site = trimHostname(parsed.domain);
  if (!isValidHostname(site)) return null;

  return { site, hostname };
}

/**
 * Normalizes raw input from the "add site" field. Accepts plain domains,
 * host:port pairs, full http(s) URLs and URLs without a scheme.
 *
 * @param {unknown} rawValue
 * @returns {NormalizeResult}
 */
export function normalizeSiteInput(rawValue) {
  const raw = typeof rawValue === 'string'
    ? rawValue.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
    : '';

  if (!raw) return { ok: false, code: 'EMPTY' };
  if (raw.length > 2048) return { ok: false, code: 'INVALID' };

  let candidate = raw;

  if (URL_SCHEME.test(raw)) {
    if (!/^https?:\/\//i.test(raw)) return { ok: false, code: 'UNSUPPORTED_SCHEME' };
  } else if (BLOCKED_SCHEME.test(raw)) {
    return { ok: false, code: 'UNSUPPORTED_SCHEME' };
  } else if (raw.startsWith('//')) {
    candidate = `https:${raw}`;
  } else {
    candidate = `https://${raw}`;
  }

  let url;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, code: 'INVALID' };
  }

  if (!SUPPORTED_PROTOCOLS.has(url.protocol)) {
    return { ok: false, code: 'UNSUPPORTED_SCHEME' };
  }

  if (url.hostname.startsWith('[')) {
    return { ok: false, code: 'IPV6_UNSUPPORTED' };
  }

  const info = hostInfoFromHostname(url.hostname);
  if (!info) return { ok: false, code: 'INVALID' };

  return { ok: true, ...info };
}

/**
 * Extracts the blockable site from an http(s) tab URL.
 *
 * @param {string | undefined | null} urlString
 * @returns {{ site: string, hostname: string } | null}
 */
export function getSiteFromUrl(urlString) {
  if (typeof urlString !== 'string') return null;

  let url;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  if (!SUPPORTED_PROTOCOLS.has(url.protocol)) return null;
  return hostInfoFromHostname(url.hostname);
}

/**
 * Resolves the original host and scheme encoded in a blocked page URL.
 * Returns null when the URL is not a blocked page or the site parameter is
 * malformed.
 *
 * @param {string | undefined | null} urlString
 * @param {string} blockedPageUrl
 * @returns {{ site: string, hostname: string, host: string, scheme: 'http' | 'https' } | null}
 */
export function getBlockedPageInfo(urlString, blockedPageUrl) {
  if (typeof urlString !== 'string') return null;

  let url;
  let blockedUrl;
  try {
    url = new URL(urlString);
    blockedUrl = new URL(blockedPageUrl);
  } catch {
    return null;
  }

  if (
    url.protocol !== blockedUrl.protocol
    || url.host !== blockedUrl.host
    || url.pathname !== blockedUrl.pathname
  ) {
    return null;
  }

  const param = parseBlockedSiteParam(url.searchParams.get('site'));
  if (!param) return null;

  const normalized = normalizeSiteInput(param.host);
  if (!normalized.ok) return null;

  return {
    site: normalized.site,
    hostname: normalized.hostname,
    host: param.host,
    scheme: url.searchParams.get('scheme') === 'http' ? 'http' : 'https'
  };
}

export function sortSites(sites) {
  return [...sites].sort((a, b) => a.localeCompare(b, 'es'));
}

/**
 * Validates, de-duplicates and sorts a persisted site list. Corrupt or stale
 * entries are dropped instead of breaking the whole list.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function sanitizeSites(value) {
  if (!Array.isArray(value)) return [];

  const unique = new Set();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const result = normalizeSiteInput(item);
    if (result.ok) unique.add(result.site);
  }

  return sortSites([...unique]).slice(0, MAX_SITES);
}

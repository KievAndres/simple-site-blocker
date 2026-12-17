// Dependency-free hostname helpers shared by the popup, the service worker and
// the blocked page. Kept separate from domains.js so the blocked page does not
// have to download the public suffix list just to render a hostname.

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function trimHostname(hostname) {
  return hostname.toLowerCase().replace(/\.+$/, '');
}

export function isValidHostname(hostname) {
  if (!hostname || hostname.length > 253) return false;
  if (hostname === 'localhost') return true;

  if (IPV4.test(hostname)) {
    return hostname.split('.').every((part) => {
      const value = Number(part);
      return value >= 0 && value <= 255;
    });
  }

  if (!hostname.includes('.')) return false;
  return hostname.split('.').every((label) => DNS_LABEL.test(label));
}

/**
 * Validates the `site` query parameter placed on blocked.html by the network
 * rule. It may contain an ASCII hostname or IPv4 address plus an optional port.
 *
 * @param {string | null | undefined} value
 * @returns {{ hostname: string, host: string, port: string } | null}
 */
export function parseBlockedSiteParam(value) {
  if (typeof value !== 'string') return null;

  const candidate = value.trim();
  if (!candidate || candidate.length > 260) return null;

  const match = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(candidate);
  if (!match) return null;

  const port = match[2] ?? '';
  if (port) {
    const portNumber = Number(port);
    if (portNumber < 1 || portNumber > 65535) return null;
  }

  const hostname = trimHostname(match[1]);
  if (!hostname || hostname.startsWith('.')) return null;
  if (!isValidHostname(hostname)) return null;

  return {
    hostname,
    host: port ? `${hostname}:${port}` : hostname,
    port
  };
}

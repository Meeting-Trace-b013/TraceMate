const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];

/** An API origin, or null when it is not HTTPS or loopback HTTP. */
export function parseApiOrigin(origin: string): URL | null {
  const url = URL.parse(origin);
  const secure =
    url?.protocol === 'https:' ||
    (url?.protocol === 'http:' && loopbackHosts.includes(url.hostname));
  if (!url || !secure || ![url.origin, `${url.origin}/`].includes(origin)) {
    return null;
  }
  return url;
}

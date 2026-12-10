/* global console, URL */
import { createServer, request as upstreamRequest } from 'node:http';
import process from 'node:process';
import { privateBinding, requireHealth } from './stack.mjs';

const upstream = URL.parse(process.argv[2] ?? '');
if (
  !upstream ||
  upstream.protocol !== 'http:' ||
  upstream.origin !== process.argv[2] ||
  !privateBinding(upstream.hostname) ||
  !upstream.port ||
  (upstream.hostname === '127.0.0.1' && upstream.port === '14323')
) {
  console.error(
    'Usage: node scripts/acceptance/relay.mjs http://<trusted-private-IPv4>:<api-port>',
  );
  process.exit(2);
}
await requireHealth(upstream.origin);
createServer((incoming, outgoing) => {
  if (!incoming.url?.startsWith('/api/v1/')) {
    outgoing.writeHead(404).end();
    return;
  }
  const headers = { ...incoming.headers, host: upstream.host };
  const forward = upstreamRequest(
    {
      hostname: upstream.hostname,
      port: upstream.port,
      path: incoming.url,
      method: incoming.method,
      headers,
    },
    (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    },
  );
  forward.setTimeout(15_000, () => forward.destroy());
  forward.on('error', () => outgoing.destroy());
  outgoing.on('close', () => forward.destroy());
  incoming.pipe(forward);
}).listen(14323, '127.0.0.1', () => {
  console.log('Acceptance relay ready at http://127.0.0.1:14323.');
});

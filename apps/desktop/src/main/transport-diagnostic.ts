export interface TransportDiagnostic {
  stage: 'response_headers' | 'response_body';
  errorNames: string[];
  errorCodes: string[];
  codesComplete: boolean;
}

// Use exact runtime labels. A syntactically valid unknown code can still
// contain private data. Never copy messages, stacks or socket properties.
const errorNames = new Set([
  'AbortError',
  'AggregateError',
  'ConnectTimeoutError',
  'Error',
  'HTTPParserError',
  'HeadersTimeoutError',
  'BodyTimeoutError',
  'RequestAbortedError',
  'SocketError',
  'TimeoutError',
  'TypeError',
]);

const errorCodes = new Set([
  'EAI_AGAIN',
  'EAI_FAIL',
  'ENOTFOUND',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_HTTP2_GOAWAY_SESSION',
  'ERR_HTTP2_STREAM_CANCEL',
  'ERR_HTTP2_STREAM_ERROR',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
  'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR',
  'ERR_SSL_UNEXPECTED_EOF_WHILE_READING',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UND_ERR_ABORTED',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
  'UND_ERR_SOCKET',
  'HPE_INVALID_CONSTANT',
  'HPE_INVALID_HEADER_TOKEN',
]);

export function describeTransportError(
  error: unknown,
  stage: TransportDiagnostic['stage'],
): TransportDiagnostic {
  const names = new Set<string>();
  const codes = new Set<string>();
  const pending = [error];
  const maxErrors = 8;
  let codesComplete = true;
  for (let index = 0; index < pending.length && index < maxErrors; index++) {
    const item = pending[index];
    if (!(item instanceof Error)) {
      codesComplete = false;
      continue;
    }
    const name = item.name;
    if (errorNames.has(name)) names.add(name);
    const code: unknown = Object.getOwnPropertyDescriptor(item, 'code')?.value;
    const knownCode = typeof code === 'string' && errorCodes.has(code);
    if (knownCode) codes.add(code);
    const previousLength = pending.length;
    if (item.cause !== undefined) pending.push(item.cause);
    if (item instanceof AggregateError && Array.isArray(item.errors)) {
      if (item.errors.length > maxErrors) codesComplete = false;
      pending.push(...item.errors.slice(0, maxErrors));
    }
    if (!knownCode && (code !== undefined || pending.length === previousLength))
      codesComplete = false;
  }
  return {
    stage,
    errorNames: [...names],
    errorCodes: [...codes],
    codesComplete: codesComplete && pending.length <= maxErrors,
  };
}

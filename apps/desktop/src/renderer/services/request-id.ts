/** A fresh Idempotency-Key for one submission. Retries of it reuse the key. */
export function newRequestId(): string {
  return crypto.randomUUID();
}

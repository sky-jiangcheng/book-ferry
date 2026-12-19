/**
 * UUID v4 generator that also works in a non-secure context.
 *
 * `crypto.randomUUID()` is only exposed in secure contexts (HTTPS or
 * localhost). On a plain-HTTP deployment (e.g. http://<ip>) it is `undefined`,
 * and calling it throws `TypeError: crypto.randomUUID is not a function`,
 * which crashes the whole React tree ("Application error: a client-side
 * exception has occurred"). `crypto.getRandomValues` is available in all
 * contexts, so use it to build an RFC 4122 v4 UUID as a fallback.
 */
export function safeRandomUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  // version 4 + variant 10xx
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
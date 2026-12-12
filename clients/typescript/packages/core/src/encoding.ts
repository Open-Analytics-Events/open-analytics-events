// Written here because the ES2022 types the core compiles against have no TextEncoder and no btoa.

/** The length of `text` in UTF-8 bytes. */
export function utf8Length(text: string): number {
  let length = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return length;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of the UTF-8 bytes of `text`. */
export function base64(text: string): string {
  const bytes: number[] = [];
  for (const m of encodeURIComponent(text).matchAll(/%([0-9A-F]{2})|[^%]/g))
    bytes.push(m[1] ? parseInt(m[1], 16) : m[0].charCodeAt(0));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const group = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(bytes.length - i, 3) + 1;
    for (let c = 0; c < 4; c++) out += c < chars ? ALPHABET[(group >> (18 - 6 * c)) & 63] : "=";
  }
  return out;
}

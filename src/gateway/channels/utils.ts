/**
 * Shared utilities for gateway channels (Discord, Telegram, etc.)
 */

export function splitText(text: string, maxLen: number): string[] {
  if (!Number.isSafeInteger(maxLen) || maxLen < 1) {
    throw new RangeError('Channel chunk length must be a positive integer');
  }
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(i + maxLen, text.length);
    // Keep surrogate pairs together across chunk boundaries.
    if ((text.codePointAt(end - 1) ?? 0) > 0xffff) {
      end--;
      if (end === i) throw new RangeError('Channel chunk cannot fit a Unicode code point');
    }
    chunks.push(text.slice(i, end));
    i = end;
  }
  return chunks;
}

import { describe, expect, it } from 'vitest';

import { splitText } from '../../src/gateway/channels/utils.js';

describe('real channel message splitting', () => {
  it('rejects invalid budgets and never emits a partial surrogate pair', () => {
    for (const limit of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => splitText('abc', limit)).toThrow(RangeError);
    }
    expect(splitText('ab', 1)).toEqual(['a', 'b']);
    expect(() => splitText('😀', 1)).toThrow(RangeError);
    expect(splitText('😀🚀', 2)).toEqual(['😀', '🚀']);
  });
  it('preserves ordinary ASCII chunk sizes', () => {
    expect(splitText('a'.repeat(5000), 2000).map((x) => x.length)).toEqual([2000, 2000, 1000]);
    expect(splitText('', 2000)).toEqual(['']);
  });
  for (const limit of [2000, 4096]) {
    it(`preserves an emoji on the ${limit} character boundary`, () => {
      const message = 'a'.repeat(limit - 1) + '😀' + 'Zażółć gęślą jaźń';
      const chunks = splitText(message, limit);
      expect(chunks[0]).toBe('a'.repeat(limit - 1));
      expect(chunks[1]?.startsWith('😀')).toBe(true);
      expect(chunks.join('')).toBe(message);
      expect(chunks.every((x) => x.length <= limit)).toBe(true);
    });
  }
});

for (const limit of [2000, 4096]) {
  it(`preserves ASCII splitting at ${limit}`, () => {
    const full = 'a'.repeat(limit);
    expect(splitText(full + 'b', limit)).toEqual([full, 'b']);
  });

  it(`preserves emoji across boundaries at ${limit}`, () => {
    const first = '界'.repeat(limit - 1);
    const second = '😀' + 'a'.repeat(limit - 4) + '🚀';
    const input = first + second + '!';
    const chunks = splitText(input, limit);

    expect(chunks).toEqual([first, second, '!']);
    expect(chunks.join('')).toBe(input);

    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(limit);
      expect(chunk).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
  });
}

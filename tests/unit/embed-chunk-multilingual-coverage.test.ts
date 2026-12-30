import { describe, expect, it } from 'vitest';

import { chunkForEmbed } from '../../src/infra/memory/embed-reindex.js';

// Reference uses Unicode iteration, independent of the production byte walk.
function reference(text: string): { bytes: Buffer; spans: [number, number][] } {
  const bytes = Buffer.from(text, 'utf8');
  const edges = [0];
  for (const cp of text) edges.push(edges[edges.length - 1]! + Buffer.byteLength(cp, 'utf8'));
  const floor = (value: number) => edges.reduce((last, edge) => (edge <= value ? edge : last), 0);
  const spans: [number, number][] = [];
  for (let start = 0; ; ) {
    const end = floor(Math.min(start + 4000, bytes.length));
    spans.push([start, end]);
    if (end === bytes.length) break;
    start = floor(start + 3800);
  }
  return { bytes, spans };
}
const cases: { name: string; text: string; expected?: [number, number][] }[] = [
  { name: 'exact Polish boundary', text: 'a'.repeat(3998) + 'ą', expected: [[0, 4000]] },
  {
    name: 'emoji at end boundary',
    text: 'a'.repeat(3997) + '🙂',
    expected: [
      [0, 3997],
      [3800, 4001],
    ],
  },
  {
    name: 'emoji at overlap boundary',
    text: 'a'.repeat(3797) + '🙂' + 'b'.repeat(199) + 'ż',
    expected: [
      [0, 4000],
      [3797, 4002],
    ],
  },
  {
    name: 'CJK codepoints',
    text: '界'.repeat(3000),
    expected: [
      [0, 3999],
      [3798, 7797],
      [7596, 9000],
    ],
  },
  {
    name: 'mixed Polish CJK emoji and accents',
    text: 'Zażółć gęślą jaźń 漢字 🙂 café e\u0301 '.repeat(300),
  },
];
describe('multilingual chunk coverage', () => {
  for (const { name, text, expected } of cases) {
    it(name, () => {
      const { bytes, spans } = reference(text);
      if (expected) expect(spans).toEqual(expected);
      const chunks = chunkForEmbed(text, 4000, 200);
      expect(chunks).toHaveLength(spans.length);
      let prevEnd = 0;
      const rebuilt: Buffer[] = [];
      for (const [i, [start, end]] of spans.entries()) {
        const chunk = chunks[i]!;
        const encoded = Buffer.from(chunk.text, 'utf8');
        expect(chunk.chunkIdx).toBe(i);
        expect(encoded.length).toBeLessThanOrEqual(4000);
        expect(chunk.text).not.toContain('\ufffd');
        expect(encoded).toEqual(bytes.subarray(start, end));
        if (i) {
          expect(prevEnd - start).toBeGreaterThanOrEqual(197);
          expect(prevEnd - start).toBeLessThanOrEqual(203);
        }
        rebuilt.push(encoded.subarray(prevEnd - start));
        prevEnd = end;
      }
      expect(Buffer.concat(rebuilt)).toEqual(bytes);
    });
  }
});

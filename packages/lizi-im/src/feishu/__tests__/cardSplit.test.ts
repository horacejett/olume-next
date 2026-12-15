import { describe, expect, it } from 'vitest';
import { splitMarkdownForCards } from '../cardSplit.js';

describe('Markdown card split', () => {
  it('keeps searching after a cut inside the first surrogate pair', () => {
    expect(splitMarkdownForCards('😀a', (chunk) => chunk.length <= 2)).toEqual(['😀', 'a']);
  });

  it('preserves the tail after a long run of spaces in a continuation', () => {
    const text = 'x'.repeat(30_000) + ' '.repeat(11_000) + '尾'.repeat(9_000);
    const fits = (chunk: string) => Buffer.byteLength(chunk) <= 30 * 1024;
    const chunks = splitMarkdownForCards(text, fits);
    expect(chunks.every(fits)).toBe(true);
    expect(chunks.join('')).toBe(text);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withBorrowedLetters } from './draw';

describe('a drawing with letters the fonts here lack', () => {
  beforeEach(() => () => vi.unstubAllGlobals());
  const answers = (answer: () => Promise<unknown>) =>
    vi.stubGlobal('fetch', (_url: string, { signal }: { signal: AbortSignal }) =>
      Promise.race([
        answer(),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
      ]),
    );
  const never = () => new Promise<never>(() => undefined);

  it('is made when they are to be had', async () => {
    answers(async () => ({ ok: true }));
    expect(await withBorrowedLetters(async () => 'picture')).toBe('picture');
  });

  it('is given up when nobody has them, or it takes too long', async () => {
    const draw = vi.fn(never);
    answers(async () => ({ ok: false, status: 429 }));
    await expect(withBorrowedLetters(draw)).rejects.toThrow('429');
    answers(never);
    await expect(withBorrowedLetters(draw, 20)).rejects.toThrow(/timeout/);
    expect(draw).not.toHaveBeenCalled();
    answers(async () => ({ ok: true }));
    await expect(withBorrowedLetters(draw, 20)).rejects.toThrow(/timeout/);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withBorrowedLetters } from './draw';

describe('a drawing with letters the fonts here lack', () => {
  // One clock for the file: what a test refused stays refused into the next, as on a server.
  let now = 1_800_000_000_000;
  const pass = (ms: number) => vi.setSystemTime((now += ms));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now });
    return () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    };
  });
  const fetched = vi.fn();
  const answers = (answer: () => Promise<unknown>) =>
    vi.stubGlobal('fetch', (_url: string, { signal }: { signal: AbortSignal }) => {
      fetched();
      return Promise.race([
        answer(),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
      ]);
    });
  const never = () => new Promise<never>(() => undefined);
  /** A minute on: whatever was refused is forgotten. */
  const later = () => pass(60_000);

  it('is made when they are to be had', async () => {
    answers(async () => ({ ok: true }));
    expect(await withBorrowedLetters(async () => 'picture')).toBe('picture');
  });

  it('is given up when nobody has them, or it takes too long', async () => {
    const draw = vi.fn(never);
    answers(async () => ({ ok: false, status: 429 }));
    await expect(withBorrowedLetters(draw)).rejects.toThrow('429');
    later();
    answers(never);
    await expect(withBorrowedLetters(draw, 20)).rejects.toThrow(/timeout/);
    expect(draw).not.toHaveBeenCalled();
    later();
    answers(async () => ({ ok: true }));
    await expect(withBorrowedLetters(draw, 20)).rejects.toThrow(/timeout/);
  });

  it('is not asked for again for a minute after a refusal', async () => {
    later();
    const draw = vi.fn(async () => 'picture');
    answers(async () => ({ ok: false, status: 503 }));
    await expect(withBorrowedLetters(draw)).rejects.toThrow('503');
    answers(async () => ({ ok: true }));
    fetched.mockClear();
    await expect(withBorrowedLetters(draw)).rejects.toThrow(/refused lately/);
    pass(59_000);
    await expect(withBorrowedLetters(draw)).rejects.toThrow(/refused lately/);
    expect(fetched).not.toHaveBeenCalled();
    expect(draw).not.toHaveBeenCalled();
    pass(1_000);
    expect(await withBorrowedLetters(draw)).toBe('picture');
  });
});

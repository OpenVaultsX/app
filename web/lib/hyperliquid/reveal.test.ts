import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REVEAL_MS, revealWindow } from './reveal';

class FakeDocument extends EventTarget {
  visibilityState = 'visible';
  hide() {
    this.visibilityState = 'hidden';
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('revealWindow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('hides after the window, once', () => {
    const hide = vi.fn();
    revealWindow(hide, REVEAL_MS, new FakeDocument());
    vi.advanceTimersByTime(REVEAL_MS - 1);
    expect(hide).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(hide).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(REVEAL_MS);
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('hides as soon as the tab is hidden and does not fire again on the timer', () => {
    const hide = vi.fn();
    const doc = new FakeDocument();
    revealWindow(hide, REVEAL_MS, doc);
    doc.hide();
    expect(hide).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(REVEAL_MS);
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('a visibility change to visible does nothing', () => {
    const hide = vi.fn();
    const doc = new FakeDocument();
    revealWindow(hide, REVEAL_MS, doc);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(hide).not.toHaveBeenCalled();
  });

  it('cleanup stops both the timer and the listener', () => {
    const hide = vi.fn();
    const doc = new FakeDocument();
    const cleanup = revealWindow(hide, REVEAL_MS, doc);
    cleanup();
    vi.advanceTimersByTime(REVEAL_MS);
    doc.hide();
    expect(hide).not.toHaveBeenCalled();
  });

  it('defaults to 30 seconds', () => {
    expect(REVEAL_MS).toBe(30_000);
  });
});

/** How long a revealed key stays on screen before it is hidden again (docs/security/AGENT_KEY_REVIEW.md F3). */
export const REVEAL_MS = 30_000;

type DocumentLike = Pick<Document, 'addEventListener' | 'removeEventListener'> & { visibilityState: string };

type Timers = {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
};

/**
 * Hides a revealed secret after `ms` or as soon as the tab is hidden, whichever comes first. Returns the cleanup for
 * the effect that started it; `hide` runs at most once.
 */
export function revealWindow(
  hide: () => void,
  ms = REVEAL_MS,
  doc: DocumentLike | undefined = typeof document === 'undefined' ? undefined : document,
  timers: Timers = globalThis,
): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    cleanup();
    hide();
  };
  const onVisibility = () => {
    if (doc?.visibilityState === 'hidden') once();
  };
  const timer = timers.setTimeout(once, ms);
  doc?.addEventListener('visibilitychange', onVisibility);
  const cleanup = () => {
    timers.clearTimeout(timer);
    doc?.removeEventListener('visibilitychange', onVisibility);
  };
  return () => {
    done = true;
    cleanup();
  };
}

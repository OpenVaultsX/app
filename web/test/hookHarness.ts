/**
 * Runs a view model outside React, for tests: state, refs and effects are kept in slots by call order, as React does,
 * so a test calls an action, renders again and reads what the view would show. A test file installs it with
 *
 *   vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...hookHarness.react }));
 *
 * (through `vi.hoisted(() => …)` or an import inside the factory) and calls `renderHook`.
 */
type Effect = () => void | (() => void);
type EffectSlot = { deps?: readonly unknown[]; cleanup?: void | (() => void) };

const slots: unknown[] = [];
let cursor = 0;
let queued: { slot: EffectSlot; effect: Effect }[] = [];

const changed = (before: readonly unknown[] | undefined, after: readonly unknown[] | undefined) =>
  !before || !after || before.length !== after.length || after.some((dep, i) => !Object.is(dep, before[i]));

const slot = <T>(make: () => T): T => {
  const at = cursor++;
  if (!(at in slots)) slots[at] = make();
  return slots[at] as T;
};

export const react = {
  useState: <T>(initial: T | (() => T)) => {
    const state = slot(() => ({ value: typeof initial === 'function' ? (initial as () => T)() : initial }));
    const set = (next: T | ((current: T) => T)) =>
      (state.value = typeof next === 'function' ? (next as (current: T) => T)(state.value) : next);
    return [state.value, set] as const;
  },
  useRef: <T>(current: T) => slot(() => ({ current })),
  useCallback: <T>(callback: T) => {
    cursor++;
    return callback;
  },
  useMemo: <T>(make: () => T, deps?: readonly unknown[]) => {
    const memo = slot(() => ({ deps: undefined as readonly unknown[] | undefined, value: undefined as T }));
    if (changed(memo.deps, deps)) Object.assign(memo, { deps, value: make() });
    return memo.value;
  },
  useEffect: (effect: Effect, deps?: readonly unknown[]) => {
    const effectSlot = slot<EffectSlot>(() => ({}));
    if (changed(effectSlot.deps, deps)) {
      effectSlot.deps = deps;
      queued.push({ slot: effectSlot, effect });
    }
  },
  useLayoutEffect: (effect: Effect, deps?: readonly unknown[]) => react.useEffect(effect, deps),
};

/** Renders `hook` once with a fresh set of slots; `rerender` renders it again as React would after a state change. */
export function renderHook<T>(hook: () => T) {
  slots.length = 0;
  const render = () => {
    cursor = 0;
    const result = hook();
    const effects = queued;
    queued = [];
    for (const { slot: effectSlot, effect } of effects) {
      if (typeof effectSlot.cleanup === 'function') effectSlot.cleanup();
      effectSlot.cleanup = effect();
    }
    return result;
  };
  const view = { current: render(), rerender: () => (view.current = render()) };
  return view;
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRejectedRequestError } from 'viem';

import { renderHook } from '@/test/hookHarness';

import { useTermsAcceptance } from './useTermsAcceptance';

const ME = '0x1111111111111111111111111111111111111111';
const wallet = vi.hoisted(() => ({
  address: undefined as string | undefined,
  accepted: false,
  sign: async (): Promise<string> => '0xsigned',
  saved: [] as unknown[],
}));

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('@/test/hookHarness')).react,
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('wagmi', () => ({ useConfig: () => ({}) }));
vi.mock('wagmi/actions', () => ({
  getAccount: () => ({ address: wallet.address }),
  getPublicClient: () => undefined,
  signMessage: () => wallet.sign(),
}));
vi.mock('@/lib/terms/acceptance', () => ({
  hasValidAcceptance: async () => wallet.accepted,
  saveAcceptance: (record: unknown) => wallet.saved.push(record),
  termsMessage: () => 'I accept',
  termsStorageKey: (version: string, address: string) => `${version}:${address}`,
}));

/** The view model with a dialog element that only records whether it is open. */
const open = () => {
  const view = renderHook(() => useTermsAcceptance());
  const element = { open: false, showModal: () => (element.open = true), close: () => (element.open = false) };
  view.current.dialog.current = element as unknown as HTMLDialogElement;
  return { view, element };
};

beforeEach(() => {
  Object.assign(wallet, { address: ME, accepted: false, sign: async () => '0xsigned', saved: [] });
});

describe('useTermsAcceptance', () => {
  it('lets everything through with no wallet, or with an acceptance already signed', async () => {
    wallet.address = undefined;
    expect(await open().view.current.ensureAccepted()).toBe(true);
    wallet.address = ME;
    wallet.accepted = true;
    expect(await open().view.current.ensureAccepted()).toBe(true);
  });

  it('opens one dialog for two actions at once, and both go ahead once the wallet signs', async () => {
    const { view, element } = open();
    const first = view.current.ensureAccepted();
    const second = view.current.ensureAccepted();
    await Promise.resolve();
    await Promise.resolve();
    view.rerender();
    expect(view.current.open).toBe(true);
    expect(element.open).toBe(true);
    expect(view.current.canSign).toBe(false);

    view.current.setChecked(true);
    view.rerender();
    expect(view.current.canSign).toBe(true);
    view.current.sign();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    view.rerender();
    expect(view.current.open).toBe(false);
    expect(element.open).toBe(false);
    expect(wallet.saved).toHaveLength(1);
    // Checked once in this tab: the next action does not ask again.
    expect(await view.current.ensureAccepted()).toBe(true);
  });

  it('refuses the action when the wallet declines, and keeps the dialog open with the reason on an error', async () => {
    const { view } = open();
    const declined = view.current.ensureAccepted();
    await new Promise((done) => setTimeout(done));
    view.rerender();
    wallet.sign = () => Promise.reject(new UserRejectedRequestError(new Error('denied')));
    view.current.sign();
    expect(await declined).toBe(false);

    const failed = view.current.ensureAccepted();
    await new Promise((done) => setTimeout(done));
    view.rerender();
    wallet.sign = () => Promise.reject(new Error('rpc down'));
    view.current.sign();
    await new Promise((done) => setTimeout(done));
    view.rerender();
    expect(view.current.open).toBe(true);
    expect(view.current.error).toBe('dialog.failed');
    view.current.cancel();
    expect(await failed).toBe(false);
  });
});

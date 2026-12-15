import { getAddress, verifyMessage, type Address, type Hex } from 'viem';

import { TERMS_SITE } from '@/lib/config/terms';

/** What a wallet signs (EIP-191 personal_sign) to accept the Terms of Use and the Risk disclosure. */
export function termsMessage(address: Address, version: string): string {
  return (
    `OpenVaults Terms of Use, version ${version}. ` +
    `I have read and accept the Terms of Use and the Risk disclosure at ${TERMS_SITE}/terms and /risks. ` +
    'I am not a Restricted Person and I do not use a VPN or other means to hide my location. ' +
    `Wallet: ${getAddress(address)}`
  );
}

/** localStorage key of one wallet's acceptance of one version. */
export const termsStorageKey = (version: string, address: Address) =>
  `hypervaults:terms:${version}:${address.toLowerCase()}`;

export type TermsAcceptance = {
  address: Address;
  version: string;
  message: string;
  signature: Hex;
  /** Browser time of signing, for the record only. */
  signedAt: string;
};

/** A signature check: viem's verifyMessage by default; the app may pass one that also accepts contract wallets. */
export type Verifier = (args: { address: Address; message: string; signature: Hex }) => Promise<boolean>;

const localVerify: Verifier = (args) => verifyMessage(args).catch(() => false);

/** Keeps a signed acceptance in this browser. Returns false if storage is unavailable (private mode, blocked). */
export function saveAcceptance(record: TermsAcceptance, storage: Storage | undefined = globalStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(termsStorageKey(record.version, record.address), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** The stored acceptance of `version` by `address`, or null if none was kept or it cannot be read. */
export function loadAcceptance(
  address: Address,
  version: string,
  storage: Storage | undefined = globalStorage(),
): TermsAcceptance | null {
  try {
    const raw = storage?.getItem(termsStorageKey(version, address));
    if (!raw) return null;
    const record = JSON.parse(raw) as Partial<TermsAcceptance>;
    if (typeof record.signature !== 'string' || !record.signature.startsWith('0x')) return null;
    return record as TermsAcceptance;
  } catch {
    return null;
  }
}

/**
 * True when this browser holds a signature by `address` over exactly today's message for `version`. The message is
 * rebuilt, not read from storage, so an edited record or one for another wallet or version does not count.
 */
export async function hasValidAcceptance(
  address: Address,
  version: string,
  verify: Verifier = localVerify,
  storage: Storage | undefined = globalStorage(),
): Promise<boolean> {
  const record = loadAcceptance(address, version, storage);
  if (!record) return false;
  try {
    return await verify({ address, message: termsMessage(address, version), signature: record.signature });
  } catch {
    return false;
  }
}

function globalStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

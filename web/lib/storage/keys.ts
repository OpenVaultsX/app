/**
 * The names of what this site keeps in localStorage: `openvaults:<kind>:[<namespace>:]<part>:<part>…`, one prefix for
 * all of them. On GitHub Pages every site of the organisation shares one origin (and so one localStorage); the base
 * path tells them apart as the namespace. It separates sites, it does not hide anything from them
 * (docs/security/AGENT_KEY_REVIEW.md F1).
 */

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const STORAGE_PREFIX = 'openvaults';

/** The base path without its slashes, or '' on a site served from the root of its origin. */
export const storageNamespace = (basePath: string | undefined = process.env.NEXT_PUBLIC_BASE_PATH): string =>
  (basePath ?? '').replace(/^\/+|\/+$/g, '');

export type StorageKind = 'agent' | 'trader' | 'made' | 'creation' | 'create-draft' | 'draft-vault' | 'referral';

/** `openvaults:<kind>:[<namespace>:]<parts…>` in this build's namespace; addresses among the parts are lowercased. */
export const storageKey = (kind: StorageKind, ...parts: readonly (string | number)[]): string =>
  storageKeyIn(storageNamespace(), kind, ...parts);

/** The same in a namespace given: tests, and what a key would be on another site. */
export const storageKeyIn = (namespace: string, kind: StorageKind, ...parts: readonly (string | number)[]): string =>
  [STORAGE_PREFIX, kind, ...(namespace ? [namespace] : []), ...parts.map((part) => String(part).toLowerCase())].join(
    ':',
  );

/**
 * What is kept under `key`, or the first of `legacyKeys` that holds anything moved to `key` (one-time migration: the
 * old slot is removed). Null when none holds anything. Throws as the storage does.
 */
export function migrateStored(storage: StorageLike, key: string, legacyKeys: readonly string[]): string | null {
  const current = storage.getItem(key);
  if (current !== null) return current;
  for (const legacyKey of legacyKeys) {
    if (legacyKey === key) continue;
    const legacy = storage.getItem(legacyKey);
    if (legacy === null) continue;
    storage.setItem(key, legacy);
    storage.removeItem(legacyKey);
    return legacy;
  }
  return null;
}

import { hexToString, stringToHex, type Hex } from 'viem';
import { z } from 'zod';

import { IPFS_GATEWAY } from '@/lib/config/constants';
import { profileConstants } from '@/lib/contracts/generated/constants';

/**
 * A vault's profile as the site reads and writes it in VaultProfileRegistry
 * (contracts/src/interfaces/IVaultProfileRegistry.sol): the leader's text under short keys, every value UTF-8 text.
 * The contract checks sizes only (MAX_VALUE bytes per value, MAX_KEYS per vault); what a field means, how long it may
 * be and what it may look like is decided here, and only here: a new field is a new entry in PROFILE_KEYS, a rule in
 * `profileSchema`, a default in EMPTY_PROFILE and a renderer. The figures shown next to the text never come from here.
 */
export type VaultProfile = {
  name: string;
  headline: string;
  pitch: string;
  avatar: string;
  x: string;
  telegram: string;
  discord: string;
  website: string;
  /** Index in ACCENTS. */
  accent: number;
  /** Bit i set: METRICS[i] is featured. */
  metrics: number;
  /** Unix seconds (chain time) of the last change; 0 for no profile. */
  updatedAt: bigint;
};

/** The key each field is stored under. Namespaces: `link.*` the leader's links, `card.*` the vault card's look. */
export const PROFILE_KEYS = {
  name: 'name',
  headline: 'headline',
  pitch: 'pitch',
  avatar: 'avatar',
  x: 'link.x',
  telegram: 'link.telegram',
  discord: 'link.discord',
  website: 'link.website',
  accent: 'card.accent',
  metrics: 'card.metrics',
} as const;
export type ProfileField = keyof typeof PROFILE_KEYS;
const FIELDS = Object.keys(PROFILE_KEYS) as ProfileField[];
/** The leader's links, in the order the showcase lists them. */
export const LINKS = ['x', 'telegram', 'discord', 'website'] as const;

/** The contract's limits: bytes per value, keys per vault. */
export const MAX_VALUE = Number(profileConstants.MAX_VALUE);
export const MAX_KEYS = Number(profileConstants.MAX_KEYS);
/** The site's limits per field, in bytes (the earlier VaultProfiles contract's, so every imported profile passes). */
export const MAX_NAME = 48;
export const MAX_HEADLINE = 120;
export const MAX_PITCH = 2000;
export const MAX_URL = 160;

if (Math.max(MAX_NAME, MAX_HEADLINE, MAX_PITCH, MAX_URL) > MAX_VALUE || FIELDS.length > MAX_KEYS)
  throw new Error('lib/types/profile.ts asks more of VaultProfileRegistry than MAX_VALUE / MAX_KEYS allow');

/** The live figures a showcase can feature, in bit order: bit i of `metrics` is METRICS[i]. Append only. */
export const METRICS = [
  'return30d',
  'pnl',
  'value',
  'depositors',
  'leaderStake',
  'drawdown',
  'fees',
  'lockup',
] as const;
export type MetricKey = (typeof METRICS)[number];

/** The accent palette, by index (0: the theme's own accent). Colours live in the showcase's styles. Append only. */
export const ACCENTS = ['theme', 'indigo', 'ochre', 'plum', 'slate', 'umber'] as const;
type AccentKey = (typeof ACCENTS)[number];

/** Featured by default: what a depositor asks first. */
export const DEFAULT_METRICS = maskOf(['return30d', 'pnl', 'value', 'drawdown', 'fees', 'lockup']);

export function maskOf(keys: readonly MetricKey[]): number {
  return keys.reduce((mask, key) => mask | (1 << METRICS.indexOf(key)), 0);
}

export function metricsOf(mask: number): MetricKey[] {
  return METRICS.filter((_, i) => (mask >> i) & 1);
}

export function accentOf(index: number): AccentKey {
  return ACCENTS[index] ?? 'theme';
}

/** UTF-8 length: the contract's limits are in bytes, and a character outside ASCII takes two to four. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Index of the first character the site refuses in text (below U+0020 or U+007F; `lines` lets \n through). */
export function badCharacter(text: string, lines = false): number {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && !(lines && code === 0x0a)) || code === 0x7f) return i;
  }
  return -1;
}

/** What the site accepts as a link: empty, or the scheme, something after it, no space or control character. */
export function isProfileUrl(url: string, ipfs = false): boolean {
  if (url === '') return true;
  const scheme = url.startsWith('https://') ? 8 : ipfs && url.startsWith('ipfs://') ? 7 : 0;
  if (!scheme || url.length <= scheme || byteLength(url) > MAX_URL) return false;
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** An avatar address the browser can load: ipfs:// goes through the public gateway. */
export function avatarSrc(avatar: string): string | null {
  if (avatar.startsWith('ipfs://')) return `${IPFS_GATEWAY}${avatar.slice('ipfs://'.length).replace(/^ipfs\//, '')}`;
  return avatar.startsWith('https://') ? avatar : null;
}

const text = (max: number, lines = false) =>
  z
    .string()
    .refine((value) => byteLength(value) <= max, { message: 'tooLong' })
    .refine((value) => badCharacter(value, lines) < 0, { message: 'badCharacter' });
const link = (ipfs = false) =>
  z
    .string()
    .trim()
    .refine((value) => isProfileUrl(value, ipfs), { message: 'badLink' });

/** The rules of every field; the form fails here before a transaction is sent (the contract checks sizes only). */
export const profileSchema = z.object({
  name: text(MAX_NAME).refine((value) => value.trim().length > 0, { message: 'required' }),
  headline: text(MAX_HEADLINE),
  pitch: text(MAX_PITCH, true),
  avatar: link(true),
  x: link(),
  telegram: link(),
  discord: link(),
  website: link(),
  accent: z
    .number()
    .int()
    .min(0)
    .max(ACCENTS.length - 1),
  metrics: z
    .number()
    .int()
    .min(0)
    .max(2 ** METRICS.length - 1),
});

export type ProfileFormValues = z.infer<typeof profileSchema>;

export const EMPTY_PROFILE: ProfileFormValues = {
  name: '',
  headline: '',
  pitch: '',
  avatar: '',
  x: '',
  telegram: '',
  discord: '',
  website: '',
  accent: 0,
  metrics: DEFAULT_METRICS,
};

/** The form's values for an existing profile, or a fresh one. */
export function toFormValues(profile: VaultProfile | null): ProfileFormValues {
  if (!profile) return EMPTY_PROFILE;
  const { name, headline, pitch, avatar, x, telegram, discord, website, accent, metrics } = profile;
  return { name, headline, pitch, avatar, x, telegram, discord, website, accent, metrics };
}

/*////// The registry's encoding //////*/

/** One entry of `VaultProfileRegistry.profile(vault)` / `set(vault, entries)`: a bytes32 key and a bytes value. */
export type ProfileEntry = { key: Hex; value: Hex };

/** A key as the contract stores it: the ASCII name, right-padded to 32 bytes. */
export const keyHex = (key: string): Hex => stringToHex(key, { size: 32 });
/** The name of a stored key. */
export const keyOf = (key: Hex): string => hexToString(key, { size: 32 });
/** A stored value as text (every value is UTF-8 text). */
export const textOf = (value: Hex): string => (value === '0x' ? '' : hexToString(value));

const numberOr = (value: string, fallback: number): number => (/^\d{1,9}$/.test(value) ? Number(value) : fallback);

/**
 * The profile with every link the form would refuse dropped (`isProfileUrl`): the registry stores any bytes, so a
 * value written past the form (another scheme, a space) must not reach an href on the showcase.
 */
function withSafeLinks(profile: VaultProfile): VaultProfile {
  const safe = { ...profile };
  for (const key of LINKS) if (!isProfileUrl(safe[key])) safe[key] = '';
  return safe;
}

/** A profile read from an earlier platform's VaultProfiles store: null when the vault has none (no name). */
export const legacyProfile = (raw: VaultProfile): VaultProfile | null => (raw.name === '' ? null : withSafeLinks(raw));

/**
 * The profile from the registry's entries: null when the vault has no key at all. A key the site does not know is
 * ignored, a field without a key has its default, a number that does not parse too, a link the form would refuse is
 * dropped.
 */
export function profileFromEntries(entries: readonly ProfileEntry[], updatedAt: bigint): VaultProfile | null {
  if (entries.length === 0) return null;
  const stored = new Map(entries.map((entry) => [keyOf(entry.key), textOf(entry.value)]));
  const field = (name: ProfileField) => stored.get(PROFILE_KEYS[name]) ?? '';
  return withSafeLinks({
    name: field('name'),
    headline: field('headline'),
    pitch: field('pitch'),
    avatar: field('avatar'),
    x: field('x'),
    telegram: field('telegram'),
    discord: field('discord'),
    website: field('website'),
    accent: numberOr(field('accent'), 0),
    metrics: numberOr(field('metrics'), DEFAULT_METRICS),
    updatedAt,
  });
}

/** The text each field of the form is stored as (numbers in decimal, the name trimmed). */
function profileTexts(values: ProfileFormValues): Record<ProfileField, string> {
  return {
    name: values.name.trim(),
    headline: values.headline,
    pitch: values.pitch,
    avatar: values.avatar,
    x: values.x,
    telegram: values.telegram,
    discord: values.discord,
    website: values.website,
    accent: String(values.accent),
    metrics: String(values.metrics),
  };
}

/**
 * What `set` must write to turn `current` (the saved profile as form values, null for none) into `next`: the fields
 * whose text changed, an empty value removing the key. A new profile sends only the fields that are filled in.
 */
export function entriesToSave(next: ProfileFormValues, current: ProfileFormValues | null): ProfileEntry[] {
  const want = profileTexts(next);
  const have = current ? profileTexts(current) : null;
  return FIELDS.flatMap((field) => {
    const value = want[field];
    if (value === (have ? have[field] : '')) return [];
    return [{ key: keyHex(PROFILE_KEYS[field]), value: value === '' ? '0x' : stringToHex(value) }];
  });
}

/**
 * Two calls out of one that does not fit a small block: the largest value alone, then the rest. One value always
 * fits (MAX_VALUE bytes cost well under 3M gas); the full legacy set at its limits does not (~2.98M).
 */
export function splitBySize(entries: readonly ProfileEntry[]): [ProfileEntry[], ProfileEntry[]] {
  const sorted = [...entries].sort((a, b) => b.value.length - a.value.length);
  return [sorted.slice(0, 1), sorted.slice(1)];
}

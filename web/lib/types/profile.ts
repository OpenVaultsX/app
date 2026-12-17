import { z } from 'zod';

import { IPFS_GATEWAY } from '@/lib/config/constants';
import { profileConstants } from '@/lib/contracts/generated/constants';

/**
 * A vault's showcase as VaultProfiles stores it (contracts/src/interfaces/IVaultProfiles.sol). The text is the
 * leader's; the figures shown next to it never come from here.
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
  accent: number;
  metrics: number;
  /** Unix seconds (chain time) of the last change; 0 for no profile. */
  updatedAt: bigint;
};

export const MAX_NAME = Number(profileConstants.MAX_NAME);
export const MAX_HEADLINE = Number(profileConstants.MAX_HEADLINE);
export const MAX_PITCH = Number(profileConstants.MAX_PITCH);
export const MAX_URL = Number(profileConstants.MAX_URL);

/**
 * The live figures a showcase can feature, in bit order: bit i of `metrics` is METRICS[i]. Appending is safe; the
 * contract refuses bits at or above METRIC_COUNT, so the list and the contract must grow together.
 */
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

/** The accent palette, by index (0: the theme's own accent). Colours live in the showcase's styles. */
export const ACCENTS = ['theme', 'indigo', 'ochre', 'plum', 'slate', 'umber'] as const;
export type AccentKey = (typeof ACCENTS)[number];

if (
  METRICS.length !== Number(profileConstants.METRIC_COUNT) ||
  ACCENTS.length !== Number(profileConstants.ACCENT_COUNT)
)
  throw new Error('VaultProfiles METRIC_COUNT / ACCENT_COUNT and lib/types/profile.ts disagree');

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

/** Index of the first character the contract refuses in text (below U+0020 or U+007F; `lines` lets \n through). */
export function badCharacter(text: string, lines = false): number {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && !(lines && code === 0x0a)) || code === 0x7f) return i;
  }
  return -1;
}

/** What the contract accepts as a link: empty, or the scheme, something after it, no space or control character. */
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

/** Mirrors VaultProfiles._check, so the form fails before the transaction does. */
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

/** The tuple setProfile takes; updatedAt is set by the contract. */
export function toProfileArg(values: ProfileFormValues) {
  return { ...values, name: values.name.trim(), updatedAt: 0n };
}

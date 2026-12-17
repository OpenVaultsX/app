import { describe, expect, it } from 'vitest';

import {
  ACCENTS,
  DEFAULT_METRICS,
  EMPTY_PROFILE,
  MAX_PITCH,
  METRICS,
  avatarSrc,
  badCharacter,
  byteLength,
  isProfileUrl,
  maskOf,
  metricsOf,
  profileSchema,
  toProfileArg,
} from './profile';

const valid = { ...EMPTY_PROFILE, name: 'Ann Trader', pitch: 'Line one.\n\nLine two.', x: 'https://x.com/ann' };

describe('profile schema (mirrors VaultProfiles._check)', () => {
  it('accepts a normal profile', () => {
    expect(profileSchema.safeParse(valid).success).toBe(true);
  });

  it('needs a name', () => {
    expect(profileSchema.safeParse({ ...valid, name: '   ' }).success).toBe(false);
  });

  it('counts bytes, not characters', () => {
    expect(byteLength('Ана')).toBe(6);
    const ascii = 'a'.repeat(MAX_PITCH);
    expect(profileSchema.safeParse({ ...valid, pitch: ascii }).success).toBe(true);
    // 1,000 two-byte letters plus one more character: 2,001 bytes.
    expect(profileSchema.safeParse({ ...valid, pitch: `${'Ж'.repeat(1000)}a` }).success).toBe(false);
  });

  it('refuses control characters, except line feeds in the pitch', () => {
    expect(badCharacter('a\nb', true)).toBe(-1);
    expect(badCharacter('a\nb')).toBe(1);
    expect(badCharacter('a\tb', true)).toBe(1);
    expect(badCharacter('a\u007f', true)).toBe(1);
    expect(profileSchema.safeParse({ ...valid, headline: 'two\nlines' }).success).toBe(false);
  });

  it('takes https links only, and ipfs for the avatar', () => {
    expect(isProfileUrl('')).toBe(true);
    expect(isProfileUrl('https://t.me/ann')).toBe(true);
    expect(isProfileUrl('https://')).toBe(false);
    expect(isProfileUrl('http://t.me/ann')).toBe(false);
    expect(isProfileUrl('javascript:alert(1)')).toBe(false);
    expect(isProfileUrl('https://a.b/c d')).toBe(false);
    expect(isProfileUrl('ipfs://bafy')).toBe(false);
    expect(isProfileUrl('ipfs://bafy', true)).toBe(true);
    expect(isProfileUrl(`https://${'a'.repeat(200)}`)).toBe(false);
    expect(profileSchema.safeParse({ ...valid, website: 'ftp://x' }).success).toBe(false);
  });

  it('keeps accent and metrics inside the contract palette and list', () => {
    expect(profileSchema.safeParse({ ...valid, accent: ACCENTS.length }).success).toBe(false);
    expect(profileSchema.safeParse({ ...valid, metrics: 2 ** METRICS.length }).success).toBe(false);
    expect(profileSchema.safeParse({ ...valid, metrics: 2 ** METRICS.length - 1 }).success).toBe(true);
  });
});

describe('profile helpers', () => {
  it('maps metric bits both ways', () => {
    expect(metricsOf(maskOf(['pnl', 'lockup']))).toEqual(['pnl', 'lockup']);
    expect(maskOf(['return30d'])).toBe(1);
    expect(metricsOf(DEFAULT_METRICS)).toContain('fees');
  });

  it('loads ipfs avatars through the gateway and refuses other schemes', () => {
    expect(avatarSrc('ipfs://bafy/a.png')).toBe('https://ipfs.io/ipfs/bafy/a.png');
    expect(avatarSrc('ipfs://ipfs/bafy')).toBe('https://ipfs.io/ipfs/bafy');
    expect(avatarSrc('https://a.example/a.png')).toBe('https://a.example/a.png');
    expect(avatarSrc('data:image/png;base64,AA')).toBeNull();
  });

  it('sends the trimmed name and lets the contract set the time', () => {
    const arg = toProfileArg({ ...valid, name: ' Ann ' });
    expect(arg.name).toBe('Ann');
    expect(arg.updatedAt).toBe(0n);
  });
});

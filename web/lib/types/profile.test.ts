import { stringToHex } from 'viem';
import { describe, expect, it } from 'vitest';

import {
  ACCENTS,
  DEFAULT_METRICS,
  EMPTY_PROFILE,
  MAX_PITCH,
  METRICS,
  PROFILE_KEYS,
  avatarSrc,
  badCharacter,
  byteLength,
  entriesToSave,
  isProfileUrl,
  keyHex,
  keyOf,
  legacyProfile,
  maskOf,
  metricsOf,
  profileFromEntries,
  profileSchema,
  splitBySize,
  textOf,
  toFormValues,
} from './profile';

const valid = { ...EMPTY_PROFILE, name: 'Ann Trader', pitch: 'Line one.\n\nLine two.', x: 'https://x.com/ann' };

describe('profile schema (the site’s rules; the contract checks sizes only)', () => {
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

  it('keeps accent and metrics inside the palette and the list', () => {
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
});

describe('registry encoding', () => {
  it('keys are the ASCII name right-padded to 32 bytes, values are UTF-8 text', () => {
    expect(keyHex('name')).toBe(`0x${Buffer.from('name').toString('hex').padEnd(64, '0')}`);
    expect(keyOf(keyHex('link.telegram'))).toBe('link.telegram');
    expect(textOf(stringToHex('Ана'))).toBe('Ана');
    expect(textOf('0x')).toBe('');
  });

  it('decodes the entries into a profile, with defaults for missing keys and unknown keys ignored', () => {
    const entries = [
      { key: keyHex(PROFILE_KEYS.name), value: stringToHex('Ann') },
      { key: keyHex(PROFILE_KEYS.accent), value: stringToHex('2') },
      { key: keyHex('something.new'), value: stringToHex('later') },
    ];
    const profile = profileFromEntries(entries, 1234n);
    expect(profile).toMatchObject({ name: 'Ann', headline: '', accent: 2, metrics: DEFAULT_METRICS, updatedAt: 1234n });
    expect(profileFromEntries([], 0n)).toBeNull();
    // A number that is not one falls back to the default.
    expect(
      profileFromEntries([{ key: keyHex(PROFILE_KEYS.metrics), value: stringToHex('all of them') }], 1n)?.metrics,
    ).toBe(DEFAULT_METRICS);
  });

  it('drops a stored link the form would refuse (the registry takes any bytes)', () => {
    const entries = [
      { key: keyHex(PROFILE_KEYS.name), value: stringToHex('Ann') },
      { key: keyHex(PROFILE_KEYS.website), value: stringToHex('javascript:alert(1)') },
      { key: keyHex(PROFILE_KEYS.telegram), value: stringToHex('http://t.me/ann') },
      { key: keyHex(PROFILE_KEYS.x), value: stringToHex('https://x.com/ann') },
    ];
    expect(profileFromEntries(entries, 1n)).toMatchObject({ website: '', telegram: '', x: 'https://x.com/ann' });
    const legacy = { ...profileFromEntries(entries, 1n)!, discord: 'data:text/html,hi' };
    expect(legacyProfile(legacy)?.discord).toBe('');
    expect(legacyProfile({ ...legacy, name: '' })).toBeNull();
  });

  it('decodes what importLegacy writes (numbers in decimal, empty fields skipped)', () => {
    const entries = [
      { key: keyHex('name'), value: stringToHex('Ann Trader') },
      { key: keyHex('link.x'), value: stringToHex('https://x.com/ann') },
      { key: keyHex('card.accent'), value: stringToHex('2') },
      { key: keyHex('card.metrics'), value: stringToHex('255') },
    ];
    expect(profileFromEntries(entries, 5n)).toMatchObject({
      x: 'https://x.com/ann',
      discord: '',
      accent: 2,
      metrics: 255,
    });
  });

  it('a new profile sends the filled fields and the card settings, trimmed name', () => {
    const entries = entriesToSave({ ...valid, name: ' Ann ' }, null);
    const keys = entries.map((e) => keyOf(e.key));
    expect(keys).toEqual(['name', 'pitch', 'link.x', 'card.accent', 'card.metrics']);
    expect(textOf(entries[0].value)).toBe('Ann');
    expect(textOf(entries[4].value)).toBe(String(DEFAULT_METRICS));
  });

  it('an edit sends only the changed fields, an emptied field as a removal', () => {
    const saved = toFormValues(profileFromEntries(entriesToSave(valid, null), 1n));
    expect(entriesToSave(saved, saved)).toEqual([]);
    const entries = entriesToSave({ ...saved, headline: 'Majors only', x: '' }, saved);
    expect(entries.map((e) => [keyOf(e.key), textOf(e.value)])).toEqual([
      ['headline', 'Majors only'],
      ['link.x', ''],
    ]);
    expect(entries[1].value).toBe('0x');
  });

  it('splits a save into the largest value and the rest', () => {
    const entries = entriesToSave({ ...valid, headline: 'short', pitch: 'p'.repeat(2000) }, null);
    const [first, rest] = splitBySize(entries);
    expect(first.map((e) => keyOf(e.key))).toEqual(['pitch']);
    expect(rest.length).toBe(entries.length - 1);
    expect(rest.map((e) => keyOf(e.key))).not.toContain('pitch');
  });
});

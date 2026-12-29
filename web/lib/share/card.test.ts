import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import messages from '@/i18n/messages.json';

import { ADVANCES, MONO_ADVANCE, OWN_LETTERS, SET_LETTERS } from './advances';
import {
  CARD_SIZES,
  cardLayout,
  DEFAULT_CARD,
  newVaultCard,
  textWidth,
  vaultCardTexts,
  wrap,
  writtenIn,
  type CardFormat,
  type CardVault,
  type CardWords,
} from './card';

const words: CardWords = (key, values = {}) =>
  messages.en.ShareCard[key].replace(/\{(\w+)\}/g, (_, name: string) => values[name]);

const VAULT: CardVault = {
  address: '0x8ec398b7b69e7f06c312d218cc4e19891da0d498' as Address,
  name: 'Basis desk',
  leader: '0x5f1c205ccd596e6257a93fc92a76f8e22bed8f4c' as Address,
  mode: 'public',
  feeBps: 2000,
  leaderStake: 1,
  month: null,
  sinceLaunch: 0.004,
  maxDrawdown: 0.139,
  ageDays: 2,
  profile: null,
};

describe('what a card says', () => {
  it('a vault under 30 days old is new, with its stake and fee', () => {
    expect(vaultCardTexts(VAULT, words)).toEqual({
      brand: 'OpenVaults, public vault',
      title: 'Basis desk',
      by: 'by 0x5F1c…8F4C',
      line: null,
      figure: { value: 'New', note: 'under 30 days of record', tone: 'ink' },
      facts: 'Leader stake 100%, fee 20%',
      link: 'openvaults.io/vault/0x8EC3…d498',
    });
  });

  it('a month of record shows the 30-day return and the largest fall', () => {
    const old = { ...VAULT, mode: 'api' as const, ageDays: 64, month: 0.1123, maxDrawdown: 0.052, leaderStake: 0.14 };
    const texts = vaultCardTexts(old, words);
    expect(texts.brand).toBe('OpenVaults, API vault');
    expect(texts.figure).toEqual({ value: '+11.2%', note: '30-day return', tone: 'gain' });
    expect(texts.facts).toBe('Max drawdown −5.2%, leader stake 14%, fee 20%');
    const since = vaultCardTexts({ ...old, sinceLaunch: -0.03 }, words, {
      metric: 'since',
      drawdown: false,
      stake: false,
    });
    expect(since.figure).toEqual({ value: '−3.0%', note: 'since launch', tone: 'loss' });
    expect(since.facts).toBe('Fee 20%');
  });

  it('leaves out what nobody measured', () => {
    // The contracts alone give no return: an older vault then has no figure rather than "New" or a zero.
    expect(vaultCardTexts({ ...VAULT, ageDays: 64 }, words).figure).toBeNull();
    expect(vaultCardTexts({ ...VAULT, ageDays: null }, words).figure).toBeNull();
    expect(vaultCardTexts({ ...VAULT, leaderStake: null, feeBps: null }, words).facts).toBeNull();
    expect(vaultCardTexts({ ...VAULT, feeBps: 0 }, words, { ...DEFAULT_CARD, stake: false }).facts).toBe('No fee');
  });

  it('a vault the list has not read yet is new, by what its contract says', () => {
    const details = {
      name: 'Basis desk',
      state: { leader: VAULT.leader, mode: 0 },
      performanceFeeBps: 2000,
    } as Parameters<typeof newVaultCard>[1];
    const texts = vaultCardTexts(newVaultCard(VAULT.address, details, 1, 0), words);
    expect(texts.brand).toBe('OpenVaults, API vault');
    expect(texts.figure?.value).toBe('New');
    expect(texts.facts).toBe('Leader stake 100%, fee 20%');
    // Its age is not known either: no figure instead of a guess.
    expect(vaultCardTexts(newVaultCard(VAULT.address, details, null, null), words).figure).toBeNull();
  });

  it('keeps what leaders write to plain lines the fonts can draw', () => {
    const texts = vaultCardTexts(
      { ...VAULT, name: ' Volt\n\u0007🚀 ', profile: { name: '🐳', headline: 'Majors  only\u2028✅ both ways' } },
      words,
    );
    expect(texts.title).toBe('Volt');
    expect(texts.by).toBe('by 0x5F1c…8F4C');
    expect(texts.line).toBe('Majors only both ways');
    // Text symbols too: next/og would fetch a picture for each. Digits and the marks the fonts have stay.
    const symbols = vaultCardTexts({ ...VAULT, name: 'I ❤ HYPE™ #1️⃣ ↗ 24/7' }, words);
    expect(symbols.title).toBe('I HYPE™ #1 24/7');
    const typed = vaultCardTexts(
      {
        ...VAULT,
        name: 'USD\u20ae ★ carry',
        profile: { name: 'Zoe\u0301\u200b', headline: 'Sharpe ≥ 2 → no leverage' },
      },
      words,
    );
    expect(typed).toMatchObject({ title: 'USDT carry', by: 'by Zoé', line: 'Sharpe >= 2 -> no leverage' });
  });
});

describe('where a card puts it', () => {
  const long = {
    ...VAULT,
    name: 'Delta neutral funding harvest across the whole',
    ageDays: 90,
    month: -0.1234,
    maxDrawdown: 0.3456,
    profile: {
      name: 'A leader with a name of forty-eight characters..',
      headline:
        'Momentum on majors, both directions, no trades over the weekend and none before the macro prints, sized small',
    },
  };

  it.each(Object.keys(CARD_SIZES) as CardFormat[])('%s: every line inside the card, none over another', (format) => {
    for (const vault of [VAULT, long, { ...long, name: 'W'.repeat(48) }, { ...VAULT, name: 'i'.repeat(48) }]) {
      const { width, height, art, lines } = cardLayout(vaultCardTexts(vault, words), format);
      const sorted = [...lines].sort((a, b) => a.y - b.y);
      sorted.forEach((line, i) => {
        expect(line.x + textWidth(line.text, line.font, line.size)).toBeLessThanOrEqual(width - 40);
        expect(line.y).toBeLessThan(height - 30);
        if (format === 'wide') expect(line.x).toBeGreaterThan(art.width);
        else expect(line.y - line.size).toBeGreaterThan(art.height);
        // A line's letters take about three quarters of its size above the baseline.
        if (i) expect(line.y - line.size * 0.74).toBeGreaterThan(sorted[i - 1].y);
      });
    }
  });

  it('sets a short name large and a long one smaller on up to three lines', () => {
    const titles = (name: string) =>
      cardLayout(vaultCardTexts({ ...VAULT, name }, words), 'wide').lines.filter((line) => line.font === 'sansBold');
    expect(titles('Basis desk')).toMatchObject([{ text: 'Basis desk', size: 70 }]);
    const three = titles(long.name);
    expect(three.map((line) => line.text).join(' ')).toBe(long.name);
    expect(three.length).toBeLessThanOrEqual(3);
  });

  it('ends what does not fit after a whole word', () => {
    expect(wrap('one two three four five six', 'mono', 10, 60, 2)).toEqual(['one two', 'three…']);
    expect(wrap('abcdefghijklmnop', 'mono', 10, 30, 2)).toEqual(['abcde', 'fghi…']);
  });
});

/** A TrueType file's glyph for a character, 0 when it has none, and how wide that is (cmap format 4 and hmtx). */
function readFont(file: string) {
  const font = fs.readFileSync(path.resolve(__dirname, '../../assets/fonts', file));
  const table = (tag: string) => {
    for (let i = 0; i < font.readUInt16BE(4); i++) {
      const at = 12 + i * 16;
      if (font.toString('latin1', at, at + 4) === tag) return font.readUInt32BE(at + 8);
    }
    throw new Error(`${file}: no ${tag}`);
  };
  const cmap = table('cmap');
  let map = 0;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (font.readUInt16BE(at) === 4) map = at;
  }
  const segments = font.readUInt16BE(map + 6);
  const glyph = (code: number) => {
    for (let s = 0; s < segments; s += 2) {
      const start = font.readUInt16BE(map + 16 + segments + s);
      if (code > font.readUInt16BE(map + 14 + s) || code < start) continue;
      const delta = font.readUInt16BE(map + 16 + segments * 2 + s);
      const rangeAt = map + 16 + segments * 3 + s;
      const range = font.readUInt16BE(rangeAt);
      const id = range ? font.readUInt16BE(rangeAt + range + (code - start) * 2) : code;
      return (id + delta) & 0xffff;
    }
    return 0;
  };
  const metrics = font.readUInt16BE(table('hhea') + 34);
  const hmtx = table('hmtx');
  return { glyph, width: (code: number) => font.readUInt16BE(hmtx + Math.min(glyph(code), metrics - 1) * 4) };
}

it('the width tables are the fonts’ own', () => {
  const advancesOf = (file: string) => Array.from({ length: 95 }, (_, i) => readFont(file).width(0x20 + i));
  expect(advancesOf('HankenGrotesk-Regular.ttf')).toEqual([...ADVANCES.sans]);
  expect(advancesOf('HankenGrotesk-SemiBold.ttf')).toEqual([...ADVANCES.sansBold]);
  expect(new Set(advancesOf('DMMono-Regular.ttf'))).toEqual(new Set([MONO_ADVANCE]));
  expect(new Set(advancesOf('DMMono-Medium.ttf'))).toEqual(new Set([MONO_ADVANCE]));
});

describe('letters the fonts lack', () => {
  it('are all but those every one of the fonts has', () => {
    const own = Array.from({ length: 0x10000 }, (_, code) => code).filter((code) =>
      OWN_LETTERS.test(String.fromCharCode(code)),
    );
    expect(own.length).toBeGreaterThan(200);
    for (const file of ['HankenGrotesk-Regular', 'HankenGrotesk-SemiBold', 'DMMono-Regular', 'DMMono-Medium']) {
      const { glyph } = readFont(`${file}.ttf`);
      expect(own.filter((code) => glyph(code) === 0)).toEqual([]);
    }
  });

  it('take the whole text with them: the address stands for the name', () => {
    expect(writtenIn(OWN_LETTERS, VAULT)).toBe(VAULT);
    expect(writtenIn(OWN_LETTERS, { ...VAULT, name: 'Café 🚀' }).name).toBe('Café 🚀');
    const vault = { ...VAULT, name: 'Мой фонд', profile: { name: 'Łódź desk', headline: 'Երևան, no leverage' } };
    const title = { title: 'Мой фонд', by: 'by Łódź desk' };
    expect(vaultCardTexts(vault, words)).toMatchObject({ ...title, line: 'Երևան, no leverage' });
    expect(vaultCardTexts(writtenIn(SET_LETTERS, vault), words)).toMatchObject({ ...title, line: null });
    expect(vaultCardTexts(writtenIn(OWN_LETTERS, vault), words)).toMatchObject({
      title: '0x8EC3…d498',
      by: 'by 0x5F1c…8F4C',
      line: null,
    });
  });

  it('are borrowed for the scripts the server sets right', () => {
    const can = [
      'Désk',
      'Мой фонд',
      'Δ neutral',
      'Łódź żółw',
      'Quỹ Việt',
      '量化、对冲！',
      'データ「夜」',
      '퀀트 데스크',
    ];
    expect(can.filter((text) => !SET_LETTERS.test(text))).toEqual([]);
    const cannot = ['صندوق', 'קרן', 'फंड', 'กองทุน', 'Երևան', 'ფონდი'];
    expect(cannot.filter((text) => SET_LETTERS.test(text))).toEqual([]);
  });
});

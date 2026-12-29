import { getAddress } from 'viem';

import { siteLabel } from '@/lib/config/site';
import { formatBps, formatFraction, formatSignedFraction, shortAddress } from '@/lib/utils/format';
import { hasMonth } from '@/lib/math/ranking';
import { MONTH_DAYS } from '@/lib/math/thresholds';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { kindOfMode } from '@/lib/vaults/kinds';
import type { VaultStats } from '@/lib/vaults/stats';

import { FACES, type CardFont } from './faces';
import { FACE_METRICS } from './faces.generated';
import { OWN_LETTERS } from './letters';

/**
 * A vault's share card: its ink on one side, its name and figures on the other. This file decides what the card says
 * and where every line stands; the server draws it for link previews (app/og) and the browser on a canvas
 * (lib/share/paint.ts), so the picture under a link and the one a leader posts are the same card.
 */

/** A post on X and a link preview, a square post, a story. */
export const CARD_SIZES = { wide: [1200, 630], square: [1080, 1080], story: [1080, 1920] } as const;
export type CardFormat = keyof typeof CARD_SIZES;

/** The card's two looks: the art's own paper, and the app's dark sheet (AppShell's --ink-paper and --ink-indigo). */
export const CARD_THEMES = {
  night: {
    paper: '#1a1d1f',
    indigo: '#6a82c2',
    ink: '#e7e9ea',
    dim: '#a3a9ae',
    gain: '#6cc396',
    loss: '#ef7f66',
  },
  paper: {
    paper: '#efe6d1',
    indigo: '#1d2a4a',
    ink: '#1d2a4a',
    dim: '#5a6070',
    gain: '#2f6b4f',
    loss: '#b8432c',
  },
} as const;
export type CardTheme = keyof typeof CARD_THEMES;

export type { CardFont } from './faces';
export type CardTone = 'ink' | 'dim' | 'gain' | 'loss';

/** What a card says, already worded. */
export type CardTexts = {
  /** The line over the title, set in capitals. */
  brand: string;
  title: string;
  by?: string | null;
  line?: string | null;
  figure?: { value: string; note: string; tone: CardTone } | null;
  facts?: string | null;
  link: string;
};

/** What the card reads of a vault. */
export type CardVault = Pick<
  VaultStats,
  | 'address'
  | 'name'
  | 'leader'
  | 'mode'
  | 'feeBps'
  | 'leaderStake'
  | 'month'
  | 'sinceLaunch'
  | 'maxDrawdown'
  | 'ageDays'
> & { profile?: { name: string; headline: string } | null };

/** The card of a vault the list does not have, created a moment ago: what its own contract says. */
export const newVaultCard = (
  address: CardVault['address'],
  details: Pick<VaultDetails, 'name' | 'state' | 'performanceFeeBps'>,
  leaderStake: number | null,
  ageDays: number | null,
): CardVault => ({
  address,
  name: details.name,
  leader: details.state.leader,
  mode: kindOfMode(details.state.mode),
  feeBps: details.performanceFeeBps,
  leaderStake,
  month: null,
  sinceLaunch: null,
  maxDrawdown: null,
  ageDays,
});

export type CardOptions = {
  /** The figure set large. */
  metric: 'month' | 'since';
  drawdown: boolean;
  stake: boolean;
};
export const DEFAULT_CARD: CardOptions = { metric: 'month', drawdown: true, stake: true };

/** The messages of the `ShareCard` namespace, however the caller got them (useTranslations, getTranslations). */
export type CardWords = (
  key: 'public' | 'api' | 'by' | 'new' | 'newNote' | 'monthNote' | 'sinceNote' | 'drawdown' | 'stake' | 'fee' | 'noFee',
  values?: Record<string, string>,
) => string;

/** One line of plain text: names and headlines come from the chain with whatever their author put in. */
export const plain = (text: string) => text.replace(/[\p{Cc}\s]+/gu, ' ').trim();

/** Signs the picture's fonts lack, as people without such a key type them. */
const TYPED: Record<string, string> = {
  ...{ '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~' },
  ...{ '∆': 'Δ', '₮': 'T', '₿': 'BTC' },
};

/** The same in signs the picture can show, so that a card is the same on every machine. Emoji and symbols like ❤ or ★
 *  are left out: its fonts have none, and the server would fetch each from a stranger's CDN or draw a box. */
const drawable = (text: string) =>
  plain(
    text
      .normalize()
      .replace(/\p{Cf}|\ufe0e|\ufe0f|\u20e3/gu, '')
      .replace(/\p{S}|\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu, (sign) =>
        OWN_LETTERS.test(sign) ? sign : (TYPED[sign] ?? ' '),
      ),
  );

/** The vault with only the texts these letters can write; the same object when that is all of them. A text that needs
 *  another letter is left out whole: half a name would be another name. */
export function writtenIn(letters: RegExp, vault: CardVault): CardVault {
  const written = (text: string) => (letters.test(drawable(text)) ? text : '');
  const name = written(vault.name);
  const profile = vault.profile && { name: written(vault.profile.name), headline: written(vault.profile.headline) };
  const isWhole =
    name === vault.name && profile?.name === vault.profile?.name && profile?.headline === vault.profile?.headline;
  return isWhole ? vault : { ...vault, name, profile };
}

const short = (address: string) => shortAddress(getAddress(address));

/** The vault's name as a title; its address when the name shows nothing. */
export const titleOf = (vault: Pick<CardVault, 'address' | 'name'>) => plain(vault.name) || short(vault.address);

/** Who runs it: the profile's name, else the short address. */
export const leaderOf = (vault: Pick<CardVault, 'leader' | 'profile'>) =>
  plain(vault.profile?.name ?? '') || short(vault.leader);

/** The card's words for a vault. Figures it does not know are left out; a vault under 30 days old is "New". */
export function vaultCardTexts(vault: CardVault, t: CardWords, options: CardOptions = DEFAULT_CARD): CardTexts {
  const fraction = options.metric === 'since' ? vault.sinceLaunch : vault.month;
  const young = vault.ageDays !== null && vault.ageDays < MONTH_DAYS;
  const measured = options.metric === 'since' ? !young && fraction !== null : hasMonth(vault);
  const figure: CardTexts['figure'] = young
    ? { value: t('new'), note: t('newNote'), tone: 'ink' }
    : measured && fraction !== null
      ? {
          value: formatSignedFraction(fraction, 1),
          note: t(options.metric === 'since' ? 'sinceNote' : 'monthNote'),
          tone: fraction > 0 ? 'gain' : fraction < 0 ? 'loss' : 'ink',
        }
      : null;
  const facts = [
    // A return never stands without the fall that came with it, unless the leader turns that off.
    options.drawdown && figure && !young && vault.maxDrawdown
      ? t('drawdown', { pct: formatFraction(vault.maxDrawdown) })
      : null,
    options.stake && vault.leaderStake !== null ? t('stake', { pct: formatFraction(vault.leaderStake, 0) }) : null,
    vault.feeBps === null ? null : vault.feeBps === 0 ? t('noFee') : t('fee', { fee: formatBps(vault.feeBps) }),
  ]
    .filter((fact) => fact !== null)
    .join(', ');
  return {
    brand: t(vault.mode === 'api' ? 'api' : 'public'),
    title: drawable(vault.name) || short(vault.address),
    by: t('by', { leader: drawable(vault.profile?.name ?? '') || short(vault.leader) }),
    line: drawable(vault.profile?.headline ?? '') || null,
    figure,
    facts: facts ? facts[0].toUpperCase() + facts.slice(1) : null,
    link: siteLabel(`/vault/${short(vault.address)}`),
  };
}

/** A line as both painters draw it: `y` is the baseline. */
export type CardLine = { text: string; x: number; y: number; size: number; font: CardFont; tone: CardTone };
export type CardLayout = {
  width: number;
  height: number;
  /** The art fills this box from the top left corner. */
  art: { width: number; height: number };
  lines: CardLine[];
};

/** How wide a text is at a size, in pixels. A character the tables do not have counts as a full square, or as the one
 *  width of a monospaced face when it is not a wide letter (CJK and beyond). */
export function textWidth(text: string, font: CardFont, size: number): number {
  const { advances, fixed, unitsPerEm } = FACE_METRICS[FACES[font].file];
  let sum = 0;
  for (const char of text) {
    const code = char.codePointAt(0)! - 0x20;
    sum += advances[code] ?? (fixed !== null && code < 0x3000 ? fixed : unitsPerEm);
  }
  return (sum * size) / unitsPerEm;
}

const fits = (text: string, font: CardFont, size: number, width: number) => textWidth(text, font, size) <= width;

/** The text cut to a width, with an ellipsis when something was cut: after a whole word where one is near. */
function cut(text: string, font: CardFont, size: number, width: number): string {
  if (fits(text, font, size, width)) return text;
  const chars = [...text];
  while (chars.length > 1 && !fits(`${chars.join('')}…`, font, size, width)) chars.pop();
  const kept = chars.join('');
  const space = kept.lastIndexOf(' ');
  const whole = text[kept.length] === ' ' || space < kept.length / 2 ? kept : kept.slice(0, space);
  return `${whole.replace(/[\s,.;:]+$/, '')}…`;
}

/** The text in at most `most` lines; a word longer than a line is broken, what does not fit ends in an ellipsis. */
export function wrap(text: string, font: CardFont, size: number, width: number, most: number): string[] {
  const lines: string[] = [];
  let line = '';
  const words = text.split(' ').flatMap((word) => {
    const parts: string[] = [];
    let part = '';
    for (const char of word) {
      if (part && !fits(part + char, font, size, width)) {
        parts.push(part);
        part = '';
      }
      part += char;
    }
    return [...parts, part];
  });
  for (const word of words) {
    const longer = line ? `${line} ${word}` : word;
    if (!line || fits(longer, font, size, width)) line = longer;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= most) return lines;
  return [...lines.slice(0, most - 1), cut(lines.slice(most - 1).join(' '), font, size, width)];
}

/** Where every line of the card stands. The title takes what the rest leaves: up to three lines, smaller when long. */
export function cardLayout(texts: CardTexts, format: CardFormat): CardLayout {
  const [width, height] = CARD_SIZES[format];
  const wide = format === 'wide';
  const art = wide
    ? { width: Math.round(width * 0.38), height }
    : { width, height: Math.round(height * (format === 'square' ? 0.38 : 0.45)) };
  const margin = wide ? 48 : 72;
  const x = wide ? art.width + margin : margin;
  const room = width - x - margin;
  const top = wide ? 44 : art.height + 56;
  const bottom = height - (wide ? 44 : format === 'story' ? 150 : 60);
  const s = wide ? 1 : 1.12;
  const lines: CardLine[] = [];
  /** One line at most `size` large: smaller when it does not fit, cut when even that is too long. */
  const put = (text: string, y: number, size: number, font: CardFont, tone: CardTone) => {
    const natural = textWidth(text, font, size);
    const fitted = natural > room ? Math.max(size * 0.7, Math.floor((size * room) / natural)) : size;
    lines.push({ text: cut(text, font, fitted, room), x, y, size: fitted, font, tone });
  };

  let y = top + 26 * s;
  put(texts.brand.toUpperCase(), y, 26 * s, 'monoBold', 'dim');

  // The block at the bottom, from the last line up; `floor` is the highest it reaches.
  const big = texts.line && format !== 'story' ? 64 * s : 84 * s;
  let z = bottom;
  put(texts.link, z, 28 * s, 'mono', 'dim');
  if (texts.facts) put(texts.facts, (z -= 46 * s), 30 * s, 'mono', 'ink');
  if (texts.figure) {
    put(texts.figure.note, (z -= 52 * s), 30 * s, 'sans', 'dim');
    put(texts.figure.value, (z -= 42 * s), big, 'mono', texts.figure.tone);
    z -= big * 0.72;
  } else z -= 30 * s;
  const floor = z - 14 * s;

  const small = 34 * s;
  const about = texts.line ? wrap(texts.line, 'sans', small, room, 2) : [];
  const below = (texts.by ? 42 * s : 0) + (about.length ? 10 + about.length * 44 * s : 0);
  let size = wide ? 70 : 84;
  let title = wrap(texts.title, 'sansBold', size, room, 3);
  while (size > 40 && y + 16 + title.length * size * 1.08 + below > floor) {
    size -= 4;
    title = wrap(texts.title, 'sansBold', size, room, 3);
  }
  y += 16;
  for (const text of title) {
    y += size * 1.08;
    lines.push({ text, x, y: y - size * 0.12, size, font: 'sansBold', tone: 'ink' });
  }
  if (texts.by) put(texts.by, (y += 42 * s), small, 'sans', 'dim');
  if (about.length) y += 10;
  for (const text of about) lines.push({ text, x, y: (y += 44 * s), size: small, font: 'sans', tone: 'ink' });

  return { width, height, art, lines };
}

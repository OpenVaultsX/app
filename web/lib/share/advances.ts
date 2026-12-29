/**
 * Advance widths of U+0020 to U+007E in the faces a share card is set in, in thousandths of the font size, read from
 * assets/fonts. With them the layout knows how wide a line is without a browser or a font parser, so the server's
 * picture and the browser's break a long name at the same place. card.test.ts compares them with the fonts.
 */
export const ADVANCES = {
  // prettier-ignore
  sans: [
    260, 240, 338, 699, 560, 747, 686, 174, 222, 222, 398, 560, 240, 327, 240, 418, 560, 560, 560, 560, 560, 560, 560,
    560, 560, 560, 240, 240, 560, 560, 560, 516, 874, 637, 601, 704, 682, 585, 565, 731, 678, 246, 552, 634, 495, 839,
    676, 748, 554, 774, 598, 564, 587, 656, 656, 957, 641, 602, 582, 258, 448, 258, 552, 405, 292, 540, 587, 518, 587,
    540, 335, 514, 547, 226, 226, 532, 265, 828, 547, 577, 587, 587, 407, 470, 346, 547, 521, 748, 520, 521, 472, 239,
    258, 239, 560,
  ],
  // prettier-ignore
  sansBold: [
    260, 248, 357, 696, 560, 739, 696, 186, 259, 259, 399, 560, 240, 327, 240, 420, 560, 560, 560, 560, 560, 560, 560,
    560, 560, 560, 240, 240, 560, 560, 560, 515, 874, 661, 608, 708, 676, 580, 560, 734, 688, 258, 554, 653, 501, 851,
    685, 748, 559, 782, 607, 572, 585, 657, 666, 972, 660, 617, 598, 286, 460, 286, 602, 463, 306, 544, 579, 521, 579,
    541, 344, 520, 559, 239, 239, 550, 273, 838, 559, 574, 579, 579, 420, 471, 360, 559, 530, 752, 534, 530, 471, 268,
    267, 268, 560,
  ],
} as const;

/** Every character of the mono face is this wide. */
export const MONO_ADVANCE = 600;

/** What all four faces have, as the inside of a pattern's brackets. */
const OWN =
  ' -~\\u00a0-\\u00ff\\u0102\\u0131\\u0152\\u0153\\u02c6\\u02da\\u02dc\\u2013\\u2014\\u2018-\\u201a\\u201c-\\u201e' +
  '\\u2022\\u2026\\u2039\\u203a\\u2044\\u20ac\\u2122\\u2212\\u2215';

/** A text the faces have every letter of. */
export const OWN_LETTERS = new RegExp(`^[${OWN}]*$`);

/**
 * A text the server can set with letters of others too: in scripts whose letters stand one after another. Its picture
 * library also takes Arabic and Hindi, and joins them wrong; of Armenian or Georgian it draws boxes.
 */
export const SET_LETTERS = new RegExp(
  `^[${OWN}\\p{P}\\p{scx=Latin}\\p{scx=Cyrillic}\\p{scx=Greek}\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Hangul}]*$`,
  'u',
);

/** What all four faces have (lib/share/faces.ts), as the inside of a pattern's brackets. */
const OWN =
  ' -~\\u00a0-\\u00ff\\u0102\\u0131\\u0152\\u0153\\u02c6\\u02da\\u02dc\\u2013\\u2014\\u2018-\\u201a\\u201c-\\u201e' +
  '\\u2022\\u2026\\u2039\\u203a\\u2044\\u20ac\\u2122\\u2212\\u2215';

/** A text the faces have every letter of; card.test.ts checks it against the fonts. */
export const OWN_LETTERS = new RegExp(`^[${OWN}]*$`);

/**
 * A text the server can set with letters of others too: in scripts whose letters stand one after another. Its picture
 * library also takes Arabic and Hindi, and joins them wrong; of Armenian or Georgian it draws boxes.
 */
export const SET_LETTERS = new RegExp(
  `^[${OWN}\\p{P}\\p{scx=Latin}\\p{scx=Cyrillic}\\p{scx=Greek}\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Hangul}]*$`,
  'u',
);

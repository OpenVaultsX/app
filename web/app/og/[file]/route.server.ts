import { getTranslations } from 'next-intl/server';
import { isAddress } from 'viem';

import { defaultLocale } from '@/i18n/locales';
import { inkReturn } from '@/lib/art/inkArt';
import { readVaultPreview } from '@/lib/data/preview';
import { OWN_LETTERS, SET_LETTERS } from '@/lib/share/letters';
import { cardLayout, vaultCardTexts, writtenIn, type CardVault } from '@/lib/share/card';

import { drawCard, png, withBorrowedLetters } from '../draw';

/**
 * The picture of a link to one of our vaults: /og/<address>.png, 1200×630. It sits outside [locale] and ends in a
 * file extension, so neither the locale redirect nor the page policy (proxy.ts) touches it. It takes nothing but the
 * address: a text in the query would let anyone put words of their own on a card that carries our name.
 *
 * X keeps the picture it fetched for days, so an old one must never be served: caches in front hold it for a minute,
 * and the drawings kept here are found by what they say. The static export (GitHub Pages) has no server to draw one:
 * its build leaves this route out (the `.server.ts` extension, next.config.ts) and those pages show the site's picture.
 */

const MAX_AGE_S = 60;
const KEEP_DRAWINGS = 60;
const drawings = new Map<string, Promise<ArrayBuffer>>();

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const address = file.replace(/\.png$/, '');
  const vault = file.endsWith('.png') && isAddress(address, { strict: false }) ? await readVaultPreview(address) : null;
  if (!vault) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const t = await getTranslations({ locale: defaultLocale, namespace: 'ShareCard' });
  const texts = vaultCardTexts(vault, t);
  const key = JSON.stringify([address.toLowerCase(), inkReturn(vault.month), texts]);
  let drawing = drawings.get(key);
  if (!drawing) {
    const draw = (of: CardVault) => drawCard(cardLayout(vaultCardTexts(of, t), 'wide'), address, vault.month);
    const whole = writtenIn(SET_LETTERS, vault);
    const own = writtenIn(OWN_LETTERS, whole);
    drawing =
      own === whole
        ? draw(own)
        : withBorrowedLetters(() => draw(whole)).catch(() => {
            // Not kept: the next visitor may get the whole of it.
            drawings.delete(key);
            return draw(own);
          });
    drawings.set(key, drawing);
    if (drawings.size > KEEP_DRAWINGS) drawings.delete(drawings.keys().next().value!);
    drawing.catch(() => drawings.delete(key));
  }
  return png(await drawing, MAX_AGE_S);
}

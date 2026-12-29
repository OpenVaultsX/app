import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getAddress, isAddress } from 'viem';

import { siteHref } from '@/lib/config/site';
import { readVaultPreviewWithin } from '@/lib/data/preview';
import { CARD_SIZES, leaderOf, plain, titleOf } from '@/lib/share/card';

type Props = { children: React.ReactNode; params: Promise<{ locale: string; address: string }> };

/**
 * What a link to any page of a vault shows: its name, its leader's headline (or what kind of vault it is and who runs
 * it) and its picture (app/og). An address that is no vault of ours, or that nobody could read within
 * PREVIEW_BUDGET_MS, keeps the site's own preview; so does the static export, whose pages are built without an
 * address. The picture route waits the whole read out.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, address } = await params;
  if (!isAddress(address, { strict: false })) return {};
  const vault = await readVaultPreviewWithin(address).catch(() => null);
  if (!vault) return {};
  const t = await getTranslations({ locale, namespace: 'Preview' });
  const title = titleOf(vault);
  const description =
    plain(vault.profile?.headline ?? '') || t(vault.mode === 'api' ? 'api' : 'public', { leader: leaderOf(vault) });
  const [width, height] = CARD_SIZES.wide;
  return {
    title: t('vaultTitle', { name: title }),
    description,
    openGraph: {
      type: 'website',
      siteName: t('brand'),
      title,
      description,
      images: [{ url: siteHref(`/og/${getAddress(address)}.png`), width, height, alt: title }],
    },
    twitter: { card: 'summary_large_image' },
  };
}

export default function VaultLayout({ children }: Props) {
  return children;
}

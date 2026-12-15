import { formatCompactUsd, formatSignedFraction, formatSignedUsd } from '@/lib/utils/format';

import { sortValue, type ListedVault, type SortKey } from './listing';

/** The figure a card leads with: the one the list is sorted by. `tone` colours it (null: neutral). */
export type Headline = { key: SortKey; text: string; tone: 'up' | 'down' | null };

const tone = (value: number) => (value >= 0 ? 'up' : 'down');

export function headline(vault: ListedVault, key: SortKey, now: number): Headline {
  const value = sortValue(vault, key);
  if (key === 'age') {
    if (vault.createdAt === null) return { key, text: '—', tone: null };
    const days = Math.max(0, Math.floor((now - vault.createdAt) / 86_400));
    return { key, text: String(days), tone: null };
  }
  if (value === null) return { key, text: '—', tone: null };
  switch (key) {
    case 'tvl':
      return { key, text: formatCompactUsd(value), tone: null };
    case 'month':
    case 'week':
    case 'apr':
      return { key, text: formatSignedFraction(value), tone: tone(value) };
    case 'pnlDay':
    case 'pnlMonth':
    case 'pnlAll':
      return { key, text: formatSignedUsd(value, true), tone: tone(value) };
    case 'drawdown':
      return { key, text: value === 0 ? '0%' : `−${(value * 100).toFixed(2)}%`, tone: value > 0.1 ? 'down' : null };
    case 'consistency':
      return { key, text: `${Math.round(value * 100)}%`, tone: value >= 0.5 ? 'up' : 'down' };
    case 'riskAdjusted':
      return { key, text: `${value < 0 ? '−' : ''}×${Math.abs(value).toFixed(1)}`, tone: tone(value) };
    case 'pnlPerValue':
      return { key, text: formatSignedFraction(value), tone: tone(value) };
    case 'followers':
      return { key, text: vault.followersCapped ? `${value}+` : String(value), tone: null };
    case 'leaderShare':
      return { key, text: `${(value * 100).toFixed(value < 0.1 ? 1 : 0)}%`, tone: null };
    case 'custom':
      return { key, text: String(Math.round(value)), tone: null };
  }
}

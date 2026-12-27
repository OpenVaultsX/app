'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { MoreDex, MoreSpot } from '@/lib/terminal/markets';

import styles from './MoreMarkets.module.scss';

type Props = {
  vault: Address;
  dexes: readonly MoreDex[];
  spots: readonly MoreSpot[];
  /** Re-reads the vault's lists once a dex or token is added, so its markets join the list. */
  onAdded: () => void;
};

/**
 * API vault, leader: the platform-allowed HIP-3 dexes and spot pairs the vault does not count in its NAV yet. Their
 * markets stay out of the terminal's list until the leader adds them here (addPerpDex / trackSpot): money traded on a
 * dex or token the contract does not read would be missing from the share price.
 */
const MoreMarkets: React.FC<Props> = ({ vault, dexes, spots, onAdded }) => {
  const t = useTranslations('MoreMarkets');
  const actions = useVaultActions(vault);
  if (!dexes.length && !spots.length) return null;
  const added = (ok: unknown) => {
    if (ok) onAdded();
  };

  return (
    <details className={styles.box}>
      <summary>{t('title', { count: dexes.length + spots.length })}</summary>
      <p className={styles.note}>{t('note')}</p>
      <table className={styles.list}>
        <tbody>
          {dexes.map((d) => (
            <tr key={`dex-${d.index}`}>
              <th>{t('dex', { label: d.label, count: d.markets })}</th>
              <td>
                <button
                  type="button"
                  disabled={actions.pending}
                  onClick={() => void actions.addPerpDex(d.index).then(added)}
                >
                  {t('addDex', { dex: d.name })}
                </button>
              </td>
            </tr>
          ))}
          {spots.map((s) => (
            <tr key={`spot-${s.spotIndex}`}>
              <th>{s.label}</th>
              <td>
                <button
                  type="button"
                  disabled={actions.pending}
                  onClick={() => void actions.trackSpot(s.token, s.spotIndex).then(added)}
                >
                  {t('trackSpot', { token: s.label.split('/')[0] })}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {dexes.length ? <p className={styles.note}>{t('margin')}</p> : null}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </details>
  );
};

export default MoreMarkets;

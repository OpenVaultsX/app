'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useHiddenMarkets, type HiddenMarketState } from '@/lib/hooks/useHiddenMarkets';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { DATE_LOCALE, formatCompactUsd, shortAddress } from '@/lib/utils/format';
import type { OutsideItem } from '@/lib/vaults/outside';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './OutsideFunds.module.scss';

type Props = { vault: Address; items: OutsideItem[]; total: number };

/**
 * Money on the vault's Hyperliquid account that the share price leaves out, with the recover() call that brings each
 * part back. Anyone can send it; the ones only the API key could have caused also stop the vault, and say so first.
 */
const OutsideFunds: React.FC<Props> = ({ vault, items: all, total }) => {
  const t = useTranslations('OutsideFunds');
  const actions = useVaultActions(vault);
  const hidden = useHiddenMarkets(vault);
  // A listed token that `reactivate` can bring back is shown there, not as a token counted at zero.
  const items = all.filter(
    (item) => item.kind !== 'token' || !hidden.some((h) => h.label.startsWith(`${item.where}/`)),
  );
  if (items.length === 0 && hidden.length === 0) return null;
  if (items.length === 0)
    return (
      <Hidden
        markets={hidden}
        actions={actions}
      />
    );

  const where = (item: OutsideItem) => (item.where.startsWith('0x') ? shortAddress(item.where) : item.where);
  const action = (item: OutsideItem) => {
    const call = item.recover;
    if (!call) return <span className={styles.where}>{t('noCall')}</span>;
    const run = () => actions.recover(call.kind, call.args);
    const label = item.lockedUntil ? t('reportLocked') : t('bringBack');
    if (!item.stops) {
      return (
        <Button
          size="small"
          theme="secondary"
          loading={actions.pending}
          onClick={run}
        >
          {label}
        </Button>
      );
    }
    return (
      <Confirm
        title={t('stopConfirm.title')}
        points={t.raw('stopConfirm.points') as string[]}
        confirmLabel={t('stopConfirm.ok')}
        cancelLabel={t('stopConfirm.cancel')}
        tone="danger"
        onConfirm={run}
        trigger={(open) => (
          <Button
            size="small"
            theme="danger"
            loading={actions.pending}
            onClick={open}
          >
            {label}
          </Button>
        )}
      />
    );
  };

  return (
    <section
      className={styles.box}
      aria-label={t('title')}
    >
      <strong>{total > 0 ? t('titleAmount', { amount: formatCompactUsd(total) }) : t('title')}</strong>
      <p className={styles.lead}>{t('lead')}</p>
      <table className={styles.table}>
        <tbody>
          {items.map((item) => (
            <tr key={`${item.kind}:${item.where}`}>
              <th scope="row">
                {t(`kind.${item.kind}`)} <span className={styles.where}>{where(item)}</span>
                <br />
                <span className={styles.where}>
                  {t(item.lockedUntil ? 'back.coreVaultLocked' : `back.${item.kind}`, {
                    recoverable: formatCompactUsd(item.recoverableUsd),
                    until: item.lockedUntil ? new Date(item.lockedUntil).toLocaleString(DATE_LOCALE) : '',
                  })}
                </span>
              </th>
              <td>{item.usd !== null ? formatCompactUsd(item.usd) : '—'}</td>
              <td>{action(item)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={styles.note}>{t('note')}</p>
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
      {hidden.length ? (
        <Hidden
          markets={hidden}
          actions={actions}
          nested
        />
      ) : null}
    </section>
  );
};

/**
 * Strict vaults: listed markets the vault holds a position or token in that its walks do not read (an order that
 * filled after a prune, tokens sent to the account), with the `reactivate` call anyone can send to count them again.
 */
const Hidden: React.FC<{
  markets: HiddenMarketState[];
  actions: ReturnType<typeof useVaultActions>;
  nested?: boolean;
}> = ({ markets, actions, nested }) => {
  const t = useTranslations('OutsideFunds');
  const rows = (
    <>
      <strong>{t('hidden.title')}</strong>
      <p className={styles.lead}>{t('hidden.lead')}</p>
      <table className={styles.table}>
        <tbody>
          {markets.map((market) => (
            <tr key={market.asset}>
              <th scope="row">
                {market.label}
                <br />
                <span className={styles.where}>{market.state === 'waits' ? t('hidden.waits') : t('hidden.ready')}</span>
              </th>
              <td>
                <Button
                  size="small"
                  theme="secondary"
                  disabled={market.state === 'waits'}
                  loading={actions.pending}
                  onClick={() => void actions.reactivate(market.asset)}
                >
                  {t('hidden.cta')}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
  if (nested) return rows;
  return (
    <section
      className={styles.box}
      aria-label={t('hidden.title')}
    >
      {rows}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </section>
  );
};

export default OutsideFunds;

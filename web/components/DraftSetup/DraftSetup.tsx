'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useDraftSetup } from '@/lib/hooks/useDraftSetup';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { marketLabel } from '@/lib/types/market';
import Button from '@/ui/Button/Button';
import Steps from '@/ui/Steps/Steps';

import { haltLine, waitsLine } from './haltLine';
import StartNow from './StartNow';
import styles from './DraftSetup.module.scss';

type Props = { vault: Address; leader: Address };

/**
 * A public vault's draft, for its leader on the vault's pages: how much of the chosen list is on chain, each batch
 * left and the start (ticks read from the chain), with "Add the remaining markets" and "Start". The chosen list is
 * kept in the browser it was chosen in; elsewhere only the start is offered, with what is listed.
 */
const DraftSetup: React.FC<Props> = ({ vault, leader }) => {
  const t = useTranslations('Draft');
  const markets = useMarkets();
  const setup = useDraftSetup(vault, leader);
  const label = (asset: number) => marketLabel(markets.data, asset);
  if (setup.loading || !setup.isDraft) return null;

  const { batches, batchDone, halt, at, waits } = setup;
  const lineState = (i: number | 'start') => {
    const done = i === 'start' ? false : batchDone[i];
    if (done) return 'done' as const;
    const isAt = i === 'start' ? at?.step === 'start' : at?.step === 'markets' && at.batch === i;
    if (!isAt) return 'later' as const;
    return halt ? ('halted' as const) : waits ? ('now' as const) : ('later' as const);
  };
  const listedCount = setup.listedCount;
  const missing = setup.total === null ? 0 : setup.total - listedCount;

  return (
    <div className={styles.draft}>
      <p className={styles.count}>
        {setup.total !== null
          ? t('listed', { listed: listedCount, total: setup.total })
          : t('listedHere', { listed: listedCount })}{' '}
        {t('continue', { count: setup.stepsLeft })}
      </p>
      {setup.known && setup.left > 0 ? (
        <Steps
          steps={[
            ...batches.map((batch, i) => ({
              key: `batch-${i}`,
              state: lineState(i),
              title: t(batchDone[i] ? 'batchDone' : 'batch', { n: i + 1, total: batches.length }),
              note: t('batchNote', { count: batch.length }),
            })),
            { key: 'start', state: lineState('start'), title: t('start.title'), note: t('start.note') },
          ]}
        />
      ) : null}
      {waits ? (
        <p
          className={styles.status}
          role="status"
        >
          {waitsLine(t, waits)}
          {setup.bundling && setup.bundling !== 'none' && waits === 'wallet' ? ` ${t('bundled')}` : null}
        </p>
      ) : null}
      {halt ? <p className={styles.error}>{haltLine(t, halt, label)}</p> : null}
      <div className={styles.buttons}>
        {halt?.kind === 'notAllowed' ? (
          <Button
            size="small"
            onClick={() => void setup.removeAndRun(halt.asset)}
          >
            {t('remove')}
          </Button>
        ) : setup.left > 0 ? (
          <Button
            size="small"
            loading={setup.busy}
            onClick={() => void setup.run()}
          >
            {t(halt ? 'again' : 'addRest')}
          </Button>
        ) : (
          <Button
            size="small"
            loading={setup.busy}
            onClick={() => void setup.run()}
          >
            {t(halt ? 'again' : 'start.button')}
          </Button>
        )}
        {setup.left > 0 ? (
          <StartNow
            listed={listedCount}
            left={missing}
            loading={setup.busy}
            onStart={() => void setup.startNow()}
          />
        ) : null}
      </div>
    </div>
  );
};

export default DraftSetup;

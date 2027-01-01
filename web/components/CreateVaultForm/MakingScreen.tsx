'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { haltLine, waitsLine } from '@/components/DraftSetup/haltLine';
import StartNow from '@/components/DraftSetup/StartNow';
import { explorerUrl } from '@/lib/config/network';
import type { DraftSetup } from '@/lib/hooks/useDraftSetup';
import Button from '@/ui/Button/Button';

import Confirmations from './Confirmations';
import Hero from './Hero';
import { CONFIRMATIONS, confirmationLines, linesBefore, type Confirmation } from '@/lib/create/confirmations';
import type { Halt, Making } from '@/lib/create/createFlow';
import styles from './Review.module.scss';

type Props = {
  making: Making;
  chips: string[];
  /** The address the vault will have, for its ink until the vault itself is there. */
  seed: Address | undefined;
  amounts: { seed: string; hype: string };
  onRetry: () => void;
  /** Looks again for a creation the network did not answer for. */
  onCheck: () => void;
  /** The wallet has no request left that this page does not know the answer to. */
  onStartOver: () => void;
  onBack: () => void;
  onLater: (vault: Address) => void;
  /** A public vault once it is there: its draft's batches and start (lib/hooks/useDraftSetup), ticked from the chain. */
  setup?: DraftSetup | null;
  /** A market's name, for one the platform no longer allows. */
  marketLabel: (asset: number) => string;
};

/** How much of the ink is there before the first confirmation: enough to see it is this vault's. */
const FIRST_DROPS = 0.06;

/** What the screen is called when it stops and there is no vault yet. */
const TITLES = {
  declined: 'making.nothing',
  failed: 'making.nothing',
  error: 'making.error',
  asked: 'making.asked',
  unsure: 'making.unsure',
  unchecked: 'making.unchecked',
} as const satisfies Record<Halt['kind'], string>;

type Translate = ReturnType<typeof useTranslations<'CreateVault'>>;

function whyStopped(t: Translate, halt: Halt, at: Confirmation, hasVault: boolean): string {
  switch (halt.kind) {
    case 'declined':
      return t(hasVault ? 'making.declinedLast' : at === 'terms' ? 'making.declinedTerms' : 'making.declined');
    case 'failed':
      return hasVault ? t('making.failedLast', { reason: halt.reason }) : halt.reason;
    case 'error':
      return t('making.errorNote', { reason: halt.reason });
    case 'asked':
      return t('making.askedNote');
    case 'unsure':
      return t(hasVault ? 'making.unsureLast' : at === 'create' ? 'making.unsureNote' : 'making.unsureStep');
    case 'unchecked':
      return t('making.uncheckedNote');
  }
}

/** The creation itself: what the wallet is asked now, what is done, and the vault's ink growing with every
 *  confirmation. When it stops, it says what exists by then and what to do next. */
const MakingScreen: React.FC<Props> = ({
  making,
  chips,
  seed,
  amounts,
  onRetry,
  onCheck,
  onStartOver,
  onBack,
  onLater,
  setup = null,
  marketLabel,
}) => {
  const t = useTranslations('CreateVault');
  const td = useTranslations('Draft');
  const { steps, halt, vault, batches } = making;
  // Past the creation of a public vault, where the draft's own steps stand.
  const draft = setup && vault && (making.at === 'markets' || making.at === 'start') ? setup : null;
  const at: Confirmation = draft?.at?.step ?? making.at;
  const waits = draft ? (draft.waits ?? 'wallet') : making.waits;
  // The factory's next address moves on once this vault is made, so its ink keeps the one it began with.
  const [first, setFirst] = useState(seed);
  if (!first && seed) setFirst(seed);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, []);

  // The draft's batches count one line each; those the chain lists are done whatever this page saw.
  const lines = confirmationLines(steps, batches);
  const left = steps.findIndex((step) => CONFIRMATIONS.indexOf(step) >= CONFIRMATIONS.indexOf(at));
  const done =
    waits === 'page' || left < 0
      ? lines.length
      : linesBefore(steps, batches, steps[left]) +
        (steps[left] === 'markets' && draft ? draft.batchDone.filter(Boolean).length : 0);
  const current = lines[done];
  const what = (line: (typeof lines)[number]) =>
    line.step === 'markets'
      ? t('confirm.markets.title', { n: line.batch + 1, total: batches.length })
      : t(`confirm.${line.step}.title`);
  const draftHalt = draft?.halt ?? null;

  const title = draft
    ? draftHalt
      ? t('making.draftStopped')
      : waits === 'check'
        ? td('waits.check')
        : t(`making.${waits}`)
    : t(!halt ? `making.${waits}` : vault ? 'making.created' : TITLES[halt.kind]);
  const line = draftHalt
    ? haltLine(td, draftHalt, marketLabel)
    : halt
      ? whyStopped(t, halt, at, vault !== null)
      : waits === 'deposit'
        ? draft
          ? waitsLine(td, 'deposit')
          : t('making.depositNote')
        : current
          ? t('making.step', { step: done + 1, total: lines.length, what: what(current) })
          : null;
  const sent = halt?.kind === 'unsure' ? explorerUrl('tx', halt.hash) : null;

  return (
    <div className={styles.making}>
      <Hero
        seed={vault ?? first}
        grown={Math.max(FIRST_DROPS, done / lines.length)}
        size="tall"
        chips={chips}
      >
        <p className={styles.name}>{making.name}</p>
      </Hero>
      <div role="status">
        <h1
          ref={heading}
          tabIndex={-1}
          className={styles.title}
        >
          {title}
        </h1>
        {line ? (
          <p className={styles.lead}>
            {line}{' '}
            {sent ? (
              <a
                href={sent}
                target="_blank"
                rel="noreferrer"
              >
                {t('making.look')}
              </a>
            ) : null}
          </p>
        ) : null}
      </div>
      {draft && draftHalt && vault ? (
        <div className={styles.actions}>
          {draftHalt.kind === 'notAllowed' ? (
            <Button onClick={() => void draft.removeAndRun(draftHalt.asset)}>{td('remove')}</Button>
          ) : (
            <Button onClick={() => void draft.run()}>{t('making.again')}</Button>
          )}
          {draft.left > 0 ? (
            <StartNow
              listed={draft.listedCount}
              left={(draft.total ?? draft.listedCount) - draft.listedCount}
              onStart={() => void draft.startNow()}
            />
          ) : null}
          <Button
            theme="secondary"
            onClick={() => onLater(vault)}
          >
            {t('making.later')}
          </Button>
        </div>
      ) : halt ? (
        <div className={styles.actions}>
          {halt.kind === 'asked' ? (
            // The answer is given in the wallet: nothing here is the thing to press first.
            <Button
              theme="secondary"
              onClick={vault ? () => onLater(vault) : onStartOver}
            >
              {t(vault ? 'making.later' : 'making.gone')}
            </Button>
          ) : (
            <>
              {/* Sent without an answer, only the creation itself is looked for again: the other steps can simply be
                  repeated. */}
              {halt.kind === 'unsure' && at === 'create' ? (
                <Button onClick={onCheck}>{t('making.check')}</Button>
              ) : (
                <Button onClick={onRetry}>
                  {t(halt.kind === 'declined' && at !== 'terms' ? 'making.wallets' : 'making.again')}
                </Button>
              )}
              <Button
                theme="secondary"
                onClick={vault ? () => onLater(vault) : onBack}
              >
                {t(vault ? 'making.later' : 'making.back')}
              </Button>
            </>
          )}
        </div>
      ) : null}
      <Confirmations
        steps={steps}
        batches={batches}
        created={making.created}
        done={done}
        halted={halt !== null || draftHalt !== null}
        {...amounts}
      />
    </div>
  );
};

export default MakingScreen;

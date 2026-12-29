'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { explorerUrl } from '@/lib/config/network';
import Button from '@/ui/Button/Button';

import Confirmations from './Confirmations';
import Hero from './Hero';
import { CONFIRMATIONS, type Confirmation } from './useConfirmations';
import type { Halt, Making } from './useCreateVault';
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
}) => {
  const t = useTranslations('CreateVault');
  const { steps, at, waits, halt, vault } = making;
  // The factory's next address moves on once this vault is made, so its ink keeps the one it began with.
  const [first, setFirst] = useState(seed);
  if (!first && seed) setFirst(seed);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, []);

  const left = steps.findIndex((step) => CONFIRMATIONS.indexOf(step) >= CONFIRMATIONS.indexOf(at));
  const done = waits === 'page' || left < 0 ? steps.length : left;
  const step = steps[done];

  const title = t(!halt ? `making.${waits}` : vault ? 'making.created' : TITLES[halt.kind]);
  const line = halt
    ? whyStopped(t, halt, at, vault !== null)
    : waits === 'deposit'
      ? t('making.depositNote')
      : step
        ? t('making.step', { step: done + 1, total: steps.length, what: t(`confirm.${step}.title`) })
        : null;
  const sent = halt?.kind === 'unsure' ? explorerUrl('tx', halt.hash) : null;

  return (
    <div className={styles.making}>
      <Hero
        seed={vault ?? first}
        grown={Math.max(FIRST_DROPS, done / steps.length)}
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
      {halt ? (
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
        done={done}
        halted={halt !== null}
        {...amounts}
      />
    </div>
  );
};

export default MakingScreen;

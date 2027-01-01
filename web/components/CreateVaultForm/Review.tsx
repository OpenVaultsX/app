'use client';

import React, { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits, type Address } from 'viem';
import { useAccount, useGasPrice } from 'wagmi';

import ConnectButton from '@/components/ConnectButton/ConnectButton';
import FundWallet from '@/components/FundWallet/FundWallet';
import { chain } from '@/lib/config/network';
import { MORE_TERM_KEYS, TERM_KEYS, type BlockKey, type TermKey } from '@/lib/create/draft';
import { planGas, planTransactions } from '@/lib/create/draftPlan';
import { hypeAmount } from '@/lib/create/formMath';
import { pointTo, spotId } from '@/lib/create/pointTo';
import { useBundling } from '@/lib/hooks/useBundling';
import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useCodeOwner } from '@/lib/hooks/useReferrals';
import { EXPOSURE_NONE_X, TradingMode } from '@/lib/types/vault';
import { formatBps, NUMBER_LOCALE, shortAddress, USDC_DECIMALS } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import Confirmations from './Confirmations';
import Hero from './Hero';
import type { Cost, Part } from './Settings';
import { confirmationLines, planOf, type Confirmation } from '@/lib/create/confirmations';
import { percent, usdcAmount } from './useDraftText';
import styles from './CreateVaultForm.module.scss';
import review from './Review.module.scss';

type Props = Part & {
  seed: Address | undefined;
  balances: { usdc: bigint | undefined; hype: bigint | undefined };
  /** HYPE sent with the creation: the vault's gas and the platform's fee. */
  gas: bigint;
  creationFee: bigint;
  cost: Cost;
  steps: Confirmation[];
  /** What the platform asks for is read, so the creation can be sent. */
  ready: boolean;
  onBack: () => void;
  onChange: (block: BlockKey) => void;
  onCreate: () => void;
};

/** What is written into the contract: its name, its value and where to change it. */
const Row: React.FC<{ name: string; value: string; note?: string; block: BlockKey; onChange: Props['onChange'] }> = ({
  name,
  value,
  note,
  block,
  onChange,
}) => {
  const t = useTranslations('CreateVault');
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {value}
        {note ? <small>{note}</small> : null}
      </dd>
      <button
        type="button"
        aria-label={t('review.changeWhat', { what: name })}
        onClick={() => onChange(block)}
      >
        {t('review.change')}
      </button>
    </div>
  );
};

/** The second screen: what will be locked for good, what stays free, what it costs, and what the wallet will ask. */
const Review: React.FC<Props> = (props) => {
  const { draft, set, limit, text, seed, balances, gas, creationFee, cost, steps } = props;
  const t = useTranslations('CreateVault');
  const ta = useTranslations('App');
  const { address, chainId } = useAccount();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, []);

  const strict = draft.mode === TradingMode.Strict;
  const hype = gas + creationFee;
  // A public vault's list in small blocks: the creation, the draft's batches, the start (lib/create/draftPlan).
  const plan = planOf(draft);
  const lines = confirmationLines(
    steps,
    plan?.batches.map((batch) => batch.length),
  ).length;
  const gasPrice = useGasPrice({ chainId: chain.id });
  const bundling = useBundling();
  const planText = (() => {
    if (!plan) return null;
    const used = planGas(plan, Boolean(draft.referralCode));
    const cost = gasPrice.data
      ? t('plan.gasHype', {
          gas: Number(used).toLocaleString(NUMBER_LOCALE),
          hype: hypeAmount(used * gasPrice.data),
        })
      : t('plan.gas', { gas: Number(used).toLocaleString(NUMBER_LOCALE) });
    if (!plan.batches.length) return `${t('plan.short')} ${cost}`;
    const path = [
      t('plan.create', { count: plan.create.length }),
      ...plan.batches.map((batch) => t('plan.add', { count: batch.length })),
    ].join(', ');
    const fewer = bundling === 'none' ? '' : ` ${t('plan.bundled')}`;
    return `${t('plan.split', { count: planTransactions(plan), path })} ${cost}${fewer}`;
  })();
  // What the platform charges a public vault's leader per market order, read live; and who the referral code is.
  const tunables = usePlatformTunables();
  // The factory's pause (maintenance): the create button stays, disabled, with the reason next to it.
  const { creationPaused } = useFactoryStatus();
  const referral = useCodeOwner(draft.referralCode);
  const wallet = {
    usdc: balances.usdc === undefined ? null : Number(formatUnits(balances.usdc, USDC_DECIMALS)),
    hype: balances.hype ?? null,
  };
  const connected = address !== undefined && chainId === chain.id;
  const short = !connected
    ? null
    : wallet.usdc !== null && wallet.usdc < draft.seedUsdc
      ? 'usdc'
      : wallet.hype !== null && wallet.hype < hype
        ? 'hype'
        : null;
  // To the cent, never rounded to what the wallet does not have.
  const has = usdcAmount(Math.floor((wallet.usdc ?? 0) * 100) / 100);
  const lacks = usdcAmount(Math.ceil((draft.seedUsdc - (wallet.usdc ?? 0)) * 100) / 100);
  const instead = Math.floor(wallet.usdc ?? 0);

  // The minimum share, the cash and the platform fee on withdrawals are said only when there are any.
  const said = (key: TermKey) =>
    key === 'minLeaderSharePct' || key === 'liquidityBufferPct' || key === 'closeFeePct' ? draft[key] > 0 : true;
  const terms = [...TERM_KEYS, ...MORE_TERM_KEYS]
    .filter(said)
    .map((key) => text.terms[key])
    .join(', ');
  const capital = (words: string) => words[0].toUpperCase() + words.slice(1);

  const main = (place: 'down' | 'up') =>
    !connected ? (
      <ConnectButton main={place} />
    ) : short ? (
      <Button
        theme="secondary"
        className={styles.todo}
        onClick={() => pointTo('fix')}
      >
        {short === 'usdc' ? t('next.usdc', { short: lacks }) : t('next.hype')}
      </Button>
    ) : (
      <Button
        className={styles.main}
        disabled={!props.ready || creationPaused}
        title={creationPaused ? ta('creationPaused') : undefined}
        onClick={props.onCreate}
      >
        {t('next.create')}
      </Button>
    );
  const row = { onChange: props.onChange };

  return (
    <>
      <header className={review.head}>
        <button
          type="button"
          onClick={props.onBack}
        >
          {t('review.back')}
        </button>
        <h1
          ref={heading}
          tabIndex={-1}
          className={review.title}
        >
          {t('review.title')}
        </h1>
        <p className={review.lead}>{t('review.lead')}</p>
      </header>

      <div className={styles.columns}>
        <div className={styles.settings}>
          <Hero
            seed={seed}
            size="small"
            chips={text.chips}
          >
            <p className={review.name}>{draft.name.trim()}</p>
          </Hero>

          <section className={review.locked}>
            <h2>{t('review.locked')}</h2>
            <p>{t('review.lockedNote')}</p>
            <dl>
              <Row
                {...row}
                block="name"
                name={t('review.name')}
                value={t('review.nameValue', { name: draft.name.trim(), symbol: draft.symbol })}
              />
              <Row
                {...row}
                block="kind"
                name={t('review.trading')}
                value={t(strict ? 'kind.strict' : 'kind.agent')}
                note={t(strict ? 'review.strictNote' : 'review.agentNote')}
              />
              {strict ? (
                <>
                  <Row
                    {...row}
                    block="markets"
                    name={t('markets.row')}
                    value={text.tickers.join(', ')}
                    note={t('review.marketsNote')}
                  />
                  <Row
                    {...row}
                    block="risk"
                    name={t('risk.row')}
                    value={
                      draft.maxExposureX < EXPOSURE_NONE_X
                        ? t('review.exposure', { x: draft.maxExposureX })
                        : t('review.noCap')
                    }
                    note={`${text.orders} ${text.stopLine}`}
                  />
                </>
              ) : (
                <Row
                  {...row}
                  block="stop"
                  name={t('stop.row')}
                  value={text.rows.stop}
                />
              )}
              <Row
                {...row}
                block="fee"
                name={t('fee.row')}
                value={
                  draft.performanceFeePct
                    ? t('review.fee', { fee: percent(draft.performanceFeePct) })
                    : t('fee.rowNone')
                }
              />
              <Row
                {...row}
                block="terms"
                name={t('terms.title')}
                value={capital(terms)}
                note={t('review.closes')}
              />
              {strict && tunables && tunables.platformTradeFeeBps > 0 ? (
                <div>
                  <dt>{t('review.tradeFee')}</dt>
                  <dd>
                    {t('review.tradeFeeMarket', { fee: formatBps(tunables.platformTradeFeeBps) })}
                    <small>{t('review.tradeFeeNote')}</small>
                  </dd>
                </div>
              ) : null}
              {draft.referralCode ? (
                <Row
                  {...row}
                  block="referral"
                  name={t('referral.row')}
                  value={draft.referralCode}
                  note={
                    referral.owner
                      ? t('review.referralNote', { owner: shortAddress(referral.owner) })
                      : referral.unknown
                        ? t('review.referralUnknown')
                        : undefined
                  }
                />
              ) : null}
            </dl>
          </section>

          <section className={review.free}>
            <h2>{t('review.free')}</h2>
            <p>{t('review.freeNote')}</p>
            <ul>
              <li>{t('review.freeName')}</li>
              <li>{t('review.freeLook')}</li>
              <li>{t('review.freeLinks')}</li>
              {strict ? null : (
                <li>
                  {t('review.freeKey', {
                    key: draft.ownKey ? shortAddress(draft.initialAgent) : t('review.freeKeyMade'),
                  })}
                </li>
              )}
              <li>
                {draft.lockupHours
                  ? t('review.freeDepositLocked', { time: text.time(draft.lockupHours) })
                  : t('review.freeDeposit')}
              </li>
              <li>{t('review.freeClose')}</li>
            </ul>
          </section>
        </div>

        <aside className={styles.side}>
          <dl className={styles.money}>
            <div>
              <dt>
                {t('cost.deposit')}
                <small>
                  {t('review.depositNote')}{' '}
                  <button
                    type="button"
                    aria-label={t('review.changeWhat', { what: t('cost.deposit') })}
                    onClick={() => props.onChange('seed')}
                  >
                    {t('review.change')}
                  </button>
                </small>
              </dt>
              <dd>{text.rows.seed}</dd>
            </div>
            <div>
              <dt>
                {t('review.gas')}
                <small>{t('review.gasNote')}</small>
              </dt>
              <dd>{t('cost.hype', { amount: hypeAmount(gas) })}</dd>
            </div>
            <div>
              <dt>{t('review.creationFee')}</dt>
              <dd>{t('cost.hype', { amount: hypeAmount(creationFee) })}</dd>
            </div>
            <div className={styles.total}>
              <dt>{t('cost.creating')}</dt>
              <dd>{cost.text}</dd>
            </div>
          </dl>
          <p className={styles.after}>
            {address === undefined
              ? t('review.noWallet')
              : connected && wallet.usdc !== null && wallet.hype !== null
                ? t('review.wallet', { address: shortAddress(address), usdc: has, hype: hypeAmount(wallet.hype) })
                : null}
          </p>
          {short ? (
            <div
              id={spotId('fix')}
              className={review.fix}
            >
              <p>
                {short === 'usdc'
                  ? t('review.usdcShort', { short: lacks, has })
                  : t('review.hypeShort', { need: hypeAmount(hype), has: hypeAmount(wallet.hype ?? 0n) })}
              </p>
              {short === 'usdc' && instead >= limit.seed ? (
                <Button
                  size="small"
                  theme="secondary"
                  data-first
                  onClick={() => set({ seedUsdc: instead })}
                >
                  {t('review.depositInstead', { amount: usdcAmount(instead) })}
                </Button>
              ) : null}
              <FundWallet
                variant="link"
                label={t(short === 'usdc' ? 'review.bringUsdc' : 'review.bringHype')}
              />
            </div>
          ) : null}
          <h2>{t('review.confirmations', { count: lines })}</h2>
          {planText ? <p className={styles.after}>{planText}</p> : null}
          <Confirmations
            steps={steps}
            batches={plan?.batches.map((batch) => batch.length)}
            created={plan?.create.length}
            seed={usdcAmount(draft.seedUsdc)}
            hype={hypeAmount(hype)}
          />
          <div className={styles.wideOnly}>{main('down')}</div>
          <p className={styles.after}>
            {creationPaused ? `${ta('creationPaused')}.` : t('review.undo', { cost: cost.short })}
          </p>
        </aside>
      </div>

      <div className={styles.bar}>
        <p>
          {text.rows.seed}
          <small>
            {creationPaused ? ta('creationPaused') : t('next.barReview', { cost: cost.short, count: lines })}
          </small>
        </p>
        {main('up')}
      </div>
    </>
  );
};

export default Review;

'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import Sparkline from '@/components/Sparkline/Sparkline';
import InkDot from '@/components/VaultArt/InkDot';
import { LeaderMark, leaderName, ModeTag, RiskBadge, SaveButton, useGapHint } from '@/components/VaultBits/VaultBits';
import { Link } from '@/i18n/routing';
import type { CardStyle } from '@/lib/discoverPrefs';
import {
  formatBps,
  formatCompactUsd,
  formatDrawdown,
  formatDuration,
  formatFraction,
  formatSignedFraction,
} from '@/lib/utils/format';
import {
  depositorsText,
  hasPeriod,
  heroSeries,
  isLedBy,
  PERIOD_FIELD,
  periodReturn,
  STAKE_FULL,
  type Period,
} from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Discover.module.scss';

/** The headline return of a card over `period`: the return, "—" with the adapter's reason when the source gave none,
 *  "New" under the period's days of record, the final result once stopped. */
export function useHeadline(period: Period = 'month') {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  return (vault: VaultStats): { value: string; tone?: string; label: string; why?: string } => {
    if (vault.stopped)
      return { value: formatSignedFraction(vault.sinceLaunch, 1), tone: styles.dn, label: t('card.final') };
    const r = periodReturn(vault, period);
    if (r === null)
      return {
        value: '—',
        tone: undefined,
        label: t(`card.returns.${period}`),
        why: hint(vault, PERIOD_FIELD[period]) ?? t('card.noHistory'),
      };
    if (!hasPeriod(vault, period))
      return {
        value: t('card.new'),
        tone: undefined,
        label: vault.ageDays ? t('card.days', { days: vault.ageDays }) : t('card.noHistory'),
      };
    return {
      value: formatSignedFraction(r, 1),
      tone: r >= 0 ? styles.up : styles.dn,
      label: t(`card.returns.${period}`),
    };
  };
}

export const Stake: React.FC<{ vault: VaultStats }> = ({ vault }) => {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  const pct = vault.leaderStake;
  return (
    <div className={styles.stk}>
      <div className={styles.stkRow}>
        <span title={t('card.stakeHint')}>{t('card.stake')}</span>
        <b title={hint(vault, 'leaderStake')}>
          {pct === null
            ? '—'
            : t('card.stakeValue', {
                pct: formatFraction(pct, 0),
                usd: formatCompactUsd(vault.leaderStakeUsd ?? 0),
              })}
        </b>
      </div>
      <DotBar
        value={pct ?? 0}
        max={STAKE_FULL}
        label={t('card.stake')}
        text={pct === null ? t('card.unknown') : t('card.stakeText', { pct: formatFraction(pct, 0) })}
      />
    </div>
  );
};

/** Share of depositors in profit with its meter. Unknown, it keeps the same row ("—", an empty meter) with the reason
 *  as a tooltip, so cards in a row keep one height. */
export const InProfit: React.FC<{ vault: VaultStats }> = ({ vault }) => {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  const known = vault.inProfit !== null && vault.inProfit !== undefined;
  const pct = known ? formatFraction(vault.inProfit ?? 0, 0) : '—';
  const why = known
    ? undefined
    : vault.depositors === 0
      ? t('card.noDepositorsShort')
      : vault.mode === 'hyperliquid'
        ? (hint(vault, 'inProfit') ?? t('card.profitOnHl'))
        : t('card.profitUnknown');
  return (
    <div
      className={styles.prof}
      title={why}
    >
      <b>{pct}</b>
      <span className={why ? styles.hlp : undefined}>{t('card.inProfit')}</span>
      <DotBar
        value={vault.inProfit ?? 0}
        max={1}
        rows={2}
        tone="up"
        label={t('card.inProfitLabel')}
        text={known ? t('card.inProfitText', { pct }) : t('card.unknown')}
      />
    </div>
  );
};

/** `period`: the span of the headline figure and the chart (the month unless Discover's period switch says otherwise);
 *  `bare`: no links or actions (the phone deck has its own); `preview`: the create form's draft, bare and yours. */
const VaultCard: React.FC<{
  vault: VaultStats;
  look: CardStyle | 'feat';
  period?: Period;
  preview?: boolean;
  bare?: boolean;
}> = ({ vault, look, period = 'month', preview, bare }) => {
  const plain = preview || bare;
  const t = useTranslations('Discover');
  const { address } = useAccount();
  const headline = useHeadline(period)(vault);
  const hint = useGapHint();
  const you = preview || isLedBy(vault, address);
  const href = vaultHref(vault);
  // The chart covers the headline's span (the period, or the whole record once stopped), coloured by its change.
  const shown = heroSeries(vault, period);
  const values = shown.map((p) => p.value);
  const times = shown.map((p) => p.time);

  const lav = (
    <div className={styles.lav}>
      <LeaderMark vault={vault} />
      <div className={styles.who}>
        <b title={vault.leader}>{leaderName(vault)}</b>
        <span>{vault.ageDays !== null ? t('card.record', { days: vault.ageDays }) : t(`mode.${vault.mode}`)}</span>
      </div>
      <RiskBadge
        vault={vault}
        short
      />
    </div>
  );
  const name = (
    <div className={styles.gvrow}>
      {plain ? (
        <span className={styles.gvn}>
          <InkDot
            seed={vault.address}
            monthReturn={vault.month}
          />
          <span>{vault.name}</span>
        </span>
      ) : (
        <Link
          href={href}
          className={styles.gvn}
        >
          <InkDot
            seed={vault.address}
            monthReturn={vault.month}
          />
          <span>{vault.name}</span>
        </Link>
      )}
      {you || vault.mode !== 'public' ? (
        <ModeTag
          vault={vault}
          you={you}
        />
      ) : null}
    </div>
  );
  const blurb = vault.profile ? vault.profile.headline || vault.profile.pitch : '';
  const pitch = blurb ? <p className={styles.pitch}>{blurb}</p> : null;
  const hero = (
    <div
      className={styles.ghero}
      title={headline.why}
    >
      <b className={headline.tone}>{headline.value}</b>
      <small className={headline.why ? styles.hlp : undefined}>{headline.label}</small>
    </div>
  );
  const plot = (kind?: 'tall' | 'thin') => (
    <div className={clsx(styles.gplot, kind && styles[kind])}>
      {values.length >= 2 ? (
        <Sparkline
          values={values}
          times={times}
          area
          className={styles.gspark}
        />
      ) : (
        <span
          className={styles.none}
          title={hint(vault, 'history')}
        >
          {t('card.noHistory')}
        </span>
      )}
      {kind === 'tall' ? <div className={styles.gov}>{hero}</div> : null}
    </div>
  );
  const chips = (
    <div className={styles.fchips}>
      <span
        className={styles.fchip}
        title={hint(vault, 'feeBps')}
      >
        {vault.feeBps === null ? t('card.feeUnknown') : t('card.fee', { fee: formatBps(vault.feeBps) })}
      </span>
      {vault.lockupSeconds !== null ? (
        <span className={styles.fchip}>
          {vault.lockupSeconds ? t('card.lockup', { time: formatDuration(vault.lockupSeconds) }) : t('card.noLockup')}
        </span>
      ) : null}
      <span className={clsx(styles.fchip, vault.mode === 'api' && styles.fchipApi)}>
        {vault.markets
          ? vault.markets.length > 3
            ? t('card.marketsMore', { list: vault.markets.slice(0, 3).join(', '), more: vault.markets.length - 3 })
            : vault.markets.join(', ') || '—'
          : vault.mode === 'api'
            ? t('card.anyMarket')
            : t('card.marketsOnHl')}
      </span>
    </div>
  );
  const foot = (
    <div className={styles.gfoot}>
      <span>{t('card.tvl', { tvl: formatCompactUsd(vault.tvl) })}</span>
      <span title={hint(vault, 'depositors')}>{t('card.depositors', { count: depositorsText(vault) })}</span>
    </div>
  );
  const peek = (
    <div className={styles.peek}>
      <div className={styles.pk}>
        <div>
          <span>{t('stat.sinceLaunch')}</span>
          <b
            className={(vault.sinceLaunch ?? 0) >= 0 ? undefined : styles.dn}
            title={hint(vault, 'sinceLaunch')}
          >
            {formatSignedFraction(vault.sinceLaunch, 1)}
          </b>
        </div>
        <div>
          <span>{t('stat.maxDrawdown')}</span>
          <b
            className={vault.maxDrawdown ? styles.dn : undefined}
            title={hint(vault, 'maxDrawdown')}
          >
            {formatDrawdown(vault.maxDrawdown)}
          </b>
        </div>
        <div>
          <span>{t('stat.median')}</span>
          <b title={hint(vault, 'medianResult')}>{formatSignedFraction(vault.medianResult ?? null, 1)}</b>
        </div>
      </div>
    </div>
  );
  const actions = (
    <div className={styles.gact}>
      <SaveButton vault={vault} />
      {you ? (
        <Link
          href={href}
          className={buttonClass({ theme: 'secondary', size: 'small' })}
        >
          {t('card.openYours')}
        </Link>
      ) : vault.stopped ? (
        <span className={buttonClass({ theme: 'secondary', size: 'small', className: styles.disabled })}>
          {t('card.closed')}
        </span>
      ) : (
        <Link
          href={`${href}#deposit`}
          className={buttonClass({ size: 'small', className: styles.depositBtn })}
        >
          {t('card.deposit')}
        </Link>
      )}
    </div>
  );

  let body: React.ReactNode;
  if (look === 'chart')
    body = (
      <>
        {plot('tall')}
        <div className={styles.gin}>
          {lav}
          {name}
          {pitch}
          <Stake vault={vault} />
          {chips}
          <InProfit vault={vault} />
          {foot}
        </div>
      </>
    );
  else if (look === 'metrics')
    body = (
      <div className={styles.gin}>
        {lav}
        {name}
        <div className={styles.metricHead}>
          {hero}
          {plot('thin')}
        </div>
        <dl className={styles.gm}>
          <div>
            <dt>{t('stat.maxDrawdown')}</dt>
            <dd
              className={vault.maxDrawdown ? styles.dn : undefined}
              title={hint(vault, 'maxDrawdown')}
            >
              {formatDrawdown(vault.maxDrawdown)}
            </dd>
          </div>
          <div>
            <dt>{t('stat.stake')}</dt>
            <dd title={hint(vault, 'leaderStake')}>{formatFraction(vault.leaderStake, 0)}</dd>
          </div>
          <div>
            <dt>{t('stat.fee')}</dt>
            <dd title={hint(vault, 'feeBps')}>{vault.feeBps === null ? '—' : formatBps(vault.feeBps)}</dd>
          </div>
          <div>
            <dt>{t('stat.tvl')}</dt>
            <dd>{formatCompactUsd(vault.tvl)}</dd>
          </div>
          <div>
            <dt>{t('stat.depositors')}</dt>
            <dd title={hint(vault, 'depositors')}>{depositorsText(vault)}</dd>
          </div>
          <div>
            <dt>{t('stat.inProfit')}</dt>
            <dd title={hint(vault, 'inProfit')}>{formatFraction(vault.inProfit ?? null, 0)}</dd>
          </div>
        </dl>
        <Stake vault={vault} />
        {chips}
      </div>
    );
  else
    body = (
      <div className={styles.gin}>
        {lav}
        {name}
        {pitch}
        {hero}
        {plot()}
        <Stake vault={vault} />
        {chips}
        <InProfit vault={vault} />
        {foot}
      </div>
    );

  return (
    <article
      className={clsx(styles.gcard, vault.stopped && styles.stopped, look === 'feat' && styles.feat)}
      aria-label={vault.name}
    >
      {body}
      {plain ? null : peek}
      {plain ? null : actions}
    </article>
  );
};

export default VaultCard;

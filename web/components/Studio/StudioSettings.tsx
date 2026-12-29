'use client';

import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { zeroAddress } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';

import ApiKeyPanel from '@/components/LeaderPanel/ApiKeyPanel';
import LeaderPanel from '@/components/LeaderPanel/LeaderPanel';
import { Link } from '@/i18n/routing';
import { chain, deployment, explorerUrl } from '@/lib/config/network';
import { openVaultAbi, vaultFactoryAbi } from '@/lib/contracts';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { DATE_LOCALE, formatBps, formatDuration, shortAddress } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';
import { drawdownStopOff } from '@/lib/vaults/math';
import Button, { buttonClass } from '@/ui/Button/Button';
import InfoTip from '@/ui/InfoTip/InfoTip';
import Input from '@/ui/Input/Input';

import type { StudioProps } from './Studio';
import styles from './Studio.module.scss';

/**
 * Settings as one ordered list, top to bottom in the order a leader needs them: the API key (API vaults), where the
 * vault's USDC is (with the hand moves and gas under Advanced), the builder fee, the profile cards show, the terms
 * fixed in the contract (read-only: they have no setter), and last the stop, behind typing the vault's name.
 */
const StudioSettings: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const explorer = explorerUrl('address', vault);
  const label = (asset: number) => marketLabel(markets.data, asset);
  const cap = stat ? exposureCap(stat) : null;
  const rows: [string, React.ReactNode, string?][] = [
    [t('terms.mode'), strict ? t('terms.public') : t('terms.api'), strict ? t('terms.publicNote') : t('terms.apiNote')],
    [t('terms.fee'), formatBps(details.performanceFeeBps), t('terms.feeNote')],
    [t('terms.entryFee'), formatBps(details.entryFeeBps)],
    [t('terms.closeFee'), formatBps(details.closeFeeBps)],
    [t('terms.lockup'), details.lockupSeconds ? formatDuration(details.lockupSeconds) : t('terms.none')],
    [t('terms.minShare'), formatBps(details.minLeaderShareBps), t('terms.minShareNote')],
    [t('terms.buffer'), formatBps(details.liquidityBufferBps)],
    [
      t('terms.drawdown'),
      drawdownStopOff(details.maxDrawdownBps) ? t('terms.off') : `−${formatBps(details.maxDrawdownBps)}`,
      t('terms.drawdownNote'),
    ],
    ...(strict
      ? ([
          [t('terms.markets'), details.markets.map(label).join(', ') || '—'],
          [
            t('terms.exposure'),
            cap === 'none' ? t('terms.noCap') : typeof cap === 'number' ? t('terms.cap', { x: cap }) : '—',
          ],
          [t('terms.band'), t('terms.bandValue', { pct: formatBps(details.priceBandBps) })],
          [t('terms.orderCap'), t('terms.orderCapValue', { pct: formatBps(details.maxOrderNotionalBps) })],
        ] as [string, React.ReactNode][])
      : []),
    [
      t('terms.created'),
      stat?.createdAt ? new Date(stat.createdAt * 1000).toLocaleDateString(DATE_LOCALE, { dateStyle: 'medium' }) : '—',
    ],
    [
      t('terms.contract'),
      explorer ? (
        <a
          href={explorer}
          target="_blank"
          rel="noreferrer"
        >
          {shortAddress(vault)}
        </a>
      ) : (
        shortAddress(vault)
      ),
    ],
  ];

  const items: React.ReactNode[] = [
    !strict ? (
      <ApiKeyPanel
        key="key"
        vault={vault}
        details={details}
      />
    ) : null,
    <LeaderPanel
      key="money"
      vault={vault}
      details={details}
    />,
    <BuilderCard
      key="builder"
      vault={vault}
      strict={strict}
      stopped={details.state.emergency}
    />,
    <section
      key="profile"
      className={styles.card}
    >
      <header>
        <h3>
          {t('profile.title')} <InfoTip label={t('profile.about')}>{t('profile.note')}</InfoTip>
        </h3>
      </header>
      <div className={styles.cb}>
        <table className={styles.kvt}>
          <tbody>
            <tr>
              <th>{t('profile.name')}</th>
              <td>{stat?.profile?.name || '—'}</td>
            </tr>
            <tr>
              <th>{t('profile.headline')}</th>
              <td>{stat?.profile?.headline || '—'}</td>
            </tr>
            <tr>
              <th>{t('profile.avatar')}</th>
              <td>{stat?.profile?.avatar ? t('profile.set') : t('profile.ink')}</td>
            </tr>
          </tbody>
        </table>
        <Link
          href={`/vault/${vault}/welcome#edit`}
          className={buttonClass({ theme: 'secondary', size: 'small', className: styles.meter })}
        >
          {stat?.profile ? t('profile.edit') : t('profile.create')}
        </Link>
      </div>
    </section>,
    <section
      key="terms"
      className={styles.card}
    >
      <header>
        <h3>
          {t('terms.title')} <InfoTip label={t('terms.about')}>{t('terms.fixedNote')}</InfoTip>
        </h3>
        <span className={clsx(styles.note, styles.r)}>{t('terms.readOnly')}</span>
      </header>
      <div className={styles.cb}>
        <table className={styles.kvt}>
          <tbody>
            {rows.map(([k, v, note]) => (
              <tr key={k}>
                <th>{k}</th>
                <td>
                  {v}
                  {note ? <small>{note}</small> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>,
    !details.state.emergency ? (
      <StopCard
        key="stop"
        vault={vault}
        name={details.name}
      />
    ) : null,
  ].filter(Boolean);

  return (
    <ol className={styles.settings}>
      {items.map((item, i) => (
        <li key={i}>
          <span
            className={styles.stepNum}
            aria-hidden="true"
          >
            {i + 1}
          </span>
          {item}
        </li>
      ))}
    </ol>
  );
};

/** A builder fee rate in tenths of a basis point (HyperCore's unit) as a percentage of the order's notional. */
const builderRate = (rate: number) => `${rate / 1000}%`;

/**
 * The builder fees the vault's HyperCore account approves: the platform's (OpenVault.builder, builderMaxFeeRate)
 * against the factory's current one, and the leader referrer's (referrerBuilder, fixed for the vault's life; vaults of
 * an earlier factory have none). Anyone can pass on a platform change that does not raise the rate; a raise needs the
 * leader, so the button is here. The factory caps the rate at MAX_BUILDER_FEE_RATE.
 */
const BuilderCard: React.FC<{ vault: StudioProps['vault']; strict: boolean; stopped: boolean }> = ({
  vault,
  strict,
  stopped,
}) => {
  const t = useTranslations('Studio');
  const actions = useVaultActions(vault);
  const own = useReadContracts({
    contracts: [
      { address: vault, abi: openVaultAbi, functionName: 'builder' },
      { address: vault, abi: openVaultAbi, functionName: 'builderMaxFeeRate' },
      { address: vault, abi: openVaultAbi, functionName: 'referrerBuilder' },
      { address: vault, abi: openVaultAbi, functionName: 'referrerBuilderMaxFeeRate' },
    ],
    query: { refetchInterval: 30_000 },
  });
  const factory = { address: deployment?.factory, abi: vaultFactoryAbi, chainId: chain.id } as const;
  const platform = useReadContracts({
    contracts: [
      { ...factory, functionName: 'builder' },
      { ...factory, functionName: 'builderMaxFeeRate' },
    ],
    query: { enabled: Boolean(deployment?.factory), refetchInterval: 60_000 },
  });
  const cap = useReadContract({
    ...factory,
    functionName: 'MAX_BUILDER_FEE_RATE',
    query: { enabled: Boolean(deployment?.factory), staleTime: Infinity },
  });
  const builder = own.data?.[0]?.result;
  const rate = own.data?.[1]?.result;
  // Absent (the read fails) on a vault of an earlier factory.
  const referrer = own.data?.[2]?.status === 'success' ? own.data[2].result : undefined;
  const referrerRate = own.data?.[3]?.status === 'success' ? own.data[3].result : undefined;
  const next = platform.data?.[0]?.result;
  const nextRate = platform.data?.[1]?.result;
  const differs =
    builder !== undefined &&
    rate !== undefined &&
    next !== undefined &&
    nextRate !== undefined &&
    next !== zeroAddress &&
    (next.toLowerCase() !== builder.toLowerCase() || nextRate !== rate);

  return (
    <section className={styles.card}>
      <header>
        <h3>
          {t('builder.title')}{' '}
          <InfoTip label={t('builder.about')}>
            {strict ? t('builder.strictNote') : t('builder.apiNote')}{' '}
            {cap.data !== undefined ? t('builder.capNote', { cap: builderRate(Number(cap.data)) }) : null}
          </InfoTip>
        </h3>
      </header>
      <div className={styles.cb}>
        <table className={styles.kvt}>
          <tbody>
            <tr>
              <th>{t('builder.vault')}</th>
              <td>
                {builder === undefined || rate === undefined
                  ? '—'
                  : builder === zeroAddress
                    ? t('builder.none')
                    : t('builder.value', { address: shortAddress(builder), rate: builderRate(Number(rate)) })}
              </td>
            </tr>
            {differs ? (
              <tr>
                <th>{t('builder.platform')}</th>
                <td>{t('builder.value', { address: shortAddress(next), rate: builderRate(Number(nextRate)) })}</td>
              </tr>
            ) : null}
            {referrer && referrer !== zeroAddress && referrerRate !== undefined ? (
              <tr>
                <th>{t('builder.referrer')}</th>
                <td>
                  {t('builder.value', { address: shortAddress(referrer), rate: builderRate(Number(referrerRate)) })}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {referrer && referrer !== zeroAddress ? <p className={styles.note}>{t('builder.referrerNote')}</p> : null}
        {differs && !stopped ? (
          <Button
            size="small"
            theme="secondary"
            loading={actions.pending}
            onClick={() => void actions.approveBuilder()}
          >
            {nextRate > rate ? t('builder.approveRaise') : t('builder.approve')}
          </Button>
        ) : null}
        {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
      </div>
    </section>
  );
};

/** The stop: closes every position, then `distribute` pays every holder the same per share. Typed name to confirm. */
const StopCard: React.FC<{ vault: StudioProps['vault']; name: string }> = ({ vault, name }) => {
  const t = useTranslations('Studio');
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === name.trim();

  return (
    <section className={clsx(styles.card, styles.danger)}>
      <header>
        <h3>{t('stop.title')}</h3>
      </header>
      <div className={styles.cb}>
        <p className={styles.note}>{t('stop.body')}</p>
        <Button
          theme="danger"
          size="small"
          className={styles.meter}
          onClick={() => {
            setTyped('');
            dialog.current?.showModal();
          }}
        >
          {t('stop.open', { name })}
        </Button>
      </div>
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-label={t('stop.title')}
      >
        <form
          method="dialog"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!matches) return;
            const done = await actions.triggerEmergency(0n, stop);
            if (done) dialog.current?.close();
          }}
        >
          <h3>{t('stop.confirmTitle', { name })}</h3>
          <p>{t('stop.confirmBody')}</p>
          <Input
            id="stop-confirm"
            label={t('stop.typeName', { name })}
            value={typed}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
          />
          {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
          <div className={styles.dialogActs}>
            <Button
              theme="secondary"
              onClick={() => dialog.current?.close()}
            >
              {t('stop.keep')}
            </Button>
            <Button
              type="submit"
              theme="danger"
              disabled={!matches}
              loading={actions.pending}
            >
              {t('stop.confirm')}
            </Button>
          </div>
        </form>
      </dialog>
    </section>
  );
};

export default StudioSettings;

'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import fs from '@/components/Factsheet/Factsheet.module.scss';
import HistoryChart from '@/components/Factsheet/HistoryChart';
import PositionsTable from '@/components/Positions/PositionsTable';
import TradesTable from '@/components/Trades/TradesTable';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, SaveButton } from '@/components/VaultBits/VaultBits';
import { useDepositReason } from '@/components/VaultBits/useVaultBits';
import WrapperPanel from '@/components/WrapperPanel/WrapperPanel';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { shortAddress } from '@/lib/utils/format';
import Button, { buttonClass } from '@/ui/Button/Button';
import TabBar from '@/ui/TabBar/TabBar';
import Tag from '@/ui/Tag/Tag';
import EmptyState from '@/ui/EmptyState/EmptyState';

import HyperliquidDepositors from './HyperliquidDepositors';
import HyperliquidKeys from './HyperliquidKeys';
import { useHyperliquidVaultView } from './useHyperliquidVaultView';
import styles from './HyperliquidVaultView.module.scss';

/**
 * A native Hyperliquid vault in the factsheet layout of our vaults: who leads it and its key numbers, the PnL-based
 * index with its falls from the peak, positions, depositors and its description, and the way in through an OpenVaults
 * account beside them. The key numbers are its VaultStats from the Hyperliquid adapter, the same ones Discover,
 * the sidebar and compare show; a figure Hyperliquid does not give shows "—" with the reason. A child vault (an
 * internal strategy of a parent such as HLP, which takes money only from its parent) gets a note and the way to the
 * parent instead of a way in: nobody deposits there.
 */
const HyperliquidVaultView: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('HyperliquidVault');
  const tf = useTranslations('Factsheet');
  const tc = useTranslations('PerfChart');
  const depositReason = useDepositReason();
  const vm = useHyperliquidVaultView(vault);

  if (vm.state === 'loading') return <p className={fs.note}>{t('loading')}</p>;
  if (vm.state === 'missing') return <p className={fs.note}>{t('notFound')}</p>;
  const { data, child, protocol, deposits, detail, positions, tab, trades, fullList, depositorPages } = vm;

  return (
    <div className={fs.page}>
      <header className={clsx(fs.vhead, styles.head)}>
        <InkDot
          seed={vault}
          monthReturn={vm.stat.month}
          className={fs.vmark}
        />
        <div className={fs.vtitle}>
          <h1>{data.name}</h1>
          <div className={fs.vmeta}>
            <span>
              {t('by')}{' '}
              <a
                className={fs.lnk}
                href={`${hyperliquidAppUrl}/explorer/address/${data.leader}`}
                target="_blank"
                rel="noreferrer"
              >
                {shortAddress(data.leader)}
              </a>
            </span>
            <span title={t('native')}>
              <ModeTag vault={{ mode: 'hyperliquid' }} />
            </span>
            <Tag tone="accent">{child ? t('childVault') : protocol ? t('protocol') : t('leaderVault')}</Tag>
            <Tag
              tone={deposits.state === 'open' ? 'accent' : 'down'}
              title={deposits.reason ? depositReason({ depositReason: deposits.reason }) : undefined}
            >
              {deposits.state === 'closed'
                ? t('closed')
                : deposits.state === 'refused'
                  ? t('depositsOff')
                  : deposits.state === 'unknown'
                    ? t('checking')
                    : t('open')}
            </Tag>
          </div>
        </div>
        <div className={fs.vacts}>
          <a
            href={`${hyperliquidAppUrl}/vaults/${vault}`}
            target="_blank"
            rel="noreferrer"
            className={buttonClass({ theme: 'secondary', size: 'small' })}
          >
            {t('openOnHyperliquid')}
          </a>
          <SaveButton vault={{ address: vault }} />
        </div>
      </header>

      <div className={styles.grid}>
        <section
          className={styles.chart}
          aria-label={t('chart')}
        >
          <HistoryChart
            data={detail.series.byPeriod}
            valueLabel={tc('accountValue')}
            ariaLabel={t('chartAria', { name: data.name })}
            note={(period, mode) => (period === 'allTime' && mode !== 'value' ? t('chartNote') : null)}
            empty={<EmptyState title={t('noHistory')} />}
          />
        </section>
        <aside
          className={styles.side}
          aria-label={t('wayIn')}
        >
          {child ? (
            <EmptyState title={t('childVault')}>
              <p className={fs.note}>{t('childNote', { name: data.name })}</p>
              {vm.parentOfChild ? (
                <p className={fs.note}>
                  <a
                    className={fs.lnk}
                    href={`/hyperliquid/${vm.parentOfChild}`}
                  >
                    {t('childParent', { address: shortAddress(vm.parentOfChild) })}
                  </a>
                </p>
              ) : null}
            </EmptyState>
          ) : (
            <WrapperPanel
              target={vault}
              lockDays={vm.lockDays}
              deposits={deposits}
            />
          )}
        </aside>
        <HyperliquidKeys vm={vm} />
        <section className={styles.tabs}>
          <TabBar
            className={fs.tabs}
            value={tab}
            options={vm.tabs.map((k) => ({ value: k, label: t(`tabs.${k}`) }))}
            onChange={vm.setTab}
          />
          <div
            className={fs.tpane}
            role="tabpanel"
          >
            {tab === 'positions' ? (
              positions.length ? (
                <PositionsTable positions={positions} />
              ) : (
                <EmptyState title={detail.account === null ? t('loading') : tf('pos.none')} />
              )
            ) : null}
            {tab === 'trades' ? (
              <div className={fs.tw}>
                <TradesTable
                  rows={trades.failed ? [] : trades.answered ? trades.rows : null}
                  limit={5}
                  showVault={false}
                  emptyText={trades.failed ? t('tradesUnavailable') : t('tradesNone')}
                  now={vm.tradesClock}
                />
                {trades.hasMore ? (
                  <p className={fs.note}>
                    <Button
                      size="small"
                      theme="secondary"
                      loading={trades.loading}
                      onClick={trades.more}
                    >
                      {tf('act.more')}
                    </Button>
                  </p>
                ) : null}
              </div>
            ) : null}
            {tab === 'depositors' && child ? <EmptyState title={t('dep.child')} /> : null}
            {tab === 'depositors' && !child && fullList ? (
              <HyperliquidDepositors
                vm={vm}
                rows={fullList}
              />
            ) : null}
            {tab === 'depositors' && !child && !fullList ? (
              <EmptyState title={depositorPages.failed ? t('dep.none') : t('loading')} />
            ) : null}
            {tab === 'about' ? (
              <div className={styles.about}>
                <p>{data.description || t('noDescription')}</p>
                <p className={fs.note}>{t('aboutRules', { days: vm.lockDays })}</p>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
};

export default HyperliquidVaultView;

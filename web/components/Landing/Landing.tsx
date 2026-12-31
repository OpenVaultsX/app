'use client';

import React, { useMemo } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatEther } from 'viem';

import BrandMark from '@/components/BrandMark/BrandMark';
import MaintenanceBar from '@/components/MaintenanceBar/MaintenanceBar';

import RotatingWord from './RotatingWord';
import { Link } from '@/i18n/routing';
import { LEGAL_CONTACT } from '@/lib/config/terms';
import { contractsRepoUrl, docsUrl, isLocal, isTestnet } from '@/lib/config/network';
import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { usePlatformFees } from '@/lib/hooks/usePlatformFees';
import { useTheme } from '@/lib/theme';
import { MIN_SEED_USDC } from '@/lib/types/vault';
import { formatCompactUsd, formatPpm, formatSignedUsd } from '@/lib/utils/format';
import Button, { buttonClass } from '@/ui/Button/Button';

import { PricingDiagram, StopDiagram } from './Diagrams';
import { CHECKPOINT_HOURS, CONFIRM_MINUTES, GRACE_HOURS } from './facts';
import InkBand from './InkBand';
import ModeMatrix from './ModeMatrix';
import ReviewTimeline from './ReviewTimeline';
import Section from './Section';
import TermsPreview from './TermsPreview';
import { HeroTable, VaultTable } from './VaultTables';
import VaultTerms from './VaultTerms';
import styles from './Landing.module.scss';

const HERO_ROWS = 5;
const SECTIONS = ['terms', 'markets', 'pricing', 'params', 'review'] as const;

/** The platform's figures: money in the vaults, how many there are, what they made for depositors over 30 days. */
const Stats: React.FC<{ tvl: number | null; count: number | null; earned: number | null; className: string }> = ({
  tvl,
  count,
  earned,
  className,
}) => {
  const t = useTranslations('Landing');
  return (
    <div
      className={className}
      role="group"
      aria-label={t('stats.label')}
    >
      <div>
        <b>{tvl === null ? '—' : formatCompactUsd(tvl)}</b>
        <span>{t('stats.tvl')}</span>
      </div>
      <div>
        <b>{count === null ? '—' : count}</b>
        <span>{t('stats.vaults')}</span>
      </div>
      <div>
        <b>{earned === null ? '—' : formatSignedUsd(earned, true)}</b>
        <span>{t('stats.earned')}</span>
      </div>
    </div>
  );
};

/**
 * The landing page: a hero with the platform's live figures and largest vaults over a band of floating ink, then
 * numbered sections (a live vault's terms, what each mode allows, how deposits and withdrawals are priced, the stop,
 * the leader's settings with a worked deposit, the review status, every vault), a closing call and a footer. Dark
 * only, in its own faces and tokens (set on the root here, so the shared primitives inside take them too).
 */
const Landing: React.FC<{ fontClassName: string }> = ({ fontClassName }) => {
  const t = useTranslations('Landing');
  const ta = useTranslations('App');
  const { icon } = useTheme();
  // Our vaults' figures through lib/data (the indexer's one `vaults` answer, else the direct reads), like every list.
  const { stats: allStats, isLoading, isDeployed } = useVaultStats();
  const fees = usePlatformFees();
  const { creationPaused } = useFactoryStatus();

  const ourListed = useMemo(
    () => allStats.filter((vault) => vault.mode !== 'hyperliquid' && !vault.testCase && !vault.draft),
    [allStats],
  );
  const byTvl = useMemo(() => [...ourListed].sort((a, b) => b.tvl - a.tvl), [ourListed]);
  // The terms panel shows the largest public vault, whose rules the contract enforces; with none yet, the largest live
  // vault of any kind, so the panel is never empty while a vault runs.
  const live = byTvl.filter((vault) => !vault.stopped);
  const largestPublic = live.find((vault) => vault.mode === 'public') ?? live[0];
  const loading = isLoading;
  const known = !loading && isDeployed;
  const earnings = ourListed.map((vault) => vault.pnlMonth ?? null).filter((value): value is number => value !== null);
  const stats = {
    tvl: known ? ourListed.reduce((sum, vault) => sum + vault.tvl, 0) : null,
    count: known ? ourListed.length : null,
    earned: known && earnings.length ? earnings.reduce((sum, value) => sum + value, 0) : null,
  };
  const network = isLocal ? t('network.local') : isTestnet ? t('network.testnet') : t('network.mainnet');

  return (
    <div className={clsx(styles.root, fontClassName)}>
      <header className={styles.nav}>
        <div className={styles.wrap}>
          <Link
            href="/"
            className={styles.brand}
            aria-label={t('navBar.home')}
          >
            <BrandMark
              id={icon}
              className={styles.mark}
            />
            <span>
              Open<i>vaults</i>
            </span>
          </Link>
          <nav aria-label={t('navBar.label')}>
            {SECTIONS.map((id) => (
              <a
                key={id}
                href={`#${id}`}
              >
                {t(`navBar.${id}`)}
              </a>
            ))}
          </nav>
          <span className={styles.spacer} />
          <Link
            href="/app"
            className={buttonClass({ size: 'small' })}
          >
            {t('openApp')}
          </Link>
        </div>
        <MaintenanceBar />
      </header>

      <section
        className={styles.hero}
        aria-labelledby="landing-title"
      >
        <InkBand className={styles.inkBand} />
        <div className={clsx(styles.wrap, styles.heroGrid)}>
          <div>
            <div className={styles.eyebrow}>
              <i aria-hidden="true" />
              {t('hero.eyebrow', { network })}
            </div>
            <h1 id="landing-title">
              <b className={styles.titleLine}>
                {t.rich('hero.titleTop', {
                  // Letters that show the marbling behind them; each blurs away and back on its own rhythm.
                  dots: (chunks) => (
                    <RotatingWord
                      words={[
                        ([] as React.ReactNode[]).concat(chunks).join(''),
                        ...t('hero.titleNextWords').split(','),
                      ]}
                    />
                  ),
                })}
              </b>
              <br />
              <span>{t('hero.titleBottom')}</span>
            </h1>
            <p className={styles.sub}>{t('hero.sub')}</p>
            <div className={styles.ctas}>
              <Link
                href="/app"
                className={clsx(buttonClass(), styles.large)}
              >
                {t('openApp')}
              </Link>
              {contractsRepoUrl ? (
                <a
                  href={contractsRepoUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={clsx(buttonClass({ theme: 'secondary' }), styles.large)}
                >
                  {t('hero.contracts')}
                </a>
              ) : (
                <Link
                  href="/how-it-works"
                  className={clsx(buttonClass({ theme: 'secondary' }), styles.large)}
                >
                  {t('hero.howItWorks')}
                </Link>
              )}
            </div>
            <Stats
              {...stats}
              className={styles.heroStats}
            />
          </div>
          <HeroTable
            vaults={byTvl.slice(0, HERO_ROWS)}
            loading={loading}
            deployed={isDeployed}
            total={ourListed.length}
          />
        </div>
      </section>

      <div className={styles.wrap}>
        <Section
          id="terms"
          index="01"
          kicker={t('terms.kicker')}
          source={largestPublic ? t('terms.source', { name: largestPublic.name }) : undefined}
          title={t('terms.title')}
          body={t('terms.body')}
          fine={t('terms.fine')}
        >
          <VaultTerms
            vault={largestPublic ?? null}
            loading={loading}
          />
        </Section>

        <Section
          id="markets"
          index="02"
          kicker={t('markets.kicker')}
          title={t('markets.title')}
          body={t('markets.body')}
        >
          <ModeMatrix />
        </Section>

        <Section
          id="pricing"
          index="03"
          kicker={t('pricing.kicker')}
          source={t('example')}
          title={t('pricing.title')}
          body={t('pricing.body')}
        >
          <PricingDiagram />
        </Section>

        <Section
          id="stop"
          index="04"
          kicker={t('stop.kicker')}
          source={t('example')}
          title={t('stop.title')}
          body={t('stop.body', { minutes: CONFIRM_MINUTES, hours: CHECKPOINT_HOURS, grace: GRACE_HOURS })}
        >
          <StopDiagram />
        </Section>

        <Section
          id="params"
          index="05"
          kicker={t('params.kicker')}
          source={t('example')}
          title={t('params.title')}
          body={t('params.body')}
          fine={
            fees
              ? t('params.fine', {
                  seed: MIN_SEED_USDC,
                  fee: formatEther(fees.creationFee),
                  entry: formatPpm(fees.platformEntryFeePpm),
                  share: `${fees.platformFeeShareBps / 100}%`,
                })
              : t('params.fineSeed', { seed: MIN_SEED_USDC })
          }
        >
          <TermsPreview fees={fees} />
        </Section>

        <Section
          id="review"
          index="06"
          kicker={t('review.kicker')}
          title={t('review.title')}
          body={t('review.body')}
        >
          <ReviewTimeline />
        </Section>

        <Section
          id="vaults"
          index="07"
          kicker={t('vaults.kicker')}
          source={t('live')}
          title={t('vaults.title')}
          body={t('vaults.body')}
        >
          <div className={styles.panel}>
            <VaultTable
              vaults={byTvl}
              loading={loading}
              deployed={isDeployed}
            />
            <Stats
              {...stats}
              className={styles.panelStats}
            />
          </div>
        </Section>

        <section
          className={styles.close}
          aria-labelledby="landing-close"
        >
          <div>
            <h2 id="landing-close">{t('close.title')}</h2>
            <p>{t('close.body')}</p>
          </div>
          <div className={styles.ctas}>
            <Link
              href="/app"
              className={clsx(buttonClass(), styles.large)}
            >
              {t('openApp')}
            </Link>
            {byTvl[0] ? (
              <Link
                href={`/vault/${byTvl[0].address}`}
                className={clsx(buttonClass({ theme: 'secondary' }), styles.large)}
              >
                {t('close.seeVault')}
              </Link>
            ) : creationPaused ? (
              <Button
                theme="secondary"
                className={styles.large}
                disabled
                title={ta('creationPaused')}
              >
                {t('close.create')}
              </Button>
            ) : (
              <Link
                href="/create"
                className={clsx(buttonClass({ theme: 'secondary' }), styles.large)}
              >
                {t('close.create')}
              </Link>
            )}
          </div>
          {creationPaused && !byTvl[0] ? <p className={styles.paused}>{ta('creationPaused')}.</p> : null}
        </section>
      </div>

      <footer className={styles.footer}>
        <div className={styles.wrap}>
          <span>OpenVaults</span>
          {contractsRepoUrl ? (
            <a
              href={contractsRepoUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t('footer.github')}
            </a>
          ) : null}
          {docsUrl ? (
            <a
              href={docsUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t('footer.docs')}
            </a>
          ) : (
            <Link href="/docs">{t('footer.docs')}</Link>
          )}
          <Link href="/docs/security/risks">{t('footer.security')}</Link>
          <Link href="/test-cases">{t('footer.testCases')}</Link>
          <Link href="/terms">{t('footer.terms')}</Link>
          <Link href="/risks">{t('footer.risks')}</Link>
          <a href={`mailto:${LEGAL_CONTACT}`}>{LEGAL_CONTACT}</a>
          <span className={styles.spacer} />
          <span>{t('footer.note')}</span>
        </div>
      </footer>
    </div>
  );
};

export default Landing;

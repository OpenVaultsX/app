import React from 'react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import MapStory from '@/components/HowItWorks/MapStory';
import ModeCompare from '@/components/HowItWorks/ModeCompare';
import Sequence from '@/components/HowItWorks/Sequence';
import { Link } from '@/i18n/routing';
import styles from '@/components/HowItWorks/HowItWorks.module.scss';

type Params = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'HowItWorks' });
  return { title: t('metaTitle'), description: t('lead') };
}

const FEES = ['performance', 'entry', 'close', 'creation', 'deposit', 'offchain'] as const;
const REACH = ['coreVault', 'stake', 'lend', 'dex', 'sub', 'mode'] as const;
const WHAT_IF = [
  'depositMoved',
  'depositStop',
  'permit',
  'withdrawMoved',
  'locked',
  'coming',
  'paidFirst',
  'leaderTrades',
  'large',
  'stopWait',
  'overdue',
  'refused',
  'closePage',
] as const;
const WHAT_IF_HL = [
  'send',
  'sub',
  'coreVault',
  'stake',
  'lend',
  'hip3',
  'mode',
  'selfTrade',
  'liquidated',
  'resting',
  'newKey',
  'exit',
  'gone',
] as const;

export default async function HowItWorksPage({ params }: Params) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('HowItWorks');
  const tn = await getTranslations('App');

  return (
    <AppShell
      title={tn('nav.howItWorks')}
      prerendered
    >
      <article className={styles.page}>
        <header className={styles.hero}>
          <div className={styles.heroText}>
            <h1>{t('title')}</h1>
            <p className={styles.lead}>{t('lead')}</p>
          </div>
          <ul className={styles.claims}>
            <li>{t('claim1')}</li>
            <li>{t('claim2')}</li>
            <li>{t('claim3')}</li>
          </ul>
          <Link
            href="/docs"
            className={styles.docsLink}
          >
            {t('docsPointer')} <span aria-hidden="true">›</span>
          </Link>
        </header>

        <section className={styles.section}>
          <h2>{t('mapTitle')}</h2>
          <MapStory />
        </section>

        <section className={styles.section}>
          <h2>{t('modes.title')}</h2>
          <p className={styles.sectionLead}>{t('modes.lead')}</p>
          <ModeCompare />
        </section>

        <section className={styles.section}>
          <h2>{t('reach.title')}</h2>
          <p className={styles.sectionLead}>{t('reach.lead')}</p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">{t('reach.col.where')}</th>
                  <th scope="col">{t('reach.col.back')}</th>
                  <th scope="col">{t('reach.col.stop')}</th>
                </tr>
              </thead>
              <tbody>
                {REACH.map((row) => {
                  const [where, back, stop] = t.raw(`reach.row.${row}`) as string[];
                  return (
                    <tr key={row}>
                      <th scope="row">{where}</th>
                      <td>{back}</td>
                      <td>{stop}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <h3 className={styles.subheading}>{t('reach.lostTitle')}</h3>
          <ul className={styles.fees}>
            {(t.raw('reach.lost') as string[]).map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className={styles.footnote}>{t('reach.note')}</p>
        </section>

        <section className={styles.section}>
          <h2>{t('detailsTitle')}</h2>
          <p className={styles.sectionLead}>{t('detailsLead')}</p>
          <Sequence
            flow="deposit"
            actors={['you', 'vault', 'core']}
            steps={[
              { from: 'you', to: 'vault', code: true },
              { from: 'vault' },
              { from: 'vault', to: 'you' },
              { from: 'vault', to: 'core' },
            ]}
          />
          <Sequence
            flow="withdraw"
            actors={['you', 'anyone', 'vault', 'core']}
            steps={[
              { from: 'you', to: 'vault', code: true },
              { from: 'vault' },
              { from: 'vault', to: 'you' },
              { from: 'vault', to: 'core' },
              { from: 'core', to: 'vault' },
              { from: 'anyone', to: 'vault', code: true },
            ]}
          />
          <Sequence
            flow="stop"
            actors={['anyone', 'vault', 'core']}
            steps={[
              { from: 'anyone', to: 'vault' },
              { from: 'vault', to: 'core' },
              { from: 'anyone', to: 'vault' },
              { from: 'vault', to: 'anyone' },
            ]}
          />
        </section>

        <section
          className={styles.section}
          id="what-if"
        >
          <h2>{t('whatIf.title')}</h2>
          <p className={styles.sectionLead}>{t('whatIf.lead')}</p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">{t('whatIf.col.case')}</th>
                  <th scope="col">{t('whatIf.col.result')}</th>
                </tr>
              </thead>
              <tbody>
                {WHAT_IF.map((row) => {
                  const [what, result] = t.raw(`whatIf.row.${row}`) as string[];
                  return (
                    <tr key={row}>
                      <th scope="row">{what}</th>
                      <td>{result}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <h3
            className={styles.subheading}
            id="what-if-hyperliquid"
          >
            {t('whatIf.hlTitle')}
          </h3>
          <p className={styles.sectionLead}>{t('whatIf.hlLead')}</p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">{t('whatIf.col.case')}</th>
                  <th scope="col">{t('whatIf.col.result')}</th>
                </tr>
              </thead>
              <tbody>
                {WHAT_IF_HL.map((row) => {
                  const [what, result] = t.raw(`whatIf.hl.${row}`) as string[];
                  return (
                    <tr key={row}>
                      <th scope="row">{what}</th>
                      <td>{result}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.section}>
          <h2>{t('feesTitle')}</h2>
          <p className={styles.sectionLead}>{t('feesLead')}</p>
          <ul className={styles.fees}>
            {FEES.map((fee) => (
              <li key={fee}>{t(`fee.${fee}`)}</li>
            ))}
          </ul>
          <p className={styles.footnote}>{t('feesNote')}</p>
          <p className={styles.footnote}>
            <Link href="/constants">{t('constantsLink')}</Link>
          </p>
        </section>
      </article>
    </AppShell>
  );
}

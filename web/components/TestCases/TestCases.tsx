'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/AppShell';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag } from '@/components/VaultBits/VaultBits';
import { Link } from '@/i18n/routing';
import { chain } from '@/lib/config/network';
import { testCases } from '@/lib/config/testCases';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { formatCompactUsd, shortAddress } from '@/lib/utils/format';

import styles from './TestCases.module.scss';

/**
 * The mainnet test cases: vaults made to run each scenario on the new factory, with what was done in each and the
 * transactions to open. A static list (lib/config/testCases.ts); the vaults are ordinary vaults, kept out of Discover.
 */
const TestCases: React.FC = () => {
  const t = useTranslations('TestCases');
  const { byAddress } = useVaultStats();
  const list = testCases();
  const explorer = chain.blockExplorers?.default.url;

  return (
    <div className={styles.page}>
      <p className={styles.lead}>{t('lead')}</p>
      {list.length === 0 ? (
        <div className={styles.empty}>
          <h3>{t('empty.title')}</h3>
          <p>{t('empty.body')}</p>
        </div>
      ) : (
        <section className={styles.card}>
          <div className={styles.tw}>
            <table className={styles.tbl}>
              <thead>
                <tr>
                  <th>{t('vault')}</th>
                  <th>{t('scenario')}</th>
                  <th>{t('note')}</th>
                  <th className={styles.n}>{t('tvl')}</th>
                  <th>{t('txs')}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((c) => {
                  const stat = byAddress(c.address);
                  return (
                    <tr key={c.address}>
                      <td>
                        <Link
                          href={vaultHref({ address: c.address, mode: stat?.mode ?? 'public' })}
                          className={styles.vn}
                        >
                          <InkDot
                            seed={c.address}
                            monthReturn={stat?.month ?? null}
                          />
                          <span>
                            <b>{stat?.name ?? shortAddress(c.address)}</b>
                            {stat ? <ModeTag vault={stat} /> : null}
                          </span>
                        </Link>
                      </td>
                      <td>{c.scenario}</td>
                      <td className={styles.muted}>{c.note}</td>
                      <td className={styles.n}>{stat ? formatCompactUsd(stat.tvl) : '—'}</td>
                      <td>
                        <ul className={styles.txs}>
                          {c.txs.map((tx) => (
                            <li key={tx.hash}>
                              {explorer ? (
                                <a
                                  href={`${explorer}/tx/${tx.hash}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {tx.label}
                                </a>
                              ) : (
                                <span title={tx.hash}>{tx.label}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};

export default TestCases;

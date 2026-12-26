'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';
import { contractsRepoUrl } from '@/lib/config/network';
import { deployments } from '@/lib/contracts/generated/deployments';

import styles from './Landing.module.scss';

/** The factory on HyperEVM mainnet, verified on Sourcify (README, "Deployed contracts"). */
const MAINNET_FACTORY = deployments[999]?.factory;

type Step = {
  key: string;
  /** Where to read more: an outside page or a page of the site. */
  href?: string;
  internal?: boolean;
  open?: boolean;
};

/** Section 06's panel: what has been done to check the contracts, and the audit that has not. */
const ReviewTimeline: React.FC = () => {
  const t = useTranslations('Landing');
  const steps: Step[] = [
    { key: 'source', href: contractsRepoUrl || undefined },
    { key: 'verified', href: MAINNET_FACTORY ? `https://repo.sourcify.dev/999/${MAINNET_FACTORY}` : undefined },
    { key: 'review', href: '/docs/security/guarantees', internal: true },
    { key: 'findings', href: contractsRepoUrl ? `${contractsRepoUrl}/issues` : undefined },
    { key: 'fixes', href: '/docs/security/tests', internal: true },
    { key: 'suites', href: '/docs/security/tests', internal: true },
    { key: 'audit', href: '/docs/security/risks', internal: true, open: true },
  ];

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>{t('review.panel')}</h3>
      </div>
      <ol className={styles.timeline}>
        {steps.map((step) => (
          <li
            key={step.key}
            className={clsx(step.open && styles.notDone)}
          >
            <i aria-hidden="true" />
            <div>
              <b>{t(`review.steps.${step.key}.title`)}</b>
              <span>{t(`review.steps.${step.key}.text`)}</span>
              {step.href ? (
                step.internal ? (
                  <Link href={step.href}>{t(`review.steps.${step.key}.link`)}</Link>
                ) : (
                  <a
                    href={step.href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t(`review.steps.${step.key}.link`)}
                  </a>
                )
              ) : null}
            </div>
            <span className={styles.status}>{t(`review.steps.${step.key}.status`)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};

export default ReviewTimeline;

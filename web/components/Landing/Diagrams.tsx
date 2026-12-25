'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { CONFIRM_MINUTES } from './facts';
import styles from './Landing.module.scss';

/** Section 03's panel: a held long whose mark is pushed above its oracle, and which price each side gets. */
export const PricingDiagram: React.FC = () => {
  const t = useTranslations('Landing');
  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>{t('pricing.panel')}</h3>
        <span className={styles.liveTag}>{t('example')}</span>
      </div>
      <div className={styles.panelBody}>
        <svg
          className={styles.diagram}
          viewBox="0 0 560 270"
          role="img"
          aria-labelledby="pricing-dia-title pricing-dia-desc"
        >
          <title id="pricing-dia-title">{t('pricing.dia.title')}</title>
          <desc id="pricing-dia-desc">{t('pricing.dia.desc')}</desc>
          <rect
            className={styles.diaGap}
            x="300"
            y="20"
            width="80"
            height="196"
          />
          <path
            className={styles.diaOracle}
            d="M20,140 C120,130 200,150 280,138 S440,128 540,136"
          />
          <path
            className={styles.diaMark}
            d="M20,144 C70,134 110,148 160,136 S240,150 280,134 C300,126 310,100 330,96 S360,106 372,128 C400,140 460,126 540,139"
          />
          <circle
            className={styles.diaDotUp}
            cx="330"
            cy="96"
            r="4"
          />
          <circle
            className={styles.diaDotDown}
            cx="330"
            cy="138"
            r="4"
          />
          <text
            x="322"
            y="92"
            textAnchor="end"
            className={styles.diaStrong}
          >
            {t('pricing.dia.deposit')}
          </text>
          <text
            x="322"
            y="160"
            textAnchor="end"
            className={styles.diaStrong}
          >
            {t('pricing.dia.withdrawal')}
          </text>
          <text
            x="338"
            y="84"
            className={styles.diaWarn}
          >
            {t('pricing.dia.pushed')}
          </text>
          <text
            x="470"
            y="124"
            className={styles.diaLabel}
          >
            {t('pricing.dia.oracle')}
          </text>
          <text
            x="470"
            y="158"
            className={styles.diaStrong}
          >
            {t('pricing.dia.mark')}
          </text>
          <rect
            className={styles.diaOpen}
            x="20"
            y="228"
            width="520"
            height="8"
          />
          <text
            x="20"
            y="258"
            className={styles.diaLabel}
          >
            {t('pricing.dia.open')}
          </text>
          <text
            x="540"
            y="258"
            textAnchor="end"
            className={styles.diaLabel}
          >
            {t('pricing.dia.noPause')}
          </text>
        </svg>
        <dl className={styles.facts}>
          <dt>{t('pricing.kv.source')}</dt>
          <dd>{t('pricing.kv.sourceValue')}</dd>
          <dt>{t('pricing.kv.spot')}</dt>
          <dd>{t('pricing.kv.spotValue')}</dd>
          <dt>{t('pricing.kv.deposit')}</dt>
          <dd>{t('pricing.kv.depositValue')}</dd>
          <dt>{t('pricing.kv.withdrawal')}</dt>
          <dd>{t('pricing.kv.withdrawalValue')}</dd>
          <dt>{t('pricing.kv.pause')}</dt>
          <dd>{t('pricing.kv.pauseValue')}</dd>
          <dt>{t('pricing.kv.closing')}</dt>
          <dd>{t('pricing.kv.closingValue')}</dd>
        </dl>
      </div>
    </div>
  );
};

/** Section 04's panel: the share price falls through the drawdown limit, holds there, and the vault is stopped. */
export const StopDiagram: React.FC = () => {
  const t = useTranslations('Landing');
  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>{t('stop.panel')}</h3>
        <span className={styles.meta}>{t('stop.meta')}</span>
        <span className={styles.liveTag}>{t('example')}</span>
      </div>
      <div className={styles.panelBody}>
        <svg
          className={styles.diagram}
          viewBox="0 0 560 236"
          role="img"
          aria-labelledby="stop-dia-title stop-dia-desc"
        >
          <title id="stop-dia-title">{t('stop.dia.title')}</title>
          <desc id="stop-dia-desc">{t('stop.dia.desc', { minutes: CONFIRM_MINUTES })}</desc>
          <line
            className={styles.diaGrid}
            x1="20"
            y1="82"
            x2="540"
            y2="82"
          />
          <text
            x="540"
            y="76"
            textAnchor="end"
            className={styles.diaLabel}
          >
            {t('stop.dia.start')}
          </text>
          <line
            className={styles.diaLimit}
            x1="20"
            y1="150"
            x2="540"
            y2="150"
          />
          <text
            x="24"
            y="168"
            className={styles.diaNeg}
          >
            {t('stop.dia.limit')}
          </text>
          <path
            className={styles.diaMark}
            d="M20,82 C60,76 90,90 130,70 S170,56 200,60 C240,66 260,96 300,104 S340,128 360,150 C372,160 384,162 400,160"
          />
          <path
            className={styles.diaFlat}
            d="M400,160 L540,160"
          />
          <path
            className={styles.diaBracket}
            d="M360,176 L360,182 L400,182 L400,176"
          />
          <text
            x="380"
            y="198"
            textAnchor="middle"
            className={styles.diaLabel}
          >
            {t('stop.dia.seen', { minutes: CONFIRM_MINUTES })}
          </text>
          <line
            className={styles.diaGuide}
            x1="400"
            y1="160"
            x2="400"
            y2="38"
          />
          <circle
            className={styles.diaStop}
            cx="400"
            cy="160"
            r="5"
          />
          <text
            x="408"
            y="44"
            className={styles.diaStrong}
          >
            {t('stop.dia.anyone')}
          </text>
          <text
            x="408"
            y="60"
            className={styles.diaLabel}
          >
            {t('stop.dia.noSignature')}
          </text>
          <text
            x="540"
            y="212"
            textAnchor="end"
            className={styles.diaStrong}
          >
            {t('stop.dia.same')}
          </text>
          <text
            x="540"
            y="228"
            textAnchor="end"
            className={styles.diaLabel}
          >
            {t('stop.dia.everyone')}
          </text>
          <text
            x="200"
            y="50"
            textAnchor="middle"
            className={styles.diaLabel}
          >
            {t('stop.dia.peak')}
          </text>
        </svg>
      </div>
    </div>
  );
};

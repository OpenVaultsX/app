'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import InkDot from '@/components/VaultArt/InkDot';
import { useAvatar } from '@/components/VaultShowcase/useAvatar';
import { useShowcaseFigure } from '@/components/VaultShowcase/useShowcaseFigure';
import type { VaultContract } from '@/lib/vaults/contract';
import { METRICS, accentOf, metricsOf, type ProfileFormValues } from '@/lib/types/profile';
import { shortAddress } from '@/lib/utils/format';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Card from '@/ui/Card/Card';

import styles from './VaultCreated.module.scss';

type Props = {
  vault: Address;
  details: VaultContract;
  /** The leader's text and choices, saved or not. */
  profile: ProfileFormValues;
  numbers: ShowcaseNumbers;
};

/** The head of the vault's showcase in small (ui/Card `look`): who, in which colour, and the figures shown large. */
const LookPreview: React.FC<Props> = ({ vault, details, profile, numbers }) => {
  const t = useTranslations('VaultCreated');
  const ts = useTranslations('Showcase');
  const figure = useShowcaseFigure(details, numbers);
  const avatar = useAvatar(profile.avatar.trim());
  const large = metricsOf(profile.metrics);
  const small = METRICS.filter((key) => !large.includes(key));

  return (
    <Card
      variant="look"
      as="div"
      className={styles.look}
      accent={accentOf(profile.accent)}
    >
      <div className={styles.who}>
        <span className={styles.avatar}>
          {avatar.src ? (
            <img
              src={avatar.src}
              alt=""
              referrerPolicy="no-referrer"
              onError={avatar.onError}
            />
          ) : (
            <InkDot
              seed={vault}
              monthReturn={numbers.return30d}
            />
          )}
        </span>
        <span>
          <strong>{profile.name.trim() || shortAddress(details.state.leader)}</strong>
          <small>{profile.headline.trim() || details.name}</small>
        </span>
      </div>
      {large.length ? (
        <dl>
          {large.map((key) => {
            const { value, tone } = figure(key);
            return (
              <div key={key}>
                <dt>{ts(`metric.${key}.label`)}</dt>
                <dd className={clsx(tone && styles[tone])}>{value}</dd>
              </div>
            );
          })}
        </dl>
      ) : null}
      {small.length ? (
        <p>{t('look.rest', { list: small.map((key) => ts(`metric.${key}.label`)).join(', ') })}</p>
      ) : null}
    </Card>
  );
};

export default LookPreview;

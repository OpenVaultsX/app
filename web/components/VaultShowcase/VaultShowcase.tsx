'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import BrandMark from '@/components/BrandMark/BrandMark';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
import ShowcaseEditor from '@/components/ShowcaseEditor/ShowcaseEditor';
import { Link } from '@/i18n/routing';
import { toFormValues } from '@/lib/types/profile';
import Button, { buttonClass } from '@/ui/Button/Button';

import ShowcaseView from './ShowcaseView';
import { useVaultShowcase } from './useVaultShowcase';
import styles from './VaultShowcase.module.scss';

/**
 * The vault's showcase page (/vault/<address>/welcome): the leader's pitch from VaultProfileRegistry beside the vault's own
 * figures, full screen. The leader edits it here, with the page itself as the preview.
 */
const VaultShowcase: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Showcase');
  const vm = useVaultShowcase(vault);
  const { details, numbers, isLeader, depositsClosed, profile, editing, setEditing } = vm;

  const bar = (
    <nav
      className={styles.bar}
      aria-label={t('bar')}
    >
      <Link
        href="/app"
        className={styles.logo}
      >
        <BrandMark
          id={vm.icon}
          className={styles.mark}
        />
        <span>
          Open<i>vaults</i>
        </span>
      </Link>
      <span className={styles.barRight}>
        <ConnectButton />
      </span>
    </nav>
  );

  if (vm.loading)
    return (
      <div className={styles.screen}>
        {bar}
        <p className={styles.note}>{t('loading')}</p>
      </div>
    );
  if (!vm.found || !details || !numbers)
    return (
      <div className={styles.screen}>
        {bar}
        <p className={styles.note}>{t('notFound')}</p>
      </div>
    );

  let body: React.ReactNode;
  if (!vm.available) {
    body = <p className={styles.note}>{t('notDeployed')}</p>;
  } else if (editing && isLeader) {
    body = (
      <ShowcaseEditor
        vault={vault}
        details={details}
        initial={toFormValues(profile)}
        exists={profile !== null}
        numbers={numbers}
        depositsClosed={depositsClosed}
        onDone={() => setEditing(false)}
      />
    );
  } else if (profile) {
    body = (
      <ShowcaseView
        vault={vault}
        details={details}
        profile={toFormValues(profile)}
        numbers={numbers}
        updatedAt={profile.updatedAt}
        depositsClosed={depositsClosed}
      />
    );
  } else {
    body = (
      <div className={styles.none}>
        <h1>{details.name}</h1>
        <p>{t('none')}</p>
        <Link
          href={`/vault/${vault}`}
          className={buttonClass({ theme: 'secondary' })}
        >
          {t('vaultPage')}
        </Link>
      </div>
    );
  }

  return (
    <div className={styles.screen}>
      {bar}
      {editing && !isLeader ? <p className={styles.leaderOnly}>{t('leaderOnly')}</p> : null}
      {isLeader && !editing && vm.available ? (
        <div className={styles.leaderBar}>
          <span>{profile ? t('leaderHint') : t('leaderHintNone')}</span>
          <Button
            size="small"
            theme="secondary"
            onClick={() => setEditing(true)}
          >
            {profile ? t('edit') : t('create')}
          </Button>
        </div>
      ) : null}
      {body}
    </div>
  );
};

export default VaultShowcase;

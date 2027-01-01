'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import Button from '@/ui/Button/Button';
import Input from '@/ui/Input/Input';

import type { StudioProps } from './Studio';
import { useStopCard } from './useStopCard';
import styles from './Studio.module.scss';

/** The stop: closes every position, then `distribute` pays every holder the same per share. Typed name to confirm. */
const StopCard: React.FC<{ vault: StudioProps['vault']; name: string }> = ({ vault, name }) => {
  const t = useTranslations('Studio');
  const vm = useStopCard(vault, name);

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
          onClick={vm.open}
        >
          {t('stop.open', { name })}
        </Button>
      </div>
      <dialog
        ref={vm.dialog}
        className={styles.dialog}
        aria-label={t('stop.title')}
      >
        <form
          method="dialog"
          onSubmit={(event) => void vm.submit(event)}
        >
          <h3>{t('stop.confirmTitle', { name })}</h3>
          <p>{t('stop.confirmBody')}</p>
          <Input
            id="stop-confirm"
            label={t('stop.typeName', { name })}
            value={vm.typed}
            autoComplete="off"
            onChange={(event) => vm.setTyped(event.target.value)}
          />
          {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
          <div className={styles.dialogActs}>
            <Button
              theme="secondary"
              onClick={vm.close}
            >
              {t('stop.keep')}
            </Button>
            <Button
              type="submit"
              theme="danger"
              disabled={!vm.matches}
              loading={vm.pending}
            >
              {t('stop.confirm')}
            </Button>
          </div>
        </form>
      </dialog>
    </section>
  );
};

export default StopCard;

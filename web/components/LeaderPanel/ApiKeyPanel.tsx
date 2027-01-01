'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { zeroAddress, type Address } from 'viem';

import KeyHere from '@/components/KeyHere/KeyHere';
import { referralCode } from '@/lib/config/network';
import type { VaultContract } from '@/lib/vaults/contract';
import { REVEAL_MS } from '@/lib/hyperliquid/reveal';
import { formatDate, shortAddress } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './LeaderPanel.module.scss';
import { useApiKeyPanel } from './useApiKeyPanel';

type Props = { vault: Address; details: VaultContract };

/**
 * The leader's API key, on the vault page itself (API vault): the key the vault registered and how long Hyperliquid
 * keeps it (`extraAgents.validUntil`, 180 days at most: knowledge X14), whether this browser holds it, exporting it
 * for a bot, replacing it, and the platform's referral code applied through it.
 *
 * The panel holds the key's address; the key itself is read from storage only when the leader confirms "Export key",
 * stays on screen for REVEAL_MS or until the tab is hidden, and is dropped from state after (AGENT_KEY_REVIEW F3).
 */
const ApiKeyPanel: React.FC<Props> = ({ vault, details }) => {
  const t = useTranslations('LeaderPanel');
  const vm = useApiKeyPanel({ vault, details });
  const { state } = details;

  return (
    <Card title={t('apiKey')}>
      <div className={styles.block}>
        <p className={styles.note}>{t('apiKeyNote')}</p>
        {state.agent !== zeroAddress ? (
          <div className={styles.key}>
            <span>{t('keyRow', { address: shortAddress(state.agent) })}</span>
            {vm.expiry === null || vm.expiry.status === 'unknown' ? null : vm.expiry.status === 'missing' ? (
              <span className={styles.warning}>{t('keyMissing')}</span>
            ) : vm.expiry.status === 'expired' ? (
              <span className={styles.warning}>{t('keyExpired', { date: formatDate(vm.expiry.expiresAt) })}</span>
            ) : vm.expiry.expiresAt === null ? (
              <span className={styles.note}>{t('keyLive')}</span>
            ) : (
              <span className={vm.expiry.soon ? styles.warning : styles.note}>
                {t(vm.expiry.soon ? 'keySoon' : 'keyExpires', {
                  date: formatDate(vm.expiry.expiresAt),
                  days: vm.expiry.daysLeft ?? 0,
                })}
              </span>
            )}
          </div>
        ) : null}
        {vm.agentAddress ? (
          <div className={styles.key}>
            <span>{t('keyInBrowser', { address: shortAddress(vm.agentAddress) })}</span>
            {vm.revealed ? (
              <div className={styles.botKeys}>
                <p className={styles.warning}>{t('exportWarning')}</p>
                <p className={styles.note}>{t('botHowTo')}</p>
                <dl>
                  <dt>{t('botWallet')}</dt>
                  <dd>
                    <code className={styles.secret}>{vault}</code>
                  </dd>
                  <dt>{t('botKey')}</dt>
                  <dd>
                    <code className={styles.secret}>{vm.revealed}</code>
                  </dd>
                </dl>
                <pre className={styles.secret}>{`"exchange": {
  "name": "hyperliquid",
  "walletAddress": "${vault}",
  "privateKey": "${vm.revealed}"
}`}</pre>
                <p className={styles.note}>{t('autoHide', { seconds: REVEAL_MS / 1000 })}</p>
              </div>
            ) : null}
            {vm.revealed ? (
              <Button
                size="small"
                theme="secondary"
                onClick={vm.hide}
              >
                {t('hideKey')}
              </Button>
            ) : (
              <Confirm
                title={t('confirm.exportKey.title')}
                points={t.raw('confirm.exportKey.points') as string[]}
                confirmLabel={t('confirm.exportKey.ok')}
                cancelLabel={t('confirm.cancel')}
                tone="default"
                onConfirm={vm.reveal}
                trigger={(open) => (
                  <Button
                    size="small"
                    theme="secondary"
                    onClick={open}
                  >
                    {t('exportKey')}
                  </Button>
                )}
              />
            )}
          </div>
        ) : null}
        {/* The key is not here: paste it or make a new one in place (KeyHere), no trip anywhere. */}
        {!vm.agentAddress && !state.emergency ? (
          <KeyHere
            vault={vault}
            agent={state.agent}
          />
        ) : null}
        {vm.agentAddress ? (
          <Confirm
            title={t('confirm.rotateKey.title')}
            points={t.raw('confirm.rotateKey.points') as string[]}
            confirmLabel={t('confirm.rotateKey.ok')}
            cancelLabel={t('confirm.cancel')}
            tone="default"
            onConfirm={vm.rotateKey}
            trigger={(open) => (
              <Button
                size="small"
                theme="secondary"
                disabled={!state.activated || state.emergency}
                loading={vm.rotatePending}
                onClick={open}
              >
                {t('rotateKey')}
              </Button>
            )}
          />
        ) : null}
        {vm.referral.isSuccess ? (
          vm.referral.data === 'set' ? (
            <p className={styles.note}>{t('referralSet', { code: referralCode })}</p>
          ) : vm.referral.data === 'notApplicable' ? (
            <p className={styles.note}>{t('referralNotApplicable')}</p>
          ) : (
            <div className={styles.key}>
              <span>{t('referralMissing', { code: referralCode })}</span>
              {vm.agentAddress && state.activated ? (
                <Button
                  size="small"
                  theme="secondary"
                  loading={vm.referralPending}
                  onClick={vm.setReferral}
                >
                  {t('setReferral')}
                </Button>
              ) : null}
              {vm.referralFailed !== null ? (
                <span className={styles.warning}>
                  {t('referralFailed')} {vm.referralFailed}
                </span>
              ) : null}
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
};

export default ApiKeyPanel;

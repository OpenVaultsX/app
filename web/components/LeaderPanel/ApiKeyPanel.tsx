'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { isLocal, referralCode } from '@/lib/config/network';
import { useReferral } from '@/lib/hooks/useReferral';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { createAgentKey, loadAgentKey, saveAgentKey, type AgentKey } from '@/lib/hyperliquid/agentKey';
import { applyReferral } from '@/lib/hyperliquid/referral';
import { shortAddress } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './LeaderPanel.module.scss';

type Props = { vault: Address; details: VaultDetails };

/**
 * The leader's API key, on the vault page itself (API vault): whether this browser holds it, exporting it for a
 * bot, replacing it, and the platform's referral code applied through it.
 */
const ApiKeyPanel: React.FC<Props> = ({ vault, details }) => {
  const t = useTranslations('LeaderPanel');
  const actions = useVaultActions(vault);
  const { state } = details;
  const [agentKey, setAgentKey] = useState<AgentKey | null>(null);
  const [revealed, setRevealed] = useState(false);
  const referral = useReferral(vault);
  const { ensureAccepted } = useTermsAcceptance();
  const [referralPending, setReferralPending] = useState(false);
  const [referralFailed, setReferralFailed] = useState(false);

  useEffect(() => setAgentKey(loadAgentKey(vault)), [vault]);

  const rotateKey = async () => {
    const key = createAgentKey();
    if (await actions.setAgent(key.address)) {
      saveAgentKey(vault, key);
      setAgentKey(key);
      setRevealed(false);
    }
  };

  const setReferral = async () => {
    if (!agentKey || !(await ensureAccepted())) return;
    setReferralPending(true);
    const applied = await applyReferral(agentKey, 1);
    setReferralPending(false);
    setReferralFailed(!applied);
    await referral.refetch();
  };

  return (
    <Card title={t('apiKey')}>
      <div className={styles.block}>
        <p className={styles.note}>{t('apiKeyNote')}</p>
        {agentKey ? (
          <div className={styles.key}>
            <span>{t('keyInBrowser', { address: shortAddress(agentKey.address) })}</span>
            {revealed ? (
              <div className={styles.botKeys}>
                <p className={styles.note}>{t('botHowTo')}</p>
                <dl>
                  <dt>{t('botWallet')}</dt>
                  <dd>
                    <code className={styles.secret}>{vault}</code>
                  </dd>
                  <dt>{t('botKey')}</dt>
                  <dd>
                    <code className={styles.secret}>{agentKey.privateKey}</code>
                  </dd>
                </dl>
                <pre className={styles.secret}>{`"exchange": {
  "name": "hyperliquid",
  "walletAddress": "${vault}",
  "privateKey": "${agentKey.privateKey}"
}`}</pre>
                {isLocal ? <p className={styles.warning}>{t('botLocal')}</p> : null}
              </div>
            ) : null}
            <Button
              size="small"
              theme="secondary"
              onClick={() => setRevealed((value) => !value)}
            >
              {revealed ? t('hideKey') : t('exportKey')}
            </Button>
          </div>
        ) : (
          <p className={styles.warning}>{t('noKey')}</p>
        )}
        <Confirm
          title={t('confirm.rotateKey.title')}
          points={t.raw('confirm.rotateKey.points') as string[]}
          confirmLabel={t('confirm.rotateKey.ok')}
          cancelLabel={t('confirm.cancel')}
          tone="default"
          onConfirm={() => rotateKey()}
          trigger={(open) => (
            <Button
              theme="secondary"
              disabled={!state.activated || state.emergency}
              loading={actions.pending}
              onClick={open}
            >
              {agentKey ? t('rotateKey') : t('createKey')}
            </Button>
          )}
        />
        {referral.isSuccess ? (
          referral.data ? (
            <p className={styles.note}>{t('referralSet', { code: referral.data })}</p>
          ) : (
            <div className={styles.key}>
              <span>{t('referralMissing', { code: referralCode })}</span>
              {agentKey && state.activated ? (
                <Button
                  size="small"
                  theme="secondary"
                  loading={referralPending}
                  onClick={setReferral}
                >
                  {t('setReferral')}
                </Button>
              ) : null}
              {referralFailed ? <span className={styles.warning}>{t('referralFailed')}</span> : null}
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
};

export default ApiKeyPanel;

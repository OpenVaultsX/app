'use client';

import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { zeroAddress, type Address, type Hex } from 'viem';

import KeyHere from '@/components/KeyHere/KeyHere';
import { isLocal, referralCode } from '@/lib/config/network';
import { useNow } from '@/lib/hooks/useNow';
import { useReferral } from '@/lib/hooks/useReferral';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import {
  AGENT_KEY_EVENT,
  claimAgentKey,
  createAgentKey,
  dropMadeKey,
  keepMadeKey,
  loadAgentAddress,
  loadAgentKey,
} from '@/lib/hyperliquid/agentKey';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { applyReferral } from '@/lib/hyperliquid/referral';
import { REVEAL_MS, revealWindow } from '@/lib/hyperliquid/reveal';
import { formatDate, shortAddress } from '@/lib/utils/format';
import { keyExpiry } from '@/lib/vaults/leader';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './LeaderPanel.module.scss';

type Props = { vault: Address; details: VaultDetails };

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
  const actions = useVaultActions(vault);
  const { state } = details;
  const [agentAddress, setAgentAddress] = useState<Address | null>(null);
  const [revealed, setRevealed] = useState<Hex | null>(null);
  const referral = useReferral(vault);
  const { ensureAccepted } = useTermsAcceptance();
  const [referralPending, setReferralPending] = useState(false);
  const [referralFailed, setReferralFailed] = useState<string | null>(null);
  const now = useNow(60_000);
  // The same cache entry useVaultReadiness fills (one request for both), once a minute here.
  const agents = useQuery({
    queryKey: ['extra-agents', vault],
    enabled: !isLocal && state.agent !== zeroAddress,
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: () => getInfoClient().extraAgents({ user: vault }),
  });
  const expiry = isLocal ? null : keyExpiry(agents.data, state.agent, now * 1000);
  const expiresOn = formatDate;

  useEffect(() => {
    const read = () => {
      setAgentAddress(loadAgentAddress(vault));
      setRevealed(null);
    };
    // Replaced by a transaction that was mined with this page gone: the old key would stay here for good.
    claimAgentKey(vault, state.agent);
    read();
    window.addEventListener(AGENT_KEY_EVENT, read);
    return () => window.removeEventListener(AGENT_KEY_EVENT, read);
  }, [vault, state.agent]);

  // Shown for 30 seconds at most, and hidden the moment the tab is left; unmounting drops it with the state.
  useEffect(() => (revealed ? revealWindow(() => setRevealed(null), REVEAL_MS) : undefined), [revealed]);

  const reveal = () => setRevealed(loadAgentKey(vault)?.privateKey ?? null);

  const rotateKey = async () => {
    const key = createAgentKey();
    keepMadeKey(key);
    if (!(await actions.setAgent(key.address))) return;
    claimAgentKey(vault, key.address);
    // One made for the agent this replaces, if the registering page never saw it mined, is of no use now.
    dropMadeKey(state.agent);
  };

  const setReferral = async () => {
    if (!agentAddress || !(await ensureAccepted())) return;
    setReferralPending(true);
    const applied = await applyReferral(vault, 1);
    setReferralPending(false);
    setReferralFailed(applied.ok ? null : applied.reason);
    await referral.refetch();
  };

  return (
    <Card title={t('apiKey')}>
      <div className={styles.block}>
        <p className={styles.note}>{t('apiKeyNote')}</p>
        {state.agent !== zeroAddress ? (
          <div className={styles.key}>
            <span>{t('keyRow', { address: shortAddress(state.agent) })}</span>
            {expiry === null || expiry.status === 'unknown' ? null : expiry.status === 'missing' ? (
              <span className={styles.warning}>{t('keyMissing')}</span>
            ) : expiry.status === 'expired' ? (
              <span className={styles.warning}>{t('keyExpired', { date: expiresOn(expiry.expiresAt) })}</span>
            ) : expiry.expiresAt === null ? (
              <span className={styles.note}>{t('keyLive')}</span>
            ) : (
              <span className={expiry.soon ? styles.warning : styles.note}>
                {t(expiry.soon ? 'keySoon' : 'keyExpires', {
                  date: expiresOn(expiry.expiresAt),
                  days: expiry.daysLeft ?? 0,
                })}
              </span>
            )}
          </div>
        ) : null}
        {agentAddress ? (
          <div className={styles.key}>
            <span>{t('keyInBrowser', { address: shortAddress(agentAddress) })}</span>
            {revealed ? (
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
                    <code className={styles.secret}>{revealed}</code>
                  </dd>
                </dl>
                <pre className={styles.secret}>{`"exchange": {
  "name": "hyperliquid",
  "walletAddress": "${vault}",
  "privateKey": "${revealed}"
}`}</pre>
                <p className={styles.note}>{t('autoHide', { seconds: REVEAL_MS / 1000 })}</p>
                {isLocal ? <p className={styles.warning}>{t('botLocal')}</p> : null}
              </div>
            ) : null}
            {revealed ? (
              <Button
                size="small"
                theme="secondary"
                onClick={() => setRevealed(null)}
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
                onConfirm={reveal}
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
        {!agentAddress && !state.emergency ? (
          <KeyHere
            vault={vault}
            agent={state.agent}
          />
        ) : null}
        {agentAddress ? (
          <Confirm
            title={t('confirm.rotateKey.title')}
            points={t.raw('confirm.rotateKey.points') as string[]}
            confirmLabel={t('confirm.rotateKey.ok')}
            cancelLabel={t('confirm.cancel')}
            tone="default"
            onConfirm={() => rotateKey()}
            trigger={(open) => (
              <Button
                size="small"
                theme="secondary"
                disabled={!state.activated || state.emergency}
                loading={actions.pending}
                onClick={open}
              >
                {t('rotateKey')}
              </Button>
            )}
          />
        ) : null}
        {referral.isSuccess ? (
          referral.data === 'set' ? (
            <p className={styles.note}>{t('referralSet', { code: referralCode })}</p>
          ) : referral.data === 'notApplicable' ? (
            <p className={styles.note}>{t('referralNotApplicable')}</p>
          ) : (
            <div className={styles.key}>
              <span>{t('referralMissing', { code: referralCode })}</span>
              {agentAddress && state.activated ? (
                <Button
                  size="small"
                  theme="secondary"
                  loading={referralPending}
                  onClick={setReferral}
                >
                  {t('setReferral')}
                </Button>
              ) : null}
              {referralFailed !== null ? (
                <span className={styles.warning}>
                  {t('referralFailed')} {referralFailed}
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

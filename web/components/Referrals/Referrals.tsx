'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatEther } from 'viem';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import { Link } from '@/i18n/routing';
import {
  useReferralAccount,
  useReferralActions,
  useCodeOwner,
  useReferralEarningTerms,
  referralRouter,
} from '@/lib/hooks/useReferrals';
import { useReferralCredits, type CreditKind, type ReferralCredit } from '@/lib/hooks/useReferralCredits';
import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useNow } from '@/lib/hooks/useNow';
import { isReferralCode, normalizeReferralCode, referralLink } from '@/lib/referrals/code';
import {
  formatCoinAmount,
  formatDay,
  formatDuration,
  formatPpm,
  formatShares,
  formatUsd,
  shortAddress,
} from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Input from '@/ui/Input/Input';

import EarningsCalculator from './EarningsCalculator';
import ReferralCodeField from './ReferralCodeField';
import styles from './Referrals.module.scss';

const KIND_KEY: Record<CreditKind, 'creation' | 'entry' | 'performance' | 'shares'> = {
  creation: 'creation',
  entry: 'entry',
  performance: 'performance',
  shares: 'shares',
};

const amountOf = (row: ReferralCredit) =>
  row.token === 'USDC'
    ? formatUsd(row.amount)
    : row.token === 'HYPE'
      ? `${formatCoinAmount(Number(formatEther(row.amount)), 4)} HYPE`
      : formatShares(row.amount);

/**
 * Referral codes (ReferralRouter): what a code brings its owner, worked out live (EarningsCalculator), what it gives
 * whoever uses it; then one's own: register a code and share its link, set one's own referrer, see what each vault
 * credited per fee kind, and claim the USDC and HYPE the router holds. Vault shares paid at withdrawals are redeemed
 * on the vault's page, as any holder's.
 */
const Referrals: React.FC = () => {
  const t = useTranslations('Referrals');
  const { address } = useAccount();
  const account = useReferralAccount(address);
  const actions = useReferralActions();
  const credits = useReferralCredits(address);
  const terms = useReferralEarningTerms();
  const now = useNow(60_000);
  const [stored, setStored] = useStoredReferralCode();
  const [draft, setDraft] = useState('');
  const draftOwner = useCodeOwner(draft);
  const [copied, setCopied] = useState(false);

  if (!referralRouter) return <p className={styles.note}>{t('notDeployed')}</p>;

  const link = account.code ? referralLink(account.code) : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The field below holds the link to copy by hand.
    }
  };
  const register = async () => {
    if (!isReferralCode(draft) || draftOwner.owner) return;
    if (await actions.register(draft)) {
      setDraft('');
      await account.refetch();
    }
  };
  const setReferrer = async () => {
    if (!address || !isReferralCode(stored)) return;
    if (await actions.setReferrer(stored)) await account.refetch();
  };
  const claim = async () => {
    if (!address) return;
    if (await actions.claim(address)) {
      await account.refetch();
      await credits.refetch();
    }
  };
  const rows = credits.data ?? [];

  return (
    <div className={styles.page}>
      <p className={styles.lead}>
        {terms ? t('lead', { duration: formatDuration(terms.durationSeconds) }) : t('leadNoTerms')}
      </p>

      <Card
        variant="block"
        title={t('calc.title')}
        className={styles.card}
      >
        <EarningsCalculator terms={terms} />
      </Card>

      <Card
        variant="block"
        title={t('invitee.title')}
        className={styles.card}
      >
        <p className={styles.plain}>
          {!terms
            ? t('invitee.reading')
            : terms.discountSeconds > 0
              ? t('invitee.line', {
                  fee: formatPpm(terms.platformEntryFeePpm),
                  duration: formatDuration(terms.discountSeconds),
                })
              : t('invitee.none')}
        </p>
      </Card>

      <Card
        variant="block"
        title={t('code.title')}
        className={styles.card}
      >
        {!address ? (
          <p className={styles.plain}>{t('connect')}</p>
        ) : !account.ready ? (
          <p className={styles.plain}>{t('reading')}</p>
        ) : account.code ? (
          <table className={styles.kv}>
            <tbody>
              <tr>
                <th>{t('code.yours')}</th>
                <td className={styles.mono}>{account.code}</td>
              </tr>
              <tr>
                <th>{t('code.link')}</th>
                <td>
                  <div className={styles.linkRow}>
                    <input
                      className={styles.linkInput}
                      readOnly
                      value={link}
                      onFocus={(event) => event.target.select()}
                      aria-label={t('code.link')}
                    />
                    <Button
                      size="small"
                      theme="secondary"
                      onClick={copy}
                    >
                      {copied ? t('code.copied') : t('code.copy')}
                    </Button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        ) : (
          <div className={styles.form}>
            <Input
              id="referral-register"
              label={t('code.new')}
              placeholder={t('field.placeholder')}
              autoComplete="off"
              spellCheck={false}
              value={draft}
              onChange={(event) => setDraft(normalizeReferralCode(event.target.value))}
              error={
                draft && !isReferralCode(draft) ? t('field.invalid') : draftOwner.owner ? t('code.taken') : undefined
              }
              hint={t('code.rules')}
            />
            <Button
              onClick={register}
              loading={actions.pending}
              disabled={!isReferralCode(draft) || Boolean(draftOwner.owner) || draftOwner.loading}
            >
              {t('code.register')}
            </Button>
          </div>
        )}
        <p className={styles.note}>{t('code.how')}</p>
      </Card>

      <Card
        variant="block"
        title={t('referrer.title')}
        className={styles.card}
      >
        {!address ? (
          <p className={styles.plain}>{t('connect')}</p>
        ) : account.referrer ? (
          <p className={styles.plain}>
            {t('referrer.set', { referrer: shortAddress(account.referrer), until: formatDay(account.until) })}
            {account.discountUntil > now
              ? ` ${t('referrer.discount', { date: formatDay(account.discountUntil) })}`
              : ''}
          </p>
        ) : (
          <div className={styles.form}>
            <ReferralCodeField
              id="referral-own"
              value={stored}
              onChange={setStored}
              emptyHint={t('referrer.none')}
            />
            <Button
              theme="secondary"
              onClick={setReferrer}
              loading={actions.pending}
              disabled={!isReferralCode(stored)}
            >
              {t('referrer.save')}
            </Button>
          </div>
        )}
        <p className={styles.note}>{t('referrer.how')}</p>
      </Card>

      <Card
        variant="block"
        title={t('balances.title')}
        className={styles.card}
      >
        <table className={styles.kv}>
          <tbody>
            <tr>
              <th>USDC</th>
              <td className={styles.num}>{formatUsd(account.usdc)}</td>
            </tr>
            <tr>
              <th>HYPE</th>
              <td className={styles.num}>{formatCoinAmount(Number(formatEther(account.hype)), 4)}</td>
            </tr>
          </tbody>
        </table>
        <div>
          <Button
            onClick={claim}
            loading={actions.pending}
            disabled={!address || (account.usdc === 0n && account.hype === 0n)}
          >
            {t('balances.claim')}
          </Button>
        </div>
        {actions.error ? <p className={styles.err}>{actions.error}</p> : null}
        <p className={styles.note}>{t('balances.how')}</p>
      </Card>

      <Card
        variant="block"
        title={t('credits.title')}
        className={styles.card}
      >
        <div className={styles.tw}>
          {!address ? (
            <p className={styles.plain}>{t('connect')}</p>
          ) : credits.isLoading ? (
            <p className={styles.plain}>{t('reading')}</p>
          ) : credits.isError ? (
            <p className={styles.plain}>{t('credits.unavailable')}</p>
          ) : rows.length === 0 ? (
            <p className={styles.plain}>{t('credits.empty')}</p>
          ) : (
            <table className={styles.tbl}>
              <thead>
                <tr>
                  <th>{t('credits.vault')}</th>
                  <th>{t('credits.fee')}</th>
                  <th className={styles.n}>{t('credits.events')}</th>
                  <th className={styles.n}>{t('credits.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.vault}-${row.kind}-${row.token}`}>
                    <td className={styles.mono}>
                      <Link href={vaultHref({ address: row.vault, mode: 'public' })}>{shortAddress(row.vault)}</Link>
                    </td>
                    <td>{t(`credits.kind.${KIND_KEY[row.kind]}`)}</td>
                    <td className={styles.num}>{row.count}</td>
                    <td className={styles.num}>{amountOf(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className={styles.note}>{t('credits.how')}</p>
      </Card>
    </div>
  );
};

export default Referrals;

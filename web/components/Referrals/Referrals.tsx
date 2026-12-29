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
  useReferralTerms,
  referralRouter,
} from '@/lib/hooks/useReferrals';
import { useReferralCredits, type CreditKind, type ReferralCredit } from '@/lib/hooks/useReferralCredits';
import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useNow } from '@/lib/hooks/useNow';
import { usePlatformFees } from '@/lib/hooks/usePlatformFees';
import { isReferralCode, normalizeReferralCode, referralLink } from '@/lib/referrals/code';
import {
  formatBps,
  formatCoinAmount,
  formatDay,
  formatDuration,
  formatShares,
  formatUsd,
  shortAddress,
} from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Input from '@/ui/Input/Input';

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
 * Referral codes (ReferralRouter): register a code and share its link, set one's own referrer, see what each vault
 * credited per fee kind, and claim the USDC and HYPE the router holds. Vault shares paid at withdrawals are redeemed
 * on the vault's page, as any holder's.
 */
const Referrals: React.FC = () => {
  const t = useTranslations('Referrals');
  const { address } = useAccount();
  const account = useReferralAccount(address);
  const actions = useReferralActions();
  const credits = useReferralCredits(address);
  const fees = usePlatformFees();
  const terms = useReferralTerms();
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
        {fees && terms
          ? t('lead', {
              entry: formatBps(fees.referralEntryShareBps),
              perf: formatBps(fees.referralPerfShareBps),
              creation: formatBps(fees.referralCreationShareBps),
              trade: formatBps(fees.referralTradeShareBps),
              duration: formatDuration(terms.duration),
            })
          : t('leadNoFees')}
      </p>
      {terms && terms.discount > 0 ? (
        <p className={styles.lead}>{t('offer', { duration: formatDuration(terms.discount) })}</p>
      ) : null}
      {!address ? <p className={styles.note}>{t('connect')}</p> : null}

      <section className={styles.card}>
        <header>
          <h3>{t('code.title')}</h3>
        </header>
        <div className={styles.body}>
          {!address ? null : !account.ready ? (
            <p className={styles.note}>{t('reading')}</p>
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
        </div>
      </section>

      <section className={styles.card}>
        <header>
          <h3>{t('referrer.title')}</h3>
        </header>
        <div className={styles.body}>
          {!address ? null : account.referrer ? (
            <p className={styles.note}>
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
        </div>
      </section>

      <section className={styles.card}>
        <header>
          <h3>{t('balances.title')}</h3>
        </header>
        <div className={styles.body}>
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
          <Button
            onClick={claim}
            loading={actions.pending}
            disabled={!address || (account.usdc === 0n && account.hype === 0n)}
          >
            {t('balances.claim')}
          </Button>
          {actions.error ? <p className={styles.err}>{actions.error}</p> : null}
          <p className={styles.note}>{t('balances.how')}</p>
        </div>
      </section>

      <section className={styles.card}>
        <header>
          <h3>{t('credits.title')}</h3>
        </header>
        <div className={styles.tw}>
          {!address ? null : credits.isLoading ? (
            <p className={styles.note}>{t('reading')}</p>
          ) : credits.isError ? (
            <p className={styles.note}>{t('credits.unavailable')}</p>
          ) : rows.length === 0 ? (
            <p className={styles.note}>{t('credits.empty')}</p>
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
          <p className={styles.note}>{t('credits.how')}</p>
        </div>
      </section>
    </div>
  );
};

export default Referrals;

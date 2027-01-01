'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatEther } from 'viem';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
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
import { formatCoinAmount, formatDay, formatDuration, formatShares, formatUsd, shortAddress } from '@/lib/utils/format';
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
 * Referral codes (ReferralRouter). One's own at the left: the code and its link to copy, or the field to register one,
 * with what it has earned and the claim and one's own referrer in a line; what a code brings, worked out live
 * (EarningsCalculator), at the right (under it on a narrow screen); last, full width, what each vault credited. Vault shares paid at withdrawals are redeemed on the
 * vault's page, as any holder's.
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
  const [settingReferrer, setSettingReferrer] = useState(false);

  if (!referralRouter) return <p className={styles.note}>{t('notDeployed')}</p>;

  const link = account.code ? referralLink(account.code) : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The field holds the link to copy by hand.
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
    if (await actions.setReferrer(stored)) {
      setSettingReferrer(false);
      await account.refetch();
    }
  };
  const claim = async () => {
    if (!address) return;
    if (await actions.claim(address)) {
      await account.refetch();
      await credits.refetch();
    }
  };
  const rows = credits.data ?? [];
  const nothingToClaim = account.usdc === 0n && account.hype === 0n;
  const what = !terms
    ? t('own.whatNoTerms')
    : terms.discountSeconds > 0
      ? t('own.what', {
          duration: formatDuration(terms.durationSeconds),
          holiday: formatDuration(terms.discountSeconds),
        })
      : t('own.whatNoHoliday', { duration: formatDuration(terms.durationSeconds) });

  return (
    <div className={styles.page}>
      <Card
        variant="block"
        title={t('own.title')}
        className={clsx(styles.card, styles.ownCard)}
        actions={
          address && account.ready ? (
            <span className={styles.referrer}>
              {account.referrer ? (
                <>
                  {t('referrer.set', { referrer: shortAddress(account.referrer), until: formatDay(account.until) })}
                  {account.discountUntil > now
                    ? ` ${t('referrer.discount', { date: formatDay(account.discountUntil) })}`
                    : ''}
                </>
              ) : settingReferrer ? null : (
                <button
                  type="button"
                  onClick={() => setSettingReferrer(true)}
                >
                  {t('referrer.title')}
                </button>
              )}
            </span>
          ) : null
        }
      >
        <div className={styles.own}>
          <div className={styles.main}>
            {!address ? (
              <>
                <ConnectButton main="down" />
                <p className={styles.plain}>{t('connect')}</p>
              </>
            ) : !account.ready ? (
              <p className={styles.plain}>{t('reading')}</p>
            ) : account.code ? (
              <>
                <p className={styles.code}>{account.code}</p>
                <div className={styles.linkRow}>
                  <input
                    className={styles.linkInput}
                    readOnly
                    value={link}
                    onFocus={(event) => event.target.select()}
                    aria-label={t('code.link')}
                  />
                  <Button
                    theme="secondary"
                    onClick={copy}
                  >
                    {copied ? t('code.copied') : t('code.copy')}
                  </Button>
                </div>
              </>
            ) : (
              <div className={styles.register}>
                <Input
                  id="referral-register"
                  label={t('code.new')}
                  placeholder={t('field.placeholder')}
                  autoComplete="off"
                  spellCheck={false}
                  value={draft}
                  onChange={(event) => setDraft(normalizeReferralCode(event.target.value))}
                  error={
                    draft && !isReferralCode(draft)
                      ? t('field.invalid')
                      : draftOwner.owner
                        ? t('code.taken')
                        : undefined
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
            {address && account.ready && !account.referrer && settingReferrer ? (
              <div className={styles.register}>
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
            ) : null}
          </div>
          {address ? (
            <div className={styles.claim}>
              <table className={styles.kv}>
                <tbody>
                  <tr>
                    <th>{t('balances.title')}</th>
                    <td className={styles.num}>{formatUsd(account.usdc)}</td>
                  </tr>
                  <tr>
                    <th />
                    <td className={styles.num}>{formatCoinAmount(Number(formatEther(account.hype)), 4)} HYPE</td>
                  </tr>
                </tbody>
              </table>
              <Button
                theme={nothingToClaim ? 'secondary' : 'primary'}
                onClick={claim}
                loading={actions.pending}
                disabled={nothingToClaim}
              >
                {t('balances.claim')}
              </Button>
              {actions.error ? <p className={styles.err}>{actions.error}</p> : null}
              <p className={styles.note}>{t('balances.how')}</p>
            </div>
          ) : null}
        </div>
        <p className={styles.note}>
          {what} {address ? t('code.how') : ''}
        </p>
      </Card>

      <Card
        variant="block"
        title={t('calc.title')}
        className={styles.card}
      >
        <EarningsCalculator terms={terms} />
      </Card>

      {address ? (
        <Card
          variant="block"
          title={t('credits.title')}
          className={clsx(styles.card, styles.wide)}
        >
          <div className={styles.tw}>
            {credits.isLoading ? (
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
        </Card>
      ) : null}
    </div>
  );
};

export default Referrals;

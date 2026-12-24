'use client';

import React, { useRef } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatUnits } from 'viem';

import FaucetButton from '@/components/FaucetButton/FaucetButton';
import { isLocal, isTestnet } from '@/lib/config/network';
import { relayFundingUrl } from '@/lib/funding/relay';
import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { formatUsd, NUMBER_LOCALE, shortAddress } from '@/lib/utils/format';
import Button, { buttonClass } from '@/ui/Button/Button';
import ExternalIcon from '@/ui/ExternalIcon/ExternalIcon';

import styles from './FundWallet.module.scss';

const TESTNET_FAUCET_URL = 'https://app.hyperliquid-testnet.xyz/drip';

const hypeFormatter = new Intl.NumberFormat(NUMBER_LOCALE, { maximumFractionDigits: 4 });

/** A route between chains: Relay's job, drawn as two points joined by an arc. */
const RouteIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    fill="none"
    aria-hidden="true"
  >
    <circle
      cx="5"
      cy="17"
      r="2.5"
      stroke="currentColor"
      strokeWidth="1.8"
    />
    <circle
      cx="19"
      cy="7"
      r="2.5"
      stroke="currentColor"
      strokeWidth="1.8"
    />
    <path
      d="M7.2 15.6C9 9 13 8.4 16.6 8"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeDasharray="2.6 2.6"
    />
  </svg>
);

/** Relay as a card: icon, what you get, where it comes from, and that it opens in a new tab. */
const RelayCard: React.FC<{ href: string; title: string; subtitle: string; primary?: boolean }> = ({
  href,
  title,
  subtitle,
  primary = false,
}) => (
  <a
    href={href}
    target="_blank"
    rel="noreferrer"
    className={clsx(styles.relay, primary && styles.relayPrimary)}
  >
    <span className={styles.relayIcon}>
      <RouteIcon />
    </span>
    <span className={styles.relayText}>
      <strong>{title}</strong>
      <small>{subtitle}</small>
    </span>
    <ExternalIcon className={styles.relayArrow} />
  </a>
);

type Props = {
  /** `button`: a full-width secondary button; `link`: an inline text action; `header`: a small header button. */
  variant?: 'button' | 'link' | 'header';
};

/**
 * "Add funds to HyperEVM": what HyperEVM is, the wallet's USDC and HYPE there, and Relay opened on HyperEVM with the
 * wallet as recipient. The local devnet gets the faucet instead, testnet a pointer to Hyperliquid's faucet.
 */
const FundWallet: React.FC<Props> = ({ variant = 'button' }) => {
  const t = useTranslations('Funding');
  const dialog = useRef<HTMLDialogElement>(null);
  const { address, usdc, hype } = useHyperEvmBalances();
  const open = () => dialog.current?.showModal();

  return (
    <>
      {variant === 'link' ? (
        <button
          type="button"
          className={styles.link}
          onClick={open}
        >
          {t('openLink')}
        </button>
      ) : (
        <Button
          theme="secondary"
          size={variant === 'header' ? 'small' : 'medium'}
          fullwidth={variant === 'button'}
          className={variant === 'header' ? styles.header : undefined}
          onClick={open}
        >
          {variant === 'header' ? t('openShort') : t('open')}
        </Button>
      )}
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-labelledby="fund-wallet-title"
        onClick={(event) => {
          // A click on the backdrop (the dialog element itself, outside the panel) closes it.
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.panel}>
          <header className={styles.head}>
            <h2 id="fund-wallet-title">{t('title')}</h2>
            <button
              type="button"
              className={styles.close}
              aria-label={t('close')}
              onClick={() => dialog.current?.close()}
            >
              ×
            </button>
          </header>

          <section className={styles.what}>
            <h3>{t('whatTitle')}</h3>
            <p>{t('what')}</p>
          </section>

          {address ? (
            <section>
              <h3 className={styles.label}>{t('balancesTitle')}</h3>
              <dl className={styles.balances}>
                <div>
                  <dt>
                    USDC <span>{t('usdcFor')}</span>
                  </dt>
                  <dd>{usdc === undefined ? '…' : formatUsd(usdc)}</dd>
                </div>
                <div>
                  <dt>
                    HYPE <span>{t('hypeFor')}</span>
                  </dt>
                  <dd>{hype === undefined ? '…' : hypeFormatter.format(Number(formatUnits(hype, 18)))}</dd>
                </div>
              </dl>
            </section>
          ) : null}

          {isLocal ? (
            <section className={styles.actions}>
              <p className={styles.note}>{t('localNote')}</p>
              <FaucetButton />
              <RelayCard
                href={relayFundingUrl('usdc', address)}
                title={t('localRelayOpen')}
                subtitle={t('relayFrom')}
              />
              <p className={styles.caution}>{t('localRelay')}</p>
            </section>
          ) : isTestnet ? (
            <section className={styles.actions}>
              <p className={styles.note}>{t('testnetNote')}</p>
              <a
                href={TESTNET_FAUCET_URL}
                target="_blank"
                rel="noreferrer"
                className={buttonClass({ theme: 'secondary', fullwidth: true })}
              >
                {t('testnetFaucet')} <ExternalIcon />
              </a>
            </section>
          ) : (
            <section className={styles.actions}>
              <p className={styles.note}>{t('relayNote')}</p>
              {hype === 0n ? <p className={styles.gas}>{t('lowGas')}</p> : null}
              <RelayCard
                primary
                href={relayFundingUrl('usdc', address)}
                title={t('getUsdc')}
                subtitle={t('relayFrom')}
              />
              <RelayCard
                href={relayFundingUrl('hype', address)}
                title={t('getHype')}
                subtitle={t('relayGas')}
              />
              {address ? <p className={styles.note}>{t('preset', { address: shortAddress(address) })}</p> : null}
            </section>
          )}
        </div>
      </dialog>
    </>
  );
};

export default FundWallet;

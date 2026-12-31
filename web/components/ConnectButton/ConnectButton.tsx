'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { BaseError, formatEther } from 'viem';
import { useAccount, useConnect, useDisconnect, useSwitchChain, type Connector } from 'wagmi';

import { Link } from '@/i18n/routing';
import { chain, explorerUrl } from '@/lib/config/network';
import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { formatCoinAmount, formatUsd, shortAddress } from '@/lib/utils/format';
import { isMobileBrowser, metaMaskAppLink } from '@/lib/utils/mobileWallet';
import Button, { buttonClass } from '@/ui/Button/Button';

import styles from './ConnectButton.module.scss';

/**
 * Wallets announced by their extensions (EIP-6963), so with several installed (e.g. MetaMask and Phantom) the user
 * picks one and stays on it. The generic `window.ethereum` connector is offered only when no wallet announces
 * itself: whichever extension grabs that object first changes from one page load to the next.
 */
function useWallets(connectors: readonly Connector[]) {
  const named = connectors.filter((c) => c.id !== 'injected');
  const unique = named.filter((c, i) => named.findIndex((other) => other.name === c.name) === i);
  return unique.length > 0 ? unique : connectors;
}

const DISCONNECTED = { address: undefined, chainId: undefined, isConnected: false, status: 'disconnected' } as const;

type Props = {
  /** As a page's main button: full width, with what it opens under it (`down`) or, from a bar at the bottom of the
   *  screen, over it (`up`). */
  main?: 'down' | 'up';
};

const ConnectButton: React.FC<Props> = ({ main }) => {
  const t = useTranslations('Wallet');
  const ta = useTranslations('App');
  const { creationPaused } = useFactoryStatus();
  const look = main ? ({ size: 'medium', fullwidth: true } as const) : ({ size: 'small' } as const);
  const rootClass = clsx(styles.root, main && styles.main, main === 'up' && styles.up);
  // While React hydrates, the wallet the server saw (none): wagmi may already have restored it from localStorage.
  const hydrated = useHydrated();
  const account = useAccount();
  const { address, chainId, isConnected, status } = hydrated ? account : DISCONNECTED;
  const { connect, connectors, isPending, error: connectError, reset: resetConnect } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching, error: switchError, reset: resetSwitch } = useSwitchChain();
  const wallets = useWallets(connectors);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const { usdc, hype } = useHyperEvmBalances();
  const root = useRef<HTMLDivElement>(null);
  // A wallet that never answers would leave "Connecting…" up forever; give it two seconds.
  const [patient, setPatient] = useState(true);
  const restoring = (status === 'reconnecting' || status === 'connecting') && !isPending;
  useEffect(() => {
    if (!restoring) return setPatient(true);
    const id = setTimeout(() => setPatient(false), 2_000);
    return () => clearTimeout(id);
  }, [restoring]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const problem = (error: Error | null, reset: () => void) =>
    error ? (
      <div
        className={styles.problem}
        role="alert"
      >
        <span>{error instanceof BaseError ? error.shortMessage : error.message}</span>
        <button
          type="button"
          className={styles.dismiss}
          aria-label={t('dismiss')}
          onClick={reset}
        >
          ×
        </button>
      </div>
    ) : null;

  // While wagmi restores the last session, show that instead of flashing "Connect".
  if (restoring && patient) {
    return (
      <Button
        {...look}
        theme="secondary"
        loading
      >
        {t('reconnecting')}
      </Button>
    );
  }

  if (!isConnected) {
    const pick = (connector: Connector) => {
      setOpen(false);
      resetConnect();
      connect({ connector, chainId: chain.id });
    };
    return (
      <div
        ref={root}
        className={rootClass}
      >
        <Button
          {...look}
          loading={isPending}
          aria-haspopup={wallets.length !== 1 ? 'menu' : undefined}
          aria-expanded={wallets.length !== 1 ? open : undefined}
          onClick={() => (wallets.length === 1 ? pick(wallets[0]) : setOpen((value) => !value))}
        >
          {t('connect')}
        </Button>
        {open && wallets.length === 0 ? (
          <NoWallet />
        ) : open ? (
          <ul
            className={styles.menu}
            role="menu"
          >
            {wallets.map((connector) => (
              <li key={connector.uid}>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.wallet}
                  onClick={() => pick(connector)}
                >
                  {connector.icon ? (
                    <img
                      src={connector.icon}
                      alt=""
                      width={20}
                      height={20}
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span className={styles.iconless} />
                  )}
                  {connector.id === 'injected' ? t('browserWallet') : connector.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {open ? null : problem(connectError, resetConnect)}
      </div>
    );
  }

  if (chainId !== chain.id) {
    return (
      <div className={rootClass}>
        <Button
          {...look}
          theme={main ? 'primary' : 'danger'}
          loading={isSwitching}
          onClick={() => {
            resetSwitch();
            switchChain({ chainId: chain.id });
          }}
        >
          {t('switch', { network: chain.name })}
        </Button>
        {problem(switchError, resetSwitch)}
      </div>
    );
  }

  const explorer = address ? explorerUrl('address', address) : null;
  return (
    <div
      ref={root}
      className={styles.root}
    >
      <button
        type="button"
        className={styles.account}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('account')}
        onClick={() => setOpen((value) => !value)}
      >
        <Avatar address={address ?? ''} />
        <span className={styles.accountText}>
          <span className={styles.address}>{shortAddress(address ?? '')}</span>
          {usdc !== undefined ? <span className={styles.balance}>{formatUsd(usdc)}</span> : null}
        </span>
        <svg
          className={styles.chevron}
          viewBox="0 0 12 12"
          aria-hidden="true"
        >
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>
      {open ? (
        <div
          className={styles.sheet}
          role="menu"
        >
          <div className={styles.who}>
            <Avatar
              address={address ?? ''}
              large
            />
            <div>
              <strong>{shortAddress(address ?? '')}</strong>
              <span>{chain.name}</span>
            </div>
          </div>
          <div className={styles.quick}>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void navigator.clipboard?.writeText(address ?? '');
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? t('copied') : t('copy')}
            </button>
            {explorer ? (
              <a
                role="menuitem"
                href={explorer}
                target="_blank"
                rel="noreferrer"
              >
                {t('explorer')}
              </a>
            ) : null}
          </div>
          <dl className={styles.balances}>
            <dt>{t('balances')}</dt>
            <dd>
              <span>USDC</span>
              <b>{usdc !== undefined ? formatUsd(usdc) : '—'}</b>
            </dd>
            <dd>
              <span>HYPE</span>
              <b>{hype !== undefined ? formatCoinAmount(Number(formatEther(hype)), 4) : '—'}</b>
            </dd>
          </dl>
          {creationPaused ? (
            <button
              type="button"
              role="menuitem"
              className={styles.menuLink}
              disabled
            >
              {t('createVault')}
              <small>{ta('creationPaused')}</small>
            </button>
          ) : (
            <Link
              href="/create"
              role="menuitem"
              className={styles.menuLink}
              onClick={() => setOpen(false)}
            >
              {t('createVault')}
            </Link>
          )}
          <button
            type="button"
            role="menuitem"
            className={styles.disconnect}
            onClick={() => {
              setOpen(false);
              disconnect();
            }}
          >
            {t('disconnect')}
          </button>
        </div>
      ) : null}
    </div>
  );
};

/**
 * No wallet announced itself, so there is nothing to connect to yet. On a computer an extension is missing. A phone's
 * browser has no extensions: the page has to be opened inside the wallet's app, and the button does that. Shown on a
 * click only, so the browser is known by then.
 */
const NoWallet: React.FC = () => {
  const t = useTranslations('Wallet');
  const mobile = isMobileBrowser(navigator);
  return (
    <div className={styles.noWallet}>
      <p>{mobile ? t('noWalletMobile') : t('noWallet')}</p>
      {mobile ? (
        <a
          href={metaMaskAppLink(window.location.href)}
          className={buttonClass({ fullwidth: true })}
        >
          {t('openInMetaMask')}
        </a>
      ) : null}
      <a
        href="https://metamask.io/download/"
        target="_blank"
        rel="noreferrer"
      >
        {t('getWallet')}
      </a>
    </div>
  );
};

/** A 5×5 mirrored block pattern made from the address, so the same wallet always looks the same. */
const Avatar: React.FC<{ address: string; large?: boolean }> = ({ address, large }) => {
  const hex = address.slice(2).toLowerCase().padEnd(40, '0');
  const hue = parseInt(hex.slice(0, 3), 16) % 360;
  // 15 bits for the left three columns; the right two mirror them.
  const cells = Array.from({ length: 25 }, (_, i) => {
    const row = Math.floor(i / 5);
    const col = i % 5;
    const bit = row * 3 + (col < 3 ? col : 4 - col);
    return parseInt(hex[3 + bit], 16) % 2 === 1;
  });
  return (
    <span
      className={clsx(styles.avatar, large && styles.avatarLarge)}
      style={{ '--hue': hue } as React.CSSProperties}
      aria-hidden="true"
    >
      {cells.map((on, i) => (
        <i
          key={i}
          className={on ? styles.on : undefined}
        />
      ))}
    </span>
  );
};

export default ConnectButton;

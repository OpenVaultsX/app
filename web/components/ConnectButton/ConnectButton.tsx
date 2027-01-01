'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { BaseError, formatEther } from 'viem';

import { Link } from '@/i18n/routing';
import { chain } from '@/lib/config/network';
import { formatCoinAmount, formatUsd, shortAddress } from '@/lib/utils/format';
import { isMobileBrowser, metaMaskAppLink } from '@/lib/utils/mobileWallet';
import Button, { buttonClass } from '@/ui/Button/Button';

import { useConnectButton } from './useConnectButton';
import styles from './ConnectButton.module.scss';

type Props = {
  /** As a page's main button: full width, with what it opens under it (`down`) or, from a bar at the bottom of the
   *  screen, over it (`up`). */
  main?: 'down' | 'up';
};

const ConnectButton: React.FC<Props> = ({ main }) => {
  const t = useTranslations('Wallet');
  const ta = useTranslations('App');
  const vm = useConnectButton();
  const look = main ? ({ size: 'medium', fullwidth: true } as const) : ({ size: 'small' } as const);
  const rootClass = clsx(styles.root, main && styles.main, main === 'up' && styles.up);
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

  if (vm.reconnecting) {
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

  if (!vm.isConnected) {
    return (
      <div
        ref={vm.root}
        className={rootClass}
      >
        <Button
          {...look}
          loading={vm.isPending}
          aria-haspopup={vm.hasMenu ? 'menu' : undefined}
          aria-expanded={vm.hasMenu ? vm.open : undefined}
          onClick={vm.connectClicked}
        >
          {t('connect')}
        </Button>
        {vm.open && vm.wallets.length === 0 ? (
          <NoWallet />
        ) : vm.open ? (
          <ul
            className={styles.menu}
            role="menu"
          >
            {vm.wallets.map((connector) => (
              <li key={connector.uid}>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.wallet}
                  onClick={() => vm.pick(connector)}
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
        {vm.open ? null : problem(vm.connectError, vm.resetConnect)}
      </div>
    );
  }

  if (vm.wrongChain) {
    return (
      <div className={rootClass}>
        <Button
          {...look}
          theme={main ? 'primary' : 'danger'}
          loading={vm.isSwitching}
          onClick={vm.switchNetwork}
        >
          {t('switch', { network: chain.name })}
        </Button>
        {problem(vm.switchError, vm.resetSwitch)}
      </div>
    );
  }

  return (
    <div
      ref={vm.root}
      className={styles.root}
    >
      <button
        type="button"
        className={styles.account}
        aria-haspopup="menu"
        aria-expanded={vm.open}
        aria-label={t('account')}
        onClick={vm.toggle}
      >
        <Avatar address={vm.address} />
        <span className={styles.accountText}>
          <span className={styles.address}>{shortAddress(vm.address)}</span>
          {vm.usdc !== undefined ? <span className={styles.balance}>{formatUsd(vm.usdc)}</span> : null}
        </span>
        <svg
          className={styles.chevron}
          viewBox="0 0 12 12"
          aria-hidden="true"
        >
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>
      {vm.open ? (
        <div
          className={styles.sheet}
          role="menu"
        >
          <div className={styles.who}>
            <Avatar
              address={vm.address}
              large
            />
            <div>
              <strong>{shortAddress(vm.address)}</strong>
              <span>{chain.name}</span>
            </div>
          </div>
          <div className={styles.quick}>
            <button
              type="button"
              role="menuitem"
              onClick={vm.copy}
            >
              {vm.copied ? t('copied') : t('copy')}
            </button>
            {vm.explorer ? (
              <a
                role="menuitem"
                href={vm.explorer}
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
              <b>{vm.usdc !== undefined ? formatUsd(vm.usdc) : '—'}</b>
            </dd>
            <dd>
              <span>HYPE</span>
              <b>{vm.hype !== undefined ? formatCoinAmount(Number(formatEther(vm.hype)), 4) : '—'}</b>
            </dd>
          </dl>
          {vm.creationPaused ? (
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
              onClick={vm.close}
            >
              {t('createVault')}
            </Link>
          )}
          <button
            type="button"
            role="menuitem"
            className={styles.disconnect}
            onClick={vm.disconnect}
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

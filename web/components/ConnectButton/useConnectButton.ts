'use client';

import { useEffect, useRef, useState } from 'react';
import { useAccount, useConnect, useDisconnect, useSwitchChain, type Connector } from 'wagmi';

import { chain, explorerUrl } from '@/lib/config/network';
import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';

/**
 * Wallets announced by their extensions (EIP-6963), so with several installed (e.g. MetaMask and Phantom) the user
 * picks one and stays on it. The generic `window.ethereum` connector is offered only when no wallet announces
 * itself: whichever extension grabs that object first changes from one page load to the next.
 */
export function walletsToOffer<C extends Pick<Connector, 'id' | 'name'>>(connectors: readonly C[]): readonly C[] {
  const named = connectors.filter((c) => c.id !== 'injected');
  const unique = named.filter((c, i) => named.findIndex((other) => other.name === c.name) === i);
  return unique.length > 0 ? unique : connectors;
}

const DISCONNECTED = { address: undefined, chainId: undefined, isConnected: false, status: 'disconnected' } as const;

/** The wallet control: the connection, the wallet menu, the network switch and the account sheet. */
export function useConnectButton() {
  const { creationPaused } = useFactoryStatus();
  // While React hydrates, the wallet the server saw (none): wagmi may already have restored it from localStorage.
  const hydrated = useHydrated();
  const account = useAccount();
  const { address, chainId, isConnected, status } = hydrated ? account : DISCONNECTED;
  const { connect, connectors, isPending, error: connectError, reset: resetConnect } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching, error: switchError, reset: resetSwitch } = useSwitchChain();
  const wallets = walletsToOffer(connectors);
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

  const pick = (connector: Connector) => {
    setOpen(false);
    resetConnect();
    connect({ connector, chainId: chain.id });
  };
  const toggle = () => setOpen((value) => !value);

  return {
    root,
    creationPaused,
    // While wagmi restores the last session, show that instead of flashing "Connect".
    reconnecting: restoring && patient,
    isConnected,
    wrongChain: chainId !== chain.id,
    address: address ?? '',
    explorer: address ? explorerUrl('address', address) : null,
    usdc,
    hype,
    wallets,
    /** Several wallets (or none) open a menu; a single one connects at once. */
    hasMenu: wallets.length !== 1,
    open,
    copied,
    isPending,
    isSwitching,
    connectError,
    switchError,
    resetConnect,
    resetSwitch,
    pick,
    toggle,
    connectClicked: () => (wallets.length === 1 ? pick(wallets[0]) : toggle()),
    close: () => setOpen(false),
    switchNetwork: () => {
      resetSwitch();
      switchChain({ chainId: chain.id });
    },
    copy: () => {
      void navigator.clipboard?.writeText(address ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    },
    disconnect: () => {
      setOpen(false);
      disconnect();
    },
  };
}

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import {
  BaseError,
  parseEventLogs,
  parseUnits,
  TransactionNotFoundError,
  type Address,
  type Hash,
  type TransactionReceipt,
} from 'viem';
import { useAccount, useConfig } from 'wagmi';
import {
  getAccount,
  getTransaction,
  getTransactionReceipt,
  readContract,
  simulateContract,
  writeContract as sendContract,
} from 'wagmi/actions';

import { useRouter } from '@/i18n/routing';
import { chain, deployment, usdcAddress } from '@/lib/config/network';
import { erc20Abi, OpenVault, VaultFactory } from '@/lib/contracts';
import { isUserRejection } from '@/lib/contracts/rejection';
import { decodeRevert } from '@/lib/contracts/revert';
import { writeContract } from '@/lib/contracts/write';
import { keepDraft } from '@/lib/create/draftStore';
import { findMade } from '@/lib/create/findMade';
import { coreGasWei, creationGas, SMALL_BLOCK_PERPS } from '@/lib/create/formMath';
import {
  dropPending,
  keepPending,
  loadPending,
  notePending,
  settledAgents,
  type PendingCreation,
} from '@/lib/create/pendingCreation';
import {
  bigBlocksKey,
  isBigBlocksRefused,
  isBigBlocksSlow,
  isNoCoreAccount,
  readBigBlocks,
  setBigBlocks,
} from '@/lib/hooks/useBigBlocks';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useTx } from '@/lib/hooks/useTx';
import {
  claimAgentKey,
  createAgentKey,
  dropMadeKey,
  keepMadeKey,
  loadAgentAddress,
  sweepMadeKeys,
} from '@/lib/hyperliquid/agentKey';
import { toVaultParams, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import { referralKey } from '@/lib/referrals/code';
import { sameAddress } from '@/lib/utils/address';
import { shortAddress, USDC_DECIMALS } from '@/lib/utils/format';

import { needsBigBlock, planOf, type Confirmation } from './useConfirmations';

/** How long to wait for the deposit to reach the vault's Hyperliquid account; it takes a few seconds. */
const FUNDED_TIMEOUT_MS = 90_000;
const FUNDED_POLL_MS = 2_000;

/** The wallet or the network without an answer for this long: the screen says so, and waits all the same. */
const LATE_MS = 120_000;
/** A transaction the network still does not know this long after it was sent never reached it. */
const LOST_MS = 10 * 60_000;
/** How often the vault of a creation is looked for on chain. */
const LOOK_MS = 4_000;

const messageOf = (cause: unknown) =>
  cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : '';

/** Why a creation stands still. */
export type Halt =
  | { kind: 'declined' }
  | { kind: 'failed'; reason: string }
  /** The wallet answered with an error, which does not say whether it has sent the transaction. */
  | { kind: 'error'; reason: string }
  /** The wallet has not answered for long, or its answer went to a page that is gone. */
  | { kind: 'asked' }
  /** Sent, and the network has not answered. */
  | { kind: 'unsure'; hash: Hash }
  /** The network does not say whether a creation from before has made its vault. */
  | { kind: 'unchecked' };

export type Making = {
  /** The wallet it is made from, whichever the browser is on by now. */
  from: Address;
  name: string;
  /** The confirmations this creation asks for, as listed when it began. */
  steps: Confirmation[];
  /** The one it is at. */
  at: Confirmation;
  /** What it waits for: the wallet, the network, the deposit on its way to Hyperliquid, or the new vault's page. */
  waits: 'wallet' | 'network' | 'deposit' | 'page';
  halt: Halt | null;
  /** The vault, once it exists. */
  vault: Address | null;
  /** A public vault's draft batches after the creation, by their number of markets (lib/create/draftPlan). */
  batches: number[];
  /** How many markets the creation itself lists. */
  created?: number;
};

/** A creation the wallet was asked for, by this page or by one before. */
type Creation = {
  from: Address;
  pending: PendingCreation;
  /** This page asked for it and still says how it goes, so it asks for the last signature too. Any other one ends on
   *  its vault's page, which has that signature: two tabs would ask for it twice. */
  isHere: boolean;
  /** Another page asked the wallet, so the answer does not come here. */
  isUnheard?: boolean;
  /** Its transaction is waited for here. */
  isAwaited?: boolean;
  late?: ReturnType<typeof setTimeout>;
};

/**
 * Creating a vault, one wallet confirmation after another: the Terms, the USDC approval, big blocks when the market
 * list needs them, createVault, and for an API vault the activation that turns its key on, once the deposit has reached
 * Hyperliquid. What is already done is passed over, so trying again starts where it stopped. Ends on the page of the
 * vault just made.
 *
 * The wallet is not asked for a vault while the end of an earlier request is open, and what came of a request is read
 * from the chain as well: the wallet's answer or the receipt can be lost with a reload, a sleeping app or a silent RPC.
 */
export function useCreateVault({
  creationFee,
  minCoreGas,
  onCreated,
}: {
  creationFee: bigint | undefined;
  minCoreGas: bigint | undefined;
  /** A vault of this name is there. */
  onCreated: (name: string) => void;
}) {
  const t = useTranslations('CreateVault');
  const tt = useTranslations('Tx');
  const router = useRouter();
  const config = useConfig();
  const queryClient = useQueryClient();
  const { address } = useAccount();
  const tx = useTx();
  const { ensureAccepted } = useTermsAcceptance();
  const [making, setMaking] = useState<Making | null>(null);
  /** The one the screen is about, from the moment the wallet is asked for it. */
  const current = useRef<Creation | null>(null);
  /** The one whose vault is there, until its own page takes over. */
  const arrived = useRef<Creation | null>(null);
  /** The wallet whose creations are looked for on chain now and then. */
  const watched = useRef<Address | null>(null);
  const factory = deployment?.factory;

  // Only the last go at the confirmations asks the wallet for anything, and only while this screen is there.
  const here = useRef(true);
  const lastGo = useRef(0);
  const begin = () => {
    const mine = ++lastGo.current;
    return () => here.current && lastGo.current === mine;
  };
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const update = (patch: Partial<Making>) => setMaking((now) => now && { ...now, ...patch });
  const goTo = (at: Confirmation) => update({ at, waits: 'wallet', halt: null });
  /** wagmi has no reason, or an "unknown" one, for a transaction that ran out of gas. */
  const fail = (reason: string | null) =>
    update({ halt: { kind: 'failed', reason: reason && reason !== 'unknown reason' ? reason : tt('reverted') } });
  /** Nothing sent: declined (in the wallet, or the Terms) when there is no reason, failed otherwise. */
  const stop = (reason: string | null) => (reason ? fail(reason) : update({ halt: { kind: 'declined' } }));

  /** Every confirmation comes from the wallet whose balance and allowance were checked, not from the one the leader
   *  switched to meanwhile. */
  const isStillOn = (from: Address) => {
    if (sameAddress(getAccount(config).address, from)) return true;
    fail(t('making.switched', { address: shortAddress(from) }));
    return false;
  };

  /** A wallet can leave a request without any answer: its window closed, the app asleep or disconnected. */
  const whenSilent = (isOn: () => boolean) => setTimeout(() => isOn() && update({ halt: { kind: 'asked' } }), LATE_MS);

  /** Runs one transaction: the wallet first, then the network once it is sent. False as well when the leader has gone
   *  on without it. No corner status: the screen itself says all of it, and on a phone the status would cover its
   *  buttons. */
  const run = async (isOn: () => boolean, send: () => Promise<Hash>) => {
    let isSent = false;
    let late = whenSilent(isOn);
    const receipt = await tx.run(async () => {
      const hash = await send();
      isSent = true;
      clearTimeout(late);
      if (isOn()) update({ waits: 'network', halt: null });
      late = setTimeout(() => isOn() && update({ halt: { kind: 'unsure', hash } }), LATE_MS);
      return hash;
    });
    clearTimeout(late);
    if (!isOn()) return false;
    if (receipt) return true;
    // Once it is sent nobody declined it any more, whatever the reason says.
    if (isSent) fail(tx.lastError());
    else stop(tx.declined() ? null : tx.lastError());
    return false;
  };

  /**
   * A creation past a normal block's gas needs the wallet on big blocks (knowledge W9, B1). The wallet signs the
   * switch itself; the site then waits for the RPC to confirm it. Already on big blocks: nothing to sign.
   */
  const ensureBigBlocks = async (isOn: () => boolean, wallet: Address): Promise<boolean> => {
    const late = whenSilent(isOn);
    try {
      if (await readBigBlocks(config, wallet)) return isOn();
      if (!isOn()) return false;
      await setBigBlocks(config, wallet, true);
      return isOn();
    } catch (cause) {
      if (!isOn()) return false;
      const message = messageOf(cause);
      if (isNoCoreAccount(cause)) fail(t('bigBlocks.noAccount', { max: SMALL_BLOCK_PERPS }));
      else if (isBigBlocksRefused(cause)) fail(t('bigBlocks.refused', { max: SMALL_BLOCK_PERPS }));
      else if (isBigBlocksSlow(cause)) fail(t('bigBlocks.slow'));
      else if (isUserRejection(cause)) stop(null);
      else fail(t('bigBlocks.failed', { reason: message || tt('failed') }));
      return false;
    } finally {
      clearTimeout(late);
      await queryClient.invalidateQueries({ queryKey: bigBlocksKey(wallet) });
    }
  };

  /** What is known of a creation by now, here or in another tab. */
  const latest = (creation: Creation): PendingCreation => {
    const { from, pending } = creation;
    creation.pending = loadPending(from).find(({ at }) => at === pending.at) ?? pending;
    return creation.pending;
  };
  const note = (creation: Creation, patch: Partial<PendingCreation>) => {
    creation.pending = { ...latest(creation), ...patch };
    notePending(creation.from, creation.pending);
  };

  /** To the vault's own page, which has everything that is left. */
  const leave = (vault: Address) => {
    begin();
    if (arrived.current) note(arrived.current, { over: true });
    update({ waits: 'page', halt: null, vault });
    router.push(`/vault/${vault}/created`);
  };

  /** Public vault: the creation is in, the draft's steps follow on this screen. The creation itself is over: a page
   *  opened later finds the draft by its kept list (lib/create/draftStore) and the vault's own page. */
  const toDraft = (vault: Address, batches: number) => {
    begin();
    if (arrived.current) note(arrived.current, { over: true });
    update({ at: batches ? 'markets' : 'start', waits: 'wallet', halt: null, vault });
  };

  /** API vault: turns the key on. The vault refuses it until its deposit is on Hyperliquid, so that is waited for
   *  without asking the wallet; a deposit that takes too long is followed on the vault's own page. Anybody may send
   *  this one, so it goes from whichever account the wallet is on. */
  const activate = async (vault: Address) => {
    const isOn = begin();
    update({ at: 'activate', waits: 'deposit', halt: null, vault });
    const call = { address: vault, abi: OpenVault.activate, functionName: 'activate', chainId: chain.id } as const;
    const until = Date.now() + FUNDED_TIMEOUT_MS;
    for (;;) {
      const account = getAccount(config).address;
      if (!account) return leave(vault);
      const refused = await simulateContract(config, { ...call, account }).then(
        () => null,
        (cause: unknown) => ({ cause }),
      );
      if (!isOn()) return;
      if (!refused) break;
      // Somebody's deposit did it meanwhile.
      if (decodeRevert(refused.cause)?.name === 'AlreadyActivated') return leave(vault);
      if (Date.now() > until) return leave(vault);
      await new Promise((resolve) => setTimeout(resolve, FUNDED_POLL_MS));
      if (!isOn()) return;
    }
    goTo('activate');
    if (await run(isOn, () => writeContract(config, call))) leave(vault);
  };

  /** What the wallet was asked for and whose vault nobody was taken to: the one the screen is about comes last. */
  const openOnes = (from: Address): Creation[] => {
    const shown = sameAddress(current.current?.from, from) ? current.current : null;
    const others = loadPending(from).filter(({ at, vault, over }) => at !== shown?.pending.at && !(vault && over));
    if (shown) latest(shown);
    return [...others.map((pending) => ({ from, pending, isHere: false })), ...(shown ? [shown] : [])];
  };

  /** The vault is there: its key goes to it, unless the vault's own page has registered another one since. */
  const record = (creation: Creation, vault: Address) => {
    const { agent, vault: known, name, markets, batches } = latest(creation);
    // A public vault's whole list, for the batches still to list and its start (lib/hooks/useDraftSetup).
    if (!agent && markets && batches) keepDraft(creation.from, { vault, name, markets, batches });
    if (known) return;
    if (agent && !loadAgentAddress(vault)) claimAgentKey(vault, agent);
    // Until its page takes over: after a reload before the last signature the leader is taken there.
    note(creation, { vault, over: false });
  };

  /** Puts a creation from before on the screen; one that is there already keeps its list of confirmations. */
  const show = (creation: Creation) => {
    current.current = creation;
    const { name, agent } = creation.pending;
    setMaking((now) =>
      now?.name === name
        ? now
        : {
            from: creation.from,
            name,
            steps: agent ? ['create', 'activate'] : ['create'],
            at: 'create',
            waits: 'network',
            halt: null,
            vault: null,
            batches: [],
          },
    );
  };

  /** To what is left of a creation whose vault is there: the last signature, or its own page. */
  const arrive = async (creation: Creation) => {
    const { name, agent, vault } = creation.pending;
    onCreated(name);
    if (!vault || !here.current || arrived.current) return;
    arrived.current = creation;
    clearTimeout(current.current?.late);
    show(creation);
    // A public vault is a draft until its leader starts it: the batches left and the start go on here
    // (useDraftSetup, driven by the form); an API vault has its activation.
    if (agent && creation.isHere) await activate(vault);
    else if (!agent && creation.isHere && creation.pending.batches) toDraft(vault, creation.pending.batches.length);
    else leave(vault);
  };

  /** Looks on chain for the vaults of what is open, and goes to one that is there: true. Null: nobody could say. */
  const look = async (from: Address): Promise<boolean | null> => {
    if (!factory || !openOnes(from).length) return false;
    const made = await findMade(config, { factory, from, asked: loadPending(from) }).catch(() => null);
    const found = openOnes(from).filter((creation) => {
      const { at, vault = made?.get(at) } = creation.pending;
      if (vault) record(creation, vault);
      return vault !== undefined;
    });
    const last = found.at(-1);
    if (!last) return made && false;
    await arrive(last);
    return true;
  };

  /** The steps before createVault stopped, which says that nothing was created. An earlier request may have made a vault
   *  all the same, so that does not stand when nobody can tell. */
  const recheck = async (isOn: () => boolean, from: Address) => {
    if ((await look(from)) === null && isOn()) update({ halt: { kind: 'unchecked' } });
  };

  /** Looks every few seconds while anything is open and this page is there. */
  const watch = async (from: Address) => {
    if (sameAddress(watched.current, from)) return;
    watched.current = from;
    while (watched.current === from && openOnes(from).length) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
      if (!here.current || arrived.current || watched.current !== from) break;
      if ((await look(from)) !== false) continue;
      const shown = current.current;
      // After a switch to another wallet the screen is about that one's, which has a look of its own.
      if (!shown?.isUnheard || !sameAddress(shown.from, from)) continue;
      // The page that asked the wallet is another tab, or was only left: it has heard the answer.
      if (shown.pending.hash) void goOn(shown);
      else if (!loadPending(from).some(({ at }) => at === shown.pending.at)) await end(shown, () => stop(null));
    }
    if (watched.current === from) watched.current = null;
  };

  /** There will be no vault of this one. An earlier request may have made one all the same, so that nothing was created
   *  is said only after a look. */
  const end = async (creation: Creation, say: () => void) => {
    const { from, pending } = creation;
    dropPending(from, pending);
    if (pending.agent) dropMadeKey(pending.agent);
    if (current.current !== creation || arrived.current) return;
    current.current = null;
    const isMade = await look(from);
    if (isMade === null) update({ halt: { kind: 'unchecked' } });
    else if (!isMade) say();
  };

  /** What came of a transaction that was waited for: the vault, none, or no answer. */
  const finish = async (creation: Creation, receipt: TransactionReceipt | null) => {
    const reason = tx.lastError();
    const { hash } = creation.pending;
    const mined = receipt ?? (hash ? await getTransactionReceipt(config, { hash }).catch(() => null) : null);
    const [event] = mined
      ? parseEventLogs({ abi: VaultFactory.VaultCreated, logs: mined.logs, eventName: 'VaultCreated' })
      : [];
    // Mined under another hash it was sped up in the wallet, or a later creation has taken the nonce of this one after
    // the network had lost it. The key or the name on the vault says whose it is.
    if (event && mined?.transactionHash !== hash) return void (await look(creation.from));
    clearTimeout(creation.late);
    if (!mined) {
      // The vault may be there all the same.
      if (hash && current.current === creation && !arrived.current) update({ halt: { kind: 'unsure', hash } });
      return;
    }
    if (event) {
      const { vault } = event.args;
      // Of two requests for one name the list gives a vault to the earlier one, and the receipt knows better.
      loadPending(creation.from)
        .filter((other) => other.at !== creation.pending.at && sameAddress(other.vault, vault))
        .forEach((other) => notePending(creation.from, { ...other, vault: undefined }));
      record(creation, vault);
      return arrive(creation);
    }
    // Cancelled in the wallet when nothing reverted: the network took another transaction in its place.
    await end(creation, () => (mined.status === 'reverted' ? fail(reason) : stop(null)));
  };

  /** Waits for the block, and says so when that takes long. */
  const waitForBlock = (creation: Creation, hash: Hash) => {
    if (current.current !== creation || arrived.current) return;
    clearTimeout(creation.late);
    creation.late = setTimeout(
      () => current.current === creation && update({ halt: { kind: 'unsure', hash } }),
      LATE_MS,
    );
    update({ at: 'create', waits: 'network', halt: null });
  };

  /** Goes on with one from before: waits for its transaction, or for an answer the wallet gives to another page. */
  const goOn = async (creation: Creation) => {
    show(creation);
    const { hash } = creation.pending;
    creation.isUnheard = !hash;
    if (!hash) return update({ at: 'create', waits: 'wallet', halt: { kind: 'asked' } });
    waitForBlock(creation, hash);
    // One that is waited for already goes on from there once there is an answer.
    if (creation.isAwaited) return;
    creation.isAwaited = true;
    const receipt = await tx.run(async () => hash);
    creation.isAwaited = false;
    await finish(creation, receipt);
  };

  /** Whether the network has no trace of a transaction that is not new any more. */
  const isLost = async ({ hash, at, sentAt = at }: PendingCreation) =>
    hash !== undefined &&
    Date.now() - sentAt > LOST_MS &&
    (await getTransaction(config, { hash }).then(
      () => false,
      (cause) => cause instanceof TransactionNotFoundError,
    ));

  /** Goes on with what this wallet was asked for before, on the screen or on the page of its vault. False when nothing
   *  is open, so that the wallet may be asked for another one. */
  const resume = async (wallet: Address, isOn = begin()): Promise<boolean> => {
    // One creation at a time: a wallet switched to while another one's is on its way has its turn after it.
    const from = current.current && !current.current.pending.over ? current.current.from : wallet;
    // Keys made for creations whose vault has its key, or made a day ago, are not waited for any more.
    sweepMadeKeys(settledAgents(from));
    void watch(from);
    const isMade = await look(from);
    const open = openOnes(from).findLast(({ pending }) => !pending.over);
    const isGone = open !== undefined && isMade === false && (await isLost(open.pending));
    // On its way to the vault's page, or the leader has gone back to the review meanwhile.
    if (isMade || !isOn()) return true;
    if (open && isGone) {
      show(open);
      note(open, { over: true });
      if (open.pending.agent) dropMadeKey(open.pending.agent);
      fail(t('making.lost'));
    } else if (open) await goOn(open);
    else if (isMade === null) update({ halt: { kind: 'unchecked' } });
    else return false;
    return true;
  };

  // What this wallet was asked for before the page was reloaded or left.
  useEffect(() => {
    if (address && !making && !current.current) void resume(address);
  }, [address]);

  const create = async (input: CreateVaultFormValues, steps: Confirmation[]) => {
    const from = making?.from ?? address;
    if (!factory || !from || arrived.current) return;
    const isOn = begin();
    const plan = planOf(input);
    setMaking({
      from,
      name: input.name,
      steps,
      at: 'terms',
      waits: 'wallet',
      halt: null,
      vault: null,
      batches: plan?.batches.map((batch) => batch.length) ?? [],
      created: plan?.create.length,
    });
    // That vault may be there already: never a second one instead of it.
    if (await resume(from, isOn)) return;
    current.current = null;
    if (!isStillOn(from)) return;
    // The signed Terms first, before the wallet is asked for anything.
    const accepted = await ensureAccepted();
    if (!isOn()) return;
    if (!accepted) {
      stop(null);
      return recheck(isOn, from);
    }
    const seed = parseUnits(input.seedUsdc.toString(), USDC_DECIMALS);

    goTo('approve');
    const allowance = await readContract(config, {
      address: usdcAddress,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [from, factory],
    }).catch(() => 0n);
    if (!isOn()) return;
    if (allowance < seed) {
      if (!isStillOn(from)) return;
      const approved = await run(isOn, () =>
        writeContract(config, {
          address: usdcAddress,
          abi: erc20Abi,
          functionName: 'approve',
          args: [factory, seed],
          account: from,
          chainId: chain.id,
        }),
      );
      if (!approved) return recheck(isOn, from);
    }

    const bigBlock = needsBigBlock(input);
    if (bigBlock) {
      goTo('bigBlocks');
      if (!isStillOn(from)) return;
      if (!(await ensureBigBlocks(isOn, from))) return recheck(isOn, from);
    }

    goTo('create');
    // Another tab may have sent one while this one was at the steps before.
    if ((await resume(from, isOn)) || !isStillOn(from)) return;
    // API-key mode with no key given: one made here, so the new vault can trade from this browser right away.
    const isAgent = input.mode === TradingMode.Agent;
    const key = isAgent && !input.initialAgent ? createAgentKey() : null;
    // A public vault's creation lists what fits a small block; the draft's batches list the rest.
    const values = {
      ...input,
      ...(key ? { initialAgent: key.address } : {}),
      ...(plan ? { markets: plan.create } : {}),
    };
    const call = {
      address: factory,
      abi: VaultFactory.createVault,
      functionName: 'createVault',
      // The third argument is the referral code's key (zero for none): its owner becomes the vault's leader referrer.
      args: [toVaultParams(values), seed, referralKey(values.referralCode)],
      value: (creationFee ?? 0n) + coreGasWei(values.gasHype, minCoreGas),
      account: from,
      chainId: chain.id,
    } as const;
    /** The vault may be made with this page gone, so its key and what to look for are kept before the wallet opens.
     *  Nothing is when an earlier vault or another tab's request has turned up during the read. */
    const ask = async (): Promise<Creation | undefined> => {
      const before = await readContract(config, {
        address: factory,
        abi: VaultFactory.vaultCount,
        functionName: 'vaultCount',
        chainId: chain.id,
      });
      if (!isOn() || openOnes(from).some(({ pending }) => !pending.over)) return undefined;
      const agent = isAgent ? (values.initialAgent as Address) : null;
      const pending = {
        name: values.name,
        agent,
        before: Number(before),
        at: Date.now(),
        ...(plan ? { markets: [...new Set(input.markets)], batches: plan.batches } : {}),
      };
      if (key) keepMadeKey(key);
      keepPending(from, pending);
      return { from, pending, isHere: true, isAwaited: true };
    };
    let creation: Creation | undefined;
    // Of this request: `tx.lastError` is the latest one's, and two may be answered at the same moment.
    let isDeclined = false;
    const receipt = await tx.run(async () => {
      // Sent once more after the wallet had to authorize the site again, it is still the same one.
      const asked = (creation ??= await ask());
      if (!asked) throw new Error(tt('failed'));
      current.current = asked;
      void watch(from);
      asked.late = whenSilent(isOn);
      // In a big block the limit is the one the list was sized by (formMath creationGas); otherwise the usual estimate.
      const hash = await (
        bigBlock
          ? sendContract(config, { ...call, gas: creationGas(values.markets, Boolean(values.referralCode)).limit })
          : writeContract(config, call)
      )
        .catch((cause: unknown) => {
          isDeclined = isUserRejection(cause);
          throw cause;
        })
        .finally(() => clearTimeout(asked.late));
      if (arrived.current !== asked) note(asked, { hash, sentAt: Date.now(), over: false });
      waitForBlock(asked, hash);
      return hash;
    });
    const reason = tx.lastError();
    // The wallet was not asked.
    if (!creation) return (await resume(from, isOn)) ? undefined : stop(tx.declined() ? null : reason);
    creation.isAwaited = false;
    // Its vault was found on chain before the wallet answered.
    if (arrived.current === creation) return;
    if (creation.pending.hash) return finish(creation, receipt);
    if (isDeclined) return end(creation, () => stop(null));
    // The wallet may have sent it before it failed, so its vault is looked for all the same, with its key kept for it as
    // long as the creation is.
    note(creation, { over: true });
    if (current.current === creation) update({ halt: { kind: 'error', reason: reason ?? tt('failed') } });
  };

  /** Back to the review. A creation that was sent is waited for all the same, and ends on its vault's page. */
  const dismiss = () => {
    begin();
    if (current.current) current.current.isHere = false;
    setMaking(null);
  };

  /** The leader says that the wallet has no request left that this page does not know the answer to. */
  const startOver = () => {
    const unheard = current.current ? openOnes(current.current.from).filter(({ pending }) => !pending.hash) : [];
    unheard.forEach((creation) => note(creation, { over: true }));
    dismiss();
  };

  return { making, create, resume, activate, leave, dismiss, startOver };
}

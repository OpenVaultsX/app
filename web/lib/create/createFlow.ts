import {
  BaseError,
  parseEventLogs,
  parseUnits,
  TransactionNotFoundError,
  type Address,
  type Hash,
  type TransactionReceipt,
} from 'viem';
import type { Config } from 'wagmi';
import {
  getAccount,
  getTransaction,
  getTransactionReceipt,
  readContract,
  simulateContract,
  writeContract as sendContract,
} from 'wagmi/actions';

import { chain, usdcAddress } from '@/lib/config/network';
import { erc20Abi, OpenVault, VaultFactory } from '@/lib/contracts';
import { isUserRejection } from '@/lib/contracts/rejection';
import { decodeRevert } from '@/lib/contracts/revert';
import { writeContract } from '@/lib/contracts/write';
import { needsBigBlock, planOf, type Confirmation } from '@/lib/create/confirmations';
import { keepDraft } from '@/lib/create/draftStore';
import { findMade } from '@/lib/create/findMade';
import { coreGasWei, creationGas } from '@/lib/create/formMath';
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
import {
  claimAgentKey,
  createAgentKey,
  dropMadeKey,
  keepMadeKey,
  loadAgentAddress,
  sweepMadeKeys,
} from '@/lib/hyperliquid/agentKey';
import { referralKey } from '@/lib/referrals/code';
import { toVaultParams, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { shortAddress, USDC_DECIMALS } from '@/lib/utils/format';

/**
 * Creating a vault, one wallet confirmation after another: the Terms, the USDC approval, big blocks when the market
 * list needs them, createVault, and for an API vault the activation that turns its key on, once the deposit has reached
 * Hyperliquid. What is already done is passed over, so trying again starts where it stopped. Ends on the page of the
 * vault just made (a public vault first goes on with its draft on the same screen: lib/create/draftFlow).
 *
 * The wallet is not asked for a vault while the end of an earlier request is open, and what came of a request is read
 * from the chain as well: the wallet's answer or the receipt can be lost with a reload, a sleeping app or a silent RPC.
 *
 * A plain module, no React: `createFlow(deps)` holds the screen's state (`Making`, null while the review shows) and
 * moves it only through `transition`; everything it touches comes in `deps` (the chain and wallet through wagmi's
 * config, the transaction runner, the Terms gate, storage, the clock, the way to a page). The screen
 * (components/CreateVaultForm/useCreateVault) subscribes to it.
 *
 * States, as `at` × `waits` with an optional `halt`:
 *   null ─create→ terms/wallet → approve/wallet → [bigBlocks/wallet] → create/wallet ─sent→ create/network
 *   create/network ─vault→ API: activate/deposit → activate/wallet ─sent→ activate/network → page
 *                          public with batches: markets|start/wallet (the draft's steps)    otherwise: page
 *   any ─halt→ the same step with a halt (declined, failed, error, asked, unsure, unchecked); trying again moves on
 *   a creation from before: create/network (its transaction) or create/wallet with halt `asked` (unheard)
 *   any ─dismiss→ null
 */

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

/* ------------------------------------------------------------------------------------- the transitions */

/** What moves the screen's state. */
export type FlowEvent =
  /** A new creation from the review: at the Terms. */
  | { type: 'begin'; from: Address; name: string; steps: Confirmation[]; batches: number[]; created?: number }
  /** A creation from before put on the screen; one that is there already keeps its list of confirmations. */
  | { type: 'show'; from: Address; name: string; agent: boolean }
  /** On to a confirmation: the wallet is asked. */
  | { type: 'step'; at: Confirmation }
  /** The wallet has sent it: the network is waited for. */
  | { type: 'sent' }
  /** createVault's transaction is waited for. */
  | { type: 'mining' }
  /** A creation whose wallet answer goes to another page. */
  | { type: 'unheard' }
  | { type: 'halt'; halt: Halt }
  /** The API vault is there: its deposit is waited for before the activation. */
  | { type: 'deposit'; vault: Address }
  /** The public vault is there: its draft's batches (or only the start) follow here. */
  | { type: 'draft'; vault: Address; batches: number }
  /** To the vault's own page. */
  | { type: 'page'; vault: Address }
  /** Back to the review. */
  | { type: 'close' };

/** The screen's next state; the same object when the event changes nothing (no creation on the screen). */
export function transition(state: Making | null, event: FlowEvent): Making | null {
  switch (event.type) {
    case 'begin':
      return {
        from: event.from,
        name: event.name,
        steps: event.steps,
        at: 'terms',
        waits: 'wallet',
        halt: null,
        vault: null,
        batches: event.batches,
        created: event.created,
      };
    case 'show':
      return state?.name === event.name
        ? state
        : {
            from: event.from,
            name: event.name,
            steps: event.agent ? ['create', 'activate'] : ['create'],
            at: 'create',
            waits: 'network',
            halt: null,
            vault: null,
            batches: [],
          };
    case 'close':
      return null;
  }
  if (!state) return state;
  switch (event.type) {
    case 'step':
      return { ...state, at: event.at, waits: 'wallet', halt: null };
    case 'sent':
      return { ...state, waits: 'network', halt: null };
    case 'mining':
      return { ...state, at: 'create', waits: 'network', halt: null };
    case 'unheard':
      return { ...state, at: 'create', waits: 'wallet', halt: { kind: 'asked' } };
    case 'halt':
      return { ...state, halt: event.halt };
    case 'deposit':
      return { ...state, at: 'activate', waits: 'deposit', halt: null, vault: event.vault };
    case 'draft':
      return { ...state, at: event.batches ? 'markets' : 'start', waits: 'wallet', halt: null, vault: event.vault };
    case 'page':
      return { ...state, waits: 'page', halt: null, vault: event.vault };
  }
}

/* ---------------------------------------------------------------------------------------- the dependencies */

/** Sends one transaction and waits for its receipt (lib/hooks/useTx): null when it did not go through, and then
 *  `lastError` says why and `declined` whether the person declined it in the wallet. */
export type TxRunner = {
  run(send: () => Promise<Hash>): Promise<TransactionReceipt | null>;
  lastError(): string | null;
  declined(): boolean;
};

/** The words the flow puts in a halt (the screen's translations). */
export type CreateText = {
  switched(address: string): string;
  noCoreAccount(): string;
  bigBlocksRefused(): string;
  bigBlocksSlow(): string;
  bigBlocksFailed(reason: string): string;
  lost(): string;
  reverted(): string;
  failed(): string;
};

export type Clock = {
  now(): number;
  setTimeout(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout> | undefined): void;
};

/** The wall clock and the global timers, looked up at each call (a test's fake timers apply). */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};

/** What this browser keeps of creations: the requests (lib/create/pendingCreation), the keys made for them
 *  (lib/hyperliquid/agentKey) and a public vault's whole list for its draft (lib/create/draftStore). */
export type CreationStore = {
  loadPending: typeof loadPending;
  keepPending: typeof keepPending;
  notePending: typeof notePending;
  dropPending: typeof dropPending;
  settledAgents: typeof settledAgents;
  keepDraft: typeof keepDraft;
  keepMadeKey: typeof keepMadeKey;
  dropMadeKey: typeof dropMadeKey;
  sweepMadeKeys: typeof sweepMadeKeys;
  claimAgentKey: typeof claimAgentKey;
  loadAgentAddress: typeof loadAgentAddress;
};

export const browserStore: CreationStore = {
  loadPending,
  keepPending,
  notePending,
  dropPending,
  settledAgents,
  keepDraft,
  keepMadeKey,
  dropMadeKey,
  sweepMadeKeys,
  claimAgentKey,
  loadAgentAddress,
};

export type CreateFlowDeps = {
  /** wagmi's config: the chain reads and the wallet. */
  config: Config;
  /** The VaultFactory vaults are created on; none: nothing is created. */
  factory: Address | undefined;
  /** The wallet the page sees now. */
  wallet: () => Address | undefined;
  /** The factory's fees now (VaultFactory.creationFee, minCoreGas); undefined until read. */
  fees: () => { creationFee: bigint | undefined; minCoreGas: bigint | undefined };
  tx: TxRunner;
  /** The Terms gate: true once the wallet has signed them. */
  ensureAccepted: () => Promise<boolean>;
  /** Refreshes a cached read (react-query key). */
  invalidate: (queryKey: readonly unknown[]) => Promise<unknown>;
  /** To a page of the site. */
  navigate: (path: string) => void;
  /** A vault of this name is there. */
  onCreated: (name: string) => void;
  text: CreateText;
  clock?: Clock;
  store?: CreationStore;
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

/* ------------------------------------------------------------------------------------------------ the flow */

export function createFlow(deps: CreateFlowDeps) {
  const { config, factory } = deps;
  // Read at each use: the screen hands over its latest runner and words.
  const tx = () => deps.tx;
  const text = () => deps.text;
  const clock = deps.clock ?? systemClock;
  const store = deps.store ?? browserStore;
  const sleep = (ms: number) => new Promise((resolve) => clock.setTimeout(() => resolve(undefined), ms));

  let state: Making | null = null;
  const listeners = new Set<(state: Making | null) => void>();
  const dispatch = (event: FlowEvent) => {
    const next = transition(state, event);
    if (next === state) return;
    state = next;
    listeners.forEach((listener) => listener(next));
  };

  /** The one the screen is about, from the moment the wallet is asked for it. */
  let current: Creation | null = null;
  /** The one whose vault is there, until its own page takes over. */
  let arrived: Creation | null = null;
  /** The wallet whose creations are looked for on chain now and then. */
  let watched: Address | null = null;

  // Only the last go at the confirmations asks the wallet for anything, and only while the screen is there.
  let here = true;
  let lastGo = 0;
  const begin = () => {
    const mine = ++lastGo;
    return () => here && lastGo === mine;
  };

  const halt = (reason: Halt) => dispatch({ type: 'halt', halt: reason });
  const goTo = (at: Confirmation) => dispatch({ type: 'step', at });
  /** wagmi has no reason, or an "unknown" one, for a transaction that ran out of gas. */
  const fail = (reason: string | null) =>
    halt({ kind: 'failed', reason: reason && reason !== 'unknown reason' ? reason : text().reverted() });
  /** Nothing sent: declined (in the wallet, or the Terms) when there is no reason, failed otherwise. */
  const stop = (reason: string | null) => (reason ? fail(reason) : halt({ kind: 'declined' }));

  /** Every confirmation comes from the wallet whose balance and allowance were checked, not from the one the leader
   *  switched to meanwhile. */
  const isStillOn = (from: Address) => {
    if (sameAddress(getAccount(config).address, from)) return true;
    fail(text().switched(shortAddress(from)));
    return false;
  };

  /** A wallet can leave a request without any answer: its window closed, the app asleep or disconnected. */
  const whenSilent = (isOn: () => boolean) => clock.setTimeout(() => isOn() && halt({ kind: 'asked' }), LATE_MS);

  /** Runs one transaction: the wallet first, then the network once it is sent. False as well when the leader has gone
   *  on without it. No corner status: the screen itself says all of it, and on a phone the status would cover its
   *  buttons. */
  const run = async (isOn: () => boolean, send: () => Promise<Hash>) => {
    let isSent = false;
    let late = whenSilent(isOn);
    const receipt = await tx().run(async () => {
      const hash = await send();
      isSent = true;
      clock.clearTimeout(late);
      if (isOn()) dispatch({ type: 'sent' });
      late = clock.setTimeout(() => isOn() && halt({ kind: 'unsure', hash }), LATE_MS);
      return hash;
    });
    clock.clearTimeout(late);
    if (!isOn()) return false;
    if (receipt) return true;
    // Once it is sent nobody declined it any more, whatever the reason says.
    if (isSent) fail(tx().lastError());
    else stop(tx().declined() ? null : tx().lastError());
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
      if (isNoCoreAccount(cause)) fail(text().noCoreAccount());
      else if (isBigBlocksRefused(cause)) fail(text().bigBlocksRefused());
      else if (isBigBlocksSlow(cause)) fail(text().bigBlocksSlow());
      else if (isUserRejection(cause)) stop(null);
      else fail(text().bigBlocksFailed(message || text().failed()));
      return false;
    } finally {
      clock.clearTimeout(late);
      await deps.invalidate(bigBlocksKey(wallet));
    }
  };

  /** What is known of a creation by now, here or in another tab. */
  const latest = (creation: Creation): PendingCreation => {
    const { from, pending } = creation;
    creation.pending = store.loadPending(from).find(({ at }) => at === pending.at) ?? pending;
    return creation.pending;
  };
  const note = (creation: Creation, patch: Partial<PendingCreation>) => {
    creation.pending = { ...latest(creation), ...patch };
    store.notePending(creation.from, creation.pending);
  };

  /** To the vault's own page, which has everything that is left. */
  const leave = (vault: Address) => {
    begin();
    if (arrived) note(arrived, { over: true });
    dispatch({ type: 'page', vault });
    deps.navigate(`/vault/${vault}/created`);
  };

  /** Public vault: the creation is in, the draft's steps follow on this screen. The creation itself is over: a page
   *  opened later finds the draft by its kept list (lib/create/draftStore) and the vault's own page. */
  const toDraft = (vault: Address, batches: number) => {
    begin();
    if (arrived) note(arrived, { over: true });
    dispatch({ type: 'draft', vault, batches });
  };

  /** API vault: turns the key on. The vault refuses it until its deposit is on Hyperliquid, so that is waited for
   *  without asking the wallet; a deposit that takes too long is followed on the vault's own page. Anybody may send
   *  this one, so it goes from whichever account the wallet is on. */
  const activate = async (vault: Address) => {
    const isOn = begin();
    dispatch({ type: 'deposit', vault });
    const call = { address: vault, abi: OpenVault.activate, functionName: 'activate', chainId: chain.id } as const;
    const until = clock.now() + FUNDED_TIMEOUT_MS;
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
      if (clock.now() > until) return leave(vault);
      await sleep(FUNDED_POLL_MS);
      if (!isOn()) return;
    }
    goTo('activate');
    if (await run(isOn, () => writeContract(config, call))) leave(vault);
  };

  /** What the wallet was asked for and whose vault nobody was taken to: the one the screen is about comes last. */
  const openOnes = (from: Address): Creation[] => {
    const shown = sameAddress(current?.from, from) ? current : null;
    const others = store
      .loadPending(from)
      .filter(({ at, vault, over }) => at !== shown?.pending.at && !(vault && over));
    if (shown) latest(shown);
    return [...others.map((pending) => ({ from, pending, isHere: false })), ...(shown ? [shown] : [])];
  };

  /** The vault is there: its key goes to it, unless the vault's own page has registered another one since. */
  const record = (creation: Creation, vault: Address) => {
    const { agent, vault: known, name, markets, batches } = latest(creation);
    // A public vault's whole list, for the batches still to list and its start (lib/create/draftFlow).
    if (!agent && markets && batches) store.keepDraft(creation.from, { vault, name, markets, batches });
    if (known) return;
    if (agent && !store.loadAgentAddress(vault)) store.claimAgentKey(vault, agent);
    // Until its page takes over: after a reload before the last signature the leader is taken there.
    note(creation, { vault, over: false });
  };

  /** Puts a creation from before on the screen; one that is there already keeps its list of confirmations. */
  const show = (creation: Creation) => {
    current = creation;
    const { name, agent } = creation.pending;
    dispatch({ type: 'show', from: creation.from, name, agent: Boolean(agent) });
  };

  /** To what is left of a creation whose vault is there: the last signature, or its own page. */
  const arrive = async (creation: Creation) => {
    const { name, agent, vault } = creation.pending;
    deps.onCreated(name);
    if (!vault || !here || arrived) return;
    arrived = creation;
    clock.clearTimeout(current?.late);
    show(creation);
    // A public vault is a draft until its leader starts it: the batches left and the start go on here
    // (lib/create/draftFlow, driven by the form); an API vault has its activation.
    if (agent && creation.isHere) await activate(vault);
    else if (!agent && creation.isHere && creation.pending.batches) toDraft(vault, creation.pending.batches.length);
    else leave(vault);
  };

  /** Looks on chain for the vaults of what is open, and goes to one that is there: true. Null: nobody could say. */
  const look = async (from: Address): Promise<boolean | null> => {
    if (!factory || !openOnes(from).length) return false;
    const made = await findMade(config, { factory, from, asked: store.loadPending(from) }).catch(() => null);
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
    if ((await look(from)) === null && isOn()) halt({ kind: 'unchecked' });
  };

  /** Looks every few seconds while anything is open and the screen is there. */
  const watch = async (from: Address) => {
    if (sameAddress(watched, from)) return;
    watched = from;
    while (watched === from && openOnes(from).length) {
      await sleep(LOOK_MS);
      if (!here || arrived || watched !== from) break;
      if ((await look(from)) !== false) continue;
      const shown: Creation | null = current;
      // After a switch to another wallet the screen is about that one's, which has a look of its own.
      if (!shown?.isUnheard || !sameAddress(shown.from, from)) continue;
      // The page that asked the wallet is another tab, or was only left: it has heard the answer.
      if (shown.pending.hash) void goOn(shown);
      else if (!store.loadPending(from).some(({ at }) => at === shown.pending.at)) await end(shown, () => stop(null));
    }
    if (watched === from) watched = null;
  };

  /** There will be no vault of this one. An earlier request may have made one all the same, so that nothing was created
   *  is said only after a look. */
  const end = async (creation: Creation, say: () => void) => {
    const { from, pending } = creation;
    store.dropPending(from, pending);
    if (pending.agent) store.dropMadeKey(pending.agent);
    if (current !== creation || arrived) return;
    current = null;
    const isMade = await look(from);
    if (isMade === null) halt({ kind: 'unchecked' });
    else if (!isMade) say();
  };

  /** What came of a transaction that was waited for: the vault, none, or no answer. */
  const finish = async (creation: Creation, receipt: TransactionReceipt | null) => {
    const reason = tx().lastError();
    const { hash } = creation.pending;
    const mined = receipt ?? (hash ? await getTransactionReceipt(config, { hash }).catch(() => null) : null);
    const [event] = mined
      ? parseEventLogs({ abi: VaultFactory.VaultCreated, logs: mined.logs, eventName: 'VaultCreated' })
      : [];
    // Mined under another hash it was sped up in the wallet, or a later creation has taken the nonce of this one after
    // the network had lost it. The key or the name on the vault says whose it is.
    if (event && mined?.transactionHash !== hash) return void (await look(creation.from));
    clock.clearTimeout(creation.late);
    if (!mined) {
      // The vault may be there all the same.
      if (hash && current === creation && !arrived) halt({ kind: 'unsure', hash });
      return;
    }
    if (event) {
      const { vault } = event.args;
      // Of two requests for one name the list gives a vault to the earlier one, and the receipt knows better.
      store
        .loadPending(creation.from)
        .filter((other) => other.at !== creation.pending.at && sameAddress(other.vault, vault))
        .forEach((other) => store.notePending(creation.from, { ...other, vault: undefined }));
      record(creation, vault);
      return arrive(creation);
    }
    // Cancelled in the wallet when nothing reverted: the network took another transaction in its place.
    await end(creation, () => (mined.status === 'reverted' ? fail(reason) : stop(null)));
  };

  /** Waits for the block, and says so when that takes long. */
  const waitForBlock = (creation: Creation, hash: Hash) => {
    if (current !== creation || arrived) return;
    clock.clearTimeout(creation.late);
    creation.late = clock.setTimeout(() => current === creation && halt({ kind: 'unsure', hash }), LATE_MS);
    dispatch({ type: 'mining' });
  };

  /** Goes on with one from before: waits for its transaction, or for an answer the wallet gives to another page. */
  const goOn = async (creation: Creation) => {
    show(creation);
    const { hash } = creation.pending;
    creation.isUnheard = !hash;
    if (!hash) return dispatch({ type: 'unheard' });
    waitForBlock(creation, hash);
    // One that is waited for already goes on from there once there is an answer.
    if (creation.isAwaited) return;
    creation.isAwaited = true;
    const receipt = await tx().run(async () => hash);
    creation.isAwaited = false;
    await finish(creation, receipt);
  };

  /** Whether the network has no trace of a transaction that is not new any more. */
  const isLost = async ({ hash, at, sentAt = at }: PendingCreation) =>
    hash !== undefined &&
    clock.now() - sentAt > LOST_MS &&
    (await getTransaction(config, { hash }).then(
      () => false,
      (cause) => cause instanceof TransactionNotFoundError,
    ));

  /** Goes on with what this wallet was asked for before, on the screen or on the page of its vault. False when nothing
   *  is open, so that the wallet may be asked for another one. */
  const resume = async (wallet: Address, isOn = begin()): Promise<boolean> => {
    // One creation at a time: a wallet switched to while another one's is on its way has its turn after it.
    const from = current && !current.pending.over ? current.from : wallet;
    // Keys made for creations whose vault has its key, or made a day ago, are not waited for any more.
    store.sweepMadeKeys(store.settledAgents(from));
    void watch(from);
    const isMade = await look(from);
    const open = openOnes(from).findLast(({ pending }) => !pending.over);
    const isGone = open !== undefined && isMade === false && (await isLost(open.pending));
    // On its way to the vault's page, or the leader has gone back to the review meanwhile.
    if (isMade || !isOn()) return true;
    if (open && isGone) {
      show(open);
      note(open, { over: true });
      if (open.pending.agent) store.dropMadeKey(open.pending.agent);
      fail(text().lost());
    } else if (open) await goOn(open);
    else if (isMade === null) halt({ kind: 'unchecked' });
    else return false;
    return true;
  };

  const create = async (input: CreateVaultFormValues, steps: Confirmation[]) => {
    const from = state?.from ?? deps.wallet();
    if (!factory || !from || arrived) return;
    const { creationFee, minCoreGas } = deps.fees();
    const isOn = begin();
    const plan = planOf(input);
    dispatch({
      type: 'begin',
      from,
      name: input.name,
      steps,
      batches: plan?.batches.map((batch) => batch.length) ?? [],
      created: plan?.create.length,
    });
    // That vault may be there already: never a second one instead of it.
    if (await resume(from, isOn)) return;
    current = null;
    if (!isStillOn(from)) return;
    // The signed Terms first, before the wallet is asked for anything.
    const accepted = await deps.ensureAccepted();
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
    /** The vault may be made with the page gone, so its key and what to look for are kept before the wallet opens.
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
        at: clock.now(),
        ...(plan ? { markets: [...new Set(input.markets)], batches: plan.batches } : {}),
      };
      if (key) store.keepMadeKey(key);
      store.keepPending(from, pending);
      return { from, pending, isHere: true, isAwaited: true };
    };
    let creation: Creation | undefined;
    // Of this request: `tx.lastError` is the latest one's, and two may be answered at the same moment.
    let isDeclined = false;
    const receipt = await tx().run(async () => {
      // Sent once more after the wallet had to authorize the site again, it is still the same one.
      const asked = (creation ??= await ask());
      if (!asked) throw new Error(text().failed());
      current = asked;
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
        .finally(() => clock.clearTimeout(asked.late));
      if (arrived !== asked) note(asked, { hash, sentAt: clock.now(), over: false });
      waitForBlock(asked, hash);
      return hash;
    });
    const reason = tx().lastError();
    // The wallet was not asked.
    if (!creation) return (await resume(from, isOn)) ? undefined : stop(tx().declined() ? null : reason);
    const made: Creation = creation;
    made.isAwaited = false;
    // Its vault was found on chain before the wallet answered.
    if (arrived === made) return;
    if (made.pending.hash) return finish(made, receipt);
    if (isDeclined) return end(made, () => stop(null));
    // The wallet may have sent it before it failed, so its vault is looked for all the same, with its key kept for it as
    // long as the creation is.
    note(made, { over: true });
    if (current === made) halt({ kind: 'error', reason: reason ?? text().failed() });
  };

  /** Back to the review. A creation that was sent is waited for all the same, and ends on its vault's page. */
  const dismiss = () => {
    begin();
    if (current) current.isHere = false;
    dispatch({ type: 'close' });
  };

  /** The leader says that the wallet has no request left that this page does not know the answer to. */
  const startOver = () => {
    const unheard = current ? openOnes(current.from).filter(({ pending }) => !pending.hash) : [];
    unheard.forEach((creation) => note(creation, { over: true }));
    dismiss();
  };

  return {
    /** The screen's state: null while the review shows. */
    state: () => state,
    subscribe(listener: (state: Making | null) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The screen is there (again): the flow may ask the wallet. */
    attach() {
      here = true;
    },
    /** The screen is gone: nothing more is asked of the wallet. */
    detach() {
      here = false;
    },
    /** A wallet is connected: what it was asked for before the page was reloaded or left goes on. */
    connected(wallet: Address | undefined) {
      if (wallet && !state && !current) void resume(wallet);
    },
    create,
    resume,
    activate,
    leave,
    dismiss,
    startOver,
  };
}

export type CreateFlow = ReturnType<typeof createFlow>;

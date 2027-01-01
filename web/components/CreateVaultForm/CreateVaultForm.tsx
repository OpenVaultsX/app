'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatEther, type Address } from 'viem';

import { sharedConstants } from '@/lib/contracts/generated/constants';
import { firstMissing, type BlockKey } from '@/lib/create/draft';
import { coreGasWei, hypeAmount } from '@/lib/create/formMath';
import { useDraftSetup } from '@/lib/hooks/useDraftSetup';
import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { useAllMarketStats } from '@/lib/hooks/useMarketData';
import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useCodeOwner } from '@/lib/hooks/useReferrals';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { marketLabel } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import DraftsLeft from './DraftsLeft';
import MakingScreen from './MakingScreen';
import PhoneNote from './PhoneNote';
import Review from './Review';
import Settings, { type Spot } from './Settings';
import { CONFIRMATIONS } from '@/lib/create/confirmations';
import { useConfirmations } from './useConfirmations';
import { useCreateDraft } from './useCreateDraft';
import { useCreateVault } from './useCreateVault';
import { usdcAmount, useDraftText } from './useDraftText';
import { useFactoryReads } from './useFactoryReads';
import { useNextVault } from './useNextVault';
import styles from './CreateVaultForm.module.scss';

const REVIEW = '#review';
/** The platform's share of the performance fee the examples use until the factory's is read: 5%. */
const PLATFORM_SHARE_UNTIL_READ_BPS = 500;

/** The review as a step of the browser's history, so Back returns to the settings, on a phone's own button too. */
function useReviewStep() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const read = () => setOn(window.location.hash === REVIEW);
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);

  const open = () => {
    window.history.pushState({ fromSettings: true }, '', REVIEW);
    setOn(true);
  };
  const close = () => {
    // Reached by a link or a reload there is no step to go back to.
    if (window.history.state?.fromSettings) return window.history.back();
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setOn(false);
  };
  return { on, open, close };
}

/**
 * Creating a vault in two screens: the settings, all with values that work (Settings), and a check of what is locked,
 * what it costs and what the wallet will ask (Review). Then the wallet confirmations one after another (MakingScreen),
 * which end on the page of the new vault. Every bound comes from the factory's limits or the contracts' constants.
 */
const CreateVaultForm: React.FC = () => {
  const t = useTranslations('CreateVault');
  const balances = useHyperEvmBalances();
  const markets = useMarkets();
  const [picking, setPicking] = useState(false);
  // Builder dexes are read only for the table that lists them: each is a call of its own.
  const stats = useAllMarketStats(true, picking);
  const reads = useFactoryReads();
  const { limit } = reads;
  const { form, draft, set, lists, forget } = useCreateDraft({
    limit,
    limitsRead: reads.limitsRead,
    markets: markets.data,
    stats,
  });
  const text = useDraftText(draft, limit, markets.data);
  // The referral code of the link the leader arrived with starts the field once the kept draft is in; they can edit
  // or clear it (clearing lets the kept code go too, so it does not come back).
  const [storedCode, setStoredCode] = useStoredReferralCode();
  const { getValues } = form;
  useEffect(() => {
    if (storedCode && !getValues('referralCode')) set({ referralCode: storedCode });
  }, [storedCode, getValues, set]);
  const referral = useCodeOwner(draft.referralCode);
  const next = useNextVault();
  const steps = useConfirmations(draft);
  const { making, create, resume, activate, leave, dismiss, startOver } = useCreateVault({
    creationFee: reads.creationFee,
    minCoreGas: reads.minCoreGas,
    // A vault asked for before may turn up when the settings are of another one by now.
    onCreated: (name) => name === form.getValues('name').trim() && forget(),
  });
  // A public vault, once created: its draft's batches and start go on on the same screen, then its page opens.
  const drafting =
    making?.vault && (making.at === 'markets' || making.at === 'start') ? (making.vault as Address) : undefined;
  const setup = useDraftSetup(drafting, making?.from, () => drafting && leave(drafting));
  const begun = useRef<Address | null>(null);
  useEffect(() => {
    if (!drafting || begun.current === drafting) return;
    begun.current = drafting;
    void setup.run();
  }, [drafting, setup]);
  const review = useReviewStep();
  const [returning, setReturning] = useState(false);
  const [spot, setSpot] = useState<Spot | null>(null);
  // Where the review was opened from and what it sends back to, for the moment the settings show again.
  const back = useRef<{ scroll: number; to: BlockKey | null }>({ scroll: 0, to: null });

  const screen = making ? 'making' : review.on && !firstMissing(draft, limit) ? 'review' : 'settings';
  const shown = useRef(screen);
  useEffect(() => {
    if (shown.current === 'review' && screen === 'settings') {
      if (back.current.to) setSpot({ to: back.current.to });
      else window.scrollTo(0, back.current.scroll);
      back.current.to = null;
    }
    shown.current = screen;
  }, [screen]);

  if (!reads.factory) return <p>{t('notDeployed')}</p>;

  const gas = coreGasWei(draft.gasHype, reads.minCoreGas);
  const creationFee = reads.creationFee ?? 0n;
  const hype = hypeAmount(gas + creationFee);
  const price = stats.get('HYPE')?.markPx;
  // To ten cents: the price moves every few seconds, and the figure should not.
  const usd = price ? Math.round(Number(formatEther(gas + creationFee)) * price * 10) / 10 : null;
  const inHype = t('cost.hype', { amount: hype });
  const cost =
    usd === null
      ? { text: inHype, short: inHype }
      : { text: t('cost.about', { usd: formatUsdValue(usd) }), short: formatUsdValue(usd) };
  // Trying again keeps the confirmations given before on the list, next to those still to come.
  const listed = CONFIRMATIONS.filter((step) => steps.includes(step) || making?.steps.includes(step));
  const start = () => void form.handleSubmit((values) => create(values, listed))();
  const part = { draft, set, limit, text };

  return (
    <div className={styles.page}>
      {/* Kept while the review is open, so what was unfolded and typed is there on the way back. */}
      <div hidden={screen !== 'settings'}>
        <PhoneNote />
        <DraftsLeft />
        <Settings
          {...part}
          seed={next}
          lists={lists}
          picking={{
            open: picking,
            setOpen: setPicking,
            markets: markets.data ?? [],
            stats,
            allowedSpots: reads.allowedSpots,
            allowedHip3: reads.allowedHip3,
          }}
          platformShare={(reads.platformShare ?? PLATFORM_SHARE_UNTIL_READ_BPS) / Number(sharedConstants.BPS)}
          balance={balances.usdc}
          onCode={setStoredCode}
          cost={cost}
          hype={hype}
          spot={spot}
          onSpot={setSpot}
          returning={returning}
          onReview={() => {
            back.current = { scroll: window.scrollY, to: null };
            setReturning(true);
            review.open();
          }}
        />
      </div>
      {screen === 'review' ? (
        <Review
          {...part}
          seed={next}
          balances={balances}
          gas={gas}
          creationFee={creationFee}
          cost={cost}
          steps={steps}
          ready={reads.creationFee !== undefined && reads.minCoreGas !== undefined && !referral.unknown}
          onBack={review.close}
          onChange={(to) => {
            back.current.to = to;
            review.close();
          }}
          onCreate={start}
        />
      ) : null}
      {making ? (
        <MakingScreen
          making={making}
          chips={text.chips}
          seed={next}
          amounts={{ seed: usdcAmount(draft.seedUsdc), hype }}
          onRetry={() => (drafting ? void setup.run() : making.vault ? void activate(making.vault) : start())}
          onCheck={() => void resume(making.from)}
          onStartOver={startOver}
          onBack={dismiss}
          onLater={leave}
          setup={drafting ? setup : null}
          marketLabel={(asset) => marketLabel(markets.data, asset)}
        />
      ) : null}
    </div>
  );
};

export default CreateVaultForm;

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

/// @notice How the leader trades the vault's HyperCore account.
/// @dev Agent: the leader's API wallet trades through the Hyperliquid API; rules are checked after the fact.
///      Strict: every order goes through the vault contract, which checks it against the rules and sends it via
///      CoreWriter.
enum TradingMode {
    Agent,
    Strict
}

/// @notice A non-USDC spot token the vault counts in its NAV and sells pro rata on withdrawals.
/// @param token HyperCore token index.
/// @param spotIndex Spot market index of the token against USDC.
/// @param oracle Perp asset index + 1 whose oracle prices the token (the factory maps each allowed pair to the perp
///        of the same coin).
/// @param szDecimals The token's size decimals and @param weiDecimals its wei decimals, read once when it is tracked.
struct TrackedSpot {
    uint64 token;
    uint64 spotIndex;
    uint32 oracle;
    uint8 szDecimals;
    uint8 weiDecimals;
}

/// @notice Strict mode: what the vault keeps about one of its listed markets.
/// @param active Every walk reads the market: a perp from its first order that may open, a spot pair from its first
///        buy, until `prune` finds it empty.
/// @param resting Resting orders on it that may open or buy, counted by client id until `cancelOrder` releases them.
/// @param orderBlock Block of its last order that may open or buy, or of its last cancel. An action lands a few
///        seconds after its block (knowledge W5), so `prune` waits `coreCreditBlocks`, and at least PRUNE_FLOOR_BLOCKS.
struct AssetState {
    bool active;
    uint32 resting;
    uint64 orderBlock;
}

/// @notice Strict mode: when the order with a client id was placed (zero: never used). Kept for good, so an id is
///         used once; `cancelOrder` releases a counted resting order only PRUNE_FLOOR_BLOCKS blocks and
///         CANCEL_RELEASE_SECONDS after it.
struct CloidPlaced {
    uint64 blockNumber;
    uint64 timestamp;
}

/// @notice How a closing walk (`CoreOrders.closeRound`, `closeDue`, `closePerp`, `closeRest`) sizes and prices its
///         orders.
/// @param num Fraction of each position and balance to close: `num / den`.
/// @param bandBps Price band around oracle and mark (perps) or the oracle (spot) when `bands` is zero (the stop).
/// @param bands The VaultFactory whose `closeBps(asset)` bands each market (a withdrawal's closing round); zero:
///        `bandBps`.
/// @param grow Grow a slice under the exchange minimum to the minimum (or the whole position if smaller) while `need`
///        is not met; otherwise such a slice is dropped.
/// @param need USDC the walk still has to free (a withdrawal's round: the queue's shortfall). Each order's estimate (a
///        perp's notional over its leverage, a sale's notional) is taken off it; at 0 slices under the minimum are
///        dropped. The stop sets it to the maximum.
/// @param atMark Price perp closes off the mark alone (a day after a stop).
/// @param max Most orders the walk sends in this call (see also CoreOrders.MARKETS_PER_CALL).
struct CloseArgs {
    uint256 num;
    uint256 den;
    uint256 bandBps;
    address bands;
    bool grow;
    uint256 need;
    bool atMark;
    uint256 max;
}

/// @notice Strict mode: the one closing round partly sent (`CoreOrders.closeRound`). It walks the active perps, then
///         the tracked tokens, in list order; each call goes on where the last stopped. `prune` waits until it is out,
///         so each market is walked once in the round.
/// @param fraction The fraction of every position the round closes (FRACTION_ONE = all; 0: no round partly sent).
/// @param perps Perps of `_active` walked so far. @param spots Tokens of `_trackedSpots` walked so far.
/// @param need What the round still has to free (`CloseArgs.need`) when its last call stopped.
struct RoundWalk {
    uint128 fraction;
    uint32 perps;
    uint32 spots;
    uint64 need;
}

/// @notice What one call of a closing round (`CoreOrders.closeRound`) did.
/// @param notional Notional sent (6 decimals).
/// @param done Every market of the lists has been walked in the round.
struct CloseResult {
    uint256 notional;
    bool done;
}

/// @notice What one closing order did (`CoreOrders.closePerp`, `closeRest`).
/// @param notional Notional sent (6 decimals). @param freed Estimate of the USDC it frees (`CloseArgs.need`).
struct Closed {
    uint256 notional;
    uint256 freed;
}

/// @notice Which side of the asset function a call prices at (OpenVaultBase._valueAt; ARCHITECTURE.md, "One model").
///         `Mark`: A, at HyperCore's mark. `Entry`: A + G⁺, held perps at the side of mark and oracle worth more.
///         `Exit`: A − G⁻ − U, the side worth less, without the tracked token value no sale can take.
enum Side {
    Mark,
    Entry,
    Exit
}

/// @notice One walk over the vault's HyperCore account (`CoreValuation.read`), as of the block's start: every number
///         the asset function needs, and what a withdrawal's closes would sell.
/// @param core C: the account at the mark (spot USDC less debt, every dex's account value, tracked tokens at their
///        oracle, HyperCore vault equity; USDC, 6 decimals).
/// @param perpNotional Notional of every perp position on the vault's dexes (Agent mode sizes its slices on it).
/// @param unsellable U: value at the oracle of the tracked token balances no order can sell.
/// @param gapUp G⁺: what valuing held perps at the side worth more adds. @param gapDown G⁻: what the side worth less
///        takes off.
/// @param perps Strict mode, per active perp: its size (high 128 bits, size units) and the raw price its close is
///        banded from (low 128 bits), so a withdrawal sizes its slices as `CoreOrders.closeRound` does.
/// @param spots Per tracked token, its value at the oracle.
struct Reading {
    int256 core;
    uint256 perpNotional;
    uint256 unsellable;
    uint256 gapUp;
    uint256 gapDown;
    uint256[] perps;
    uint256[] spots;
}

/// @notice Parameters a leader chooses when creating a vault. Immutable, except that perp dexes, spot tokens and
///         HyperCore vaults can be added to the NAV later.
struct VaultParams {
    string name;
    string symbol;
    TradingMode mode;
    /// @dev Leader's cut of each depositor's own gain, taken when they withdraw, in basis points.
    uint16 performanceFeeBps;
    /// @dev Charged on deposits and kept in the vault, in basis points of the deposit.
    uint16 entryFeeBps;
    /// @dev The platform's close fee on a payment of queued shares: basis points of the paid shares' part of the
    ///      positions and tracked balances at the payment, at most the payout, sent to the FeeRouter.
    uint16 closeFeeBps;
    /// @dev Minimum share of the vault the leader must keep, in basis points.
    uint16 minLeaderShareBps;
    /// @dev Share-price drop within a drawdown window that lets anyone trigger the emergency stop; 10_000 turns it off.
    uint16 maxDrawdownBps;
    /// @dev Strict mode: max distance of an order's limit price from the oracle price.
    uint16 priceBandBps;
    /// @dev Strict mode: max notional of a single non-reduce-only order relative to NAV.
    uint16 maxOrderNotionalBps;
    /// @dev Agent mode: the leader's API wallet address registered on activation (0 to set later).
    address initialAgent;
    /// @dev Strict mode: the only markets the leader may trade: validator perps (asset id < 10000), spot pairs the
    ///      factory allows (10000 + spot index) and perps of HIP-3 dexes it allows. Ignored in Agent mode.
    uint32[] markets;
    /// @dev How long a depositor's shares are locked after their latest deposit (0 = never), at most MAX_LOCKUP.
    uint32 lockupSeconds;
    /// @dev Share of the NAV kept as USDC on HyperEVM so withdrawals are paid at once, in basis points.
    uint16 liquidityBufferBps;
    /// @dev Strict mode: most perp notional the vault may hold or have on its way, in basis points of its NAV (30_000
    ///      = 3x). VaultFactory.NO_EXPOSURE_CAP_BPS (50x) means no cap. Ignored in Agent mode.
    uint32 maxExposureBps;
}

/// @notice Platform parameters every vault reads from its VaultFactory when it uses them (older vaults included),
///         each within hard bounds in VaultFactory. One storage slot.
struct PlatformTunables {
    /// @dev Smallest deposit or withdrawal (USDC, 6 decimals), unless the withdrawal takes all of the holder's shares.
    uint32 minWithdrawal;
    /// @dev Hyperliquid's taker fee (bps): the round fee a queued payment pays the vault on the stayers' part of the
    ///      positions, once a closing round went out for it (OpenVaultBase._payRecord).
    uint16 takerFeeBps;
    /// @dev Longest a strict-mode trading key may be valid when the leader sets it (seconds).
    uint32 maxTraderTtl;
    /// @dev HyperEVM blocks a CoreWriter action or a USDC credit may take to show on HyperCore (see OpenVaultBase).
    uint16 coreCreditBlocks;
    /// @dev Strict mode: fee on a market order (tif Ioc), in basis points of its notional (at most the order cap). The
    ///      leader pays their share of it (their shares / supply) in their own shares (OpenVaultOps.placeOrder);
    ///      nothing leaves the vault. It replaces the builder fee, which CoreWriter orders cannot carry (knowledge W2).
    ///      Resting orders and the vault's own closes pay none.
    uint16 platformTradeFeeBps;
    /// @dev Default closing band (`VaultFactory.closeBps`): the price band, in bps, of the closing rounds' reduce-only
    ///      IOCs on a market the owner set none for. Not a fee.
    uint16 closeBps;
}

/// @notice Bounds the factory owner sets for new vaults' parameters, each within a hard cap in VaultFactory.
struct FactoryLimits {
    uint16 maxPerformanceFeeBps;
    uint16 maxEntryFeeBps;
    uint16 maxCloseFeeBps;
    uint16 maxPriceBandBps;
    /// @dev Leaders must keep at least this share of their vault (0 = no floor).
    uint16 minLeaderShareBps;
    /// @dev Smallest seed (USDC, 6 decimals) a leader puts in at creation.
    uint256 minSeed;
}

/// @notice Platform settings snapshotted into each vault at creation.
struct PlatformParams {
    address feeRouter;
    /// @dev Platform's share of the performance fee, in basis points of the fee.
    uint16 platformFeeShareBps;
    /// @dev Builder address approved on activation (0 disables it).
    address builder;
    /// @dev Max builder fee approved for the vault account, in tenths of a basis point.
    uint64 builderMaxFeeRate;
    /// @dev Platform fee on each deposit, in millionths (1 = 0.0001%), sent to the FeeRouter in USDC (0 = none).
    uint32 platformEntryFeePpm;
    /// @dev ReferralRouter that keeps each depositor's referrer and what referrers are owed.
    address referralRouter;
    /// @dev The leader's referrer at creation (0: none). The platform fees the leader pays (trading fee, own entry
    ///      fee) are shared with it until `leaderReferrerUntil`; a depositor's fees go to the depositor's own referrer.
    address leaderReferrer;
    uint64 leaderReferrerUntil;
    /// @dev Referrer's shares of the platform entry fee, of the platform's part of a performance fee and of the
    ///      trading fee, in basis points of the platform's part; taken out of it, never added.
    uint16 referralEntryShareBps;
    uint16 referralPerfShareBps;
    uint16 referralTradeShareBps;
}

/// @notice Referrers' shares of the platform's fees for new vaults, each in basis points of the platform's part and
///         at most VaultFactory.MAX_REFERRAL_SHARE_BPS (100%). The leader's own fees are never touched.
struct ReferralShares {
    /// @dev Of the creation fee (HYPE), to the leader's referrer.
    uint16 creationBps;
    /// @dev Of the platform entry fee on a deposit, to the depositor's referrer (else the leader's).
    uint16 entryBps;
    /// @dev Of the platform's part of a performance fee, to the holder's referrer (else the leader's).
    uint16 perfBps;
    /// @dev Of the platform's trading fee on a strict vault's market orders, to the leader's referrer (paid in the
    ///      leader's shares with the fee); at most VaultFactory.MAX_REFERRAL_TRADE_SHARE_BPS (50%).
    uint16 tradeBps;
}

/// @notice Which platform fee a referral share was taken from.
/// @dev Creation: the creation fee (HYPE), shared with the leader's referrer. Entry: the platform entry fee on a
///      deposit (USDC). Performance: the platform's part of a performance fee (USDC when paid by `distribute`; at a
///      withdrawal the referrer's part is paid in vault shares, see IOpenVault.ReferralSharesPaid).
enum FeeKind {
    Creation,
    Entry,
    Performance
}

/// @notice A withdrawal: shares locked in the queue and paid, in request order, at the exit price of the call that
///         pays them (ERC-7540-style; ARCHITECTURE.md). They stay in the supply and the owner's balance (`locked`)
///         and are burned as paid. No cancellation. After a stop `distribute` pays what is left as any holder's.
struct Withdrawal {
    address owner;
    uint64 requestedAt;
    /// @dev The block of the request: a payment pays the round fee only once a closing round went out in that block
    ///      or later (`lastRoundBlock >= requestedBlock`, the request's own call's round included).
    uint64 requestedBlock;
    /// @dev Shares locked for it, how many of them have been paid (and burned), and the USDC they were paid.
    uint128 shares;
    uint128 paidShares;
    uint128 paidAssets;
}

/// @notice Snapshot returned to the frontend in one call.
struct VaultState {
    address leader;
    TradingMode mode;
    bool activated;
    bool emergency;
    address agent;
    uint256 totalSupply;
    uint256 checkpointPrice;
    uint256 checkpointAt;
    /// @dev Shares locked in the withdrawal queue and not paid yet (in `totalSupply`).
    uint256 lockedShares;
    uint256 idleAssets;
    uint256 nextWithdrawalId;
    /// @dev When the emergency stop started (0: running).
    uint64 emergencyAt;
}

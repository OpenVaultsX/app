// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

/// @notice How the leader trades the vault's HyperCore account.
/// @dev Agent: the leader's API wallet trades through the Hyperliquid API (fast, rules are checked after the fact).
///      Strict: the leader sends every order through the vault contract, which checks it and forwards it via
///      CoreWriter (slow, every order is checked against the vault rules before it is sent).
enum TradingMode {
    Agent,
    Strict
}

/// @notice A non-USDC spot token the vault counts in its NAV and sells pro rata on withdrawals.
/// @param token HyperCore token index.
/// @param spotIndex Spot market index of the token against USDC.
/// @param oracle Perp asset index + 1 whose oracle prices the token. Set only for the spot markets the factory
///        allows, each mapped to the perp of the same coin.
/// @param szDecimals The token's size decimals and @param weiDecimals its wei decimals, read once when it is tracked
///        (fixed when a spot token is deployed), so a NAV read or a sale does not read the token's info again.
struct TrackedSpot {
    uint64 token;
    uint64 spotIndex;
    uint32 oracle;
    uint8 szDecimals;
    uint8 weiDecimals;
}

/// @notice Strict mode: what the vault keeps about one of its listed markets.
/// @param active The market may hold something, so every walk (mark check, closes) reads it: a perp from its first
///        order that may open, a spot pair from its first buy, until `prune` finds it empty.
/// @param resting Resting orders on it that may open or buy, counted by client id until `cancelOrder` releases them.
/// @param orderBlock Block of its last order that may open or buy, or of its last cancel: an action lands up to a few
///        seconds after its block (knowledge W5), so the market is not pruned within `coreCreditBlocks` of it, and
///        never within PRUNE_FLOOR_BLOCKS (30).
struct AssetState {
    bool active;
    uint32 resting;
    uint64 orderBlock;
}

/// @notice Strict mode: when the order with a client id was placed (zero: the id was never used). Kept for good, so
///         an id is used once; `cancelOrder` releases a counted resting order only PRUNE_FLOOR_BLOCKS blocks and
///         CANCEL_RELEASE_SECONDS after it.
struct CloidPlaced {
    uint64 blockNumber;
    uint64 timestamp;
}

/// @notice How a closing walk (`CoreOrders.closeRound`, `closeDue`) sizes and prices its orders.
/// @param num Fraction of each position and balance to close: `num / den`.
/// @param bandBps Price band around oracle and mark (perps) or the oracle (spot).
/// @param atLeastMinimum Close at least the exchange minimum of a perp instead of skipping a smaller slice.
/// @param atMark Price perp closes off the mark alone (a day after a stop).
/// @param max Most orders the walk sends in this call (it stops at the last; see also CoreOrders.MARKETS_PER_CALL).
struct CloseArgs {
    uint256 num;
    uint256 den;
    uint256 bandBps;
    bool atLeastMinimum;
    bool atMark;
    uint256 max;
}

/// @notice Strict mode: the one closing round partly sent (`CoreOrders.closeRound`): it walks the active perps, then
///         the tracked tokens, in list order, and each call goes on where the last one stopped. Only one round is
///         partly sent at a time (every `closeFor` and `processWithdrawal` goes on with it) and `prune` waits until it
///         is out, so the lists only grow meanwhile and each market is walked once in the round.
/// @param id Withdrawal id + 1 (0: no round partly sent). @param perps Perps of `_active` walked so far.
/// @param spots Tokens of `_trackedSpots` walked so far.
struct RoundWalk {
    uint128 id;
    uint32 perps;
    uint32 spots;
}

/// @notice What one call of a closing round (`CoreOrders.closeRound`) did.
/// @param notional Notional sent (6 decimals).
/// @param expected USD the orders of this call add to the account if they fill at this block's prices: a perp close's
///        realised USD at the mark, a token sale's USDC at the token's oracle (6 decimals).
/// @param positions For each market this call sent an order to, the hash of what it holds once the order fills less
///        the hash of what it holds now (a sum, wrapping): added to the hash of every position at the round's
///        baseline over every call of the round, comparable with `CoreOrders.positionsHash` at the settlement.
/// @param done Every market of the lists has been walked in the round.
/// @param sent The call sent at least one order.
/// @param sold Notional of the token sales it sent, at the tokens' oracles (the part of `expected` they add to spot
///        USDC; 6 decimals). @param perpSent It sent a perp close (which adds to a perp dex's realised USD).
struct CloseResult {
    uint256 notional;
    int256 expected;
    bytes32 positions;
    bool done;
    bool sent;
    uint256 sold;
    bool perpSent;
}

/// @notice Parameters a leader chooses when creating a vault. Immutable after creation, except that perp dexes,
///         spot tokens and HyperCore vaults can be appended to the NAV later.
struct VaultParams {
    string name;
    string symbol;
    TradingMode mode;
    /// @dev Leader's cut of each depositor's own gain, taken when they withdraw, in basis points.
    uint16 performanceFeeBps;
    /// @dev Charged on deposits and kept in the vault, in basis points of the deposit.
    uint16 entryFeeBps;
    /// @dev Charged to a withdrawer on the notional of positions closed for them, kept in the vault.
    uint16 closeFeeBps;
    /// @dev Minimum share of the vault the leader must keep, in basis points.
    uint16 minLeaderShareBps;
    /// @dev Share-price drop within a drawdown window that lets anyone trigger the emergency stop; 10_000 turns it off.
    uint16 maxDrawdownBps;
    /// @dev Worst price, relative to the oracle, accepted for the IOC orders that close positions for a withdrawal.
    uint16 closeSlippageBps;
    /// @dev Strict mode: max distance of an order's limit price from the oracle price.
    uint16 priceBandBps;
    /// @dev Strict mode: max notional of a single non-reduce-only order relative to NAV.
    uint16 maxOrderNotionalBps;
    /// @dev Agent mode: the leader's API wallet address registered on activation (0 to set later).
    address initialAgent;
    /// @dev Strict mode: the only markets the leader may trade, fixed at creation: validator-operated perps
    ///      (asset id < 10000), spot pairs the factory allows (10000 + spot index) and perps of HIP-3 dexes it allows.
    ///      No cap: walks read only the markets the vault holds. Ignored in Agent mode.
    uint32[] markets;
    /// @dev How long a depositor's shares are locked after their latest deposit (0 = never), at most MAX_LOCKUP.
    uint32 lockupSeconds;
    /// @dev Share of the NAV kept as USDC on HyperEVM so withdrawals are paid at once, in basis points.
    uint16 liquidityBufferBps;
    /// @dev Strict mode: most perp notional the vault may hold or have on its way, in basis points of its NAV (30_000
    ///      = 3x), fixed for the vault's life; the site shows it as the vault's risk level. At or above
    ///      VaultFactory.NO_EXPOSURE_CAP_BPS (50x) there is no cap. Ignored in Agent mode.
    uint32 maxExposureBps;
}

/// @notice Platform parameters every vault reads from its VaultFactory when it uses them (vaults created before a
///         change included), each within hard bounds in VaultFactory. Packed into one storage slot so one call reads
///         them all.
struct PlatformTunables {
    /// @dev Smallest withdrawal (USDC, 6 decimals), unless it takes all of the holder's shares.
    uint32 minWithdrawal;
    /// @dev Taker fee a withdrawer pays on what is closed for them (worst case held back in Strict mode).
    uint16 takerFeeBps;
    /// @dev Widest price band a withdrawal's closing round may reach as retry rounds widen it.
    uint16 closeSlippageCapBps;
    /// @dev Seconds a withdrawal's next closing round waits after the last one.
    uint32 closeRetryDelay;
    /// @dev Longest a strict-mode trading key may be valid when the leader sets it (seconds).
    uint32 maxTraderTtl;
    /// @dev HyperEVM blocks a CoreWriter action or a USDC credit may take to show on HyperCore (see OpenVaultBase).
    uint16 coreCreditBlocks;
    /// @dev Strict mode: the platform's fee rate on a market order (tif Ioc) the leader or the trading key places, in
    ///      basis points of the order's notional (at most the order cap), of which the leader pays their own share
    ///      (their shares / supply) by a burn of their shares, sent to the platform's HyperCore account in the same
    ///      call (OpenVaultOps.placeOrder, CoreOrders.platformTradeFee). A strict vault's CoreWriter orders carry no
    ///      builder code (knowledge W2), so this takes the builder fee's place; resting orders (Gtc, Alo) and the
    ///      vault's own closes for withdrawals and the stop pay none.
    uint16 platformTradeFeeBps;
}

/// @notice Bounds the factory owner sets for new vaults' parameters, each within a hard cap in VaultFactory.
struct FactoryLimits {
    uint16 maxPerformanceFeeBps;
    uint16 maxEntryFeeBps;
    uint16 maxCloseFeeBps;
    uint16 maxCloseSlippageBps;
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
    /// @dev The leader's referrer at creation (0: none), the router's binding for the leader (from the code given at
    ///      creation when the leader had none active). Fees of holders without an active referrer of their own are
    ///      shared with this address until `leaderReferrerUntil`, when that binding ran out.
    address leaderReferrer;
    uint64 leaderReferrerUntil;
    /// @dev Referrer's share of the platform entry fee on a deposit, of the platform's part of a performance fee and
    ///      of the platform's trading fee on a strict vault's orders, in basis points of that platform part; taken out
    ///      of the platform's part, never added.
    uint16 referralEntryShareBps;
    uint16 referralPerfShareBps;
    uint16 referralTradeShareBps;
}

/// @notice Referrers' shares of the platform's fees, set by the factory owner for new vaults (the creation share is
///         used by the factory itself), each in basis points of the platform's part of the fee and at most
///         VaultFactory.MAX_REFERRAL_SHARE_BPS (100%). The leader's own fees are never touched.
struct ReferralShares {
    /// @dev Of the creation fee (HYPE), to the leader's referrer.
    uint16 creationBps;
    /// @dev Of the platform entry fee on a deposit, to the depositor's referrer (else the leader's).
    uint16 entryBps;
    /// @dev Of the platform's part of a performance fee, to the holder's referrer (else the leader's).
    uint16 perfBps;
    /// @dev Of the platform's trading fee on a strict vault's market orders, to the leader's referrer (sent on
    ///      HyperCore with the fee; only while their HyperCore account exists, knowledge X3a).
    uint16 tradeBps;
}

/// @notice Strict mode: what `CoreOrders.platformTradeFee` charges on one order (see it), paid by the leader alone.
/// @param closing Whether the order only closes (a reduce-only perp order, a spot sell): it pays nothing rather than
///        revert when the leader's shares cannot cover the fee, so closing is never blocked.
/// @param to The platform's HyperCore account (the vault's `builder`). @param referrer The vault's active leader
///        referrer (0: none), paid `referrerBps` of the fee on HyperCore when their account exists.
/// @param maxNotional The most of the order's notional the fee is charged on (6 decimals): the vault's order cap
///        (`maxOrderNotionalBps` of the NAV), which every sized order is already under. A reduce-only perp order is
///        not sized (HyperCore clamps it to the position), so without this cap one order of any size could send the
///        whole vault away as its fee (audit H-1).
/// @param nav The NAV the order was sized on (USDC, 6 decimals), with this block's earlier fees already off it, and
///        `supply` the share supply: the share price the leader's shares are burnt at.
/// @param leaderShares The leader's shares: their share of the fee is `leaderShares / supply` of it.
/// @param freeShares The leader's shares a burn may take: those above the vault's minimum leader share.
struct TradeFee {
    uint32 asset;
    uint64 limitPx;
    uint64 sz;
    uint8 tif;
    bool closing;
    address to;
    address referrer;
    uint16 referrerBps;
    uint256 maxNotional;
    uint256 nav;
    uint256 supply;
    uint256 leaderShares;
    uint256 freeShares;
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

/// @notice A withdrawal. Its amount is fixed when it is made (shares burned at the live price, minus the close fee
///         and the worst-case cost of closing its share of positions when it must); it is then paid strictly in
///         request order, at once when HyperEVM holds the USDC, otherwise as soon as the USDC asked from HyperCore
///         lands. What the closes did not cost of the worst case comes back as a later withdrawal record (a refund).
struct Withdrawal {
    address owner;
    uint64 requestedAt;
    bool paid;
    /// @dev A closing round of it sent orders, or found no perp position to close: only then can it stop the vault
    ///      as overdue.
    bool tried;
    uint256 shares;
    /// @dev Share price it was made at.
    uint256 price;
    /// @dev USDC owed after the close fee.
    uint256 assets;
    /// @dev USDC owed by this and every earlier withdrawal (payments go in this order).
    uint256 cumAssets;
    /// @dev Fraction of each position the current closing round takes (0: nothing to close).
    uint128 closeNum;
    uint128 closeDen;
    /// @dev When the current closing round started, or (strict) when its last call went out (0: not started), and
    ///      its number (0: no closing). The next round waits `closeRetryDelay` after it.
    uint64 roundAt;
    uint32 round;
}

/// @notice Worst-case closing cost held back from a withdrawal (Strict mode) and what measures its actual cost, over
///         every call of its first closing round: the account's USD before the round in its two places
///         (`CoreValuation.cashParts`: the realised USD of every perp dex with HyperCore vault equity, `rawBase`, and
///         spot USDC, `spotBase`), the USD its orders add if they fill at their send blocks' prices (`expected`, of
///         which `sold` by token sales to spot USDC, the rest by perp closes), and the sum of hashes of every position
///         and token balance the orders should leave (`positions`: the baseline's, with each walked market's swapped
///         for what its order leaves). See `OpenVault.closeCost` for the states of `sentBlock` and
///         `CoreValuation.roundCost` for the measurement.
/// @param held Held back until measured (6 decimals). @param keep What a round that cannot be measured keeps.
/// @param sentAt Time of the baseline (funding is paid hourly, so the measurement must stay in its hour).
/// @param baseBlock Block of the baseline (while waiting for it: the block the round reserved the measurement).
/// @param closeSends `OpenVaultBase.closeSends` after the round's last order: other closes since spoil the window.
/// @param sent Some call of the round sent an order. @param perpSent Some call of the round sent a perp close.
struct CloseCost {
    uint128 held;
    uint64 sentBlock;
    uint64 sentAt;
    int128 rawBase;
    int128 expected;
    bytes32 positions;
    uint64 closeSends;
    uint64 baseBlock;
    uint120 keep;
    bool sent;
    uint128 spotBase;
    uint120 sold;
    bool perpSent;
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
    uint256 totalOwed;
    uint256 idleAssets;
    uint256 nextWithdrawalId;
    /// @dev When the emergency stop started (0: running).
    uint64 emergencyAt;
}

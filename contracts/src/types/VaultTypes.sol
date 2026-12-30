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

/// @notice How a closing walk (`CoreOrders.closeRound`, `closeDue`, `closePerp`, `closeRest`) sizes and prices its
///         orders.
/// @param num Fraction of each position and balance to close: `num / den`.
/// @param bandBps Price band around oracle and mark (perps) or the oracle (spot).
/// @param grow Grow a slice under the exchange minimum to it (the minimum, or the whole position if smaller): the
///        stop; a withdrawal's closes skip such a slice (the withdrawer is charged for it as if closed).
/// @param atMark Price perp closes off the mark alone (a day after a stop).
/// @param max Most orders the walk sends in this call (it stops at the last; see also CoreOrders.MARKETS_PER_CALL).
/// @param record Record each order sent as a `Slice` of the withdrawal (what its resolution reads); the stop records
///        nothing.
struct CloseArgs {
    uint256 num;
    uint256 den;
    uint256 bandBps;
    bool grow;
    bool atMark;
    uint256 max;
    bool record;
}

/// @notice One order a withdrawal's closing round sent (`OpenVaultQueue._slices`), what its resolution compares with
///         the position or balance once the orders have landed: a slice that did not fill leaves `before` as it is.
/// @param key The low 32 bits: a perp's order asset id, or a token's index with SPOT_KEY; bits 32–39 its decimals
///        (a perp's size decimals, a token's wei decimals); CLOSE_BUY_KEY for a short's close; LEADER_TOUCHED_KEY once
///        the leader ordered on the market while the round was out and unread.
/// @param before Position size (size units) or token balance (wei) as of the send block's start, unsigned.
/// @param part What the order closes or sells of it (same unit).
/// @param ref The reference price the close's band was taken from (a perp: the worse of mark and oracle for the
///        leaver; a token: its oracle; 1e8 × price): its notional is part × ref / unit. How the slice resolves (review
///        12): a strict vault's slice the leader left alone counts the position's fall since the send, up to `part`;
///        one the leader touched, and every Agent-mode slice, is read against the band: the reference at the first
///        read after landing within the leaver's band from `ref`. One storage slot.
struct Slice {
    uint64 key;
    uint64 before;
    uint64 part;
    uint64 ref;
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
/// @param done Every market of the lists has been walked in the round.
struct CloseResult {
    uint256 notional;
    bool done;
}

/// @notice Which side of the one asset function a call prices at (OpenVaultBase._valueAt). `Mark`: A, what the
///         shares are worth at HyperCore's own mark (the share price, the drawdown, order sizing, the buffer).
///         `Entry`: A + G⁺, what someone coming in pays per share (held perps at the side of mark and oracle worth
///         more). `Exit`: A − G⁻ − U, what someone leaving gets (the side worth less, and without the tracked token
///         value no sale can take).
enum Side {
    Mark,
    Entry,
    Exit
}

/// @notice What one walk over the vault's HyperCore account read (`CoreValuation.read`), as of the block's start, for
///         one call: every number the one asset function needs, and what a withdrawal's closes would sell.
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
    /// @dev Part of the fixed closing charge a withdrawer pays on their share of the positions, kept in the vault.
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
    /// @dev Smallest deposit or withdrawal (USDC, 6 decimals), unless the withdrawal takes all of the holder's shares.
    uint32 minWithdrawal;
    /// @dev Taker fee a withdrawer pays on what is closed for them (part of the fixed closing charge).
    uint16 takerFeeBps;
    /// @dev Longest a strict-mode trading key may be valid when the leader sets it (seconds).
    uint32 maxTraderTtl;
    /// @dev HyperEVM blocks a CoreWriter action or a USDC credit may take to show on HyperCore (see OpenVaultBase).
    uint16 coreCreditBlocks;
    /// @dev Strict mode: the platform's fee rate on a market order (tif Ioc) the leader or the trading key places, in
    ///      basis points of the order's notional (at most the order cap), of which the leader pays their own share
    ///      (their shares / supply) in their own shares, moved to the FeeRouter (and the leader referrer) at the
    ///      withdrawal price in the same call (OpenVaultOps.placeOrder); nothing leaves the vault. A strict vault's
    ///      CoreWriter orders carry no builder code (knowledge W2), so this takes the builder fee's place; resting
    ///      orders (Gtc, Alo) and the vault's own closes for withdrawals and the stop pay none.
    uint16 platformTradeFeeBps;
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
    /// @dev The leader's referrer at creation (0: none), the router's binding for the leader (from the code given at
    ///      creation when the leader had none active). The platform fees the leader pays (the trading fee, the
    ///      leader's own entry fee) are shared with this address until `leaderReferrerUntil`, when that binding ran
    ///      out; a depositor's fees are shared with the depositor's own referrer alone.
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

/// @notice A withdrawal. Its amount is fixed when it is made (shares burned at the exit price, less the fixed closing
///         charge on its share of the positions), its closes go out once, at the band it chose, and the next call
///         that processes it once they have landed resolves it: paid for the part that filled, the rest cancelled and
///         its shares returned. Then it is paid strictly in request order, at once when HyperEVM holds the USDC,
///         otherwise as soon as the USDC asked from HyperCore lands.
struct Withdrawal {
    address owner;
    uint64 requestedAt;
    bool paid;
    /// @dev Its closes' fills are known (or none were needed): `assets`, `shares` and the charge are final.
    bool resolved;
    /// @dev Its closing round sent an order, or there was no perp position to close: only then can it stop the vault
    ///      as overdue (a request that listed no market while positions were open cannot).
    bool tried;
    /// @dev The band of its closes and the slippage part of its charge, the withdrawer's choice.
    uint16 maxSlippageBps;
    /// @dev Block its last closes went out (0: none yet, or none needed): resolved from `coreCreditBlocks` later.
    uint64 sentBlock;
    /// @dev Shares burned (after the performance fee), what its closes are sized on; after the resolution the part
    ///      that stayed burned.
    uint256 shares;
    /// @dev Exit price it was made at.
    uint256 price;
    /// @dev USDC owed, after the closing charge; after the resolution, for the part that filled.
    uint256 assets;
    /// @dev USDC owed by this and every earlier withdrawal (payments go in this order).
    uint256 cumAssets;
    /// @dev Performance-fee shares held by the vault until the resolution: the filled part's go to the leader and the
    ///      platform, the rest back to the owner.
    uint256 feeShares;
    /// @dev Fraction of each position and balance its closes take (0: nothing to close).
    uint128 closeNum;
    uint128 closeDen;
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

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
struct TrackedSpot {
    uint64 token;
    uint64 spotIndex;
    uint32 oracle;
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
    ///      (asset id < 10000) and spot pairs the factory allows (10000 + spot index). Ignored in Agent mode.
    uint32[] markets;
    /// @dev How long a depositor's shares are locked after their latest deposit (0 = never), at most MAX_LOCKUP.
    uint32 lockupSeconds;
    /// @dev Share of the NAV kept as USDC on HyperEVM so withdrawals are paid at once, in basis points.
    uint16 liquidityBufferBps;
}

/// @notice Platform settings snapshotted into each vault at creation.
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

struct PlatformParams {
    address feeRouter;
    /// @dev Platform's share of the performance fee, in basis points of the fee.
    uint16 platformFeeShareBps;
    /// @dev Builder address approved on activation (0 disables it).
    address builder;
    /// @dev Max builder fee approved for the vault account, in tenths of a basis point.
    uint64 builderMaxFeeRate;
    /// @dev Platform fee on each deposit, in basis points, sent to the FeeRouter in USDC (0 = none).
    uint16 platformEntryFeeBps;
    /// @dev Strict mode: platform fee on each order's notional, in basis points, paid to the FeeRouter as new shares
    ///      (0 = none). Stands in for a builder fee, which CoreWriter orders cannot carry.
    uint16 platformTradeFeeBps;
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
    /// @dev When the current closing round started (0: not started) and its number (0: no closing).
    uint64 roundAt;
    uint32 round;
}

/// @notice Worst-case closing cost held back from a withdrawal (Strict mode) and what measures its actual cost: the
///         perp accounts' realised USD (`rawUsd` of every dex plus USD the contract moved to spot) before its closes,
///         the realised USD the closes add if they fill at the request block's mark, and a hash of every position the
///         closes should leave. `sentBlock` 0: not measurable, so no slippage is charged.
struct CloseCost {
    uint128 held;
    uint64 sentBlock;
    uint64 sentAt;
    int128 rawBase;
    int128 expected;
    bytes32 positions;
    uint64 closeSends;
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

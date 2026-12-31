// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PlatformParams, PlatformTunables, VaultParams, VaultState} from "../types/VaultTypes.sol";

/// @notice Events and errors of OpenVault and its modules (OpenVaultQueue, OpenVaultOps, OpenVaultStop, which share
///         them through OpenVaultBase) and of the libraries they link (CoreValuation, CoreOrders), which emit and
///         revert with them on the vault's behalf.
interface IOpenVault {
    event Activated(address indexed builder, address indexed agent);
    /// @notice `approveBuilder` sent HyperCore an approval of the platform's current builder fee: up to `maxFeeRate`
    ///         (tenths of a basis point) for `builder`.
    event BuilderApproved(address indexed builder, uint64 maxFeeRate);
    /// @notice Shares minted for a deposit (`assets` after the platform fee) at `price`.
    event Deposited(address indexed user, uint256 assets, uint256 shares, uint256 price);
    /// @notice `shares` of `user` locked in the withdrawal queue as record `id`, to be paid in request order at the
    ///         exit price of the moment of payment less the platform's close fee; `price` is the exit price now (USDC
    ///         per share, 18 decimals), an estimate of what they will get.
    event Withdrawn(uint256 indexed id, address indexed user, uint256 shares, uint256 price);
    /// @notice After a stop, `notional` (USDC) of untracked spot token `token` was offered on its book.
    event UntrackedSpotSold(address indexed caller, uint64 indexed token, uint256 notional);
    /// @notice A closing round went out: reduce-only IOCs for `fraction` (FRACTION_ONE = all) of every position and
    ///         balance, the queue's shortfall over what closing everything would free, `closedNotional` of them in
    ///         this call (a strict round over several calls: one event per call; `done` once the last went out).
    event ClosingRound(address indexed caller, uint256 fraction, uint256 closedNotional, bool done);
    event EmergencyCloseStep(address indexed caller, uint256 closedNotional, uint256 bandBps);
    event DrawdownSeen(uint256 price);
    /// @notice The USDC contract refused a payout or refund to `owner`; it waits for them in `unclaimed`.
    event PaymentHeld(address indexed owner, uint256 amount);
    /// @notice `owner` claimed `amount` of what was held for them (`claimHeld`), sent to `to`.
    event HeldClaimed(address indexed owner, address indexed to, uint256 amount);
    /// @notice `shares` of withdrawal `id` paid: `assets` USDC sent to `user` (the shares at the exit price of this
    ///         call, after the performance fee on them, the platform's close fee, `fee`, sent to the FeeRouter, and
    ///         `roundFee`, kept by the vault once a round went out for them), the rest burned; `done` once none of
    ///         the record's shares are left.
    event WithdrawalPaid(
        uint256 indexed id,
        address indexed user,
        uint256 shares,
        uint256 assets,
        uint256 fee,
        uint256 roundFee,
        bool done
    );
    event CoreFundsRequested(address indexed caller, uint64 usd);
    /// @notice `user`'s withdrawal paid the performance fee on their gain: shares moved to the leader and the platform
    ///         (`platformShares` after the referrer's part, see ReferralSharesPaid), at its exit `price`.
    event PerformanceFeeTaken(address indexed user, uint256 leaderShares, uint256 platformShares, uint256 price);
    /// @notice After a stop: `holder`'s distribution payout paid the performance fee on their gain, in USDC, to the
    ///         leader (`leaderAssets`) and the platform (`platformAssets`, after the referrer's part).
    event DistributionFeePaid(address indexed holder, uint256 leaderAssets, uint256 platformAssets);
    /// @notice `referrer`'s part of the platform's share of a fee `user` paid in shares: `shares` moved from `user` to
    ///         the referrer at share `price` (the referrer holds them as any depositor would, bought at that price).
    ///         Of a performance fee (`user` the withdrawer) or, in Strict mode, of the platform's trading fee (`user`
    ///         the leader, `referrer` the vault's leader referrer; see PlatformTradeFeePaid).
    event ReferralSharesPaid(address indexed referrer, address indexed user, uint256 shares, uint256 price);
    event Checkpoint(uint256 price);
    event AgentSet(address indexed agent);
    /// @notice Strict mode: `trader` may place and cancel orders until `expiry` (zero: revoked).
    event TraderSet(address indexed trader, uint64 expiry);
    /// @notice Strict mode: `usd` USDC moved between the main perp dex and HIP-3 dex `dex`.
    event DexUsdcMoved(uint32 indexed dex, uint64 usd, bool toDex);
    event DeployedToCore(uint256 assets);
    event CoreGasFunded(uint256 amount);
    event OrderPlaced(uint32 indexed asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint128 cloid);
    /// @notice Strict mode: the platform's trading fee of `fee` (USDC, 6 decimals: the leader's share of the rate on
    ///         `notional`, the order's notional at most the order cap) on a market order on `asset` was paid in the
    ///         leader's shares: shares worth the fee at the withdrawal price moved from the leader in the same call,
    ///         `shares` of them to the platform (`to`, the FeeRouter), the leader referrer's part to them
    ///         (ReferralSharesPaid). Nothing leaves the vault and the supply is the same: the leader paid it alone,
    ///         the other holders' share price did not move.
    event PlatformTradeFeePaid(uint32 indexed asset, uint256 notional, uint256 fee, address to, uint256 shares);
    event OrderCancelled(uint32 indexed asset, uint128 cloid);
    event MarketAdded(uint32 indexed asset);
    /// @notice Strict mode, a draft: `listMarkets` listed `added` more markets (MarketAdded for each); `total` are listed.
    event MarketsListed(uint256 added, uint256 total);
    /// @notice Strict mode: the leader started the vault (`start`), its `markets` listed markets fixed for good.
    event Started(uint256 markets);
    /// @notice Strict mode: listed market `asset` may hold something now (an order that may open it or buy it), so
    ///         every walk reads it until `MarketPruned`.
    event MarketActivated(uint32 indexed asset);
    /// @notice Strict mode: market `asset` was empty with no order on its way, so walks no longer read it.
    event MarketPruned(uint32 indexed asset);
    event PerpDexAdded(uint32 indexed dex);
    /// @notice The NAV no longer reads perp dex `dex` (empty).
    event PerpDexRemoved(uint32 indexed dex);
    event SpotTracked(uint64 indexed token, uint64 spotIndex);
    /// @notice The NAV no longer reads spot token `token` (empty).
    event SpotUntracked(uint64 indexed token);
    event CoreVaultTracked(address indexed vault);
    /// @notice The NAV no longer reads the vault's equity in HyperCore vault `vault` (empty).
    event CoreVaultUntracked(address indexed vault);
    event EmergencyTriggered(address indexed caller, uint8 reason);
    /// @notice After a stop: a distribution round sets `assets` USDC aside for the holders, shared over all shares;
    ///         each has been given `paidPerShare` (USDC per share, 18 decimals) so far.
    event DistributionRound(uint256 paidPerShare, uint256 assets);
    /// @notice After a stop: `holder`'s `shares` were paid `assets` USDC in a distribution round.
    event Distributed(address indexed holder, uint256 shares, uint256 assets);

    error NotLeader();
    error SpotMismatch(uint64 token, uint64 spotIndex);
    error AlreadyActivated();
    error NotActivated();
    error CoreAccountMissing();
    /// @notice Strict mode: the vault is a draft (`draft()`); its leader's `start` opens it to deposits and orders.
    error NotStarted();
    /// @notice Strict mode: the vault started, so its market list is fixed (`listMarkets`).
    error AlreadyStarted();
    error WrongMode();
    error EmergencyActive();
    error NotEmergency();
    error ZeroAmount();
    error BelowMinimum(uint256 minimum);
    error Slippage(uint256 received, uint256 minimum);
    error LeaderShareTooLow(uint256 minShareBps);
    /// @dev Strict mode: an opening market order's trading fee would take `sharesNeeded` of the leader's shares, but
    ///      only `sharesFree` (above the vault's minimum leader share) may go. A closing order pays nothing instead.
    error LeaderStakeTooLow(uint256 sharesNeeded, uint256 sharesFree);
    error NotReady(uint256 readyAt);
    error NothingToClose();
    /// @notice A tracked spot token's oracle cannot be read: deposits wait, since its balance counts as zero meanwhile.
    error OracleUnavailable();
    /// @notice After a stop: positions (above dust) are still open, so the first distribution round cannot start.
    error PositionsOpen();
    error SharesLocked(uint256 until);
    error VaultInsolvent();
    error UnknownWithdrawal();
    error AgentReused(address agent);
    error MarketNotAllowed(uint32 asset);
    error PriceOutOfBand(uint64 limitPx, uint256 oraclePx);
    error OrderTooLarge(uint256 notional, uint256 maxNotional);
    /// @notice An opening order would use HyperCore margin the withdrawal queue is owed: `missing` USDC of unpaid
    ///         withdrawals is not on HyperEVM yet. Any `processWithdrawal` asks HyperCore for it; it lands a block later.
    error QueueOwed(uint256 missing);
    /// @notice Strict mode: a resting order that may open a position needs a client order id of its own, by which
    ///         `cancelOrder` releases it from the exposure cap.
    error CloidRequired();
    error EmergencyConditionNotMet();
    error MarketsNotSorted();
    error TooMany();
    /// @notice Strict mode: the order would add an asset to an active set that already holds `max` (MAX_ACTIVE);
    ///         `prune` an empty one first.
    error TooManyOpen(uint256 max);
    /// @notice `prune` or an untrack found the market, dex, token or HyperCore vault still holding something, with an
    ///         order counted or on its way, or not on the list; or `prune` came while a closing round is partly sent.
    error CannotPrune();
    error ZeroAddress();
    error InvalidTraderExpiry(uint64 expiry);
    error MarkOffOracle(uint256 markPx, uint256 oraclePx);
    error TransferFailed();
    /// @notice Shares cannot move between addresses: only a deposit mints them and only a withdrawal burns them.
    error SharesNotTransferable();
    /// @notice Nobody owns the referral code passed with the deposit. Raised by the ReferralRouter the deposit passes
    ///         the code to; declared here so the vault's ABI can decode it.
    error UnknownReferralCode(bytes32 code);
}

/// @notice What other contracts call on a vault (VaultFactory, FeeRouter).
interface IOpenVaultCore is IOpenVault {
    function initialize(VaultParams calldata params, PlatformParams calldata platform, address leader, uint256 seed)
        external
        payable;

    function activate() external;
    function deposit(uint256 assets, uint256 maxPrice) external returns (uint256 shares);
    function withdraw(uint256 shares, uint256 minAssets, uint32[] calldata markets) external returns (uint256 id);
    function processWithdrawal(uint256 id, uint32[] calldata markets) external;

    function state() external view returns (VaultState memory);
    function netAssets() external view returns (int256);
}

/// @notice The spot markets strict vaults may list, kept by the VaultFactory and read once when a vault is created.
interface ISpotAllowlist {
    /// @return Perp asset index + 1 whose oracle prices spot market `spotIndex`, or 0 if it is not allowed.
    function spotOracle(uint64 spotIndex) external view returns (uint32);
    /// @return Whether strict vaults may list the perps of HIP-3 dex `dex`.
    function hip3Dex(uint32 dex) external view returns (bool);
    /// @return Block in which the owner last set or removed spot market `spotIndex` (0: never).
    function spotMarketSetAt(uint64 spotIndex) external view returns (uint64);
}

/// @notice The platform builder fee a vault approves (`approveBuilder`), kept by the VaultFactory.
interface IPlatformBuilder {
    /// @return Builder address whose fee vaults approve (0: none).
    function builder() external view returns (address);
    /// @return Max builder fee rate vaults approve, in tenths of a basis point.
    function builderMaxFeeRate() external view returns (uint64);
}

/// @notice The platform parameters every vault reads from its VaultFactory when it uses them.
interface IPlatformTunables {
    function tunables() external view returns (PlatformTunables memory);
}

/// @notice The closing band of each market, kept by the VaultFactory: the price band of a closing round's reduce-only
///         IOCs on it (the limit off the mark).
interface IClosingBands {
    /// @return Basis points; the platform's default for a market the owner has not set one for.
    function closeBps(uint32 asset) external view returns (uint16);
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault, IOpenVaultCore, ISpotAllowlist} from "./interfaces/IOpenVault.sol";
import {CoreOrders} from "./libraries/CoreOrders.sol";
import {CoreRecovery} from "./libraries/CoreRecovery.sol";
import {CoreValuation} from "./libraries/CoreValuation.sol";
import {PlatformParams, TrackedSpot, TradingMode, VaultParams, VaultState, Withdrawal} from "./types/VaultTypes.sol";

import {OpenVaultBase} from "./OpenVaultBase.sol";

/// @title OpenVault
/// @notice A pooled trading vault whose funds live on its own HyperCore account (same address as this contract).
///         Depositors hold ERC-20 shares. The leader can trade the account but has no way to withdraw it:
///         funds leave HyperCore only through this contract, pro rata to shares.
/// @dev Deployed as an EIP-1167 clone by VaultFactory. Deposits and withdrawals are priced at once at the live share
///      price (NAV read from HyperCore precompiles); a large withdrawal closes its share of every position, and each
///      is paid once the USDC is on HyperEVM. The deposit and withdrawal queue is forwarded to OpenVaultQueue, the
///      leader and trading functions to OpenVaultOps, and the stop, distribution and recovery to OpenVaultStop (all
///      shared by every vault), by DELEGATECALL; their code is there.
contract OpenVault is OpenVaultBase, IOpenVaultCore {
    using SafeERC20 for IERC20;

    /// @notice Shared OpenVaultOps the forwarded functions run in. Immutable in the implementation's code, so every
    ///         clone forwards to the same one.
    address public immutable OPS;

    /// @notice Shared OpenVaultQueue the deposit and withdrawal functions run in.
    address public immutable QUEUE;

    /// @notice Shared OpenVaultStop the stop, distribution and recovery functions run in.
    address public immutable STOP;

    constructor(address ops, address queue, address stop) {
        if (ops == address(0) || queue == address(0) || stop == address(0)) revert ZeroAddress();
        OPS = ops;
        QUEUE = queue;
        STOP = stop;
    }

    /*//////////////////////////////////////////////////////////////
                               Creation
    //////////////////////////////////////////////////////////////*/

    /// @notice Called once by the factory right after cloning. The factory has already sent `seed` USDC here.
    ///         msg.value is HYPE for the vault's HyperCore gas.
    function initialize(VaultParams calldata params, PlatformParams calldata platform, address leader_, uint256 seed)
        external
        payable
        initializer
    {
        factory = msg.sender;
        usdc = IERC20(HLConstants.usdc());
        leader = leader_;
        _vaultName = params.name;
        _vaultSymbol = params.symbol;
        mode = params.mode;
        performanceFeeBps = params.performanceFeeBps;
        entryFeeBps = params.entryFeeBps;
        closeFeeBps = params.closeFeeBps;
        minLeaderShareBps = params.minLeaderShareBps;
        maxDrawdownBps = params.maxDrawdownBps;
        closeSlippageBps = params.closeSlippageBps;
        priceBandBps = params.priceBandBps;
        maxOrderNotionalBps = params.maxOrderNotionalBps;
        lockupSeconds = params.lockupSeconds;
        liquidityBufferBps = params.liquidityBufferBps;
        // A strict vault has no API key: it keeps none, so `state().agent` reads zero.
        if (params.mode == TradingMode.Agent) agent = params.initialAgent;
        createdBlock = uint64(block.number);

        feeRouter = platform.feeRouter;
        platformFeeShareBps = platform.platformFeeShareBps;
        builder = platform.builder;
        builderMaxFeeRate = platform.builderMaxFeeRate;
        platformEntryFeeBps = platform.platformEntryFeeBps;

        if (params.mode == TradingMode.Strict) {
            for (uint256 i = 0; i < params.markets.length; i++) {
                _addMarket(params.markets[i]);
            }
        }
        _perpDexes.push(HLConstants.DEFAULT_PERP_DEX);
        _isPerpDex[HLConstants.DEFAULT_PERP_DEX] = true;

        _mint(DEAD_ADDRESS, DEAD_SHARES);
        _mint(leader_, Math.mulDiv(seed, PRICE_SCALE, INITIAL_PRICE) - DEAD_SHARES);
        _addHolder(leader_);

        checkpointPrice = INITIAL_PRICE;
        peakPrice = INITIAL_PRICE;
        checkpointAt = block.timestamp;

        // The whole seed goes to the vault's perp account: its first credit creates the HyperCore account (HyperCore
        // keeps 1 USDC for that) and the rest is margin the leader trades from the start. CoreWriter works from the
        // next block.
        CoreWriterLib.bridgeUsdcToCoreFor(address(this), seed, HLConstants.DEFAULT_PERP_DEX);
        if (msg.value > 0) _bridgeHypeForGas(msg.value);
        (pendingToCore, pendingToCoreBlock) = (seed, block.number);
        // The seed counts in flight only in this block: activation reads the account itself and waits for it (R4).
        pendingCoreBase = type(int128).min;
    }

    /*//////////////////////////////////////////////////////////////
                       Deposits and withdrawals
    //////////////////////////////////////////////////////////////*/

    /// @notice Takes `assets` USDC and mints shares at once at the live share price, minus the leader's entry fee (which stays in the vault); the platform's fee goes to the FeeRouter.
    ///         Reverts above `maxPrice` (the second argument, 18 decimals). The shares are locked for
    ///         `lockupSeconds`, and for CORE_CREDIT_BLOCKS in any case. The USDC first pays withdrawals waiting for
    ///         theirs, then goes to the perp account as margin, except `liquidityBufferBps` of the NAV kept on
    ///         HyperEVM (and all of it within CORE_CREDIT_BLOCKS of USDC leaving HyperCore). Reverts `NotReady` while
    ///         USDC sent to HyperCore in an earlier block does not show there yet, and `MarkOffOracle` while a held
    ///         market's mark is more than 1% from its oracle (strict mode); so does `withdraw`.
    function deposit(uint256, uint256) external returns (uint256) {
        _delegate(QUEUE);
    }

    /// @notice `deposit` with an EIP-2612 permit for the USDC instead of a separate approve transaction.
    function depositWithPermit(uint256, uint256, uint256, uint8, bytes32, bytes32) external returns (uint256) {
        _delegate(QUEUE);
    }

    /// @notice Burns `shares` and fixes the USDC owed at once, at the live share price. First `performanceFeeBps` of
    ///         the caller's gain above their entry price (`entryPrice`) moves to the leader and the platform as shares,
    ///         as on Hyperliquid's vaults; the rest is burned. One over the free USDC, or with the holder's other
    ///         withdrawals that closed nothing this day over UNCLOSED_WITHDRAWAL_BPS of their own position, closes its
    ///         share of every position (a strict vault its own markets; an Agent-mode vault `markets`, the perp
    ///         markets with positions) and pays `closeFeeBps` of it, kept by the vault. A strict vault also holds back
    ///         the worst case (`closeSlippageBps` + taker fee) and keeps only what the closes actually cost against
    ///         the request block's mark, when that can be measured; the rest is owed back as a later withdrawal
    ///         record (`processWithdrawal` settles it). An Agent-mode vault charges the base taker fee instead.
    ///         Reverts below `minAssets` (the second argument), while the shares are locked, or after a stop
    ///         (`distribute` pays everyone then). Paid in the same call when HyperEVM holds the USDC; otherwise the
    ///         USDC is asked from HyperCore and `processWithdrawal` (anyone, a block later) pays it, in request order.
    function withdraw(uint256, uint256, uint32[] calldata) external returns (uint256) {
        _delegate(QUEUE);
    }

    /// @notice Pays out to `to` what the USDC contract refused to send the caller earlier (see PaymentHeld).
    function claimHeld(address to) external nonReentrant {
        uint256 amount = unclaimed[msg.sender];
        if (amount == 0) revert ZeroAmount();
        unclaimed[msg.sender] = 0;
        totalUnclaimed -= amount;
        usdc.safeTransfer(to, amount);
    }

    /// @notice Records the share price for the drawdown check.
    function checkpoint() external nonReentrant {
        _sync();
    }

    /*//////////////////////////////////////////////////////////////
                      Forwarded to OpenVaultOps
    //////////////////////////////////////////////////////////////*/

    /// @notice Finishes withdrawal `id` as far as it can; anyone can call it. First settles what it held back for
    ///         closing (a refund becomes a new withdrawal record), then pays withdrawals in request order while
    ///         HyperEVM holds the USDC. If USDC is still missing it closes what free USDC can no longer cover (a strict
    ///         vault its own markets; an Agent-mode vault `markets`, the perp markets with positions) and asks
    ///         HyperCore for free USDC, which a later call pays out. Does nothing, without an error, if it is paid.
    function processWithdrawal(uint256, uint32[] calldata) external {
        _delegate(QUEUE);
    }

    /// @notice Closes withdrawal `id`'s share of the positions (a strict vault's own markets, all at once; an
    ///         Agent-mode vault's listed ones, as many per call as fit in a block) and of tracked spot and HyperCore
    ///         vault balances; anyone can call it, and the withdrawal has already paid for it. Each market is closed
    ///         once per round. When every one is done and USDC is still missing CLOSE_RETRY_DELAY later, the next call
    ///         starts a new round sized to what is missing, with the price band widened by `closeSlippageBps`.
    function closeFor(uint256, uint32[] calldata) external {
        _delegate(QUEUE);
    }

    /// @notice Finishes setup once the HyperCore account exists (from the block after creation): standard account mode,
    ///         the platform builder fee and, in Agent mode, the leader's API wallet; the leader's seed pays HyperCore's
    ///         account fee. The first deposit, order, withdrawal or stop does this by itself, so nobody has to call
    ///         it; in Agent mode the leader calls it to trade with the key before anyone deposits. Anyone can call it.
    function activate() external {
        _delegate(OPS);
    }

    /// @notice Leader moves all idle USDC from HyperEVM to the vault's perp account on HyperCore. Deposits do this by
    ///         themselves; this is for USDC the leader brought back with withdrawFromCore.
    function deployToCore() external {
        _delegate(OPS);
    }

    /// @notice Moves USDC from the vault's perp account back to HyperEVM. Leader any time; anyone in an emergency.
    function withdrawFromCore(uint64) external {
        _delegate(OPS);
    }

    /// @notice Sends HYPE to the vault's HyperCore account. Core -> EVM transfers pay gas in HYPE from that balance.
    function fundCoreGas() external payable {
        _delegate(OPS);
    }

    /// @notice Agent mode: replaces the leader's API wallet on the vault account.
    /// @dev The private key never touches the chain; the leader generates it and passes only the address. An
    ///      address can be used once: after a key is replaced HyperCore prunes its nonces, so a reused address
    ///      would let old signed actions be replayed.
    function setAgent(address) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: lets `trader` (the first argument) place and cancel orders and move USDC between perp and
    ///         spot until `expiry` (at most MAX_TRADER_TTL ahead), so the site trades without a wallet prompt per
    ///         order; HYPE sent along goes to it for gas. It can do nothing else: no withdrawal, no transfer, no setting.
    ///         The zero address revokes it. Leader only.
    function setTrader(address, uint64) external payable {
        _delegate(OPS);
    }

    /// @notice Strict mode: places a limit order (perp, or an allowed spot pair) after checking it against the vault rules.
    ///         The leader or the trading key (`setTrader`).
    // Spot orders are banded by the oracle of the perp the factory mapped to the same coin.
    function placeOrder(uint32, bool, uint64, uint64, bool, uint8, uint128) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: cancels an order by its client order id. The leader or the trading key. It also releases a
    ///         resting opening order from the exposure cap, so cancel one that has filled to free its room.
    function cancelOrder(uint32, uint128) external {
        _delegate(OPS);
    }

    /// @notice Moves USDC between the vault's perp and spot balances on HyperCore (spot orders pay from spot). The
    ///         leader or, in strict mode, the trading key.
    function moveUsdc(uint64, bool) external {
        _delegate(OPS);
    }

    /// @notice Strict mode: moves `usd` USDC (6 decimals) from the main perp dex to HIP-3 dex `dex` (`toDex`), or back.
    ///         Only a dex one of the vault's markets is on; the dex may hold at most HIP3_MAX_SHARE_BPS of the NAV
    ///         after the move. The leader or the trading key.
    function moveDexUsdc(uint32, uint64, bool) external {
        _delegate(OPS);
    }

    /// @notice Counts another perp dex (HIP-3) in the NAV. Append-only, so the NAV can only become more complete.
    /// @dev Reads the dex once, so one that does not exist reverts here instead of breaking every later NAV read.
    function addPerpDex(uint32) external {
        _delegate(OPS);
    }

    /// @notice Counts a non-USDC spot token in the NAV at the oracle of the same coin's perp.
    ///         Only pairs the factory allows. Append-only.
    /// @dev `spotIndex` must be the token's own market against USDC: pricing a token by another pair's price would
    ///      let a worthless token count as BTC.
    function trackSpot(uint64, uint64) external {
        _delegate(OPS);
    }

    /// @notice Counts the vault's equity in a HyperCore vault (e.g. HLP) in the NAV. Append-only.
    function trackCoreVault(address) external {
        _delegate(OPS);
    }

    /// @notice Turns on the emergency stop and, in the same transaction, cancels the resting orders given
    ///         (`cancelAssets[i]`, `cancelOids[i]`, HyperCore order ids from the Hyperliquid API) and sends reduce-only
    ///         IOC closes for all of every position: a strict vault's own markets, an Agent-mode vault's `markets`
    ///         (sorted), tracked spot and HyperCore vault balances, within EMERGENCY_BAND_START_BPS of oracle and
    ///         mark. The leader can always call it. Anyone can call it when withdrawal `overdueId` tried to close,
    ///         has waited longer than WITHDRAWAL_GRACE and free USDC cannot pay it, or when the share price stays more
    ///         than `maxDrawdownBps` below the last checkpoint (or twice that below the highest checkpoint): each call
    ///         records a sighting, and once sightings no more than PRICE_CONFIRM_DELAY / 4 apart span
    ///         PRICE_CONFIRM_DELAY the call stops the vault. A `maxDrawdownBps` of 100% turns the drawdown case off.
    ///         `recover` stops it too (Agent mode). After a stop nobody withdraws one by one: `distribute` pays every
    ///         holder the same amount per share, in rounds.
    function triggerEmergency(uint256, uint32[] calldata, uint32[] calldata, uint64[] calldata) external {
        _delegate(STOP);
    }

    /// @notice After a stop anyone closes what is left of every position (as `triggerEmergency` does; listed markets
    ///         sorted, a strict vault's own), at most once per EMERGENCY_STEP_DELAY per market, at no worse than a
    ///         band around the oracle and mark that starts at EMERGENCY_BAND_START_BPS and widens by
    ///         EMERGENCY_BAND_PER_HOUR_BPS an hour up to EMERGENCY_PRICE_BAND_BPS. The contract sizes and prices the
    ///         orders, so nobody can sell the vault's positions into their own order at a discount.
    function emergencyClose(uint32[] calldata) external {
        _delegate(STOP);
    }

    /// @notice After a stop anyone pays the holders, in rounds. Withdrawals requested before the stop are paid first at
    ///         their fixed amounts (the first unpaid one takes what there is). Once the last round has reached every
    ///         holder, a call asks HyperCore for its free USDC and starts a new round with the USDC on HyperEVM nobody
    ///         is owed, shared over all shares (`paidPerShare`); the first round waits until nothing above dust
    ///         (10 USD) is left to close, later ones need at least 10 USDC. Each call pays up to `maxHolders` holders
    ///         their part of every round so far, less the performance fee on their own gain (paid to the leader and
    ///         the platform). Shares are not burned. USDC asked for lands a block later, so call again after a call
    ///         that paid nothing.
    function distribute(uint256) external returns (uint256) {
        _delegate(STOP);
    }

    /// @notice After a stop, anyone sells a quarter of an untracked spot token (one the NAV values at zero) on its
    ///         book, at most once per EMERGENCY_STEP_DELAY per token, within the emergency price band under the spot
    ///         price, or under the highest spot price seen for it if that is higher, so a book pushed down for a
    ///         moment cannot buy it cheap. Whatever it fetches is a gain for the depositors. It also sells a tracked
    ///         token whose perp oracle cannot be read (the NAV counts it at zero and the closes, which price it by that
    ///         oracle, cannot sell it), stopped or not, and any tracked token a day after the stop.
    function sellUntrackedSpot(uint64 token, uint64 spotIndex) external nonReentrant {
        if (CoreValuation.spotToken(spotIndex) != token) revert SpotMismatch(token, spotIndex);
        if (_isTrackedSpot[token]) {
            if (!_oracleLost(token) && (!emergency || block.timestamp < emergencyAt + 1 days)) {
                revert SpotMismatch(token, spotIndex);
            }
        } else if (!emergency) {
            revert NotEmergency();
        }
        uint32 asset = SPOT_ASSET_OFFSET + uint32(spotIndex);
        uint64 last = emergencyClosedAt[asset];
        if (last != 0 && block.timestamp < last + EMERGENCY_STEP_DELAY) revert NotReady(last + EMERGENCY_STEP_DELAY);
        emergencyClosedAt[asset] = uint64(block.timestamp);
        uint256 sold =
            CoreOrders.sellUntrackedSpot(untrackedPeakPx, token, spotIndex, UNTRACKED_STEP_BPS, BPS, _emergencyBand());
        if (sold == 0) revert NothingToClose();
        emit UntrackedSpotSold(msg.sender, token, sold);
    }

    /// @dev Whether tracked token `token`'s perp oracle cannot be read now.
    function _oracleLost(uint64 token) private view returns (bool) {
        for (uint256 i = 0; i < _trackedSpots.length; i++) {
            if (_trackedSpots[i].token == token) return CoreValuation.tryOracleE8(_trackedSpots[i].oracle - 1) == 0;
        }
        return false;
    }

    /// @notice During an emergency anyone can send the API key revocation again (if HyperCore dropped the first), to a
    ///         fresh address each time.
    function revokeAgent() external {
        _delegate(STOP);
    }

    /// @notice During an emergency anyone can cancel resting orders by their HyperCore order id.
    function emergencyCancel(uint32 asset, uint64 orderId) external {
        if (!emergency) revert NotEmergency();
        CoreWriterLib.cancelOrderByOrderId(asset, orderId);
    }

    /// @notice Anyone can bring money an API key moved within the vault's HyperCore account (an untracked Hyperliquid
    ///         vault, a HIP-3 dex, staking, a sub-account, lending, another account mode) back where the NAV counts
    ///         it and withdrawals can reach it. See CoreRecovery for `kind` and `args`. In
    ///         Agent mode, money found where only the API key can put it stops the vault.
    function recover(uint8, bytes calldata) external {
        _delegate(STOP);
    }

    /*//////////////////////////////////////////////////////////////
                                Views
    //////////////////////////////////////////////////////////////*/

    /// @notice Live net assets in USDC units: HyperEVM USDC not owed to anyone plus the HyperCore account value.
    /// @dev Reverts if any precompile read fails: an unreadable balance is never counted as zero.
    function netAssets() external view returns (int256) {
        return _netAssets();
    }

    /// @notice Live share price, USDC per share with 18 decimals. A holder's withdrawal pays the performance fee on
    ///         their own gain from it (`entryPrice`).
    function sharePrice() external view returns (uint256) {
        return _livePrice();
    }

    /// @notice Everyone who ever held shares: what `distribute` goes through after a stop (`distributeCursor` of them
    ///         done).
    function holderCount() external view returns (uint256) {
        return _holders.length;
    }

    /// @notice Withdrawal `id` as a struct (the `withdrawals` getter returns its fields one by one).
    function withdrawal(uint256 id) external view returns (Withdrawal memory) {
        return withdrawals[id];
    }

    /// @notice Strict-mode markets and what the NAV counts: perp dexes, spot tokens and HyperCore vaults.
    function lists() external view returns (uint32[] memory, uint32[] memory, TrackedSpot[] memory, address[] memory) {
        return (_markets, _perpDexes, _trackedSpots, _coreVaults);
    }

    function state() external view returns (VaultState memory) {
        return VaultState({
            leader: leader,
            mode: mode,
            activated: activated,
            emergency: emergency,
            agent: agent,
            totalSupply: totalSupply(),
            checkpointPrice: checkpointPrice,
            checkpointAt: checkpointAt,
            totalOwed: totalOwed,
            idleAssets: idleAssets(),
            nextWithdrawalId: nextWithdrawalId,
            emergencyAt: emergencyAt
        });
    }

    /*//////////////////////////////////////////////////////////////
                               Internal
    //////////////////////////////////////////////////////////////*/

    /// @dev Runs the same calldata in `module` (OpenVaultOps or OpenVaultQueue) on this vault's storage and returns
    ///      or reverts with its result.
    function _delegate(address module) private {
        address ops = module;
        assembly ("memory-safe") {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), ops, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }

    receive() external payable {}
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Test} from "forge-std/Test.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";

import {FeeRouter} from "../../src/FeeRouter.sol";
import {OpenVault} from "../../src/OpenVault.sol";
import {OpenVaultHolders} from "../../src/OpenVaultHolders.sol";
import {OpenVaultOps} from "../../src/OpenVaultOps.sol";
import {OpenVaultQueue} from "../../src/OpenVaultQueue.sol";
import {OpenVaultStop} from "../../src/OpenVaultStop.sol";
import {ReferralRouter} from "../../src/ReferralRouter.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {PRICE_SCALE, SPOT_ASSET_OFFSET} from "../../src/types/Constants.sol";
import {
    AssetState,
    PlatformTunables,
    ReferralShares,
    TrackedSpot,
    TradingMode,
    VaultParams,
    Withdrawal
} from "../../src/types/VaultTypes.sol";
import {HlAccountHyperCore, HlSummaryPrecompile, HlWithdrawablePrecompile} from "../mocks/HlAccountSim.sol";
import {LateCoreWriter} from "../mocks/LateCoreWriter.sol";
import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";

/// @notice Offline HyperCore simulation (no RPC) with USDC and the CoreDepositWallet replaced by mocks.
abstract contract VaultTestBase is Test {
    event RawAction(address indexed user, bytes data);

    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    uint32 internal constant HYPE_PERP = 150;
    /// @dev HYPE perp has szDecimals = 2: the oracle reports 4 decimals, so 250_000 = 25 USD.
    uint64 internal constant HYPE_ORACLE_RAW = 250_000;
    /// @dev HYPE/USDC in the simulator: spot index 107, token 150 (8 wei decimals, szDecimals 2), order asset id
    ///      SPOT_ASSET_OFFSET + 107.
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = uint32(SPOT_ASSET_OFFSET + HYPE_SPOT);
    uint256 internal constant CREATION_FEE = 10e18;
    uint256 internal constant SEED = 1000e6;
    uint16 internal constant PLATFORM_FEE_SHARE_BPS = 2000;
    uint16 internal constant REFERRAL_CREATION_SHARE_BPS = 2500;
    uint16 internal constant REFERRAL_ENTRY_SHARE_BPS = 2500;
    uint16 internal constant REFERRAL_PERF_SHARE_BPS = 2500;
    uint16 internal constant REFERRAL_TRADE_SHARE_BPS = 2500;
    /// @dev The router's terms in these tests: a binding lasts a year; the referee's discount is off unless a test
    ///      turns it on (`setReferralTerms`), so fee splits can be checked on a referred deposit.
    uint32 internal constant REFERRAL_DURATION = 365 days;
    uint32 internal constant REFEREE_DISCOUNT = 0;
    uint64 internal constant BUILDER_MAX_FEE = 50;
    /// @dev The band the tests' withdrawals choose for their closes (`withdraw`'s `maxSlippageBps`): 2%, the closing
    ///      band the vaults used before it became the withdrawer's choice.
    /// @dev The closing band the tests set for every market (`VaultFactory.setTunables`).
    uint16 internal constant CLOSE_BPS = 200;

    HyperCore internal hyperCore;
    IERC20 internal usdc;
    FeeRouter internal feeRouter;
    ReferralRouter internal referralRouter;
    VaultFactory internal factory;

    address internal owner = makeAddr("owner");
    address internal builder = makeAddr("builder");
    address internal leader = makeAddr("leader");
    address internal agent = makeAddr("agent");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal keeper = makeAddr("keeper");

    function setUp() public virtual {
        hyperCore = CoreSimulatorLib.init();
        hyperCore.setUseRealL1Read(false);
        // HyperCore's account value (balance plus the whole unrealised PnL, knowledge M2) and withdrawable, served by
        // the repo's own mock (test/mocks/HlAccountSim.sol): the stock simulator divides the unrealised PnL by the
        // leverage, so its account value and withdrawable understate every price move by the leverage.
        vm.etch(address(hyperCore), address(new HlAccountHyperCore()).code);
        vm.etch(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, type(HlWithdrawablePrecompile).runtimeCode);
        vm.etch(HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS, type(HlSummaryPrecompile).runtimeCode);
        // Vault transfers run late, as on mainnet (issue #5).
        vm.etch(0x3333333333333333333333333333333333333333, type(LateCoreWriter).runtimeCode);

        vm.etch(HLConstants.USDC_EVM_CONTRACT, address(new MockUSDC()).code);
        vm.etch(HLConstants.CORE_DEPOSIT_WALLET, address(new MockCoreDepositWallet()).code);
        usdc = IERC20(HLConstants.USDC_EVM_CONTRACT);

        uint64[] memory noSpots = new uint64[](0);
        hyperCore.registerTokenInfo(
            HLConstants.USDC_TOKEN_INDEX,
            PrecompileLib.TokenInfo({
                name: "USDC",
                spots: noSpots,
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: HLConstants.USDC_EVM_CONTRACT,
                szDecimals: 8,
                weiDecimals: 8,
                evmExtraWeiDecimals: -2
            })
        );

        feeRouter = new FeeRouter(owner);
        referralRouter = new ReferralRouter(owner, REFERRAL_DURATION, REFEREE_DISCOUNT);
        factory = new VaultFactory(
            address(
                new OpenVault(
                    address(new OpenVaultOps()),
                    address(new OpenVaultQueue()),
                    address(new OpenVaultStop()),
                    address(new OpenVaultHolders())
                )
            ),
            owner,
            payable(address(feeRouter)),
            CREATION_FEE,
            0,
            PLATFORM_FEE_SHARE_BPS,
            0,
            builder,
            BUILDER_MAX_FEE,
            address(referralRouter),
            _referralShares(),
            0
        );
        vm.prank(owner);
        referralRouter.setFactory(address(factory), true);
        // The tests' closing band: every market at CLOSE_BPS (the factory's default is 30, `tunables.closeBps`).
        PlatformTunables memory t = factory.tunables();
        t.closeBps = CLOSE_BPS;
        vm.prank(owner);
        factory.setTunables(t);

        _fund(leader, 100_000e6);
        _fund(alice, 100_000e6);
        _fund(bob, 100_000e6);
        vm.deal(leader, 100e18);
    }

    function _referralShares() internal pure returns (ReferralShares memory) {
        return ReferralShares({
            creationBps: REFERRAL_CREATION_SHARE_BPS,
            entryBps: REFERRAL_ENTRY_SHARE_BPS,
            perfBps: REFERRAL_PERF_SHARE_BPS,
            tradeBps: REFERRAL_TRADE_SHARE_BPS
        });
    }

    function _fund(address user, uint256 amount) internal {
        deal(address(usdc), user, amount);
        vm.prank(user);
        usdc.approve(address(factory), type(uint256).max);
    }

    function _params(TradingMode mode) internal pure returns (VaultParams memory params) {
        uint32[] memory markets = new uint32[](1);
        markets[0] = HYPE_PERP;
        params = VaultParams({
            name: "Alpha Vault",
            symbol: "hvALPHA",
            mode: mode,
            performanceFeeBps: 2000,
            entryFeeBps: 0,
            closeFeeBps: 10,
            minLeaderShareBps: 0,
            maxDrawdownBps: 2000,
            priceBandBps: 100,
            maxOrderNotionalBps: 5000,
            initialAgent: mode == TradingMode.Agent ? address(0xA9E17) : address(0),
            markets: markets,
            lockupSeconds: 0,
            liquidityBufferBps: 0,
            maxExposureBps: 30_000
        });
    }

    /// @dev The platform's HyperCore credit window (blocks), read from the factory as the vaults read it.
    function _creditBlocks() internal view returns (uint256) {
        return factory.tunables().coreCreditBlocks;
    }

    /// @dev Blocks a market waits after its last opening order or cancel before `prune`: the platform's window, never
    ///      shorter than the vaults' PRUNE_FLOOR_BLOCKS (30).
    function _pruneBlocks() internal view returns (uint256) {
        return Math.max(_creditBlocks(), 30);
    }

    /// @dev Creates, activates and waits out the creation transfer so the vault is ready to price.
    function _createVault(VaultParams memory params) internal returns (OpenVault vault) {
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED)));
        // The vault's HyperCore account exists from the next block.
        _nextBlocks(1);
        _start(vault);
        _approveVault(vault, alice);
        _approveVault(vault, bob);
        _approveVault(vault, leader);
        _nextBlocks(2);
    }

    /// @dev Activates `vault`: a strict one is a draft until its leader's `start`, an Agent-mode one by anyone.
    function _start(OpenVault vault) internal {
        if (vault.mode() == TradingMode.Agent) return vault.activate();
        address lead = vault.leader();
        vm.prank(lead);
        vault.start();
    }

    function _createVault(TradingMode mode) internal returns (OpenVault) {
        return _createVault(_params(mode));
    }

    /// @dev The same, created with referral code `code` (its owner becomes the vault's leader referrer).
    function _createVault(VaultParams memory params, bytes32 code) internal returns (OpenVault vault) {
        vm.prank(leader);
        vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED, code)));
        _nextBlocks(1);
        _start(vault);
        _approveVault(vault, alice);
        _approveVault(vault, bob);
        _approveVault(vault, leader);
        _nextBlocks(2);
    }

    function _approveVault(OpenVault vault, address user) internal {
        vm.prank(user);
        usdc.approve(address(vault), type(uint256).max);
    }

    /// @dev Deposits (shares minted at once) and lets the USDC land on HyperCore.
    function _deposit(OpenVault vault, address user, uint256 assets) internal returns (uint256 shares) {
        vm.prank(user);
        shares = vault.deposit(assets, type(uint256).max);
        // Past the blocks in which the NAV may still count it as in flight (CORE_CREDIT_BLOCKS), and in which the
        // depositor's shares wait before they can be withdrawn.
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev Withdraws (the shares locked, paid at once as far as the cash goes), lets its closing round land and the
    ///      USDC asked from HyperCore arrive, and processes it once (which pays the rest).
    function _withdraw(OpenVault vault, address user, uint256 shares) internal returns (uint256 id) {
        id = _requestWithdrawal(vault, user, shares);
        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
    }

    /// @dev The withdrawal call alone: the shares locked, paid as far as HyperEVM holds the USDC, the rest asked for.
    function _requestWithdrawal(OpenVault vault, address user, uint256 shares) internal returns (uint256 id) {
        // An Agent-mode request lists the perps the closing rounds reduce (one that lists no position while perps
        // are open is refused, NothingToClose): the HYPE position the tests open, when there is one.
        uint32[] memory markets;
        if (vault.mode() == TradingMode.Agent && PrecompileLib.position(address(vault), HYPE_PERP).szi != 0) {
            markets = new uint32[](1);
            markets[0] = HYPE_PERP;
        }
        vm.prank(user);
        id = vault.withdraw(shares, 0, markets);
    }

    /// @dev `_requestWithdrawal` with the markets an Agent-mode vault closes (sorted).
    function _requestWithdrawal(OpenVault vault, address user, uint256 shares, uint32[] memory markets)
        internal
        returns (uint256 id)
    {
        vm.prank(user);
        id = vault.withdraw(shares, 0, markets);
    }

    /// @dev Transfers between HyperEVM and HyperCore land, and a closing round's orders have landed (the platform's
    ///      credit window and a block).
    function _settle(OpenVault) internal {
        _nextBlocks(_creditBlocks() + 2);
    }

    /// @dev Leader brings `usd` from the perp account back to HyperEVM (deposits go to the perp account by themselves).
    function _keepOnEvm(OpenVault vault, uint64 usd) internal {
        vm.prank(leader);
        vault.withdrawFromCore(usd);
        _nextBlocks(2);
    }

    /// @dev The platform allows spot pair `spotIndex`, priced by the HYPE perp oracle in these tests.
    function _allowSpot(uint64 spotIndex) internal {
        vm.prank(owner);
        factory.setSpotMarket(spotIndex, HYPE_PERP, true);
    }

    /// @dev Whether every share of withdrawal `id` has been paid (and burned).
    function _paid(OpenVault vault, uint256 id) internal view returns (bool paid) {
        Withdrawal memory w = vault.withdrawal(id);
        paid = w.shares != 0 && w.paidShares == w.shares;
    }

    function _settled(OpenVault vault, uint256 id) internal view returns (bool settled) {
        settled = vault.withdrawal(id).owner != address(0);
    }

    /// @dev USDC withdrawal `id` has been paid so far.
    function _paidAssets(OpenVault vault, uint256 id) internal view returns (uint256 assets) {
        assets = vault.withdrawal(id).paidAssets;
    }

    /// @dev Shares of withdrawal `id` still waiting in the queue.
    function _unpaid(OpenVault vault, uint256 id) internal view returns (uint256 shares) {
        Withdrawal memory w = vault.withdrawal(id);
        shares = w.shares - w.paidShares;
    }

    /// @dev USDC the queue needs now at the vault's unit price: the shares locked at the withdrawal side of
    ///      `quotePrices` less the closing charge per share, read off the vault's `queueNeed` after a pricing call.
    function _need(OpenVault vault) internal view returns (uint256) {
        return vault.queueNeed();
    }

    /// @dev Drives withdrawal `id` the way anyone can: process it (settle, pay, ask HyperCore for USDC) and, while
    ///      positions must be closed for it, close them, letting time pass between rounds.
    function _processUntilPaid(OpenVault vault, uint256 id, uint32[] memory markets, uint256 rounds)
        internal
        returns (bool paid)
    {
        for (uint256 i = 0; i < rounds; i++) {
            if (_paid(vault, id)) return true;
            // The one call the site sends: pay, or close its share and bring the USDC.
            vm.prank(keeper);
            try vault.processWithdrawal(id, markets) {} catch {}
            _nextBlocks(_creditBlocks() + 2);
        }
        paid = _paid(vault, id);
    }

    /// @dev Anyone sights the drawdown every PRICE_CONFIRM_DELAY / 4 until `until` (the last sighting at `until`).
    function _sightUntil(OpenVault vault, uint256 until) internal {
        uint256 step = vault.PRICE_CONFIRM_DELAY() / 4;
        while (!vault.emergency()) {
            vm.warp(Math.min(block.timestamp + step, until));
            vm.prank(keeper);
            vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
            if (block.timestamp >= until) break;
        }
    }

    /// @dev The leader stops the vault, listing no markets (a strict vault closes its own).
    function _stop(OpenVault vault) internal {
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
    }

    /// @dev Drives the distribution after a stop the way anyone can: let transfers land, then pay `batch` holders per
    ///      call, round after round, until a call finds every holder paid and nothing left for a new round. Returns
    ///      the number of calls that paid someone.
    function _distributeAll(OpenVault vault, uint256 batch) internal returns (uint256 calls) {
        bool done;
        for (uint256 i = 0; i < 60 && !done; i++) {
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            try vault.distribute(batch) returns (uint256 paid) {
                if (paid > 0) calls++;
                else done = vault.paidPerShare() != 0 && vault.distributeCursor() >= vault.holderCount();
            } catch {}
        }
        require(done, "distribution unfinished");
    }

    function _nextBlocks(uint256 count) internal {
        for (uint256 i = 0; i < count; i++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            CoreSimulatorLib.nextBlock();
        }
    }

    function _markets(OpenVault vault) internal view returns (uint32[] memory list) {
        (list,,,) = vault.lists();
    }

    function _perpDexes(OpenVault vault) internal view returns (uint32[] memory list) {
        (, list,,) = vault.lists();
    }

    function _trackedSpots(OpenVault vault) internal view returns (TrackedSpot[] memory list) {
        (,, list,) = vault.lists();
    }

    function _coreVaults(OpenVault vault) internal view returns (address[] memory list) {
        (,,, list) = vault.lists();
    }

    function _setPerpBalance(OpenVault vault, uint64 usd) internal {
        CoreSimulatorLib.forcePerpBalance(address(vault), usd);
    }

    /// @dev Puts the vault's free HyperCore margin to use: HYPE longs at 5x until under 5% of it is left (within
    ///      the order cap each), so a withdrawal is short and a closing round goes out for it.
    function _useAllMargin(OpenVault vault) internal {
        for (uint256 i = 0; i < 12; i++) {
            uint256 free = PrecompileLib.withdrawable(address(vault));
            int256 nav = vault.netAssets();
            if (nav <= 0 || free * 20 < uint256(nav)) break;
            uint256 cap = uint256(nav) * vault.maxOrderNotionalBps() / 10_000;
            uint256 notional = Math.min(free * 5 * 9 / 10, cap * 9 / 10);
            if (notional < 20e6) break;
            _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, uint64(notional * 1e8 / 25e6 / 1e6 * 1e6), true);
        }
        _nextBlocks(_creditBlocks() + 1);
    }

    function _mockOraclePx(uint32 perp, uint64 rawPx) internal {
        vm.mockCall(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(perp), abi.encode(rawPx));
    }

    /// @dev Sets the HYPE perp's oracle and mark to `raw` (4 decimals: 250_000 = 25 USD).
    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    /// @dev The vault's signed position size on `perp` (szDecimals units).
    function _szi(OpenVault vault, uint32 perp) internal view returns (int64) {
        return PrecompileLib.position(address(vault), perp).szi;
    }

    /// @dev The size of the vault's long on `perp`, as an unsigned number.
    function _longSize(OpenVault vault, uint32 perp) internal view returns (uint256) {
        return uint256(uint64(_szi(vault, perp)));
    }

    /// @dev What `who`'s shares are worth at the vault's share price.
    function _value(OpenVault vault, address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / PRICE_SCALE;
    }

    /// @dev `who`'s pro-rata part of the vault's net assets; 0 when they are not positive.
    function _navValue(OpenVault vault, address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    /// @dev Market lists: none, the HYPE perp, one market, two markets.
    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _hype() internal pure returns (uint32[] memory) {
        return _list(HYPE_PERP);
    }

    function _list(uint32 a) internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = a;
    }

    function _list(uint32 a, uint32 b) internal pure returns (uint32[] memory m) {
        m = new uint32[](2);
        m[0] = a;
        m[1] = b;
    }

    /// @dev Opens a HYPE perp position on the vault's Core account as its API key would, at 25 USD.
    function _openHypeLong(OpenVault vault, uint64 size) internal {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, size);
    }

    /// @dev Opens a long as the vault's API key would: price set as mark and oracle, order sent from the vault.
    function _openLong(OpenVault vault, uint32 perp, uint64 rawPx, uint64 limitPx, uint64 size) internal {
        _open(vault, perp, rawPx, limitPx, size, true);
    }

    /// @dev Opens a position at 5x on `asset` (an order asset id; HIP-3 ids are 100000 + perp index). A strict vault
    ///      learns of a market only from its own orders, so there the leader first sends an opening order through
    ///      the vault that cannot fill (a limit 0.5% on the far side of the mark), which makes the market active.
    function _open(OpenVault vault, uint32 asset, uint64 rawPx, uint64 limitPx, uint64 size, bool isBuy) internal {
        uint32 perp = asset >= 100_000 ? asset - 100_000 : asset;
        _mockOraclePx(perp, rawPx);
        CoreSimulatorLib.setMarkPx(perp, rawPx);
        CoreSimulatorLib.forcePerpLeverage(address(vault), perp, 5);
        if (vault.mode() == TradingMode.Strict) _activate(vault, asset, isBuy);
        bytes memory order = abi.encode(asset, isBuy, limitPx, size, false, uint8(3), uint128(0));
        vm.prank(address(vault));
        (bool ok,) = CORE_WRITER.call(
            abi.encodeWithSignature("sendRawAction(bytes)", _action(HLConstants.LIMIT_ORDER_ACTION, order))
        );
        require(ok, "order not queued");
        _nextBlocks(2);
    }

    /// @dev Strict vault: the leader sends an opening IOC on perp `asset` through the vault at 0.5% on the far side of
    ///      the mark (within the default 1% band, so it is accepted, and it does not cross, so nothing fills): the
    ///      market becomes active as if the leader had opened it.
    function _activate(OpenVault vault, uint32 asset, bool isBuy) internal {
        (, AssetState memory state) = vault.activeMarkets(asset);
        if (state.active) return;
        PrecompileLib.PerpAssetInfo memory info =
            PrecompileLib.perpAssetInfo(asset >= 100_000 ? asset - 100_000 : asset);
        uint256 markE8 =
            uint256(PrecompileLib.markPx(asset >= 100_000 ? asset - 100_000 : asset)) * 10 ** (2 + info.szDecimals);
        uint64 limit = uint64(isBuy ? markE8 * 9950 / 10_000 : markE8 * 10_050 / 10_000);
        limit = limit / 1e4 * 1e4;
        vm.prank(vault.leader());
        vault.placeOrder(asset, isBuy, limit, uint64(10 ** (8 - info.szDecimals)), false, 3, 0);
    }

    /// @dev Raw CoreWriter payload for an action, as the vault sends it.
    function _action(uint24 kind, bytes memory args) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(1), kind, args);
    }
}

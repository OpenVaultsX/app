// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Test, Vm} from "forge-std/Test.sol";

import {MockCoreDepositWallet} from "../mocks/MockCoreDepositWallet.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Random orders against a Strict-mode vault: the leader (and others) send orders with random market, price,
///         size and flags while the oracle moves. Every order that reaches CoreWriter is checked against the rules.
contract StrictHandler is Test {
    uint32 internal constant HYPE_PERP = 150;
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    bytes32 internal constant RAW_ACTION = keccak256("RawAction(address,bytes)");
    uint256 internal constant BPS = 10_000;

    OpenVault public immutable vault;
    address internal immutable leader;
    address internal immutable alice;
    address internal immutable stranger;

    /// @dev Oracle price in HyperCore's raw format (4 decimals for HYPE: 250_000 = 25 USD).
    uint64 public oracleRaw = 250_000;

    /// @dev Set if an order reached CoreWriter that broke a rule (unlisted market, outside the price band, over the
    ///      size cap, not from the leader, or not what the leader asked for).
    bool public ruleBreakingOrderSent;
    /// @dev Set if an order that met every rule was refused.
    bool public validOrderRefused;
    /// @dev Set if an emergency close reached CoreWriter that was not reduce-only IOC within 5% of the oracle, or a
    ///      close within those bounds was refused.
    bool public emergencyRuleBroken;
    /// @dev Share price right after the last order call, before HyperCore executes it.
    uint256 internal priceAfterCall;
    uint256 public ordersSent;
    uint256 public ordersRefused;
    uint256 public emergencyOrders;

    constructor(OpenVault vault_, address leader_, address alice_) {
        vault = vault_;
        leader = leader_;
        alice = alice_;
        stranger = makeAddr("stranger");
    }

    struct Order {
        uint32 asset;
        bool isBuy;
        uint64 px;
        uint64 sz;
        bool reduceOnly;
        uint8 tif;
    }

    /// @dev The leader sends an order with a random market, price (oracle ±3%), size (up to ~1.5× the cap) and flags.
    function placeOrder(uint256 assetSeed, uint256 pxSeed, uint256 szSeed, uint256 flags) external {
        if (vault.emergency()) return;
        // Let pending transfers and orders land first. The rules are then read in the block the order is sent in
        // (`_send` adds no block): the NAV that sizes an order is the one of its own block. A block earlier it can
        // differ by a whole deposit: a landed deposit that a loss makes read as unseen again counts twice in
        // `netAssets` until `pendingToCoreUntil` (residual R3-R5); the vault sizes orders without it (`_sizingNav`,
        // R8-2).
        _nextBlocks(1);
        Order memory o = _randomOrder(assetSeed, pxSeed, szSeed, flags);
        (bool navKnown, uint256 cap) = _cap();
        bool allowed = vault.isMarket(o.asset) && _inBand(o.px, vault.priceBandBps())
            && (o.reduceOnly || (uint256(o.sz) * o.px / 1e10 <= cap && _underExposureCap(uint256(o.sz) * o.px / 1e10)));

        (bool ok, uint256 sent, Order memory got) = _send(leader, o, false);
        if (ok) {
            ordersSent++;
            // With the NAV unknown to the handler (a deposit of an earlier block in transit) the size rules are the
            // vault's own reading; the order's shape is checked either way.
            if ((navKnown && !allowed) || sent != 1 || keccak256(abi.encode(got)) != keccak256(abi.encode(o))) {
                ruleBreakingOrderSent = true;
            }
        } else {
            ordersRefused++;
            if (allowed && navKnown) validOrderRefused = true;
        }
    }

    /// @dev Someone other than the leader tries to place an order that would otherwise be valid.
    function outsiderOrder(uint256 who, uint256 szSeed) external {
        Order memory o = Order(HYPE_PERP, true, uint64(_oracleE8()), uint64(bound(szSeed, 1e6, 1e8)), false, 3);
        address caller = who % 3 == 0 ? alice : who % 3 == 1 ? stranger : address(vault.factory());
        _nextBlocks(1);
        (bool ok,,) = _send(caller, o, false);
        if (ok) ruleBreakingOrderSent = true;
    }

    /// @dev The oracle and mark move by up to ±4% from 25 USD.
    function moveOracle(uint256 seed) external {
        oracleRaw = uint64(bound(seed, 240_000, 260_000));
        vm.mockCall(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(HYPE_PERP), abi.encode(oracleRaw));
        CoreSimulatorLib.setMarkPx(HYPE_PERP, oracleRaw);
    }

    /// @dev A depositor changes NAV, which moves the size cap.
    function deposit(uint256 amount) external {
        vm.prank(alice);
        try vault.deposit(bound(amount, 1e6, 5000e6), type(uint256).max) {
            _nextBlocks(2);
        } catch {}
    }

    /// @dev The leader stops the vault, rarely.
    function stop(uint256 seed) external {
        if (vault.emergency() || uint256(keccak256(abi.encode(seed, block.number))) % 32 != 0) return;
        // The stop itself closes all of every position of the vault's own markets: reduce-only IOC within the band.
        _nextBlocks(1);
        int64 szi = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        vm.recordLogs();
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        (uint256 sent, Order memory got) = _ordersFromLogs(vm.getRecordedLogs());
        _nextBlocks(1);
        if (sent == 0) return;
        emergencyOrders += sent;
        uint256 size = uint256(uint64(szi < 0 ? -szi : szi)) * 1e6;
        if (!got.reduceOnly || got.tif != HLConstants.LIMIT_ORDER_TIF_IOC || got.isBuy != (szi < 0)) {
            emergencyRuleBroken = true;
        }
        if (got.sz != size) emergencyRuleBroken = true;
        if (!_inBand(got.px, vault.EMERGENCY_BAND_START_BPS() + 1)) emergencyRuleBroken = true;
    }

    /// @dev Anyone takes an emergency closing step, at a random time. Outside a stop it must revert; in one, every
    ///      order is reduce-only IOC, closes the position's side, at most what is left of it, and
    ///      is priced within the 5% maximum band of the oracle.
    function emergencyClose(uint256 waitSeed) external {
        vm.warp(block.timestamp + bound(waitSeed, 0, 2 hours));
        int64 szi = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        Order memory o;
        o.asset = HYPE_PERP;
        _nextBlocks(1);
        (bool ok, uint256 sent, Order memory got) = _send(stranger, o, true);
        if (!vault.emergency()) {
            if (ok) emergencyRuleBroken = true;
            return;
        }
        if (!ok || sent == 0) return;
        emergencyOrders++;
        uint256 size = uint256(uint64(szi < 0 ? -szi : szi)) * 1e6;
        if (!got.reduceOnly || got.tif != HLConstants.LIMIT_ORDER_TIF_IOC || got.isBuy != (szi < 0)) {
            emergencyRuleBroken = true;
        }
        if (got.sz > size) emergencyRuleBroken = true;
        if (!_inBand(got.px, vault.EMERGENCY_PRICE_BAND_BPS() + 1)) emergencyRuleBroken = true;
    }

    function advance(uint256 blocks) external {
        _nextBlocks(bound(blocks, 1, 3));
    }

    function _randomOrder(uint256 assetSeed, uint256 pxSeed, uint256 szSeed, uint256 flags)
        internal
        view
        returns (Order memory o)
    {
        // Mostly the listed market; sometimes BTC (0) or a market that does not exist.
        uint256 pick = assetSeed % 8;
        o.asset = pick == 6 ? 0 : pick == 7 ? 151 : HYPE_PERP;
        uint256 oracle = _oracleE8();
        // oracle ±3% in 0.0001 USD ticks: the band is ±1%, so about a third of prices are inside it.
        o.px = uint64(bound(pxSeed, oracle * 97 / 100, oracle * 103 / 100)) / 1e4 * 1e4;
        (, uint256 cap) = _cap();
        // Notional up to 1.5× the cap; sz is 1e8 × HYPE with HyperCore's 2 size decimals.
        uint256 maxSz = (cap * 3 / 2 + 1) * 1e10 / o.px;
        o.sz = uint64(bound(szSeed, 1e6, maxSz > 1e6 ? maxSz : 1e6)) / 1e6 * 1e6;
        o.isBuy = flags % 2 == 0;
        o.reduceOnly = (flags >> 1) % 4 == 0;
        o.tif = (flags >> 3) % 2 == 0 ? HLConstants.LIMIT_ORDER_TIF_IOC : HLConstants.LIMIT_ORDER_TIF_GTC;
    }

    /// @dev Sends an order as `caller` in the current block and returns whether the call went through, how many limit
    ///      orders from the vault reached CoreWriter during it, and the last of them decoded. The caller moves to a new
    ///      block first: pending EVM->Core transfers must land before the logs are taken (the simulator reads them
    ///      from the logs).
    function _send(address caller, Order memory o, bool emergencyPath)
        internal
        returns (bool ok, uint256 sent, Order memory got)
    {
        vm.recordLogs();
        vm.prank(caller);
        if (emergencyPath) {
            uint32[] memory markets = new uint32[](1);
            markets[0] = o.asset;
            try vault.emergencyClose(markets) {
                ok = true;
            } catch {}
        } else {
            // A resting order that may open needs a client id of its own (the exposure cap releases it by it).
            uint128 cloid = o.tif == HLConstants.LIMIT_ORDER_TIF_IOC ? 0 : ++lastCloid;
            try vault.placeOrder(o.asset, o.isBuy, o.px, o.sz, o.reduceOnly, o.tif, cloid) {
                ok = true;
            } catch {}
            priceAfterCall = vault.sharePrice();
        }
        (sent, got) = _ordersFromLogs(vm.getRecordedLogs());
        // Execute the orders.
        _nextBlocks(1);
    }

    uint128 internal lastCloid;

    /// @dev The vault's exposure cap, recomputed from its public state: positions as of the block's start, opening IOCs
    ///      the positions have not grown by yet, resting opening orders, and this order, at most the vault's
    ///      `maxExposureBps` of the NAV.
    function _underExposureCap(uint256 notional) internal view returns (bool) {
        int256 nav = _sizingNav();
        if (nav <= 0) return false;
        uint256 positions = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        uint256 window = VaultFactory(vault.factory()).tunables().coreCreditBlocks;
        uint256 recent = block.number > vault.recentOpenBlock() + window ? 0 : vault.recentOpen();
        uint256 base = recent == 0 ? positions : vault.recentOpenBase();
        uint256 landed = positions > base ? positions - base : 0;
        uint256 exposure = positions + (recent > landed ? recent - landed : 0) + vault.restingOpen() + notional;
        return exposure <= uint256(nav) * vault.maxExposureBps() / 10_000;
    }

    function _ordersFromLogs(Vm.Log[] memory logs) internal view returns (uint256 sent, Order memory got) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER || logs[i].topics[0] != RAW_ACTION) continue;
            if (address(uint160(uint256(logs[i].topics[1]))) != address(vault)) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (_kind(data) != HLConstants.LIMIT_ORDER_ACTION) continue;
            sent++;
            got = _decodeOrder(data);
        }
    }

    function _kind(bytes memory data) internal pure returns (uint24) {
        return (uint24(uint8(data[1])) << 16) | (uint24(uint8(data[2])) << 8) | uint24(uint8(data[3]));
    }

    function _decodeOrder(bytes memory data) internal pure returns (Order memory o) {
        bytes memory args = new bytes(data.length - 4);
        for (uint256 j = 0; j < args.length; j++) {
            args[j] = data[j + 4];
        }
        (o.asset, o.isBuy, o.px, o.sz, o.reduceOnly, o.tif,) =
            abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
    }

    function _cap() internal view returns (bool known, uint256 cap) {
        // An order waits (`NotReady`) while USDC sent to HyperCore in an earlier block may still be unseen there
        // (Model A: every call that prices shares settles the transit account first); the vault's own settle is the
        // only judge of "seen", so a refusal in that window is not a rule broken.
        if (vault.pendingToCore() != 0 && vault.pendingToCoreBlock() < block.number) return (false, 0);
        try vault.netAssets() returns (int256) {
            known = true;
            int256 nav = _sizingNav();
            cap = nav > 0 ? uint256(nav) * vault.maxOrderNotionalBps() / BPS : 0;
        } catch {}
    }

    /// @dev The NAV the vault sizes an order on (A, the one asset function): HyperEVM cash not owed plus the HyperCore
    ///      account's worth, with a deposit in transit counted once (after `_cap` ruled the unseen window out). One
    ///      listed perp, no tokens, no HyperCore vaults, no lending: the account's worth is its spot USDC and its
    ///      perp account value.
    function _sizingNav() internal view returns (int256) {
        uint256 cash = vault.usdc().balanceOf(address(vault));
        uint256 reserved = vault.totalUnclaimed() + vault.distributionOwed();
        cash = cash > reserved ? cash - reserved : 0;
        int256 core = int256(uint256(PrecompileLib.spotBalance(address(vault), 0).total) / 100)
            + PrecompileLib.accountMarginSummary(0, address(vault)).accountValue;
        return int256(cash) - int256(vault.queueNeed()) + core;
    }

    /// @dev Oracle price as 1e8 × USD (HYPE has 2 size decimals: raw × 10^4).
    function _oracleE8() internal view returns (uint256) {
        return uint256(oracleRaw) * 1e4;
    }

    function _inBand(uint64 px, uint256 bandBps) internal view returns (bool) {
        uint256 oracle = _oracleE8();
        return px >= oracle * (BPS - bandBps) / BPS && px <= oracle * (BPS + bandBps) / BPS;
    }

    function _nextBlocks(uint256 count) internal {
        for (uint256 i = 0; i < count; i++) {
            MockCoreDepositWallet(HLConstants.CORE_DEPOSIT_WALLET).flush();
            CoreSimulatorLib.nextBlock();
        }
    }
}

contract StrictInvariantTest is VaultTestBase {
    StrictHandler internal handler;
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Strict);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        handler = new StrictHandler(vault, leader, alice);

        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = StrictHandler.placeOrder.selector;
        selectors[1] = StrictHandler.placeOrder.selector;
        selectors[2] = StrictHandler.outsiderOrder.selector;
        selectors[3] = StrictHandler.moveOracle.selector;
        selectors[4] = StrictHandler.deposit.selector;
        selectors[5] = StrictHandler.stop.selector;
        selectors[6] = StrictHandler.emergencyClose.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @notice The handler reaches both outcomes: some random orders go through, some are refused.
    function test_handlerSendsAndRefusesOrders() public {
        for (uint256 i = 0; i < 40; i++) {
            handler.placeOrder(i, uint256(keccak256(abi.encode(i))), uint256(keccak256(abi.encode(i, 1))), i);
        }
        assertGt(handler.ordersSent(), 0);
        assertGt(handler.ordersRefused(), 0);
        assertFalse(handler.ruleBreakingOrderSent());
        assertFalse(handler.validOrderRefused());
    }

    /// @notice The emergency path: anyone takes contract-sized closing steps within the band.
    function test_handlerReachesEmergencyCloses() public {
        handler.placeOrder(0, 25e8, 10e8, 2); // an in-band IOC buy of 10 HYPE
        for (uint256 seed = 0; !vault.emergency(); seed++) {
            handler.stop(seed);
        }
        for (uint256 i = 0; i < 20; i++) {
            handler.emergencyClose(uint256(keccak256(abi.encode(i))));
        }
        assertGt(handler.emergencyOrders(), 0);
        assertFalse(handler.emergencyRuleBroken());
    }

    /// @notice Regression (bounded deep run, 2026-12-26): the handler read the size cap a block before the order. A
    ///         deposit landed, nobody settled it, and a loss made it read as unseen again, so `netAssets` counted it
    ///         twice until `pendingToCoreUntil` (residual R3-R5). An order sent in the block the window ends is sized by
    ///         the NAV that counts it once: `OrderTooLarge` is right. The handler now reads the rules in the order's
    ///         own block (`placeOrder`, `_send`), where its NAV and the vault's are the same.
    function test_regression_orderSizedByTheNavOfItsOwnBlock() public {
        _deposit(vault, alice, 20_000e6);
        // A 10,100 USD long (under half the ~21,000 USD NAV), executed.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25.25e8, 400e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        _nextBlocks(2);

        // A deposit that lands, then a loss of about 400 USD before any call settles it.
        vm.prank(alice);
        vault.deposit(4000e6, type(uint256).max);
        uint256 until = vault.pendingToCoreUntil();
        _nextBlocks(2);
        handler.moveOracle(242_500);
        while (block.number < until - 1) {
            _nextBlocks(1);
        }
        int256 navTwice = vault.netAssets();
        _nextBlocks(1);
        int256 nav = vault.netAssets();
        assertEq(navTwice - nav, 4000e6, "the view counted the landed deposit twice until the window ended");

        // Under half the NAV read a block earlier, over half the NAV of the order's block.
        uint256 px = 24.25e8;
        uint256 sz = (uint256(navTwice + nav) / 4) * 1e10 / px / 1e6 * 1e6;
        uint256 notional = sz * px / 1e10;
        uint256 cap = uint256(nav) * vault.maxOrderNotionalBps() / 10_000;
        assertGt(notional, cap);
        assertLe(notional, uint256(navTwice) * vault.maxOrderNotionalBps() / 10_000);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, notional, cap));
        vault.placeOrder(HYPE_PERP, false, uint64(px), uint64(sz), false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    /// @notice Strict mode: every order that reached CoreWriter came from the leader, was on a listed market, within
    ///         priceBandBps of the oracle and (unless reduce-only) under maxOrderNotionalBps of NAV, exactly as asked;
    ///         orders breaking any rule never reach it.
    function invariant_strictOrdersFollowTheRules() public view {
        assertFalse(handler.ruleBreakingOrderSent(), "an order outside the rules reached CoreWriter");
    }

    /// @notice Strict mode: an order that meets every rule is never refused.
    function invariant_validStrictOrdersGoThrough() public view {
        assertFalse(handler.validOrderRefused(), "a valid order was refused");
    }

    /// @notice In an emergency the only orders anyone can send are reduce-only IOC within 5% of the oracle.
    function invariant_emergencyOrdersReduceOnlyNearOracle() public view {
        assertFalse(handler.emergencyRuleBroken(), "an emergency order broke the reduce-only / 5% rule");
    }
}

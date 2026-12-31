// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";
import {LateFeeCoreWriter} from "./LateFeeCoreWriter.sol";

/// @notice Review 5, finding 1 (fixed: the fee is paid in shares). The platform trading fee left the vault's HyperCore
///         account by a CoreWriter spot send, which the NAV took off itself only in the order's own block
///         (`_tradeFeeOut`). From the next block the NAV read the account, and until HyperCore had run the send (W5:
///         "up to a few seconds") it counted the fee again, while the leader's shares for it were already burnt: every
///         share was priced high by the fees of that block. A reduce-only market order is charged on the order cap
///         whatever its size and one that cannot fill still pays, so the leader could send many in block N and
///         withdraw (or have an accomplice deposit or withdraw) in block N+1 at the inflated price; with the leader
///         referrer an alt of the leader, 30% of the fee came back and the leader ended ahead.
///
///         Now the fee moves the leader's shares to the FeeRouter (and the referrer) at the withdrawal price: nothing
///         is sent on HyperCore, nothing is burnt, the NAV and the supply do not move. The same churn with the same
///         late writer leaves every price where it was in every block; the leader's exit is worth exactly their
///         shares; Alice and a depositor in the window lose nothing; the leader is behind by the fees less the alt's
///         30% of them, which the alt holds as shares, not as USDC that left the vault.
contract R5_LateFeeSendTest is VaultTestBase {
    uint16 internal constant FEE_BPS = 10;
    /// @dev 0.5% under the 25 USD oracle and mark: within the 1% band, so the vault accepts it, and under the mark, so
    ///      the simulator (like HyperCore) does not fill an IOC buy at it. Nothing but the orders touches the account.
    uint64 internal constant LIMIT = 24.875e8;
    uint256 internal constant ORDERS = 10;

    LateFeeCoreWriter internal writer;
    address internal leaderRef = makeAddr("leaderRef");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vm.etch(CORE_WRITER, type(LateFeeCoreWriter).runtimeCode);
        writer = LateFeeCoreWriter(CORE_WRITER);
        CoreSimulatorLib.forceAccountActivation(builder);
        CoreSimulatorLib.forceAccountActivation(leaderRef);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = FEE_BPS;
        vm.prank(owner);
        factory.setTunables(t);
        // The leader's referrer is an alt of the leader: 25% of every trading fee comes back to them, as shares.
        vm.prank(leaderRef);
        bytes32 code = referralRouter.register("alt");
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        vault = _createVault(params, code);
        assertEq(vault.leaderReferrer(), leaderRef);
        // Alice holds about 9% of the vault (100 next to the 1000 seed).
        _deposit(vault, alice, 100e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev `n` reduce-only IOC buys of the largest size: each is charged the fee on the whole order cap (100% of the
    ///      NAV here) times the leader's share, and none fills (the limit is under the mark; the vault has no position
    ///      to reduce anyway, so HyperCore would reject them, silently).
    function _churn(uint256 n) internal {
        for (uint256 i = 0; i < n; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, LIMIT, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        }
    }

    function _value(address holder, uint256 price) internal view returns (uint256) {
        return vault.balanceOf(holder) * price / vault.PRICE_SCALE();
    }

    /// @dev CoreWriter actions `vault_` sent in the recorded logs.
    function _actionsFrom(Vm.Log[] memory logs, address vault_) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == RawAction.selector && address(uint160(uint256(logs[i].topics[1]))) == vault_) n++;
        }
    }

    /// @dev The fees the churn of `n` orders charges (USDC, 6 decimals): each the leader's share of the rate on the
    ///      NAV, which does not move, the leader's share falling a little with each one.
    function _fees(uint256 n) internal view returns (uint256 sum) {
        uint256 nav = uint256(vault.netAssets());
        uint256 supply = vault.totalSupply();
        uint256 held = vault.balanceOf(leader);
        for (uint256 i = 0; i < n; i++) {
            uint256 fee = nav * FEE_BPS / 10_000 * held / supply;
            sum += fee;
            held -= (fee * supply + nav - 1) / nav;
        }
    }

    struct Snap {
        uint256 nav;
        uint256 supply;
        uint256 price;
        uint256 depositQuote;
        uint256 withdrawalQuote;
        uint256 leaderShares;
        uint256 aliceValue;
        uint256 leaderValue;
    }

    function _snap() internal view returns (Snap memory s) {
        s.nav = uint256(vault.netAssets());
        s.supply = vault.totalSupply();
        s.price = vault.sharePrice();
        (s.depositQuote, s.withdrawalQuote) = vault.quotePrices();
        s.leaderShares = vault.balanceOf(leader);
        s.aliceValue = _value(alice, s.price);
        s.leaderValue = _value(leader, s.price);
    }

    /// @dev Everything but the leader's and the fee takers' balances is the same to the unit.
    function _assertSame(Snap memory a, Snap memory b) internal pure {
        assertEq(b.nav, a.nav, "the NAV is where it was");
        assertEq(b.supply, a.supply, "nothing was burnt");
        assertEq(b.price, a.price, "the share price is the same to the wei");
        assertEq(b.depositQuote, a.depositQuote, "the deposit price too");
        assertEq(b.withdrawalQuote, a.withdrawalQuote, "and the withdrawal price");
        assertEq(b.aliceValue, a.aliceValue, "Alice's value did not move");
    }

    function test_fixed_lateWriter_churnMovesNoPrice_leaderExitsAtTheirSharesWorth() public {
        // The writer runs every action two seconds after its block: later than the one block the old NAV shielded.
        writer.setDelay(2);
        Snap memory s0 = _snap();
        uint256 fees = _fees(ORDERS);
        assertGt(fees, s0.nav * 8 / 1000, "about 1% of the NAV charged as fees in one block");

        // Block N: ten orders that cannot fill. The orders are the only actions sent; the NAV, the supply and every
        // price are the same to the unit; the leader's shares worth the fees moved to the FeeRouter and the alt.
        vm.recordLogs();
        _churn(ORDERS);
        assertEq(_actionsFrom(vm.getRecordedLogs(), address(vault)), ORDERS, "the orders alone went to HyperCore");
        writer.setDelay(0);
        Snap memory s1 = _snap();
        _assertSame(s0, s1);
        uint256 moved = s0.leaderShares - s1.leaderShares;
        uint256 movedWorth = moved * s0.price / vault.PRICE_SCALE();
        assertGe(movedWorth + ORDERS, fees, "the shares moved are worth the fees");
        assertLe(movedWorth, fees + ORDERS, "to a unit per order");
        assertEq(vault.balanceOf(address(feeRouter)) + vault.balanceOf(leaderRef), moved, "all to platform and alt");
        assertApproxEqAbs(
            vault.balanceOf(leaderRef), moved * REFERRAL_TRADE_SHARE_BPS / 10_000, ORDERS, "30% of them to the alt"
        );

        // Block N+1: whatever HyperCore has or has not run, nothing of the vault's is on its way: the NAV and every
        // price are the same, a withdrawal is quoted at the same price as before.
        _nextBlocks(1);
        _assertSame(s0, _snap());

        // The leader withdraws everything at that price: owed exactly what their shares were worth.
        vm.prank(leader);
        uint256 id = vault.withdraw(s1.leaderShares, 0, new uint32[](0));
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 4), "paid");
        uint256 owed = vault.withdrawal(id).paidAssets;
        uint256 fair = s1.leaderShares * s0.price / vault.PRICE_SCALE();
        assertLe(owed, fair, "the leader is owed no more than their shares were worth");
        assertGe(owed + 2, fair, "and no less");

        // Block N+2: the writer's late actions ran (the orders, which did not fill). Alice is whole.
        _nextBlocks(1);
        Snap memory s2 = _snap();
        assertGe(s2.price + 1, s0.price, "Alice's share price did not fall");
        assertGe(s2.aliceValue + 1, s0.aliceValue, "Alice lost nothing");

        // The leader's side: they paid the fees and the alt holds 30% of them as shares; the pair is behind by the
        // other 70%, which the FeeRouter holds. Nobody came out ahead of the holders who stayed.
        uint256 altValue = _value(leaderRef, s2.price);
        assertApproxEqAbs(altValue, fees * REFERRAL_TRADE_SHARE_BPS / 10_000, ORDERS + 1, "the alt's 30%, as shares");
        assertLe(
            owed + altValue + fees * 7 / 10, s0.leaderValue + 3 * ORDERS, "the leader and the alt are behind by 70%"
        );
        emit log_named_uint("fees charged (USDC, 6 dec)", fees);
        emit log_named_uint("leader owed", owed);
        emit log_named_uint("alt holds (USDC worth)", altValue);
        emit log_named_uint("leader + alt behind by", s0.leaderValue - owed - altValue);
    }

    /// @notice The same window seen from a depositor: someone who deposits in block N+1 buys at the right price and
    ///         loses nothing once every late action has run.
    function test_fixed_depositorInTheWindowPaysTheRightPrice() public {
        writer.setDelay(2);
        uint256 price0 = vault.sharePrice();
        _churn(ORDERS);
        writer.setDelay(0);
        _nextBlocks(1);
        (uint256 depositPrice,) = vault.quotePrices();
        assertEq(depositPrice, price0, "priced as before the churn");
        vm.prank(bob);
        uint256 shares = vault.deposit(1000e6, type(uint256).max);
        _nextBlocks(_creditBlocks() + 1);
        uint256 bobValue = shares * vault.sharePrice() / vault.PRICE_SCALE();
        assertGe(bobValue + 2, 1000e6, "Bob's shares are worth what he paid");
    }
}

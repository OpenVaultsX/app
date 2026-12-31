// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 15. The payment cap `shares x P_live - charge` (VaultMath.payout) reads P_live from the NAV with
///         every unpaid fixed claim deducted in full over the stayers' shares alone. A fall of the vault between the
///         requests and the payment is therefore charged to the leavers at `s_i / S_stay`, not `s_i / S_total`: the
///         fewer shares stay, the larger the haircut, up to the whole claim (NAV <= 0 prices at 0, the record is
///         marked paid with 0 USDC). Strict vault: leader's seed 1,000 + Alice 10,000 + Bob 10,000, HYPE long at 5x
///         with the margin in use; Alice and Bob both leave (a run: 95% of the shares in the queue).
contract R15_PayoutAmplificationTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        // The production closing band (50 bps; the test base sets 200): the charge is 65 bps of the slice.
        PlatformTunables memory t = factory.tunables();
        t.closeBps = 50;
        vm.prank(owner);
        factory.setTunables(t);
        vault = _createVault(p);
        _deposit(vault, alice, 10_000e6);
        _deposit(vault, bob, 10_000e6);
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 600e8, true);
        _nextBlocks(_creditBlocks() + 1);
        _useAllMargin(vault);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _notional() internal view returns (uint256) {
        return uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP).szi)) * PX0;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    struct Run {
        uint256 supply0;
        uint256 notional0;
        uint256 leader0;
        uint256 sharesA;
        uint256 sharesB;
        uint256 idA;
        uint256 idB;
        uint256 fixedA;
        uint256 fixedB;
        uint256 chargeA;
        uint256 chargeB;
    }

    /// Alice and Bob request in the same block at 25.
    function _bothLeave() internal returns (Run memory r) {
        r.supply0 = vault.totalSupply();
        r.notional0 = _notional();
        r.leader0 = _value(leader);
        r.sharesA = vault.balanceOf(alice);
        r.sharesB = vault.balanceOf(bob);
        vm.prank(alice);
        r.idA = vault.withdraw(r.sharesA, 0, new uint32[](0));
        vm.prank(bob);
        r.idB = vault.withdraw(r.sharesB, 0, new uint32[](0));
        r.fixedA = vault.withdrawal(r.idA).assets;
        r.fixedB = vault.withdrawal(r.idB).assets;
        r.chargeA = vault.withdrawal(r.idA).charge;
        r.chargeB = vault.withdrawal(r.idB).charge;
        assertFalse(_paid(vault, r.idA), "cash is short: nothing paid at the request");
    }

    /// What a leaver would have got had the fall been borne as a holder (her pre-request share of it).
    function _fair(Run memory r, uint256 shares, uint256 fixed_, uint256 fall) internal pure returns (uint256) {
        return fixed_ - fall * shares / r.supply0;
    }

    /// R15-1 (High). HYPE falls 1% (5% of the NAV at 5x) between the requests and the payment. The leavers' fair
    /// share of the fall is 95% of it; they bear it 20 times over (s_i / S_stay with S_stay = 1,000 of 21,000) less
    /// the charges, and the leader, who holds the 1,000 shares that stay, is paid the difference.
    function test_R15_1_onePercentFallInARunIsAmplifiedTwentyfold() public {
        Run memory r = _bothLeave();
        _setPx(PX0 * 99 / 100);
        _nextBlocks(1);
        assertTrue(_processUntilPaid(vault, r.idB, new uint32[](0), 10), "both paid");
        uint256 paidA = vault.withdrawal(r.idA).assets;
        uint256 paidB = vault.withdrawal(r.idB).assets;
        uint256 fall = r.notional0 / 100;
        uint256 fairA = _fair(r, r.sharesA, r.fixedA, fall);
        uint256 fairB = _fair(r, r.sharesB, r.fixedB, fall);
        uint256 leader1 = _value(leader);
        emit log_named_uint("supply before the requests (shares, 1e18)", r.supply0);
        emit log_named_uint("shares that stay (leader)", vault.totalSupply());
        emit log_named_uint("HYPE notional before", r.notional0);
        emit log_named_uint("fall of the vault (1% of notional)", fall);
        emit log_named_uint("sum of the two charges", r.chargeA + r.chargeB);
        emit log_named_uint("Alice fixed", r.fixedA);
        emit log_named_uint("Alice fair (fixed - her share of the fall)", fairA);
        emit log_named_uint("Alice paid", paidA);
        emit log_named_uint("Bob fixed", r.fixedB);
        emit log_named_uint("Bob fair", fairB);
        emit log_named_uint("Bob paid", paidB);
        emit log_named_uint("leader value before", r.leader0);
        emit log_named_uint("leader value after", leader1);
        // The leavers lose far more than their share of the fall; the leader gains far more than the charges.
        assertLt(paidA, fairA, "Alice below fair");
        assertLt(paidB, fairB, "Bob below fair");
        assertGt(fairA - paidA, (fall * r.sharesA / r.supply0) * 5, "Alice's extra loss: more than 5x her share");
        assertGt(leader1, r.leader0 + r.chargeA + r.chargeB, "the leader gains more than both charges on a fall");
    }

    /// R15-2 (High). A 2% fall (10% of the NAV): the NAV with both fixed claims deducted is <= 0, `_priceAt` returns
    /// 0, both claims are paid 0 USDC and marked paid; the leader's 1,000 shares own the whole vault.
    function test_R15_2_twoPercentFallInARunPaysTheLeaversNothing() public {
        Run memory r = _bothLeave();
        _setPx(PX0 * 98 / 100);
        _nextBlocks(1);
        assertTrue(_processUntilPaid(vault, r.idB, new uint32[](0), 10), "both marked paid");
        uint256 paidA = vault.withdrawal(r.idA).assets;
        uint256 paidB = vault.withdrawal(r.idB).assets;
        uint256 fall = r.notional0 * 2 / 100;
        emit log_named_uint("Alice fixed", r.fixedA);
        emit log_named_uint("Alice fair", _fair(r, r.sharesA, r.fixedA, fall));
        emit log_named_uint("Alice paid", paidA);
        emit log_named_uint("Bob fixed", r.fixedB);
        emit log_named_uint("Bob fair", _fair(r, r.sharesB, r.fixedB, fall));
        emit log_named_uint("Bob paid", paidB);
        emit log_named_uint("leader value before", r.leader0);
        emit log_named_uint("leader value after (owns everything)", _value(leader));
        emit log_named_uint("USDC the vault holds", usdc.balanceOf(address(vault)));
        assertEq(paidA, 0, "Alice paid nothing");
        assertEq(paidB, 0, "Bob paid nothing");
        assertTrue(_paid(vault, r.idA) && _paid(vault, r.idB), "both records closed");
        assertEq(vault.totalOwed(), 0, "nothing owed any more");
        assertGt(usdc.balanceOf(address(vault)), 15_000e6, "while the vault holds the USDC");
    }

    /// R15-3 (High). The order of the payments decides who bears it: Bob (junior) pays Alice alone first
    /// (`processWithdrawal(idA)`), her forgone part returns to the NAV, then pays himself in the same block with a
    /// price that deducts only his own claim. Bob escapes the fall; Alice bears it all and more.
    function test_R15_3_juniorLeaverPaysTheSeniorFirstAndEscapesTheFall() public {
        Run memory r = _bothLeave();
        _setPx(PX0 * 99 / 100);
        _nextBlocks(1);
        // Bob drives the queue with Alice's id alone (`_through(idA)`: payments stop at her record), so she is paid
        // in a call that pays no one else; then with his own.
        assertTrue(_processUntilPaid(vault, r.idA, new uint32[](0), 10), "Alice paid alone");
        assertFalse(_paid(vault, r.idB), "Bob not yet");
        assertTrue(_processUntilPaid(vault, r.idB, new uint32[](0), 10), "Bob paid after her");
        uint256 paidA = vault.withdrawal(r.idA).assets;
        uint256 paidB = vault.withdrawal(r.idB).assets;
        uint256 fall = r.notional0 / 100;
        emit log_named_uint("Alice fixed", r.fixedA);
        emit log_named_uint("Alice fair", _fair(r, r.sharesA, r.fixedA, fall));
        emit log_named_uint("Alice paid", paidA);
        emit log_named_uint("Bob fixed", r.fixedB);
        emit log_named_uint("Bob fair", _fair(r, r.sharesB, r.fixedB, fall));
        emit log_named_uint("Bob paid", paidB);
        emit log_named_uint("leader value after", _value(leader));
        assertLt(paidA, _fair(r, r.sharesA, r.fixedA, fall), "Alice below fair");
        assertGt(paidB, _fair(r, r.sharesB, r.fixedB, fall), "Bob above fair: the fall is Alice's");
    }

    /// Control: the same fall with Alice and Bob staying (no requests). Each holder's value falls by their share.
    function test_R15_0_controlHoldersShareTheFall() public {
        uint256 a0 = _value(alice);
        uint256 l0 = _value(leader);
        _setPx(PX0 * 99 / 100);
        _nextBlocks(1);
        emit log_named_uint("Alice before", a0);
        emit log_named_uint("Alice after", _value(alice));
        emit log_named_uint("leader before", l0);
        emit log_named_uint("leader after", _value(leader));
        assertLt(_value(alice), a0);
        assertLt(_value(leader), l0);
    }
}

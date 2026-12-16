// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {console2} from "forge-std/console2.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title  H-11: the share price follows a mark that can be pushed on a thin market; a leaving or new depositor
///         takes share x leverage x move from the other holders.
/// @notice A strict vault lists any main-dex perp: `_addMarket` reads nothing for an id below 10000
///         (contracts/src/OpenVaultBase.sol:416-434); the factory has an allowlist only for spot pairs and HIP-3 dexes
///         (contracts/src/VaultFactory.sol:272-300), and the strict checks cap each order, not the position
///         (VaultFactory.sol:332-342). The NAV takes the perp account value, which HyperCore computes at the mark
///         (contracts/src/libraries/CoreValuation.sol:56). A deposit mints and a withdrawal fixes its amount at that
///         price in the same call (contracts/src/OpenVaultQueue.sol:56-61, :94-100). The 2% band
///         (contracts/src/libraries/CoreOrders.sol:62-67) checks the vault's own orders against the oracle, not the
///         price shares change hands at.
///
///         Steps (strict vault, widest band 2%, order cap 100% of NAV):
///           1. Alice deposits 10,000 USDC; a second address of the leader deposits 5,000 USDC (with the 1,000 seed,
///              the second address holds about 31% of the shares).
///           2. The leader builds a long of 5 x NAV with five orders, each at the oracle price and no larger than NAV.
///           3. The mark stands 10% above the oracle for the block of the withdrawal. The share price reads 1.5.
///           4. The second address withdraws everything. The amount is fixed at 1.5 x 5,000 = about 7,495 USDC.
///           5. The push ends before HyperCore runs the vault's closing IOC, which then finds no bid and fills
///              nothing. The payout comes from free margin, and the slippage hold is refunded in full.
///         Result: the second address puts in 5,000 and takes out about 7,495; Alice's 9,992 become about 7,720.
///
///         Other directions and bounds in this file:
///           - holders' loss for f = 20% leaving, against L = 1, 3, 5 and X = 1, 2, 5, 10, 20%: f x L x X of NAV
///             (in bps of their money: 25 / 50 / 125 / 250 / 500 at L = 1, 125 / 250 / 625 / 1250 / 2501 at L = 5);
///           - every brake at its maximum (7-day lock-up, 1% close fee, 20% performance fee): the second address
///             still nets +1,739 USDC and Alice loses 1,832;
///           - deposit side, an outsider with an honest leader: 3x long, mark 10% low, the outsider deposits 10,000
///             and withdraws 11,470 at the normal mark; Alice loses 1,679;
///           - the same withdrawal at 0.7 x NAV on the simulator's own account value: the leaver takes 140 USDC;
///           - the boundary: if bids stand at the pushed mark, the vault's IOC sells there and the holders who stay
///             lose nothing.
///
/// @dev    HyperCore behaviour assumed (from the HyperCore docs, not from a live chain):
///           - account value (precompile 0x80F) = balance + size x (mark - entry): positions are valued at the mark;
///           - withdrawable (precompile 0x803) = account value - max(initial margin, 10% of notional), so unrealised
///             profit at the mark can be withdrawn; the initial margin is taken at the market's 10x;
///           - the mark can stand X away from the oracle on a thin book; nothing caps it against the oracle (for a
///             pre-launch perp the cap is 3 times its own 8-hour EMA);
///           - a reduce-only IOC with no bid at its limit fills nothing.
///         The simulator has no order book: a perp order fills in full at the mark when its limit crosses the mark
///         and is dropped otherwise. "No bids at the pushed mark" is reproduced by ending the push before the next
///         block runs the queued IOC. The simulator's own account value divides PnL by the leverage, so for the
///         leveraged tests 0x80F and 0x803 are answered with the documented rules above, computed from the
///         simulator's balance, position and mark (`_syncCore`). The cost of pushing the mark on a real book is not
///         included: the numbers are the holders' loss at a given X, not the attacker's net result.
contract H11MarkPushSharePriceTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev Leverage HyperCore margins the position at: the simulator's HYPE perp allows 10x.
    uint256 internal constant CORE_LEVERAGE = 10;
    uint256 internal constant SCALE = 1e30;

    /// @dev A second address of the leader's: an ordinary depositor as far as the vault can tell.
    address internal second = makeAddr("leaderSecondAddress");
    address internal mallory = makeAddr("mallory");

    function setUp() public override {
        super.setUp();
        _fund(alice, 1_000_000e6);
        _fund(second, 1_000_000e6);
        _fund(mallory, 1_000_000e6);
        _fund(leader, 1_000_000e6);
        vm.deal(leader, 1_000e18);
    }

    // ------------------------------------------------------------------ helpers

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _vault(uint16 closeFeeBps, uint16 performanceFeeBps, uint32 lockup) internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.closeFeeBps = closeFeeBps;
        params.performanceFeeBps = performanceFeeBps;
        params.lockupSeconds = lockup;
        // The widest band the factory allows.
        params.priceBandBps = 200;
        // One order may be the whole NAV (VaultFactory.sol:339).
        params.maxOrderNotionalBps = 10_000;
        vault = _createVault(params);
        _approveVault(vault, second);
        _approveVault(vault, mallory);
    }

    /// @dev The leader builds a long of `multiple` x NAV with the vault's own orders, each at the oracle price and no
    ///      larger than the NAV: the per-order cap is the only size limit.
    function _buildLong(OpenVault vault, uint256 multiple) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        // The simulator's leverage only feeds its own summary, which the test answers itself; 50 keeps its unsigned
        // arithmetic from underflowing at the market's maximum.
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 50);
        for (uint256 i = 0; i < multiple; i++) {
            // NAV / 25 USD in 1e8 units, whole 0.01 HYPE (the simulator takes 1.5 bps of each fill as a fee).
            uint64 sz = uint64(uint256(vault.netAssets()) * 4 / 1e6 * 1e6);
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
    }

    /// @dev Answers 0x80F and 0x803 for the vault by HyperCore's documented rules, from the simulator's own balance,
    ///      position and mark (a long).
    function _syncCore(OpenVault vault) internal returns (PrecompileLib.AccountMarginSummary memory s) {
        uint64 balance = hyperCore.readPerpBalance(address(vault), 0);
        PrecompileLib.Position memory pos = PrecompileLib.position(address(vault), HYPE_PERP);
        uint64 notional = uint64(pos.szi) * PrecompileLib.markPx(HYPE_PERP);
        s.accountValue = int64(balance) + int64(notional) - int64(pos.entryNtl);
        s.marginUsed = uint64(notional / CORE_LEVERAGE);
        s.ntlPos = notional;
        s.rawUsd = s.accountValue - int64(notional);
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS, abi.encode(uint32(0), address(vault)), abi.encode(s)
        );
        uint256 required = Math.max(uint256(notional) / CORE_LEVERAGE, uint256(notional) / 10);
        uint256 value = s.accountValue > 0 ? uint256(uint64(s.accountValue)) : 0;
        uint64 free = value > required ? uint64(value - required) : 0;
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(free));
    }

    /// @dev The mark alone moves; the oracle stays at 25 USD.
    function _setMark(OpenVault vault, uint256 bpsOfOracle) internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, uint64(uint256(HYPE_ORACLE_RAW) * bpsOfOracle / 10_000));
        _syncCore(vault);
    }

    function _worth(OpenVault vault, uint256 shares) internal view returns (uint256) {
        return Math.mulDiv(shares, vault.sharePrice(), SCALE);
    }

    function _size(OpenVault vault) internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    /// @dev `who` withdraws `shares` while the mark stands at `bpsOfOracle`; the push ends before HyperCore runs the
    ///      vault's IOC, the free margin lands, anyone processes the withdrawal and, after CORE_CREDIT_BLOCKS, the
    ///      refund of the slippage hold. Returns what `who` received.
    function _withdrawAtMark(OpenVault vault, address who, uint256 shares, uint256 bpsOfOracle)
        internal
        returns (uint256 got)
    {
        uint32[] memory markets = _markets(vault);
        uint256 before = usdc.balanceOf(who);
        _setMark(vault, bpsOfOracle);
        vm.prank(who);
        uint256 id = vault.withdraw(shares, 0, markets);
        // The amount is fixed now, whatever the mark does next.
        uint256 fixedAmount = _owed(vault, id);
        // The push ends. The vault's IOC (the higher of oracle and mark, less the band) meets no bid.
        _setMark(vault, 10_000);
        _nextBlocks(2);
        _syncCore(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        assertTrue(_paid(vault, id), "paid from free margin within two blocks");
        // The closes filled nothing, so no cost is measured and the slippage hold comes back.
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        got = usdc.balanceOf(who) - before;
        assertGe(got, fixedAmount);
    }

    // ------------------------------------------------------------------ tests

    /// @notice 5,000 of 16,000 USDC belongs to the second address, the position is 5 x NAV, the mark stands 10% high
    ///         for the block of the withdrawal: the second address takes out 1.5 x its stake and Alice pays for it.
    function test_withdrawalAtRaisedMarkTakesFromRemainingHolders() public {
        OpenVault vault = _vault(0, 0, 0);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        uint256 secondShares = _deposit(vault, second, 5_000e6);
        _buildLong(vault, 5);

        uint256 nav0 = uint256(vault.netAssets());
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        // 5,000 less its part of the simulator's 1.5 bps fee on the five fills.
        assertApproxEqRel(fairSecond, 5_000e6, 0.002e18);
        assertApproxEqRel(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 5 * nav0, 0.001e18);

        // The mark 10% up: no order of the vault is needed, the share price is already 50% higher, and an up-move
        // does not trip the drawdown stop.
        _setMark(vault, 11_000);
        assertApproxEqRel(vault.sharePrice(), 1.5e18, 0.001e18);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, _none(), _none(), new uint64[](0));

        uint256 got = _withdrawAtMark(vault, second, secondShares, 11_000);
        // f x NAV x (1 + L x X): 5,000 x 1.5.
        assertApproxEqRel(got, fairSecond * 15 / 10, 0.002e18);
        uint256 take = got - fairSecond;
        assertApproxEqRel(take, fairSecond * 5 * 1_000 / 10_000, 0.005e18);

        // The others paid it: the position is whole, the mark is back, and the NAV is short by the same amount.
        assertApproxEqAbs((nav0 - fairSecond) - uint256(vault.netAssets()), take, 2e6);
        uint256 aliceNow = _worth(vault, aliceShares);
        console2.log("second address: put in 5,000, took out (USDC)", got / 1e6);
        console2.log("alice: worth before (USDC)", fairAlice / 1e6);
        console2.log("alice: worth after  (USDC)", aliceNow / 1e6);
        // 2,500 of the 11,000 that stayed: Alice is 22.7% down without a losing trade.
        assertApproxEqRel(fairAlice - aliceNow, fairAlice * 2_500 / 11_000, 0.01e18);
        // The price is now more than 20% under the checkpoint, and the money is already gone.
        assertLt(vault.sharePrice() * 10_000, vault.checkpointPrice() * 8_000);
        assertFalse(vault.emergency());
    }

    /// @notice The loss of the holders who stay, f = 20% of the shares leaving at the pushed mark, against the move
    ///         X and the position L (in NAVs): f x L x X of the NAV, which is f x L x X / (1 - f) of their money.
    ///         In bps of their money: L = 1: 25 / 50 / 125 / 250 / 500; L = 5: 125 / 250 / 625 / 1250 / 2501 for
    ///         X = 1 / 2 / 5 / 10 / 20%.
    function test_holderLossAgainstMoveAndPosition() public {
        uint256[3] memory multiples = [uint256(1), 3, 5];
        uint256[5] memory moves = [uint256(100), 200, 500, 1_000, 2_000];
        console2.log("f = 20% of the shares withdraw at the pushed mark; loss of the other 80%:");
        for (uint256 m = 0; m < multiples.length; m++) {
            for (uint256 x = 0; x < moves.length; x++) {
                OpenVault vault = _vault(0, 0, 0);
                _deposit(vault, alice, 7_000e6);
                uint256 secondShares = _deposit(vault, second, 2_000e6);
                _buildLong(vault, multiples[m]);
                uint256 nav0 = uint256(vault.netAssets());
                uint256 fairSecond = _worth(vault, secondShares);

                _setMark(vault, 10_000 + moves[x]);
                uint32[] memory markets = _markets(vault);
                vm.prank(second);
                vault.withdraw(secondShares, 0, markets);
                _setMark(vault, 10_000);

                // What is owed is out of the NAV from the request on (OpenVaultBase.sol:356-359).
                uint256 fairStayers = nav0 - fairSecond;
                uint256 loss = fairStayers - uint256(vault.netAssets());
                assertApproxEqRel(loss, fairSecond * multiples[m] * moves[x] / 10_000, 0.02e18);
                console2.log(
                    string.concat(
                        "  L = ",
                        vm.toString(multiples[m]),
                        "x  X = ",
                        vm.toString(moves[x]),
                        " bps  loss = ",
                        vm.toString(loss / 1e6),
                        " USDC of ",
                        vm.toString(fairStayers / 1e6),
                        " = ",
                        vm.toString(loss * 10_000 / fairStayers),
                        " bps"
                    )
                );
            }
        }
    }

    /// @notice Every brake a leader can set at creation, at its maximum: a 7-day lock-up, a 1% close fee, a 20%
    ///         performance fee. The lock-up is waited out before the push; the fees take part of the gain.
    function test_withdrawalAtRaisedMarkWithAllBrakesAtMaximum() public {
        OpenVault vault = _vault(100, 2000, 7 days);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        uint256 secondShares = _deposit(vault, second, 5_000e6);
        _buildLong(vault, 5);
        uint32[] memory markets = _markets(vault);

        uint64 lockedUntil = vault.lockedUntil(second);
        vm.prank(second);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SharesLocked.selector, lockedUntil));
        vault.withdraw(secondShares, 0, markets);
        vm.warp(lockedUntil);
        _nextBlocks(1);
        _syncCore(vault);

        uint256 fairAlice = _worth(vault, aliceShares);
        uint256 leaderBefore = _worth(vault, vault.balanceOf(leader));
        uint256 got = _withdrawAtMark(vault, second, secondShares, 11_000);
        // The performance fee goes to the leader as shares: the same person as the second address.
        uint256 leaderGain = _worth(vault, vault.balanceOf(leader)) - leaderBefore;
        uint256 aliceLoss = fairAlice - _worth(vault, aliceShares);
        console2.log("all brakes at maximum: second address net (USDC)", (got - 5_000e6) / 1e6);
        console2.log("  plus the leader's own shares gained (USDC)", leaderGain / 1e6);
        console2.log("  alice lost (USDC of 10,000)", aliceLoss / 1e6);
        assertGt(got - 5_000e6, 1_600e6, "over 30% on the stake in one transaction, after every fee");
        assertGt(aliceLoss, 1_700e6);
    }

    /// @notice The deposit side, by an outsider against an honest leader: the mark stands 10% low, the vault is 3x
    ///         long, so shares cost 30% less. Default fees (10 bps close fee, 20% performance fee), no lock-up.
    function test_depositAtLoweredMarkTakesFromExistingHolder() public {
        OpenVault vault = _vault(10, 2000, 0);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        _buildLong(vault, 3);
        uint256 fairAlice = _worth(vault, aliceShares);
        uint32[] memory markets = _markets(vault);

        _setMark(vault, 9_000);
        assertApproxEqRel(vault.sharePrice(), 0.7e18, 0.002e18);
        // Under the 20% drawdown limit, yet a deposit goes through: a sighting needs ten minutes to become a stop.
        vm.prank(mallory);
        uint256 shares = vault.deposit(10_000e6, type(uint256).max);
        _setMark(vault, 10_000);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);

        // D x NAV x L x X / (NAV x (1 - L x X) + D) = 10,000 x 11,000 x 0.3 / 17,700 = 1,864.
        uint256 worth = _worth(vault, shares);
        assertApproxEqRel(worth - 10_000e6, 1_864e6, 0.01e18);
        assertApproxEqRel(fairAlice - _worth(vault, aliceShares), uint256(1_864e6) * 10 / 11, 0.01e18);

        // She leaves at the normal mark; her closes fill at the mark, so the hold comes back.
        uint256 before = usdc.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, markets);
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(i == 0 ? 2 : vault.CORE_CREDIT_BLOCKS() + 1);
            _syncCore(vault);
            vm.prank(keeper);
            vault.processWithdrawal(id, markets);
        }
        uint256 got = usdc.balanceOf(mallory) - before;
        uint256 aliceLoss = fairAlice - _worth(vault, aliceShares);
        console2.log("outsider: deposited 10,000 at the lowered mark, withdrew (USDC)", got / 1e6);
        console2.log("alice: lost (USDC of 10,000)", aliceLoss / 1e6);
        // 1,864 less the 20% performance fee (to the leader and the platform) and the 10 bps close fee.
        assertGt(got, 11_400e6);
        assertGt(aliceLoss, 1_600e6);
    }

    /// @dev A vault of 10,000 USDC (seed 1,000, alice 7,000, the second address 2,000) with a long of 280 HYPE =
    ///      7,000 USDC at 1x, bought by the leader's own order at the oracle price. At 1x the simulator's own account
    ///      value is balance - entry + size x mark, HyperCore's definition, so no precompile is answered by the test.
    function _vaultWithUnleveredLong() internal returns (OpenVault vault, uint256 aliceShares, uint256 secondShares) {
        vault = _vault(0, 0, 0);
        aliceShares = _deposit(vault, alice, 7_000e6);
        secondShares = _deposit(vault, second, 2_000e6);

        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 280e8, false, 3, 0);
        // Past the window in which a strict order would spoil the measurement of a closing cost.
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 2);
        assertApproxEqRel(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 7_000e6, 0.001e18);
    }

    /// @notice The same mechanism on the simulator's own account value (no precompile answered by the test): f = 20%
    ///         of the shares leave while the mark stands 10% high and the closing IOC fills nothing. The position is
    ///         0.7 x NAV, so the leaver takes 2,000 x 0.07 = 140 USDC from the others and the whole hold comes back.
    function test_withdrawalAtRaisedMarkOnSimulatorAccountValue() public {
        (OpenVault vault, uint256 aliceShares, uint256 secondShares) = _vaultWithUnleveredLong();
        uint32[] memory markets = _markets(vault);
        uint256 nav0 = uint256(vault.netAssets());
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        int64 size = _size(vault);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 110 / 100);
        assertApproxEqRel(vault.sharePrice(), 1.07e18, 0.001e18);
        uint256 before = usdc.balanceOf(second);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);
        uint256 asked = vault.totalOwed();

        // The push ends before HyperCore runs what the vault queued; what the vault asked for is withdrawable at the
        // normal mark too.
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        assertGe(PrecompileLib.withdrawable(address(vault)), asked, "payable from free margin at the normal mark");
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        assertTrue(_paid(vault, id), "paid from free margin");
        assertEq(_size(vault), size, "the closing IOC (26.95 or better) filled nothing at 25");

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        uint256 got = usdc.balanceOf(second) - before;
        assertEq(vault.totalOwed(), 0, "nothing held back");

        assertApproxEqRel(got, fairSecond * 107 / 100, 0.001e18);
        uint256 take = got - fairSecond;
        assertApproxEqRel(take, 140e6, 0.01e18);
        assertApproxEqAbs((nav0 - fairSecond) - uint256(vault.netAssets()), take, 1e6);
        assertApproxEqRel(fairAlice - _worth(vault, aliceShares), take * 7 / 8, 0.01e18);
        console2.log("second address put in 2,000, took out (USDC)", got / 1e6);
        console2.log("  taken from the holders who stayed (USDC)", take / 1e6);
    }

    /// @notice The boundary: if bids stand at the pushed mark, the vault's IOC sells the leaver's part there and the
    ///         holders who stay lose nothing. The issue needs the push to be made without bids near the pushed mark
    ///         (asks lifted, last trade high).
    function test_bidsAtPushedMarkLeaveRemainingHoldersWhole() public {
        (OpenVault vault, uint256 aliceShares, uint256 secondShares) = _vaultWithUnleveredLong();
        uint32[] memory markets = _markets(vault);
        uint256 nav0 = uint256(vault.netAssets());
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        int64 size = _size(vault);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 110 / 100);
        uint256 before = usdc.balanceOf(second);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);

        // The push holds while HyperCore runs the queued IOC: a fifth of the position is sold at 27.5.
        _nextBlocks(2);
        assertEq(_size(vault), size - size / 5, "a fifth of the position sold at the pushed mark");
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);

        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        assertTrue(_paid(vault, id));
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id, markets);
        uint256 got = usdc.balanceOf(second) - before;

        // The leaver is still paid at 1.07, but the sale at 27.5 earned the same 140 USDC: the buyer paid it.
        assertApproxEqRel(got, fairSecond * 107 / 100, 0.001e18);
        assertApproxEqAbs(uint256(vault.netAssets()), nav0 - fairSecond, 1e6);
        assertApproxEqAbs(_worth(vault, aliceShares), fairAlice, 1e6);
    }
}

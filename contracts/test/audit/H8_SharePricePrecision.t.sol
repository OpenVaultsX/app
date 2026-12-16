// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title  H-8: the share price is an integer with few digits; at a price of a few wei a deposit loses up to half.
/// @notice The share price is NAV x 1e30 / supply, an integer (contracts/src/OpenVaultBase.sol:378). Nothing sets a
///         lower bound on it (contracts/src/OpenVaultQueue.sol:50-77). A deposit is minted at the price rounded down
///         (OpenVaultQueue.sol:61) and a withdrawal is paid at the price rounded down (OpenVaultQueue.sol:96). Once
///         the price is P wei, a loss of a single unit of price takes it to P - 1, and every holder is paid one part
///         in P less than the shares were minted for. At P = 2 that is half.
///
///         Steps (strict vault as the site's form creates it: drawdown stop off, contracts/src/OpenVaultBase.sol:341,
///         web/components/CreateVaultForm/formMath.ts:35-36; platform entry fee 5 bps):
///           1. The leader, alone in the vault, loses their own money five times (the 1,000 USDC seed and four
///              deposits of 1,000 USDC, each time down to 0.25 USD), then leaves the NAV at a price of exactly 2 wei.
///           2. Alice deposits 20,000 USDC. Her shares are worth 19,990 (20,000 less the 5 bps platform fee).
///           3. The leader places one order inside the band and closes it again. The fills cost 0.60 USD; the price
///              slips from 2 wei to 1 wei.
///           4. Alice withdraws everything and receives 9,995.00 USDC: exactly half of 19,990.
///           5. The leader withdraws their shares and receives the other half: 9,994.69 USDC, against 5,000 USDC of
///              their own money lost in step 1.
///         Alternatively the leader stops the vault: the final price is rounded down the same way (:439), Alice is
///         paid 9,995 and 9,994.66 USDC stays in the contract with nothing owed against it.
///
///         Loss by price level (same steps, the leader stops the price at P instead of 2): one part in P, that is
///         50% at 2 wei, 33.33% at 3, 10% at 10, 1% at 100, 0.1% at 1,000.
///
///         Second effect at the same state: once the supply is above 2^128, a withdrawal that waits for closes stores
///         its fraction as (uint128(shares), uint128(supply)) with no range check (OpenVaultQueue.sol:147). Both
///         numbers are silently cut to 128 bits and the later close sizes by the cut fraction, not shares / supply.
///         In the test a withdrawal of 30% of the supply stores a fraction above 1 and closes the whole position.
///
/// @dev    The leader's losses are set on the simulator's perp balance (`_setPerpBalance`): how the leader loses the
///         money is not what is tested, only what the contract does with the state afterwards. This finding does not
///         depend on HyperCore behaviour; it is HyperEVM integer arithmetic. Deposits, orders, withdrawals, the stop
///         and the distribution are plain calls.
contract H8SharePricePrecisionTest is VaultTestBase {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant SCALE = 1e30;
    uint64 internal constant PX = 25e8;
    uint256 internal constant PUT = 20_000e6;
    uint256 internal constant NET = PUT - PUT * 5 / BPS;

    OpenVault internal vault;
    uint256 internal leaderSpent;

    function setUp() public override {
        super.setUp();
        deal(address(usdc), leader, 1_000_000e6);
        deal(address(usdc), alice, 1_000_000e6);
        vm.prank(owner);
        factory.setPlatformEntryFee(5);

        uint256 before = usdc.balanceOf(leader);
        vault = _siteVault();

        // The leader loses the seed and four deposits of 1,000 USDC, each time down to 0.25 USD. Nobody else is in.
        for (uint256 round = 0; round < 4; round++) {
            _setPerpBalance(vault, 250_000);
            _deposit(vault, leader, 1000e6);
        }
        // After the fifth loss the leader leaves just enough for a price of 2 wei: about half a dollar.
        _setPerpBalance(vault, uint64(2 * vault.totalSupply() / SCALE + 1));
        leaderSpent = before - usdc.balanceOf(leader);
        assertEq(vault.sharePrice(), 2, "the share price is 2 wei");
        assertLt(uint256(vault.netAssets()), 10e6);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Strict, no entry or close fee, no lock-up, band 1%, order cap 50%, drawdown stop off (100%).
    function _siteVault() internal returns (OpenVault created) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 2000;
        p.entryFeeBps = 0;
        p.closeFeeBps = 0;
        p.closeSlippageBps = 100;
        p.minLeaderShareBps = 0;
        p.maxDrawdownBps = 10_000;
        p.priceBandBps = 100;
        p.maxOrderNotionalBps = 5000;
        p.lockupSeconds = 0;
        p.liquidityBufferBps = 0;
        created = _createVault(p);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(created), HYPE_PERP, 5);
    }

    function _val(address holder) internal view returns (uint256) {
        return Math.mulDiv(vault.balanceOf(holder), vault.sharePrice(), SCALE);
    }

    /// @dev Anyone processes every unpaid withdrawal until the queue is empty.
    function _drive() internal {
        for (uint256 round = 0; round < 8; round++) {
            bool open;
            uint256 next = vault.nextWithdrawalId();
            for (uint256 id = vault.payHead(); id < next; id++) {
                if (vault.withdrawal(id).paid) continue;
                open = true;
                vm.prank(keeper);
                try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
            }
            if (!open && next == vault.nextWithdrawalId()) return;
            _nextBlocks(2);
            vm.warp(block.timestamp + vault.CLOSE_RETRY_DELAY());
        }
    }

    /// @dev `who` withdraws all shares and the queue is driven until paid. Returns the USDC received.
    function _exitAll(address who) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(who);
        uint256 all = vault.balanceOf(who);
        vm.prank(who);
        uint256 id = vault.withdraw(all, 0, new uint32[](0));
        _drive();
        assertTrue(_paid(vault, id));
        got = usdc.balanceOf(who) - before;
    }

    /// @dev Alice deposits 20,000 USDC at a price of `level` wei, then the leader opens and closes one 2,000 USD HYPE
    ///      position inside the band and the size cap. The fills cost the vault 1.5 bps each, 0.60 USD in all.
    function _depositThenOneRoundTrip(uint256 level) internal {
        uint256 seen = vault.sharePrice();
        vm.prank(alice);
        vault.deposit(PUT, seen * 101 / 100);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        assertEq(vault.sharePrice(), level);

        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 80e8, false, 3, 0);
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 80e2, "filled");
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, PX, 80e8, true, 3, 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 0, "closed again");
    }

    // ------------------------------------------------------------------ tests

    /// @notice At a price of 2 wei, one ordinary order halves a 20,000 USDC deposit: Alice receives 9,995.00 and the
    ///         leader withdraws the other half with shares that were worth half a dollar before her deposit.
    function test_depositAtTwoWeiPricePaysHalfAndLeaderCollectsTheRest() public {
        uint256 leaderBefore = usdc.balanceOf(leader);
        _depositThenOneRoundTrip(2);
        // Right after her deposit her shares read 19,990; the price is now one wei lower.
        uint256 nav = uint256(vault.netAssets());
        emit log_named_decimal_uint("vault NAV after the leader's order    ", nav, 6);
        assertGt(nav, PUT - 12e6, "the vault lost under 12 USD: platform fee and 0.60 USD of fills");
        assertEq(vault.sharePrice(), 1, "the price slipped from 2 to 1 wei");
        assertLt(_val(alice), PUT / 2, "her shares read half");

        uint256 aliceGot = _exitAll(alice);
        emit log_named_decimal_uint("alice put in                          ", PUT, 6);
        emit log_named_decimal_uint("alice received                        ", aliceGot, 6);
        assertEq(aliceGot, NET / 2, "exactly half of the 19,990 her shares were minted for");
        assertEq(aliceGot, 9_995e6);

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        uint256 leaderGot = _exitAll(leader);
        emit log_named_decimal_uint("leader withdraws                      ", leaderGot, 6);
        emit log_named_decimal_uint("leader's own money lost beforehand    ", leaderSpent, 6);
        assertEq(usdc.balanceOf(leader) - leaderBefore, leaderGot);
        assertGt(leaderGot, 9_990e6, "the other half of alice's deposit");
        assertGt(leaderGot, leaderSpent + 4_900e6, "more than the whole preparation cost");
    }

    /// @notice If the leader stops the vault instead, the final price rounds down the same way
    ///         (OpenVaultQueue.sol:439): Alice is paid half and the other half stays in the contract, owed to nobody.
    function test_stopPaysHalfAndLeavesTheRestInTheContract() public {
        uint256 aliceBefore = usdc.balanceOf(alice);
        _depositThenOneRoundTrip(2);
        _stop(vault);
        _distributeAll(vault, 10);
        assertEq(vault.finalPrice(), 1);
        uint256 aliceGot = usdc.balanceOf(alice) + PUT - aliceBefore;
        emit log_named_decimal_uint("alice is paid by the distribution     ", aliceGot, 6);
        emit log_named_decimal_uint("left in the contract, owed to nobody  ", usdc.balanceOf(address(vault)), 6);
        assertEq(aliceGot, NET / 2);
        assertGt(usdc.balanceOf(address(vault)), 9_990e6);
        assertEq(vault.totalOwed(), 0);
        assertEq(vault.totalUnclaimed(), 0);
        assertEq(vault.distributeCursor(), vault.holderCount());
    }

    /// @notice The loss is rounding, not a loss of money: with a few cents sent to the vault first, so the price is 2
    ///         wei again, the same shares pay the full 19,990.
    function test_fewCentsBackToTheIntegerPaysInFull() public {
        uint256 aliceBefore = usdc.balanceOf(alice);
        _depositThenOneRoundTrip(2);
        assertEq(vault.sharePrice(), 1);

        uint256 missing = 2 * vault.totalSupply() / SCALE + 1 - uint256(vault.netAssets());
        emit log_named_decimal_uint("USDC missing for a price of 2 wei     ", missing, 6);
        assertLt(missing, 1e6);
        vm.prank(alice);
        usdc.transfer(address(vault), missing);
        assertEq(vault.sharePrice(), 2);

        _exitAll(alice);
        assertEq(usdc.balanceOf(alice) + PUT + missing - aliceBefore, NET, "everything her shares were minted for");
    }

    /// @notice Loss by price level: the leader stops the price at P wei instead of 2, then the same deposit, order and
    ///         exit. Alice loses one part in P of 19,990: 50% at 2, 33.33% at 3, 10% at 10, 1% at 100, 0.1% at 1,000.
    function test_lossByPriceLevelIsOnePartInP() public {
        uint256[5] memory levels = [uint256(2), 3, 10, 100, 1000];
        for (uint256 i = 0; i < levels.length; i++) {
            uint256 snapshot = vm.snapshotState();
            uint256 level = levels[i];
            _setPerpBalance(vault, uint64(level * vault.totalSupply() / SCALE + 1));
            assertEq(vault.sharePrice(), level);
            uint256 aliceBefore = usdc.balanceOf(alice);
            _depositThenOneRoundTrip(level);
            assertEq(vault.sharePrice(), level - 1, "one unit down");
            _exitAll(alice);
            uint256 got = usdc.balanceOf(alice) + PUT - aliceBefore;
            emit log_named_uint("price, wei          ", level);
            emit log_named_decimal_uint("  19,990 pays       ", got, 6);
            emit log_named_decimal_uint("  lost, percent     ", (NET - got) * 1e4 / NET, 2);
            assertApproxEqAbs(NET - got, NET / level, 2, "one part in P");
            vm.revertToState(snapshot);
        }
    }

    /// @notice Two rounds of "nearly everything lost, then a deposit of a million" take the supply past 2^128. A
    ///         withdrawal that has to wait for closes then stores its fraction cut to 128 bits
    ///         (OpenVaultQueue.sol:147), and the close that follows sizes by the cut fraction, not by shares / supply.
    function test_supplyAboveUint128CutsTheStoredCloseFraction() public {
        address carol = makeAddr("carol");
        address dave = makeAddr("dave");
        deal(address(usdc), leader, 50_000_000e6);
        deal(address(usdc), carol, 50_000_000e6);
        deal(address(usdc), dave, 50_000_000e6);

        vm.prank(owner);
        factory.setPlatformEntryFee(0);
        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 0;
        p.entryFeeBps = 0;
        p.closeFeeBps = 0;
        p.minLeaderShareBps = 0;
        p.lockupSeconds = 0;
        p.closeSlippageBps = 100;
        p.maxDrawdownBps = 10_000;
        OpenVault agentVault = _createVault(p);
        _approveVault(agentVault, carol);
        _approveVault(agentVault, dave);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(agentVault), HYPE_PERP, 5);

        _deposit(agentVault, leader, 9000e6);
        _setPerpBalance(agentVault, 7);
        _deposit(agentVault, carol, 1_000_000e6);
        assertLt(agentVault.totalSupply(), type(uint128).max, "one round stays under 2^128");

        _setPerpBalance(agentVault, 1e6);
        _deposit(agentVault, dave, 1_000_000e6);
        uint256 supply = agentVault.totalSupply();
        emit log_named_uint("supply after the second round", supply);
        assertGt(supply, type(uint128).max, "past 2^128");

        // A 4.5x long, so free USDC cannot pay dave's withdrawal and it waits for closes.
        _openHypeLong(agentVault, 180_000e8);
        _nextBlocks(agentVault.CORE_CREDIT_BLOCKS());
        int64 sziBefore = PrecompileLib.position(address(agentVault), HYPE_PERP).szi;
        assertEq(sziBefore, 180_000e2);

        // Three tenths of dave's shares (a half would hide the cut: both cut numbers would still divide to a half).
        uint256 shares = agentVault.balanceOf(dave) * 3 / 10;
        supply = agentVault.totalSupply();
        vm.prank(dave);
        uint256 id = agentVault.withdraw(shares, 0, new uint32[](0));
        Withdrawal memory w = agentVault.withdrawal(id);
        assertFalse(w.paid);
        assertEq(w.round, 1);
        assertEq(uint256(w.closeNum), shares % 2 ** 128, "numerator cut to 128 bits");
        assertEq(uint256(w.closeDen), supply % 2 ** 128, "denominator cut to 128 bits");
        emit log_named_uint("intended fraction closed, bps", shares * BPS / supply);
        emit log_named_uint("stored numerator             ", w.closeNum);
        emit log_named_uint("stored denominator           ", w.closeDen);

        // The call that names the market closes by the stored fraction.
        _nextBlocks(2);
        uint32[] memory markets = new uint32[](1);
        markets[0] = HYPE_PERP;
        vm.prank(keeper);
        agentVault.closeFor(id, markets);
        _nextBlocks(2);
        int64 sziAfter = PrecompileLib.position(address(agentVault), HYPE_PERP).szi;
        uint256 closedBps = uint256(uint64(sziBefore - sziAfter)) * BPS / uint256(uint64(sziBefore));
        uint256 intended = shares * BPS / supply;
        emit log_named_uint("position closed, bps         ", closedBps);
        assertEq(intended, 2999, "the withdrawal is 30% of the supply");
        assertGt(w.closeNum, w.closeDen, "the stored fraction is above 1");
        assertEq(closedBps, BPS, "the whole position is closed instead of 30%");
    }
}

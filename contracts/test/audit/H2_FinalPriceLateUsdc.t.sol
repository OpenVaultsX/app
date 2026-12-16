// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-2. The final price after a stop is fixed once; USDC that HyperCore still holds or returns later is paid
///        to nobody.
/// @notice What the tests show
///         After a stop, `distribute` calls `_fixFinalPrice`, which fixes the price every share is burned at as soon as
///         `onlyDust` is true and one funds request asks HyperCore for less than 1 USDC. A funds request asks only for
///         FREE USDC (spot `total - hold`, plus withdrawable perp margin). Neither check sees money that still belongs
///         to the vault but is not free yet:
///         - USDC held by resting spot bids (`hold` of the spot balance). The NAV counts it (spot `total`), the funds
///           request skips it, and the stop cancels only the orders its caller lists;
///         - equity in an untracked Hyperliquid vault that `recover` is waiting to pull out after the lock;
///         - an untracked spot token that `sellUntrackedSpot` sells a quarter per step after the stop.
///         Every share is burned at the price without that money. When it later reaches the vault, all shares except
///         the dead shares are gone, nothing is owed, and no function pays it to anyone: it stays in the contract.
///
///         Where (commit 066aded)
///         - contracts/src/OpenVaultQueue.sol:433-442  `_fixFinalPrice`, fixed once (`finalPrice` is never reset)
///         - contracts/src/OpenVaultQueue.sol:377-390  `_requestFunds`; :382-384 asks only for `total - hold` and
///                                                     `withdrawable`
///         - contracts/src/OpenVaultQueue.sol:397-428  `distribute`
///         - contracts/src/libraries/CoreValuation.sol:52       NAV counts spot USDC `total` (held part included)
///         - contracts/src/libraries/CoreValuation.sol:146-161  `onlyDust` does not look at USDC or untracked balances
///         - contracts/src/OpenVaultOps.sol:204-221    the stop cancels only the orders the caller lists
///         - contracts/src/OpenVaultOps.sol:299-304    `recover`
///         - contracts/src/libraries/CoreRecovery.sol:53-64  `recover` kind 0: reports a locked vault now, withdraws
///                                                           it in a later call
///
///         Simulator: hyper-evm-lib keeps a resting spot order pending but always reports `hold` = 0. The tests with
///         resting bids therefore mock the spot-balance precompile (0x801) for the vault's USDC with the simulator's
///         own `total` and `hold` = the notional of the resting bids, which is what HyperCore reports for an account
///         with open spot buy orders (the contract itself subtracts `hold` as "held by orders" at
///         OpenVaultBase.sol:391-394).
///         The Hyperliquid-vault and untracked-spot tests use no precompile mocks for balances.
contract H2FinalPriceLateUsdcTest is VaultTestBase {
    uint8 internal constant RECOVER_CORE_VAULT = 0;
    uint64 internal constant USDC_TOKEN = 0;
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    uint64 internal constant HYPE_SPOT_RAW = 25e6; // 25 USD
    uint64 internal constant BID_PX = 24.8e8; // 0.8% under the oracle, inside the 1% band: the bid rests

    address internal hlVault = makeAddr("hlVault");
    address internal outsider = makeAddr("outsider");

    uint256 internal resting; // USDC (6 decimals) held by the vault's resting bids

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _allowHypeSpot() internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        _nextBlocks(1);
    }

    /// @dev Strict vault listing the HYPE perp and the HYPE/USDC spot pair; alice deposits 50,000, bob 30,000.
    function _strictSpotVault(uint16 performanceFeeBps) internal returns (OpenVault vault) {
        _allowHypeSpot();
        VaultParams memory params = _params(TradingMode.Strict);
        params.performanceFeeBps = performanceFeeBps;
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        vault = _createVault(params);
        _deposit(vault, alice, 50_000e6);
        _deposit(vault, bob, 30_000e6);
    }

    /// @dev What HyperCore reports for the vault's spot USDC while its bids rest: the same total, `hold` = their USDC.
    function _holdAsHyperCoreWould(OpenVault vault) internal {
        uint64 total = hyperCore.readSpotBalance(address(vault), USDC_TOKEN).total;
        uint64 hold = uint64(resting * 100);
        assertLe(hold, total, "the bids cannot hold more than the account has");
        vm.mockCall(
            HLConstants.SPOT_BALANCE_PRECOMPILE_ADDRESS,
            abi.encode(address(vault), USDC_TOKEN),
            abi.encode(PrecompileLib.SpotBalance({total: total, hold: hold, entryNtl: 0}))
        );
    }

    /// @dev The orders are cancelled: HyperCore releases the hold (the mock goes; the oracle mock is restored).
    function _releaseHold() internal {
        vm.clearMockedCalls();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev The leader moves `usd` of perp margin to spot and rests it in GTC bids under the market, each within the
    ///      per-order cap (maxOrderNotionalBps of the NAV).
    function _restInBids(OpenVault vault, uint64 usd) internal {
        vm.prank(leader);
        vault.moveUsdc(usd, false);
        _nextBlocks(1);
        uint256 left = usd;
        uint128 cloid = 1;
        while (left >= 20e6) {
            uint256 cap = uint256(vault.netAssets()) * vault.maxOrderNotionalBps() / 10_000;
            uint256 notional = left < cap ? left : cap;
            uint64 sz = uint64(notional * 1e10 / BID_PX / 1e6 * 1e6); // whole lots of 0.01 HYPE
            vm.prank(leader);
            vault.placeOrder(HYPE_SPOT_ASSET, true, BID_PX, sz, false, 2, cloid++);
            uint256 used = uint256(sz) * BID_PX / 1e10;
            resting += used;
            left -= used;
        }
        _nextBlocks(1);
        // The market is at 25, the bids at 24.8: nothing was bought, the USDC is still on spot.
        assertEq(hyperCore.readSpotBalance(address(vault), HYPE_TOKEN).total, 0, "no HYPE bought");
        _holdAsHyperCoreWould(vault);
    }

    /// @dev After the final price: every share but the dead shares is burned, nothing is owed, no call pays `stuck`.
    function _assertNobodyCanClaim(OpenVault vault, uint256 stuck, uint256 tolerance) internal {
        assertEq(vault.distributeCursor(), vault.holderCount(), "every holder was paid");
        assertEq(vault.totalSupply(), vault.DEAD_SHARES(), "only the dead shares are left");
        assertEq(vault.totalOwed(), 0, "nothing is owed to anyone");
        vm.prank(keeper);
        assertEq(vault.distribute(100), 0, "distribute has nobody left to pay");
        assertApproxEqAbs(usdc.balanceOf(address(vault)), stuck, tolerance, "the late USDC sits in the vault");
        vm.prank(alice);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.withdraw(1, 0, _none());
        vm.prank(alice);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.claimHeld(alice);
    }

    /// Steps (strict leader, one block):
    /// 1. Strict vault with the HYPE/USDC spot pair; alice 50,000, bob 30,000. The leader withdraws the own 999
    ///    first, so the NAV is about 80,000 and the attack costs the leader nothing.
    /// 2. The leader moves all margin to spot and rests it in GTC bids at 24.8 (market 25), within the order cap.
    ///    The NAV still counts all 80,000; almost all of it is `hold`.
    /// 3. In one block the leader stops the vault with an empty cancel list and calls `distribute(100)`: no position,
    ///    nothing free to ask for, so `finalPrice` = 1 (1e-18 USDC a share). Alice and bob are "paid" 0 USDC and their
    ///    shares are burned; about 80,000 USDC stays on the vault's HyperCore spot account.
    /// 4. The bids are cancelled and anyone brings the USDC to HyperEVM: about 80,000 USDC sits in the vault contract,
    ///    (79,998.16 after HyperCore's transfer fee), `distribute` pays 0, only the dead shares are left.
    function test_restingBidsUsdcWrittenOffByStopAndDistributeInOneBlock() public {
        OpenVault vault = _strictSpotVault(_params(TradingMode.Strict).performanceFeeBps);

        uint256 leaderBefore = usdc.balanceOf(leader);
        uint256 leaderShares = vault.balanceOf(leader);
        vm.prank(leader);
        uint256 own = vault.withdraw(leaderShares, 0, _none());
        _nextBlocks(2);
        vault.processWithdrawal(own, _none());
        assertApproxEqAbs(usdc.balanceOf(leader) - leaderBefore, 999e6, 1e6, "the leader is out, whole");
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);

        uint256 nav = uint256(vault.netAssets());
        assertApproxEqAbs(nav, 80_000e6, 1e6);

        _restInBids(vault, PrecompileLib.withdrawable(address(vault)));
        assertApproxEqAbs(uint256(vault.netAssets()), nav, 1e6, "the NAV still counts all of it");
        assertGt(resting, nav * 999 / 1000, "almost all of it is held by the bids");

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 bobBefore = usdc.balanceOf(bob);
        vm.startPrank(leader);
        vault.triggerEmergency(0, _none(), _none(), new uint64[](0));
        uint256 paid = vault.distribute(100);
        vm.stopPrank();

        assertEq(paid, 2, "alice and bob were processed");
        assertEq(vault.finalPrice(), 1, "final price: 1e-18 USDC a share");
        assertEq(vault.balanceOf(alice), 0, "alice's shares are burned");
        assertEq(vault.balanceOf(bob), 0, "bob's shares are burned");
        assertEq(usdc.balanceOf(alice), aliceBefore, "alice got nothing for 50,000");
        assertEq(usdc.balanceOf(bob), bobBefore, "bob got nothing for 30,000");
        uint256 stranded = hyperCore.readSpotBalance(address(vault), USDC_TOKEN).total / 100;
        emit log_named_decimal_uint("NAV before the stop             ", nav, 6);
        emit log_named_decimal_uint("still on the vault's HyperCore  ", stranded, 6);
        assertApproxEqAbs(stranded, nav, 1e6);

        _releaseHold();
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(keeper);
        vault.withdrawFromCore(uint64(stranded - 2e6)); // less HyperCore's fee for the transfer
        _nextBlocks(2);
        emit log_named_decimal_uint("USDC in the vault, unclaimable  ", usdc.balanceOf(address(vault)), 6);
        assertEq(vault.finalPrice(), 1);
        _assertNobodyCanClaim(vault, nav, 3e6);
        assertEq(usdc.balanceOf(alice), aliceBefore);
    }

    /// Steps (no bad intent, any caller of `distribute`):
    /// 1. Strict vault, performance fee 0; alice 50,000, bob 30,000 (NAV about 80,999). 24,300 USDC rests in bids,
    ///    an ordinary state for a spot trader. The leader stops with an empty cancel list.
    /// 2. Control (state snapshot): the bids are cancelled before `distribute`; alice is paid about 50,000 and bob
    ///    about 30,000.
    /// 3. Anyone calls `distribute` twice, CORE_CREDIT_BLOCKS + 1 blocks apart, while the bids still rest: the first
    ///    brings the free USDC over, the second fixes the price on it. Alice receives about 34,999.95 of her 50,000
    ///    and bob about 20,999.97 of his 30,000 (70%); about 24,299.78 stays held on HyperCore.
    /// 4. The bids are cancelled and the USDC is brought to HyperEVM: about 24,297.78 USDC sits in the vault and
    ///    nobody can claim it.
    function test_partOfUsdcInRestingBidsLeftOutWhenAnyoneDistributes() public {
        OpenVault vault = _strictSpotVault(0);
        uint256 nav = uint256(vault.netAssets());
        _restInBids(vault, 24_300e6);
        assertApproxEqAbs(uint256(vault.netAssets()), nav, 1e6, "the NAV counts the held USDC");

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _holdAsHyperCoreWould(vault);
        _stop(vault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 bobBefore = usdc.balanceOf(bob);

        // Control: the same stop, the bids cancelled before anyone distributes.
        uint256 snap = vm.snapshotState();
        _releaseHold();
        _distributeAll(vault, 100);
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceBefore, 50_000e6, 5e6, "control: alice is paid in full");
        assertApproxEqAbs(usdc.balanceOf(bob) - bobBefore, 30_000e6, 5e6, "control: bob is paid in full");
        vm.revertToState(snap);
        _holdAsHyperCoreWould(vault); // mocks are not part of the snapshot: the bids still rest

        vm.prank(outsider);
        assertEq(vault.distribute(100), 0, "first call: free USDC asked from HyperCore");
        assertEq(vault.finalPrice(), 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _holdAsHyperCoreWould(vault);
        vm.prank(outsider);
        vault.distribute(100);
        assertGt(vault.finalPrice(), 0, "second call: the price is fixed");

        uint256 aliceGot = usdc.balanceOf(alice) - aliceBefore;
        uint256 stranded = hyperCore.readSpotBalance(address(vault), USDC_TOKEN).total / 100;
        emit log_named_decimal_uint("NAV before the stop             ", nav, 6);
        emit log_named_decimal_uint("alice paid for 50,000           ", aliceGot, 6);
        emit log_named_decimal_uint("bob paid for 30,000             ", usdc.balanceOf(bob) - bobBefore, 6);
        emit log_named_decimal_uint("left on HyperCore under the bids", stranded, 6);
        assertApproxEqAbs(stranded, 24_300e6, 1e6);
        assertLt(aliceGot, 50_000e6 * 71 / 100, "alice gets about 70% of her money");

        _releaseHold();
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(keeper);
        vault.withdrawFromCore(uint64(stranded - 2e6));
        _nextBlocks(2);
        emit log_named_decimal_uint("USDC in the vault, unclaimable  ", usdc.balanceOf(address(vault)), 6);
        assertGt(usdc.balanceOf(address(vault)), 24_000e6, "the late USDC sits in the vault contract");
        _assertNobodyCanClaim(vault, usdc.balanceOf(address(vault)), 0);
        assertEq(usdc.balanceOf(alice) - aliceBefore, aliceGot, "nothing more for alice");
    }

    /// Steps (Agent mode, Hyperliquid vault lock):
    /// 1. Agent-mode vault; alice deposits 10,000 (perp balance about 10,999 with the leader's seed).
    /// 2. The key puts 8,000 into a Hyperliquid vault the leader does not track, locked for one day.
    /// 3. Anyone calls `recover(0, hlVault)`: it stops the vault and, the lock still running, sends nothing yet.
    /// 4. An outsider calls `distribute(0)` twice, CORE_CREDIT_BLOCKS + 1 blocks apart: the price is fixed on the free
    ///    2,999. Alice receives about 2,726.61 for her 10,000; alice and the leader together about 2,999.
    /// 5. A day later `recover` and `withdrawFromCore` bring the 8,000 back to the vault on HyperEVM, where no holder
    ///    is left to receive it (8,000.0003 USDC in the contract).
    function test_recoveredVaultEquityArrivesAfterFinalPrice() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        assertApproxEqAbs(perp, 10_999e6, 1e6);

        uint64 parked = 8000e6;
        _setPerpBalance(vault, perp - parked);
        CoreSimulatorLib.forceVaultEquity(address(vault), hlVault, parked, uint64(block.timestamp + 1 days) * 1000);

        vm.prank(keeper);
        vault.recover(RECOVER_CORE_VAULT, abi.encode(hlVault));
        assertTrue(vault.emergency(), "recover stopped the vault");

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        vault.distribute(0);
        assertEq(vault.finalPrice(), 0, "first call: free USDC asked from HyperCore");
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        vault.distribute(0);
        assertGt(vault.finalPrice(), 0, "second call: the price is fixed without the 8,000");
        vm.prank(keeper);
        vault.distribute(100);

        uint256 alicePaid = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderPaid = usdc.balanceOf(leader) - leaderBefore;
        emit log_named_decimal_uint("final price           ", vault.finalPrice(), 18);
        emit log_named_decimal_uint("alice paid for 10,000 ", alicePaid, 6);
        emit log_named_decimal_uint("leader paid for 999   ", leaderPaid, 6);
        assertApproxEqAbs(alicePaid + leaderPaid, perp - parked, 1e6, "the holders share what was free: 2,999");
        assertApproxEqAbs(alicePaid, 2726.61e6, 0.01e6, "alice: 2,726.61 of 10,000");

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(keeper);
        vault.recover(RECOVER_CORE_VAULT, abi.encode(hlVault));
        _nextBlocks(2);
        assertEq(hyperCore.readPerpBalance(address(vault), 0), parked, "the 8,000 is back on the perp account");
        vm.prank(keeper);
        vault.withdrawFromCore(parked);
        _nextBlocks(2);

        emit log_named_decimal_uint("USDC in the vault, unclaimable", usdc.balanceOf(address(vault)), 6);
        _assertNobodyCanClaim(vault, parked, 1e3);
        assertEq(usdc.balanceOf(alice) - aliceBefore, alicePaid, "alice got nothing more");
    }

    /// Steps (Agent mode, untracked spot token sold after the stop):
    /// 1. Agent-mode vault, drawdown stop off; alice deposits 10,000. The key spent 8,000 USDC on 320 HYPE, a token
    ///    the vault does not track, so the NAV values it at 0.
    /// 2. The leader stops the vault; `sellUntrackedSpot` sells the first quarter (80 HYPE, 2,000 USDC) in the
    ///    same block.
    /// 3. An outsider calls `distribute(0)` twice, CORE_CREDIT_BLOCKS + 1 blocks apart: the price is fixed at about
    ///    0.4544 USDC a share (the 4,999 that is free over about 11,000 shares). Alice receives about 4,544.23 for
    ///    her 10,000.
    /// 4. The sales go on, a quarter per EMERGENCY_STEP_DELAY; 18 sales fetch about 5,963.36 USDC, which anyone
    ///    brings to HyperEVM and nobody can claim.
    function test_untrackedSpotSoldAfterFinalPrice() public {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
        VaultParams memory params = _params(TradingMode.Agent);
        params.maxDrawdownBps = 10_000;
        OpenVault vault = _createVault(params);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp - 8000e6);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 320e8);

        _stop(vault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);
        vm.prank(keeper);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        vault.distribute(0);
        assertEq(vault.finalPrice(), 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        vault.distribute(0);
        assertGt(vault.finalPrice(), 0, "the price is fixed after the first quarter only");
        vm.prank(keeper);
        vault.distribute(100);

        uint256 alicePaid = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderPaid = usdc.balanceOf(leader) - leaderBefore;
        emit log_named_decimal_uint("final price           ", vault.finalPrice(), 18);
        emit log_named_decimal_uint("alice paid for 10,000 ", alicePaid, 6);
        assertApproxEqAbs(alicePaid + leaderPaid, 4999e6, 1e6, "the free margin and the first quarter only");
        assertApproxEqAbs(alicePaid, 4544.23e6, 0.01e6, "alice: 4,544.23 of 10,000");

        uint256 steps;
        for (uint256 i = 0; i < 40; i++) {
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
            vm.prank(keeper);
            try vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT) {
                steps++;
            } catch {
                break;
            }
            _nextBlocks(1);
        }
        uint64 proceeds = hyperCore.readSpotBalance(address(vault), USDC_TOKEN).total / 100;
        emit log_named_uint("sales after the price ", steps);
        emit log_named_decimal_uint("USDC they fetched     ", proceeds, 6);
        assertGt(proceeds, 5900e6, "nearly 6,000 USDC of the depositors' money");

        vm.warp(block.timestamp + vault.FUNDS_REQUEST_DELAY());
        vm.prank(keeper);
        vault.withdrawFromCore(proceeds);
        _nextBlocks(2);
        emit log_named_decimal_uint("USDC in the vault, unclaimable", usdc.balanceOf(address(vault)), 6);
        _assertNobodyCanClaim(vault, proceeds, 1e3);
        assertEq(usdc.balanceOf(alice) - aliceBefore, alicePaid, "alice got nothing more");
    }
}

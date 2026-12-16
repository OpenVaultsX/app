// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @dev Stand-in for HyperCore's position precompile (0x813) as the Hyperliquid docs describe a call on an invalid
///      asset: it returns an error and consumes all gas passed into the call frame. For the one refused input it
///      executes INVALID (burns all gas it was given); every other input is delegated to the simulator's own
///      precompile code, so all other reads stay as the simulator answers them.
contract H10Position2Refuses {
    address internal immutable SIM;
    bytes32 internal immutable REFUSED;

    constructor(address sim, address user, uint32 perp) {
        SIM = sim;
        REFUSED = keccak256(abi.encode(user, perp));
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (keccak256(data) == REFUSED) {
            assembly {
                invalid()
            }
        }
        (bool ok, bytes memory out) = SIM.delegatecall(data);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
        return out;
    }
}

/// @title H-10: an unknown HyperCore perp id in a strict vault's market list blocks every close and every stop
/// @notice The factory accepts any main-dex perp id below 10000 in a strict vault's market list without asking
///         HyperCore whether that market exists, and the list cannot be changed after creation. Every strict close
///         and every stop walks the whole list and reads each market's position with no guard. If that read fails
///         for the unknown id, then a withdrawal that must close positions, `processWithdrawal` with closes,
///         `closeFor`, `triggerEmergency` (leader, drawdown or overdue) and `emergencyClose` all revert. Deposits and
///         the leader's orders keep working: they do not walk the list. `distribute` then reverts with
///         `NotEmergency` because no stop can ever happen. The tests call `withdraw` and `triggerEmergency`;
///         `processWithdrawal` and `closeFor` reach the same reads through `_closeOwnMarkets`
///         (contracts/src/OpenVaultQueue.sol:308), `emergencyClose` through `_closeStep` (OpenVaultOps.sol:257).
///
///         Where (commit 066aded):
///         - contracts/src/VaultFactory.sol:332-342: the strict list is only checked to be non-empty.
///         - contracts/src/OpenVaultBase.sol:416-434 `_addMarket`: reads nothing for an id below 10000 (unlike HIP-3
///           dexes, spot pairs and HyperCore vaults, which are read once at listing).
///         - contracts/src/libraries/CoreOrders.sol:119 (`_closePerp` reads the position with no guard), :102
///           (`positionsHash`).
///         - contracts/src/OpenVaultOps.sol:265-289 `_closeStep` (stop and `emergencyClose`).
///         - contracts/src/OpenVaultQueue.sol:331-347 `_closeOwnMarkets` (withdrawals that close).
///
///         HyperCore behaviour assumed: a read of the position precompile (0x813) for a perp id that does not exist
///         reverts and burns all gas passed to it (Hyperliquid docs, "Interacting with HyperCore": precompiles called
///         on invalid inputs such as invalid assets return an error and consume all gas passed into the call frame).
///         This was not checked on a live node for 0x813 and index 9999; one testnet read settles it. The simulator
///         itself answers a zero position for any id, so the tests add this one fact by hand: a `vm.mockCallRevert`
///         for the pair (vault, 9999), or a stand-in precompile that burns all gas. The last test shows that with
///         the simulator as it is (zero position) nothing breaks.
///
///         Steps: a strict vault lists [HYPE, 9999]; Alice deposits 9,000; the leader opens a HYPE long; Alice's
///         full withdrawal reverts; only withdrawals that close nothing (inside 10% of her position a day, from
///         free USDC) are paid; the price falls 25%, past the vault's 20% stop, and the stop call reverts every time;
///         the leader cannot stop the vault either; `distribute` reverts with `NotEmergency`.
contract H10UnknownPerpIdTest is VaultTestBase {
    /// @dev No such perp on the main dex (mainnet lists about 230).
    uint32 internal constant NO_SUCH_PERP = 9999;
    uint64 internal constant PX = 25e8;

    function _strictVault(bool withUnknown) internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxDrawdownBps = 2000; // the vault promises a stop at -20%
        if (withUnknown) {
            params.markets = new uint32[](2);
            params.markets[0] = HYPE_PERP;
            params.markets[1] = NO_SUCH_PERP;
        }
        vault = _createVault(params);
        if (withUnknown) assertTrue(vault.isMarket(NO_SUCH_PERP), "the factory accepted the unknown id");
    }

    /// @dev HyperCore refuses the position read for the unknown id (cheap revert).
    function _positionReadReverts(OpenVault vault) internal {
        vm.mockCallRevert(
            HLConstants.POSITION2_PRECOMPILE_ADDRESS, abi.encode(address(vault), NO_SUCH_PERP), "invalid asset"
        );
    }

    /// @dev HyperCore refuses the position read for the unknown id and burns all gas passed to it.
    function _positionReadBurnsAllGas(OpenVault vault) internal {
        address simCopy = makeAddr("position2-sim-copy");
        vm.etch(simCopy, HLConstants.POSITION2_PRECOMPILE_ADDRESS.code);
        H10Position2Refuses refuses = new H10Position2Refuses(simCopy, address(vault), NO_SUCH_PERP);
        vm.etch(HLConstants.POSITION2_PRECOMPILE_ADDRESS, address(refuses).code);
    }

    /// @dev The leader opens a 9,500 USD HYPE long through the vault's own order path, at 1x so the simulator's
    ///      account value follows the price one to one.
    function _leaderOpensLong(OpenVault vault) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 190e8, false, 3, 0); // 4,750 USD each, under the 50% cap
            _nextBlocks(1);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
    }

    /// @dev A 100 USD HYPE long at 5x (a strict vault cannot set its leverage on HyperCore; 5x is not 1x).
    function _leaderOpensSmallLong(OpenVault vault) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 4e8, false, 3, 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
    }

    function _priceFalls25(OpenVault vault) internal {
        uint64 down = HYPE_ORACLE_RAW * 75 / 100;
        _mockOraclePx(HYPE_PERP, down);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, down);
        _nextBlocks(1);
        assertLt(vault.sharePrice() * 10_000, vault.checkpointPrice() * 8000, "below the 20% drawdown limit");
    }

    /// @notice Main scenario: with a position open, no withdrawal that closes, no drawdown stop, no leader stop,
    ///         no distribution.
    function test_unknownPerpIdBlocksClosingWithdrawalsAndStops() public {
        OpenVault vault = _strictVault(true);
        _positionReadReverts(vault);
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensLong(vault);
        assertEq(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 9500e6);
        uint32[] memory markets = _markets(vault);
        uint32[] memory none = new uint32[](0);
        bytes4 failed = PrecompileLib.PrecompileLib__Position2PrecompileFailed.selector;

        // 1. Alice's withdrawal has to close her share of the position, and the close reverts.
        vm.prank(alice);
        vm.expectRevert(failed);
        vault.withdraw(aliceShares, 0, markets);
        vm.prank(alice);
        vm.expectRevert(failed);
        vault.withdraw(aliceShares / 2, 0, none);

        // 2. What she can take: under 10% of her position a day, and only while free margin covers it.
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares * 4 / 100, 0, markets);
        _nextBlocks(2);
        vault.processWithdrawal(id, none);
        assertTrue(_paid(vault, id), "a withdrawal that closes nothing is paid");
        vm.prank(alice);
        vm.expectRevert(failed);
        vault.withdraw(aliceShares * 8 / 100, 0, markets); // over her 10% for the day: it must close

        // 3. The price falls 25%, past the 20% stop the vault promises. Anyone sights the drawdown for the whole
        //    confirmation time, but the call that would stop the vault reverts in the closing step.
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _priceFalls25(vault);
        uint256 step = vault.PRICE_CONFIRM_DELAY() / 4;
        vm.prank(keeper);
        vault.triggerEmergency(0, markets, none, new uint64[](0));
        for (uint256 i = 0; i < 3; i++) {
            vm.warp(block.timestamp + step);
            vm.prank(keeper);
            vault.triggerEmergency(0, markets, none, new uint64[](0));
        }
        assertFalse(vault.emergency());
        vm.warp(block.timestamp + step);
        vm.prank(keeper);
        vm.expectRevert(failed);
        vault.triggerEmergency(0, markets, none, new uint64[](0));
        assertFalse(vault.emergency(), "the drawdown stop cannot fire");

        // 4. The leader cannot stop it either, so there is never a distribution.
        vm.prank(leader);
        vm.expectRevert(failed);
        vault.triggerEmergency(0, markets, none, new uint64[](0));
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.distribute(10);

        // 5. With the margin now used up, not even a 1% withdrawal goes through.
        vm.prank(alice);
        vm.expectRevert(failed);
        vault.withdraw(aliceShares / 100, 0, markets);
    }

    /// @notice Boundary: with no open position a withdrawal of any size is paid (nothing to close), but the stop
    ///         already reverts. The smallest position (1 HYPE, 25 USD) is enough to block every withdrawal that must
    ///         close, although 99.7% of the vault is free USDC.
    function test_noPositionExitsPaidSmallestPositionBlocks() public {
        OpenVault vault = _strictVault(true);
        _positionReadReverts(vault);
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        uint256 bobShares = _deposit(vault, bob, 9000e6);
        uint32[] memory markets = _markets(vault);
        uint32[] memory none = new uint32[](0);
        bytes4 failed = PrecompileLib.PrecompileLib__Position2PrecompileFailed.selector;

        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, markets);
        _nextBlocks(2);
        vault.processWithdrawal(id, markets);
        assertTrue(_paid(vault, id), "no position: nothing to close, Alice is paid");
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceBefore, 9000e6, 1e6);

        vm.prank(leader);
        vm.expectRevert(failed);
        vault.triggerEmergency(0, none, none, new uint64[](0));

        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 1e8, false, 3, 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 2);
        assertEq(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 25e6);

        vm.prank(bob);
        vm.expectRevert(failed);
        vault.withdraw(bobShares, 0, markets);
        vm.prank(bob);
        vm.expectRevert(failed);
        vault.withdraw(bobShares * 11 / 100, 0, none);
        vm.prank(bob);
        id = vault.withdraw(bobShares * 9 / 100, 0, none);
        _nextBlocks(2);
        vault.processWithdrawal(id, none);
        assertTrue(_paid(vault, id), "inside 10% of his position, from free USDC: paid");
        vm.prank(bob);
        vm.expectRevert(failed);
        vault.withdraw(bobShares * 2 / 100, 0, none); // the day's 10% is used up
    }

    /// @notice The same with the read burning all gas (as the docs describe) and a 5x position: more gas does not
    ///         help, since the refused frame takes 63/64 of whatever is passed.
    function test_positionReadBurningAllGasBlocksAtAnyGas() public {
        OpenVault vault = _strictVault(true);
        _positionReadBurnsAllGas(vault);
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensSmallLong(vault);
        assertGt(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 0, "a position is open");
        uint32[] memory none = new uint32[](0);
        bytes4 failed = PrecompileLib.PrecompileLib__Position2PrecompileFailed.selector;

        vm.prank(alice);
        vm.expectRevert(failed);
        vault.withdraw{gas: 10_000_000}(aliceShares, 0, none);
        vm.prank(alice);
        vm.expectRevert(failed);
        vault.withdraw{gas: 28_000_000}(aliceShares, 0, none);

        vm.prank(leader);
        vm.expectRevert(failed);
        vault.triggerEmergency{gas: 10_000_000}(0, none, none, new uint64[](0));
        assertFalse(vault.emergency());
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.distribute(10);
    }

    /// @notice What is left while margin is free: about 9% of one's position per day, paid from free USDC.
    function test_exitLimitedToTenPercentADay() public {
        OpenVault vault = _strictVault(true);
        _positionReadBurnsAllGas(vault);
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensSmallLong(vault);
        uint32[] memory none = new uint32[](0);

        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares * 9 / 100, 0, none);
        _nextBlocks(2);
        vault.processWithdrawal(id, none);
        assertTrue(_paid(vault, id), "9% paid");

        uint256 left = vault.balanceOf(alice);
        vm.prank(alice);
        vm.expectRevert(PrecompileLib.PrecompileLib__Position2PrecompileFailed.selector);
        vault.withdraw{gas: 10_000_000}(aliceShares * 2 / 100, 0, none);

        vm.warp(block.timestamp + vault.UNCLOSED_WINDOW());
        _nextBlocks(1);
        vm.prank(alice);
        uint256 id2 = vault.withdraw(left * 9 / 100, 0, none);
        _nextBlocks(2);
        vault.processWithdrawal(id2, none);
        assertTrue(_paid(vault, id2), "next day's 9% paid");
    }

    /// @notice Control: the same vault without the unknown id lets Alice close out half and stops on the same
    ///         drawdown.
    function test_sameVaultWithoutUnknownIdStops() public {
        OpenVault vault = _strictVault(false);
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensLong(vault);
        uint32[] memory markets = _markets(vault);
        vm.prank(alice);
        vault.withdraw(aliceShares / 2, 0, markets); // closes her share: accepted
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _priceFalls25(vault);
        vm.prank(keeper);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        _sightUntil(vault, block.timestamp + vault.PRICE_CONFIRM_DELAY());
        assertTrue(vault.emergency(), "stopped");
    }

    /// @notice Control for the assumption: with the simulator as it is (zero position for 9999) the unknown id
    ///         breaks nothing. The issue stands or falls with HyperCore refusing the read for an unknown id.
    function test_simulatorZeroPositionBreaksNothing() public {
        OpenVault vault = _strictVault(true);
        uint256 aliceShares = _deposit(vault, alice, 9000e6);
        _leaderOpensSmallLong(vault);
        uint32[] memory none = new uint32[](0);
        vm.prank(alice);
        vault.withdraw(aliceShares, 0, none);
        _nextBlocks(2);
        vm.prank(leader);
        vault.triggerEmergency(0, none, none, new uint64[](0));
        assertTrue(vault.emergency(), "stopped");
    }
}

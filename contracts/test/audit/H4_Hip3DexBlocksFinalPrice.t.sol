// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {CoreState} from "@hyper-evm-lib/test/simulation/hyper-core/CoreState.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {CoreRecovery} from "../../src/libraries/CoreRecovery.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-4. A tracked HIP-3 dex whose collateral is not USDC blocks the final price for good.
/// @notice What the tests show
///         After a stop, `distribute` fixes the final price only when one funds request asks HyperCore for less than
///         1 USDC. The amount a request "asked for" includes what `_sweepDexes` sends from each tracked HIP-3 dex, and
///         `_sweepDexes` counts what it asked to send (`sent += amount`), whether HyperCore moves it or not. It always
///         sends USDC. HyperCore only moves a dex's own collateral token to or from that dex and drops any other
///         transfer without an error, so on a dex margined in USDH (or USDE, USDT0) the sweep never succeeds.
///         One unit (1.00) of free collateral on such a tracked dex keeps every request at or above 1 USDC:
///         `finalPrice` stays 0, `distribute` returns 0 on every call, and all of the holders' USDC stays in the
///         contract. Nothing else gets it out: withdrawals are closed after a stop, `recover` refuses a tracked dex,
///         and the stop revoked the only key that could move the collateral.
///         The dex gets tracked through `addPerpDex`, which an Agent-mode leader may call with any dex, also after
///         the stop; the unit of collateral can be sent there by anyone through HyperCore `sendAsset`, or be what the
///         key itself left on the dex.
///
///         Where (commit 066aded)
///         - contracts/src/OpenVaultBase.sol:448-459   `_sweepDexes`; :456-457 sends USDC and adds the requested amount
///         - contracts/src/OpenVaultQueue.sol:377-390  `_requestFunds`; :388 adds the sweep to the returned amount
///         - contracts/src/OpenVaultQueue.sol:433-442  `_fixFinalPrice`; :438 returns 0 while the request is >= 1e6
///         - contracts/src/OpenVaultOps.sol:169-173    `addPerpDex` has no `notEmergency`
///         - contracts/src/libraries/CoreRecovery.sol:65-72  `recover` kind 1 refuses a tracked dex
///         - contracts/src/VaultFactory.sol:286-300    `setHip3Dex`: "collateral is USDC" is a comment, not a check
///
///         Simulator: the hyper-evm-lib registry has dex 1 margined in USDC and dex 2 margined in USDH (token 360),
///         and refuses a USDC transfer out of dex 2, as HyperCore does. Nothing is mocked.
contract H4Hip3DexBlocksFinalPriceTest is VaultTestBase {
    uint32 internal constant USDC_DEX = 1;
    uint32 internal constant USDH_DEX = 2;
    uint64 internal constant USDH = 360;
    uint8 internal constant RECOVER_PERP_DEX = 1;

    address internal outsider = makeAddr("outsider");

    function setUp() public override {
        super.setUp();
        hyperCore.registerTokenInfo(
            USDH,
            PrecompileLib.TokenInfo({
                name: "USDH",
                spots: new uint64[](0),
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: address(0),
                szDecimals: 2,
                weiDecimals: 8,
                evmExtraWeiDecimals: 0
            })
        );
    }

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    /// @dev Agent-mode vault, drawdown stop off, alice deposits 10,000 USDC (10,999 with the leader's seed).
    function _agentVault() internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Agent);
        params.maxDrawdownBps = 10_000;
        vault = _createVault(params);
        _deposit(vault, alice, 10_000e6);
    }

    /// @dev The outsider sends `usdh` (8 decimals) from their own HyperCore spot balance to the vault's balance on
    ///      the USDH dex, through HyperCore `sendAsset`.
    function _sendUsdhToVaultDex(OpenVault vault, uint64 usdh) internal {
        CoreSimulatorLib.forceSpotBalance(outsider, USDH, usdh);
        hyperCore.executeSendAsset(
            outsider,
            CoreState.SendAssetAction({
                destination: address(vault),
                subAccount: address(0),
                source_dex: HLConstants.SPOT_DEX,
                destination_dex: USDH_DEX,
                token: USDH,
                amountWei: usdh
            })
        );
    }

    /// @dev Anyone calls `distribute` every CORE_CREDIT_BLOCKS + 1 blocks, `rounds` times; returns holders paid.
    function _press(OpenVault vault, uint256 rounds) internal returns (uint256 paid) {
        for (uint256 i = 0; i < rounds; i++) {
            _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
            vm.prank(keeper);
            paid += vault.distribute(10);
        }
    }

    /// Steps:
    /// 1. Agent-mode vault; alice deposits 10,000 USDC, bob 5,000 USDC. The leader stops the vault.
    /// 2. Control (state snapshot): `distribute` fixes the price and alice is back at her starting 100,000 USDC.
    /// 3. After the stop an outsider sends 1 USDH to the vault's balance on the USDH dex, and the leader calls
    ///    addPerpDex(USDH_DEX), which the stop does not close.
    /// 4. 100 `distribute` calls, CORE_CREDIT_BLOCKS + 1 blocks apart: each pays 0 holders, `finalPrice` stays 0,
    ///    the 1 USDH never moves, and about 15,999 USDC sits in the vault on HyperEVM.
    /// 5. `recover(1, USDH_DEX)` reverts NothingToRecover (tracked dex), `withdraw` reverts EmergencyActive.
    function test_oneUsdhOnDexAddedAfterStopBlocksDistribution() public {
        OpenVault vault = _agentVault();
        _deposit(vault, bob, 5000e6);
        _stop(vault);

        uint256 snap = vm.snapshotState();
        _distributeAll(vault, 10);
        assertGt(vault.finalPrice(), 0, "control: the price is fixed");
        assertApproxEqAbs(usdc.balanceOf(alice), 100_000e6, 1e6, "control: alice has her money back");
        vm.revertToState(snap);

        _sendUsdhToVaultDex(vault, 1e8);
        assertEq(PrecompileLib.accountMarginSummary(USDH_DEX, address(vault)).accountValue, 1e6, "1 USDH on the dex");
        vm.prank(leader);
        vault.addPerpDex(USDH_DEX);

        uint256 aliceBefore = usdc.balanceOf(alice);
        assertEq(_press(vault, 100), 0, "nobody is paid");
        assertEq(vault.finalPrice(), 0, "the final price is never fixed");
        assertEq(vault.distributeCursor(), 0);
        assertEq(usdc.balanceOf(alice), aliceBefore, "alice has received nothing");
        assertEq(
            PrecompileLib.accountMarginSummary(USDH_DEX, address(vault)).accountValue,
            1e6,
            "HyperCore never moved the 1 USDH: each USDC sweep was dropped"
        );
        assertApproxEqAbs(usdc.balanceOf(address(vault)), 15_999e6, 1e6, "all holders' USDC is in the vault");

        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.NothingToRecover.selector, RECOVER_PERP_DEX));
        vault.recover(RECOVER_PERP_DEX, abi.encode(USDH_DEX));
        vm.prank(alice);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.withdraw(1e18, 0, _none());

        // Another hour of closing and calling changes nothing.
        vm.warp(block.timestamp + 1 hours);
        vm.prank(keeper);
        vault.emergencyClose(_none());
        assertEq(_press(vault, 20), 0);
        assertEq(vault.finalPrice(), 0, "still not fixed");
    }

    /// Steps (boundary of the 1e6 check in `_fixFinalPrice`):
    /// 1. Agent-mode vault tracking the USDH dex; alice deposits 10,000 USDC; the leader stops the vault.
    /// 2. 0.99 USDH free on the dex: the price is fixed and every holder is paid within 20 calls.
    /// 3. 1.00 USDH free on the dex: 300 calls, `finalPrice` stays 0, about 10,999 USDC stays in the vault.
    function test_oneUnitBlocksLessDoesNot() public {
        OpenVault vault = _agentVault();
        vm.prank(leader);
        vault.addPerpDex(USDH_DEX);
        _stop(vault);
        uint256 snap = vm.snapshotState();

        CoreSimulatorLib.forcePerpBalance(address(vault), USDH_DEX, 0.99e6);
        _press(vault, 20);
        assertGt(vault.finalPrice(), 0, "0.99 on the dex: the price is fixed");
        assertEq(vault.distributeCursor(), vault.holderCount(), "0.99 on the dex: every holder is paid");
        vm.revertToState(snap);

        CoreSimulatorLib.forcePerpBalance(address(vault), USDH_DEX, 1e6);
        assertEq(_press(vault, 300), 0, "1.00 on the dex: 300 calls, nobody is paid");
        assertEq(vault.finalPrice(), 0);
        assertEq(PrecompileLib.accountMarginSummary(USDH_DEX, address(vault)).accountValue, 1e6, "it never moved");
        assertApproxEqAbs(usdc.balanceOf(address(vault)), 10_999e6, 1e6, "all the USDC sits in the vault");
    }

    /// Steps (no outsider, no bad intent):
    /// 1. Agent-mode vault tracking the USDH dex; alice deposits 10,000 USDC.
    /// 2. The key trades there: 2,000 of the vault's money sits on the dex as USDH margin, counted 1:1 in the NAV.
    /// 3. The vault is stopped (the key is revoked with it). 50 `distribute` calls pay nobody; not only the 2,000 on
    ///    the dex but also the 8,999 USDC already back on HyperEVM stay frozen.
    function test_keysOwnCollateralLeftOnDexFreezesEverything() public {
        OpenVault vault = _agentVault();
        vm.prank(leader);
        vault.addPerpDex(USDH_DEX);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp - 2000e6);
        CoreSimulatorLib.forcePerpBalance(address(vault), USDH_DEX, 2000e6);
        assertApproxEqAbs(vault.netAssets(), 10_999e6, 1e6, "the USDH margin is counted 1:1 in the NAV");

        _stop(vault);
        assertEq(_press(vault, 50), 0, "nobody is paid");
        assertEq(vault.finalPrice(), 0);
        assertApproxEqAbs(usdc.balanceOf(address(vault)), 8999e6, 1e6, "the USDC that came back is frozen too");
    }

    /// Steps (control: the collateral token is the cause, not tracking a dex):
    /// 1. Agent-mode vault tracking the USDC-margined dex 1 with 200 USDC free on it; alice deposits 10,000 USDC.
    /// 2. The vault is stopped; within 20 calls the dex is swept to 0, the price is fixed and alice and the leader
    ///    receive about 11,199 USDC (10,999 plus the 200 from the dex, less the platform's fee part).
    function test_usdcMarginedDexIsSweptAndEveryoneIsPaid() public {
        OpenVault vault = _agentVault();
        vm.prank(leader);
        vault.addPerpDex(USDC_DEX);
        CoreSimulatorLib.forcePerpBalance(address(vault), USDC_DEX, 200e6);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);

        _stop(vault);
        _press(vault, 20);
        assertGt(vault.finalPrice(), 0, "the price is fixed");
        assertEq(vault.distributeCursor(), vault.holderCount(), "every holder is paid");
        uint256 paid = usdc.balanceOf(alice) - aliceBefore + usdc.balanceOf(leader) - leaderBefore;
        assertApproxEqAbs(paid, 11_199e6, 8e6, "10,999 and the 200 from the dex");
        assertEq(PrecompileLib.accountMarginSummary(USDC_DEX, address(vault)).accountValue, 0, "the dex was swept");
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {CoreState} from "@hyper-evm-lib/test/simulation/hyper-core/CoreState.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-4 regression: a HIP-3 dex margined in another token no longer blocks the distribution
/// @notice Audit finding H-4 (commit 066aded): `_sweepDexes` sends USDC from every tracked HIP-3 dex and counted what
///         it asked for as sent. HyperCore moves only a dex's own collateral, so on a dex margined in USDH the sweep
///         never moved anything, and one unit of free collateral there kept every funds request at or above 1 USDC:
///         the final price was never fixed and all of the holders' USDC stayed in the contract. An Agent-mode leader
///         could add such a dex after the stop, and an outsider could put the unit there.
///
///         Fix: `addPerpDex`, `trackSpot` and `trackCoreVault` revert `EmergencyActive` after a stop; the dex sweep is
///         no longer counted as USDC asked for; the distribution runs in rounds, each sharing the USDC on HyperEVM
///         (H-2), so collateral HyperCore will not move cannot hold back what is already there.
///
///         Simulator: the hyper-evm-lib registry has dex 1 margined in USDC and dex 2 margined in USDH (token 360),
///         and refuses a USDC transfer out of dex 2, as HyperCore does. Nothing is mocked.
contract H4Hip3DexBlocksFinalPriceTest is VaultTestBase {
    uint32 internal constant USDC_DEX = 1;
    uint32 internal constant USDH_DEX = 2;
    uint64 internal constant USDH = 360;
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;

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

    /// @notice The outsider route: after the stop an outsider puts 1 USDH on the vault's USDH-dex balance, and the
    ///         leader can no longer track that dex (nor a spot token or a Hyperliquid vault): each reverts
    ///         `EmergencyActive`. The distribution then pays Alice her 10,000 and Bob his 5,000 in full.
    function test_fixed_addPerpDexAfterStopRevertsAndEveryoneIsPaid() public {
        OpenVault vault = _agentVault();
        _deposit(vault, bob, 5000e6);
        _stop(vault);

        _sendUsdhToVaultDex(vault, 1e8);
        assertEq(PrecompileLib.accountMarginSummary(USDH_DEX, address(vault)).accountValue, 1e6, "1 USDH on the dex");
        vm.startPrank(leader);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.addPerpDex(USDH_DEX);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.expectRevert(IOpenVault.EmergencyActive.selector);
        vault.trackCoreVault(makeAddr("hlVault"));
        vm.stopPrank();
        assertEq(_perpDexes(vault).length, 1, "only the main dex is tracked");

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 bobBefore = usdc.balanceOf(bob);
        _distributeAll(vault, 10);
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceBefore, 10_000e6, 1e6, "Alice is paid her 10,000");
        assertApproxEqAbs(usdc.balanceOf(bob) - bobBefore, 5000e6, 1e6, "Bob is paid his 5,000");
        assertEq(vault.distributeCursor(), vault.holderCount(), "every holder paid");
        assertLt(usdc.balanceOf(address(vault)), 2e6, "nothing worth a round left in the vault");
    }

    /// @notice The old boundary of the 1 USDC check: with the USDH dex tracked before the stop, 0.99 and 1.00 USDH of
    ///         free collateral there both let the distribution finish; Alice receives 10,000 either way, and the unit
    ///         HyperCore will not move stays on the dex.
    function test_fixed_oneUnitOnTrackedDexDoesNotBlock() public {
        OpenVault vault = _agentVault();
        vm.prank(leader);
        vault.addPerpDex(USDH_DEX);
        _stop(vault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 snap = vm.snapshotState();

        CoreSimulatorLib.forcePerpBalance(address(vault), USDH_DEX, 0.99e6);
        _distributeAll(vault, 10);
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceBefore, 10_000e6, 1e6, "0.99 on the dex: Alice is paid");
        vm.revertToState(snap);

        CoreSimulatorLib.forcePerpBalance(address(vault), USDH_DEX, 1e6);
        _distributeAll(vault, 10);
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceBefore, 10_000e6, 1e6, "1.00 on the dex: Alice is paid");
        assertEq(vault.distributeCursor(), vault.holderCount(), "every holder paid");
        assertEq(PrecompileLib.accountMarginSummary(USDH_DEX, address(vault)).accountValue, 1e6, "the unit stays");
    }

    /// @notice No outsider: the key left 2,000 of the vault's money as USDH margin on the dex. The 8,999 USDC already
    ///         back is no longer frozen: Alice receives 8,181.65 (10,000 / 10,999 of it) and the leader 817.35. The
    ///         2,000 USDH itself stays on the dex: no contract path moves a non-USDC dex collateral after the stop.
    function test_fixed_keysUsdhCollateralLeftOnDexDoesNotFreezeUsdc() public {
        OpenVault vault = _agentVault();
        vm.prank(leader);
        vault.addPerpDex(USDH_DEX);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp - 2000e6);
        CoreSimulatorLib.forcePerpBalance(address(vault), USDH_DEX, 2000e6);
        assertApproxEqAbs(vault.netAssets(), 10_999e6, 1e6, "the USDH margin is counted 1:1 in the NAV");

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);
        _stop(vault);
        _distributeAll(vault, 10);

        uint256 aliceGot = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderGot = usdc.balanceOf(leader) - leaderBefore;
        emit log_named_decimal_uint("alice paid for 10,000 ", aliceGot, 6);
        emit log_named_decimal_uint("leader paid for 999   ", leaderGot, 6);
        assertApproxEqAbs(aliceGot + leaderGot, 8999e6, 1e6, "the 8,999 USDC back on HyperEVM is paid out");
        assertApproxEqAbs(aliceGot, 8181.65e6, 0.5e6, "Alice: 8,181.65");
        assertEq(PrecompileLib.accountMarginSummary(USDH_DEX, address(vault)).accountValue, 2000e6, "USDH stays");
    }

    /// @notice Control: on the USDC-margined dex 1 the sweep works; the 200 USDC there comes back in a later round and
    ///         Alice, the leader and the FeeRouter (its part of the performance fee) receive 11,199 in all.
    function test_fixed_usdcMarginedDexIsSweptAndEveryoneIsPaid() public {
        OpenVault vault = _agentVault();
        vm.prank(leader);
        vault.addPerpDex(USDC_DEX);
        CoreSimulatorLib.forcePerpBalance(address(vault), USDC_DEX, 200e6);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);

        _stop(vault);
        _distributeAll(vault, 10);
        assertEq(vault.distributeCursor(), vault.holderCount(), "every holder is paid");
        uint256 paid = usdc.balanceOf(alice) - aliceBefore + usdc.balanceOf(leader) - leaderBefore;
        // Alice's gain from the 200 pays the performance fee; the platform's part of it (about 7.27) goes to the
        // FeeRouter.
        uint256 platformPart = usdc.balanceOf(address(feeRouter));
        assertApproxEqAbs(platformPart, 7.27e6, 0.01e6, "platform's part of the performance fee");
        assertApproxEqAbs(paid + platformPart, 11_199e6, 1e6, "10,999 and the 200 from the dex");
        assertEq(PrecompileLib.accountMarginSummary(USDC_DEX, address(vault)).accountValue, 0, "the dex was swept");
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 21: R20-1 by two more doors. The queue's funds request sizes its two CoreWriter actions (perp to
///         spot for what spot lacks, then the whole amount spot to HyperEVM) on the block-start balances (P2). R20-1
///         closed `moveUsdc`; two other actions of the trading key still moved the vault's USDC on HyperCore ahead of
///         the request in its block, and neither was gated by `QueueOwed`:
///         - R21-1 `moveDexUsdc(dex, usd, true)`: main perp to a listed HIP-3 dex. The request's perp-to-spot transfer
///           found the perp short and failed silently (W6), the spot send after it too; `lastFundsRequestBlock` was
///           set. The key moved the USDC back from the dex after the request, in the same block, so at every block
///           start the free USDC was where `_overdue` counts it: no stop, ever.
///         - R21-2 an opening spot buy (`placeOrder`, IOC) within R12-5's gate: the gate checked spot free plus perp
///           withdrawable against the queue's need plus the order, but the order pays from spot alone, and the
///           request's spot send was sized on the block-start spot balance. The key sold the token back after the
///           request in the same block.
///         Both proofs of concept passed on fbe70b8 (alice unpaid after 20 blocks while the keeper processed every
///         block; no stop a day and the grace later). Fixed by one rule (`OpenVaultBase._requireQueuePaid`): while
///         `queueNeed > _cash()` the trading key and the leader may only reduce. `moveUsdc` and `moveDexUsdc` revert
///         `QueueOwed` both ways, and so does every opening order (perp or spot buy), whatever margin is free; reduce-
///         only perp orders, spot sells and cancels go through. The request block itself can still be broken (the
///         queue owes nothing before the request), the next block's request lands.
contract QueueOwedOnlyReducesRegressionTest is VaultTestBase {
    uint32 internal constant DEX = 1;
    uint32 internal constant HIP3_PERP = 10_000;
    uint32 internal constant HIP3_ASSET = 110_000;
    uint64 internal constant HYPE_SPOT_RAW = 25e6;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
    }

    function _spotUsdc(OpenVault vault) internal view returns (uint256) {
        PrecompileLib.SpotBalance memory s = PrecompileLib.spotBalance(address(vault), 0);
        return (s.total - s.hold) / 100;
    }

    function _perpUsdc(OpenVault vault) internal view returns (uint256) {
        return PrecompileLib.withdrawable(address(vault));
    }

    /// @dev What the queue lacks on HyperEVM (what the next request asks for, as `_requestFunds` sizes it).
    function _missing(OpenVault vault) internal view returns (uint256) {
        uint256 cash = vault.idleAssets();
        return vault.queueNeed() > cash ? vault.queueNeed() - cash : 0;
    }

    /*//////////////////////////////////////////////////////////////
                         R21-1: moveDexUsdc
    //////////////////////////////////////////////////////////////*/

    function _hip3Vault() internal returns (OpenVault vault) {
        // The simulator's dex 1 is collateralised in USDC, as a HIP-3 dex the platform would allow is.
        hyperCore.registerDexQuoteToken(DEX, HLConstants.USDC_TOKEN_INDEX);
        vm.mockCall(
            HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS,
            abi.encode(HIP3_PERP),
            abi.encode(PrecompileLib.PerpAssetInfo("xyz:XYZ100", 30, 4, 30, false))
        );
        vm.prank(owner);
        factory.setHip3Dex(DEX, true);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HIP3_ASSET;
        vault = _createVault(params);
        _deposit(vault, alice, 5000e6);
    }

    /// @dev Up to `blocks` blocks of the key trying to park main perp USDC on the dex first in the block (refused
    ///      while the queue is owed), then the keeper processing. Returns whether alice is paid.
    function _keyTriesDexMoves(OpenVault vault, uint256 id, uint256 blocks) internal returns (bool) {
        for (uint256 i = 0; i < blocks && !_paid(vault, id); i++) {
            _nextBlocks(1);
            // (Once the USDC is on HyperEVM the queue is no longer owed, though not paid until the next call.)
            if (_missing(vault) > 0) {
                vm.prank(leader);
                vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
                vault.moveDexUsdc(DEX, 1e6, true);
            }
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        return _paid(vault, id);
    }

    /// FIXED (R21-1): the request block is still sandwiched (the queue owes nothing before alice's request), but the
    /// move back after it reverts `QueueOwed`, as does every later move either way: the dex USDC is swept to the main
    /// dex by the keeper's request and alice is paid within a few blocks.
    function test_fixed_R21_1_moveDexUsdcRefusedWhileTheQueueIsOwed_aliceIsPaid() public {
        OpenVault vault = _hip3Vault();
        uint256 shares = vault.balanceOf(alice);
        assertGt(_perpUsdc(vault), 5900e6, "everything is free margin on the main perp dex");

        uint64 park = uint64(_perpUsdc(vault) - _value(vault, alice) + 1e6);
        vm.prank(leader);
        vault.moveDexUsdc(DEX, park, true);
        uint256 id = _requestWithdrawal(vault, alice, shares);
        assertGt(vault.queueNeed(), vault.idleAssets(), "the queue is owed");
        vm.startPrank(leader);
        vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
        vault.moveDexUsdc(DEX, park, false);
        vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
        vault.moveDexUsdc(DEX, 1e6, true);
        // R20-1's door stays shut too, both ways.
        vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
        vault.moveUsdc(1e6, true);
        vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
        vault.moveUsdc(1e6, false);
        vm.stopPrank();

        assertTrue(_keyTriesDexMoves(vault, id, 8), "alice paid");
        // Paid: the key moves USDC again.
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 1e6, true);
    }

    /// @notice Control: without the key's moves the keeper's request lands and alice is paid in a few blocks.
    function test_R21_1_control_requestLandsWithoutTheMove() public {
        OpenVault vault = _hip3Vault();
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 1e6, true);
        uint256 id = _requestWithdrawal(vault, alice, vault.balanceOf(alice));
        for (uint256 i = 0; i < 6 && !_paid(vault, id); i++) {
            _nextBlocks(1);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertTrue(_paid(vault, id));
    }

    /*//////////////////////////////////////////////////////////////
                      R21-2: an opening spot buy
    //////////////////////////////////////////////////////////////*/

    function _spotVault() internal returns (OpenVault vault) {
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        _nextBlocks(1);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        vault = _createVault(params);
        _deposit(vault, alice, 5000e6);
        // 1000 USDC on spot (spot orders pay from spot), the rest perp margin; the queue owes nothing yet.
        vm.prank(leader);
        vault.moveUsdc(1000e6, false);
        _nextBlocks(2);
        assertGt(_spotUsdc(vault), 900e6, "spot USDC");
    }

    /// FIXED (R21-2): the request block is still sandwiched (the buy runs before the queue is owed) and the sale
    /// after the request goes through (a closing order), but every opening order is refused while the queue is owed,
    /// a spot buy of 25 USDC and a perp opening alike, however much is free on HyperCore: alice is paid.
    function test_fixed_R21_2_openingOrdersRefusedWhileTheQueueIsOwed_aliceIsPaid() public {
        OpenVault vault = _spotVault();
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
        uint256 id = _requestWithdrawal(vault, alice, vault.balanceOf(alice));
        assertGt(vault.queueNeed(), vault.idleAssets(), "the queue is owed");
        // A spot sell only reduces: it goes through.
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, false, 25e8, 1e8, false, 3, 0);

        for (uint256 i = 0; i < 8 && !_paid(vault, id); i++) {
            _nextBlocks(1);
            assertGe(_spotUsdc(vault) + _perpUsdc(vault), _missing(vault), "the free USDC covers the queue");
            // (Once the USDC is on HyperEVM the queue is no longer owed, though not paid until the next call.)
            if (_missing(vault) == 0) break;
            vm.startPrank(leader);
            vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
            vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
            vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
            vault.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
            // Reduce-only perp orders and cancels go through.
            vault.placeOrder(HYPE_PERP, false, 25e8, 1e8, true, 3, 0);
            vault.cancelOrder(HYPE_PERP, 1);
            vm.stopPrank();
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "alice paid");
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
    }

    /// @notice Control: the same vault, the key idle: the keeper's request lands and alice is paid.
    function test_R21_2_control_requestLandsWithoutTheBuy() public {
        OpenVault vault = _spotVault();
        uint256 id = _requestWithdrawal(vault, alice, vault.balanceOf(alice));
        for (uint256 i = 0; i < 6 && !_paid(vault, id); i++) {
            _nextBlocks(1);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertTrue(_paid(vault, id));
    }
}

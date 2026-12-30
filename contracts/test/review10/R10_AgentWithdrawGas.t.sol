// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {ManyMarketsGasBase} from "../utils/ManyMarketsGasBase.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 10, finding 19: an Agent-mode `withdraw` that lists every open market closes each of them in the
///         call. Chain-gas estimate (ManyMarketsGasBase's method) with 10, 20 and 30 perps listed, against the 2.5M
///         budget of a 3M small block (knowledge W9). The site caps the list it sends at AGENT_WITHDRAW_MARKETS
///         (web/lib/config/constants.ts), the count this test holds within the budget.
contract R10_AgentWithdrawGasTest is ManyMarketsGasBase {
    uint32 internal constant OPEN = 30;

    function setUp() public override {
        VaultTestBase.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < OPEN; i++) {
            uint32 perp = HYPE_PERP + i;
            if (i > 0) hyperCore.registerPerpAssetInfo(perp, info);
            perps.push(perp);
        }
        _mockOracles();
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
        for (uint32 i = 0; i < OPEN; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], HYPE_ORACLE_RAW);
            CoreSimulatorLib.forcePerpLeverage(address(vault), perps[i], 5);
            bytes memory order = abi.encode(perps[i], true, uint64(26e8), uint64(40e8), false, uint8(3), uint128(0));
            vm.prank(address(vault));
            (bool ok,) = CORE_WRITER.call(
                abi.encodeWithSignature("sendRawAction(bytes)", _action(HLConstants.LIMIT_ORDER_ACTION, order))
            );
            require(ok);
        }
        _nextBlocks(_creditBlocks() + 1);
        for (uint32 i = 0; i < OPEN; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 4000, "open");
        }
    }

    function _withdrawListing(uint32 count) internal returns (uint256 chain) {
        uint32[] memory list = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            list[i] = perps[i];
        }
        uint256 shares = vault.balanceOf(alice) / 4;
        (chain,) = _estimate(
            string.concat("withdraw listing ", vm.toString(count), " markets"),
            alice,
            abi.encodeCall(OpenVault.withdraw, (shares, 0, WITHDRAW_SLIPPAGE_BPS, list))
        );
        emit log_named_uint(string.concat("chain gas estimate, ", vm.toString(count), " markets"), chain);
    }

    /// @notice Ten markets fit the budget: the count the site sends at most.
    function test_finding19_withdrawListingTenMarkets() public {
        assertLe(_withdrawListing(10), CHAIN_BUDGET, "within the 2.5M budget");
    }

    /// @notice The contract's cap (MAX_WITHDRAW_MARKETS, 12) fits the budget.
    function test_finding19_withdrawListingTwelveMarkets_theCap() public {
        assertEq(vault.MAX_WITHDRAW_MARKETS(), 12);
        assertLe(_withdrawListing(12), CHAIN_BUDGET, "within the 2.5M budget");
    }

    /// @notice Past the cap the request is refused (review 11, R11-1), so no list can outgrow a block.
    function test_finding19_withdrawListingPastTheCap_refused() public {
        uint32 count = uint32(vault.MAX_WITHDRAW_MARKETS()) + 1;
        uint32[] memory list = new uint32[](count);
        for (uint32 i = 0; i < count; i++) {
            list[i] = perps[i];
        }
        uint256 shares = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        vm.expectRevert(IOpenVault.TooMany.selector);
        vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, list);
    }
}

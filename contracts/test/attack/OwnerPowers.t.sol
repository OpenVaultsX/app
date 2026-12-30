// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Platform-owner powers over vaults that already exist, kept as regression tests: each passes when the
///         attack FAILS.
contract OwnerPowersAttackTest is VaultTestBase {
    uint64 internal constant JUNK_SPOT = 999;
    uint64 internal constant JUNK_TOKEN = 777;

    function _junkPair() internal {
        uint64[2] memory pair = [JUNK_TOKEN, uint64(0)];
        vm.mockCall(
            HLConstants.SPOT_INFO_PRECOMPILE_ADDRESS,
            abi.encode(JUNK_SPOT),
            abi.encode(PrecompileLib.SpotInfo("JUNK/USDC", pair))
        );
        vm.mockCall(
            HLConstants.TOKEN_INFO_PRECOMPILE_ADDRESS,
            abi.encode(JUNK_TOKEN),
            abi.encode(PrecompileLib.TokenInfo("JUNK", new uint64[](0), 0, address(0), address(0), 2, 8, 0))
        );
    }

    /// @notice F3 fixed: the owner maps a worthless token's pair to a real perp after a strict vault exists. The
    ///         vault takes only the spot markets it listed at creation, at the oracle it stored then: refused.
    function test_fixed_ownerRemapsSpotOracle_strictVaultRefuses() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.maxDrawdownBps = 10_000;
        OpenVault vault = _createVault(p);
        _deposit(vault, alice, 9000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        _junkPair();

        // 1. Owner maps JUNK/USDC to the HYPE perp oracle, after the vault was created.
        vm.prank(owner);
        factory.setSpotMarket(JUNK_SPOT, HYPE_PERP, true);
        // 2. The leader of the existing vault cannot count JUNK.
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(10_000 + JUNK_SPOT)));
        vault.trackSpot(JUNK_TOKEN, JUNK_SPOT);
        // 3. JUNK sent to the vault's account adds nothing: the leader's 90% is worth 90% of the seed.
        vm.mockCall(
            HLConstants.SPOT_BALANCE_PRECOMPILE_ADDRESS,
            abi.encode(address(vault), JUNK_TOKEN),
            abi.encode(PrecompileLib.SpotBalance(1000e8, 0, 0))
        );
        uint256 before = usdc.balanceOf(leader);
        uint256 shares = vault.balanceOf(leader) * 90 / 100;
        vm.prank(leader);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _nextBlocks(2);
        vault.processWithdrawal(id);
        assertLe(usdc.balanceOf(leader) - before, 900e6, "no more than the leader's own stake");
    }

    /// @notice F3, Agent mode: a pair the owner (re)sets after the vault was created is refused too; pairs set before
    ///         keep working, so the documented flow (the key buys an allowed token, the leader counts it) stays.
    function test_fixed_ownerRemapsSpotOracle_agentVaultRefuses() public {
        _junkPair();
        OpenVault vault = _createVault(TradingMode.Agent);
        vm.prank(owner);
        factory.setSpotMarket(JUNK_SPOT, HYPE_PERP, true);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(10_000 + JUNK_SPOT)));
        vault.trackSpot(JUNK_TOKEN, JUNK_SPOT);

        // A vault created after the mapping takes it.
        _nextBlocks(1);
        OpenVault later = _createVault(TradingMode.Agent);
        vm.prank(leader);
        later.trackSpot(JUNK_TOKEN, JUNK_SPOT);
        assertEq(_trackedSpots(later).length, 1);
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {CoreRecovery} from "../src/libraries/CoreRecovery.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Money an API key moved within the vault's HyperCore account comes back through `recover`, callable by
///         anyone; where only the key could have put it, the vault stops so the key cannot park it again.
contract RecoveryTest is VaultTestBase {
    uint8 internal constant CORE_VAULT = 0;
    uint8 internal constant PERP_DEX = 1;
    uint8 internal constant STAKE = 2;
    uint8 internal constant SUB_ACCOUNT = 3;
    uint8 internal constant LEND = 4;
    uint8 internal constant ACCOUNT_MODE = 5;
    uint8 internal constant SUB_ACCOUNT_DEX = 6;

    address internal otherVault = makeAddr("otherVault");
    address internal subAccount = makeAddr("subAccount");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Agent);
    }

    function _recover(uint8 kind, bytes memory args) internal {
        vm.prank(keeper);
        vault.recover(kind, args);
    }

    function test_untrackedCoreVault_stopsTheVaultAtOnceAndWithdrawsAfterTheLock() public {
        uint64 lockedUntil = uint64(block.timestamp + 1 days) * 1000;
        CoreSimulatorLib.forceVaultEquity(address(vault), otherVault, 300e6, lockedUntil);

        vm.expectEmit(address(vault));
        emit IOpenVault.EmergencyTriggered(keeper, vault.EMERGENCY_KEY_MISUSE());
        _recover(CORE_VAULT, abi.encode(otherVault));
        assertTrue(vault.emergency());
        assertEq(vault.revocations(), 1, "the key is revoked, so it cannot park the money again");

        // Still locked: nothing is sent yet. Once the lock ends, anyone pulls it out.
        vm.warp(block.timestamp + 1 days + 1);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.VAULT_TRANSFER_ACTION, abi.encode(otherVault, false, uint64(300e6)))
        );
        _recover(CORE_VAULT, abi.encode(otherVault));
    }

    function test_trackedCoreVault_isTheLeadersToManage() public {
        vm.prank(leader);
        vault.trackCoreVault(otherVault);
        CoreSimulatorLib.forceVaultEquity(address(vault), otherVault, 300e6, 0);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.TrackedCoreVault.selector, otherVault));
        vault.recover(CORE_VAULT, abi.encode(otherVault));
    }

    function test_nothingThere_reverts() public {
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.NothingToRecover.selector, CORE_VAULT));
        vault.recover(CORE_VAULT, abi.encode(otherVault));
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.NothingToRecover.selector, LEND));
        vault.recover(LEND, "");
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.UnknownKind.selector, uint8(9)));
        vault.recover(9, "");
        assertFalse(vault.emergency());
    }

    function test_staking_isUnstakedAndStopsTheVault() public {
        CoreSimulatorLib.forceStakingBalance(address(vault), 5e8);
        uint64 undelegated = PrecompileLib.delegatorSummary(address(vault)).undelegated;
        assertGt(undelegated, 0);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.STAKING_WITHDRAW_ACTION, abi.encode(undelegated)));
        _recover(STAKE, "");
        assertTrue(vault.emergency());
    }

    function test_lending_isWithdrawnAndStopsTheVault() public {
        PrecompileLib.BorrowLendUserTokenState memory state;
        state.supply.value = 200e8;
        vm.mockCall(
            HLConstants.BORROW_LEND_USER_STATE_PRECOMPILE_ADDRESS,
            abi.encode(address(vault), uint64(0)),
            abi.encode(state)
        );
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.BORROW_LEND_ACTION, abi.encode(uint8(1), uint64(0), uint64(0)))
        );
        _recover(LEND, "");
        assertTrue(vault.emergency());
    }

    function test_hip3Dex_isSweptWithoutStopping() public {
        // Anyone can send USDC to the vault's address on another dex, so finding some there proves nothing.
        CoreSimulatorLib.forcePerpBalance(address(vault), 1, 400e6);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault),
            _action(
                HLConstants.SEND_ASSET_ACTION,
                abi.encode(address(vault), address(0), uint32(1), uint32(0), uint64(0), uint64(400e8))
            )
        );
        _recover(PERP_DEX, abi.encode(uint32(1)));
        assertFalse(vault.emergency());
    }

    function test_subAccount_isPulledBackWithoutStopping() public {
        CoreSimulatorLib.forcePerpBalance(subAccount, 150e6);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault),
            _action(
                HLConstants.SEND_ASSET_ACTION,
                abi.encode(address(vault), subAccount, uint32(0), uint32(0), uint64(0), uint64(150e8))
            )
        );
        _recover(SUB_ACCOUNT, abi.encode(subAccount));
        assertFalse(vault.emergency());
    }

    /// @dev Hyperliquid allows up to 10 sub-accounts (80 with volume). Each is brought back by its own call with its
    ///      address; none of them stops the vault, and one with nothing free reverts.
    function test_manySubAccounts_eachPulledBackByItsOwnCall() public {
        address[] memory subs = new address[](5);
        for (uint256 i = 0; i < subs.length; i++) {
            subs[i] = makeAddr(string(abi.encodePacked("sub", vm.toString(i))));
            CoreSimulatorLib.forcePerpBalance(subs[i], uint64(100e6 * (i + 1)));
        }
        for (uint256 i = 0; i < subs.length; i++) {
            vm.expectEmit(CORE_WRITER);
            emit RawAction(
                address(vault),
                _action(
                    HLConstants.SEND_ASSET_ACTION,
                    abi.encode(address(vault), subs[i], uint32(0), uint32(0), uint64(0), uint64(100e8 * (i + 1)))
                )
            );
            _recover(SUB_ACCOUNT, abi.encode(subs[i]));
        }
        assertFalse(vault.emergency(), "sub-accounts never stop the vault: anyone can send money to one");
        vm.expectRevert(abi.encodeWithSelector(CoreRecovery.NothingToRecover.selector, uint8(SUB_ACCOUNT)));
        _recover(SUB_ACCOUNT, abi.encode(makeAddr("emptySub")));
    }

    /// @dev A sub-account's spot USDC (minus what open orders hold) comes back too, to the vault's perp balance.
    function test_subAccount_spotUsdcPulledBack() public {
        CoreSimulatorLib.forceSpotBalance(subAccount, 0, 80e8);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault),
            _action(
                HLConstants.SEND_ASSET_ACTION,
                abi.encode(address(vault), subAccount, type(uint32).max, uint32(0), uint64(0), uint64(80e8))
            )
        );
        _recover(SUB_ACCOUNT, abi.encode(subAccount));
    }

    /// @dev Margin that positions in the sub-account use stays there: only the free part comes back, and nobody but
    ///      the key can close those positions.
    function test_subAccount_marginInPositionsStaysOut() public {
        // 500 of account value, 300 of it margin for positions: 200 withdrawable.
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(subAccount), abi.encode(uint64(200e6)));
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault),
            _action(
                HLConstants.SEND_ASSET_ACTION,
                abi.encode(address(vault), subAccount, uint32(0), uint32(0), uint64(0), uint64(200e8))
            )
        );
        _recover(SUB_ACCOUNT, abi.encode(subAccount));
        vm.clearMockedCalls();
    }

    /// @dev A sub-account in unified or portfolio mode reads differently: recovering it sets standard mode first.
    function test_subAccount_modeSetBackToStandard() public {
        CoreSimulatorLib.forcePerpBalance(subAccount, 50e6);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.SET_ABSTRACTION_ACTION, abi.encode(subAccount, uint8(1))));
        _recover(SUB_ACCOUNT, abi.encode(subAccount));
    }

    /// @dev A sub-account's free USDC on a HIP-3 dex comes back to the vault's main perp balance.
    function test_subAccount_hip3DexPulledBack() public {
        CoreSimulatorLib.forcePerpBalance(subAccount, 1, 70e6);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault),
            _action(
                HLConstants.SEND_ASSET_ACTION,
                abi.encode(address(vault), subAccount, uint32(1), uint32(0), uint64(0), uint64(70e8))
            )
        );
        _recover(SUB_ACCOUNT_DEX, abi.encode(subAccount, uint32(1)));
        assertFalse(vault.emergency());
    }

    /// @dev USDC the API key borrowed shows in the balance, but the debt comes off the NAV: borrowing cannot lift the
    ///      share price (knowledge R2).
    function test_borrowedUsdcDoesNotRaiseTheNav() public {
        int256 before = vault.netAssets();
        CoreSimulatorLib.forceSpotBalance(address(vault), 0, 500e8); // 500 USDC borrowed onto spot
        PrecompileLib.BorrowLendUserTokenState memory state = PrecompileLib.BorrowLendUserTokenState(
            PrecompileLib.BasisAndValue(500e8, 500e8), PrecompileLib.BasisAndValue(0, 0)
        );
        vm.mockCall(
            HLConstants.BORROW_LEND_USER_STATE_PRECOMPILE_ADDRESS,
            abi.encode(address(vault), uint64(0)),
            abi.encode(state)
        );
        assertEq(vault.netAssets(), before, "cash and debt cancel out");
    }

    function test_accountMode_isSetBackToStandard() public {
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.SET_ABSTRACTION_ACTION, abi.encode(address(vault), uint8(1)))
        );
        _recover(ACCOUNT_MODE, "");
        assertFalse(vault.emergency());
    }

    function test_strictVault_isNotStoppedByRecovery() public {
        OpenVault strict = _createVault(TradingMode.Strict);
        CoreSimulatorLib.forceVaultEquity(address(strict), otherVault, 300e6, 0);
        vm.prank(keeper);
        strict.recover(CORE_VAULT, abi.encode(otherVault));
        assertFalse(strict.emergency(), "no key in strict mode");
    }

    function test_worksAfterTheStop() public {
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        CoreSimulatorLib.forceVaultEquity(address(vault), otherVault, 300e6, 0);
        _recover(CORE_VAULT, abi.encode(otherVault));
    }

    function test_activate_setsStandardAccountMode() public {
        vm.prank(leader);
        OpenVault fresh = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(TradingMode.Agent), SEED)));
        _nextBlocks(1);
        vm.expectEmit(CORE_WRITER);
        emit RawAction(
            address(fresh), _action(HLConstants.SET_ABSTRACTION_ACTION, abi.encode(address(fresh), uint8(1)))
        );
        fresh.activate();
    }

    /// @dev `distribute` and deposits run in OpenVaultHolders (before the referral change of 2026-12-28, in OpenVaultQueue
    ///      and OpenVaultStop); the leader's list functions (`addPerpDex`, `trackSpot`, …) in OpenVaultStop since the
    ///      trading fee (size), the orders in OpenVaultOps.
    function test_opsModule_calledDirectly_doesNothing() public {
        (address holders, address stop, address ops) = (vault.HOLDERS(), vault.STOP(), vault.OPS());
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        OpenVault(payable(holders)).distribute(10);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        OpenVault(payable(stop)).addPerpDex(1);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        OpenVault(payable(ops)).deployToCore();
        vm.expectRevert(IOpenVault.WrongMode.selector);
        OpenVault(payable(stop)).reactivate(HYPE_PERP);
        // A deposit straight into the module: never activated, no HyperCore account.
        vm.expectRevert(IOpenVault.NotActivated.selector);
        OpenVault(payable(holders)).deposit(1e6, type(uint256).max);
    }
}

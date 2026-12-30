// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {Vm} from "forge-std/Vm.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Strict vaults on HIP-3 perps (knowledge H1-H8): only dexes the platform allows; orders banded by the mark,
///         and the mark by the deployer's oracle; payouts sweep free USDC back from it.
contract Hip3Test is VaultTestBase {
    uint32 internal constant DEX = 1;
    /// @dev xyz:XYZ100: precompile index dex*10000 + 0, order asset id 100000 + that.
    uint32 internal constant PERP = 10_000;
    uint32 internal constant ASSET = 110_000;
    /// @dev 26,400.0 with szDecimals 4: raw prices have 6 - szDecimals decimals (live: 26395.0 reads 2639500).
    uint64 internal constant RAW = 2_640_000;
    uint64 internal constant PX = 26_400e8;

    function setUp() public override {
        super.setUp();
        _mockDex(0, 0);
        vm.mockCall(
            HLConstants.PERP_ASSET_INFO_PRECOMPILE_ADDRESS,
            abi.encode(PERP),
            abi.encode(PrecompileLib.PerpAssetInfo("xyz:XYZ100", 30, 4, 30, false))
        );
        vm.mockCall(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(PERP), abi.encode(RAW));
        vm.mockCall(HLConstants.MARK_PX_PRECOMPILE_ADDRESS, abi.encode(PERP), abi.encode(RAW));
    }

    /// @dev The vault's (any account's) state on dex DEX.
    function _mockDex(int64 accountValue, uint64 marginUsed) internal {
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(DEX),
            abi.encode(PrecompileLib.AccountMarginSummary(accountValue, marginUsed, 0, accountValue))
        );
    }

    function _hip3Vault() internal returns (OpenVault) {
        vm.prank(owner);
        factory.setHip3Dex(DEX, true);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = ASSET;
        return _createVault(params);
    }

    function test_onlyDexesThePlatformAllows() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](1);
        params.markets[0] = ASSET;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, ASSET));
        factory.createVault{value: CREATION_FEE}(params, SEED);

        vm.prank(alice);
        vm.expectRevert();
        factory.setHip3Dex(DEX, true);

        OpenVault vault = _hip3Vault();
        assertTrue(vault.isMarket(ASSET));
        // Rule since the list caps were removed: a listed dex counts in the NAV from the vault's first move of USDC
        // to it (or its first order on one of its perps), not from creation.
        assertFalse(_tracksDex(vault), "listed, not yet counted");
        _deposit(vault, alice, 1000e6);
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 100e6, true);
        assertTrue(_tracksDex(vault), "the dex counts in the NAV");
    }

    function _tracksDex(OpenVault vault) internal view returns (bool tracked) {
        uint32[] memory dexes = _perpDexes(vault);
        for (uint256 i = 0; i < dexes.length; i++) {
            if (dexes[i] == DEX) tracked = true;
        }
    }

    function test_orderBandedByMarkAndMarkByOracle() public {
        OpenVault vault = _hip3Vault();
        _deposit(vault, alice, 1000e6);

        vm.prank(leader);
        vault.placeOrder(ASSET, true, PX, 1e6, false, 3, 1); // 0.01 at the mark

        uint64 tooHigh = PX * 102 / 100;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, tooHigh, uint256(PX)));
        vault.placeOrder(ASSET, true, tooHigh, 1e6, false, 3, 2);

        // The deployer moves its oracle 5% away: the mark no longer agrees with it, so no order goes through.
        vm.mockCall(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(PERP), abi.encode(RAW * 105 / 100));
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarkOffOracle.selector, uint256(PX), uint256(PX) * 105 / 100));
        vault.placeOrder(ASSET, true, PX, 1e6, false, 3, 3);
    }

    function test_moveDexUsdc_anyAmountOnlyListedDexes() public {
        OpenVault vault = _hip3Vault();
        _deposit(vault, alice, 3000e6);
        uint64 usd = uint64(uint256(vault.netAssets()) * 9 / 10);

        // No share cap: the platform's dex allowlist is the guard, so most of the vault may go to a listed dex.
        bytes memory args = abi.encode(address(vault), address(0), uint32(0), DEX, uint64(0), uint256(usd) * 100);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.SEND_ASSET_ACTION, args));
        vm.prank(leader);
        vault.moveDexUsdc(DEX, usd, true);

        // A second move in the same block is fine too, and so is the way back.
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 1e6, true);
        args = abi.encode(address(vault), address(0), DEX, uint32(0), uint64(0), uint256(usd) * 100);
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _action(HLConstants.SEND_ASSET_ACTION, args));
        vm.prank(leader);
        vault.moveDexUsdc(DEX, usd, false);

        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(2)));
        vault.moveDexUsdc(2, 1e6, true);

        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.moveDexUsdc(DEX, 1e6, false);
    }

    /// @dev A withdrawal the main dex and spot cannot pay sends the dex's free USDC to the main dex for the next round.
    function test_payoutSweepsFreeUsdcFromTheDex() public {
        OpenVault vault = _hip3Vault();
        uint256 shares = _deposit(vault, alice, 1000e6);
        // The leader moved margin to the dex, so the NAV counts it.
        vm.prank(leader);
        vault.moveDexUsdc(DEX, 1e6, true);
        _nextBlocks(2);
        // Everything of alice's sits on the dex: the main perp dex keeps only the seed.
        _setPerpBalance(vault, 0);
        _mockDex(1000e6, 0);
        vm.recordLogs();
        vm.prank(alice);
        vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool swept;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint24(bytes3(_at(data, 1, 3))) != HLConstants.SEND_ASSET_ACTION) continue;
            (,, uint32 source, uint32 destination,,) =
                abi.decode(_at(data, 4, data.length - 4), (address, address, uint32, uint32, uint64, uint64));
            if (source == DEX && destination == 0) swept = true;
        }
        assertTrue(swept, "free USDC moved from the dex to the main perp dex");
    }

    function _at(bytes memory data, uint256 start, uint256 length) internal pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i = 0; i < length; i++) out[i] = data[start + i];
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {ManyMarketsGasBase} from "../utils/ManyMarketsGasBase.sol";

/// @notice Review 18, R18-1: the walk gas behind MAX_TRACKED_SPOTS (8, both modes now) and MAX_WALKED (32). The M9 vault (chain gas estimated as in
///         ManyMarketsGasBase) holds MAX_ACTIVE perps (30 positions on the main dex, 7 HIP-3 dexes with USDC, 10
///         queued withdrawals) and an outsider pushes `k` listed tokens into the tracked list past MAX_ACTIVE (a gift
///         of just over 1% of the NAV each, then `reactivate`). Every call that walks the account then reads 30 perps
///         and `k` tokens: the deposit, Alice's withdrawal, an order and the stop must stay within 2.5M of the 3M
///         small block.
contract R18SpotCapGasTest is ManyMarketsGasBase {
    /// @dev Spot pairs listed by this vault beyond the base's 10 (FIRST_SPOT + 10 ..).
    uint32 internal constant EXTRA_SPOTS = 30;

    function setUp() public override {
        super.setUp();
        for (uint32 i = SPOTS; i < SPOTS + EXTRA_SPOTS; i++) {
            uint64 index = FIRST_SPOT + i;
            uint64[] memory spots = new uint64[](1);
            spots[0] = index;
            hyperCore.registerTokenInfo(
                index,
                PrecompileLib.TokenInfo({
                    name: "TOKEN",
                    spots: spots,
                    deployerTradingFeeShare: 0,
                    deployer: address(0),
                    evmContract: address(0),
                    szDecimals: 2,
                    weiDecimals: 8,
                    evmExtraWeiDecimals: 0
                })
            );
            hyperCore.registerSpotInfo(
                uint32(index), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [index, uint64(0)]})
            );
            CoreSimulatorLib.setSpotPx(uint32(index), 25e6);
            _allowSpot(index);
            listed.push(10_000 + FIRST_SPOT + i);
        }
    }

    /// @dev Gifts listed token `i` worth just over 1% of the NAV (at least 11 USD) and has an outsider
    ///      `reactivate` it, expecting `err` (0: none).
    function _gift(uint32 i, bytes memory err) internal {
        uint256 usd = uint256(vault.netAssets()) / 99;
        if (usd < 11e6) usd = 11e6;
        CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT + i, uint64(usd * 1e8 / 25e6) + 1);
        vm.prank(keeper);
        if (err.length != 0) vm.expectRevert(err);
        vault.reactivate(10_000 + FIRST_SPOT + i);
    }

    /// @dev `openPerps` positions and `heldSpots` tokens bought by the leader, then an outsider's gifts and
    ///      `reactivate` of other listed tokens while the caps let them in: at most MAX_TRACKED_SPOTS (8) tokens
    ///      (`TooMany` past) and MAX_WALKED (32) assets walked (`TooManyOpen(32)` past); the next gift is refused.
    ///      Then every walking call is measured against the 2.5M budget.
    function _scenario(uint32 openPerps, uint32 heldSpots) internal {
        vault = _build(openPerps, heldSpots);
        uint32 i = heldSpots;
        while (openPerps + _trackedSpots(vault).length < 32 && _trackedSpots(vault).length < 8) {
            _gift(i++, "");
        }
        _gift(
            i,
            openPerps + _trackedSpots(vault).length == 32
                ? abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, uint256(32))
                : abi.encodeWithSelector(IOpenVault.TooMany.selector)
        );
        emit log_named_uint("perps walked", openPerps);
        emit log_named_uint("tokens walked", _trackedSpots(vault).length);
        _nextBlocks(_creditBlocks() + 1);
        _queueWithdrawals(10);
        deal(address(usdc), address(vault), vault.queueNeed());
        _nextBlocks(_creditBlocks() + 1);
        _call("deposit", bob, abi.encodeWithSignature("deposit(uint256,uint256)", 1000e6, type(uint256).max));
        _nextBlocks(_creditBlocks() + 1);
        _call("order", leader, abi.encodeCall(vault.placeOrder, (perps[0], true, LIMIT_PX, 1e8, false, 3, 0)));
        _nextBlocks(_creditBlocks() + 1);
        uint256 shares = vault.balanceOf(alice);
        _call("withdraw", alice, abi.encodeCall(vault.withdraw, (shares, 0, new uint32[](0))));
        _nextBlocks(_creditBlocks() + 1);
        _call("processWithdrawal", keeper, abi.encodeCall(vault.processWithdrawal, (0, new uint32[](0))));
        _call(
            "stop",
            leader,
            abi.encodeCall(vault.triggerEmergency, (0, new uint32[](0), new uint32[](0), new uint64[](0)))
        );
        emit log_named_uint("worst call, chain gas (estimate)", worst);
    }

    /// @notice MAX_ACTIVE perps held and two gifted tokens past it.
    function test_R18_1_maxActivePerpsAndTwoGiftedTokensFit() public {
        _scenario(30, 0);
    }

    /// @notice The worst walk: 24 perps and 6 tokens held, two more tokens gifted: 24 perps and 8 tokens.
    function test_R18_1_worstWalk24PerpsAnd8TokensFits() public {
        _scenario(24, 6);
    }

    /// @notice 22 perps and 8 tokens held (the M9 split): no gifted token gets in (MAX_TRACKED_SPOTS).
    function test_R18_1_m9SplitTakesNoGiftedToken() public {
        _scenario(22, 8);
    }

    /// @notice No perp held: gifts of a draft's many pairs stop at MAX_TRACKED_SPOTS.
    function test_R18_1_giftedTokensStopAtEight() public {
        _scenario(0, 0);
    }
}

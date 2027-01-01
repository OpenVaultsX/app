// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Test, console} from "forge-std/Test.sol";

import {FeeRouter} from "../../src/FeeRouter.sol";
import {OpenVault} from "../../src/OpenVault.sol";
import {OpenVaultHolders} from "../../src/OpenVaultHolders.sol";
import {OpenVaultOps} from "../../src/OpenVaultOps.sol";
import {OpenVaultQueue} from "../../src/OpenVaultQueue.sol";
import {OpenVaultStop} from "../../src/OpenVaultStop.sol";
import {ReferralRouter} from "../../src/ReferralRouter.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {PRICE_SCALE} from "../../src/types/Constants.sol";
import {ReferralShares, TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {
    CoreModel,
    CoreWriterPort,
    DepositWalletPort,
    HypePort,
    MODEL,
    PrecompilePort,
    USDC_EVM
} from "./CoreModel.t.sol";

/// @notice The rehearsal's two wallets, the platform as deployed for it, and HyperCore at the prices of 2026-12-22.
abstract contract RehearsalBase is Test {
    /// @dev The band the rehearsal's withdrawals choose for their closes (2%).
    uint16 internal constant CLOSE_BPS = 200;
    uint32 internal constant BTC = 0;
    uint32 internal constant ETH = 1;
    uint32 internal constant SOL = 5;
    uint32 internal constant HYPE = 159;
    uint32 internal constant NVDA = 110_002;
    uint32 internal constant HYPE_SPOT = 10_107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint256 internal constant CREATION_FEE = 0.0015 ether;
    uint256 internal constant MIN_CORE_GAS = 0.05 ether;
    uint256 internal constant MAX = type(uint256).max;

    CoreModel internal core;
    IERC20 internal usdc = IERC20(USDC_EVM);
    FeeRouter internal feeRouter;
    VaultFactory internal factory;
    VaultAccountFactory internal accounts;

    /// @dev W1 leads, deploys and owns; W2 deposits and is "anyone".
    address internal w1 = makeAddr("W1");
    address internal w2 = makeAddr("W2");
    address internal k1 = makeAddr("K1");
    address internal k2 = makeAddr("K2");

    function setUp() public virtual {
        vm.roll(23_000_000);
        vm.warp(1_798_000_000);
        vm.etch(MODEL, address(new CoreModel()).code);
        core = CoreModel(payable(MODEL));
        core.setGas(2000, 2500);
        bytes memory port = address(new PrecompilePort()).code;
        for (uint160 a = 0x800; a <= 0x813; a++) {
            vm.etch(address(a), port);
        }
        vm.etch(0x3333333333333333333333333333333333333333, address(new CoreWriterPort()).code);
        vm.etch(0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24, address(new DepositWalletPort()).code);
        vm.etch(0x2222222222222222222222222222222222222222, address(new HypePort()).code);
        vm.etch(USDC_EVM, address(new MockUSDC()).code);
        deal(USDC_EVM, MODEL, 1_000_000e6);

        core.addPerp(BTC, "BTC", 5, 40, 20, 450);
        core.addPerp(ETH, "ETH", 4, 25, 20, 450);
        core.addPerp(SOL, "SOL", 2, 20, 20, 450);
        core.addPerp(HYPE, "HYPE", 2, 10, 10, 450);
        core.addPerp(10_002, "xyz:NVDA", 3, 10, 10, 900);
        core.addPair(107, HYPE_TOKEN, "HYPE", 2, 8);
        _prices(10_000);

        feeRouter = new FeeRouter(w1);
        address implementation = address(
            new OpenVault(
                address(new OpenVaultOps()),
                address(new OpenVaultQueue()),
                address(new OpenVaultStop()),
                address(new OpenVaultHolders())
            )
        );
        factory = new VaultFactory(
            implementation,
            w1,
            payable(address(feeRouter)),
            CREATION_FEE,
            MIN_CORE_GAS,
            500,
            1,
            address(0),
            50,
            address(new ReferralRouter(w1, 365 days, 30 days)),
            ReferralShares({creationBps: 5000, entryBps: 10_000, perfBps: 6000, tradeBps: 4000}),
            1
        );
        ReferralRouter referrals = ReferralRouter(factory.referralRouter());
        vm.prank(w1);
        referrals.setFactory(address(factory), true);
        accounts = new VaultAccountFactory(address(new VaultAccount()), w1, address(feeRouter), 1);
        vm.startPrank(w1);
        factory.setSpotMarket(107, HYPE, true);
        factory.setHip3Dex(1, true);
        vm.stopPrank();

        deal(USDC_EVM, w1, 110e6);
        deal(USDC_EVM, w2, 110e6);
        vm.deal(w1, 0.25 ether);
        vm.deal(w2, 0.05 ether);
    }

    /// @dev Every price as read on 2026-12-22, times `bps` / 10000.
    function _prices(uint256 bps) internal {
        _px(BTC, 448_014, 447_769, 447_760, 447_770, bps);
        _px(ETH, 145_070, 144_990, 144_980, 144_990, bps);
        _px(SOL, 566_270, 565_950, 565_950, 565_960, bps);
        _px(HYPE, 635_027, 634_640, 634_630, 634_640, bps);
        _px(10_002, 135_390, 135_390, 135_420, 135_430, bps);
        core.setPair(
            107, uint64(63_505_500 * bps / 10_000), uint64(63_505_000 * bps / 10_000), uint64(63_506_000 * bps / 10_000)
        );
    }

    function _px(uint32 id, uint64 oracle, uint64 mark, uint64 bid, uint64 ask, uint256 bps) internal {
        core.setPerp(
            id,
            uint64(oracle * bps / 10_000),
            uint64(mark * bps / 10_000),
            uint64(bid * bps / 10_000),
            uint64(ask * bps / 10_000)
        );
    }

    /// @dev Size (1e8) worth `usd` (6 decimals) at the mark, rounded down to the lot.
    function _size(uint32 asset, uint256 usd) internal view returns (uint64) {
        if (asset == HYPE_SPOT) {
            (, uint64 mid,,) = core.pairs(107);
            return uint64(usd * 100 / mid * 1e6);
        }
        (, uint8 szDec,,,,, uint64 mark,,,) = core.perps(asset >= 100_000 ? asset - 100_000 : asset);
        return uint64(usd / mark * 10 ** (8 - szDec));
    }

    /// @dev Limit price (1e8), 0.7% past the oracle towards the other side, 5 significant figures.
    function _limit(uint32 asset, bool buy) internal view returns (uint64) {
        uint256 px;
        uint256 dec;
        if (asset == HYPE_SPOT) {
            (,,,,, uint64 oracle,,,,) = core.perps(HYPE);
            (px, dec) = (uint256(oracle) * 1e4, 6);
        } else {
            (, uint8 szDec,,,, uint64 oracle,,,,) = core.perps(asset >= 100_000 ? asset - 100_000 : asset);
            (px, dec) = (uint256(oracle) * 10 ** (2 + szDec), 6 - szDec);
        }
        px = px * (buy ? 10_070 : 9930) / 10_000;
        uint256 unit = 10 ** (8 - dec);
        while (px / unit >= 100_000) unit *= 10;
        return uint64(px / unit * unit);
    }

    /// @dev An opening order worth `usd` that takes the book at once.
    function _open(OpenVault v, uint32 asset, bool buy, uint256 usd) internal {
        _ioc(v, asset, buy, _limit(asset, buy), _size(asset, usd));
    }

    function _next(uint256 n) internal {
        for (uint256 i; i < n; i++) {
            core.endBlock();
            vm.roll(block.number + 1);
            vm.warp(block.timestamp + 1);
        }
    }

    /// @dev The site's defaults with a 100 USDC seed.
    function _params(TradingMode mode, uint32[] memory markets, address key)
        internal
        pure
        returns (VaultParams memory)
    {
        return VaultParams({
            name: "Rehearsal",
            symbol: "RHS",
            mode: mode,
            performanceFeeBps: 2000,
            entryFeeBps: 0,
            closeFeeBps: 0,
            minLeaderShareBps: 0,
            maxDrawdownBps: 10_000,
            priceBandBps: 100,
            maxOrderNotionalBps: 5000,
            initialAgent: key,
            markets: markets,
            lockupSeconds: 0,
            liquidityBufferBps: 0,
            maxExposureBps: 30_000
        });
    }

    function _create(TradingMode mode, uint32[] memory markets, address key, uint256 gasHype)
        internal
        returns (OpenVault v)
    {
        vm.startPrank(w1);
        usdc.approve(address(factory), 100e6);
        v = OpenVault(payable(factory.createVault{value: CREATION_FEE + gasHype}(_params(mode, markets, key), 100e6)));
        vm.stopPrank();
        vm.prank(w2);
        usdc.approve(address(v), MAX);
    }

    function _six() internal pure returns (uint32[] memory m) {
        m = new uint32[](6);
        (m[0], m[1], m[2], m[3], m[4], m[5]) = (BTC, ETH, SOL, HYPE, NVDA, HYPE_SPOT);
    }

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _list(uint32 a) internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = a;
    }

    /// @dev Shares worth `usd` (6 decimals) at the price now.
    function _sharesFor(OpenVault v, uint256 usd) internal view returns (uint256) {
        return usd * PRICE_SCALE / v.sharePrice() + 1;
    }

    function _ioc(OpenVault v, uint32 asset, bool buy, uint64 px, uint64 sz) internal {
        vm.prank(w1);
        v.placeOrder(asset, buy, px, sz, false, 3, 0);
    }

    function _gtc(OpenVault v, uint32 asset, bool buy, uint64 px, uint64 sz, uint128 cloid) internal {
        vm.prank(w1);
        v.placeOrder(asset, buy, px, sz, false, 2, cloid);
    }

    function _step(string memory s) internal pure {
        console.log("");
        console.log(s);
    }

    function _u(int256 x) internal pure returns (string memory) {
        uint256 a = uint256(x < 0 ? -x : x);
        bytes memory f = bytes(vm.toString(a % 1e6 + 1e6));
        f[0] = ".";
        return string.concat(x < 0 ? "-" : "", vm.toString(a / 1e6), string(f));
    }

    function _u(uint256 x) internal pure returns (string memory) {
        return _u(int256(x));
    }

    function _show(OpenVault v) internal view {
        int256 nav = v.netAssets();
        console.log("   NAV %s  price %s  owed %s", _u(nav), _u(v.sharePrice() / 1e12), _u(v.queueNeed()));
        address a = address(v);
        console.log(
            string.concat(
                "   EVM ",
                _u(usdc.balanceOf(a)),
                " | spot ",
                _u(uint256(core.spot(a, 0)) / 100),
                " | perp ",
                _u(int256(core.value(a, 0))),
                " free ",
                _u(uint256(core.free(a, 0))),
                " | xyz ",
                _u(int256(core.value(a, 1))),
                " free ",
                _u(uint256(core.free(a, 1))),
                " | HYPE ",
                _u(uint256(core.spot(a, HYPE_TOKEN)) / 100)
            )
        );
    }

    function _wd(OpenVault v, uint256 id) internal view {
        Withdrawal memory w = v.withdrawal(id);
        console.log("   withdrawal %s: paid %s of %s shares", id, _u(w.paidShares), _u(w.shares));
    }

    /// @dev Whether every share of withdrawal `id` has been paid.
    function _paid(OpenVault vault, uint256 id) internal view returns (bool) {
        Withdrawal memory w = vault.withdrawal(id);
        return w.shares != 0 && w.paidShares == w.shares;
    }
}

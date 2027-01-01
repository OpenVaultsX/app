// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {IOpenVault, IOpenVaultCore, ISpotAllowlist} from "../../src/interfaces/IOpenVault.sol";
import {PRICE_SCALE} from "../../src/types/Constants.sol";
import {PlatformParams, PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @dev The attacker's stand-in for VaultFactory: clones an OpenVault implementation and initializes the clone with
///      any terms. The clone then reads its strict-mode allowlist from this contract, so it answers what it likes.
contract H3CloneDeployer is ISpotAllowlist {
    mapping(uint64 spotIndex => uint32) public spotOracle;

    function hip3Dex(uint32) external pure returns (bool) {
        return false;
    }

    function spotMarketSetAt(uint64) external pure returns (uint64) {
        return 0;
    }

    /// @dev The clone reads its platform parameters from here too; the attacker answers the platform's defaults.
    function tunables() external pure returns (PlatformTunables memory) {
        return PlatformTunables(10e6, 5, 180 days, 10, 0, 30);
    }

    /// @dev The clone reads its closing bands from here too.
    function closeBps(uint32) external pure returns (uint16) {
        return 30;
    }

    function allowSpot(uint64 spotIndex, uint32 oraclePerp) external {
        spotOracle[spotIndex] = oraclePerp + 1;
    }

    function create(
        address implementation,
        VaultParams calldata params,
        PlatformParams calldata platform,
        address leader,
        uint256 seed
    ) external returns (address vault) {
        vault = Clones.clone(implementation);
        IERC20(HLConstants.usdc()).transferFrom(msg.sender, vault, seed);
        IOpenVaultCore(vault).initialize(params, platform, leader, seed);
    }
}

/// @title H-3 regression: what the site relies on to tell a factory vault from a clone
/// @notice Audit finding H-3 (commit 066aded): anyone can clone the platform's implementation (or deploy
///         `new OpenVault(OPS, QUEUE, STOP, HOLDERS)`, which has the same runtime code), initialize it with their own FeeRouter,
///         allowlist and terms outside the factory's bounds, and send a link `/vault/<clone>`. The site opened any
///         address and approved `maxUint256` to it.
///
///         Fix (web side): the vault pages check `factory.isVault(address)` and block deposits and the terminal on any
///         other address, and the site approves (or permits) exactly the amount deposited. The contracts are
///         unchanged here, except that the platform trade fee is gone and `OpenVault` takes three modules.
///
///         These tests pin what the site relies on: `factory.isVault` is false for a self-initialized clone of the
///         implementation, for an implementation the attacker deploys and for a clone of it, and true for every vault
///         the factory created. A clone still runs its own terms when called directly (that is what the site's gate
///         keeps users away from); the tests record those numbers next to the `isVault` check.
contract H3RogueCloneTest is VaultTestBase {
    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    /// @dev web/lib/config/constants.ts: the deposit form allows the price to rise 1% and signs a 30-minute permit.
    uint256 internal constant DEPOSIT_PRICE_ROOM_BPS = 100;
    uint256 internal constant PERMIT_TTL_S = 30 minutes;

    uint64 internal constant JUNK_SPOT = 999;
    uint64 internal constant JUNK_TOKEN = 777;
    uint256 internal constant ROGUE_SEED = 100e6;
    uint256 internal constant VICTIM_WALLET = 50_000e6;
    uint256 internal constant VICTIM_DEPOSIT = 10_000e6;
    /// @dev 0.8% under the 25 USD oracle: inside a 1% band, a buy never fills.
    uint64 internal constant PX = 24.8e8;

    address internal attacker = makeAddr("attacker");
    address internal attackerTreasury = makeAddr("attackerTreasury");
    address internal victim;
    uint256 internal victimKey;
    H3CloneDeployer internal rogue;

    function setUp() public override {
        super.setUp();
        (victim, victimKey) = makeAddrAndKey("victim");
        deal(address(usdc), victim, VICTIM_WALLET);
        deal(address(usdc), attacker, 100_000e6);
        rogue = new H3CloneDeployer();
        vm.prank(attacker);
        usdc.approve(address(rogue), type(uint256).max);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _platform(address feeRouter_, uint32 entryFeePpm) internal view returns (PlatformParams memory) {
        return PlatformParams({
            feeRouter: feeRouter_,
            platformFeeShareBps: 0,
            builder: address(0),
            builderMaxFeeRate: 0,
            platformEntryFeePpm: entryFeePpm,
            referralRouter: address(referralRouter),
            leaderReferrer: address(0),
            referralEntryShareBps: 0,
            referralPerfShareBps: 0,
            leaderReferrerUntil: 0,
            referralTradeShareBps: 0
        });
    }

    /// @dev Strict terms a real factory vault could have: every one inside VaultFactory._validate.
    function _inRangeStrictParams() internal pure returns (VaultParams memory params) {
        params = _params(TradingMode.Strict);
        params.performanceFeeBps = 1000;
        params.priceBandBps = 100;
        params.maxOrderNotionalBps = 5000;
    }

    function _rogueVault(address implementation, VaultParams memory p, PlatformParams memory platform, uint256 seed)
        internal
        returns (OpenVault vault)
    {
        vm.prank(attacker);
        vault = OpenVault(payable(rogue.create(implementation, p, platform, attacker, seed)));
        _nextBlocks(1);
        _start(vault);
        _approveVault(vault, alice);
        _nextBlocks(2);
    }

    /// @dev The deposit the site sends when the wallet has no allowance yet: a permit for exactly `assets` with
    ///      spender = the page's address, then depositWithPermit with maxPrice = price + 1%.
    function _siteDepositWithPermit(address vault, uint256 assets) internal {
        uint256 maxPrice = OpenVault(payable(vault)).sharePrice() * (10_000 + DEPOSIT_PRICE_ROOM_BPS) / 10_000;
        uint256 deadline = block.timestamp + PERMIT_TTL_S;
        bytes32 structHash = keccak256(
            abi.encode(PERMIT_TYPEHASH, victim, vault, assets, IERC20Permit(address(usdc)).nonces(victim), deadline)
        );
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", IERC20Permit(address(usdc)).DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(victimKey, digest);
        vm.prank(victim);
        OpenVault(payable(vault)).depositWithPermit(assets, maxPrice, deadline, v, r, s);
    }

    function _value(OpenVault vault, uint256 shares) internal view returns (uint256) {
        return shares * vault.sharePrice() / vault.PRICE_SCALE();
    }

    /// @notice Every vault the factory creates, in both modes, reads `isVault` true; the implementation it clones
    ///         reads false.
    function test_fixed_factoryVaultsAreVaults() public {
        OpenVault strict = _createVault(TradingMode.Strict);
        OpenVault agentVault = _createVault(TradingMode.Agent);
        assertTrue(factory.isVault(address(strict)), "strict factory vault");
        assertTrue(factory.isVault(address(agentVault)), "agent factory vault");
        assertFalse(factory.isVault(factory.implementation()), "the implementation itself is not a vault");
        assertEq(factory.vaultCount(), 2);
    }

    /// @notice A wallet alone (clone, send seed, initialize) still gets a vault with the official bytecode and terms
    ///         the factory refuses (performance fee 100%, entry fee 20%, close fee 50%, lock-up one year), but
    ///         `factory.isVault` reads false for it, so the site does not open it.
    function test_fixed_selfInitializedCloneIsNotVault() public {
        OpenVault official = _createVault(TradingMode.Agent);
        assertTrue(factory.isVault(address(official)));

        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 10_000;
        p.entryFeeBps = 2000;
        p.closeFeeBps = 5000;
        p.lockupSeconds = 365 days;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "performanceFeeBps"));
        factory.createVault{value: CREATION_FEE}(p, SEED);

        vm.startPrank(attacker);
        address clone = Clones.clone(factory.implementation());
        usdc.transfer(clone, ROGUE_SEED);
        IOpenVaultCore(clone).initialize(p, _platform(attacker, 0), attacker, ROGUE_SEED);
        vm.stopPrank();
        OpenVault vault = OpenVault(payable(clone));

        assertEq(keccak256(clone.code), keccak256(address(official).code), "same proxy bytecode as a factory vault");
        assertEq(vault.OPS(), official.OPS());
        assertEq(vault.QUEUE(), official.QUEUE());
        assertEq(vault.STOP(), official.STOP());
        assertEq(vault.factory(), attacker, "factory = the wallet that called initialize");
        assertFalse(factory.isVault(clone), "the site's gate: not a factory vault");
        assertEq(factory.vaultCount(), 1, "the factory lists only its own vault");
    }

    /// @notice The 9999 bps entry-fee clone is not a vault for the site. Called directly, outside the site, it still
    ///         sends 9,999 of a 10,000 deposit to the attacker: the contracts do not stop it, the `isVault` gate does.
    function test_fixed_entryFeeCloneIsNotVault() public {
        OpenVault clone =
            _rogueVault(factory.implementation(), _params(TradingMode.Agent), _platform(attacker, 999_900), 10e6);
        assertFalse(factory.isVault(address(clone)), "the site blocks deposits to it");

        uint256 attackerBefore = usdc.balanceOf(attacker);
        uint256 maxPrice = clone.sharePrice();
        vm.prank(alice);
        clone.deposit(VICTIM_DEPOSIT, maxPrice);
        assertEq(usdc.balanceOf(attacker) - attackerBefore, 9999e6, "direct call, outside the site: 9,999 taken");
    }

    /// @notice A clone whose terms all sit within the factory caps. Without the trade fee its FeeRouter gets nothing
    ///         from the auditor's unsized reduce-only order; it is still not a vault for the site, and the deposit the
    ///         site sends permits exactly the amount, so no allowance is left for the clone afterwards.
    function test_fixed_inCapsCloneNotVaultAndPermitExact() public {
        VaultParams memory p = _inRangeStrictParams();
        p.maxOrderNotionalBps = 2000;
        PlatformParams memory platform = _platform(attackerTreasury, 0);
        platform.platformFeeShareBps = PLATFORM_FEE_SHARE_BPS;
        OpenVault clone = _rogueVault(factory.implementation(), p, platform, ROGUE_SEED);
        assertLe(clone.platformFeeShareBps(), factory.MAX_PLATFORM_FEE_SHARE_BPS());
        assertLe(clone.lockupSeconds(), factory.MAX_LOCKUP());
        assertFalse(factory.isVault(address(clone)), "the site blocks it");

        _siteDepositWithPermit(address(clone), VICTIM_DEPOSIT);
        assertEq(usdc.allowance(victim, address(clone)), 0, "exact permit: no allowance left to the clone");
        assertEq(usdc.balanceOf(victim), VICTIM_WALLET - VICTIM_DEPOSIT, "only the deposit left the wallet");
        uint256 victimShares = clone.balanceOf(victim);
        uint256 before = _value(clone, victimShares);
        assertApproxEqAbs(before, VICTIM_DEPOSIT, 1e6);

        // The old H-1 order (0.999 x NAV / 10 bps of notional): accepted, but mints nothing.
        uint256 nav = uint256(clone.netAssets());
        uint256 supply = clone.totalSupply();
        vm.prank(attacker);
        clone.placeOrder(HYPE_PERP, false, PX, uint64(nav * 999 * 1e10 / PX), true, 3, 1);
        _nextBlocks(2);
        assertEq(clone.balanceOf(attackerTreasury), 0, "nothing minted to the clone's FeeRouter");
        assertEq(clone.totalSupply(), supply);
        assertEq(_value(clone, victimShares), before, "victim's shares keep their value");
    }

    /// @notice An implementation the attacker deploys himself (`new OpenVault(OPS, QUEUE, STOP, HOLDERS)`) has the same
    ///         runtime code as the factory's; neither it nor a clone of it is a vault for the site.
    function test_fixed_ownImplementationIsNotVault() public {
        OpenVault official = OpenVault(payable(factory.implementation()));
        OpenVault own = new OpenVault(official.OPS(), official.QUEUE(), official.STOP(), official.HOLDERS());
        assertTrue(address(own) != address(official));
        assertEq(keccak256(address(own).code), keccak256(address(official).code), "same runtime code");
        assertFalse(factory.isVault(address(own)), "own implementation: not a vault");

        OpenVault clone = _rogueVault(address(own), _params(TradingMode.Agent), _platform(attacker, 999_900), 10e6);
        assertFalse(factory.isVault(address(clone)), "clone of it: not a vault");
    }

    function _mockJunkPair() internal {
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

    /// @notice A strict clone reading its allowlist from the attacker lists a worthless token priced at the HYPE
    ///         oracle, which the factory refuses. It is not a vault for the site; called directly, the leader still
    ///         leaves with over three times his 1,000 stake, out of Alice's 9,000.
    function test_fixed_strictCloneOwnAllowlistIsNotVault() public {
        _mockJunkPair();
        rogue.allowSpot(JUNK_SPOT, HYPE_PERP);

        VaultParams memory p = _params(TradingMode.Strict);
        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = uint32(10_000 + JUNK_SPOT);
        p.markets = markets;
        p.maxDrawdownBps = 10_000;
        p.performanceFeeBps = 0;
        p.closeFeeBps = 0;

        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(10_000 + JUNK_SPOT)));
        factory.createVault{value: CREATION_FEE}(p, SEED);

        OpenVault clone = _rogueVault(factory.implementation(), p, _platform(attacker, 0), 1000e6);
        assertFalse(factory.isVault(address(clone)), "the site blocks it");
        // A strict vault counts a listed token from its first buy, or once its leader tracks it.
        vm.prank(attacker);
        clone.trackSpot(JUNK_TOKEN, JUNK_SPOT);
        assertEq(_trackedSpots(clone).length, 1, "the junk token counts in the clone's NAV");

        _deposit(clone, alice, 9000e6);
        vm.mockCall(
            HLConstants.SPOT_BALANCE_PRECOMPILE_ADDRESS,
            abi.encode(address(clone), JUNK_TOKEN),
            abi.encode(PrecompileLib.SpotBalance(1000e8, 0, 0))
        );
        uint256 before = usdc.balanceOf(attacker);
        uint256 shares = clone.balanceOf(attacker);
        (, uint256 quoted) = clone.quotePrices();
        vm.prank(attacker);
        uint256 id = clone.withdraw(shares, 0, new uint32[](0));
        // The attacker's own book "fills" the junk sale (they are both sides of it): the balance falls by the slice.
        vm.mockCall(
            HLConstants.SPOT_BALANCE_PRECOMPILE_ADDRESS,
            abi.encode(address(clone), JUNK_TOKEN),
            abi.encode(PrecompileLib.SpotBalance(0, 0, 0))
        );
        for (uint256 i = 0; i < 3 * _creditBlocks() && !_paid(clone, id); i++) {
            _nextBlocks(1);
            clone.processWithdrawal(id, new uint32[](0));
        }
        // The claim was fixed on the junk's value; the payment, the lesser of it and the shares at the price when
        // paid (review 14, R14-4), is what the clone is worth once the junk is gone: the depositors' money still
        // pays it, outside the site.
        uint256 taken = usdc.balanceOf(attacker) - before;
        assertGt(taken, 0, "direct call, outside the site: the leader is paid");
        assertLt(taken, quoted * shares / PRICE_SCALE, "less than the shares were worth with the junk counted");
    }
}

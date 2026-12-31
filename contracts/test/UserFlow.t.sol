// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice How many transactions a depositor signs: one to deposit, and for a withdrawal one request plus at most
///         one more, often none, because every call on the vault moves the queue forward on the side.
contract UserFlowTest is VaultTestBase {
    OpenVault internal vault;
    uint256 internal carolKey;
    address internal carol;

    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    function setUp() public override {
        super.setUp();
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        vault = _createVault(params);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        (carol, carolKey) = makeAddrAndKey("carol");
        deal(address(usdc), carol, 10_000e6);
    }

    function _permit(uint256 assets) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(
            abi.encode(
                PERMIT_TYPEHASH, carol, address(vault), assets, IERC20Permit(address(usdc)).nonces(carol), 1 days
            )
        );
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", IERC20Permit(address(usdc)).DOMAIN_SEPARATOR(), structHash));
        return vm.sign(carolKey, digest);
    }

    function _hype() internal pure returns (uint32[] memory markets) {
        markets = new uint32[](1);
        markets[0] = HYPE_PERP;
    }

    /// @dev No approve transaction: the permit is a free signature, the deposit the only transaction, and the shares
    ///      are there when it lands.
    function test_depositWithPermit_oneTransaction() public {
        assertEq(IERC20Metadata(address(usdc)).name(), "USDC", "the name the site signs the permit with");
        (uint8 v, bytes32 r, bytes32 s) = _permit(500e6);
        vm.prank(carol);
        uint256 shares = vault.depositWithPermit(500e6, type(uint256).max, 1 days, v, r, s);
        assertEq(usdc.allowance(carol, address(vault)), 0, "the permit was used up");
        assertEq(vault.balanceOf(carol), shares);
        assertGt(shares, 0);
    }

    /// @dev Someone saw the permit in the mempool and used it first: the deposit still goes through.
    function test_depositWithPermit_frontRunPermitStillDeposits() public {
        (uint8 v, bytes32 r, bytes32 s) = _permit(500e6);
        IERC20Permit(address(usdc)).permit(carol, address(vault), 500e6, 1 days, v, r, s);
        vm.prank(carol);
        uint256 shares = vault.depositWithPermit(500e6, type(uint256).max, 1 days, v, r, s);
        assertGt(shares, 0);
    }

    /// @dev Shares from a deposit can be withdrawn in the next transaction (no lock-up set).
    /// @dev Shares wait CORE_CREDIT_BLOCKS after their deposit: the deposit may still be on its way to HyperCore.
    function test_withdrawRightAfterDeposit() public {
        vm.prank(alice);
        uint256 shares = vault.deposit(300e6, type(uint256).max);
        uint256 ready = block.number + _creditBlocks() + 1;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, ready));
        vault.withdraw(shares / 2, 0, new uint32[](0));
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(alice);
        vault.withdraw(shares / 2, 0, new uint32[](0));
        assertEq(vault.balanceOf(alice), shares, "locked in the queue, still hers");
        assertEq(vault.locked(alice), shares / 2);
    }

    /// @dev A vault that keeps a liquidity buffer on HyperEVM pays a small withdrawal in the same transaction.
    function test_withdraw_withBuffer_paidInTheSameTransaction() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.performanceFeeBps = 0;
        params.liquidityBufferBps = 1000;
        OpenVault buffered = _createVault(params);
        uint256 shares = _deposit(buffered, alice, 1000e6);
        assertGt(usdc.balanceOf(address(buffered)), 0, "part of the NAV stays on HyperEVM");
        uint256 before = usdc.balanceOf(alice);
        uint256 id = _requestWithdrawal(buffered, alice, shares / 20);
        assertTrue(_paid(buffered, id), "paid in the withdrawal itself");
        assertEq(usdc.balanceOf(alice) - before, _paidAssets(buffered, id));
    }

    /// @dev Without a buffer the USDC comes from HyperCore: the withdrawal asks for it, and one call a block later
    ///      pays.
    function test_withdraw_noBuffer_paidByOneLaterCall() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 20);
        assertFalse(_paid(vault, id));
        _nextBlocks(2);
        uint256 before = usdc.balanceOf(alice);
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id));
        assertEq(usdc.balanceOf(alice) - before, _paidAssets(vault, id));
    }

    /// @dev Pressing the button after someone else already paid it does not fail.
    function test_withdraw_processAfterPaidIsANoOp() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 20);
        _nextBlocks(2);
        vault.processWithdrawal(id, new uint32[](0));
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id));
    }

    /// @dev A withdrawal that needs positions closed sends the closing orders itself; later calls bring and pay.
    function test_withdraw_closingStartsInTheWithdrawal() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 300e8);
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        vm.prank(alice);
        uint256 id = vault.withdraw(shares / 2, 0, _hype());
        vm.clearMockedCalls();
        assertTrue(_processUntilPaid(vault, id, _hype(), 4));
    }

    /// @dev The deposit cap the site shows (web/lib/vaults/math.ts depositCap) is exactly what the contract accepts:
    ///      at the cap the deposit goes through, a dollar more is refused.
    function test_siteDepositCapMatchesTheContract() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.minLeaderShareBps = 1000;
        OpenVault capped = _createVault(params);
        uint256 price = capped.sharePrice();
        uint256 room = capped.balanceOf(leader) * 10_000 / 1000 - capped.totalSupply();
        uint256 cap = room * price / 1e30 * 1_000_000 / (1_000_000 - capped.platformEntryFeePpm());

        vm.prank(alice);
        vm.expectRevert();
        capped.deposit(cap + 1e6, type(uint256).max);
        vm.prank(alice);
        capped.deposit(cap, type(uint256).max);
    }

    /// @dev The stop registers a fresh address as the agent, never one HyperCore may already know.
    function test_stop_revokesToAFreshAddress() public {
        address before = vault.agent();
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        address revoked = vault.agent();
        assertTrue(revoked != before && revoked != vault.DEAD_ADDRESS() && revoked != address(0));
        vault.revokeAgent();
        assertTrue(vault.agent() != revoked, "a resend uses another fresh address");
    }

    /// @dev A vault created and not activated by hand, one block later.
    function _fresh(TradingMode mode) internal returns (OpenVault fresh) {
        vm.prank(leader);
        fresh = OpenVault(payable(factory.createVault{value: CREATION_FEE}(_params(mode), SEED)));
        _approveVault(fresh, alice);
        _approveVault(fresh, leader);
        _nextBlocks(1);
        assertFalse(fresh.activated());
    }

    /// @dev Creating is the leader's only transaction: the first deposit activates the vault before it takes the
    ///      USDC, and the account fee is the leader's, so the depositor buys in at exactly 1.
    function test_firstDepositActivates() public {
        OpenVault fresh = _fresh(TradingMode.Agent);
        assertEq(fresh.sharePrice(), 1e18, "the page quotes the price the first deposit gets");
        vm.recordLogs();
        vm.prank(alice);
        uint256 shares = fresh.deposit(500e6, type(uint256).max);
        assertTrue(fresh.activated());
        // Activated before the deposit was taken.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 activatedAt = type(uint256).max;
        uint256 depositAt;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(fresh)) continue;
            if (logs[i].topics[0] == IOpenVault.Activated.selector) activatedAt = i;
            if (logs[i].topics[0] == IOpenVault.Deposited.selector) depositAt = i;
        }
        assertLt(activatedAt, depositAt);
        assertEq(fresh.sharePrice(), 1e18);
        assertEq(shares, 500e6 * 1e12, "shares at exactly 1");
    }

    /// @dev Strict mode: a draft takes no order, not even the leader's; once the leader started it the order goes
    ///      through.
    function test_firstOrderWaitsForStart() public {
        OpenVault fresh = _fresh(TradingMode.Strict);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.NotStarted.selector);
        fresh.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
        assertFalse(fresh.activated());
        vm.prank(leader);
        fresh.start();
        vm.prank(leader);
        fresh.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
        assertTrue(fresh.activated());
    }

    /// @dev Anyone's call activates it; a second activation is impossible, by hand or on the side.
    function test_activationHappensOnce() public {
        OpenVault fresh = _fresh(TradingMode.Agent);
        uint256 leaderShares = fresh.balanceOf(leader);
        vm.prank(alice);
        fresh.deposit(100e6, type(uint256).max);
        uint256 afterFirst = fresh.balanceOf(leader);
        assertLe(afterFirst, leaderShares, "the account fee came out of the leader's shares");
        vm.expectRevert(IOpenVault.AlreadyActivated.selector);
        fresh.activate();
        vm.prank(bob);
        fresh.checkpoint();
        vm.prank(alice);
        fresh.deposit(100e6, type(uint256).max);
        assertEq(fresh.balanceOf(leader), afterFirst, "no second cut");
    }

    /// @dev The account can exist before the seed lands: activation waits instead of cutting the leader's shares by
    ///      money still on its way (knowledge R4).
    function test_activation_waitsForTheSeed() public {
        OpenVault fresh = _fresh(TradingMode.Agent);
        uint64 perp = uint64(PrecompileLib.accountMarginSummary(0, address(fresh)).accountValue);
        _setPerpBalance(fresh, perp / 10);
        vm.expectRevert(IOpenVault.NotActivated.selector);
        fresh.activate();
        _setPerpBalance(fresh, perp);
        fresh.activate();
        assertEq(fresh.sharePrice(), 1e18);
    }
}

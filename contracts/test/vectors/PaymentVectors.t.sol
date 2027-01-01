// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Vectors of what the withdrawal queue paid, from a vault on the simulator: for each payment the figures the
///         site reads before the call (the exit price `quotePrices` gives, `idleAssets`, the supply, the shares in the
///         queue, the owner's entry price, the vault's fees, the platform's taker fee, the positions' notional and
///         whether a round went out for the request) and what the call paid (`WithdrawalPaid`, the performance
///         fee's shares). Written, with WRITE_GENERATED=true, to `vectors/vault-payments.json`; `web/lib/vaults/payment.vectors.test.ts` runs the
///         site's `payment` (lib/vaults/math.ts) over every one and wants the contract's numbers to the unit. Cases:
///         a request paid whole from cash with a gain (performance fee, close fee), at a loss (no performance fee),
///         the leader's (exempt), with no positions (no close fee), and requests short of cash whose own round goes
///         out, paid in parts by later calls (the round fee).
contract PaymentVectorsTest is VaultTestBase {
    string internal constant PATH = "vectors/vault-payments.json";
    uint64 internal constant PX0 = HYPE_ORACLE_RAW;

    OpenVault internal vault;
    string[] internal cases;

    /// @dev The figures a payment depends on, as read before the call that makes it.
    struct Before {
        uint256 unpaid;
        uint256 cash;
        uint256 pOut;
        uint256 entryPrice;
        bool exempt;
        uint256 supply;
        uint256 locked;
        uint256 notional;
        bool roundOut;
    }

    /// @dev What the call paid the record: shares (the performance fee's included), the fee shares, the USDC sent,
    ///      the close fee and the round fee.
    struct Paid {
        uint256 shares;
        uint256 feeShares;
        uint256 assets;
        uint256 closeFee;
        uint256 roundFee;
        bool found;
    }

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 2000;
        p.closeFeeBps = 25;
        vault = _createVault(p);
        _deposit(vault, bob, 3000e6);
        _deposit(vault, alice, 12_000e6);
    }

    function test_writeVectors() public {
        // The deposits went to HyperCore (no liquidity buffer): cash on HyperEVM for the requests paid at once.
        deal(address(usdc), address(vault), usdc.balanceOf(address(vault)) + 3000e6);
        // No positions: no close fee, no round fee.
        _requestPaid(alice, vault.balanceOf(alice) / 50);

        // A long, then a gain: the performance fee and the close fee on a request paid whole from cash.
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 200e8, true);
        _nextBlocks(_creditBlocks() + 1);
        _setPx(PX0 * 108 / 100);
        deal(address(usdc), address(vault), usdc.balanceOf(address(vault)) + 3000e6);
        _requestPaid(alice, vault.balanceOf(alice) / 40);
        _requestPaid(bob, vault.balanceOf(bob) / 7);
        // The leader pays no performance fee.
        _requestPaid(leader, vault.balanceOf(leader) / 20);

        // A loss: no performance fee.
        _setPx(PX0 * 95 / 100);
        _requestPaid(alice, vault.balanceOf(alice) / 30);

        // Short of cash: the request's own call sends a round; the later calls pay in parts with the round fee.
        _setPx(PX0 * 104 / 100);
        _useAllMargin(vault);
        _drain();
        _requestShort(alice, (vault.balanceOf(alice) - vault.locked(alice)) / 3);
        _requestShort(bob, (vault.balanceOf(bob) - vault.locked(bob)) / 2);

        string memory json = "[";
        for (uint256 i = 0; i < cases.length; i++) {
            json = string.concat(json, i == 0 ? "\n" : ",\n", cases[i]);
        }
        // Written only on request (WRITE_GENERATED=true): a plain `forge test` leaves the committed file alone.
        if (vm.envOr("WRITE_GENERATED", false)) vm.writeFile(PATH, string.concat(json, "\n]\n"));
        assertGe(cases.length, 8, "every kind of payment");
    }

    /*//////////////////////////////////////////////////////////////
                                 Cases
    //////////////////////////////////////////////////////////////*/

    /// @dev A request the vault's cash pays whole in its own call.
    function _requestPaid(address who, uint256 shares) internal {
        Before memory b = _before(who, shares, vault.lockedShares() + shares, vault.lastRoundBlock() >= block.number);
        uint256 id = vault.nextWithdrawalId();
        vm.recordLogs();
        vm.prank(who);
        vault.withdraw(shares, 0, new uint32[](0));
        Paid memory p = _payment(vm.getRecordedLogs(), id);
        assertTrue(p.found && p.shares == shares, "paid whole in its own call");
        _add("request", b, p);
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev A request short of cash: its own call sends the round; each later call that pays it is a case.
    function _requestShort(address who, uint256 shares) internal {
        uint256 id = vault.nextWithdrawalId();
        Before memory b = _before(who, shares, vault.lockedShares() + shares, vault.lastRoundBlock() >= block.number);
        vm.recordLogs();
        vm.prank(who);
        vault.withdraw(shares, 0, new uint32[](0));
        Paid memory first = _payment(vm.getRecordedLogs(), id);
        if (first.found) _add("request", b, first);
        uint64 requested = vault.withdrawal(id).requestedBlock;
        for (uint256 i = 0; i < 12 && !_paid(vault, id); i++) {
            _nextBlocks(2);
            if (vault.payHead() != id) {
                vm.prank(keeper);
                vault.processWithdrawal(id, new uint32[](0));
                continue;
            }
            Before memory c =
                _before(who, _unpaid(vault, id), vault.lockedShares(), vault.lastRoundBlock() >= requested);
            vm.recordLogs();
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
            Paid memory p = _payment(vm.getRecordedLogs(), id);
            if (p.found) _add("process", c, p);
        }
        assertTrue(_paid(vault, id), "paid in the end");
    }

    function _before(address who, uint256 unpaid, uint256 locked, bool roundOut)
        internal
        view
        returns (Before memory b)
    {
        (, uint256 pOut) = vault.quotePrices();
        b = Before({
            unpaid: unpaid,
            cash: vault.idleAssets(),
            pOut: pOut,
            entryPrice: vault.entryPrice(who),
            exempt: who == vault.leader() || who == vault.feeRouter(),
            supply: vault.totalSupply(),
            locked: locked,
            notional: PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos,
            roundOut: roundOut
        });
    }

    /// @dev The first payment of record `id` in the call's logs, and the performance fee's shares moved with it.
    function _payment(Vm.Log[] memory logs, uint256 id) internal view returns (Paid memory p) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(vault)) continue;
            bytes32 topic = logs[i].topics[0];
            if (topic == IOpenVault.PerformanceFeeTaken.selector && !p.found) {
                (uint256 toLeader, uint256 toPlatform,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                p.feeShares += toLeader + toPlatform;
            } else if (topic == IOpenVault.ReferralSharesPaid.selector && !p.found) {
                (uint256 shares,) = abi.decode(logs[i].data, (uint256, uint256));
                p.feeShares += shares;
            } else if (topic == IOpenVault.WithdrawalPaid.selector && uint256(logs[i].topics[1]) == id && !p.found) {
                (p.shares, p.assets, p.closeFee, p.roundFee,) =
                    abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, bool));
                p.found = true;
            } else if (topic == IOpenVault.WithdrawalPaid.selector && !p.found) {
                // Another record paid first in the call: its fee shares are not this one's.
                p.feeShares = 0;
            }
        }
    }

    /// @dev The vault's HyperEVM cash out of the way, so the next request is short.
    function _drain() internal {
        uint256 cash = vault.idleAssets();
        if (cash > 2e6) deal(address(usdc), address(vault), usdc.balanceOf(address(vault)) - cash + 1e6);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    /*//////////////////////////////////////////////////////////////
                                  JSON
    //////////////////////////////////////////////////////////////*/

    function _add(string memory kind, Before memory b, Paid memory p) internal {
        string memory inputs = string.concat(
            '{"unpaid":"',
            vm.toString(b.unpaid),
            '","cash":"',
            vm.toString(b.cash),
            '","pOut":"',
            vm.toString(b.pOut),
            '","entryPrice":"',
            vm.toString(b.entryPrice),
            '","exempt":',
            b.exempt ? "true" : "false",
            ',"performanceFeeBps":"',
            vm.toString(uint256(vault.performanceFeeBps())),
            '","closeFeeBps":"',
            vm.toString(uint256(vault.closeFeeBps())),
            '","takerFeeBps":"',
            vm.toString(uint256(factory.tunables().takerFeeBps))
        );
        inputs = string.concat(
            inputs,
            '","notional":"',
            vm.toString(b.notional),
            '","supply":"',
            vm.toString(b.supply),
            '","locked":"',
            vm.toString(b.locked),
            '","roundOut":',
            b.roundOut ? "true" : "false",
            "}"
        );
        string memory outputs = string.concat(
            '{"shares":"',
            vm.toString(p.shares),
            '","feeShares":"',
            vm.toString(p.feeShares),
            '","assets":"',
            vm.toString(p.assets),
            '","closeFee":"',
            vm.toString(p.closeFee),
            '","roundFee":"',
            vm.toString(p.roundFee),
            '"}'
        );
        cases.push(string.concat('{"kind":"', kind, '","in":', inputs, ',"out":', outputs, "}"));
    }
}

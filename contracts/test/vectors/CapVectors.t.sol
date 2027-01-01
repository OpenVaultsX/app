// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Vectors of the leader's minimum share as the contract enforces it with shares in the withdrawal queue: the
///         most shares the leader may withdraw and the most USDC someone else may deposit, each found by trying the
///         call itself (binary search over snapshots), with the figures the site reads (the leader's balance and
///         queued shares, the supply, every queued share, the minimum, the share price, the fees). Written, with
///         WRITE_GENERATED=true, to `vectors/vault-caps.json`; `web/lib/vaults/caps.vectors.test.ts` checks the site's
///         `leaderWithdrawCap` and `depositCap` (lib/vaults/math.ts) against them.
contract CapVectorsTest is VaultTestBase {
    string internal constant PATH = "vectors/vault-caps.json";

    OpenVault internal vault;
    address internal carol = makeAddr("carol");
    string[] internal cases;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.minLeaderShareBps = 1000;
        p.entryFeeBps = 50;
        vault = _createVault(p);
        _fund(carol, 1_000_000e6);
        _approveVault(vault, carol);
    }

    function test_writeVectors() public {
        // An empty queue.
        _deposit(vault, bob, 3000e6);
        _case();
        // Bob's request waits in the queue (the deposits went to HyperCore: no cash on HyperEVM).
        _queue(bob, vault.balanceOf(bob) / 2);
        _case();
        // The leader's own request waits too.
        _queue(leader, vault.balanceOf(leader) / 10);
        _case();
        // More holders, the queue longer.
        _deposit(vault, alice, 2000e6);
        _queue(alice, vault.balanceOf(alice) / 3);
        _nextBlocks(1);
        _case();

        string memory json = "[";
        for (uint256 i = 0; i < cases.length; i++) {
            json = string.concat(json, i == 0 ? "\n" : ",\n", cases[i]);
        }
        // Written only on request (WRITE_GENERATED=true): a plain `forge test` leaves the committed file alone.
        if (vm.envOr("WRITE_GENERATED", false)) vm.writeFile(PATH, string.concat(json, "\n]\n"));
        assertEq(cases.length, 4, "every case");
    }

    /// @dev `who`'s request for `shares`, left waiting in the queue.
    function _queue(address who, uint256 shares) internal {
        vm.prank(who);
        vault.withdraw(shares, 0, new uint32[](0));
    }

    function _case() internal {
        uint256 leaderCap = _maxLeaderWithdrawal();
        uint256 depositCap = _maxDeposit();
        uint256 leaderShares = vault.balanceOf(leader);
        string memory inputs = string.concat(
            '{"leaderShares":"',
            vm.toString(leaderShares),
            '","leaderLocked":"',
            vm.toString(vault.locked(leader)),
            '","supply":"',
            vm.toString(vault.totalSupply()),
            '","lockedShares":"',
            vm.toString(vault.lockedShares()),
            '","minShareBps":"',
            vm.toString(uint256(vault.minLeaderShareBps())),
            '","price":"',
            vm.toString(vault.sharePrice()),
            '","entryFeeBps":"',
            vm.toString(uint256(vault.entryFeeBps())),
            '","platformEntryFeePpm":"',
            vm.toString(uint256(vault.platformEntryFeePpm())),
            '"}'
        );
        cases.push(
            string.concat(
                '{"in":',
                inputs,
                ',"out":{"leaderWithdrawMax":"',
                vm.toString(leaderCap),
                '","depositMax":"',
                vm.toString(depositCap),
                '"}}'
            )
        );
    }

    /// @dev The most shares the leader's `withdraw` takes now (the minimum share counted with the queue).
    function _maxLeaderWithdrawal() internal returns (uint256) {
        uint256 lo = 0;
        uint256 hi = vault.balanceOf(leader) - vault.locked(leader);
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) / 2;
            if (_leaderMay(mid)) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    function _leaderMay(uint256 shares) internal returns (bool ok) {
        uint256 snap = vm.snapshotState();
        vm.prank(leader);
        try vault.withdraw(shares, 0, new uint32[](0)) {
            ok = true;
        } catch {}
        vm.revertToState(snap);
    }

    /// @dev The most USDC Carol's deposit takes now (from the platform's minimum, which it takes).
    function _maxDeposit() internal returns (uint256) {
        uint256 lo = factory.tunables().minWithdrawal;
        assertTrue(_depositMay(lo), "the minimum deposit fits");
        uint256 hi = 100_000e6;
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) / 2;
            if (_depositMay(mid)) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    function _depositMay(uint256 assets) internal returns (bool ok) {
        uint256 snap = vm.snapshotState();
        vm.prank(carol);
        try vault.deposit(assets, type(uint256).max) {
            ok = true;
        } catch {}
        vm.revertToState(snap);
    }
}

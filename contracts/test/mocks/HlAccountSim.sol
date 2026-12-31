// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

import {SpotHoldHyperCore} from "./SpotHoldSim.sol";

/// @dev The simulator's HyperCore address (CoreSimulatorLib).
address constant SIM_CORE = 0x9999999999999999999999999999999999999999;

/// @notice Test mock: HyperCore's account value and withdrawable margin. The stock simulator's margin summary divides
///         the unrealised PnL by the leverage (`CoreExecution._updateMarginSummary`: balance − entry notional /
///         leverage + notional / leverage), so its account value and withdrawable understate every price move by the
///         leverage and jump when a position closes and the whole PnL is realised. HyperCore's account value is the
///         balance plus the whole unrealised PnL at the mark (knowledge M2: mark "used for margining ... and
///         computing unrealized pnl"); `hlSummary` computes it so and the precompiles below answer from it. No
///         storage of its own (etched over the simulator's HyperCore). `lib/hyper-evm-lib` is a submodule, so the
///         simulator itself is not changed.
contract HlAccountHyperCore is SpotHoldHyperCore {
    using EnumerableSet for EnumerableSet.UintSet;

    /// @notice HyperCore's account margin summary for `user` on `dex`: balance plus the whole unrealised PnL (longs:
    ///         size x mark - entry notional; shorts: entry notional - size x mark), the positions' notional at the mark,
    ///         margin at their leverage, and the realised USD (account value minus the signed notional).
    function hlSummary(uint32 dex, address user) public returns (PrecompileLib.AccountMarginSummary memory s) {
        int256 value = int256(uint256(_accounts[user].perpBalance[dex]));
        int256 signedNtl;
        uint256 n = _userPerpPositions[dex][user].length();
        for (uint256 i = 0; i < n; i++) {
            uint32 perp = uint32(_userPerpPositions[dex][user].at(i));
            PrecompileLib.Position memory p = _accounts[user].positions[perp];
            if (p.szi == 0) continue;
            uint256 mark = readMarkPx(perp);
            uint256 ntl = uint256(uint64(p.szi > 0 ? p.szi : -p.szi)) * mark;
            value += p.szi > 0 ? int256(ntl) - int256(uint256(p.entryNtl)) : int256(uint256(p.entryNtl)) - int256(ntl);
            signedNtl += p.szi > 0 ? int256(ntl) : -int256(ntl);
            s.ntlPos += uint64(ntl);
            s.marginUsed += uint64(ntl / (p.leverage == 0 ? 1 : p.leverage));
        }
        s.accountValue = int64(value);
        s.rawUsd = int64(value - signedNtl);
    }

    /// @notice What HyperCore lets leave the perp account: the account value above the transfer margin (the larger of
    ///         a tenth of the notional and the initial margin), and never so much that the balance falls under the
    ///         initial margin (the stock simulator's margin arithmetic is unsigned and would underflow).
    function hlWithdrawable(address user) public returns (uint64) {
        PrecompileLib.AccountMarginSummary memory s = hlSummary(0, user);
        uint256 req;
        uint256 initial;
        uint256 n = _userPerpPositions[0][user].length();
        for (uint256 i = 0; i < n; i++) {
            uint32 perp = uint32(_userPerpPositions[0][user].at(i));
            PrecompileLib.Position memory p = _accounts[user].positions[perp];
            if (p.szi == 0) continue;
            uint256 ntl = uint256(uint64(p.szi > 0 ? p.szi : -p.szi)) * readMarkPx(perp);
            uint256 im = p.entryNtl / (p.leverage == 0 ? 1 : p.leverage);
            req += ntl / 10 > im ? ntl / 10 : im;
            initial += im;
        }
        int256 a = int256(s.accountValue) - int256(req);
        int256 b = int256(uint256(_accounts[user].perpBalance[0])) - int256(initial);
        int256 w = a < b ? a : b;
        return w > 0 ? uint64(uint256(w)) : 0;
    }
}

/// @notice Account margin summary precompile (0x80F) answering from `HlAccountHyperCore.hlSummary`.
contract HlSummaryPrecompile {
    fallback(bytes calldata data) external returns (bytes memory) {
        (uint32 dex, address user) = abi.decode(data, (uint32, address));
        return abi.encode(HlAccountHyperCore(payable(SIM_CORE)).hlSummary(dex, user));
    }
}

/// @notice Withdrawable precompile (0x803) answering from `HlAccountHyperCore.hlWithdrawable`.
contract HlWithdrawablePrecompile {
    fallback(bytes calldata data) external returns (bytes memory) {
        address user = abi.decode(data, (address));
        return abi.encode(HlAccountHyperCore(payable(SIM_CORE)).hlWithdrawable(user));
    }
}

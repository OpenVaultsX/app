// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConversions} from "@hyper-evm-lib/src/common/HLConversions.sol";
import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";

/// @notice Test mock: the stock simulator's spot balance precompile always returns `hold` 0, although it keeps resting
///         spot orders (`_pendingOrders`) and debits a buy only when it fills. HyperCore puts on hold what a resting
///         order locks, inside `total` (as stated by the owner for USDC, see docs/SECURITY_REVIEW.md H-2: the USDC locked by resting spot
///         buys, perp margin excluded). This subclass (no storage of its own, etched over the simulator's HyperCore)
///         adds the hold of an account's resting spot orders: a buy holds its quote token at its limit price, a sell
///         its base token. The simulator ignores cancels (as HyperCore does a cancel that fails or runs before its
///         order, W6/W8); `dropPending` models one that took effect. `lib/hyper-evm-lib` is a submodule, so the
///         simulator itself is not changed.
contract SpotHoldHyperCore is HyperCore {
    /// @notice What `user`'s resting spot orders hold of `token`, in its wei. Writes nothing (the precompile reads it
    ///         under STATICCALL); not `view` only because the simulator's readers are not.
    function spotHold(address user, uint64 token) public returns (uint64 hold) {
        for (uint256 i = 0; i < _pendingOrders.length; i++) {
            PendingOrder memory order = _pendingOrders[i];
            if (order.sender != user) continue;
            uint32 spotMarketId = uint32(HLConversions.assetToSpotId(order.action.asset));
            PrecompileLib.SpotInfo memory info = readSpotInfo(spotMarketId);
            if (order.action.isBuy && info.tokens[1] == token) {
                // sz and limitPx are 1e8 x human: quote wei = sz * px / 1e16 * 10^weiDecimals.
                hold += uint64(
                    uint256(order.action.sz) * order.action.limitPx * 10 ** _tokens[token].weiDecimals / 1e16
                );
            } else if (!order.action.isBuy && info.tokens[0] == token) {
                hold += uint64(uint256(order.action.sz) * 10 ** _tokens[token].weiDecimals / 1e8);
            }
        }
    }

    /// @notice A cancel by client id that took effect: removes `user`'s resting order `cloid`.
    function dropPending(address user, uint128 cloid) external {
        for (uint256 i = 0; i < _pendingOrders.length; i++) {
            if (_pendingOrders[i].sender == user && _pendingOrders[i].action.cloid == cloid) {
                _pendingOrders[i] = _pendingOrders[_pendingOrders.length - 1];
                _pendingOrders.pop();
                return;
            }
        }
    }
}

/// @notice Etched over the spot balance precompile (0x801): the simulator's balance with `hold` from SpotHoldHyperCore.
contract SpotHoldPrecompile {
    SpotHoldHyperCore internal constant CORE = SpotHoldHyperCore(payable(0x9999999999999999999999999999999999999999));

    fallback(bytes calldata data) external returns (bytes memory) {
        (address user, uint64 token) = abi.decode(data, (address, uint64));
        PrecompileLib.SpotBalance memory balance = CORE.readSpotBalance(user, token);
        balance.hold = CORE.spotHold(user, token);
        return abi.encode(balance);
    }
}

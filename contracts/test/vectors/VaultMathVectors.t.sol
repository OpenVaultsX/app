// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {VaultMath} from "../../src/libraries/VaultMath.sol";
import {BPS, MIN_ORDER_USD, PRICE_SCALE} from "../../src/types/Constants.sol";

/// @notice Golden vectors of every VaultMath formula: named edge cases and seeded random cases, written to
///         `vectors/vault-math.json` as `[{"fn", "in", "out"}]` with every number a decimal string. `npm run
///         contracts:sync` copies the file to the site, where `web/lib/vaults/math.vectors.test.ts` checks the
///         TypeScript mirror against every case to the unit. The file is deterministic: a change of a formula shows
///         as a diff of the committed vectors.
contract VaultMathVectorsTest is Test {
    uint256 internal constant RANDOM_CASES = 48;
    string internal constant PATH = "vectors/vault-math.json";

    string[] internal cases;
    uint256 internal seed = uint256(keccak256("openvaults/vault-math"));

    function test_writeVectors() public {
        _assets();
        _prices();
        _mint();
        _blendedEntry();
        _perfFeeShares();
        _referralSplit();
        _closeNotional();
        _exit();
        _resolve();
        _filledOf();
        _slice();
        _tradeFee();
        _orderCapAndExposure();
        _deployable();
        _distribution();
        _drawdownAndBand();

        string memory json = "[";
        for (uint256 i = 0; i < cases.length; i++) {
            json = string.concat(json, i == 0 ? "\n" : ",\n", cases[i]);
        }
        json = string.concat(json, "\n]\n");
        vm.writeFile(PATH, json);
        assertGt(cases.length, 300, "every function covered");
    }

    /*//////////////////////////////////////////////////////////////
                                 Cases
    //////////////////////////////////////////////////////////////*/

    function _assets() internal {
        VaultMath.Assets memory a = VaultMath.Assets(100e6, 10e6, 20e6, 5e6, 1000e6, 3e6, 7e6, 4e6, 1000e18);
        _assetsCase(a);
        // Nothing left at the exit side; negative core; zero everything but the supply.
        _assetsCase(VaultMath.Assets(0, 0, 0, 0, 10e6, 5e6, 0, 6e6, 1e18));
        _assetsCase(VaultMath.Assets(50e6, 0, 100e6, 0, -20e6, 0, 0, 0, 1e18));
        _assetsCase(VaultMath.Assets(0, 0, 0, 0, 0, 0, 0, 0, 1e15));
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _assetsCase(_randomAssets());
        }
    }

    function _assetsCase(VaultMath.Assets memory a) internal {
        string[] memory inputs = _assetsIn(a);
        _add("assets", inputs, _one(_int(VaultMath.assets(a))));
        _add("exitValue", inputs, _one(_u(VaultMath.exitValue(a))));
        _add("entryValue", inputs, _one(_u(VaultMath.entryValue(a))));
    }

    function _prices() internal {
        _priceCase(1000e6, 1000e18);
        _priceCase(1, 1e15);
        _priceCase(0, 1e18);
        _priceCase(123_456_789, 987_654_321_000_000_000);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _priceCase(_rand(0, 1e15), _rand(1e15, 1e27));
        }
    }

    function _priceCase(uint256 value, uint256 supply) internal {
        uint256 p = VaultMath.price(value, supply);
        _add("price", _two(_u(value), _u(supply)), _one(_u(p)));
        if (p != 0) {
            _add("sharesAt", _two(_u(value), _u(p)), _one(_u(VaultMath.sharesAt(value, p))));
            _add("valueOf", _two(_u(supply), _u(p)), _one(_u(VaultMath.valueOf(supply, p))));
        }
    }

    function _mint() internal {
        _mintCase(1000e6, 1000, 10, 1000e6, 1000e18);
        _mintCase(1000e6, 0, 0, 1000e6, 1000e18);
        _mintCase(10e6, 10_000, 200, 1e6, 1e18);
        _mintCase(1, 1000, 100, 1_000_000_000_000, 1e18);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _mintCase(
                _rand(1e6, 1e13), uint32(_rand(0, 10_000)), uint16(_rand(0, 500)), _rand(1e6, 1e15), _rand(1e15, 1e27)
            );
        }
    }

    function _mintCase(uint256 x, uint32 ppm, uint16 entryBps, uint256 entryAssets, uint256 supply) internal {
        (uint256 platformFee, uint256 entryFee, uint256 shares, uint256 price) =
            VaultMath.mint(x, ppm, entryBps, entryAssets, supply);
        string[] memory inputs = new string[](5);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4]) =
        (_u(x), _u(ppm), _u(entryBps), _u(entryAssets), _u(supply));
        string[] memory outputs = new string[](4);
        (outputs[0], outputs[1], outputs[2], outputs[3]) = (_u(platformFee), _u(entryFee), _u(shares), _u(price));
        _add("mint", inputs, outputs);
    }

    function _blendedEntry() internal {
        _blendedCase(0, 0, 100e18, 1e18);
        _blendedCase(100e18, 1e18, 100e18, 2e18);
        _blendedCase(1, 1e18, 1, 3e18);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _blendedCase(_rand(0, 1e27), _rand(1e12, 1e22), _rand(1, 1e27), _rand(1e12, 1e22));
        }
    }

    function _blendedCase(uint256 held, uint256 entry, uint256 shares, uint256 paid) internal {
        string[] memory inputs = new string[](4);
        (inputs[0], inputs[1], inputs[2], inputs[3]) = (_u(held), _u(entry), _u(shares), _u(paid));
        _add("blendedEntry", inputs, _one(_u(VaultMath.blendedEntry(held, entry, shares, paid))));
    }

    function _perfFeeShares() internal {
        _perfCase(100e18, 1e18, 1.5e18, 2000, false);
        _perfCase(100e18, 1e18, 1.5e18, 2000, true);
        _perfCase(100e18, 1e18, 0.9e18, 2000, false);
        _perfCase(100e18, 1e18, 1.5e18, 0, false);
        _perfCase(100e18, 0, 1e18, 10_000, false);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _perfCase(_rand(1, 1e27), _rand(1e12, 1e22), _rand(1e12, 1e22), uint16(_rand(0, 5000)), _rand(0, 4) == 0);
        }
    }

    function _perfCase(uint256 shares, uint256 entry, uint256 pOut, uint16 feeBps, bool exempt) internal {
        string[] memory inputs = new string[](5);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4]) =
        (_u(shares), _u(entry), _u(pOut), _u(feeBps), _b(exempt));
        _add("perfFeeShares", inputs, _one(_u(VaultMath.perfFeeShares(shares, entry, pOut, feeBps, exempt))));
    }

    function _referralSplit() internal {
        _splitCase(1000e6, 2000, 2500, true);
        _splitCase(1000e6, 2000, 2500, false);
        _splitCase(1000e6, 10_000, 0, true);
        _splitCase(0, 10_000, 10_000, true);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _splitCase(_rand(0, 1e27), uint16(_rand(0, 10_000)), uint16(_rand(0, 10_000)), _rand(0, 2) == 0);
        }
    }

    function _splitCase(uint256 fee, uint16 platformBps, uint16 shareBps, bool hasReferrer) internal {
        (uint256 toReferrer, uint256 toPlatform, uint256 toLeader) =
            VaultMath.referralSplit(fee, platformBps, shareBps, hasReferrer);
        string[] memory inputs = new string[](4);
        (inputs[0], inputs[1], inputs[2], inputs[3]) = (_u(fee), _u(platformBps), _u(shareBps), _b(hasReferrer));
        string[] memory outputs = new string[](3);
        (outputs[0], outputs[1], outputs[2]) = (_u(toReferrer), _u(toPlatform), _u(toLeader));
        _add("referralSplit", inputs, outputs);
    }

    function _closeNotional() internal {
        uint256[] memory perps = new uint256[](2);
        perps[0] = (uint256(224_000) << 128) | 250_000; // 2,240 HYPE at 25
        perps[1] = (uint256(10) << 128) | 900_000_000; // 0.0001 BTC at 90,000 (9 USD: under the minimum)
        uint256[] memory spots = new uint256[](1);
        spots[0] = 2500e6;
        _closeCase(perps, 0, spots, true, 1e18, 10e18);
        _closeCase(perps, 0, spots, true, 1, 1e27);
        _closeCase(new uint256[](0), 56_000e6, spots, false, 9e18, 10e18);
        _closeCase(new uint256[](0), 0, new uint256[](0), true, 1e18, 1e18);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            uint256 n = _rand(0, 4);
            uint256[] memory rp = new uint256[](n);
            for (uint256 j = 0; j < n; j++) {
                rp[j] = (_rand(1, 1e12) << 128) | _rand(1, 1e10);
            }
            uint256 m = _rand(0, 3);
            uint256[] memory rs = new uint256[](m);
            for (uint256 j = 0; j < m; j++) {
                rs[j] = _rand(0, 1e12);
            }
            uint256 den = _rand(1e15, 1e27);
            _closeCase(rp, _rand(0, 1e15), rs, _rand(0, 2) == 0, _rand(1, den), den);
        }
    }

    function _closeCase(
        uint256[] memory perps,
        uint256 perpNotional,
        uint256[] memory spots,
        bool perPosition,
        uint256 num,
        uint256 den
    ) internal {
        (uint256 charged, uint256 sendable) = VaultMath.closeNotional(perps, perpNotional, spots, perPosition, num, den);
        string[] memory inputs = new string[](6);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4], inputs[5]) =
        (_list(perps), _u(perpNotional), _list(spots), _b(perPosition), _u(num), _u(den));
        _add("closeNotional", inputs, _two(_u(charged), _u(sendable)));
    }

    function _exit() internal {
        _exitCase(1000e18, 1e18, 5000e6, 200, 5, 10);
        _exitCase(1000e18, 1e18, 1_000_000e6, 500, 20, 100); // the charge capped at the gross
        _exitCase(1000e18, 1e18, 0, 10, 0, 0);
        _exitCase(1, 1e12, 1, 500, 20, 100);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _exitCase(
                _rand(1, 1e27),
                _rand(1e12, 1e22),
                _rand(0, 1e15),
                uint16(_rand(10, 500)),
                uint16(_rand(0, 20)),
                uint16(_rand(0, 100))
            );
        }
    }

    function _exitCase(uint256 burned, uint256 pOut, uint256 notional, uint16 slip, uint16 taker, uint16 close)
        internal
    {
        (uint256 gross, uint256 charge, uint256 paid) = VaultMath.exit(burned, pOut, notional, slip, taker, close);
        string[] memory inputs = new string[](6);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4], inputs[5]) =
        (_u(burned), _u(pOut), _u(notional), _u(slip), _u(taker), _u(close));
        string[] memory outputs = new string[](3);
        (outputs[0], outputs[1], outputs[2]) = (_u(gross), _u(charge), _u(paid));
        _add("exit", inputs, outputs);
    }

    function _resolve() internal {
        _resolveCase(900e6, 1000e18, 100e18, 500e6, 1000e6);
        _resolveCase(900e6, 1000e18, 100e18, 0, 1000e6);
        _resolveCase(900e6, 1000e18, 100e18, 1000e6, 1000e6);
        _resolveCase(900e6, 1000e18, 100e18, 0, 0);
        _resolveCase(900e6, 1000e18, 100e18, 2000e6, 1000e6); // more than sent: in full
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            uint256 sent = _rand(0, 1e15);
            _resolveCase(_rand(0, 1e15), _rand(0, 1e27), _rand(0, 1e26), _rand(0, sent + 1), sent);
        }
    }

    function _resolveCase(uint256 paid, uint256 burned, uint256 feeShares, uint256 filled, uint256 sent) internal {
        VaultMath.Resolution memory r = VaultMath.resolve(paid, burned, feeShares, filled, sent);
        string[] memory inputs = new string[](5);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4]) =
        (_u(paid), _u(burned), _u(feeShares), _u(filled), _u(sent));
        string[] memory outputs = new string[](6);
        (outputs[0], outputs[1], outputs[2]) = (_u(r.filledBps), _u(r.assetsKept), _u(r.sharesKept));
        (outputs[3], outputs[4], outputs[5]) = (_u(r.feeKept), _u(r.sharesBack), _u(r.feeBack));
        _add("resolve", inputs, outputs);
    }

    function _filledOf() internal {
        _filledCase(224_000, 201_600, 22_400, 50_400e6);
        _filledCase(224_000, 201_600, 224_000, 50_400e6);
        _filledCase(224_000, 201_600, 0, 50_400e6);
        _filledCase(224_000, 201_600, 300_000, 50_400e6);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            uint64 before = uint64(_rand(1, 1e15));
            _filledCase(before, uint64(_rand(1, before)), uint64(_rand(0, 2e15)), uint64(_rand(0, 1e14)));
        }
    }

    function _filledCase(uint64 before, uint64 part, uint64 now_, uint64 notional) internal {
        string[] memory inputs = new string[](4);
        (inputs[0], inputs[1], inputs[2], inputs[3]) = (_u(before), _u(part), _u(now_), _u(notional));
        _add("filledOf", inputs, _one(_u(VaultMath.filledOf(before, part, now_, notional))));
    }

    function _slice() internal {
        _sliceCase(224_000, 1e18, 10e18, 25e8, 1e4, false);
        _sliceCase(10, 1e18, 2e18, 90_000e8, 1e7, false); // 9 USD: dropped
        _sliceCase(10, 1e18, 2e18, 90_000e8, 1e7, true); // grown to the minimum (the whole position)
        _sliceCase(1000, 1e18, 10e18, 25e8, 1e4, true);
        _sliceCase(0, 1e18, 10e18, 25e8, 1e4, true);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            uint256 den = _rand(1e15, 1e27);
            uint256 unit = 10 ** _rand(2, 10);
            _sliceCase(_rand(0, 1e12), _rand(1, den), den, _rand(1e6, 1e14), unit, _rand(0, 2) == 0);
        }
    }

    function _sliceCase(uint256 size, uint256 num, uint256 den, uint256 px, uint256 unit, bool grow) internal {
        (uint256 part, uint256 notional) = VaultMath.slice(size, num, den, px, unit, grow);
        string[] memory inputs = new string[](6);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4], inputs[5]) =
        (_u(size), _u(num), _u(den), _u(px), _u(unit), _b(grow));
        _add("slice", inputs, _two(_u(part), _u(notional)));
    }

    function _tradeFee() internal {
        _tradeCase(5000e6, 10_000e6, 5, 100e18, 1000e18, 1000e6, 500);
        _tradeCase(50_000e6, 10_000e6, 5, 100e18, 1000e18, 1000e6, 0); // capped at the order cap, no minimum
        _tradeCase(5000e6, 10_000e6, 0, 100e18, 1000e18, 1000e6, 500);
        _tradeCase(5000e6, 10_000e6, 5, 100e18, 1000e18, 0, 500); // worth nothing at the exit side
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            uint256 supply = _rand(1e15, 1e27);
            _tradeCase(
                _rand(0, 1e15),
                _rand(0, 1e15),
                uint16(_rand(0, 10)),
                _rand(0, supply),
                supply,
                _rand(0, 1e15),
                uint16(_rand(0, 9000))
            );
        }
    }

    function _tradeCase(
        uint256 notional,
        uint256 cap,
        uint16 rate,
        uint256 leaderShares,
        uint256 supply,
        uint256 exitAssets,
        uint16 minShareBps
    ) internal {
        uint256 pendingBurned = supply / 7;
        (uint256 fee, uint256 shares, uint256 free, uint256 price) =
            VaultMath.tradeFee(notional, cap, rate, leaderShares, supply, pendingBurned, exitAssets, minShareBps);
        string[] memory inputs = new string[](8);
        (inputs[0], inputs[1], inputs[2], inputs[3]) = (_u(notional), _u(cap), _u(rate), _u(leaderShares));
        (inputs[4], inputs[5], inputs[6], inputs[7]) = (_u(supply), _u(pendingBurned), _u(exitAssets), _u(minShareBps));
        string[] memory outputs = new string[](4);
        (outputs[0], outputs[1], outputs[2], outputs[3]) = (_u(fee), _u(shares), _u(free), _u(price));
        _add("tradeFee", inputs, outputs);
    }

    function _orderCapAndExposure() internal {
        _capCase(1000e6, 5000);
        _capCase(-5e6, 5000);
        _capCase(0, 10_000);
        _exposureCase(50_000e6, 10_000e6, 45_000e6, 2000e6, 1000e6);
        _exposureCase(50_000e6, 10_000e6, 60_000e6, 0, 0);
        _exposureCase(0, 0, 0, 0, 0);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _capCase(int256(_rand(0, 2e15)) - 1e15, _rand(0, 50_000));
            _exposureCase(_rand(0, 1e15), _rand(0, 1e15), _rand(0, 1e15), _rand(0, 1e15), _rand(0, 1e15));
        }
    }

    function _capCase(int256 nav, uint256 maxBps) internal {
        _add("orderCap", _two(_int(nav), _u(maxBps)), _one(_u(VaultMath.orderCap(nav, maxBps))));
    }

    function _exposureCase(uint256 positions, uint256 recent, uint256 base, uint256 resting, uint256 notional)
        internal
    {
        string[] memory inputs = new string[](5);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4]) =
        (_u(positions), _u(recent), _u(base), _u(resting), _u(notional));
        _add("exposure", inputs, _one(_u(VaultMath.exposure(positions, recent, base, resting, notional))));
    }

    function _deployable() internal {
        _deployCase(1000e6, 10_000e6, 500);
        _deployCase(100e6, 10_000e6, 500);
        _deployCase(100e6, -1e6, 500);
        _deployCase(0, 1e6, 0);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _deployCase(_rand(0, 1e15), int256(_rand(0, 2e15)) - 1e15, uint16(_rand(0, 5000)));
        }
    }

    function _deployCase(uint256 idle, int256 nav, uint16 bufferBps) internal {
        string[] memory inputs = new string[](3);
        (inputs[0], inputs[1], inputs[2]) = (_u(idle), _int(nav), _u(bufferBps));
        _add("deployable", inputs, _one(_u(VaultMath.deployable(idle, nav, bufferBps))));
    }

    function _distribution() internal {
        _roundCase(1000e6, 1000e18);
        _roundCase(1, 1e27);
        _roundCase(0, 1e18);
        _payoutCase(100e18, 1.3e18, 1.2e18, 1e18, 2000, false);
        _payoutCase(100e18, 1.3e18, 0, 1e18, 2000, false);
        _payoutCase(100e18, 1.3e18, 0, 1e18, 2000, true);
        _payoutCase(100e18, 0.9e18, 0, 1e18, 2000, false);
        _payoutCase(2945e12, 1.299700000000000305e18, 1.2997e18, 1e18, 2000, false); // review 10, finding 1
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _roundCase(_rand(0, 1e15), _rand(1e15, 1e27));
            uint256 pps = _rand(0, 1e22);
            _payoutCase(
                _rand(0, 1e27), pps, _rand(0, pps + 1), _rand(0, 1e22), uint16(_rand(0, 5000)), _rand(0, 4) == 0
            );
        }
    }

    function _roundCase(uint256 idle, uint256 supply) internal {
        (uint256 add, uint256 setAside) = VaultMath.distributionRound(idle, supply);
        _add("distributionRound", _two(_u(idle), _u(supply)), _two(_u(add), _u(setAside)));
    }

    function _payoutCase(uint256 shares, uint256 pps, uint256 last, uint256 entry, uint16 feeBps, bool exempt)
        internal
    {
        (uint256 gross, uint256 fee) = VaultMath.distributionPayout(shares, pps, last, entry, feeBps, exempt);
        string[] memory inputs = new string[](6);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4], inputs[5]) =
        (_u(shares), _u(pps), _u(last), _u(entry), _u(feeBps), _b(exempt));
        _add("distributionPayout", inputs, _two(_u(gross), _u(fee)));
    }

    function _drawdownAndBand() internal {
        _drawdownCase(0.79e18, 1e18, 1e18, 2000);
        _drawdownCase(0.81e18, 1e18, 1e18, 2000);
        _drawdownCase(0.81e18, 0.9e18, 1.5e18, 2000);
        _drawdownCase(0, 1e18, 1e18, 10_000);
        _drawdownCase(0.05e18, 1e18, 1e18, 9000);
        _bandCase(0);
        _bandCase(3599);
        _bandCase(3600);
        _bandCase(9 hours);
        _bandCase(1000 days);
        for (uint256 i = 0; i < RANDOM_CASES; i++) {
            _drawdownCase(_rand(0, 2e18), _rand(1e12, 2e18), _rand(1e12, 2e18), uint16(_rand(300, 10_000)));
            _bandCase(_rand(0, 20 hours));
        }
    }

    function _drawdownCase(uint256 p, uint256 checkpoint, uint256 peak, uint16 limitBps) internal {
        string[] memory inputs = new string[](4);
        (inputs[0], inputs[1], inputs[2], inputs[3]) = (_u(p), _u(checkpoint), _u(peak), _u(limitBps));
        _add("belowDrawdown", inputs, _one(_b(VaultMath.belowDrawdown(p, checkpoint, peak, limitBps))));
    }

    function _bandCase(uint256 elapsed) internal {
        _add("emergencyBand", _one(_u(elapsed)), _one(_u(VaultMath.emergencyBand(elapsed))));
    }

    /*//////////////////////////////////////////////////////////////
                                Helpers
    //////////////////////////////////////////////////////////////*/

    function _randomAssets() internal returns (VaultMath.Assets memory a) {
        a.evm = _rand(0, 1e15);
        a.reserved = _rand(0, a.evm + 1);
        a.owed = _rand(0, 1e15);
        a.transit = _rand(0, 1e14);
        a.core = int256(_rand(0, 2e15)) - 1e14;
        a.unsellable = _rand(0, 1e9);
        a.gapUp = _rand(0, 1e12);
        a.gapDown = _rand(0, 1e12);
        a.supply = _rand(1e15, 1e27);
    }

    function _assetsIn(VaultMath.Assets memory a) internal pure returns (string[] memory inputs) {
        inputs = new string[](9);
        (inputs[0], inputs[1], inputs[2], inputs[3], inputs[4]) =
        (_u(a.evm), _u(a.reserved), _u(a.owed), _u(a.transit), _int(a.core));
        (inputs[5], inputs[6], inputs[7], inputs[8]) = (_u(a.unsellable), _u(a.gapUp), _u(a.gapDown), _u(a.supply));
    }

    /// @dev A deterministic number in [lo, hi) (or lo when hi <= lo).
    function _rand(uint256 lo, uint256 hi) internal returns (uint256) {
        seed = uint256(keccak256(abi.encode(seed)));
        return hi > lo ? lo + seed % (hi - lo) : lo;
    }

    function _add(string memory fn, string[] memory inputs, string[] memory outputs) internal {
        cases.push(
            string.concat("  {\"fn\": \"", fn, "\", \"in\": ", _json(inputs), ", \"out\": ", _json(outputs), "}")
        );
    }

    function _json(string[] memory items) internal pure returns (string memory s) {
        s = "[";
        for (uint256 i = 0; i < items.length; i++) {
            s = string.concat(s, i == 0 ? "" : ", ", items[i]);
        }
        s = string.concat(s, "]");
    }

    function _u(uint256 v) internal pure returns (string memory) {
        return string.concat("\"", vm.toString(v), "\"");
    }

    function _int(int256 v) internal pure returns (string memory) {
        return string.concat("\"", vm.toString(v), "\"");
    }

    function _b(bool v) internal pure returns (string memory) {
        return v ? "true" : "false";
    }

    function _list(uint256[] memory v) internal pure returns (string memory s) {
        s = "[";
        for (uint256 i = 0; i < v.length; i++) {
            s = string.concat(s, i == 0 ? "" : ", ", _u(v[i]));
        }
        s = string.concat(s, "]");
    }

    function _one(string memory a) internal pure returns (string[] memory out) {
        out = new string[](1);
        out[0] = a;
    }

    function _two(string memory a, string memory b) internal pure returns (string[] memory out) {
        out = new string[](2);
        (out[0], out[1]) = (a, b);
    }
}

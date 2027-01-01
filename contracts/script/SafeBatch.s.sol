// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";

/// @notice Writes Safe Transaction Builder batches (app.safe.global → Apps → Transaction Builder → drag the file in)
///         for a factory owned by a Safe. Used by Deploy.s.sol right after a deploy, and on its own:
///
///         Allowlist batch, from an allowlist file (script/allowlist/allowlist.py, reviewed by hand):
///           SAFE=0x… ALLOWLIST=script/allowlist/mainnet.json FACTORY=0x… forge script script/SafeBatch.s.sol
///         FACTORY unset: the factory of deployments/<CHAIN_ID>.json. FACTORY=placeholder: a template whose `to` is
///         the placeholder below, which the Transaction Builder refuses on import (nothing is sent to a wrong
///         address); script/safe/allowlist-mainnet.template.json is this output.
///
///         Output: deployments/safe/<chainId>-allowlist.json. No RPC is needed; nothing is sent.
/// @dev The batches set `contractMethod` and `contractInputsValues` (the format the Transaction Builder exports), so
///      the Safe screen shows each call by name. No `checksum` in `meta`: the builder warns once on import, which is
///      expected for a generated file.
abstract contract SafeBatchWriter is Script {
    /// @dev `to` of a template. Not an address on purpose.
    string internal constant FACTORY_PLACEHOLDER = "0xFACTORY_ADDRESS_FILLED_AFTER_DEPLOY";

    /// @notice A Transaction Builder file with the allowlist calls of `allowlistPath` (spot pairs, HIP-3 dexes, closing
    ///         bands) sent to `factory`.
    function _allowlistBatch(uint256 chainId, address safe, string memory factory, string memory allowlistPath)
        internal
        view
        returns (string memory json, uint256 spots, uint256 dexes)
    {
        string memory list = vm.readFile(allowlistPath);
        uint256[] memory spotIndexes = vm.parseJsonUintArray(list, ".spotIndexes");
        uint256[] memory oraclePerps = vm.parseJsonUintArray(list, ".oraclePerps");
        uint256[] memory dexIndexes = vm.parseJsonUintArray(list, ".hip3DexIndexes");
        require(spotIndexes.length == oraclePerps.length, "allowlist: spot lists differ");
        spots = spotIndexes.length;
        dexes = dexIndexes.length;

        string memory txs;
        for (uint256 i = 0; i < spotIndexes.length; i++) {
            require(spotIndexes[i] <= type(uint64).max && oraclePerps[i] < 10_000, "allowlist: bad spot entry");
            txs = _append(
                txs,
                _tx(
                    factory,
                    "setSpotMarket",
                    '[{"internalType":"uint64","name":"spotIndex","type":"uint64"},'
                    '{"internalType":"uint32","name":"oraclePerp","type":"uint32"},'
                    '{"internalType":"bool","name":"allowed","type":"bool"}]',
                    string.concat(
                        '{"spotIndex":"',
                        vm.toString(spotIndexes[i]),
                        '","oraclePerp":"',
                        vm.toString(oraclePerps[i]),
                        '","allowed":"true"}'
                    )
                )
            );
        }
        for (uint256 i = 0; i < dexIndexes.length; i++) {
            require(dexIndexes[i] > 0 && dexIndexes[i] <= type(uint32).max, "allowlist: bad dex entry");
            txs = _append(
                txs,
                _tx(
                    factory,
                    "setHip3Dex",
                    '[{"internalType":"uint32","name":"dex","type":"uint32"},'
                    '{"internalType":"bool","name":"allowed","type":"bool"}]',
                    string.concat('{"dex":"', vm.toString(dexIndexes[i]), '","allowed":"true"}')
                )
            );
        }
        txs = _append(txs, _bandTxs(factory, list));
        json = _batch(
            chainId,
            safe,
            "OpenVaults: allowlist of the new VaultFactory",
            string.concat(
                vm.toString(spots),
                " setSpotMarket + ",
                vm.toString(dexes),
                " setHip3Dex (+ the file's setCloseBps) on ",
                factory,
                ", from ",
                allowlistPath
            ),
            txs
        );
    }

    /// @dev The `setCloseBps` entries of an allowlist batch, from the file's `closeBpsAssets` / `closeBpsValues` (empty
    ///      when it names no closing band).
    function _bandTxs(string memory factory, string memory list) internal pure returns (string memory txs) {
        uint256[] memory assets = vm.parseJsonUintArray(list, ".closeBpsAssets");
        uint256[] memory bands = vm.parseJsonUintArray(list, ".closeBpsValues");
        require(assets.length == bands.length, "allowlist: closing band lists differ");
        for (uint256 i = 0; i < assets.length; i++) {
            require(assets[i] <= type(uint32).max && bands[i] <= type(uint16).max, "allowlist: bad band entry");
            txs = _append(
                txs,
                _tx(
                    factory,
                    "setCloseBps",
                    '[{"internalType":"uint32","name":"asset","type":"uint32"},'
                    '{"internalType":"uint16","name":"bps","type":"uint16"}]',
                    string.concat('{"asset":"', vm.toString(assets[i]), '","bps":"', vm.toString(bands[i]), '"}')
                )
            );
        }
    }

    /// @notice One Transaction Builder entry calling `method` with named string inputs.
    function _tx(string memory to, string memory method, string memory inputs, string memory values)
        internal
        pure
        returns (string memory)
    {
        return string.concat(
            '{"to":"',
            to,
            '","value":"0","data":null,"contractMethod":{"inputs":',
            inputs,
            ',"name":"',
            method,
            '","payable":false},"contractInputsValues":',
            values,
            "}"
        );
    }

    /// @notice One Transaction Builder entry with raw calldata (for a struct argument).
    function _rawTx(address to, bytes memory data) internal pure returns (string memory) {
        return string.concat(
            '{"to":"',
            vm.toString(to),
            '","value":"0","data":"',
            vm.toString(data),
            '","contractMethod":null,"contractInputsValues":null}'
        );
    }

    function _append(string memory list, string memory item) internal pure returns (string memory) {
        if (bytes(item).length == 0) return list;
        return bytes(list).length == 0 ? item : string.concat(list, ",", item);
    }

    function _batch(uint256 chainId, address safe, string memory name, string memory description, string memory txs)
        internal
        view
        returns (string memory)
    {
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(chainId),
            '","createdAt":',
            vm.toString(vm.unixTime()),
            ',"meta":{"name":"',
            name,
            '","description":"',
            description,
            '","txBuilderVersion":"1.18.0","createdFromSafeAddress":"',
            vm.toString(safe),
            '","createdFromOwnerAddress":""},"transactions":[',
            txs,
            "]}"
        );
    }

    function _write(string memory dir, string memory file, string memory json) internal returns (string memory path) {
        string memory folder = string.concat(vm.projectRoot(), "/", dir, "/safe");
        vm.createDir(folder, true);
        path = string.concat(folder, "/", file);
        vm.writeFile(path, string.concat(json, "\n"));
    }
}

/// @notice Stand-alone allowlist batch (see SafeBatchWriter). Env: SAFE, ALLOWLIST; optional FACTORY ("placeholder"
///         for a template), CHAIN_ID (default 999), DEPLOYMENTS_DIR (default "deployments").
contract SafeBatch is SafeBatchWriter {
    function run() external {
        uint256 chainId = vm.envOr("CHAIN_ID", uint256(999));
        address safe = vm.envAddress("SAFE");
        string memory allowlist = vm.envString("ALLOWLIST");
        string memory dir = vm.envOr("DEPLOYMENTS_DIR", string("deployments"));
        string memory factory = vm.envOr("FACTORY", string(""));
        bool template = keccak256(bytes(factory)) == keccak256("placeholder");
        if (template) {
            factory = FACTORY_PLACEHOLDER;
        } else if (bytes(factory).length == 0) {
            string memory deployment =
                vm.readFile(string.concat(vm.projectRoot(), "/", dir, "/", vm.toString(chainId), ".json"));
            factory = vm.toString(vm.parseJsonAddress(deployment, ".factory"));
        } else {
            factory = vm.toString(vm.parseAddress(factory));
        }
        (string memory json, uint256 spots, uint256 dexes) = _allowlistBatch(chainId, safe, factory, allowlist);
        string memory path = _write(
            dir, string.concat(vm.toString(chainId), template ? "-allowlist.template.json" : "-allowlist.json"), json
        );
        console.log("Safe batch:", path);
        console.log("  factory", factory);
        console.log("  setSpotMarket calls", spots);
        console.log("  setHip3Dex calls", dexes);
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {StrictRandomActions} from "./StrictRandomActions.sol";
import {StrictRandomGhost} from "./StrictRandomGhost.sol";

/// @notice Random actions by many depositors, the leader, the trading key and outsiders against one strict (Public)
///         vault holding many markets, while prices move and HyperCore runs orders late, refuses actions and ignores
///         cancels. Nothing in the handler reverts on a broken rule (the campaign runs with fail_on_revert = false):
///         every rule that breaks is recorded (`violations`, `firstViolation`) and the invariant asserts none did.
///         See StrictRandomInvariants.t.sol for the list of rules.
///         Built in layers: StrictRandomGhost (state and helpers), StrictRandomChecks (the call wrapper and the
///         rules), StrictRandomActions (what the campaign calls).
contract StrictRandomHandler is StrictRandomActions {
    constructor(
        OpenVault vault_,
        VaultFactory factory_,
        address platformOwner_,
        address trader_,
        address[] memory depositors_,
        address[] memory outsiders_,
        uint32[] memory perps_,
        uint32[] memory spotAssets_,
        uint32[] memory spotOracles_
    )
        StrictRandomGhost(
            vault_, factory_, platformOwner_, trader_, depositors_, outsiders_, perps_, spotAssets_, spotOracles_
        )
    {}
}

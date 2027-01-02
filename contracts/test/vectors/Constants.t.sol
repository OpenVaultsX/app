// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {OpenVaultHolders} from "../../src/OpenVaultHolders.sol";
import {ReferralRouter} from "../../src/ReferralRouter.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {VaultProfileRegistry} from "../../src/VaultProfileRegistry.sol";
import {CoreOrders} from "../../src/libraries/CoreOrders.sol";
import {CoreValuation} from "../../src/libraries/CoreValuation.sol";
import "../../src/types/Constants.sol" as Constants;
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @dev Reads OpenVaultBase's constants, the internal ones too, from a contract that inherits it.
contract VaultConstantsProbe is OpenVaultHolders {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function serialize() external returns (string memory j) {
        j = VM.serializeString("OpenVaultBase", "BPS", VM.toString(BPS));
        j = VM.serializeString("OpenVaultBase", "PPM", VM.toString(PPM));
        j = VM.serializeString("OpenVaultBase", "PRICE_SCALE", VM.toString(PRICE_SCALE));
        j = VM.serializeString("OpenVaultBase", "INITIAL_PRICE", VM.toString(INITIAL_PRICE));
        j = VM.serializeString("OpenVaultBase", "MIN_DEPOSIT_PRICE", VM.toString(MIN_DEPOSIT_PRICE));
        j = VM.serializeString("OpenVaultBase", "DEAD_SHARES", VM.toString(DEAD_SHARES));
        j = VM.serializeString("OpenVaultBase", "MAX_ACTIVATION_CUT", VM.toString(MAX_ACTIVATION_CUT));
        j = VM.serializeString("OpenVaultBase", "USDC_TOKEN", VM.toString(USDC_TOKEN));
        j = VM.serializeString("OpenVaultBase", "WITHDRAWAL_GRACE", VM.toString(WITHDRAWAL_GRACE));
        j = VM.serializeString("OpenVaultBase", "DUST_USD", VM.toString(DUST_USD));
        j = VM.serializeString("OpenVaultBase", "MAX_WITHDRAW_MARKETS", VM.toString(MAX_WITHDRAW_MARKETS));
        j = VM.serializeString("OpenVaultBase", "FRACTION_ONE", VM.toString(FRACTION_ONE));
        j = VM.serializeString("OpenVaultBase", "ROUND_BUFFER_BPS", VM.toString(ROUND_BUFFER_BPS));
        j = VM.serializeString("OpenVaultBase", "MIN_FUNDS_REQUEST_USD", VM.toString(MIN_FUNDS_REQUEST_USD));
        j = VM.serializeString("OpenVaultBase", "FUNDS_REQUEST_DELAY", VM.toString(FUNDS_REQUEST_DELAY));
        j = VM.serializeString("OpenVaultBase", "DRAWDOWN_WINDOW", VM.toString(DRAWDOWN_WINDOW));
        j = VM.serializeString("OpenVaultBase", "DRAWDOWN_PEAK_CAP_BPS", VM.toString(DRAWDOWN_PEAK_CAP_BPS));
        j = VM.serializeString("OpenVaultBase", "PRICE_CONFIRM_DELAY", VM.toString(PRICE_CONFIRM_DELAY));
        j = VM.serializeString("OpenVaultBase", "UNTRACKED_STEP_BPS", VM.toString(UNTRACKED_STEP_BPS));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_STEP_DELAY", VM.toString(EMERGENCY_STEP_DELAY));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_BAND_START_BPS", VM.toString(EMERGENCY_BAND_START_BPS));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_BAND_PER_HOUR_BPS", VM.toString(EMERGENCY_BAND_PER_HOUR_BPS));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_PRICE_BAND_BPS", VM.toString(EMERGENCY_PRICE_BAND_BPS));
        j = VM.serializeString("OpenVaultBase", "ON_THE_SIDE", VM.toString(ON_THE_SIDE));
        j = VM.serializeString("OpenVaultBase", "DEPOSIT_SIDE", VM.toString(DEPOSIT_SIDE));
        j = VM.serializeString("OpenVaultBase", "MAX_PER_CALL", VM.toString(MAX_PER_CALL));
        j = VM.serializeString("OpenVaultBase", "PRUNE_FLOOR_BLOCKS", VM.toString(PRUNE_FLOOR_BLOCKS));
        j = VM.serializeString("OpenVaultBase", "CANCEL_RELEASE_SECONDS", VM.toString(CANCEL_RELEASE_SECONDS));
        j = VM.serializeString("OpenVaultBase", "IN_FLIGHT_FLOOR_BLOCKS", VM.toString(IN_FLIGHT_FLOOR_BLOCKS));
        j = VM.serializeString("OpenVaultBase", "CLOSES_PER_CALL", VM.toString(CLOSES_PER_CALL));
        j = VM.serializeString("OpenVaultBase", "MAX_ACTIVE", VM.toString(MAX_ACTIVE));
        j = VM.serializeString("OpenVaultBase", "SPOT_ASSET_OFFSET", VM.toString(SPOT_ASSET_OFFSET));
        j = VM.serializeString("OpenVaultBase", "HIP3_ASSET_OFFSET", VM.toString(HIP3_ASSET_OFFSET));
        j = VM.serializeString("OpenVaultBase", "MAX_PERP_DEXES", VM.toString(MAX_PERP_DEXES));
        j = VM.serializeString("OpenVaultBase", "MAX_TRACKED_SPOTS", VM.toString(MAX_TRACKED_SPOTS));
        j = VM.serializeString("OpenVaultBase", "MAX_CORE_VAULTS", VM.toString(MAX_CORE_VAULTS));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_LEADER", VM.toString(EMERGENCY_LEADER));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_DRAWDOWN", VM.toString(EMERGENCY_DRAWDOWN));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_OVERDUE", VM.toString(EMERGENCY_OVERDUE));
        j = VM.serializeString("OpenVaultBase", "EMERGENCY_KEY_MISUSE", VM.toString(EMERGENCY_KEY_MISUSE));
    }
}

/// @notice Every numeric constant of the contracts the site reads, evaluated by the compiler: the file-level ones of
///         types/Constants.sol and the contracts' and libraries' own, as `{contract: {NAME: "decimal"}}` in
///         `constants.json`. `web/scripts/contracts/constants.mjs` turns it into lib/contracts/generated/constants.ts and
///         checks it against the constants the compiler's AST lists. Rewritten with WRITE_GENERATED=true:
///         `WRITE_GENERATED=true forge test --match-path 'test/{vectors,gas}/*'`.
contract ConstantsTest is VaultTestBase {
    string internal constant PATH = "constants.json";

    function test_writeConstants() public {
        string memory key = "constants";
        vm.serializeString(key, "Constants", _shared());
        vm.serializeString(key, "OpenVaultBase", new VaultConstantsProbe().serialize());
        vm.serializeString(key, "VaultFactory", _factory(factory));
        vm.serializeString(
            key,
            "VaultAccountFactory",
            _accountFactory(new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), 0))
        );
        vm.serializeString(key, "VaultAccount", _account(new VaultAccount()));
        vm.serializeString(key, "VaultProfileRegistry", _profiles(new VaultProfileRegistry(owner)));
        vm.serializeString(key, "ReferralRouter", _referralRouter(referralRouter));
        vm.serializeString(key, "CoreOrders", _orders());
        string memory json = vm.serializeString(key, "CoreValuation", _valuation());
        string memory path = string.concat(vm.projectRoot(), "/", PATH);
        // Written only on request (WRITE_GENERATED=true); a plain `forge test` fails while the committed file differs,
        // so a changed constant cannot reach the site with its old value.
        if (vm.envOr("WRITE_GENERATED", false)) {
            vm.writeJson(json, path);
        } else {
            assertEq(
                keccak256(vm.parseJson(vm.readFile(path))),
                keccak256(vm.parseJson(json)),
                "constants.json is stale: run with WRITE_GENERATED=true"
            );
        }
    }

    function _put(string memory key, string memory name, uint256 value) internal returns (string memory) {
        return vm.serializeString(key, name, vm.toString(value));
    }

    function _shared() internal returns (string memory j) {
        j = _put("Constants", "BPS", Constants.BPS);
        j = _put("Constants", "PPM", Constants.PPM);
        j = _put("Constants", "USDC_TOKEN", Constants.USDC_TOKEN);
        j = _put("Constants", "ABSTRACTION_STANDARD", Constants.ABSTRACTION_STANDARD);
        j = _put("Constants", "SPOT_ASSET_OFFSET", Constants.SPOT_ASSET_OFFSET);
        j = _put("Constants", "HIP3_ASSET_OFFSET", Constants.HIP3_ASSET_OFFSET);
        j = _put("Constants", "HIP3_DEX_ASSETS", Constants.HIP3_DEX_ASSETS);
        j = _put("Constants", "MIN_ORDER_USD", Constants.MIN_ORDER_USD);
        j = _put("Constants", "EMERGENCY_STEP_DELAY", Constants.EMERGENCY_STEP_DELAY);
        j = _put("Constants", "UNTRACKED_STEP_BPS", Constants.UNTRACKED_STEP_BPS);
        j = _put("Constants", "UNTRACKED_PEAK_DECAY_BPS", Constants.UNTRACKED_PEAK_DECAY_BPS);
        j = _put("Constants", "TOKEN_SALE_WAIT", Constants.TOKEN_SALE_WAIT);
        j = _put("Constants", "NO_EXPOSURE_CAP_BPS", Constants.NO_EXPOSURE_CAP_BPS);
        j = _put("Constants", "PRICE_SCALE", Constants.PRICE_SCALE);
        j = _put("Constants", "INITIAL_PRICE", Constants.INITIAL_PRICE);
        j = _put("Constants", "MIN_DEPOSIT_PRICE", Constants.MIN_DEPOSIT_PRICE);
        j = _put("Constants", "MIN_CLOSE_BPS", Constants.MIN_CLOSE_BPS);
        j = _put("Constants", "MAX_CLOSE_BPS", Constants.MAX_CLOSE_BPS);
        j = _put("Constants", "FRACTION_ONE", Constants.FRACTION_ONE);
        j = _put("Constants", "ROUND_BUFFER_BPS", Constants.ROUND_BUFFER_BPS);
        j = _put("Constants", "MIN_FUNDS_REQUEST_USD", Constants.MIN_FUNDS_REQUEST_USD);
        j = _put("Constants", "MAX_WITHDRAW_MARKETS", Constants.MAX_WITHDRAW_MARKETS);
        j = _put("Constants", "DRAWDOWN_PEAK_CAP_BPS", Constants.DRAWDOWN_PEAK_CAP_BPS);
        j = _put("Constants", "EMERGENCY_BAND_START_BPS", Constants.EMERGENCY_BAND_START_BPS);
        j = _put("Constants", "EMERGENCY_BAND_PER_HOUR_BPS", Constants.EMERGENCY_BAND_PER_HOUR_BPS);
        j = _put("Constants", "EMERGENCY_PRICE_BAND_BPS", Constants.EMERGENCY_PRICE_BAND_BPS);
    }

    function _factory(VaultFactory c) internal returns (string memory j) {
        j = _put("VaultFactory", "MAX_PERFORMANCE_FEE_BPS", c.MAX_PERFORMANCE_FEE_BPS());
        j = _put("VaultFactory", "MAX_PLATFORM_FEE_SHARE_BPS", c.MAX_PLATFORM_FEE_SHARE_BPS());
        j = _put("VaultFactory", "MAX_ENTRY_FEE_BPS", c.MAX_ENTRY_FEE_BPS());
        j = _put("VaultFactory", "MAX_CLOSE_FEE_BPS", c.MAX_CLOSE_FEE_BPS());
        j = _put("VaultFactory", "MAX_PLATFORM_ENTRY_FEE_PPM", c.MAX_PLATFORM_ENTRY_FEE_PPM());
        j = _put("VaultFactory", "MAX_REFERRAL_SHARE_BPS", c.MAX_REFERRAL_SHARE_BPS());
        j = _put("VaultFactory", "MAX_REFERRAL_TRADE_SHARE_BPS", c.MAX_REFERRAL_TRADE_SHARE_BPS());
        j = _put("VaultFactory", "MAX_BUILDER_FEE_RATE", c.MAX_BUILDER_FEE_RATE());
        j = _put("VaultFactory", "MIN_DRAWDOWN_BPS", c.MIN_DRAWDOWN_BPS());
        j = _put("VaultFactory", "MAX_MIN_LEADER_SHARE_BPS", c.MAX_MIN_LEADER_SHARE_BPS());
        j = _put("VaultFactory", "MIN_ORDER_USD", c.MIN_ORDER_USD());
        j = _put("VaultFactory", "MAX_PRICE_BAND_BPS", c.MAX_PRICE_BAND_BPS());
        j = _put("VaultFactory", "MIN_SEED", c.MIN_SEED());
        j = _put("VaultFactory", "MAX_LOCKUP", c.MAX_LOCKUP());
        j = _put("VaultFactory", "MAX_LIQUIDITY_BUFFER_BPS", c.MAX_LIQUIDITY_BUFFER_BPS());
        j = _put("VaultFactory", "MIN_EXPOSURE_BPS", c.MIN_EXPOSURE_BPS());
        j = _put("VaultFactory", "NO_EXPOSURE_CAP_BPS", c.NO_EXPOSURE_CAP_BPS());
        j = _put("VaultFactory", "MIN_MIN_WITHDRAWAL", c.MIN_MIN_WITHDRAWAL());
        j = _put("VaultFactory", "MAX_MIN_WITHDRAWAL", c.MAX_MIN_WITHDRAWAL());
        j = _put("VaultFactory", "MIN_MAX_TRADER_TTL", c.MIN_MAX_TRADER_TTL());
        j = _put("VaultFactory", "MAX_MAX_TRADER_TTL", c.MAX_MAX_TRADER_TTL());
        j = _put("VaultFactory", "MIN_CORE_CREDIT_BLOCKS", c.MIN_CORE_CREDIT_BLOCKS());
        j = _put("VaultFactory", "MAX_CORE_CREDIT_BLOCKS", c.MAX_CORE_CREDIT_BLOCKS());
        j = _put("VaultFactory", "MAX_TAKER_FEE_BPS", c.MAX_TAKER_FEE_BPS());
        j = _put("VaultFactory", "MAX_PLATFORM_TRADE_FEE_BPS", c.MAX_PLATFORM_TRADE_FEE_BPS());
        j = _put("VaultFactory", "MIN_CLOSE_BPS", c.MIN_CLOSE_BPS());
        j = _put("VaultFactory", "MAX_CLOSE_BPS", c.MAX_CLOSE_BPS());
    }

    function _accountFactory(VaultAccountFactory c) internal returns (string memory j) {
        j = _put("VaultAccountFactory", "MAX_PLATFORM_ENTRY_FEE_BPS", c.MAX_PLATFORM_ENTRY_FEE_BPS());
        j = _put("VaultAccountFactory", "MIN_FIRST_DEPOSIT", c.MIN_FIRST_DEPOSIT());
    }

    function _account(VaultAccount c) internal returns (string memory j) {
        j = _put("VaultAccount", "USDC_TOKEN", c.USDC_TOKEN());
        j = _put("VaultAccount", "ACCOUNT_FEE", c.ACCOUNT_FEE());
        j = _put("VaultAccount", "MIN_VAULT_BALANCE", c.MIN_VAULT_BALANCE());
    }

    function _profiles(VaultProfileRegistry c) internal returns (string memory j) {
        j = _put("VaultProfileRegistry", "MAX_VALUE", c.MAX_VALUE());
        j = _put("VaultProfileRegistry", "MAX_KEYS", c.MAX_KEYS());
    }

    function _referralRouter(ReferralRouter c) internal returns (string memory j) {
        j = _put("ReferralRouter", "MIN_CODE_LENGTH", c.MIN_CODE_LENGTH());
        j = _put("ReferralRouter", "MAX_CODE_LENGTH", c.MAX_CODE_LENGTH());
        j = _put("ReferralRouter", "MIN_REFERRAL_DURATION", c.MIN_REFERRAL_DURATION());
        j = _put("ReferralRouter", "MAX_REFERRAL_DURATION", c.MAX_REFERRAL_DURATION());
        j = _put("ReferralRouter", "MAX_REFEREE_DISCOUNT", c.MAX_REFEREE_DISCOUNT());
    }

    function _orders() internal returns (string memory j) {
        j = _put("CoreOrders", "PERP_MAX_DECIMALS", CoreOrders.PERP_MAX_DECIMALS);
        j = _put("CoreOrders", "SPOT_MAX_DECIMALS", CoreOrders.SPOT_MAX_DECIMALS);
        j = _put("CoreOrders", "MARKETS_PER_CALL", CoreOrders.MARKETS_PER_CALL);
        j = _put("CoreOrders", "VAULT_LEAVE_BPS", CoreOrders.VAULT_LEAVE_BPS);
        j = _put("CoreOrders", "MIN_VAULT_LEAVE", CoreOrders.MIN_VAULT_LEAVE);
    }

    function _valuation() internal returns (string memory j) {
        j = _put("CoreValuation", "PRECOMPILE_GAS", CoreValuation.PRECOMPILE_GAS);
    }
}

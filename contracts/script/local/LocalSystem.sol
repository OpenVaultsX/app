// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

import {LocalCore} from "./LocalCore.sol";

// DEV ONLY. Runtime code of these contracts is copied (anvil_setCode) onto Hyperliquid's fixed system addresses on a
// local devnet. Configuration lives in immutables because anvil_setCode copies code, not storage.

/// @notice Answers one read precompile (0x…0800 + kind) by asking LocalCore.
contract PrecompileForwarder {
    LocalCore public immutable core;
    uint8 public immutable kind;

    constructor(LocalCore core_, uint8 kind_) {
        core = core_;
        kind = kind_;
    }

    fallback() external {
        bytes memory out = core.read(kind, msg.data);
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice Stand-in for CoreWriter (0x3333…). Executes actions immediately; a failed action never reverts the
///         caller, as on HyperCore.
contract LocalCoreWriter {
    event RawAction(address indexed user, bytes data);

    address internal constant USDC_SYSTEM = 0x2000000000000000000000000000000000000000;
    /// @dev The etched copy at Circle's address holds the USDC, not the original deployment.
    LocalDepositWallet internal constant WALLET = LocalDepositWallet(0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24);
    LocalCore public immutable core;

    constructor(LocalCore core_) {
        core = core_;
    }

    function sendRawAction(bytes calldata data) external {
        require(uint8(data[0]) == 1, "CoreWriter: version");
        uint24 kind = (uint24(uint8(data[1])) << 16) | (uint24(uint8(data[2])) << 8) | uint24(uint8(data[3]));
        bytes calldata args = data[4:];
        address user = msg.sender;

        if (kind == 1) {
            _order(user, args);
        } else if (kind == 2) {
            (address vault, bool isDeposit, uint64 usd) = abi.decode(args, (address, bool, uint64));
            try core.vaultTransfer(user, vault, isDeposit, usd) {} catch {}
        } else if (kind == 6) {
            (address destination, uint64 token, uint64 amountWei) = abi.decode(args, (address, uint64, uint64));
            _toEvm(user, destination, token, amountWei);
        } else if (kind == 7) {
            (uint64 ntl, bool toPerp) = abi.decode(args, (uint64, bool));
            try core.usdClassTransfer(user, ntl, toPerp) {} catch {}
        } else if (kind == 9) {
            (address agent,) = abi.decode(args, (address, string));
            core.setAgent(user, agent);
        } else if (kind == 13) {
            _sendAsset(user, args);
        }
        emit RawAction(user, data);
    }

    function _order(address user, bytes calldata args) internal {
        (uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly,,) =
            abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
        try core.executeOrder(user, asset, isBuy, limitPx, sz, reduceOnly) {} catch {}
    }

    function _sendAsset(address user, bytes calldata args) internal {
        (address destination,, uint32 sourceDex, uint32 destinationDex, uint64 token, uint64 amountWei) =
            abi.decode(args, (address, address, uint32, uint32, uint64, uint64));
        if (sourceDex == type(uint32).max && destinationDex == type(uint32).max) {
            _toEvm(user, destination, token, amountWei);
        }
    }

    /// @dev Spot USDC sent to its system address comes back to the sender on HyperEVM.
    function _toEvm(address user, address destination, uint64 token, uint64 amountWei) internal {
        if (destination != USDC_SYSTEM || token != 0) return;
        try core.debitSpot(user, 0, amountWei) {
            WALLET.release(user, amountWei / 100);
        } catch {}
    }
}

/// @notice Stand-in for Circle's CoreDepositWallet: holds USDC on HyperEVM and credits LocalCore.
contract LocalDepositWallet {
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    IERC20 internal constant USDC = IERC20(0xb88339CB7199b77E23DB6E890353E22632Ba630f);
    LocalCore public immutable core;

    constructor(LocalCore core_) {
        core = core_;
    }

    function deposit(uint256 amount, uint32 destinationDex) external {
        _deposit(msg.sender, amount, destinationDex);
    }

    function depositFor(address recipient, uint256 amount, uint32 destinationDex) external {
        _deposit(recipient, amount, destinationDex);
    }

    function release(address to, uint256 amount) external {
        require(msg.sender == CORE_WRITER, "DepositWallet: only CoreWriter");
        // Trading profit on the simulated HyperCore has no losing counterparty here: mint what the bridge lacks.
        uint256 held = USDC.balanceOf(address(this));
        if (held < amount) DevUSDC(address(USDC)).mint(address(this), amount - held);
        USDC.transfer(to, amount);
    }

    function _deposit(address recipient, uint256 amount, uint32 destinationDex) internal {
        USDC.transferFrom(msg.sender, address(this), amount);
        core.creditUsdc(recipient, uint64(amount), destinationDex);
    }
}

/// @notice Stand-in for the HYPE system address (0x2222…): HYPE sent here lands on the sender's Core spot balance.
contract LocalHypeSink {
    LocalCore public immutable core;

    constructor(LocalCore core_) {
        core = core_;
    }

    receive() external payable {
        core.creditHype(msg.sender, uint64(msg.value / 1e10));
    }
}

/// @notice Devnet USDC: anyone can mint. Etched at the real USDC address.
/// @notice Devnet USDC: 6 decimals and an EIP-2612 permit with `version()`, like Circle's token.
contract DevUSDC is ERC20("USDC", "USDC"), ERC20Permit("USDC") {
    // Etched without running the constructor: name and symbol must not come from storage.
    function name() public pure override returns (string memory) {
        return "USDC";
    }

    function symbol() public pure override returns (string memory) {
        return "USDC";
    }

    function version() external pure returns (string memory) {
        return "1";
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

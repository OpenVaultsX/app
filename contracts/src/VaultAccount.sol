// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import "./types/Constants.sol" as Constants;

/// @title VaultAccount
/// @notice One depositor's own HyperCore account, held by a contract, invested in any native Hyperliquid vaults.
///         It behaves exactly like depositing on Hyperliquid yourself: the money goes straight into the vault,
///         Hyperliquid's lock counts per vault from your own last deposit into it, and only you can take it out, to
///         your wallet. One account serves all vaults, so HyperCore's 1 USDC account fee is paid once.
/// @dev Deployed as an EIP-1167 clone by VaultAccountFactory, one per owner. The factory pays the USDC in (after the
///      platform fee) and the first HYPE for Core gas; it has no other power over the account.
contract VaultAccount is Initializable {
    using SafeERC20 for IERC20;

    uint64 public constant USDC_TOKEN = Constants.USDC_TOKEN;
    /// @dev HyperCore charges this much USDC from the first credit to create an account.
    uint64 public constant ACCOUNT_FEE = 1e6;
    /// @dev HyperCore refuses a vault deposit under $5 and a withdrawal that leaves between nothing and $5 in the vault
    ///      ("Vault deposits must be at least $5.", knowledge V5, V6).
    uint64 public constant MIN_VAULT_BALANCE = 5e6;

    IERC20 public usdc;
    address public factory;
    /// @notice The depositor. The only address that can withdraw, and the only one money is ever sent to.
    address public owner;
    /// @notice Hyperliquid vault the first deposit is for. HyperCore refuses actions from an account created in the
    ///         same block, so that deposit only arrives; `investPending` puts it in from the next block.
    address public pendingTarget;
    /// @notice What the first deposit(s) queued for `pendingTarget` (USD, 6 decimals, as bridged): `investPending`
    ///         puts in at most this, so USDC that reaches the account later is the owner's to collect (issue #71;
    ///         HyperCore's account fee comes off the credit, so at most that 1 USDC of later USDC can go in with it).
    uint64 public pendingAmount;
    event Invested(address indexed target, uint64 usd);
    event InvestPending(address indexed target, uint64 usd);
    event PendingCancelled(address indexed target, uint64 usd);
    event WithdrawalStarted(address indexed target, uint64 fromVault);
    event Collected(uint64 usd);
    event Claimed(uint256 amount);

    error OnlyOwner();
    error OnlyFactory();
    error Locked(uint64 until);
    error NothingToWithdraw();
    error NothingPending();
    error LeavesTooLittle(uint64 most);

    constructor() {
        _disableInitializers();
    }

    function initialize(address owner_) external payable initializer {
        factory = msg.sender;
        usdc = IERC20(HLConstants.usdc());
        owner = owner_;
        if (msg.value > 0) CoreWriterLib.bridgeToCore(HLConstants.hypeTokenIndex(), msg.value);
    }

    /// @notice Called by the factory in the same transaction that bridged `bridged` USDC to this account's perp
    ///         balance. EVM->Core transfers land before CoreWriter actions of the same block, so the money goes
    ///         into the vault right away (less HyperCore's account fee the first time).
    function invest(address target, uint256 bridged, bool firstCredit) external {
        if (msg.sender != factory) revert OnlyFactory();
        uint64 usd = uint64(bridged) - (firstCredit ? ACCOUNT_FEE : 0);
        CoreWriterLib.vaultTransfer(target, true, usd);
        emit Invested(target, usd);
    }

    /// @notice First deposit: the factory bridged USDC that creates this account on HyperCore; it is put into
    ///         `target` by `investPending` from the next block.
    /// @param usd What this deposit brings (6 decimals, as bridged).
    function setPending(address target, uint64 usd) external {
        if (msg.sender != factory) revert OnlyFactory();
        pendingTarget = target;
        pendingAmount += usd;
        emit InvestPending(target, pendingAmount);
    }

    /// @notice Puts the first deposit into the vault it was made for: at most what was queued (`pendingAmount`), as
    ///         far as it is free. Anyone can call it: the vault was chosen by the owner, the amount by their deposit,
    ///         and the money stays in the owner's account. USDC that reached the account otherwise is not touched.
    function investPending() external {
        address target = pendingTarget;
        if (target == address(0) || !PrecompileLib.coreUserExists(address(this))) revert NothingPending();
        uint64 free = PrecompileLib.withdrawable(address(this));
        uint64 usd = free < pendingAmount ? free : pendingAmount;
        if (usd == 0) revert NothingPending();
        (pendingTarget, pendingAmount) = (address(0), 0);
        CoreWriterLib.vaultTransfer(target, true, usd);
        emit Invested(target, usd);
    }

    /// @notice The owner drops a first deposit's queued investment: the USDC stays free in the account for `collect`.
    function cancelPending() external {
        if (msg.sender != owner) revert OnlyOwner();
        address target = pendingTarget;
        if (target == address(0)) revert NothingPending();
        emit PendingCancelled(target, pendingAmount);
        (pendingTarget, pendingAmount) = (address(0), 0);
    }

    /// @notice Takes `fromVault` USD (6 decimals; 0 = everything) out of `target` into this account's perp balance.
    ///         HyperCore runs a vault transfer a few seconds after the block, behind the block's other actions, so
    ///         nothing here can move that money on: once it shows in `position`, `collect` sends it to HyperEVM.
    ///         Reverts while Hyperliquid still locks the deposit, and for a part that would leave less than $5 in
    ///         the vault, which HyperCore refuses (`most` is the largest part it takes).
    ///         Everything (0) is asked as the equity of this block, and HyperCore takes only the exact equity of the
    ///         moment it runs the transfer: while the vault holds positions that rarely matches and the transfer is
    ///         dropped, with nothing lost (knowledge V7, risk R20). The owner then takes a part and the rest later.
    function withdraw(address target, uint64 fromVault) external {
        if (msg.sender != owner) revert OnlyOwner();
        PrecompileLib.UserVaultEquity memory invested = PrecompileLib.userVaultEquity(address(this), target);
        if (fromVault == 0 || fromVault > invested.equity) fromVault = invested.equity;
        if (fromVault == 0) revert NothingToWithdraw();
        if (fromVault < invested.equity && invested.equity - fromVault < MIN_VAULT_BALANCE) {
            revert LeavesTooLittle(invested.equity > MIN_VAULT_BALANCE ? invested.equity - MIN_VAULT_BALANCE : 0);
        }
        if (block.timestamp * 1000 <= invested.lockedUntilTimestamp) {
            revert Locked(uint64(invested.lockedUntilTimestamp / 1000));
        }
        // What comes out is for `collect`, not for a first deposit's target still recorded here (review 10, R10-14:
        // anyone's `investPending` could send it into that vault, locked for a day).
        (pendingTarget, pendingAmount) = (address(0), 0);
        CoreWriterLib.vaultTransfer(target, false, fromVault);
        emit WithdrawalStarted(target, fromVault);
    }

    /// @notice Sends this account's free USDC on HyperCore to this contract on HyperEVM; a block later `claim` pays it
    ///         to the owner. Only the owner: a deposit on its way into a vault is free USDC too until its vault transfer
    ///         runs, and anyone else could send it back.
    function collect() external {
        if (msg.sender != owner) revert OnlyOwner();
        address self = address(this);
        uint64 spot = uint64(PrecompileLib.spotBalance(self, USDC_TOKEN).total / 100);
        uint64 perp = uint64(PrecompileLib.withdrawable(self));
        if (perp + spot == 0) revert NothingToWithdraw();
        // The owner takes the free USDC: nothing stays pending for a first deposit's target (R10-14).
        (pendingTarget, pendingAmount) = (address(0), 0);
        if (perp > 0) CoreWriterLib.transferUsdClass(perp, false);
        CoreWriterLib.bridgeToEvm(USDC_TOKEN, uint256(perp + spot) * 100, false);
        emit Collected(perp + spot);
    }

    /// @notice Pays every USDC this contract holds on HyperEVM to the owner. Anyone can call it; the money can only
    ///         go to the owner.
    function claim() external returns (uint256 amount) {
        amount = usdc.balanceOf(address(this));
        if (amount == 0) revert NothingToWithdraw();
        usdc.safeTransfer(owner, amount);
        emit Claimed(amount);
    }

    /// @notice Sends HYPE to this account on HyperCore, for Core -> EVM transfer gas.
    function fundCoreGas() external payable {
        CoreWriterLib.bridgeToCore(HLConstants.hypeTokenIndex(), msg.value);
    }

    /// @notice The owner's equity in `target`, when Hyperliquid's lock on it ends (unix seconds), USDC on HyperCore
    ///         outside any vault, and USDC waiting on HyperEVM to be claimed (all 6 decimals).
    function position(address target)
        external
        view
        returns (uint64 equity, uint64 lockedUntil, uint64 onCore, uint256 claimable)
    {
        address self = address(this);
        PrecompileLib.UserVaultEquity memory vault = PrecompileLib.userVaultEquity(self, target);
        equity = vault.equity;
        lockedUntil = uint64(vault.lockedUntilTimestamp / 1000);
        onCore = uint64(PrecompileLib.spotBalance(self, USDC_TOKEN).total / 100 + PrecompileLib.withdrawable(self));
        claimable = usdc.balanceOf(self);
    }

    receive() external payable {}
}

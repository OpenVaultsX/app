// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {VaultAccount} from "./VaultAccount.sol";

/// @title VaultAccountFactory
/// @notice Deposits HyperEVM USDC into any native Hyperliquid vault through a personal VaultAccount (one per
///         depositor for all vaults, created on their first deposit). Takes the platform fee on deposits. The owner can stop
///         new deposits (everywhere or into one vault) and tune fees; it can never touch money already deposited.
contract VaultAccountFactory is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev Highest platform fee on deposits into Hyperliquid vaults made through a depositor's account.
    uint16 public constant MAX_PLATFORM_ENTRY_FEE_BPS = 100;
    /// @dev Basis points: 10,000 = 100%.
    uint256 internal constant BPS = 10_000;
    /// @dev The first deposit must cover HyperCore's 1 USDC account fee with room to spare.
    uint256 public constant MIN_FIRST_DEPOSIT = 10e6;

    address public immutable implementation;
    IERC20 public immutable usdc;
    address public feeRouter;
    uint16 public platformEntryFeeBps;
    /// @notice HYPE (wei) each new account gets for Core gas, from this factory's balance.
    uint256 public gasPerAccount = 0.05 ether;
    /// @notice Stops all new deposits. Withdrawals are never affected.
    bool public depositsPaused;
    mapping(address target => bool) public targetPaused;

    mapping(address user => address account) public accountOf;
    address[] private _accounts;

    event Deposited(address indexed user, address indexed target, address account, uint256 assets, uint256 fee);
    event AccountCreated(address indexed user, address account);
    event PlatformEntryFeeSet(uint16 bps);
    event FeeRouterSet(address feeRouter);
    event GasPerAccountSet(uint256 amount);
    event DepositsPausedSet(bool paused);
    event TargetPausedSet(address indexed target, bool paused);

    error InvalidParams(string field);
    error ZeroAddress();
    error Paused();
    error TransferFailed();

    constructor(address implementation_, address owner_, address feeRouter_, uint16 platformEntryFeeBps_)
        Ownable(owner_)
    {
        if (implementation_ == address(0) || feeRouter_ == address(0)) revert ZeroAddress();
        if (platformEntryFeeBps_ > MAX_PLATFORM_ENTRY_FEE_BPS) revert InvalidParams("platformEntryFeeBps");
        implementation = implementation_;
        usdc = IERC20(HLConstants.usdc());
        feeRouter = feeRouter_;
        platformEntryFeeBps = platformEntryFeeBps_;
    }

    /// @notice Deposits `assets` USDC into Hyperliquid vault `target` for the caller: the platform fee goes to the
    ///         FeeRouter and the rest into the vault through the caller's own VaultAccount (one account for every
    ///         vault). The first deposit creates that account on HyperCore and is put into the vault from the next
    ///         block by `VaultAccount.investPending`; later ones go in at once.
    function deposit(address target, uint256 assets) external nonReentrant returns (address account) {
        if (depositsPaused || targetPaused[target]) revert Paused();
        if (target == address(0)) revert ZeroAddress();

        account = accountOf[msg.sender];
        bool firstCredit = account == address(0) || !PrecompileLib.coreUserExists(account);
        if (account == address(0)) account = _create(msg.sender);
        if (firstCredit && assets < MIN_FIRST_DEPOSIT) revert InvalidParams("assets");

        usdc.safeTransferFrom(msg.sender, address(this), assets);
        uint256 fee = assets * platformEntryFeeBps / BPS;
        if (fee > 0) usdc.safeTransfer(feeRouter, fee);
        uint256 net = assets - fee;
        if (net <= (firstCredit ? VaultAccount(payable(account)).ACCOUNT_FEE() : 0)) revert InvalidParams("assets");
        // A later deposit goes into the vault as it is: HyperCore drops one under $5 (the first is at least 10 USDC).
        if (!firstCredit && net < VaultAccount(payable(account)).MIN_VAULT_BALANCE()) revert InvalidParams("assets");

        CoreWriterLib.bridgeUsdcToCoreFor(account, net, HLConstants.DEFAULT_PERP_DEX);
        // HyperCore refuses actions from an account its own transfer creates in the same block: the first deposit
        // only arrives now, and VaultAccount.investPending puts it in from the next block.
        if (firstCredit) {
            // A second deposit before the first is invested must be for the same vault: there is one pending target.
            address pending = VaultAccount(payable(account)).pendingTarget();
            if (pending != address(0) && pending != target) revert InvalidParams("target");
            VaultAccount(payable(account)).setPending(target);
        } else {
            VaultAccount(payable(account)).invest(target, net, false);
        }
        emit Deposited(msg.sender, target, account, assets, fee);
    }

    function accounts() external view returns (address[] memory) {
        return _accounts;
    }

    function accountCount() external view returns (uint256) {
        return _accounts.length;
    }

    /*//////////////////////////////////////////////////////////////
                                  Owner
    //////////////////////////////////////////////////////////////*/

    function setPlatformEntryFee(uint16 bps) external onlyOwner {
        if (bps > MAX_PLATFORM_ENTRY_FEE_BPS) revert InvalidParams("platformEntryFeeBps");
        platformEntryFeeBps = bps;
        emit PlatformEntryFeeSet(bps);
    }

    function setFeeRouter(address feeRouter_) external onlyOwner {
        if (feeRouter_ == address(0)) revert ZeroAddress();
        feeRouter = feeRouter_;
        emit FeeRouterSet(feeRouter_);
    }

    function setGasPerAccount(uint256 amount) external onlyOwner {
        gasPerAccount = amount;
        emit GasPerAccountSet(amount);
    }

    /// @notice Stops (or resumes) new deposits into every vault.
    function setDepositsPaused(bool paused) external onlyOwner {
        depositsPaused = paused;
        emit DepositsPausedSet(paused);
    }

    /// @notice Stops (or resumes) new deposits into one Hyperliquid vault.
    function setTargetPaused(address target, bool paused) external onlyOwner {
        targetPaused[target] = paused;
        emit TargetPausedSet(target, paused);
    }

    /// @notice Takes back HYPE kept here for new accounts' gas.
    function withdrawGas(address payable to, uint256 amount) external onlyOwner {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice HYPE sent here pays new accounts' Core gas.
    receive() external payable {}

    function _create(address user) internal returns (address account) {
        account = Clones.clone(implementation);
        accountOf[user] = account;
        _accounts.push(account);
        uint256 gas = Math.min(address(this).balance, gasPerAccount);
        VaultAccount(payable(account)).initialize{value: gas}(user);
        emit AccountCreated(user, account);
    }
}

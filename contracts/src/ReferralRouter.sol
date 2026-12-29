// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IReferralRouter} from "./interfaces/IReferralRouter.sol";
import {FeeKind} from "./types/VaultTypes.sol";

/// @title ReferralRouter
/// @notice Referral codes anyone can register (first come, first served; one per address, kept for good), each
///         address's referrer for a time, and the balances code owners are owed. A depositor passes a code with a
///         deposit (or calls `setReferrer` here), a leader with `VaultFactory.createVault`, and the code's owner
///         becomes their referrer in every vault, present and future, for `referralDuration` (a year by default): a
///         later code changes nothing while the binding is active; once it has run out a new code binds again. For
///         `refereeDiscount` after the binding (30 days by default) the referred user pays no platform entry fee.
///         When a platform fee is paid, the vault (or the factory, for the creation fee) sends the referrer's part
///         here and credits it: a share of the platform's take, never added to what the payer pays. The owner of a
///         code calls `claim` whenever they like. The contract's owner says which factories' vaults may set a
///         depositor's referrer (`setFactory`) and sets the two terms (`setReferralTerms`, within the bounds below);
///         it cannot touch codes, referrers or balances.
/// @dev Codes are 3 to 32 characters of `a-z`, `0-9` and `-`, passed to vaults as their bytes32 key: the ASCII
///      bytes, left-aligned and zero-padded (`key`). The performance fee's referral part at a withdrawal is paid in
///      vault shares straight to the referrer and does not pass through here (IOpenVault.ReferralSharesPaid).
contract ReferralRouter is IReferralRouter, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MIN_CODE_LENGTH = 3;
    uint256 public constant MAX_CODE_LENGTH = 32;
    /// @dev Bounds of the terms the owner sets: a binding lasts a day to five years, the referee's discount at most a
    ///      year (0 turns it off).
    uint32 public constant MIN_REFERRAL_DURATION = 1 days;
    uint32 public constant MAX_REFERRAL_DURATION = 1825 days;
    uint32 public constant MAX_REFEREE_DISCOUNT = 365 days;

    IERC20 public immutable usdc;
    /// @inheritdoc IReferralRouter
    uint32 public referralDuration;
    /// @inheritdoc IReferralRouter
    uint32 public refereeDiscount;

    /// @inheritdoc IReferralRouter
    mapping(bytes32 key => address owner) public codeOwner;
    /// @inheritdoc IReferralRouter
    mapping(address owner => bytes32 key) public codeOf;
    /// @dev The referrer each user bound, with `referredAt`; `referrerOf` reads it while the binding is active.
    mapping(address user => address referrer) internal _referrerOf;
    /// @inheritdoc IReferralRouter
    mapping(address user => uint64) public referredAt;
    /// @inheritdoc IReferralRouter
    mapping(address factory => bool) public isFactory;
    /// @inheritdoc IReferralRouter
    mapping(address vault => bool) public isVault;
    /// @inheritdoc IReferralRouter
    mapping(address owner => uint256) public usdcBalance;
    /// @inheritdoc IReferralRouter
    mapping(address owner => uint256) public hypeBalance;
    /// @notice USDC owed to every code owner together: what `creditUsdc` was told arrived, less what was claimed. The
    ///         contract's USDC balance is never below it.
    uint256 public totalUsdc;
    /// @notice HYPE owed to every code owner together.
    uint256 public totalHype;

    constructor(address owner_, uint32 referralDuration_, uint32 refereeDiscount_) Ownable(owner_) {
        usdc = IERC20(HLConstants.usdc());
        _setReferralTerms(referralDuration_, refereeDiscount_);
    }

    /*//////////////////////////////////////////////////////////////
                                 Codes
    //////////////////////////////////////////////////////////////*/

    /// @notice Registers `code` for the caller. Upper-case letters are folded to lower case; the stored code is the
    ///         lower-case one. Reverts when the code is taken, invalid, or the caller owns one already.
    function register(string calldata code) external returns (bytes32 k) {
        bytes memory lower = _lower(bytes(code));
        if (lower.length == 0) revert InvalidCode();
        k = bytes32(lower);
        if (codeOwner[k] != address(0)) revert CodeTaken(k);
        if (codeOf[msg.sender] != bytes32(0)) revert AlreadyRegistered(codeOf[msg.sender]);
        codeOwner[k] = msg.sender;
        codeOf[msg.sender] = k;
        emit CodeRegistered(k, msg.sender, string(lower));
    }

    /// @notice Sets the owner of the code with key `key` as the caller's referrer for `referralDuration`, if they have
    ///         no active binding (an active one stays; no error). A code nobody owns reverts; the caller's own code
    ///         does nothing.
    function setReferrer(bytes32 key_) external {
        _setReferrer(msg.sender, key_);
    }

    /// @notice A registered vault sets `user`'s referrer from the code they passed with their deposit, an allowed
    ///         factory from the code a leader passed at creation, as `setReferrer` would for the user. Key 0 (no code)
    ///         does nothing.
    function setReferrerFor(address user, bytes32 key_) external {
        if (!isVault[msg.sender] && !isFactory[msg.sender]) revert NotAllowed();
        if (key_ == bytes32(0)) return;
        _setReferrer(user, key_);
    }

    function _setReferrer(address user, bytes32 key_) internal {
        if (referrerOf(user) != address(0)) return;
        address referrer = codeOwner[key_];
        if (referrer == address(0)) revert UnknownReferralCode(key_);
        if (referrer == user) return;
        _referrerOf[user] = referrer;
        referredAt[user] = uint64(block.timestamp);
        emit ReferrerSet(user, referrer, key_, msg.sender, uint64(block.timestamp + referralDuration));
    }

    /*//////////////////////////////////////////////////////////////
                                Balances
    //////////////////////////////////////////////////////////////*/

    /// @notice Credits `amount` USDC to `referrer`: the caller (a registered vault, or an allowed factory) has
    ///         transferred it here in the same transaction. `vault`, `payer` and `kind` only go into the event.
    /// @dev Checks that the contract holds the amount above what it already owes, so a credit never exceeds the USDC
    ///      that arrived.
    function creditUsdc(address referrer, address vault, address payer, FeeKind kind, uint256 amount) external {
        if (!isVault[msg.sender] && !isFactory[msg.sender]) revert NotAllowed();
        if (referrer == address(0) || amount == 0) revert ZeroCredit();
        uint256 owed = totalUsdc + amount;
        uint256 held = usdc.balanceOf(address(this));
        if (held < owed) revert NotReceived(owed - held);
        totalUsdc = owed;
        usdcBalance[referrer] += amount;
        emit Credited(referrer, vault, payer, kind, address(usdc), amount);
    }

    /// @notice Credits the HYPE sent with the call to `referrer` (an allowed factory's share of a creation fee, or a
    ///         registered vault's).
    function creditHype(address referrer, address vault, address payer, FeeKind kind) external payable {
        if (!isVault[msg.sender] && !isFactory[msg.sender]) revert NotAllowed();
        if (referrer == address(0) || msg.value == 0) revert ZeroCredit();
        totalHype += msg.value;
        hypeBalance[referrer] += msg.value;
        emit Credited(referrer, vault, payer, kind, address(0), msg.value);
    }

    /// @notice Sends everything the caller is owed (USDC and HYPE) to `to`.
    function claim(address payable to) external nonReentrant returns (uint256 usdcAmount, uint256 hypeAmount) {
        usdcAmount = usdcBalance[msg.sender];
        hypeAmount = hypeBalance[msg.sender];
        if (usdcAmount == 0 && hypeAmount == 0) revert NothingToClaim();
        if (usdcAmount > 0) {
            usdcBalance[msg.sender] = 0;
            totalUsdc -= usdcAmount;
            usdc.safeTransfer(to, usdcAmount);
        }
        if (hypeAmount > 0) {
            hypeBalance[msg.sender] = 0;
            totalHype -= hypeAmount;
            (bool ok,) = to.call{value: hypeAmount}("");
            if (!ok) revert TransferFailed();
        }
        emit Claimed(msg.sender, to, usdcAmount, hypeAmount);
    }

    /*//////////////////////////////////////////////////////////////
                           Factories and vaults
    //////////////////////////////////////////////////////////////*/

    /// @notice Lets the vaults of `factory` (each registered by it at creation) set their depositors' referrers, or
    ///         stops letting new ones. Vaults already registered keep the right.
    function setFactory(address factory, bool allowed) external onlyOwner {
        isFactory[factory] = allowed;
        emit FactorySet(factory, allowed);
    }

    /// @notice Sets how long a binding lasts (`referralDuration`, MIN_REFERRAL_DURATION to MAX_REFERRAL_DURATION) and
    ///         how long a referred user pays no platform entry fee after it (`refereeDiscount`, 0 to
    ///         MAX_REFEREE_DISCOUNT; 0 turns it off). Read live: a change applies to every binding, existing ones
    ///         included, from the next call.
    function setReferralTerms(uint32 referralDuration_, uint32 refereeDiscount_) external onlyOwner {
        _setReferralTerms(referralDuration_, refereeDiscount_);
    }

    function _setReferralTerms(uint32 referralDuration_, uint32 refereeDiscount_) internal {
        if (referralDuration_ < MIN_REFERRAL_DURATION || referralDuration_ > MAX_REFERRAL_DURATION) {
            revert InvalidTerms();
        }
        if (refereeDiscount_ > MAX_REFEREE_DISCOUNT) revert InvalidTerms();
        (referralDuration, refereeDiscount) = (referralDuration_, refereeDiscount_);
        emit ReferralTermsSet(referralDuration_, refereeDiscount_);
    }

    /// @notice An allowed factory registers the vault it has just created.
    function registerVault(address vault) external {
        if (!isFactory[msg.sender]) revert NotAllowed();
        isVault[vault] = true;
        emit VaultRegistered(vault, msg.sender);
    }

    /*//////////////////////////////////////////////////////////////
                                 Views
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IReferralRouter
    function referrerOf(address user) public view returns (address) {
        (address referrer,,) = referralOf(user);
        return referrer;
    }

    /// @inheritdoc IReferralRouter
    function referralOf(address user) public view returns (address referrer, uint64 until, uint64 discountUntil) {
        referrer = _referrerOf[user];
        if (referrer == address(0)) return (address(0), 0, 0);
        uint256 since = referredAt[user];
        if (block.timestamp >= since + referralDuration) return (address(0), 0, 0);
        until = uint64(since + referralDuration);
        if (refereeDiscount != 0) discountUntil = uint64(since + refereeDiscount);
    }

    /// @inheritdoc IReferralRouter
    function key(string calldata code) external pure returns (bytes32) {
        bytes memory lower = _lower(bytes(code));
        return lower.length == 0 ? bytes32(0) : bytes32(lower);
    }

    /// @dev The code in lower case, or empty if any character is outside `a-z`, `0-9`, `-` (after folding `A-Z`) or
    ///      the length is out of bounds.
    function _lower(bytes memory code) internal pure returns (bytes memory) {
        uint256 n = code.length;
        if (n < MIN_CODE_LENGTH || n > MAX_CODE_LENGTH) return "";
        for (uint256 i = 0; i < n; i++) {
            bytes1 c = code[i];
            if (c >= 0x41 && c <= 0x5A) {
                code[i] = bytes1(uint8(c) + 32);
            } else if (!((c >= 0x61 && c <= 0x7A) || (c >= 0x30 && c <= 0x39) || c == 0x2D)) {
                return "";
            }
        }
        return code;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FeeKind} from "../types/VaultTypes.sol";

/// @notice Permissionless referral codes, each address's one-time referrer and the balances code owners are owed,
///         kept by the ReferralRouter. Vaults and the VaultFactory credit a referrer's part of a platform fee here at
///         the moment the fee is paid; the code's owner claims whenever they like. No keeper.
interface IReferralRouter {
    /// @notice `owner` registered referral code `code` (`key` is the code as bytes32, how vaults take it).
    event CodeRegistered(bytes32 indexed key, address indexed owner, string code);
    /// @notice `user` now has `referrer` (the owner of `code`) as their referrer in every vault, for good; set by the
    ///         user themselves (`setter` is the user) or by a vault they deposited into with the code.
    event ReferrerSet(address indexed user, address indexed referrer, bytes32 code, address setter);
    /// @notice `referrer` was credited `amount` of `token` (the USDC contract, or address(0) for HYPE): their part of
    ///         a `kind` platform fee that `payer` paid on `vault` (the vault being created, for the creation fee).
    event Credited(
        address indexed referrer,
        address indexed vault,
        address indexed payer,
        FeeKind kind,
        address token,
        uint256 amount
    );
    /// @notice `owner` claimed their balances to `to`.
    event Claimed(address indexed owner, address indexed to, uint256 usdcAmount, uint256 hypeAmount);
    /// @notice Vaults of `factory` may (or may no longer) set the referrer of a depositor who passes a code.
    event FactorySet(address indexed factory, bool allowed);
    /// @notice `vault`, created by `factory`, may set the referrer of its depositors.
    event VaultRegistered(address indexed vault, address indexed factory);

    /// @notice The code is not 3 to 32 characters of `a-z`, `0-9` and `-` (upper case is folded to lower case).
    error InvalidCode();
    /// @notice The code has an owner already.
    error CodeTaken(bytes32 key);
    /// @notice The caller owns a code already.
    error AlreadyRegistered(bytes32 key);
    /// @notice Nobody owns the code.
    error UnknownReferralCode(bytes32 key);
    /// @notice Only a registered vault sets another address's referrer; only an allowed factory registers vaults.
    error NotAllowed();
    /// @notice A credit for nobody, or of nothing.
    error ZeroCredit();
    /// @notice The USDC credited did not arrive here before the call.
    error NotReceived(uint256 missing);
    error NothingToClaim();
    error TransferFailed();

    function register(string calldata code) external returns (bytes32 key);
    function setReferrer(bytes32 key) external;
    function setReferrerFor(address user, bytes32 key) external;
    function registerVault(address vault) external;
    function creditUsdc(address referrer, address vault, address payer, FeeKind kind, uint256 amount) external;
    function creditHype(address referrer, address vault, address payer, FeeKind kind) external payable;
    function claim(address payable to) external returns (uint256 usdcAmount, uint256 hypeAmount);

    /// @return Owner of the code with key `key` (0: nobody).
    function codeOwner(bytes32 key) external view returns (address);
    /// @return Key of the code `owner` registered (0: none).
    function codeOf(address owner) external view returns (bytes32);
    /// @return `user`'s referrer in every vault (0: none).
    function referrerOf(address user) external view returns (address);
    function isFactory(address factory) external view returns (bool);
    function isVault(address vault) external view returns (bool);
    function usdcBalance(address owner) external view returns (uint256);
    function hypeBalance(address owner) external view returns (uint256);
    /// @return The bytes32 key of `code` as vaults take it, or 0 if the code is not valid.
    function key(string calldata code) external pure returns (bytes32);
}

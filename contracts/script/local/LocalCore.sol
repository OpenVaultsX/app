// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

/// @title LocalCore
/// @notice DEV ONLY. A minimal HyperCore stand-in for a local anvil devnet: balances, perp positions filled at the
///         mark price, spot pairs against USDC traded at their price, API wallets and HyperCore vault equity. The precompile, CoreWriter, CoreDepositWallet and
///         HYPE system addresses are etched with small forwarders that call into this contract, so the production
///         vault contracts run unchanged. Never deploy outside a local chain.
contract LocalCore {
    uint32 public constant LEVERAGE = 5;
    uint64 public constant USDC = 0;
    uint64 public constant HYPE = 150;
    uint64 public constant ACCOUNT_FEE = 1e6;
    /// @dev Hyperliquid's base-tier perp fees, in tenths of a basis point (0.045% taker, 0.015% maker).
    uint64 public constant TAKER_FEE = 450;
    uint64 public constant MAKER_FEE = 150;
    /// @dev Hyperliquid's base-tier spot taker fee (0.07%), in tenths of a basis point, taken from the USDC side.
    uint64 public constant SPOT_TAKER_FEE = 700;
    /// @dev Order asset ids: perps below 10000, spot pairs 10000 + spot index (knowledge P5).
    uint32 internal constant SPOT_ASSET_OFFSET = 10_000;
    uint32 internal constant HIP3_ASSET_OFFSET = 100_000;
    /// @dev Highest builder fee an order may carry (0.1%), as on Hyperliquid for perps.
    uint64 public constant MAX_BUILDER_FEE = 100 * 10;
    /// @dev Hyperliquid's vault lockups: HLP 4 days, leaders' vaults 1 day, from each deposit.
    address public constant HLP = 0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303;

    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    address internal constant DEPOSIT_WALLET = 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24;
    address internal constant HYPE_SYSTEM = 0x2222222222222222222222222222222222222222;
    address internal constant USDC_EVM = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;

    struct Perp {
        string coin;
        uint8 szDecimals;
        uint8 maxLeverage;
        /// @dev Raw price as the precompile reports it: (6 - szDecimals) decimals.
        uint64 px;
    }

    /// @dev A spot token: size and wei decimals as HyperCore's tokenInfo reports them.
    struct Token {
        string name;
        uint8 szDecimals;
        uint8 weiDecimals;
    }

    /// @dev A spot pair against USDC: its base token and raw price, (8 - base szDecimals) decimals, as spotPx reports.
    struct SpotPair {
        string name;
        uint64 base;
        uint64 px;
    }

    struct SpotBalanceView {
        uint64 token;
        string coin;
        uint8 weiDecimals;
        uint64 total;
    }

    struct Pos {
        int64 szi;
        uint64 entryNtl;
    }

    struct PositionView {
        uint32 asset;
        string coin;
        uint8 szDecimals;
        int64 szi;
        uint64 entryNtl;
        uint64 px;
        uint32 leverage;
        /// @dev Raw price at which the account (cross margin) would be liquidated; 0 when out of reach.
        uint64 liquidationPx;
    }

    /// @dev A resting limit order (prices and sizes 1e8 × human, as in CoreWriter orders).
    struct Resting {
        address account;
        uint32 asset;
        bool isBuy;
        bool reduceOnly;
        bool open;
        uint64 limitPx;
        uint64 sz;
        uint64 builderFee;
        address builder;
    }

    /// @dev An order as the API takes it. tif: 1 Alo (post only), 2 Gtc, 3 Ioc. builderFee in tenths of a basis point.
    struct AgentOrder {
        address account;
        uint32 asset;
        bool isBuy;
        uint64 limitPx;
        uint64 sz;
        bool reduceOnly;
        uint8 tif;
        address builder;
        uint64 builderFee;
        uint256 nonce;
    }

    struct OrderView {
        uint256 oid;
        uint32 asset;
        string coin;
        bool isBuy;
        uint64 limitPx;
        uint64 sz;
        bool reduceOnly;
    }

    struct AccountView {
        bool exists;
        int64 accountValue;
        uint64 marginUsed;
        uint64 ntlPos;
        uint64 withdrawable;
        uint64 spotUsdc;
        uint64 spotHype;
        address agent;
        PositionView[] positions;
        /// @dev Every spot token the account holds (USDC and HYPE included).
        SpotBalanceView[] spotBalances;
    }

    event OrderFilled(address indexed account, uint32 indexed asset, bool isBuy, int64 sizeDelta, uint64 px);
    event OrderRejected(address indexed account, uint32 indexed asset, string reason);
    event LeverageUpdated(address indexed account, uint32 indexed asset, uint32 leverage);
    event OrderResting(
        address indexed account, uint256 indexed oid, uint32 asset, bool isBuy, uint64 limitPx, uint64 sz
    );
    event OrderCanceled(address indexed account, uint256 indexed oid);
    event Liquidated(address indexed account);

    address public immutable admin;

    mapping(uint32 asset => Perp) public perps;
    uint32[] public perpList;

    mapping(address => bool) public exists;
    mapping(address => uint64) public perpUsd;
    /// @dev USDC bridged to the perp account in the current block: HyperCore credits it after the EVM block, so
    ///      the precompiles show it from the next block on.
    mapping(address => uint64) public incomingUsd;
    mapping(address => uint256) public incomingBlock;
    mapping(address => mapping(uint64 => uint64)) public spot;
    mapping(address => mapping(uint32 => Pos)) public positions;
    mapping(address => uint32[]) internal _assetsOf;
    mapping(address => mapping(uint32 => bool)) internal _hasAsset;
    mapping(address => address) public agentOf;
    mapping(address => mapping(address => uint64)) public vaultEquity;
    mapping(bytes32 => bool) public usedOrder;
    mapping(address => mapping(uint32 => uint32)) internal _leverage;
    Resting[] internal _orders;
    uint256[] internal _openIds;
    mapping(address => mapping(address => uint64)) public vaultLockedUntil;
    address[] internal _traders;
    mapping(address => bool) internal _isTrader;
    /// @dev Builder fees collected per builder (USD, 6 decimals), paid into their perp balance.
    mapping(address => uint64) public builderFees;
    mapping(uint64 token => Token) public tokens;
    uint64[] public tokenList;
    mapping(uint64 spotIndex => SpotPair) public spotPairs;
    uint64[] public spotList;

    modifier onlySystem() {
        require(
            msg.sender == CORE_WRITER || msg.sender == DEPOSIT_WALLET || msg.sender == HYPE_SYSTEM,
            "LocalCore: not a system address"
        );
        _;
    }

    constructor(address admin_) {
        admin = admin_;
    }

    /*//////////////////////////////////////////////////////////////
                         Admin (devnet scripts)
    //////////////////////////////////////////////////////////////*/

    function registerPerp(uint32 asset, string calldata coin, uint8 szDecimals, uint8 maxLeverage, uint64 px) external {
        require(msg.sender == admin, "LocalCore: admin");
        if (bytes(perps[asset].coin).length == 0) perpList.push(asset);
        perps[asset] = Perp(coin, szDecimals, maxLeverage, px);
    }

    /// @notice Lists spot pair `spotIndex` (base token against USDC) with mainnet ids, decimals and raw price.
    function registerSpot(
        uint64 spotIndex,
        string calldata pairName,
        uint64 base,
        string calldata coin,
        uint8 szDecimals,
        uint8 weiDecimals,
        uint64 px
    ) external {
        require(msg.sender == admin, "LocalCore: admin");
        if (bytes(tokens[base].name).length == 0 && base != USDC && base != HYPE) tokenList.push(base);
        tokens[base] = Token(coin, szDecimals, weiDecimals);
        if (bytes(spotPairs[spotIndex].name).length == 0) spotList.push(spotIndex);
        spotPairs[spotIndex] = SpotPair(pairName, base, px);
    }

    function setSpotPrices(uint64[] calldata spotIndexes, uint64[] calldata pxs) external {
        require(msg.sender == admin, "LocalCore: admin");
        for (uint256 i = 0; i < spotIndexes.length; i++) {
            spotPairs[spotIndexes[i]].px = pxs[i];
        }
    }

    function setPrices(uint32[] calldata assets, uint64[] calldata pxs) external {
        require(msg.sender == admin, "LocalCore: admin");
        for (uint256 i = 0; i < assets.length; i++) {
            perps[assets[i]].px = pxs[i];
        }
        _matchResting();
        _liquidate();
    }

    /*//////////////////////////////////////////////////////////////
                    Writes from the etched system addresses
    //////////////////////////////////////////////////////////////*/

    /// @dev CoreDepositWallet.depositFor: USDC (6 decimals) credited to perp (dex 0) or spot. First credit pays the
    ///      1 USDC account fee, as on HyperCore.
    function creditUsdc(address account, uint64 usd, uint32 dex) external onlySystem {
        if (!exists[account]) {
            exists[account] = true;
            usd -= ACCOUNT_FEE;
        }
        if (dex == type(uint32).max) {
            spot[account][USDC] += usd * 100;
        } else {
            _mature(account);
            incomingUsd[account] += usd;
            incomingBlock[account] = block.number;
        }
    }

    /// @dev Moves USDC bridged in an earlier block into the perp balance.
    function _mature(address user) internal {
        if (incomingUsd[user] == 0 || incomingBlock[user] >= block.number) return;
        perpUsd[user] += incomingUsd[user];
        incomingUsd[user] = 0;
    }

    function _matured(address user) internal view returns (uint64) {
        return incomingBlock[user] < block.number ? incomingUsd[user] : 0;
    }

    function creditHype(address account, uint64 amountWei) external onlySystem {
        spot[account][HYPE] += amountWei;
    }

    function setAgent(address account, address agent) external onlySystem {
        agentOf[account] = agent;
    }

    function usdClassTransfer(address account, uint64 ntl, bool toPerp) external onlySystem {
        _mature(account);
        if (toPerp) {
            require(spot[account][USDC] >= ntl * 100, "LocalCore: spot");
            spot[account][USDC] -= ntl * 100;
            perpUsd[account] += ntl;
        } else {
            require(ntl <= withdrawableOf(account), "LocalCore: margin");
            perpUsd[account] -= ntl;
            spot[account][USDC] += ntl * 100;
        }
    }

    function debitSpot(address account, uint64 token, uint64 amountWei) external onlySystem {
        require(spot[account][token] >= amountWei, "LocalCore: spot");
        spot[account][token] -= amountWei;
    }

    function vaultTransfer(address account, address vault, bool isDeposit, uint64 usd) external onlySystem {
        _mature(account);
        if (isDeposit) {
            // HyperCore credits the block's EVM->Core transfers before it runs the block's CoreWriter actions
            // (knowledge W5), so USDC bridged in this block can go into a vault at once.
            uint64 fresh = incomingBlock[account] == block.number ? incomingUsd[account] : 0;
            uint64 fromFresh = usd > withdrawableOf(account) ? usd - withdrawableOf(account) : 0;
            require(fromFresh <= fresh, "LocalCore: margin");
            incomingUsd[account] -= fromFresh;
            perpUsd[account] -= usd - fromFresh;
            vaultEquity[account][vault] += usd;
            vaultLockedUntil[account][vault] = uint64(block.timestamp + (vault == HLP ? 4 days : 1 days));
        } else {
            require(block.timestamp >= vaultLockedUntil[account][vault], "LocalCore: vault deposit still locked");
            require(vaultEquity[account][vault] >= usd, "LocalCore: equity");
            vaultEquity[account][vault] -= usd;
            perpUsd[account] += usd;
        }
    }

    /// @dev CoreWriter limit order: fills in full at the mark price if the limit crosses it, otherwise is dropped
    ///      (no resting book locally). Sizes and prices are 1e8 × human value.
    /// @dev CoreWriter limit order (strict vaults): fills at the mark if the limit crosses, else reverts (the
    ///      CoreWriter stand-in drops failed actions, as HyperCore rejects them).
    function executeOrder(address account, uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly)
        external
        onlySystem
    {
        if (_isSpot(asset)) return _spotFill(account, asset - SPOT_ASSET_OFFSET, isBuy, limitPx, sz);
        Perp memory perp = perps[asset];
        require(bytes(perp.coin).length != 0, "LocalCore: unknown market");
        uint256 pxE8 = uint256(perp.px) * 10 ** (2 + perp.szDecimals);
        require(isBuy ? limitPx >= pxE8 : limitPx <= pxE8, "LocalCore: limit does not cross");
        _fill(account, asset, isBuy, sz, perp.px, reduceOnly, TAKER_FEE, address(0), 0);
    }

    /// @dev A spot order against USDC: fills in full at the pair's price if the limit crosses it (no resting spot
    ///      book locally). Buys pay USDC from spot plus the taker fee; sells pay the fee out of the USDC received.
    function _spotFill(address account, uint64 spotIndex, bool isBuy, uint64 limitPx, uint64 sz) internal {
        SpotPair memory pair = spotPairs[spotIndex];
        require(bytes(pair.name).length != 0, "LocalCore: unknown spot market");
        Token memory token = tokens[pair.base];
        uint256 pxE8 = uint256(pair.px) * 10 ** token.szDecimals;
        require(isBuy ? limitPx >= pxE8 : limitPx <= pxE8, "LocalCore: limit does not cross");
        uint64 lot = uint64(10 ** (8 - token.szDecimals));
        uint64 size = sz - sz % lot;
        require(size > 0, "LocalCore: size below lot");
        uint64 baseWei = uint64(uint256(size) * 10 ** token.weiDecimals / 1e8);
        // USDC has 8 wei decimals: size (1e8 x human) x price (1e8 x human) / 1e8.
        uint64 quoteWei = uint64(uint256(size) * pxE8 / 1e8);
        uint64 fee = quoteWei * SPOT_TAKER_FEE / 1e6;
        if (isBuy) {
            require(spot[account][USDC] >= quoteWei + fee, "LocalCore: spot USDC");
            spot[account][USDC] -= quoteWei + fee;
            spot[account][pair.base] += baseWei;
        } else {
            require(spot[account][pair.base] >= baseWei, "LocalCore: spot balance");
            spot[account][pair.base] -= baseWei;
            spot[account][USDC] += quoteWei - fee;
        }
        emit OrderFilled(account, SPOT_ASSET_OFFSET + uint32(spotIndex), isBuy, int64(size), pair.px);
    }

    /// @notice What the Hyperliquid API's updateLeverage does for an API wallet (cross margin), signed by the agent key.
    function updateAgentLeverage(
        address account,
        uint32 asset,
        uint32 leverage,
        uint256 nonce,
        bytes calldata signature
    ) external {
        _checkAgent(account, leverageDigest(account, asset, leverage, nonce), signature);
        require(leverage >= 1 && leverage <= perps[asset].maxLeverage, "LocalCore: leverage out of range");
        _leverage[account][asset] = leverage;
        (int64 value, uint64 margin,) = _summary(account);
        require(value >= int64(margin), "LocalCore: insufficient margin for this leverage");
        emit LeverageUpdated(account, asset, leverage);
    }

    function leverageDigest(address account, uint32 asset, uint32 leverage, uint256 nonce)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(this), "leverage", account, asset, leverage, nonce));
    }

    /// @notice The account's leverage on `asset` (LEVERAGE until it sets one).
    function leverageOf(address account, uint32 asset) public view returns (uint32) {
        uint32 leverage = _leverage[account][asset];
        return leverage == 0 ? LEVERAGE : leverage;
    }

    /// @notice An API-wallet order with time in force and builder fee, like Hyperliquid's order action. A limit that
    ///         does not cross rests (Gtc) and fills when the price reaches it; Ioc that does not cross is rejected;
    ///         Alo that would cross is rejected.
    function placeAgentOrderV2(AgentOrder calldata order, bytes calldata signature) external returns (uint256 oid) {
        _checkAgent(order.account, agentOrderDigest(order), signature);
        require(order.builderFee <= MAX_BUILDER_FEE, "LocalCore: builder fee too high");
        if (_isSpot(order.asset)) {
            // No resting spot book locally: an order that does not cross is refused.
            require(order.tif != 1, "LocalCore: post-only order would cross");
            _spotFill(order.account, order.asset - SPOT_ASSET_OFFSET, order.isBuy, order.limitPx, order.sz);
            return type(uint256).max;
        }
        Perp memory perp = perps[order.asset];
        require(bytes(perp.coin).length != 0, "LocalCore: unknown market");
        uint256 pxE8 = uint256(perp.px) * 10 ** (2 + perp.szDecimals);
        bool crosses = order.isBuy ? order.limitPx >= pxE8 : order.limitPx <= pxE8;
        if (crosses) {
            require(order.tif != 1, "LocalCore: post-only order would cross");
            _fill(
                order.account,
                order.asset,
                order.isBuy,
                order.sz,
                perp.px,
                order.reduceOnly,
                TAKER_FEE,
                order.builder,
                order.builderFee
            );
            return type(uint256).max;
        }
        require(order.tif != 3, "LocalCore: Ioc order did not cross");
        if (!order.reduceOnly) {
            uint64 margin = uint64(uint256(order.limitPx) * order.sz / 1e10 / leverageOf(order.account, order.asset));
            require(margin <= withdrawableOf(order.account), "LocalCore: insufficient margin");
        }
        oid = _orders.length;
        _orders.push(
            Resting(
                order.account,
                order.asset,
                order.isBuy,
                order.reduceOnly,
                true,
                order.limitPx,
                order.sz,
                order.builderFee,
                order.builder
            )
        );
        _openIds.push(oid);
        emit OrderResting(order.account, oid, order.asset, order.isBuy, order.limitPx, order.sz);
    }

    function cancelAgentOrder(address account, uint256 oid, uint256 nonce, bytes calldata signature) external {
        _checkAgent(
            account, keccak256(abi.encode(block.chainid, address(this), "cancel", account, oid, nonce)), signature
        );
        require(
            oid < _orders.length && _orders[oid].account == account && _orders[oid].open, "LocalCore: no such order"
        );
        _close(oid);
        emit OrderCanceled(account, oid);
    }

    function agentOrderDigest(AgentOrder calldata order) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), "order", order));
    }

    function cancelDigest(address account, uint256 oid, uint256 nonce) external view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), "cancel", account, oid, nonce));
    }

    /// @notice The account's resting orders, for the web app.
    function openOrdersOf(address account) external view returns (OrderView[] memory list) {
        uint256 count;
        for (uint256 i = 0; i < _openIds.length; i++) {
            if (_orders[_openIds[i]].account == account) count++;
        }
        list = new OrderView[](count);
        uint256 j;
        for (uint256 i = 0; i < _openIds.length; i++) {
            Resting memory o = _orders[_openIds[i]];
            if (o.account != account) continue;
            list[j++] = OrderView(_openIds[i], o.asset, perps[o.asset].coin, o.isBuy, o.limitPx, o.sz, o.reduceOnly);
        }
    }

    /*//////////////////////////////////////////////////////////////
                         Reads (precompile answers)
    //////////////////////////////////////////////////////////////*/

    /// @notice Answers a precompile call. `kind` is the low byte of the precompile address (0x00..0x13).
    function read(uint8 kind, bytes calldata input) external view returns (bytes memory) {
        if (kind == 0x00 || kind == 0x13) {
            (address user, uint32 asset) = abi.decode(input, (address, uint32));
            Pos memory p = positions[user][asset];
            return abi.encode(PrecompileLib.Position(p.szi, p.entryNtl, 0, leverageOf(user, asset), false));
        }
        if (kind == 0x01) {
            (address user, uint64 token) = abi.decode(input, (address, uint64));
            return abi.encode(PrecompileLib.SpotBalance(spot[user][token], 0, 0));
        }
        if (kind == 0x02) {
            (address user, address vault) = abi.decode(input, (address, address));
            return abi.encode(
                PrecompileLib.UserVaultEquity(vaultEquity[user][vault], uint64(vaultLockedUntil[user][vault]) * 1000)
            );
        }
        if (kind == 0x03) return abi.encode(PrecompileLib.Withdrawable(withdrawableOf(abi.decode(input, (address)))));
        if (kind == 0x06 || kind == 0x07) return abi.encode(perps[abi.decode(input, (uint32))].px);
        if (kind == 0x08) return abi.encode(spotPairs[abi.decode(input, (uint64))].px);
        if (kind == 0x09) return abi.encode(uint64(block.number));
        if (kind == 0x0a) {
            Perp memory perp = perps[abi.decode(input, (uint32))];
            return abi.encode(PrecompileLib.PerpAssetInfo(perp.coin, 0, perp.szDecimals, perp.maxLeverage, false));
        }
        if (kind == 0x0b) {
            uint64 spotIndex = abi.decode(input, (uint64));
            SpotPair memory pair = spotPairs[spotIndex];
            require(bytes(pair.name).length != 0, "LocalCore: unknown spot market");
            return abi.encode(PrecompileLib.SpotInfo(pair.name, [pair.base, USDC]));
        }
        if (kind == 0x0c) return abi.encode(_tokenInfo(abi.decode(input, (uint64))));
        if (kind == 0x0f) {
            (uint32 dex, address user) = abi.decode(input, (uint32, address));
            if (dex != 0) return abi.encode(PrecompileLib.AccountMarginSummary(0, 0, 0, 0));
            (int64 value, uint64 margin, uint64 ntl) = _summary(user);
            // rawUsd is the account value without the positions' value at the mark (knowledge P7): a close moves
            // its notional from the positions into it, which is how the vaults measure a closing round's cost.
            return abi.encode(PrecompileLib.AccountMarginSummary(value, margin, ntl, value - _signedNtl(user)));
        }
        if (kind == 0x10) return abi.encode(PrecompileLib.CoreUserExists(exists[abi.decode(input, (address))]));
        revert("LocalCore: precompile not simulated");
    }

    function withdrawableOf(address user) public view returns (uint64) {
        (int64 value, uint64 margin,) = _summary(user);
        return value > int64(margin) ? uint64(value - int64(margin)) : 0;
    }

    /// @notice Everything the web app shows about an account, in one call.
    function account(address user) external view returns (AccountView memory view_) {
        (view_.accountValue, view_.marginUsed, view_.ntlPos) = _summary(user);
        view_.exists = exists[user];
        view_.withdrawable =
            view_.accountValue > int64(view_.marginUsed) ? uint64(view_.accountValue - int64(view_.marginUsed)) : 0;
        view_.spotUsdc = spot[user][USDC];
        view_.spotHype = spot[user][HYPE];
        view_.agent = agentOf[user];
        view_.positions = _openPositions(user);
        view_.spotBalances = _spotBalances(user);
    }

    function _spotBalances(address user) internal view returns (SpotBalanceView[] memory list) {
        uint256 count = (spot[user][USDC] > 0 ? 1 : 0) + (spot[user][HYPE] > 0 ? 1 : 0);
        for (uint256 i = 0; i < tokenList.length; i++) {
            if (spot[user][tokenList[i]] > 0) count++;
        }
        list = new SpotBalanceView[](count);
        uint256 j;
        if (spot[user][USDC] > 0) list[j++] = SpotBalanceView(USDC, "USDC", 8, spot[user][USDC]);
        if (spot[user][HYPE] > 0) list[j++] = SpotBalanceView(HYPE, "HYPE", 8, spot[user][HYPE]);
        for (uint256 i = 0; i < tokenList.length; i++) {
            uint64 token = tokenList[i];
            if (spot[user][token] == 0) continue;
            list[j++] = SpotBalanceView(token, tokens[token].name, tokens[token].weiDecimals, spot[user][token]);
        }
    }

    function _openPositions(address user) internal view returns (PositionView[] memory list) {
        uint32[] memory assets = _assetsOf[user];
        uint256 open;
        for (uint256 i = 0; i < assets.length; i++) {
            if (positions[user][assets[i]].szi != 0) open++;
        }
        list = new PositionView[](open);
        uint256 j;
        for (uint256 i = 0; i < assets.length; i++) {
            Pos memory p = positions[user][assets[i]];
            if (p.szi == 0) continue;
            Perp memory perp = perps[assets[i]];
            list[j++] = PositionView(
                assets[i],
                perp.coin,
                perp.szDecimals,
                p.szi,
                p.entryNtl,
                perp.px,
                leverageOf(user, assets[i]),
                _liquidationPx(user, p.szi, perp.px)
            );
        }
    }

    /*//////////////////////////////////////////////////////////////
                               Internal
    //////////////////////////////////////////////////////////////*/

    /// @dev Moves a position by `delta` at `px`, realizing PnL on any part that is closed at the average entry.
    function _applyFill(address user, Pos storage p, int64 delta, uint64 px) internal {
        _mature(user);
        int64 next = p.szi + delta;
        if (p.szi != 0 && (p.szi > 0) != (delta > 0)) {
            int64 closed = _min(_abs(delta), _abs(p.szi));
            uint64 entryClosed = uint64(uint256(p.entryNtl) * uint64(closed) / uint64(_abs(p.szi)));
            uint64 exitNtl = uint64(closed) * px;
            int256 pnl = p.szi > 0
                ? int256(uint256(exitNtl)) - int256(uint256(entryClosed))
                : int256(uint256(entryClosed)) - int256(uint256(exitNtl));
            perpUsd[user] = uint64(uint256(int256(uint256(perpUsd[user])) + pnl));
            p.entryNtl -= entryClosed;
            if (_abs(delta) > _abs(p.szi)) p.entryNtl = uint64(_abs(next)) * px;
        } else {
            p.entryNtl += uint64(_abs(delta)) * px;
        }
        p.szi = next;
        if (next == 0) p.entryNtl = 0;
    }

    function _checkAgent(address account, bytes32 digest, bytes calldata signature) internal {
        require(!usedOrder[digest], "LocalCore: replay");
        usedOrder[digest] = true;
        address signer = ECDSA.recover(MessageHashUtils.toEthSignedMessageHash(digest), signature);
        require(signer != address(0) && signer == agentOf[account], "LocalCore: not the account's agent");
    }

    /// @dev Fills `sz` (1e8 × human) at raw price `px`, charging the exchange fee and the builder fee.
    function _fill(
        address user,
        uint32 asset,
        bool isBuy,
        uint64 sz,
        uint64 px,
        bool reduceOnly,
        uint64 feeRate,
        address builder,
        uint64 builderFee
    ) internal {
        int64 size = _fillSize(user, asset, isBuy, sz, reduceOnly);
        _applyFill(user, positions[user][asset], isBuy ? size : -size, px);
        _track(user, asset);
        _charge(user, uint64(size) * px, feeRate, builder, builderFee);
        (int64 value, uint64 margin,) = _summary(user);
        require(value >= int64(margin) || reduceOnly, "LocalCore: insufficient margin");
        emit OrderFilled(user, asset, isBuy, isBuy ? size : -size, px);
    }

    function _fillSize(address user, uint32 asset, bool isBuy, uint64 sz, bool reduceOnly)
        internal
        view
        returns (int64 size)
    {
        size = int64(uint64(sz / 10 ** (8 - perps[asset].szDecimals)));
        int64 szi = positions[user][asset].szi;
        if (reduceOnly) {
            require(szi != 0 && (szi > 0) != isBuy, "LocalCore: nothing to reduce");
            if (size > _abs(szi)) size = _abs(szi);
        }
        require(size > 0, "LocalCore: size below lot");
    }

    /// @dev Exchange fee and builder fee on notional `ntl` (USD, 6 decimals); the builder's share goes to the builder.
    function _charge(address user, uint64 ntl, uint64 feeRate, address builder, uint64 builderFee) internal {
        _mature(user);
        uint64 toBuilder = builder == address(0) ? 0 : ntl * builderFee / 1e6;
        perpUsd[user] -= ntl * feeRate / 1e6 + toBuilder;
        if (toBuilder > 0) {
            perpUsd[builder] += toBuilder;
            builderFees[builder] += toBuilder;
        }
    }

    function _track(address user, uint32 asset) internal {
        if (!_hasAsset[user][asset]) {
            _hasAsset[user][asset] = true;
            _assetsOf[user].push(asset);
        }
        if (!_isTrader[user]) {
            _isTrader[user] = true;
            _traders.push(user);
        }
    }

    /// @dev Resting orders whose price the market reached fill at their limit (maker fee); ones that can no longer
    ///      be filled (margin, nothing left to reduce) are canceled.
    function _matchResting() internal {
        uint256 i;
        while (i < _openIds.length) {
            uint256 oid = _openIds[i];
            Resting memory o = _orders[oid];
            Perp memory perp = perps[o.asset];
            uint256 pxE8 = uint256(perp.px) * 10 ** (2 + perp.szDecimals);
            if (o.isBuy ? pxE8 > o.limitPx : pxE8 < o.limitPx) {
                i++;
                continue;
            }
            uint64 rawLimit = uint64(o.limitPx / 10 ** (2 + perp.szDecimals));
            try this.fillResting(o, rawLimit) {
                emit OrderFilled(o.account, o.asset, o.isBuy, 0, rawLimit);
            } catch {
                emit OrderCanceled(o.account, oid);
            }
            _close(oid); // swaps the last open id into i
        }
    }

    /// @dev External so a failed fill reverts alone inside _matchResting.
    function fillResting(Resting calldata o, uint64 rawLimit) external {
        require(msg.sender == address(this), "LocalCore: internal");
        _fill(o.account, o.asset, o.isBuy, o.sz, rawLimit, o.reduceOnly, MAKER_FEE, o.builder, o.builderFee);
    }

    function _close(uint256 oid) internal {
        _orders[oid].open = false;
        for (uint256 i = 0; i < _openIds.length; i++) {
            if (_openIds[i] == oid) {
                _openIds[i] = _openIds[_openIds.length - 1];
                _openIds.pop();
                return;
            }
        }
    }

    /// @dev Maintenance margin: half the initial margin at the market's max leverage, as on Hyperliquid.
    function _maintenance(address user) internal view returns (uint64 mm) {
        uint32[] memory assets = _assetsOf[user];
        for (uint256 i = 0; i < assets.length; i++) {
            Pos memory p = positions[user][assets[i]];
            if (p.szi == 0) continue;
            Perp memory perp = perps[assets[i]];
            mm += uint64(_abs(p.szi)) * perp.px / (2 * uint64(perp.maxLeverage));
        }
    }

    /// @dev Accounts whose value fell below maintenance margin have every position closed at the mark (their
    ///      resting orders are dropped), as Hyperliquid's liquidator would.
    function _liquidate() internal {
        for (uint256 t = 0; t < _traders.length; t++) {
            address user = _traders[t];
            (int64 value,, uint64 ntl) = _summary(user);
            if (ntl == 0 || value >= int64(_maintenance(user))) continue;
            _mature(user);
            uint32[] memory assets = _assetsOf[user];
            for (uint256 i = 0; i < assets.length; i++) {
                Pos storage p = positions[user][assets[i]];
                if (p.szi != 0) _applyFill(user, p, -p.szi, perps[assets[i]].px);
            }
            if (perpUsd[user] > uint64(type(int64).max)) perpUsd[user] = 0;
            emit Liquidated(user);
        }
    }

    /// @dev Price of this position at which the whole cross account hits maintenance, other prices unchanged.
    function _liquidationPx(address user, int64 szi, uint64 px) internal view returns (uint64) {
        (int64 value,,) = _summary(user);
        int256 cushion = int256(value) - int256(uint256(_maintenance(user)));
        if (cushion <= 0) return px;
        int256 move = cushion / int256(_abs(szi));
        int256 liq = szi > 0 ? int256(uint256(px)) - move : int256(uint256(px)) + move;
        return liq <= 0 ? 0 : uint64(uint256(liq));
    }

    function _summary(address user) internal view returns (int64 value, uint64 margin, uint64 ntl) {
        value = int64(perpUsd[user] + _matured(user));
        uint32[] memory assets = _assetsOf[user];
        for (uint256 i = 0; i < assets.length; i++) {
            Pos memory p = positions[user][assets[i]];
            if (p.szi == 0) continue;
            uint64 positionNtl = uint64(_abs(p.szi)) * perps[assets[i]].px;
            ntl += positionNtl;
            margin += positionNtl / leverageOf(user, assets[i]);
            value += p.szi > 0 ? int64(positionNtl) - int64(p.entryNtl) : int64(p.entryNtl) - int64(positionNtl);
        }
    }

    /// @dev Signed notional of the open positions at the mark (longs positive; USD, 6 decimals).
    function _signedNtl(address user) internal view returns (int64 total) {
        uint32[] memory assets = _assetsOf[user];
        for (uint256 i = 0; i < assets.length; i++) {
            Pos memory p = positions[user][assets[i]];
            if (p.szi != 0) total += p.szi * int64(perps[assets[i]].px);
        }
    }

    function _tokenInfo(uint64 token) internal view returns (PrecompileLib.TokenInfo memory info) {
        uint64[] memory none = new uint64[](0);
        if (token == USDC) return PrecompileLib.TokenInfo("USDC", none, 0, address(0), USDC_EVM, 8, 8, -2);
        if (token == HYPE) return PrecompileLib.TokenInfo("HYPE", none, 0, address(0), address(0), 2, 8, 0);
        Token memory t = tokens[token];
        require(bytes(t.name).length != 0, "LocalCore: token not simulated");
        return PrecompileLib.TokenInfo(t.name, none, 0, address(0), address(0), t.szDecimals, t.weiDecimals, 0);
    }

    function _isSpot(uint32 asset) internal pure returns (bool) {
        return asset >= SPOT_ASSET_OFFSET && asset < HIP3_ASSET_OFFSET;
    }

    function _abs(int64 value) internal pure returns (int64) {
        return value < 0 ? -value : value;
    }

    function _min(int64 a, int64 b) internal pure returns (int64) {
        return a < b ? a : b;
    }
}

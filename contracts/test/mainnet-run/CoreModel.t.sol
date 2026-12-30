// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {console} from "forge-std/console.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";

/// @dev Where the model lives; the ports below are etched at Hyperliquid's own addresses and forward to it.
address constant MODEL = 0x00000000000000000000000000000000c0dEc0DE;
address constant USDC_EVM = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;

contract PrecompilePort {
    fallback(bytes calldata input) external returns (bytes memory) {
        return CoreModel(payable(MODEL)).read(uint160(address(this)), input);
    }
}

contract CoreWriterPort {
    event RawAction(address indexed user, bytes data);

    function sendRawAction(bytes calldata data) external {
        emit RawAction(msg.sender, data);
        CoreModel(payable(MODEL)).queueAction(msg.sender, data);
    }
}

contract DepositWalletPort {
    function deposit(uint256 amount, uint32 dex) external {
        _in(msg.sender, amount, dex);
    }

    function depositFor(address to, uint256 amount, uint32 dex) external {
        _in(to, amount, dex);
    }

    function _in(address to, uint256 amount, uint32 dex) internal {
        IERC20(USDC_EVM).transferFrom(msg.sender, MODEL, amount);
        CoreModel(payable(MODEL)).queueUsdc(to, uint64(amount), dex);
    }
}

contract HypePort {
    receive() external payable {
        CoreModel(payable(MODEL)).queueHype(msg.sender, uint64(msg.value / 1e10));
    }
}

/// @notice HyperCore as the public chain data of 2026-12-22 shows it, for one block at a time: everything sent in an
///         EVM block runs after it (HYPE credits, CoreDepositWallet credits, CoreWriter actions in order, USDC for
///         HyperEVM) and shows in the next block; only vault transfers (action 2) run four blocks later. A refused
///         action changes nothing and says nothing to the EVM.
/// @dev Differences from the project's simulator: the new-account fee is charged on the first transfer out (or on a
///      HYPE credit that creates the account), not on the first USDC credit; transfers out cost HYPE gas; perp USD
///      leaves only down to max(initial margin, 10% of notional); orders below 10 USD are refused unless reduce-only
///      for a whole position; ticks and lots are checked; fills happen at the bid or ask, with taker fees.
contract CoreModel {
    uint32 internal constant SPOT = type(uint32).max;
    uint64 internal constant USDC = 0;
    uint64 internal constant HYPE = 150;
    uint64 internal constant USD = 1e6;
    /// @dev Vault transfers run 4.0-4.1 s after the EVM block, orders and USDC transfers 0.33-0.53 s.
    uint256 internal constant VAULT_TRANSFER_DELAY = 4;

    struct Perp {
        string coin;
        uint8 szDec;
        uint8 maxLev;
        uint8 lev;
        uint32 feeE6;
        uint64 oracle;
        uint64 mark;
        uint64 bid;
        uint64 ask;
        uint64 depth;
    }

    struct Token {
        string name;
        uint8 szDec;
        uint8 weiDec;
    }

    struct Pair {
        uint64 token;
        uint64 mid;
        uint64 bid;
        uint64 ask;
    }

    struct Order {
        address user;
        uint32 asset;
        bool buy;
        uint64 px;
        uint64 sz;
        bool ro;
        uint8 tif;
        uint128 cloid;
        bool open;
        uint64 hold;
    }

    struct Acct {
        bool exists;
        bool feeDue;
        uint8 mode;
        uint64 hypeEscrow;
        address agent;
        uint64 lent;
        bool lender;
    }

    struct Action {
        address user;
        bytes data;
    }

    struct Late {
        uint256 due;
        address user;
        bytes args;
    }

    struct Credit {
        address user;
        uint64 amount;
        uint32 dex;
    }

    mapping(uint32 perp => Perp) public perps;
    mapping(uint64 token => Token) public tokens;
    mapping(uint64 pair => Pair) public pairs;
    mapping(address user => Acct) public acct;
    mapping(address user => mapping(uint64 token => uint64)) public spot;
    mapping(address user => mapping(uint64 token => uint64)) public hold;
    mapping(address user => mapping(uint32 dex => int64)) public raw;
    mapping(address user => mapping(uint32 perp => int64)) public szi;
    mapping(address user => mapping(uint32 dex => uint32[])) internal _held;
    mapping(address user => mapping(uint32 perp => uint8)) public levOf;
    mapping(address user => mapping(address vault => uint64)) public vaultShares;
    mapping(address user => mapping(address vault => uint64)) public vaultBasis;
    mapping(address user => mapping(address vault => uint64)) public vaultUntil;
    mapping(address vault => uint64) public vaultPx;
    Order[] public orders;

    Credit[] internal _hypeIn;
    Credit[] internal _usdcIn;
    Action[] internal _actions;
    Late[] internal _late;
    Credit[] internal _toEvm;

    /// @dev HYPE gas of a transfer out (1e8), its USDC price when the account has no HYPE, and the new-account fee.
    uint64 public gasHype = 2000;
    uint64 public gasUsdc = 2500;
    /// @dev Totals for the money check.
    mapping(address user => uint64) public feesPaid;
    mapping(address user => uint64) public hypeSpent;
    bool public quiet;
    uint256 public refused;

    function setQuiet(bool q) external {
        quiet = q;
    }

    function setGas(uint64 h, uint64 u) external {
        (gasHype, gasUsdc) = (h, u);
    }

    /*//////////////////////////////////////////////////////////////
                               Markets
    //////////////////////////////////////////////////////////////*/

    function addPerp(uint32 id, string calldata coin, uint8 szDec, uint8 maxLev, uint8 lev, uint32 feeE6) external {
        Perp storage p = perps[id];
        p.coin = coin;
        (p.szDec, p.maxLev, p.lev) = (szDec, maxLev, lev);
        (p.feeE6, p.depth) = (feeE6, type(uint64).max);
    }

    /// @dev Raw prices, (6 - szDec) decimals.
    function setPerp(uint32 id, uint64 oracle, uint64 mark, uint64 bid, uint64 ask) external {
        Perp storage p = perps[id];
        (p.oracle, p.mark, p.bid, p.ask) = (oracle, mark, bid, ask);
    }

    function setDepth(uint32 id, uint64 depth) external {
        perps[id].depth = depth;
    }

    /// @dev The book's best prices as set (raw, (6 - szDec) decimals): local.py's info server answers `l2Book` from
    ///      them, so a run's Auto band sees the spread the model fills at.
    function book(uint32 id) external view returns (uint64 bid, uint64 ask, uint8 szDec) {
        Perp storage p = perps[id];
        return (p.bid, p.ask, p.szDec);
    }

    function addPair(uint64 id, uint64 token, string calldata name, uint8 szDec, uint8 weiDec) external {
        tokens[token] = Token(name, szDec, weiDec);
        pairs[id].token = token;
    }

    /// @dev Raw prices, (8 - szDec) decimals.
    function setPair(uint64 id, uint64 mid, uint64 bid, uint64 ask) external {
        (pairs[id].mid, pairs[id].bid, pairs[id].ask) = (mid, bid, ask);
    }

    function setVaultPx(address vault, uint64 px) external {
        vaultPx[vault] = px;
    }

    /*//////////////////////////////////////////////////////////////
                        Sent during an EVM block
    //////////////////////////////////////////////////////////////*/

    function queueHype(address user, uint64 amount) external {
        _hypeIn.push(Credit(user, amount, SPOT));
    }

    function queueUsdc(address user, uint64 amount, uint32 dex) external {
        _usdcIn.push(Credit(user, amount, dex));
    }

    function queueAction(address user, bytes calldata data) external {
        _actions.push(Action(user, data));
    }

    /// @dev CoreWriter actions sent so far in this block.
    function queued() external view returns (uint256) {
        return _actions.length;
    }

    function ordersCount() external view returns (uint256) {
        return orders.length;
    }

    function openOrders(address user) external view returns (uint256 n) {
        for (uint256 i; i < orders.length; i++) {
            if (orders[i].open && orders[i].user == user) n++;
        }
    }

    /// @dev HyperCore after the EVM block.
    function endBlock() external {
        for (uint256 i; i < _hypeIn.length; i++) {
            _creditHype(_hypeIn[i].user, _hypeIn[i].amount);
        }
        delete _hypeIn;
        for (uint256 i; i < _usdcIn.length; i++) {
            _creditUsdc(_usdcIn[i].user, _usdcIn[i].amount, _usdcIn[i].dex);
        }
        delete _usdcIn;
        // Vault transfers sent four blocks ago land before this block's actions.
        for (uint256 i; i < _late.length; i++) {
            if (_late[i].due == 0 || block.number < _late[i].due) continue;
            _vaultTransfer(_late[i].user, _late[i].args);
            _late[i].due = 0;
        }
        for (uint256 i; i < _actions.length; i++) {
            _run(_actions[i].user, _actions[i].data);
        }
        delete _actions;
        for (uint256 i; i < _toEvm.length; i++) {
            IERC20(USDC_EVM).transfer(_toEvm[i].user, _toEvm[i].amount);
        }
        delete _toEvm;
    }

    function _hypeForUsd(uint64 usd) internal view returns (uint64) {
        // Raw HYPE mark has 4 decimals: usd (6) * 1e8 / (raw * 1e2).
        return uint64((uint256(usd) * 1e6 + perps[159].mark - 1) / perps[159].mark);
    }

    function _creditHype(address user, uint64 amount) internal {
        Acct storage a = acct[user];
        if (!a.exists) {
            uint64 fee = _hypeForUsd(USD);
            if (amount < fee) {
                a.hypeEscrow += amount;
                _say(user, "HYPE held in escrow", amount);
                return;
            }
            a.exists = true;
            amount -= fee;
            hypeSpent[user] += fee;
            _say(user, "account created by HYPE, fee in HYPE (1e-8)", fee);
        }
        spot[user][HYPE] += amount;
    }

    function _creditUsdc(address user, uint64 amount, uint32 dex) internal {
        Acct storage a = acct[user];
        if (!a.exists) {
            (a.exists, a.feeDue) = (true, true);
            spot[user][HYPE] += a.hypeEscrow;
            a.hypeEscrow = 0;
            _say(user, "account created by USDC, 1 USD due on the first transfer out", 0);
        }
        if (dex == SPOT) spot[user][USDC] += amount * 100;
        else raw[user][dex] += int64(amount);
    }

    /*//////////////////////////////////////////////////////////////
                              CoreWriter
    //////////////////////////////////////////////////////////////*/

    function _run(address user, bytes memory data) internal {
        uint24 kind = uint24(uint8(data[1])) << 16 | uint24(uint8(data[2])) << 8 | uint24(uint8(data[3]));
        bytes memory args = new bytes(data.length - 4);
        for (uint256 i; i < args.length; i++) {
            args[i] = data[i + 4];
        }
        if (!acct[user].exists) return _no(user, "no HyperCore account", kind);
        if (kind == 1) return _orderAction(user, args);
        if (kind == 2) {
            _late.push(Late(block.number + VAULT_TRANSFER_DELAY, user, args));
            return;
        }
        if (kind == 6) {
            (address to, uint64 token, uint64 amount) = abi.decode(args, (address, uint64, uint64));
            return _out(user, to, token, amount);
        }
        if (kind == 7) return _classTransfer(user, args);
        if (kind == 9) {
            (address key,) = abi.decode(args, (address, string));
            acct[user].agent = key;
            return _say(user, "API key set", 0);
        }
        if (kind == 10) {
            (uint32 asset, uint64 oid) = abi.decode(args, (uint32, uint64));
            return _cancel(user, asset, oid, 0);
        }
        if (kind == 11) {
            (uint32 asset, uint128 cloid) = abi.decode(args, (uint32, uint128));
            return _cancel(user, asset, type(uint64).max, cloid);
        }
        if (kind == 12) return;
        if (kind == 13) return _sendAsset(user, args);
        if (kind == 15) return _lend(user, args);
        if (kind == 16) {
            (, uint8 mode) = abi.decode(args, (address, uint8));
            acct[user].mode = mode;
            return _say(user, "account mode", mode);
        }
        _no(user, "unknown action", kind);
    }

    function _orderAction(address user, bytes memory args) internal {
        Order memory o;
        (o.asset, o.buy, o.px, o.sz, o.ro, o.tif, o.cloid) =
            abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
        o.user = user;
        _order(o);
    }

    function _classTransfer(address user, bytes memory args) internal {
        (uint64 usd, bool toPerp) = abi.decode(args, (uint64, bool));
        if (toPerp) {
            if (spot[user][USDC] - hold[user][USDC] < usd * 100) return _no(user, "usdClassTransfer over spot", usd);
            spot[user][USDC] -= usd * 100;
            raw[user][0] += int64(usd);
        } else {
            if (usd > free(user, 0)) return _no(user, "usdClassTransfer over withdrawable, refused whole", usd);
            raw[user][0] -= int64(usd);
            spot[user][USDC] += usd * 100;
        }
        _say(user, toPerp ? "spot -> perp" : "perp -> spot", usd);
    }

    function _sendAsset(address user, bytes memory args) internal {
        (address to, address sub, uint32 from, uint32 dest, uint64 token, uint64 amount) =
            abi.decode(args, (address, address, uint32, uint32, uint64, uint64));
        if (sub != address(0)) return _no(user, "sub-accounts are not modelled", 0);
        if (to != user) return _out(user, to, token, amount);
        _move(user, from, dest, amount);
    }

    /// @dev Own balances of USDC (1e8) between spot and perp dexes.
    function _move(address user, uint32 from, uint32 dest, uint64 amount) internal {
        uint64 usd = amount / 100;
        if (from == SPOT) {
            if (spot[user][USDC] - hold[user][USDC] < amount) return _no(user, "sendAsset over spot", usd);
            spot[user][USDC] -= amount;
        } else {
            if (usd > free(user, from)) return _no(user, "sendAsset over the dex's free USDC", usd);
            raw[user][from] -= int64(usd);
        }
        if (dest == SPOT) spot[user][USDC] += amount;
        else raw[user][dest] += int64(usd);
        _say(user, "USDC between own dexes", usd);
    }

    /// @dev Spot USDC to HyperEVM. The fee is taken in HYPE when the account has enough, else in USDC from what is
    ///      left on spot, else from perp; with neither the transfer is refused whole.
    function _out(address user, address to, uint64 token, uint64 amount) internal {
        if (token != USDC || to != 0x2000000000000000000000000000000000000000) return _no(user, "send", token);
        uint64 usd = amount / 100;
        if (amount == 0 || spot[user][USDC] - hold[user][USDC] < amount) {
            return _no(user, "transfer to HyperEVM over spot, refused whole", usd);
        }
        Acct storage a = acct[user];
        uint64 inHype = gasHype + (a.feeDue ? _hypeForUsd(USD) : 0);
        if (spot[user][HYPE] - hold[user][HYPE] >= inHype) {
            spot[user][HYPE] -= inHype;
            hypeSpent[user] += inHype;
        } else {
            uint64 fee = gasUsdc + (a.feeDue ? USD : 0);
            if (spot[user][USDC] - hold[user][USDC] >= amount + fee * 100) spot[user][USDC] -= fee * 100;
            else if (free(user, 0) >= fee) raw[user][0] -= int64(fee);
            else return _no(user, "transfer to HyperEVM: nothing left for its fee, refused whole", usd);
            feesPaid[user] += fee;
            _say(user, "transfer fee in USDC", fee);
        }
        a.feeDue = false;
        spot[user][USDC] -= amount;
        _toEvm.push(Credit(user, usd, 0));
        _say(user, "Core -> EVM", usd);
    }

    function _vaultTransfer(address user, bytes memory args) internal {
        (address vault, bool isDeposit, uint64 usd) = abi.decode(args, (address, bool, uint64));
        uint64 px = vaultPx[vault];
        if (px == 0) return _no(user, "no such vault", 0);
        if (isDeposit) {
            if (usd < 5 * USD || usd > free(user, 0)) return _no(user, "vault deposit", usd);
            raw[user][0] -= int64(usd);
            vaultShares[user][vault] += usd * USD / px;
            vaultBasis[user][vault] += usd;
            vaultUntil[user][vault] = uint64(block.timestamp + 1 days) * 1000;
            return _say(user, "into the HyperCore vault", usd);
        }
        uint64 equity = vaultShares[user][vault] * px / USD;
        if (usd > equity || block.timestamp * 1000 < vaultUntil[user][vault]) return _no(user, "vault exit", usd);
        // The leader's 10% of the profit comes off what is paid (HyperCore's own vaults).
        uint64 basis = uint64(uint256(vaultBasis[user][vault]) * usd / equity);
        uint64 share = usd > basis ? (usd - basis) / 10 : 0;
        vaultShares[user][vault] -= uint64(uint256(vaultShares[user][vault]) * usd / equity);
        vaultBasis[user][vault] -= basis;
        raw[user][0] += int64(usd - share);
        _say(user, "out of the HyperCore vault", usd - share);
    }

    function _lend(address user, bytes memory args) internal {
        (uint8 op, uint64 token, uint64 amount) = abi.decode(args, (uint8, uint64, uint64));
        if (token != USDC) return _no(user, "lending token", token);
        if (op == 0) {
            if (spot[user][USDC] - hold[user][USDC] < amount) return _no(user, "supply over spot", amount);
            spot[user][USDC] -= amount;
            acct[user].lent += amount;
            acct[user].lender = true;
            return _say(user, "supplied to lending", amount / 100);
        }
        amount = amount == 0 ? acct[user].lent : amount;
        acct[user].lent -= amount;
        spot[user][USDC] += amount;
        _say(user, "back from lending", amount / 100);
    }

    /*//////////////////////////////////////////////////////////////
                       The API, signed by an agent key
    //////////////////////////////////////////////////////////////*/

    function apiOrder(address key, address user, uint32 asset, bool buy, uint64 px, uint64 sz, uint8 tif, bool ro)
        external
        returns (bool)
    {
        if (acct[user].agent != key) {
            _no(user, "order refused: not this account's API key", 0);
            return false;
        }
        uint256 before = refused;
        _order(Order(user, asset, buy, px, sz, ro, tif, 0, false, 0));
        return refused == before;
    }

    function apiMove(address key, address user, uint32 from, uint32 dest, uint64 usd) external {
        require(acct[user].agent == key, "not the key");
        _move(user, from, dest, usd * 100);
    }

    function apiLeverage(address key, address user, uint32 perp, uint8 lev) external {
        require(acct[user].agent == key, "not the key");
        levOf[user][perp] = lev;
    }

    function apiSupply(address key, address user, uint64 usd) external {
        require(acct[user].agent == key, "not the key");
        _lend(user, abi.encode(uint8(0), USDC, usd * 100));
    }

    function apiMode(address key, address user, uint8 mode) external {
        require(acct[user].agent == key, "not the key");
        acct[user].mode = mode;
        if (mode == 2) {
            // Unified: every USDC balance sits in spot.
            spot[user][USDC] += uint64(raw[user][0]) * 100;
            raw[user][0] = 0;
        }
    }

    /*//////////////////////////////////////////////////////////////
                                 Orders
    //////////////////////////////////////////////////////////////*/

    function _order(Order memory o) internal {
        if (o.asset >= 10_000 && o.asset < 100_000) return _spotOrder(o);
        uint32 id = o.asset >= 100_000 ? o.asset - 100_000 : o.asset;
        Perp storage p = perps[id];
        if (p.mark == 0) return _no(o.user, "unknown market", o.asset);
        if (!_tick(o.px, 6 - p.szDec)) return _no(o.user, "price off the tick", o.px);
        uint64 lot = uint64(10 ** (8 - p.szDec));
        if (o.sz == 0 || o.sz % lot != 0) return _no(o.user, "size off the lot", o.sz);
        uint64 size = o.sz / lot;
        int64 pos = szi[o.user][id];
        bool whole;
        if (o.ro) {
            if (pos == 0 || (pos > 0) == o.buy) return _no(o.user, "reduce-only would increase", 0);
            uint64 full = uint64(pos > 0 ? pos : -pos);
            if (size >= full) (size, whole) = (full, true);
        }
        if (!whole && size * p.mark < 10 * USD) return _no(o.user, "below 10 USD (minTradeNtl)", size * p.mark);
        uint64 scale = uint64(10 ** (2 + p.szDec));
        bool cross = o.buy ? o.px >= p.ask * scale : o.px <= p.bid * scale;
        if (!cross) {
            if (o.tif == 3) return _no(o.user, "IOC did not cross", o.px);
            return _rest(o, 0);
        }
        if (o.tif == 1) return _no(o.user, "post-only would cross", o.px);
        if (size > p.depth) size = p.depth;
        if (!o.ro) {
            int256 left = int256(value(o.user, id / 10_000)) - int256(uint256(_margin(o.user, id / 10_000)));
            if (left < int256(uint256(size * p.mark / _lev(o.user, id)))) return _no(o.user, "margin", size * p.mark);
        }
        _fill(o.user, id, o.buy, size, o.buy ? p.ask : p.bid, p.feeE6);
    }

    function _fill(address user, uint32 id, bool buy, uint64 size, uint64 px, uint32 feeE6) internal {
        uint32 dex = id / 10_000;
        uint64 ntl = size * px;
        uint64 fee = uint64((uint256(ntl) * feeE6 + 999_999) / 1e6);
        if (szi[user][id] == 0) _held[user][dex].push(id);
        szi[user][id] += buy ? int64(size) : -int64(size);
        raw[user][dex] += (buy ? -int64(ntl) : int64(ntl)) - int64(fee);
        feesPaid[user] += fee;
        if (szi[user][id] == 0) _drop(_held[user][dex], id);
        _say(user, string.concat(buy ? "bought " : "sold ", perps[id].coin, ", USD"), ntl);
    }

    function _spotOrder(Order memory o) internal {
        Pair storage pr = pairs[o.asset - 10_000];
        Token storage t = tokens[pr.token];
        if (pr.mid == 0) return _no(o.user, "unknown spot pair", o.asset);
        if (!_tick(o.px, 8 - t.szDec)) return _no(o.user, "price off the tick", o.px);
        if (o.sz == 0 || o.sz % (10 ** (8 - t.szDec)) != 0) return _no(o.user, "size off the lot", o.sz);
        uint64 scale = uint64(10 ** t.szDec);
        if (uint256(o.sz) * pr.mid * scale / 1e10 < 10 * USD) return _no(o.user, "spot below 10 USD", o.sz);
        uint64 base = uint64(uint256(o.sz) * 10 ** t.weiDec / 1e8);
        uint64 need = o.buy ? uint64(uint256(o.sz) * o.px / 1e8) : base;
        uint64 token = o.buy ? USDC : pr.token;
        if (spot[o.user][token] - hold[o.user][token] < need) return _no(o.user, "spot balance", need);
        bool cross = o.buy ? o.px >= pr.ask * scale : o.px <= pr.bid * scale;
        if (!cross) {
            if (o.tif == 3) return _no(o.user, "IOC did not cross", o.px);
            return _rest(o, need);
        }
        // Taker 7 bps, taken in what is received.
        uint64 quote = uint64(uint256(o.sz) * (o.buy ? pr.ask : pr.bid) * scale / 1e8);
        if (o.buy) {
            spot[o.user][USDC] -= quote;
            spot[o.user][pr.token] += base - base * 7 / 10_000;
        } else {
            spot[o.user][pr.token] -= base;
            spot[o.user][USDC] += quote - quote * 7 / 10_000;
        }
        feesPaid[o.user] += quote * 7 / 1e6;
        _say(o.user, o.buy ? "spot bought, USD" : "spot sold, USD", quote / 100);
    }

    function _rest(Order memory o, uint64 held) internal {
        (o.open, o.hold) = (true, held);
        if (held > 0) hold[o.user][o.buy ? USDC : pairs[o.asset - 10_000].token] += held;
        orders.push(o);
        _say(o.user, "order rests, oid", uint64(orders.length - 1));
    }

    function _cancel(address user, uint32 asset, uint64 oid, uint128 cloid) internal {
        for (uint64 i; i < orders.length; i++) {
            Order storage o = orders[i];
            if (!o.open || o.user != user || o.asset != asset) continue;
            if (oid == i || (cloid != 0 && o.cloid == cloid)) {
                o.open = false;
                if (o.hold > 0) hold[user][o.buy ? USDC : pairs[asset - 10_000].token] -= o.hold;
                return _say(user, "order cancelled, oid", i);
            }
        }
        _no(user, "nothing to cancel", oid);
    }

    /// @dev At most `dec` decimals and 5 significant figures; whole prices always.
    function _tick(uint64 px, uint8 dec) internal pure returns (bool) {
        if (px == 0 || px % 10 ** (8 - dec) != 0) return false;
        if (px % 1e8 == 0) return true;
        while (px % 10 == 0) px /= 10;
        return px < 100_000;
    }

    function _drop(uint32[] storage list, uint32 id) internal {
        for (uint256 i; i < list.length; i++) {
            if (list[i] == id) {
                list[i] = list[list.length - 1];
                list.pop();
                return;
            }
        }
    }

    function _say(address user, string memory what, uint64 n) internal view {
        if (!quiet) console.log("      core %s: %s %s", _tag(user), what, uint256(n));
    }

    function _no(address user, string memory what, uint64 n) internal {
        refused++;
        console.log("      core %s: REFUSED %s %s", _tag(user), what, uint256(n));
    }

    function _tag(address user) internal pure returns (string memory) {
        bytes memory hexes = "0123456789abcdef";
        bytes memory s = new bytes(4);
        for (uint256 i; i < 4; i++) {
            s[i] = hexes[uint160(user) >> (156 - 4 * i) & 15];
        }
        return string(s);
    }

    /*//////////////////////////////////////////////////////////////
                                 Reads
    //////////////////////////////////////////////////////////////*/

    function _lev(address user, uint32 id) internal view returns (uint8) {
        uint8 l = levOf[user][id];
        return l == 0 ? perps[id].lev : l;
    }

    function _ntl(address user, uint32 dex) internal view returns (uint64 ntl) {
        uint32[] storage list = _held[user][dex];
        for (uint256 i; i < list.length; i++) {
            int64 s = szi[user][list[i]];
            ntl += uint64(s > 0 ? s : -s) * perps[list[i]].mark;
        }
    }

    function _margin(address user, uint32 dex) internal view returns (uint64 m) {
        uint32[] storage list = _held[user][dex];
        for (uint256 i; i < list.length; i++) {
            int64 s = szi[user][list[i]];
            m += uint64(s > 0 ? s : -s) * perps[list[i]].mark / _lev(user, list[i]);
        }
    }

    function value(address user, uint32 dex) public view returns (int64 v) {
        v = raw[user][dex];
        uint32[] storage list = _held[user][dex];
        for (uint256 i; i < list.length; i++) {
            v += szi[user][list[i]] * int64(perps[list[i]].mark);
        }
    }

    /// @dev What can leave a perp dex: value less max(initial margin, 10% of notional).
    function free(address user, uint32 dex) public view returns (uint64) {
        int64 v = value(user, dex);
        uint64 m = _margin(user, dex);
        uint64 tenth = _ntl(user, dex) / 10;
        if (tenth > m) m = tenth;
        return v > int64(m) ? uint64(v) - m : 0;
    }

    function read(uint160 id, bytes calldata input) external view returns (bytes memory) {
        if (id == 0x800 || id == 0x813) {
            (address u, uint32 perp) = abi.decode(input, (address, uint32));
            if (perps[perp].mark == 0) _fail();
            return abi.encode(szi[u][perp], uint64(0), int64(0), uint32(_lev(u, perp)), false);
        }
        if (id == 0x801) {
            (address u, uint64 token) = abi.decode(input, (address, uint64));
            return abi.encode(spot[u][token], hold[u][token], uint64(0));
        }
        if (id == 0x802) {
            (address u, address vault) = abi.decode(input, (address, address));
            return abi.encode(vaultShares[u][vault] * vaultPx[vault] / USD, vaultUntil[u][vault]);
        }
        if (id == 0x803) return abi.encode(free(abi.decode(input, (address)), 0));
        if (id == 0x805) return abi.encode(uint64(0), uint64(0), uint64(0), uint64(0));
        if (id == 0x80F) {
            (uint32 dex, address u) = abi.decode(input, (uint32, address));
            return abi.encode(value(u, dex), _margin(u, dex), _ntl(u, dex), raw[u][dex]);
        }
        if (id == 0x810) return abi.encode(acct[abi.decode(input, (address))].exists);
        if (id == 0x811) {
            (address u,) = abi.decode(input, (address, uint64));
            if (!acct[u].lender) _fail();
            return abi.encode(uint64(0), uint64(0), acct[u].lent, acct[u].lent);
        }
        return _readMarket(id, abi.decode(input, (uint64)));
    }

    function _readMarket(uint160 id, uint64 x) internal view returns (bytes memory) {
        if (id == 0x80b) {
            if (pairs[x].token == 0) _fail();
            return abi.encode(PrecompileLib.SpotInfo("", [pairs[x].token, USDC]));
        }
        if (id == 0x808) return abi.encode(pairs[x].mid);
        if (id == 0x80C) {
            Token memory t = x == USDC ? Token("USDC", 8, 8) : tokens[uint64(x)];
            if (t.weiDec == 0) _fail();
            return abi.encode(
                PrecompileLib.TokenInfo(
                    t.name, new uint64[](0), 0, address(0), USDC_EVM, t.szDec, t.weiDec, x == USDC ? int8(-2) : int8(0)
                )
            );
        }
        Perp storage p = perps[uint32(x)];
        if (p.mark == 0) _fail();
        if (id == 0x806) return abi.encode(p.mark);
        if (id == 0x807) return abi.encode(p.oracle);
        if (id != 0x80a) _fail();
        return abi.encode(PrecompileLib.PerpAssetInfo(p.coin, 0, p.szDec, p.maxLev, false));
    }

    /// @dev A refused precompile call uses all the gas it was given.
    function _fail() internal pure {
        assembly {
            invalid()
        }
    }

    receive() external payable {}
}

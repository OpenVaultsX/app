#!/usr/bin/env node
// Checks that the contracts deployed on HyperEVM run the code in this folder.
//
// For every contract of the current deployment (deployments/<chain>.json and deployments/modules/<chain>.json) it
// compiles the sources with the repo's own settings (forge build), fetches the runtime code from the chain
// (eth_getCode) and compares the two byte by byte. Three things are legitimately different between a compiled
// artifact and the code on chain, and only those are substituted or masked, each one reported:
//
//   1. linked libraries: the compiler leaves a 20-byte placeholder where a library address goes; the deployed
//      library addresses (from the modules file) are written into the placeholder before comparing;
//   2. immutables: values the constructor wrote into the code (module addresses, the factory's implementation);
//      their positions come from the artifact's `immutableReferences`, the on-chain value is copied in and shown;
//   3. a library's call-protection address: the first instruction of a library is PUSH20 <its own address>,
//      zero in the artifact.
//
// A result is MATCH when, after that, every byte is equal, metadata hash included (the CBOR tail the compiler
// appends encodes the hash of the sources and settings, so an exact match says the sources are the same too).
// MATCH (metadata differs) means the code is identical but the metadata tail is not: same logic, different
// source text or paths. Anything else is MISMATCH.
//
// Usage (anyone, read-only; no dependencies beyond Node 18+ and forge):
//   node contracts/script/audit/bytecode-match.mjs [--rpc URL] [--chain 999] [--out result.json] [--no-build]
//                                                  [--root contracts] [--block latest] [--record factory-vN.json]
//                                                  [--deployments file] [--modules file]
// With --record, the record's `reused` contracts are informational (not part of the verdict) and every address the
// record lists must equal the one in the deployment files, or the run stops with an error.
// Exit code 0 when every contract of the deployment matches, 1 otherwise, 2 on an error.

import {execFileSync} from "node:child_process";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const root = resolve(args.root ?? join(here, "..", ".."));
const chainId = Number(args.chain ?? 999);
const rpc = args.rpc ?? "https://rpc.hyperliquid.xyz/evm";
const block = args.block ?? "latest";
const deploymentsFile = args.deployments ?? join(root, "deployments", `${chainId}.json`);
const modulesFile = args.modules ?? join(root, "deployments", "modules", `${chainId}.json`);
const record = args.record ? readJson(args.record) : null;

// Source of each deployed contract. `scope: "deployment"` is what this factory's deploy created and what the
// verdict is about; `scope: "reused"` are contracts of an earlier deployment the factory points to, compared
// against the current sources for information only (their source may have moved on since they were deployed).
const CONTRACTS = {
    factory: {name: "VaultFactory", file: "VaultFactory.sol", scope: "deployment"},
    implementation: {name: "OpenVault", file: "OpenVault.sol", scope: "deployment"},
    referralRouter: {name: "ReferralRouter", file: "ReferralRouter.sol", scope: "deployment"},
    profileRegistry: {name: "VaultProfileRegistry", file: "VaultProfileRegistry.sol", scope: "deployment"},
    vaultProfiles: {name: "VaultProfiles", file: "VaultProfiles.sol", scope: "deployment"},
    feeRouter: {name: "FeeRouter", file: "FeeRouter.sol", scope: "reused"},
    accountFactory: {name: "VaultAccountFactory", file: "VaultAccountFactory.sol", scope: "reused"},
};
const MODULES = {
    openVaultOps: {name: "OpenVaultOps", file: "OpenVaultOps.sol"},
    openVaultQueue: {name: "OpenVaultQueue", file: "OpenVaultQueue.sol"},
    openVaultStop: {name: "OpenVaultStop", file: "OpenVaultStop.sol"},
    openVaultHolders: {name: "OpenVaultHolders", file: "OpenVaultHolders.sol"},
};

main().catch((e) => {
    console.error(`bytecode-match: ${e.message}`);
    process.exit(2);
});

async function main() {
    const deployments = readJson(deploymentsFile);
    const modules = existsSync(modulesFile) ? readJson(modulesFile) : null;
    if (Number(deployments.chainId) !== chainId) throw new Error(`${deploymentsFile} is for chain ${deployments.chainId}`);
    if (!modules) console.error(`note: ${modulesFile} not found; libraries and modules are inferred from the implementation`);

    const targets = [];
    for (const [key, c] of Object.entries(CONTRACTS)) {
        if (deployments[key]) targets.push({...c, key, address: deployments[key]});
    }
    const libraries = {...(modules?.libraries ?? {})};
    for (const [name, address] of Object.entries(libraries)) {
        targets.push({key: `libraries.${name}`, name, file: `libraries/${name}.sol`, scope: "deployment", address, library: true});
    }
    for (const [key, m] of Object.entries(MODULES)) {
        if (modules?.modules?.[key]) targets.push({...m, key: `modules.${key}`, scope: "deployment", address: modules.modules[key]});
    }

    const onchainChain = Number(await rpcCall("eth_chainId", []));
    if (onchainChain !== chainId) throw new Error(`RPC ${rpc} is chain ${onchainChain}, expected ${chainId}`);

    if (!args["no-build"]) {
        console.error("forge build ...");
        execFileSync("forge", ["build", "--root", root], {stdio: ["ignore", "inherit", "inherit"]});
    }

    // Without a modules file, the implementation's immutables name the modules and its link placeholders the
    // libraries. Resolve those first so the comparison below can use them.
    if (!modules) {
        const impl = targets.find((t) => t.key === "implementation");
        if (impl) {
            const art = artifact(impl);
            const code = await getCode(impl.address);
            for (const [name, address] of Object.entries(inferLibraries(art, code))) {
                if (strip0x(await getCode(address)).length === 0) {
                    console.error(`note: inferred ${name} = ${address} has no code; the deployed code was not compiled from these sources`);
                    continue;
                }
                libraries[name] = address;
                targets.push({key: `libraries.${name}`, name, file: `libraries/${name}.sol`, scope: "deployment", address, library: true, inferred: true});
            }
            for (const [key, m] of Object.entries(MODULES)) {
                const address = await ethCallAddress(impl.address, MODULE_GETTERS[key]);
                if (address) targets.push({...m, key: `modules.${key}`, scope: "deployment", address, inferred: true});
            }
        }
    }
    // Libraries link other libraries (CoreOrders uses CoreValuation): pick up any that is still missing from the
    // code of a contract that links it.
    for (const t of targets) {
        const art = artifact(t);
        const code = await getCode(t.address);
        for (const [name, address] of Object.entries(inferLibraries(art, code))) {
            if (!libraries[name] && strip0x(await getCode(address)).length > 0) {
                libraries[name] = address;
                targets.push({key: `libraries.${name}`, name, file: `libraries/${name}.sol`, scope: "deployment", address, library: true, inferred: true});
            }
        }
    }

    // The reused account factory's implementation (VaultAccount), read from it, for information.
    const accountFactory = targets.find((t) => t.key === "accountFactory");
    if (accountFactory) {
        const address = await ethCallAddress(accountFactory.address, "0x5c60da1b"); // implementation()
        if (address) targets.push({key: "accountImplementation", name: "VaultAccount", file: "VaultAccount.sol", scope: "reused", address, inferred: true});
    }

    if (record) applyRecord(targets);

    // Every address we know, to name the immutables found on chain.
    const known = new Map(Object.entries(KNOWN_ADDRESSES[chainId] ?? {}));
    for (const t of targets) known.set(t.address.toLowerCase(), t.name);
    for (const [name, address] of Object.entries(libraries)) known.set(address.toLowerCase(), name);

    const results = [];
    for (const t of targets) {
        try {
            results.push(await compare(t, libraries, known));
        } catch (e) {
            results.push({key: t.key, name: t.name, address: t.address, scope: t.scope, status: "error", masked: {libraries: [], immutables: []}, notes: [e.message]});
        }
    }

    const inScope = results.filter((r) => r.scope === "deployment");
    const ok = inScope.length > 0 && inScope.every((r) => r.status === "match" || r.status === "match-metadata-differs");
    const summary = {
        chainId,
        rpc,
        block,
        checkedAt: new Date().toISOString(),
        deploymentsFile: relative(deploymentsFile),
        modulesFile: modules ? relative(modulesFile) : null,
        libraries,
        verdict: ok ? (inScope.every((r) => r.status === "match") ? "all-match" : "all-match-metadata-differs") : "mismatch",
        contracts: results,
    };
    printTable(summary);
    if (args.out) {
        writeFileSync(args.out, JSON.stringify(summary, null, 2) + "\n");
        console.error(`written: ${args.out}`);
    }
    process.exit(ok ? 0 : 1);
}

async function compare(t, libraries, known) {
    const result = {
        key: t.key,
        name: t.name,
        source: `src/${t.file}:${t.name}`,
        address: t.address,
        scope: t.scope,
        inferred: Boolean(t.inferred),
        sourcify: `https://repo.sourcify.dev/${chainId}/${t.address}`,
        status: null,
        onchainBytes: 0,
        compiledBytes: 0,
        masked: {libraries: [], immutables: [], callProtection: false, metadataStripped: false},
        notes: [],
    };
    let art;
    try {
        art = artifact(t);
    } catch (e) {
        result.status = "no-artifact";
        result.notes.push(e.message);
        return result;
    }
    const onchainHex = strip0x(await getCode(t.address));
    result.onchainBytes = onchainHex.length / 2;
    if (onchainHex.length === 0) {
        result.status = "no-code";
        return result;
    }

    // 1. Link the libraries into the compiled hex (the placeholder is not hex, so this comes before Buffer.from).
    let compiledHex = strip0x(art.deployedBytecode.object);
    result.compiledBytes = compiledHex.length / 2;
    for (const [file, libs] of Object.entries(art.deployedBytecode.linkReferences ?? {})) {
        for (const [lib, refs] of Object.entries(libs)) {
            const address = libraries[lib];
            if (!address) {
                result.status = "mismatch";
                result.notes.push(`no deployed address for library ${lib} (${file})`);
                return result;
            }
            const hex = strip0x(address).toLowerCase();
            for (const {start, length} of refs) {
                if (length !== 20) throw new Error(`${t.name}: link reference of ${length} bytes`);
                compiledHex = compiledHex.slice(0, start * 2) + hex + compiledHex.slice((start + length) * 2);
            }
            result.masked.libraries.push({name: lib, address, positions: refs.map((r) => r.start)});
        }
    }
    const compiled = Buffer.from(compiledHex, "hex");
    const onchain = Buffer.from(onchainHex, "hex");
    if (compiled.length !== onchain.length) {
        result.status = "mismatch";
        result.notes.push(`length differs: compiled ${compiled.length} bytes, on chain ${onchain.length}`);
        // Still useful: does the code match once the metadata tail is cut on both sides?
        const a = withoutMetadata(compiled);
        const b = withoutMetadata(onchain);
        if (a && b && a.length === b.length) {
            result.notes.push(`without the metadata tail the lengths agree (${a.length} bytes)`);
        }
        return result;
    }

    // 2. Immutables: copy the on-chain value into the compiled code and report it.
    for (const [id, refs] of Object.entries(art.deployedBytecode.immutableReferences ?? {})) {
        const values = new Set();
        for (const {start, length} of refs) {
            onchain.copy(compiled, start, start, start + length);
            values.add(onchain.subarray(start, start + length).toString("hex"));
        }
        for (const value of values) {
            const asAddress = value.length === 64 && /^0{24}/.test(value) ? "0x" + value.slice(24) : null;
            result.masked.immutables.push({
                astId: Number(id),
                value: "0x" + value,
                address: asAddress ? checksumless(asAddress, known) : null,
                positions: refs.map((r) => r.start),
            });
        }
    }

    // 3. A library's call-protection address.
    if (compiled[0] === 0x73 && compiled.subarray(1, 21).every((b) => b === 0)) {
        Buffer.from(strip0x(t.address), "hex").copy(compiled, 1);
        result.masked.callProtection = true;
        if (!onchain.subarray(1, 21).equals(Buffer.from(strip0x(t.address), "hex"))) {
            result.notes.push("call-protection address on chain is not the contract's own address");
        }
    }

    if (compiled.equals(onchain)) {
        result.status = "match";
        return result;
    }
    const a = withoutMetadata(compiled);
    const b = withoutMetadata(onchain);
    if (a && b && a.equals(b)) {
        result.status = "match-metadata-differs";
        result.masked.metadataStripped = true;
        result.notes.push(`code equal, metadata tail differs (${compiled.length - a.length} bytes)`);
        return result;
    }
    result.status = "mismatch";
    let first = -1;
    let count = 0;
    for (let i = 0; i < compiled.length; i++) {
        if (compiled[i] !== onchain[i]) {
            count++;
            if (first < 0) first = i;
        }
    }
    result.notes.push(`${count} bytes differ, first at offset ${first}`);
    return result;
}

/*////// Helpers //////*/

// The record names each contract with its address and says which ones an earlier deployment made (`reused`). Those
// take the record's scope; an address that differs from the deployment files means the record is not about this
// deployment, and the run stops.
function applyRecord(targets) {
    const listed = {...record.contracts, ...(record.reused ?? {})};
    for (const t of targets) {
        const entry = listed[t.name];
        if (!entry) {
            console.error(`note: ${t.name} (${t.address}) is not in the record`);
            continue;
        }
        if (entry.address.toLowerCase() !== t.address.toLowerCase()) {
            throw new Error(`the record lists ${t.name} at ${entry.address}, the deployment files at ${t.address}`);
        }
        t.scope = record.reused?.[t.name] ? "reused" : "deployment";
    }
    for (const name of Object.keys(listed)) {
        if (!targets.some((t) => t.name === name)) console.error(`note: ${name} is in the record but not in the deployment files`);
    }
}

// Addresses outside this repo that appear as immutables.
const KNOWN_ADDRESSES = {
    999: {"0xb88339cb7199b77e23db6e890353e22632ba630f": "USDC"},
};

// Getters of the OpenVault implementation that name its modules (used only without a modules file).
const MODULE_GETTERS = {
    openVaultOps: "0x472d0447", // OPS()
    openVaultQueue: "0x1a3d203d", // QUEUE()
    openVaultStop: "0x854ba99d", // STOP()
    openVaultHolders: "0x4ef5e645", // HOLDERS()
};

function artifact(t) {
    const file = t.file.split("/").pop();
    const path = join(root, "out", file, `${t.name}.json`);
    if (!existsSync(path)) throw new Error(`artifact not found: ${relative(path)} (run forge build)`);
    const art = readJson(path);
    if (!art.deployedBytecode?.object) throw new Error(`${relative(path)} has no deployedBytecode`);
    return art;
}

// Library addresses read out of the deployed code at the link placeholders (when a file does not give them).
function inferLibraries(art, code) {
    const found = {};
    const hex = strip0x(code);
    for (const libs of Object.values(art.deployedBytecode.linkReferences ?? {})) {
        for (const [lib, refs] of Object.entries(libs)) {
            const values = new Set(refs.map(({start, length}) => hex.slice(start * 2, (start + length) * 2)));
            // One consistent 20-byte value at every placeholder, and code behind it: otherwise the deployed code
            // was compiled from other sources and the positions mean nothing.
            if (values.size === 1 && /^[0-9a-f]{40}$/.test([...values][0])) found[lib] = "0x" + [...values][0];
        }
    }
    return found;
}

// The CBOR metadata tail: its length is in the last two bytes. Returns the code without it, or null when the
// tail is not plausible.
function withoutMetadata(code) {
    if (code.length < 2) return null;
    const len = code.readUInt16BE(code.length - 2);
    if (len === 0 || len > 256 || len + 2 > code.length) return null;
    return code.subarray(0, code.length - len - 2);
}

function checksumless(address, known) {
    const name = known.get(address.toLowerCase());
    return name ? `${address} (${name})` : address;
}

async function getCode(address) {
    return rpcCall("eth_getCode", [address, block]);
}

async function ethCallAddress(to, data) {
    try {
        const out = strip0x(await rpcCall("eth_call", [{to, data}, block]));
        if (out.length !== 64 || !/^0{24}/.test(out)) return null;
        return "0x" + out.slice(24);
    } catch {
        return null;
    }
}

async function rpcCall(method, params) {
    const res = await fetch(rpc, {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params}),
    });
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(`${method}: ${json.error.message}`);
    return json.result;
}

function printTable(summary) {
    const width = Math.max(...summary.contracts.map((r) => r.name.length));
    console.log(`chain ${summary.chainId}, block ${summary.block}, ${summary.rpc}`);
    for (const r of summary.contracts) {
        const masks = [];
        if (r.masked.libraries.length) masks.push(`libraries: ${r.masked.libraries.map((l) => l.name).join(", ")}`);
        if (r.masked.immutables.length) masks.push(`immutables: ${r.masked.immutables.length}`);
        if (r.masked.callProtection) masks.push("call protection");
        const tag = r.scope === "reused" ? " (reused, informational)" : r.inferred ? " (address inferred)" : "";
        console.log(`${r.name.padEnd(width)}  ${r.address}  ${label(r.status).padEnd(24)} ${masks.join("; ")}${tag}`);
        for (const n of r.notes) console.log(`${"".padEnd(width)}  ${n}`);
        for (const im of r.masked.immutables) {
            if (im.address) console.log(`${"".padEnd(width)}  immutable = ${im.address}`);
        }
    }
    console.log(`verdict: ${summary.verdict}`);
}

function label(status) {
    return {
        match: "MATCH",
        "match-metadata-differs": "MATCH (metadata differs)",
        mismatch: "MISMATCH",
        "no-code": "NO CODE ON CHAIN",
        "no-artifact": "NO ARTIFACT",
    }[status] ?? status;
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
        const key = a.slice(2);
        if (key === "no-build") out[key] = true;
        else out[key] = argv[++i];
    }
    return out;
}

function readJson(path) {
    return JSON.parse(readFileSync(path, "utf8"));
}

function strip0x(hex) {
    return hex.startsWith("0x") ? hex.slice(2) : hex;
}

function relative(path) {
    return resolve(path).startsWith(root) ? resolve(path).slice(root.length + 1) : path;
}

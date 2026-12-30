#!/usr/bin/env node
// Writes the audit record of a deployment: contracts/audit/<name>.json (the data) and <name>.md (the same, readable).
//
// The record's fixed part (addresses, the audited fingerprint, compiler settings) is kept; the `lastCheck` part is
// replaced with the results found in --results, a folder the audit workflow fills, or a local run does:
//   fingerprint.json   script/audit/fingerprint.sh --json, for the revision that was checked out
//   bytecode.json      script/audit/bytecode-match.mjs --out
//   tests-ci.json      {"profile","passed","failed","seconds"}        (FOUNDRY_PROFILE=ci forge test)
//   tests-deep.json    {"profile","passed","failed","seconds","runs","depth","cut"}  (the bounded invariant run)
//   slither.json       Slither's --json output, read against the triage (--triage, default: slither-triage.json next
//                      to the record): raw counts, the triage's verdicts, and what the triage does not know (open)
// A file that is missing is reported as not run. Nothing here calls the network.
//
// Usage: node contracts/script/audit/report.mjs --record contracts/audit/factory-v3.json --results <dir>
//                                               [--triage <file>] [--run-url URL] [--date YYYY-MM-DD]
//        node contracts/script/audit/report.mjs --record contracts/audit/factory-v3.json --render-only
//                                               (rewrites the .md from the JSON as it is; no results read)

import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";

import {compareRun} from "./slither-triage.mjs";

const args = parseArgs(process.argv.slice(2));
const recordPath = args.record ?? "contracts/audit/factory-v3.json";
const results = args.results ?? "audit-results";
const date = args.date ?? new Date().toISOString().slice(0, 10);
const triagePath = args.triage ?? join(dirname(recordPath), "slither-triage.json");

const record = JSON.parse(readFileSync(recordPath, "utf8"));

if ("render-only" in args) {
    writeFileSync(recordPath.replace(/\.json$/, ".md"), render(record));
    console.log(record.lastCheck?.status ?? "no check recorded");
} else {
    const fp = optional("fingerprint.json");
    const bytecode = optional("bytecode.json");
    const ci = optional("tests-ci.json");
    const deep = optional("tests-deep.json");
    const slither = optional("slither.json");
    const triage = existsSync(triagePath) ? JSON.parse(readFileSync(triagePath, "utf8")) : null;

    const audited = record.audited.fingerprint;
    let fingerprintStatus;
    let statusLine;
    if (!fp) {
        fingerprintStatus = "unknown";
        statusLine = "The repository fingerprint was not computed in this run.";
    } else if (fp.fingerprint === audited) {
        fingerprintStatus = "same";
        statusLine = `deployed = audited, checked ${date}`;
    } else {
        fingerprintStatus = "differs";
        statusLine =
            `repository contracts differ from the audited version (repository fingerprint ${short(fp.fingerprint)} at ` +
            `${fp.commit.slice(0, 7)}); deployed contracts match ${record.name} (fingerprint ${short(audited)})`;
    }

    record.lastCheck = {
        date,
        run: args["run-url"] ?? null,
        status: statusLine,
        fingerprintStatus,
        repository: fp ? {commit: fp.commit, fingerprint: fp.fingerprint} : null,
        bytecode: bytecode
            ? {
                  verdict: bytecode.verdict,
                  block: bytecode.block,
                  rpc: bytecode.rpc,
                  checkedAt: bytecode.checkedAt,
                  contracts: Object.fromEntries(
                      bytecode.contracts.map((c) => [
                          c.name,
                          {
                              address: c.address,
                              scope: c.scope,
                              status: c.status,
                              masked: {
                                  libraries: (c.masked?.libraries ?? []).map((l) => l.name),
                                  immutables: (c.masked?.immutables ?? []).map((i) => i.address ?? i.value),
                                  callProtection: Boolean(c.masked?.callProtection),
                                  metadataStripped: Boolean(c.masked?.metadataStripped),
                              },
                              notes: c.notes ?? [],
                          },
                      ])
                  ),
              }
            : null,
        tests: {ci: ci ?? null, deep: deep ?? null},
        staticAnalysis: {
            slither: slither ? summariseSlither(slither, triage) : null,
        },
    };
    writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n");
    writeFileSync(recordPath.replace(/\.json$/, ".md"), render(record));
    console.log(statusLine);
}

/*////// Rendering //////*/

function render(r) {
    const c = r.lastCheck;
    const lines = [];
    lines.push(`# ${r.title}`);
    lines.push("");
    lines.push(`<!-- Generated by contracts/script/audit/report.mjs from ${recordPath.split("/").pop()}; edit the JSON or the script. -->`);
    lines.push("");
    lines.push(`**Status: ${c.status}**`);
    lines.push("");
    lines.push(`${r.network} (chain ${r.chainId}), deployed ${r.deployedAt} at block ${r.startBlock}. How to check everything below yourself: [README.md](README.md).`);
    lines.push("");
    lines.push("## Audited version");
    lines.push("");
    lines.push("| | |");
    lines.push("|---|---|");
    lines.push(`| Fingerprint | \`${r.audited.fingerprint}\` |`);
    lines.push(`| Recorded at commit | \`${r.audited.commit}\` |`);
    for (const [path, hash] of Object.entries(r.audited.components)) lines.push(`| \`${path}\` | \`${hash}\` |`);
    lines.push(`| Compiler | solc ${r.compiler.solc}, evm ${r.compiler.evmVersion}, optimizer ${r.compiler.optimizer ? `on (${r.compiler.runs} runs)` : "off"}, via-ir ${r.compiler.viaIr ? "on" : "off"}, metadata hash ${r.compiler.bytecodeHash} |`);
    lines.push("");
    lines.push("## Deployed contracts and bytecode check");
    lines.push("");
    if (c.bytecode) {
        lines.push(`Compared on ${c.bytecode.checkedAt.slice(0, 10)} against \`${c.bytecode.rpc}\` (block ${c.bytecode.block}); verdict for this deployment's contracts: **${c.bytecode.verdict}**. "MATCH" is byte-for-byte equality after linking the library addresses and copying in the immutables listed; the metadata hash is included in the comparison.`);
    } else {
        lines.push("The bytecode check did not run.");
    }
    lines.push("");
    lines.push("| Contract | Address | Result | Substituted or masked |");
    lines.push("|---|---|---|---|");
    const rows = Object.entries(r.contracts).map(([name, info]) => [name, info, "deployment"]).concat(
        Object.entries(r.reused ?? {}).map(([name, info]) => [name, info, "reused"])
    );
    for (const [name, info, scope] of rows) {
        const res = c.bytecode?.contracts?.[name];
        const masked = res
            ? [
                  res.masked.libraries.length ? `libraries: ${res.masked.libraries.join(", ")}` : null,
                  res.masked.immutables.length ? `immutables: ${res.masked.immutables.join(", ")}` : null,
                  res.masked.callProtection ? "library call-protection address" : null,
                  res.masked.metadataStripped ? "metadata tail" : null,
              ]
                  .filter(Boolean)
                  .join("; ")
            : "";
        const result = res ? label(res.status) : "not checked";
        const note = scope === "reused" ? " (reused from an earlier deployment; informational)" : "";
        lines.push(`| ${name}${note} | [\`${info.address}\`](https://repo.sourcify.dev/${r.chainId}/${info.address}) | ${result} | ${masked} |`);
    }
    lines.push("");
    lines.push("Each address links to its Sourcify entry, an independent check of the same thing.");
    lines.push("");
    lines.push("## Tests");
    lines.push("");
    lines.push("| Run | Result |");
    lines.push("|---|---|");
    lines.push(`| \`FOUNDRY_PROFILE=ci forge test\` (fuzz 1024 runs, invariants 128 runs × depth 60) | ${testsCell(c.tests.ci)} |`);
    lines.push(`| Bounded invariant run (\`FOUNDRY_PROFILE=deep\`, runs and depth capped for CI) | ${testsCell(c.tests.deep)} |`);
    lines.push("");
    lines.push("## Static analysis");
    lines.push("");
    lines.push(`Slither ${r.tools.slither}, a report, not a gate: its raw output is attached to the workflow run as an artifact. Raw counts are the tool's own, by its severity, before any triage. Triaged counts come from [slither-triage.json](slither-triage.json) (readable: [slither-triage.md](slither-triage.md)), where every High and Medium finding has a verdict and a reason and the lower severities are judged by detector. Open is what this run found that the triage does not know, by id.`);
    lines.push("");
    lines.push(...slitherLines(c.staticAnalysis?.slither, r.tools.slither));
    lines.push("");
    lines.push("## This check");
    lines.push("");
    lines.push(`Date: ${c.date}. Workflow run: ${c.run ? `[${c.run}](${c.run})` : "local run"}. Repository at the check: ${c.repository ? `commit \`${c.repository.commit}\`, fingerprint \`${c.repository.fingerprint}\`` : "not recorded"}.`);
    lines.push("");
    lines.push("The JSON and this file are attested by the workflow (`gh attestation verify contracts/audit/factory-v3.json -R OpenVaultsX/app`); see the README.");
    lines.push("");
    return lines.join("\n");
}

function testsCell(t) {
    if (!t) return "not run";
    const parts = [`${t.passed} passed, ${t.failed} failed`];
    if (t.runs) parts.push(`${t.runs} runs × depth ${t.depth}`);
    if (t.seconds) parts.push(`${Math.round(t.seconds / 60)} min`);
    if (t.cut) parts.push("cut by the time limit");
    return parts.join(", ");
}

function slitherLines(s, version) {
    if (!s) return ["Slither did not run."];
    if (s.error) return [`Slither did not run: ${s.error}`];
    const raw = countsCell(s.counts);
    const out = ["| | |", "|---|---|", `| Raw | ${raw} |`];
    if (!s.triage) {
        out.push("| Triaged | no triage applied in this run (a record written before the triage existed, or the triage file was missing) |");
        return out;
    }
    const v = s.verdicts ?? {};
    const byDet = Object.entries(s.byDetector ?? {});
    const lowerCount = byDet.reduce((n, [, d]) => n + d.count, 0);
    const each = `High and Medium one by one: ${v["false-positive"] ?? 0} false positive, ${v.accepted ?? 0} accepted, ${v.fixed ?? 0} fixed`;
    const lower = `Low, Informational and Optimization by detector: ${lowerCount} findings in ${byDet.length} detectors`;
    out.push(`| Triaged | ${each}; ${lower} |`);
    out.push(`| Open | ${s.open.count === 0 ? "none" : `**${s.open.count}**`} |`);
    const notes = [`triage of Slither ${s.triage.slither} at fingerprint \`${short(s.triage.fingerprint ?? "")}\`, ${s.triage.date}`];
    if (version && s.triage.slither !== version) notes.push(`this run used Slither ${version}: new or renamed detectors show as open`);
    if (s.stale?.count) notes.push(`${s.stale.count} triaged finding(s) did not appear in this run`);
    const moved = byDet.filter(([, d]) => d.recorded != null && d.count !== d.recorded).map(([k, d]) => `${k} ${d.recorded} → ${d.count}`);
    if (moved.length) notes.push(`detector counts changed since the triage: ${moved.join(", ")}`);
    out.push(`| Notes | ${notes.join("; ")} |`);
    if (s.open.count) {
        out.push("");
        out.push("Open findings, not in the triage:");
        out.push("");
        for (const f of s.open.findings) out.push(`- \`${f.id}\` (${f.impact}, \`${f.location}\`)`);
    }
    return out;
}

function countsCell(counts) {
    return Object.entries(counts ?? {})
        .map(([k, v]) => `${k} ${v}`)
        .join(", ") || "no findings";
}

function summariseSlither(j, triage) {
    if (j.error) return {error: j.error};
    return compareRun(j, triage);
}

function label(status) {
    return {
        match: "MATCH",
        "match-metadata-differs": "MATCH (metadata differs)",
        mismatch: "MISMATCH",
        "no-code": "no code on chain",
        "no-artifact": "no artifact",
        error: "error",
    }[status] ?? status;
}

function short(fingerprint) {
    return fingerprint.slice(0, 12);
}

function optional(file) {
    const path = join(results, file);
    if (!existsSync(path)) return null;
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
        return {error: `unreadable ${file}: ${e.message}`};
    }
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        if (!argv[i].startsWith("--")) throw new Error(`unexpected argument ${argv[i]}`);
        const key = argv[i].slice(2);
        if (key === "render-only") out[key] = true;
        else out[key] = argv[++i];
    }
    return out;
}

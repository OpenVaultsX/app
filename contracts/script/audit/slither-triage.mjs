#!/usr/bin/env node
// Slither findings against the public triage, contracts/audit/slither-triage.json. Used by report.mjs for the record
// and by hand when the triage is kept up:
//
//   node contracts/script/audit/slither-triage.mjs ids <slither.json>                 one line per finding: id, where
//   node contracts/script/audit/slither-triage.mjs open <slither.json> [triage.json]  findings the triage does not know
//   node contracts/script/audit/slither-triage.mjs add-open <slither.json> [triage.json]
//                                                   adds those to the triage with verdict "open", for someone to judge
//   node contracts/script/audit/slither-triage.mjs render [triage.json] [out.md]      writes slither-triage.md
//
// A finding's id is `<detector>:<Contract>.<member>:<hash>`, the hash being the first 12 hex digits of the SHA-256 of
// the detector, the impact and Slither's description with every line number taken out. Line numbers move with
// every edit above them; the description (the contract, the function, the expression, the variables) only when the
// code it describes does, and then the finding is a new one that wants a look. The triage keeps the location only
// as a pointer for the reader.

import {createHash} from "node:crypto";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

export const DEFAULT_TRIAGE = join(dirname(fileURLToPath(import.meta.url)), "../../audit/slither-triage.json");
export const IMPACTS = ["High", "Medium", "Low", "Informational", "Optimization"];
export const VERDICTS = ["false-positive", "accepted", "fixed", "open"];

/*////// Ids //////*/

export function findingId(d) {
    const {contract, member} = where(d);
    const hash = createHash("sha256").update(`${d.check}\n${d.impact}\n${normalise(d.description)}`).digest("hex");
    return `${d.check}:${contract}.${member}:${hash.slice(0, 12)}`;
}

/// The contract and member (function, variable, or function.variable) the finding's first element belongs to, and
/// the source line to point the reader at: the expression Slither names when it names one, else the element itself.
export function where(d) {
    const chain = [];
    for (let e = d.elements?.[0]; e; e = e.type_specific_fields?.parent) chain.push(e);
    const contract = chain.find((e) => e.type === "contract")?.name ?? "?";
    const named = chain.filter((e) => e.type === "function" || e.type === "variable" || e.type === "event");
    const member = named.length ? named.reverse().map((e) => e.name).join(".") : chain[0]?.name ?? "?";
    const node = d.elements?.find((e) => e.type === "node") ?? d.elements?.[0];
    const m = node?.source_mapping;
    const location = m ? `${m.filename_relative}:${m.lines?.[0] ?? "?"}` : "?";
    return {contract, member, location};
}

function normalise(description) {
    return (description ?? "").replace(/#L?\d+(-L?\d+)?/g, "").replace(/\s+/g, " ").trim();
}

/*////// A run against the triage //////*/

/// What the record shows for a Slither run: raw counts by impact, the triage's verdicts on the findings it knows,
/// the lower severities by detector, and the open findings (in this run, not in the triage, or in it as "open").
export function compareRun(slither, triage) {
    const detectors = slither?.results?.detectors ?? [];
    const counts = {};
    for (const d of detectors) counts[d.impact] = (counts[d.impact] ?? 0) + 1;
    const out = {counts: ordered(counts)};
    if (!triage) return {...out, triage: null};

    const verdicts = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
    const byDetector = {};
    const open = [];
    const seen = new Set();
    for (const d of detectors) {
        const id = findingId(d);
        seen.add(id);
        const known = triage.findings?.[id];
        if (known) {
            verdicts[known.verdict] = (verdicts[known.verdict] ?? 0) + 1;
            if (known.verdict === "open") open.push(entry(d, id));
            continue;
        }
        const det = triage.detectors?.[d.check];
        if (det && det.triage === "detector") {
            byDetector[d.check] ??= {impact: d.impact, count: 0, recorded: det.count, verdict: det.verdict};
            byDetector[d.check].count++;
            continue;
        }
        open.push(entry(d, id));
    }
    const stale = Object.keys(triage.findings ?? {}).filter((id) => !seen.has(id));
    return {
        ...out,
        triage: {
            file: "contracts/audit/slither-triage.json",
            slither: triage.slither,
            fingerprint: triage.run?.fingerprint ?? null,
            date: triage.triagedAt ?? null,
        },
        verdicts,
        byDetector,
        open: {count: open.length, findings: open},
        stale: {count: stale.length, ids: stale},
    };
}

function entry(d, id) {
    const {location} = where(d);
    return {id, impact: d.impact, detector: d.check, location};
}

export function ordered(counts) {
    const out = {};
    for (const k of IMPACTS) if (counts[k]) out[k] = counts[k];
    for (const k of Object.keys(counts)) if (!(k in out)) out[k] = counts[k];
    return out;
}

/*////// The readable triage //////*/

export function renderTriage(t) {
    const findings = Object.entries(t.findings ?? {});
    const byImpact = {};
    for (const [, f] of findings) {
        byImpact[f.impact] ??= Object.fromEntries(VERDICTS.map((v) => [v, 0]));
        byImpact[f.impact][f.verdict]++;
    }
    const lower = Object.entries(t.detectors ?? {}).filter(([, d]) => d.triage === "detector");
    const lowerCount = lower.reduce((n, [, d]) => n + d.count, 0);
    const openCount = findings.filter(([, f]) => f.verdict === "open").length;
    const L = [];
    L.push("# Slither findings: triage");
    L.push("");
    L.push(
        "<!-- Generated by contracts/script/audit/slither-triage.mjs from slither-triage.json; edit the JSON, then run `node contracts/script/audit/slither-triage.mjs render`. -->"
    );
    L.push("");
    L.push(
        `Slither ${t.slither} on the contracts at fingerprint \`${t.run.fingerprint}\` (commit \`${t.run.commit}\`, the ` +
            `${t.run.record} version), run by the contracts audit workflow on ${t.run.date}; triaged ${t.triagedAt}. ` +
            `${t.run.total} findings. High and Medium are judged one by one below; Low, Informational and Optimization by ` +
            `detector. The audit record ([${t.run.record}.md](${t.run.record}.md)) shows the raw counts of every later run ` +
            `next to these verdicts, and lists as open any finding this file does not know.`
    );
    L.push("");
    L.push("| Severity | Raw | False positive | Accepted | Fixed | Open |");
    L.push("|---|---|---|---|---|---|");
    for (const impact of IMPACTS) {
        const v = byImpact[impact];
        if (v) {
            const raw = VERDICTS.reduce((n, k) => n + v[k], 0);
            L.push(`| ${impact} | ${raw} | ${v["false-positive"]} | ${v.accepted} | ${v.fixed} | ${v.open} |`);
        } else {
            const dets = lower.filter(([, d]) => d.impact === impact);
            if (!dets.length) continue;
            const sum = (verdict) => dets.filter(([, d]) => d.verdict === verdict).reduce((n, [, d]) => n + d.count, 0);
            const raw = dets.reduce((n, [, d]) => n + d.count, 0);
            L.push(`| ${impact} (by detector) | ${raw} | ${sum("false-positive")} | ${sum("accepted")} | ${sum("fixed")} | |`);
        }
    }
    L.push("");
    L.push("Verdicts:");
    L.push("");
    for (const v of VERDICTS) L.push(`- **${v}**: ${t.verdicts[v]}`);
    L.push("");
    L.push(`Ids: ${t.ids}`);
    L.push("");
    const perFinding = Object.entries(t.detectors ?? {}).filter(([, d]) => d.triage === "each");
    for (const impact of ["High", "Medium"]) {
        const dets = perFinding.filter(([, d]) => d.impact === impact);
        if (!dets.length) continue;
        L.push(`## ${impact}`);
        L.push("");
        for (const [name, det] of dets) {
            const rows = findings.filter(([, f]) => f.detector === name);
            L.push(`### ${name} (${rows.length})`);
            L.push("");
            L.push(`[Detector documentation](https://github.com/crytic/slither/wiki/Detector-Documentation#${det.anchor ?? name}).`);
            L.push("");
            L.push(det.summary);
            L.push("");
            L.push("| Id | Where | Verdict | Reason |");
            L.push("|---|---|---|---|");
            for (const [id, f] of rows) {
                L.push(`| \`${id}\` | \`${f.location}\` | ${f.verdict} | ${f.reason} |`);
            }
            L.push("");
        }
    }
    L.push("## Low, Informational and Optimization: by detector");
    L.push("");
    L.push(
        `${lowerCount} findings in ${lower.length} detectors, read through and summarised per detector; none is judged one by one. A later run's finding of a detector listed here counts as covered by this table; one of a detector not listed shows as open in the record.`
    );
    L.push("");
    L.push("| Detector | Severity | Count | Verdict | Note |");
    L.push("|---|---|---|---|---|");
    for (const [name, d] of lower) {
        L.push(`| \`${name}\` | ${d.impact} | ${d.count} | ${d.verdict} | ${d.summary} |`);
    }
    L.push("");
    if (openCount) {
        L.push(`${openCount} finding(s) above are open: judged by nobody yet.`);
        L.push("");
    }
    return L.join("\n");
}

/*////// CLI //////*/

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
    const [cmd, a, b] = process.argv.slice(2);
    const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
    if (cmd === "ids") {
        for (const d of readJson(a).results.detectors) console.log(`${findingId(d)}\t${d.impact}\t${where(d).location}`);
    } else if (cmd === "open" || cmd === "add-open") {
        const triagePath = b ?? DEFAULT_TRIAGE;
        const triage = existsSync(triagePath) ? readJson(triagePath) : {findings: {}, detectors: {}};
        const run = compareRun(readJson(a), triage);
        for (const f of run.open.findings) console.log(`${f.id}\t${f.impact}\t${f.location}`);
        if (run.stale.count) console.error(`${run.stale.count} id(s) in the triage did not appear in this run`);
        if (cmd === "add-open") {
            const detectors = Object.fromEntries(readJson(a).results.detectors.map((d) => [findingId(d), d]));
            triage.findings ??= {};
            for (const f of run.open.findings) {
                if (triage.findings[f.id]) continue;
                const d = detectors[f.id];
                const {contract, member, location} = where(d);
                triage.findings[f.id] = {
                    detector: d.check,
                    impact: d.impact,
                    confidence: d.confidence,
                    contract,
                    member,
                    location,
                    verdict: "open",
                    reason: "",
                };
            }
            writeFileSync(triagePath, JSON.stringify(triage, null, 2) + "\n");
            console.error(`${run.open.count} open finding(s) written to ${triagePath}`);
        }
        process.exitCode = run.open.count ? 1 : 0;
    } else if (cmd === "render") {
        const triagePath = a ?? DEFAULT_TRIAGE;
        const out = b ?? triagePath.replace(/\.json$/, ".md");
        writeFileSync(out, renderTriage(readJson(triagePath)) + "\n");
        console.log(out);
    } else {
        console.error("usage: slither-triage.mjs ids <slither.json> | open <slither.json> [triage.json] | add-open <slither.json> [triage.json] | render [triage.json] [out.md]");
        process.exitCode = 2;
    }
}

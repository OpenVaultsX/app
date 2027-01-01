// What creating a vault costs in gas, by kind, fitted to the simulator's samples (contracts/test/gas/CreateGas.t.sol
// writes contracts/gas/creation.json): least squares over the lists without a referral code for the vault and each
// market kind, the code's cost as the largest residual of the lists with one (the first creation with a code also
// writes the leader's referral binding), then the vault raised so the model sits over every sample.
import fs from 'node:fs';
import path from 'node:path';

import { contracts } from './compiler.mjs';

const KINDS = ['perps', 'spots', 'hip3', 'dexes'];

/** Solves A x = b for square A by Gaussian elimination with partial pivoting. */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function creationGas() {
  const file = path.join(contracts, 'gas/creation.json');
  if (!fs.existsSync(file)) {
    throw new Error(`${file} missing: run WRITE_GENERATED=true forge test --match-path test/gas/CreateGas.t.sol`);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const samples = data.sampleGas.map((gas, i) => ({
    perps: data.samplePerps[i],
    spots: data.sampleSpots[i],
    hip3: data.sampleHip3[i],
    dexes: data.sampleHip3[i] ? data.sampleDexes[i] : 0,
    referral: data.sampleReferral[i],
    gas,
  }));
  const plain = samples.filter((s) => !s.referral);
  const rows = plain.map((s) => [1, ...KINDS.map((k) => s[k])]);
  const normal = rows[0].map((_, i) => rows[0].map((_, j) => rows.reduce((sum, r) => sum + r[i] * r[j], 0)));
  const rhs = rows[0].map((_, i) => rows.reduce((sum, r, k) => sum + r[i] * plain[k].gas, 0));
  const [vault0, perp, spot, hip3, dex] = solve(normal, rhs).map((v) => Math.ceil(v));
  const without = (s) => vault0 + perp * s.perps + spot * s.spots + hip3 * s.hip3 + dex * s.dexes;
  const referral = Math.max(0, ...samples.filter((s) => s.referral).map((s) => s.gas - without(s)));
  const vault = vault0 + Math.max(0, ...samples.map((s) => s.gas - without(s) - (s.referral ? referral : 0)));
  return { vault, perp, spot, hip3, dex, referral, samples };
}

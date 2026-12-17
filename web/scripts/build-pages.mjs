// Builds the site as static files for GitHub Pages (out/): no server, so no middleware (proxy.ts is set aside for the
// build), every URL carries its locale, and the pages live under the repository's name. The 404 page sends
// /vault/<address> and /hyperliquid/<address> to the page prebuilt for them (components/RouteAddress).
//
//   NEXT_PUBLIC_BASE_PATH=/app NEXT_PUBLIC_NETWORK=local NEXT_PUBLIC_LOCAL_RPC_URL=https://openvaults.io/rpc \
//     node scripts/build-pages.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(web, 'out');
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? '/app';
const env = {
  ...process.env,
  STATIC_EXPORT: '1',
  NEXT_PUBLIC_STATIC_EXPORT: '1',
  NEXT_PUBLIC_BASE_PATH: base,
  NEXT_PUBLIC_NETWORK: process.env.NEXT_PUBLIC_NETWORK ?? 'local',
  NEXT_PUBLIC_LOCAL_RPC_URL: process.env.NEXT_PUBLIC_LOCAL_RPC_URL ?? 'https://openvaults.io/rpc',
};

const proxy = path.join(web, 'proxy.ts');
const proxyAside = path.join(web, 'proxy.ts.static-export');
fs.renameSync(proxy, proxyAside);
let status;
try {
  status = spawnSync('npx', ['next', 'build'], { cwd: web, env, stdio: 'inherit' }).status;
} finally {
  fs.renameSync(proxyAside, proxy);
}
if (status !== 0) process.exit(status ?? 1);

// Unknown paths: an address page goes to its prebuilt page with the address as ?a=, a path without the locale gets it.
const redirect = `<script>(function(){var b=${JSON.stringify(base)},p=location.pathname.slice(b.length),
m=p.match(/^\\/(?:en\\/)?(vault|hyperliquid)\\/(0x[0-9a-fA-F]{40})(\\/trade)?\\/?$/);
if(m){location.replace(b+'/en/'+m[1]+'/_/'+(m[3]?'trade/':'')+'?a='+m[2]+location.hash);return}
if(p!=='/'&&!/^\\/en(\\/|$)/.test(p))location.replace(b+'/en'+p+location.search+location.hash)})()</script>`;
const notFound = path.join(out, '404.html');
fs.writeFileSync(notFound, fs.readFileSync(notFound, 'utf8').replace('<head>', `<head>${redirect.replace(/\n/g, '')}`));

// The root has no page of its own: it opens the default locale.
fs.writeFileSync(
  path.join(out, 'index.html'),
  `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${base}/en/"><title>OpenVaults</title><a href="${base}/en/">OpenVaults</a>`,
);
// Serve folders starting with _ (Next's _next) as they are.
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`static site in out/ for ${base}`);

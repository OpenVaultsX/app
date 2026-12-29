// Builds the site as static files for GitHub Pages (out/): no server, so no middleware and no pictures drawn per vault
// (proxy.ts and that route are set aside for the build), every URL carries its locale, and the pages live under the
// repository's name. The 404 page sends /vault/<address>(/trade|/welcome|/studio|/created) and /hyperliquid/<address> to the page
// prebuilt for them (components/RouteAddress).
//
//   NEXT_PUBLIC_BASE_PATH=/app NEXT_PUBLIC_NETWORK=local NEXT_PUBLIC_LOCAL_RPC_URL=<chain's JSON-RPC> \
//     node scripts/build-pages.mjs
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentSecurityPolicy, cspOptionsFromEnv } from '../lib/security/csp.ts';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(web, 'out');
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? '/app';
const env = {
  ...process.env,
  STATIC_EXPORT: '1',
  NEXT_PUBLIC_STATIC_EXPORT: '1',
  NEXT_PUBLIC_BASE_PATH: base,
  NEXT_PUBLIC_NETWORK: process.env.NEXT_PUBLIC_NETWORK ?? 'local',
};

const serverOnly = ['proxy.ts', 'app/og/[file]/route.ts'].map((file) => path.join(web, file));
const aside = (file) => `${file}.static-export`;
for (const file of serverOnly) fs.renameSync(file, aside(file));
let status;
try {
  status = spawnSync('npx', ['next', 'build'], { cwd: web, env, stdio: 'inherit' }).status;
} finally {
  for (const file of serverOnly) fs.renameSync(aside(file), file);
}
if (status !== 0) process.exit(status ?? 1);

// Unknown paths: an address page goes to its prebuilt page with the address as ?a=, a path without the locale gets it.
const redirect = `<script>(function(){var b=${JSON.stringify(base)},p=location.pathname.slice(b.length),
m=p.match(/^\\/(?:en\\/)?(vault|hyperliquid)\\/(0x[0-9a-fA-F]{40})(?:\\/(trade|welcome|studio|created))?\\/?$/);
if(m){location.replace(b+'/en/'+m[1]+'/_/'+(m[3]?m[3]+'/':'')+'?a='+m[2]+location.search.replace(/^\\?/,'&')+location.hash);return}
if(p!=='/'&&!/^\\/en(\\/|$)/.test(p))location.replace(b+'/en'+p+location.search+location.hash)})()</script>`;
const notFound = path.join(out, '404.html');
fs.writeFileSync(notFound, fs.readFileSync(notFound, 'utf8').replace('<head>', `<head>${redirect.replace(/\n/g, '')}`));

// Content-Security-Policy as a <meta> (GitHub Pages sets no response headers): the shared policy (lib/security/csp.ts)
// with the sha256 of every inline script of the page in place of a nonce, so an injected script does not run. A <meta>
// cannot carry frame-ancestors; nothing stops framing on Pages. The 404 page's redirect script above is hashed too.
const policyOptions = { ...cspOptionsFromEnv(env), meta: true };
const htmlFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? htmlFiles(full) : entry.name.endsWith('.html') ? [full] : [];
  });
const inlineScriptHashes = (html) =>
  [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .filter((match) => match[1].length > 0)
    .map((match) => `sha256-${createHash('sha256').update(match[1], 'utf8').digest('base64')}`);
const withPolicy = (html) => {
  const policy = contentSecurityPolicy({ ...policyOptions, scriptHashes: [...new Set(inlineScriptHashes(html))] });
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/g, '&quot;')}">`;
  return html.replace('<head>', `<head>${meta}`);
};
let withMeta = 0;
for (const file of htmlFiles(out)) {
  const html = fs.readFileSync(file, 'utf8');
  if (!html.includes('<head>')) continue;
  fs.writeFileSync(file, withPolicy(html));
  withMeta++;
}
if (withMeta === 0) throw new Error('no page received a Content-Security-Policy <meta>');

// The root has no page of its own: it opens the default locale.
fs.writeFileSync(
  path.join(out, 'index.html'),
  `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${base}/en/"><title>OpenVaults</title><a href="${base}/en/">OpenVaults</a>`,
);
// Serve folders starting with _ (Next's _next) as they are.
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`static site in out/ for ${base}: ${withMeta} pages with a Content-Security-Policy <meta>`);

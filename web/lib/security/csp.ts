/**
 * The site's Content-Security-Policy and the other security headers (docs/security/AGENT_KEY_REVIEW.md F2). One
 * source for three deliveries: the server build (next.config.ts `headers()` for the fixed headers, proxy.ts for the
 * per-request policy with a nonce), the static export (scripts/build-pages.mjs writes a `<meta http-equiv>` with the
 * hashes of each page's inline scripts) and the tests.
 *
 * Every host the app talks to is listed here. A new fetch, WebSocket or RPC host needs a line here, or the browser
 * blocks it. No imports: Node runs this file as it is (scripts/build-pages.mjs, next.config.ts).
 */

export type CspNetwork = 'mainnet' | 'testnet' | 'local';

export type CspOptions = {
  network: CspNetwork;
  /** NEXT_PUBLIC_INDEXER_URL; empty when the indexer is off. */
  indexerUrl?: string;
  /** NEXT_PUBLIC_LOCAL_RPC_URL (network local): the devnet's JSON-RPC, on the hosted demo the site's own /rpc. */
  localRpcUrl?: string;
  /** The request's nonce (server build): Next puts it on its inline scripts. */
  nonce?: string;
  /** `sha256-…` of a static page's inline scripts (static export, where no nonce exists). */
  scriptHashes?: readonly string[];
  /** A `<meta http-equiv>` policy: browsers ignore frame-ancestors there, so it is left out. */
  meta?: boolean;
  /** `next dev`: its runtime evaluates code, which a production bundle never does. */
  dev?: boolean;
};

/** Hyperliquid API hosts (@nktkas/hyperliquid HttpTransport/WebSocketTransport defaults). The devnet reads mainnet. */
const HYPERLIQUID_API: Record<'mainnet' | 'testnet', string> = {
  mainnet: 'api.hyperliquid.xyz',
  testnet: 'api.hyperliquid-testnet.xyz',
};

/** HyperEVM JSON-RPC origins, as lib/config/network.ts defines the chains (csp.test.ts keeps them equal). */
export const HYPEREVM_RPC: Record<'mainnet' | 'testnet', string> = {
  mainnet: 'https://rpc.hyperliquid.xyz',
  testnet: 'https://rpc.hyperliquid-testnet.xyz',
};

/** Hyperliquid's public vault stats file (lib/hooks/useHyperliquidVaults.ts). */
export const STATS_ORIGIN = 'https://stats-data.hyperliquid.xyz';

const DEFAULT_LOCAL_RPC = 'http://127.0.0.1:8545';

export function networkOf(value: string | undefined): CspNetwork {
  return value === 'testnet' || value === 'local' ? value : 'mainnet';
}

/** `scheme://host[:port]` of a URL, or null when it is not absolute. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return /^(https?|wss?):$/.test(parsed.protocol) ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Where fetch, XHR, WebSocket and EventSource may go. */
export function connectSources(options: CspOptions): string[] {
  const sources = new Set<string>(["'self'"]);
  const api = HYPERLIQUID_API[options.network === 'testnet' ? 'testnet' : 'mainnet'];
  sources.add(`https://${api}`);
  sources.add(`wss://${api}`);
  if (options.network === 'local') {
    const rpc = originOf(options.localRpcUrl) ?? DEFAULT_LOCAL_RPC;
    sources.add(rpc);
  } else {
    sources.add(HYPEREVM_RPC[options.network]);
  }
  sources.add(STATS_ORIGIN);
  const indexer = originOf(options.indexerUrl);
  if (indexer) {
    sources.add(indexer);
    // lib/indexer/client.ts opens its WebSocket on the same origin with the scheme switched.
    sources.add(indexer.replace(/^http/, 'ws'));
  }
  return [...sources];
}

/** The policy as one header (or meta) value. */
export function contentSecurityPolicy(options: CspOptions): string {
  const script = ["'self'"];
  if (options.nonce) script.push(`'nonce-${options.nonce}'`);
  for (const hash of options.scriptHashes ?? []) script.push(`'${hash}'`);
  if (options.dev) script.push("'unsafe-eval'");
  const directives: (string | false)[][] = [
    ['default-src', "'self'"],
    ['script-src', ...script],
    // Server-rendered style attributes (React `style={}`) and next/font's style elements are inline styles.
    ['style-src', "'self'", "'unsafe-inline'"],
    // Leaders choose their avatar's host (https:// or an IPFS gateway); wallet icons arrive as data: URIs (EIP-6963);
    // the pictures of markets come from Hyperliquid's app (lib/hyperliquid/coinIcon.ts).
    ['img-src', "'self'", 'data:', 'https:'],
    ['font-src', "'self'"],
    ['connect-src', ...connectSources(options)],
    // The vault art's worker pool (lib/art/inkSheets.ts) is a bundled chunk on this origin.
    ['worker-src', "'self'"],
    ['frame-src', "'none'"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
    [!options.meta && 'frame-ancestors', "'none'"],
  ];
  return directives
    .filter((directive) => directive[0])
    .map((directive) => directive.join(' '))
    .join('; ');
}

export type Header = { key: string; value: string };

/**
 * The fixed headers of every response (next.config.ts). Strict-Transport-Security is set by nginx, which terminates
 * TLS (deploy/nginx/site.https.conf.template): `next start` itself answers over plain HTTP behind it.
 */
export function securityHeaders(): Header[] {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
    // Search engines are kept out of every page (robots.txt and the pages' robots meta say the same).
    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
  ];
}

/** The policy's options from the build's environment (NEXT_PUBLIC_* are fixed at build time). */
export function cspOptionsFromEnv(env: Record<string, string | undefined>): CspOptions {
  return {
    network: networkOf(env.NEXT_PUBLIC_NETWORK),
    indexerUrl: env.NEXT_PUBLIC_INDEXER_URL,
    localRpcUrl: env.NEXT_PUBLIC_LOCAL_RPC_URL,
    dev: env.NODE_ENV === 'development',
  };
}

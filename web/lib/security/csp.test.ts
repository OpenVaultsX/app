import { describe, expect, it } from 'vitest';

import { hyperEvmMainnet, hyperEvmTestnet } from '@/lib/config/network';

import {
  HYPEREVM_RPC,
  STATS_ORIGIN,
  connectSources,
  contentSecurityPolicy,
  cspOptionsFromEnv,
  originOf,
  securityHeaders,
} from './csp';

const directive = (policy: string, name: string) =>
  policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `))
    ?.slice(name.length + 1)
    .split(' ') ?? [];

describe('contentSecurityPolicy', () => {
  it('lists the RPC origins lib/config/network.ts uses', () => {
    expect(new URL(hyperEvmMainnet.rpcUrls.default.http[0]).origin).toBe(HYPEREVM_RPC.mainnet);
    expect(new URL(hyperEvmTestnet.rpcUrls.default.http[0]).origin).toBe(HYPEREVM_RPC.testnet);
  });

  it('allows exactly the hosts the mainnet build talks to', () => {
    expect(connectSources({ network: 'mainnet' })).toEqual([
      "'self'",
      'https://api.hyperliquid.xyz',
      'wss://api.hyperliquid.xyz',
      'https://rpc.hyperliquid.xyz',
      STATS_ORIGIN,
    ]);
  });

  it('switches the API and RPC hosts on testnet', () => {
    const sources = connectSources({ network: 'testnet' });
    expect(sources).toContain('https://api.hyperliquid-testnet.xyz');
    expect(sources).toContain('wss://api.hyperliquid-testnet.xyz');
    expect(sources).toContain('https://rpc.hyperliquid-testnet.xyz');
    expect(sources).not.toContain('https://api.hyperliquid.xyz');
  });

  it("reads the devnet's RPC from the environment, with mainnet market data", () => {
    expect(connectSources({ network: 'local', localRpcUrl: 'https://demo.example.org/rpc' })).toContain(
      'https://demo.example.org',
    );
    expect(connectSources({ network: 'local' })).toContain('http://127.0.0.1:8545');
    expect(connectSources({ network: 'local' })).toContain('https://api.hyperliquid.xyz');
    expect(connectSources({ network: 'local' })).not.toContain('https://rpc.hyperliquid.xyz');
  });

  it('adds the indexer origin for fetch and its WebSocket', () => {
    const sources = connectSources({ network: 'mainnet', indexerUrl: 'https://indexer.openvaults.io/' });
    expect(sources).toContain('https://indexer.openvaults.io');
    expect(sources).toContain('wss://indexer.openvaults.io');
    expect(connectSources({ network: 'mainnet', indexerUrl: '' })).toHaveLength(5);
    expect(connectSources({ network: 'mainnet', indexerUrl: '/indexer' })).toHaveLength(5);
  });

  it('never allows inline scripts: nonce or hashes only, no eval in production', () => {
    const header = contentSecurityPolicy({ network: 'mainnet', nonce: 'abc123' });
    expect(directive(header, 'script-src')).toEqual(["'self'", "'nonce-abc123'"]);
    expect(directive(header, 'script-src')).not.toContain("'unsafe-inline'");
    expect(directive(header, 'script-src')).not.toContain("'unsafe-eval'");
    const meta = contentSecurityPolicy({ network: 'mainnet', scriptHashes: ['sha256-AAA='], meta: true });
    expect(directive(meta, 'script-src')).toEqual(["'self'", "'sha256-AAA='"]);
    expect(directive(contentSecurityPolicy({ network: 'mainnet', dev: true }), 'script-src')).toContain(
      "'unsafe-eval'",
    );
  });

  it('closes framing, plugins, base and forms in the header; meta leaves frame-ancestors out', () => {
    const header = contentSecurityPolicy({ network: 'mainnet' });
    expect(directive(header, 'frame-ancestors')).toEqual(["'none'"]);
    expect(directive(header, 'object-src')).toEqual(["'none'"]);
    expect(directive(header, 'base-uri')).toEqual(["'self'"]);
    expect(directive(header, 'form-action')).toEqual(["'self'"]);
    expect(directive(header, 'frame-src')).toEqual(["'none'"]);
    expect(directive(header, 'img-src')).toEqual(["'self'", 'data:', 'https:']);
    expect(header).toContain('default-src');
    expect(contentSecurityPolicy({ network: 'mainnet', meta: true })).not.toContain('frame-ancestors');
  });

  it('reads its options from the build environment', () => {
    expect(
      cspOptionsFromEnv({
        NEXT_PUBLIC_NETWORK: 'testnet',
        NEXT_PUBLIC_INDEXER_URL: 'https://i.example',
        NODE_ENV: 'production',
      }),
    ).toEqual({ network: 'testnet', indexerUrl: 'https://i.example', localRpcUrl: undefined, dev: false });
    expect(cspOptionsFromEnv({}).network).toBe('mainnet');
  });

  it('takes origins only from absolute http(s)/ws(s) URLs', () => {
    expect(originOf('https://a.b/c?d')).toBe('https://a.b');
    expect(originOf('http://127.0.0.1:8545')).toBe('http://127.0.0.1:8545');
    expect(originOf('/indexer')).toBeNull();
    expect(originOf('javascript:alert(1)')).toBeNull();
    expect(originOf(undefined)).toBeNull();
  });
});

describe('securityHeaders', () => {
  it('sets nosniff, a strict referrer policy, no framing and a minimal Permissions-Policy', () => {
    const headers = Object.fromEntries(securityHeaders().map((header) => [header.key, header.value]));
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Permissions-Policy']).toContain('camera=()');
    expect(headers['Permissions-Policy']).toContain('microphone=()');
  });
});

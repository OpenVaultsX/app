import { describe, expect, it } from 'vitest';

import { IndexerClient } from './client';

describe('the default fetch', () => {
  it('calls the global fetch unbound, as browsers require (a method call throws "Illegal invocation")', async () => {
    const real = globalThis.fetch;
    // A stand-in that behaves like the browser's: it refuses any `this` other than the global object or none.
    globalThis.fetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(new Response(JSON.stringify({ data: { ok: true }, asOf: { ms: 1, iso: '' } })));
    } as typeof fetch;
    try {
      const client = new IndexerClient({ baseUrl: 'http://i' });
      await expect(client.info({ type: 'health' } as never)).resolves.toBeTruthy();
    } finally {
      globalThis.fetch = real;
    }
  });
});

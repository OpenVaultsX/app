import { HttpTransport, InfoClient, SubscriptionClient, WebSocketTransport } from '@nktkas/hyperliquid';

import { isTestnet } from '@/lib/config/network';

let info: InfoClient | undefined;
let subscriptions: SubscriptionClient | undefined;

/** Shared read client for the Hyperliquid info API. */
export function getInfoClient(): InfoClient {
  info ??= new InfoClient({ transport: new HttpTransport({ isTestnet }) });
  return info;
}

/** Shared WebSocket client. Created lazily in the browser only. */
export function getSubscriptionClient(): SubscriptionClient {
  subscriptions ??= new SubscriptionClient({ transport: new WebSocketTransport({ isTestnet }) });
  return subscriptions;
}

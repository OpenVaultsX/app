/**
 * Computes settled ink sheets (inkArt.ts) off the page's main thread, for inkSheets.ts. The sheet's arrays are moved,
 * not copied, back to the page.
 */
import { inkSheet } from './inkArt';

type Request = { id: number; address: string; monthReturn: number | null };

// Typed by hand: the project's types are the DOM's, and the webworker lib would clash with them.
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (message: unknown, transfer: Transferable[]) => void;
};

scope.onmessage = (event) => {
  const { id, address, monthReturn } = event.data;
  const sheet = inkSheet(address, monthReturn);
  const buffers = [...sheet.base, ...sheet.weights.flat()].map((array) => array.buffer as ArrayBuffer);
  scope.postMessage({ id, sheet }, buffers);
};

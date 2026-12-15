/**
 * Settled ink sheets for the page, computed by a few workers (inkSheet.worker.ts) so a list of cards never marbles on
 * the main thread, and kept for the visit so a card that comes back into view is drawn at once. Where workers cannot
 * run, the sheet is computed here, one per task.
 */
import { inkSheet, type FlowSheet } from './inkArt';

const KEEP = 300;
const ready = new Map<string, FlowSheet>();
const pending = new Map<string, Promise<FlowSheet>>();

type Job = { address: string; monthReturn: number | null; resolve: (sheet: FlowSheet) => void };
const jobs = new Map<number, Job>();
let workers: Worker[] | null = null;
let noWorkers = false;
let nextId = 0;
let turn = 0;

const keyOf = (address: string, monthReturn: number | null) => `${address.toLowerCase()}:${monthReturn}`;

/** The sheet when it is already computed. */
export function settledSheet(address: string, monthReturn: number | null): FlowSheet | undefined {
  return ready.get(keyOf(address, monthReturn));
}

/** The sheet, computed once per vault and return however many cards ask for it. */
export function requestSheet(address: string, monthReturn: number | null): Promise<FlowSheet> {
  const key = keyOf(address, monthReturn);
  const done = ready.get(key);
  if (done) return Promise.resolve(done);
  let promise = pending.get(key);
  if (!promise) {
    promise = compute(address, monthReturn).then((sheet) => {
      pending.delete(key);
      ready.set(key, sheet);
      if (ready.size > KEEP) ready.delete(ready.keys().next().value as string);
      return sheet;
    });
    pending.set(key, promise);
  }
  return promise;
}

function compute(address: string, monthReturn: number | null): Promise<FlowSheet> {
  const pool = workerPool();
  if (!pool) return computeHere(address, monthReturn);
  return new Promise((resolve) => {
    const id = nextId++;
    jobs.set(id, { address, monthReturn, resolve });
    pool[turn++ % pool.length].postMessage({ id, address, monthReturn });
  });
}

/** One sheet per task, so a list of them never holds the page for long at a stretch. */
function computeHere(address: string, monthReturn: number | null): Promise<FlowSheet> {
  return new Promise((resolve) => setTimeout(() => resolve(inkSheet(address, monthReturn)), 0));
}

function workerPool(): Worker[] | null {
  if (noWorkers || typeof Worker === 'undefined') return null;
  if (workers) return workers;
  try {
    const size = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    workers = Array.from({ length: size }, () => {
      // A classic worker: the bundler's worker entry loads its chunks with importScripts, which module workers lack.
      const worker = new Worker(new URL('./inkSheet.worker.ts', import.meta.url));
      worker.onmessage = (event: MessageEvent<{ id: number; sheet: FlowSheet }>) => {
        const job = jobs.get(event.data.id);
        if (!job) return;
        jobs.delete(event.data.id);
        job.resolve(event.data.sheet);
      };
      worker.onerror = giveUpWorkers;
      return worker;
    });
    return workers;
  } catch {
    giveUpWorkers();
    return null;
  }
}

/** A worker that fails to load or run: every sheet from now on, and those it owed, is computed here. */
function giveUpWorkers() {
  noWorkers = true;
  workers?.forEach((worker) => worker.terminate());
  workers = null;
  const owed = [...jobs.values()];
  jobs.clear();
  owed.forEach((job) => void computeHere(job.address, job.monthReturn).then(job.resolve));
}

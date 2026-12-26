// Starts a Web Worker, and knows whether it ever began.
//
// A worker's script comes over the network. While it is on its way, or if it never arrives, the page only showed
// a bar that kept moving, with no word and no way out (browser tests, Dec 2026). So the worker says "ready" once it
// listens. Only then does it get the job: nothing is sent before anyone listens, and the job is still here to be given
// to a new worker. After LATE_MS without that word the page says so and offers "Try again" (WorkerLate.tsx). Nothing
// is stopped by itself: on a slow connection the script may still come, and a big file may take its time once started.
import { workerFailure } from "./chunk-reload";

export const LATE_MS = 10_000;
export const READY = "ready";

const late = new Set<() => void>();
const watchers = new Set<() => void>();
const tell = () => watchers.forEach((w) => w());

/** How many jobs wait for a worker that hasn't started in time. */
export const lateWorkers = () => late.size;
export const watchLateWorkers = (w: () => void) => { watchers.add(w); return () => { watchers.delete(w); }; };
/** Start each of them again, in a new worker. */
export const startAgain = () => [...late].forEach((again) => again());

type Opened = { send(msg: unknown, transfer?: Transferable[]): void; end(): void };

/** A worker that is told nothing before it listens. What it was sent until then goes to the new one on "Try again". */
export function openWorker(make: () => Worker, onMessage: (data: unknown) => void, onError: (e: { message?: string }) => void): Opened {
  let current: Worker, stop = () => {}, waiting: [unknown, Transferable[]][] | null = [];
  const begin = () => {
    const w = current = make();
    const timer = setTimeout(() => { late.add(again); tell(); }, LATE_MS);
    const started = () => { clearTimeout(timer); if (late.delete(again)) tell(); };
    stop = () => { started(); w.onmessage = w.onerror = null; w.terminate(); };
    w.onmessage = (e: MessageEvent) => {
      if (w !== current) return; // given up for a new one
      if (e.data !== READY) return onMessage(e.data);
      started();
      const jobs = waiting ?? [];
      waiting = null;
      for (const [msg, transfer] of jobs) w.postMessage(msg, transfer);
    };
    w.onerror = (e) => { if (w !== current) return; started(); onError(e); };
  };
  const again = () => { stop(); begin(); };
  begin();
  return {
    send: (msg, transfer = []) => { if (waiting) waiting.push([msg, transfer]); else current.postMessage(msg, transfer); },
    end: () => stop(),
  };
}

/** One job, one answer, and the worker is over. `transfer` is handed over, not copied. */
export function runInWorker<R>(make: () => Worker, job: unknown, transfer: Transferable[]): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    const w = openWorker(make, (d) => { w.end(); resolve(d as R); }, (e) => { w.end(); reject(workerFailure(e)); });
    w.send(job, transfer);
  });
}

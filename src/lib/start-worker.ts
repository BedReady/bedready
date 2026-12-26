// Runs one job in a fresh Web Worker, and knows whether that worker ever started.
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

/** The worker's one answer. `transfer` is handed over, not copied, once the worker is ready. */
export function runInWorker<R>(make: () => Worker, job: unknown, transfer: Transferable[]): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    let stop = () => {}, current: Worker;
    const begin = () => {
      const w = current = make();
      const timer = setTimeout(() => { late.add(again); tell(); }, LATE_MS);
      const started = () => { clearTimeout(timer); if (late.delete(again)) tell(); };
      stop = () => { started(); w.onmessage = w.onerror = null; w.terminate(); };
      w.onmessage = (e: MessageEvent) => {
        if (w !== current) return; // given up for a new one
        if (e.data === READY) { started(); w.postMessage(job, transfer); return; }
        stop();
        resolve(e.data as R);
      };
      w.onerror = (e) => { if (w !== current) return; stop(); reject(workerFailure(e)); };
    };
    const again = () => { stop(); begin(); };
    begin();
  });
}

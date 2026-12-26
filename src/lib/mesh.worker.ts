// Web Worker: parses a .3mf into preview mesh data off the main thread, so big models never freeze
// the UI. Receives the file bytes (transferred in), returns typed arrays (transferred out).
import { READY } from "./start-worker";
import { readPreview } from "./mesh-prepare";

self.onmessage = (e: MessageEvent<{ buf: ArrayBuffer; maxFaces?: number }>) => {
  try {
    const m = readPreview(new Uint8Array(e.data.buf), e.data.maxFaces);
    // Transfer the array buffers (zero-copy). positions, faceState and normals are distinct allocations;
    // the parts are views into them and travel along.
    (self as unknown as Worker).postMessage(m, [m.positions, m.faceState, m.normals].flatMap((a) => (a ? [a.buffer] : [])));
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
(self as unknown as Worker).postMessage(READY); // listening: the job may come

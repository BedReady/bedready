// Client-side entry to the mesh extractor. Kept separate from paint.ts so the worker (which imports
// mesh-prepare.ts) and this module (which references the worker) form a clean DAG — no circular chunk dep.
import { readPreview, type PreparedMesh } from "./mesh-prepare";
import { runInWorker } from "./start-worker";

/** Parse a .3mf File off the main thread via a Web Worker (falls back to sync where Worker is absent,
 *  e.g. SSR/tests). The big-model parse never blocks the UI. */
export async function extractMeshAsync(file: File, maxFaces?: number): Promise<PreparedMesh> {
  const buf = await file.arrayBuffer();
  if (typeof Worker === "undefined") return readPreview(new Uint8Array(buf), maxFaces);
  const d = await runInWorker<PreparedMesh & { error?: string }>(() => new Worker(new URL("./mesh.worker.ts", import.meta.url)), { buf, maxFaces }, [buf]);
  if (d?.error) throw new Error(d.error);
  return d;
}

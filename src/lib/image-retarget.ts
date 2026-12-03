// The last step of every image tool: a finished U1 file → the chosen printer's file, by the
// converter's own retarget (see image-targets.ts). The U1 file itself is returned untouched.

import { cleanThreeMFAsync } from "./convert-client";
import { U1, type Machine } from "./targets";

export async function forTarget(u1Bytes: Uint8Array | Blob, base: string, target: Machine): Promise<Blob> {
  const blob = u1Bytes instanceof Blob ? u1Bytes : new Blob([u1Bytes as BlobPart], { type: "model/3mf" });
  if (target.id === U1.id) return blob;
  const res = await cleanThreeMFAsync(new File([blob], `${base}.3mf`, { type: "model/3mf" }), target.id as Parameters<typeof cleanThreeMFAsync>[1]);
  return res.blob;
}

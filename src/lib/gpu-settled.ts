// Waits until the browser has worked off what it was given to draw, without holding up the page.
//
// WebGL answers a question ("did this program build?") only after everything queued before it. three.js asks such
// questions at the first picture. Without a graphics card the queue then holds the studio lighting, and the page
// stood still for a second or more (Dec 2026). So the page asks "finished?" now and then instead, and draws after that.
type Gl = Pick<WebGL2RenderingContext, "fenceSync" | "flush" | "getSyncParameter" | "deleteSync" | "isContextLost" | "SYNC_GPU_COMMANDS_COMPLETE" | "SYNC_STATUS" | "SIGNALED">;

/** The longest it holds the picture back. After that it is drawn anyway, as if nobody had waited. */
export const PATIENCE_MS = 15_000;

/** `built`: are all programs built? `gone`: the picture isn't wanted any more. */
export async function gpuSettled(gl: Gl, built: () => boolean, gone: () => boolean, now = () => performance.now()): Promise<void> {
  const end = now() + PATIENCE_MS;
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) return;
  gl.flush();
  while (!gone() && !gl.isContextLost() && now() < end) {
    if (gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED && built()) break;
    await new Promise((next) => setTimeout(next, 10));
  }
  gl.deleteSync(fence);
}

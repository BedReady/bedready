// The 3D preview starts a new picture only when the ones before are finished.
//
// Without a graphics card the processor draws, and a picture can take longer than the screen's next turn. The browser
// lined them up: with a big model dozens waited before the first was seen, and the page stood still for seconds, on a
// slow computer for half a minute (Dec 2026). A turn that is left out loses nothing: the next picture is drawn from
// whatever the model, its colors and the box are by then.
import { PATIENCE_MS } from "./gpu-settled";

type Gl = Pick<WebGL2RenderingContext, "fenceSync" | "flush" | "getSyncParameter" | "deleteSync" | "isContextLost" | "SYNC_GPU_COMMANDS_COMPLETE" | "SYNC_STATUS" | "UNSIGNALED">;

/**
 * `most`: how many pictures may be unfinished at once. One where the processor draws. With a graphics card three: it says
 * "finished" a turn late now and then, and with one or two a phone-sized screen left out pictures it used to show.
 */
export function pictureQueue(gl: Gl, most: 1 | 3, now = () => performance.now()) {
  let waiting: { fence: WebGLSync; since: number }[] = []; // oldest first: they are finished in this order
  return {
    /** May the next picture start? Yes too when the graphics were lost, or no answer came in all that time. */
    free(): boolean {
      // Only a clear "not yet" holds it back: a fence from before the graphics were lost has no answer at all.
      while (waiting.length && (gl.isContextLost() || now() - waiting[0].since >= PATIENCE_MS || gl.getSyncParameter(waiting[0].fence, gl.SYNC_STATUS) !== gl.UNSIGNALED)) {
        gl.deleteSync(waiting.shift()!.fence);
      }
      return waiting.length < most;
    },
    /** A picture was just ordered. */
    ordered() {
      try {
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        if (fence) waiting.push({ fence, since: now() });
      } catch {} // nothing to wait with: every turn draws, as before
    },
    /** The preview goes away. */
    forget() {
      for (const { fence } of waiting) gl.deleteSync(fence);
      waiting = [];
    },
  };
}

/**
 * Does the processor draw, because there is no graphics acceleration? Said by the name of what draws; anything unknown
 * counts as normal graphics. (`failIfMajorPerformanceCaveat` is meant for this, but Chrome's SwiftShader passes it.)
 * The answer picks a lighter picture and goes nowhere else: it isn't stored, sent or counted.
 */
export function drawnByProcessor(gl: Pick<WebGL2RenderingContext, "getParameter" | "getExtension" | "RENDERER">): boolean {
  let name = String(gl.getParameter(gl.RENDERER) ?? "");
  if (/^WebKit WebGL$/i.test(name)) { // Chrome keeps the real name here
    const real = gl.getExtension("WEBGL_debug_renderer_info");
    if (real) name = String(gl.getParameter(real.UNMASKED_RENDERER_WEBGL) ?? "");
  }
  return /swiftshader|llvmpipe|softpipe|microsoft basic render/i.test(name);
}

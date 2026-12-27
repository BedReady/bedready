"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import PreviewWaiting from "@/components/PreviewWaiting";
import { glideStep } from "@/lib/glide";
import { gpuSettled, PATIENCE_MS } from "@/lib/gpu-settled";
import { drawnByProcessor, pictureQueue } from "@/lib/picture-queue";
import type { PreparedMesh } from "@/lib/mesh-prepare";

// Soft studio-gradient backdrop so the contact shadow + lighting read (a flat near-black hid them).
function gradientTexture(top: string, bottom: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 2, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Renders a painted mesh in its real (or remapped) colors. `colorKey` triggers recolor.
 *
 * With `compareColorForState`, the canvas splits in two: the LEFT half paints with that function (the
 * model's original colours), the RIGHT with `colorForState` (what will print). It is one scene, one
 * camera and one set of controls drawn twice per frame through two scissored viewports, so dragging
 * either half turns both identically. Two components side by side would each own a camera, and a
 * comparison that drifts out of alignment the moment you touch it is not a comparison.
 */
export default function PaintPreview({
  mesh,
  colorForState,
  colorKey,
  compareColorForState,
  labels,
  label,
}: {
  /** `normals` and `extent` come measured from the worker; without them they are worked out here. */
  mesh: Pick<PreparedMesh, "positions" | "faceState" | "normals" | "extent">;
  colorForState: (state: number) => string;
  colorKey: string;
  compareColorForState?: (state: number) => string;
  /** [left, right] captions for compare mode. */
  labels?: [string, string];
  /** What a screen reader hears for the canvas (it is an image to them: role="img"). */
  label?: string;
}) {
  const labelRef = useRef(label);
  labelRef.current = label;
  const mountRef = useRef<HTMLDivElement>(null);
  const geomRef = useRef<THREE.BufferGeometry | null>(null);
  // The original-colour buffer for compare mode, and whether it is on. Refs, because the render loop is
  // built once per mesh and must read the CURRENT choice rather than the one it was created with.
  const origAttrRef = useRef<THREE.BufferAttribute | null>(null);
  const compareRef = useRef(false);
  const compare = !!compareColorForState;
  compareRef.current = compare;
  const t = useTranslations("convert");
  const [noWebGL, setNoWebGL] = useState(false);
  const [waiting, setWaiting] = useState(true); // until the first picture is drawn, or can't be

  // build scene once per mesh
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const width = mount.clientWidth || 600;
    const height = 380;

    const scene = new THREE.Scene();
    // Warm graphite down to the PEI plate's near-black (globals.css `.plate`), not the old slate blue:
    // a blue cast behind the model tinted every filament colour judged against it.
    const bgTex = gradientTexture("#5c5851", "#161511");
    scene.background = bgTex;
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100000);
    // Some browsers have WebGL off or blocklisted (seen on Windows Chrome/Edge and Android). three throws
    // "Error creating WebGL context" here, and uncaught that takes down the whole converter page through
    // the error boundary. The preview is the only part that needs WebGL, so only the preview gives way.
    let renderer: THREE.WebGLRenderer;
    // Without graphics acceleration the processor draws. Then without the soft shadow (it draws the model a second time)
    // and without smoothed edges, which can only be chosen when the canvas is made.
    let light = false;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
      light = drawnByProcessor(renderer.getContext() as WebGL2RenderingContext);
      if (light) {
        renderer.dispose();
        renderer.forceContextLoss();
        renderer = new THREE.WebGLRenderer({ antialias: false });
      }
    } catch {
      bgTex.dispose();
      setNoWebGL(true);
      return;
    }
    setWaiting(true);
    renderer.domElement.style.visibility = "hidden"; // black until it is drawn
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // NB: no ACES tone mapping here (unlike ModelViewer) — this is the colour-checking view, so painted
    // hexes must render true. Soft shadows only.
    renderer.shadowMap.enabled = !light;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);
    // A WebGL canvas is silent to a screen reader; name it as the picture it is.
    renderer.domElement.setAttribute("role", "img");
    if (labelRef.current) renderer.domElement.setAttribute("aria-label", labelRef.current);

    // Procedural studio environment for soft, even lighting (metalness 0 → no mirror reflections, just a
    // flattering ambient that keeps hues true). Dim the fill light since the env now carries most of it.
    const pmrem = new THREE.PMREMGenerator(renderer);
    let envTex: THREE.Texture | null = null; // made below, once its programs are built
    scene.add(new THREE.HemisphereLight(0xffffff, 0x333344, 0.6));
    const key = new THREE.DirectionalLight(0xffffff, 0.9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0002;
    scene.add(key);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geom.setAttribute(
      "color",
      new THREE.BufferAttribute(new Float32Array(mesh.positions.length), 3),
    );
    if (mesh.normals) geom.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
    else geom.computeVertexNormals();
    geomRef.current = geom;
    const mappedAttr = geom.getAttribute("color") as THREE.BufferAttribute;
    origAttrRef.current = null; // made when comparing is first asked for: as big as the model itself

    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0 });
    const obj = new THREE.Mesh(geom, mat);
    obj.castShadow = true;

    // center + frame (3MF is usually Z-up)
    obj.rotation.x = -Math.PI / 2;
    scene.add(obj);
    if (mesh.extent) geom.boundingBox = new THREE.Box3(new THREE.Vector3(...mesh.extent.min), new THREE.Vector3(...mesh.extent.max));
    else geom.computeBoundingBox();
    const box = geom.boundingBox!;
    // Only used to skip what is out of view. The ball around the box is a little bigger than the tightest one, and
    // needs no walk over every corner.
    geom.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const center = box.getCenter(new THREE.Vector3());
    obj.position.set(-center.x, -center.z, center.y); // its middle to the origin: laid down, z is up and y goes back
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const dist = maxDim * 1.8;
    camera.position.set(dist, dist * 0.7, dist);
    camera.near = maxDim / 100;
    camera.far = maxDim * 100;
    camera.updateProjectionMatrix();

    // Key light + shadow frustum scaled to the model, and a shadow-only floor just beneath it.
    key.position.set(maxDim, maxDim * 1.6, maxDim * 0.6);
    const sc = key.shadow.camera;
    sc.left = -maxDim; sc.right = maxDim; sc.top = maxDim; sc.bottom = -maxDim;
    sc.near = maxDim * 0.1; sc.far = maxDim * 8;
    sc.updateProjectionMatrix();
    const worldBox = new THREE.Box3().setFromObject(obj);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(maxDim * 6, maxDim * 6), new THREE.ShadowMaterial({ opacity: 0.28 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = worldBox.min.y - maxDim * 0.002;
    ground.receiveShadow = true;
    if (!light) scene.add(ground); // it shows nothing but the shadow

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    // OrbitControls keeps every touch for itself. The box is as wide as a phone, so a finger that wanted to scroll past
    // it only turned the model (Dec 2026). Up and down belongs to the page, sideways turns, two fingers zoom.
    renderer.domElement.style.touchAction = "pan-y";
    const twoFingers = (e: TouchEvent) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); };
    renderer.domElement.addEventListener("touchstart", twoFingers, { passive: false });
    // Until the browser knows that a finger scrolls, its first steps reach the controls: held back until it goes sideways.
    let first = { x: 0, y: 0 }, turning = true;
    const touched = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      turning = !e.isPrimary; // a second finger zooms: nothing to wait for
      if (e.isPrimary) first = { x: e.clientX, y: e.clientY };
    };
    const moved = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || turning) return;
      const across = Math.abs(e.clientX - first.x);
      turning = across > 6 && across > Math.abs(e.clientY - first.y);
      if (!turning) e.stopPropagation();
    };
    mount.addEventListener("pointerdown", touched, true);
    mount.addEventListener("pointermove", moved, true);
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.8;
    controls.addEventListener("start", () => { controls.autoRotate = false; });

    let raf = 0;
    let wasCompare: boolean | null = null;
    let drawnAt = performance.now();
    let resized = false;
    const queue = pictureQueue(renderer.getContext() as WebGL2RenderingContext, light ? 1 : 3);
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const now = performance.now(), { seconds, share } = glideStep(now - drawnAt);
      drawnAt = now;
      controls.dampingFactor = share;
      controls.update(seconds);
      // Turning goes on, the picture follows as soon as the ones before are finished (picture-queue.ts).
      if (!queue.free()) return;
      draw();
      queue.ordered();
    };
    const draw = () => {
      const w = mount.clientWidth || width;
      if (resized) renderer.setSize(w, height); // empties the canvas: only together with a new picture
      const origAttr = origAttrRef.current;
      const split = compareRef.current && !!origAttr;
      if (split !== wasCompare || resized) {
        // Each half is its own picture, so the camera takes a half-width aspect in compare mode — and
        // zooms out to match. The vertical field of view stays put while the horizontal one halves,
        // so a model framed for the full width would overflow both halves sideways.
        camera.aspect = (split ? w / 2 : w) / height;
        camera.zoom = split ? 0.6 : 1;
        camera.updateProjectionMatrix();
        wasCompare = split;
        resized = false;
      }
      if (!split) {
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, w, height);
        geom.setAttribute("color", mappedAttr);
        renderer.render(scene, camera);
        return;
      }
      const half = Math.floor(w / 2);
      renderer.setScissorTest(true);
      geom.setAttribute("color", origAttr);
      renderer.setViewport(0, 0, half, height);
      renderer.setScissor(0, 0, half, height);
      renderer.render(scene, camera);
      geom.setAttribute("color", mappedAttr);
      renderer.setViewport(half, 0, w - half, height);
      renderer.setScissor(half, 0, w - half, height);
      renderer.render(scene, camera);
    };
    // Each step waits for the one before without holding up the page (gpu-settled.ts). The page works meanwhile.
    let over = false;
    // One clock for all three steps, and it never starts again. Each may use it up to its own third: when the graphics gave
    // no answer, the first step took it all, and the rest came at once and held up the page for seconds (Dec 2026).
    const from = performance.now();
    const settled = (step: 1 | 2 | 3) => gpuSettled(renderer.getContext() as WebGL2RenderingContext,
      () => (renderer.info.programs ?? []).every((p) => (p as unknown as { isReady(): boolean }).isReady()), () => over || performance.now() - from > (PATIENCE_MS * step) / 3);
    const prepare = async () => {
      const room = new RoomEnvironment();
      // Built for the kind of picture the environment is drawn into; for the screen they'd be other programs.
      const into = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace });
      renderer.setRenderTarget(into);
      renderer.compile(room, camera);
      renderer.setRenderTarget(null);
      into.dispose();
      await settled(1);
      if (over) return;
      envTex = pmrem.fromScene(room, 0.04).texture;
      scene.environment = envTex;
      room.dispose();
      await settled(2);
      if (over) return;
      renderer.compile(scene, camera);
      await settled(3);
    };
    const start = async () => {
      // Without the lighting it is still a picture, so a failure there doesn't stop it.
      await prepare().catch((e) => console.error("[preview]", e));
      if (over) return;
      try {
        animate();
      } catch (e) {
        console.error("[preview]", e);
        cancelAnimationFrame(raf);
      }
      await settled(3).catch(() => {}); // ordered isn't drawn yet
      if (over) return;
      renderer.domElement.style.visibility = "";
      setWaiting(false);
    };
    void start();

    const onResize = () => { resized = true; };
    window.addEventListener("resize", onResize);

    return () => {
      over = true;
      cancelAnimationFrame(raf);
      queue.forget();
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("touchstart", twoFingers);
      mount.removeEventListener("pointerdown", touched, true);
      mount.removeEventListener("pointermove", moved, true);
      controls.dispose();
      geom.dispose();
      origAttrRef.current = null;
      mat.dispose();
      ground.geometry.dispose();
      (ground.material as THREE.Material).dispose();
      envTex?.dispose();
      bgTex.dispose();
      pmrem.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
      geomRef.current = null;
    };
  }, [mesh]);

  // recolor when the mapping changes
  useEffect(() => {
    const geom = geomRef.current;
    if (!geom) return;
    // The render loop swaps the "color" attribute between the two buffers in compare mode, so the
    // mapped buffer is found by elimination rather than by whatever happens to be attached right now.
    if (compareColorForState && !origAttrRef.current) origAttrRef.current = new THREE.BufferAttribute(new Float32Array(mesh.positions.length), 3);
    const orig = origAttrRef.current;
    const current = geom.getAttribute("color") as THREE.BufferAttribute;
    const mapped = current === orig ? null : current;
    const fill = (attr: THREE.BufferAttribute, fn: (state: number) => string) => {
      const colors = attr.array as Float32Array;
      const cache = new Map<number, [number, number, number]>();
      const tmp = new THREE.Color();
      for (let f = 0; f < mesh.faceState.length; f++) {
        const s = mesh.faceState[f];
        let rgb = cache.get(s);
        if (!rgb) {
          // Vertex colours must be LINEAR — the renderer's colour management converts linear→sRGB at
          // output. setStyle() parses the hex as sRGB and stores linear-light in r/g/b. Feeding raw
          // sRGB here (the old hexRgb) is what made colours look faded and clipped bright ones
          // (yellow→white, green→pale) — the sRGB curve was applied twice.
          tmp.setStyle(fn(s));
          rgb = [tmp.r, tmp.g, tmp.b];
          cache.set(s, rgb);
        }
        const o = f * 9;
        for (let v = 0; v < 3; v++) {
          colors[o + v * 3] = rgb[0];
          colors[o + v * 3 + 1] = rgb[1];
          colors[o + v * 3 + 2] = rgb[2];
        }
      }
      attr.needsUpdate = true;
    };
    if (mapped) fill(mapped, colorForState);
    if (orig && compareColorForState) fill(orig, compareColorForState);
  }, [mesh, colorForState, colorKey, compareColorForState]);

  if (noWebGL) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-lg border border-white/10 px-6 text-center text-sm text-fg-subtle"
        style={{ height: 380 }}
        role="status"
      >
        {t("noWebGL")}
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        ref={mountRef}
        className="w-full overflow-hidden rounded-lg border border-line"
        style={{ height: 380 }}
      />
      {waiting && <div className="pointer-events-none absolute inset-0"><PreviewWaiting /></div>}
      {compare && labels && (
        <>
          {/* Captions sit over the canvas, one per half, and a hairline marks the seam. PHYSICAL left
              and right, not start/end: the WebGL halves do not mirror in RTL, so logical positioning
              would put the "original" caption over the mapped half on /ar. */}
          <span className="pointer-events-none absolute left-3 top-3 rounded bg-black/55 px-2 py-0.5 text-xs text-white">
            {labels[0]}
          </span>
          <span className="pointer-events-none absolute top-3 rounded bg-black/55 px-2 py-0.5 text-xs text-white" style={{ left: "calc(50% + 0.75rem)" }}>
            {labels[1]}
          </span>
          <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-white/20" aria-hidden />
        </>
      )}
    </div>
  );
}

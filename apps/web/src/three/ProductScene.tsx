"use client";
import type { Design } from "@matterwright/ir";
import { ContactShadows, Environment, Lightformer, Line, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { call } from "../lib/api";
import { DevicePlan } from "../components/DevicePlan";
import { mm } from "../lib/format";
import { disposeModel, indexModel, ownerOf, refOfNode, type Model } from "./model";
import { dress, dressAll, KEY, measure, newLook, panel, softbox, softShadow } from "./look";
import { attachPrint } from "./decal";
import { buildSketch } from "./sketch";
import s from "./scene.module.css";

export type ViewAngle = "corner" | "top" | "front";
export interface LiveState { pressed: ReadonlySet<string>; turns: Readonly<Record<string, number>>; lights: Readonly<Record<string, number>>; screen: { canvas: HTMLCanvasElement; version: number } | null }
export interface SceneProps {
  design: Design;
  /** assembly.glb once it exists. Without it the browser sketch is shown. */
  glbUrl: string | null;
  /** The emulator's boot frame for this exact revision, when available. */
  screenUrl?: string | null;
  explode?: number; xray?: boolean; sizes?: boolean; angle?: ViewAngle; angleKey?: number;
  selected?: string | null; onSelect?: (ref: string | null) => void;
  live?: LiveState | null; onPress?: (ref: string, down: boolean) => void; onTurn?: (ref: string, steps: number) => void;
  /** Only the device, on whatever is behind it, for the start page. The page keeps scrolling over it. */
  bare?: boolean;
  label: string; onLoadError?: () => void; onReady?: () => void;
}

const canBake = (gl: THREE.WebGLRenderer) => gl.extensions.has("EXT_color_buffer_float") || gl.extensions.has("EXT_color_buffer_half_float");
const UNITS = 10; // scene units per metre
const cssColor = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function useInk() {
  const [ink, set] = useState({ line: "#0f2333", shadow: "#0f2333", dark: false });
  useEffect(() => {
    const read = () => { const film = new THREE.Color(cssColor("--film") || "#fff"); const dark = film.getHSL({ h: 0, s: 0, l: 0 }).l < 0.4; set({ line: cssColor("--ink-2"), shadow: dark ? "#00060c" : "#20262c", dark }); };
    read();
    const m = matchMedia("(prefers-color-scheme: dark)");
    m.addEventListener("change", read); window.addEventListener("mw-theme", read);
    return () => { m.removeEventListener("change", read); window.removeEventListener("mw-theme", read); };
  }, []);
  return ink;
}

/** Models of a project come from the API; the ones on the start page are files of the site itself. */
const openModel = async (url: string) => {
  if (!url.startsWith("/devices/")) return call((a) => a.bytes(url));
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} is missing`);
  return r.arrayBuffer();
};

function useModel(design: Design, glbUrl: string | null, onError?: () => void): { model: Model; sketch: boolean } {
  // Colour is applied to materials afterwards, so it must not rebuild the sketch.
  const shapeKey = useMemo(() => { const { color: _c, finish: _f, ...m } = design.mechanical; return JSON.stringify([m, design.board, design.components]); }, [design]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sketch = useMemo(() => indexModel(buildSketch(design)), [shapeKey]);
  useEffect(() => () => disposeModel(sketch.root), [sketch]);
  const [glb, setGlb] = useState<{ url: string; model: Model } | null>(null);
  const fail = useRef(onError); fail.current = onError;
  useEffect(() => {
    if (!glbUrl) return;
    let gone = false, made: Model | null = null;
    openModel(glbUrl).then((buf) => new GLTFLoader().parseAsync(buf, "")).then((g) => {
      if (gone) return disposeModel(g.scene);
      made = indexModel(g.scene);
      setGlb({ url: glbUrl, model: made });
    }).catch(() => { if (!gone) fail.current?.(); });
    return () => { gone = true; if (made) disposeModel(made.root); };
  }, [glbUrl]);
  return glb && glb.url === glbUrl ? { model: glb.model, sketch: false } : { model: sketch, sketch: true };
}

/** Never show the previous revision's frame while a new image is loading. */
function useSavedScreen(url: string | null) {
  const [picture, set] = useState<{ url: string; img: HTMLImageElement } | null>(null);
  useEffect(() => {
    if (!url) return;
    const img = new Image();
    img.onload = () => set({ url, img });
    img.src = url;
    return () => { img.onload = null; };
  }, [url]);
  return picture?.url === url ? picture.img : null;
}

function Product({ model, sketch, props, ink, tone, deep, tags, onStill }: { model: Model; sketch: boolean; props: SceneProps; ink: string; tone: string; deep: number; tags: Tags; onStill: (still: boolean) => void }) {
  const { design, explode = 0, xray = false, selected, live } = props;
  const { invalidate, gl } = useThree();
  const [hover, setHover] = useState<string | null>(null);
  const amount = useRef(0), still = useRef(true);
  const calm = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  // Grain and contact shading. The closed model is measured once, before anything moves.
  const look = useMemo(newLook, [model]);
  const [shadow, setShadow] = useState<ReturnType<typeof softShadow> | null>(null);
  const desk = useRef<THREE.MeshBasicMaterial>(null);
  useEffect(() => {
    // Float colour targets are optional in WebGL 2. Keep the standard lighting
    // and contact shadow on devices that cannot render the height map.
    if (!canBake(gl)) return;
    dressAll(model.root, look);
    const free = measure(gl, model.root, model.box, look);
    const tall = model.box.max.y + 0.15;
    const quick = sketch || matchMedia("(pointer: coarse)").matches;
    const ground = softShadow(gl, look, tall, "desk", quick);
    const self = softShadow(gl, look, tall, "device", quick);
    setShadow(ground);
    invalidate();
    return () => { ground.free(); self.free(); free(); };
  }, [model, look, gl, invalidate, sketch]);

  // Colour and finish change on the spot, without waiting for any rebuild.
  useEffect(() => {
    const rough = { matte: 0.58, satin: 0.36, textured: 0.78 }[design.mechanical.finish];
    look.tooth.value = { matte: 1, satin: 0.45, textured: 2.2 }[design.mechanical.finish];
    for (const m of model.shell) {
      const key = /^(body|base|accent)/.exec(m.name)![1] as "body" | "base" | "accent";
      m.color.set(design.mechanical.color[key]); m.roughness = key === "accent" ? rough * 0.62 : rough;
    }
    invalidate();
  }, [model, look, design.mechanical.color, design.mechanical.finish, invalidate]);

  useEffect(() => {
    for (const name of ["enclosure_top", "enclosure_base"]) model.nodes.get(name)?.object.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = (Array.isArray(o.material) ? o.material : [o.material]) as THREE.MeshStandardMaterial[];
      for (const m of mats) { m.transparent = xray; m.opacity = xray ? 0.16 : 1; m.depthWrite = !xray; m.needsUpdate = true; }
      o.castShadow = !xray; o.renderOrder = xray ? 2 : 0;
    });
    // Keycaps share the shell materials but stay solid, so they get their own copies.
    for (const [name, n] of model.nodes) if (/_(cap|knob)$/.test(name)) n.object.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o.userData.own) return;
      o.material = Array.isArray(o.material) ? o.material.map((m: THREE.Material) => m.clone()) : (o.material as THREE.Material).clone();
      o.userData.own = true;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material]) as THREE.MeshStandardMaterial[]) { m.transparent = false; m.opacity = 1; m.depthWrite = true; dress(m, look); if (/^(body|base|accent)\b/.test(m.name) && !model.shell.includes(m)) model.shell.push(m); }
    });
    invalidate();
  }, [model, look, xray, invalidate]);

  // Selection lights the part itself; the label is drawn by <Callout>.
  useEffect(() => {
    const undo: (() => void)[] = [];
    for (const [name, strength] of [[selected, 0.55], [hover, 0.2]] as const) {
      if (!name || (name === hover && name === selected && strength === 0.2)) continue;
      for (const [node, n] of model.nodes) {
        if (refOfNode(node) !== name || node.endsWith("_screen")) continue;
        n.object.traverse((o) => {
          if (!(o instanceof THREE.Mesh) || (ownerOf(o) !== node)) return;
          const old = o.material as THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[];
          const lit = (Array.isArray(old) ? old : [old]).map((m) => { const c = m.clone(); dress(c, look); if (c.emissive) { c.emissive.set("#ffc800"); c.emissiveIntensity = strength; } return c; });
          o.material = Array.isArray(old) ? lit : lit[0]!;
          undo.push(() => { o.material = old; lit.forEach((m) => m.dispose()); });
        });
      }
    }
    invalidate();
    return () => { undo.reverse().forEach((f) => f()); };
  }, [model, look, selected, hover, xray, design.mechanical.color, design.mechanical.finish, invalidate]);

  useEffect(() => {
    const lid = model.nodes.get("enclosure_top")?.object;
    if (!lid || xray) return;
    const detach = attachPrint(lid, design, sketch);
    invalidate();
    return detach;
  }, [model, design, sketch, xray, invalidate]);

  const saved = useSavedScreen(design.firmware.display && !live ? props.screenUrl ?? null : null);
  const picture = live?.screen?.canvas ?? saved;
  const screenTexture = useMemo(() => {
    if (!picture) return null;
    const t = new THREE.Texture(picture);
    t.flipY = sketch; t.needsUpdate = true;
    return t;
  }, [picture, sketch]);
  useEffect(() => {
    const undo: (() => void)[] = [];
    for (const [name, n] of model.nodes) if (name.endsWith("_screen")) n.object.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const old = o.material as THREE.Material, glass = panel(screenTexture);
      o.material = glass;
      undo.push(() => { o.material = old; glass.dispose(); });
    });
    invalidate();
    return () => { undo.forEach((f) => f()); screenTexture?.dispose(); };
  }, [model, screenTexture, invalidate]);
  useEffect(() => { if (screenTexture) { screenTexture.needsUpdate = true; invalidate(); } }, [screenTexture, live?.screen?.version, invalidate]);

  useEffect(() => {
    if (!live) return;
    for (const [ref, level] of Object.entries(live.lights)) model.nodes.get(`${ref}_lens`)?.object.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const m = o.material as THREE.MeshStandardMaterial;
      if (m.emissive) { m.emissive.set("#ffcf5a"); m.emissiveIntensity = level * 1.6; }
    });
    invalidate();
  }, [model, live, invalidate]);

  useEffect(() => { invalidate(); }, [explode, live, invalidate]);
  useFrame((_, dt) => {
    const k = calm ? 1 : 1 - Math.exp(-dt * 14);
    amount.current += (explode - amount.current) * k;
    if (Math.abs(explode - amount.current) < 0.001) amount.current = explode; else invalidate();
    look.shade.value = !shadow || xray ? 0 : Math.max(0, 1 - amount.current * 12);
    if (desk.current) desk.current.opacity = deep * Math.max(0, 1 - amount.current * 12);
    const rest = amount.current === 0;
    if (rest !== still.current) { still.current = rest; onStill(rest); }
    for (const [name, n] of model.nodes) {
      const parentName = n.object.parent ? ownerOf(n.object.parent) : null;
      n.object.position.copy(n.home);
      // A cap nested under its switch already moves with it.
      if (!parentName || parentName === "pcb") n.object.position.addScaledVector(n.explode, amount.current);
      if (live && /_(cap|knob)$/.test(name) && live.pressed.has(refOfNode(name))) {
        const unit = n.object.parent?.getWorldScale(new THREE.Vector3()).x || UNITS;
        n.object.position.y -= (0.0022 * UNITS) / unit;
      }
      if (live && name.endsWith("_knob")) {
        const want = n.rotation.y - (live.turns[refOfNode(name)] ?? 0) * (Math.PI / 12);
        const d = want - n.object.rotation.y;
        n.object.rotation.y += Math.abs(d) < 0.002 ? d : d * (calm ? 1 : 0.35);
        if (Math.abs(d) >= 0.002) invalidate();
      }
    }
  });

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent | WheelEvent>) => {
    // With the case see-through, clicks go to whatever is inside it.
    for (const h of e.intersections) { const o = ownerOf(h.object); if (o && !(xray && o.startsWith("enclosure"))) return refOfNode(o); }
    return null;
  };
  const interactive = !!live;
  const held = useRef<string | null>(null);
  useEffect(() => {
    if (!interactive) return;
    const up = () => { if (held.current) { props.onPress?.(held.current, false); held.current = null; } };
    window.addEventListener("pointerup", up); window.addEventListener("blur", up);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("blur", up); up(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive]);
  useEffect(() => { gl.domElement.style.cursor = hover ? "pointer" : ""; }, [gl, hover]);

  return (
    <>
    {shadow && <mesh rotation-x={-Math.PI / 2} scale-y={-1} position-y={-0.003} renderOrder={-1} raycast={() => null}><planeGeometry args={[shadow.size, shadow.size]} /><meshBasicMaterial ref={desk} map={shadow.map} color={tone} transparent depthWrite={false} toneMapped={false} opacity={deep} /></mesh>}
    <primitive
      object={model.root}
      onPointerMove={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); const r = pick(e); const ok = r && (!interactive || /^(SW|ENC)\d/.test(r)) && !r.startsWith("enclosure"); setHover(ok ? r : null); }}
      onPointerOut={() => setHover(null)}
      onPointerDown={(e: ThreeEvent<PointerEvent>) => { if (!interactive) return; const r = pick(e); if (r && /^(SW|ENC)\d/.test(r)) { e.stopPropagation(); held.current = r; props.onPress?.(r, true); } }}
      onClick={(e: ThreeEvent<MouseEvent>) => { if (interactive || e.delta > 6) return; e.stopPropagation(); const r = pick(e); props.onSelect?.(r && !r.startsWith("enclosure") && !r.startsWith("screw") ? r : null); }}
      onWheel={(e: ThreeEvent<WheelEvent>) => { if (!interactive) return; const r = pick(e); if (r?.startsWith("ENC")) { e.stopPropagation(); props.onTurn?.(r, e.deltaY > 0 ? -1 : 1); } }}
    >
      {selected && model.nodes.has(selected) && <Callout key={selected} model={model} name={selected} tags={tags} ink={ink} />}
    </primitive>
    </>
  );
}
const callText = (d: Design, ref: string) => { const c = d.components.find((x) => x.ref === ref); return ref === "pcb" ? "Circuit board" : c?.label ?? (c ? d.parts[c.partId]?.name : undefined) ?? ref; };

function Callout({ model, name, tags, ink }: { model: Model; name: string; tags: Tags; ink: string }) {
  const group = useRef<THREE.Group>(null);
  const node = model.nodes.get(`${name}_cap`) ?? model.nodes.get(`${name}_knob`) ?? model.nodes.get(name)!;
  const { from, to, rest } = useMemo(() => {
    const box = new THREE.Box3().setFromObject(node.object), c = box.getCenter(new THREE.Vector3());
    c.y = box.max.y;
    const inv = model.root.matrixWorld.clone().invert();
    return { from: c.clone().applyMatrix4(inv), to: c.clone().add(new THREE.Vector3(0.08, 0.32, -0.05)).applyMatrix4(inv), rest: node.object.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv) };
  }, [model, node]);
  // Follows the part while the stack opens and closes.
  useFrame(() => { group.current?.position.copy(node.object.getWorldPosition(new THREE.Vector3()).applyMatrix4(model.root.matrixWorld.clone().invert()).sub(rest)); });
  return <group ref={group}><Line points={[from, to]} color={ink} lineWidth={1.25} depthTest={false} renderOrder={10} /><Pin id="callout" at={to} tags={tags} /></group>;
}

/** Width, depth and height drawn around the closed case like on a workshop drawing. */
function Sizes({ box, color, tags }: { box: THREE.Box3; color: string; tags: Tags }) {
  const { min, max } = box, off = 0.11, t = 0.035;
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const y = min.y + 0.002, zf = max.z + off, xr = max.x + off;
  const rows: { a: THREE.Vector3; b: THREE.Vector3; ext: [THREE.Vector3, THREE.Vector3][]; axis: THREE.Vector3; id: string }[] = [
    { a: v(min.x, y, zf), b: v(max.x, y, zf), ext: [[v(min.x, y, max.z + 0.02), v(min.x, y, zf + 0.03)], [v(max.x, y, max.z + 0.02), v(max.x, y, zf + 0.03)]], axis: v(0, 0, 1), id: "w" },
    { a: v(xr, y, min.z), b: v(xr, y, max.z), ext: [[v(max.x + 0.02, y, min.z), v(xr + 0.03, y, min.z)], [v(max.x + 0.02, y, max.z), v(xr + 0.03, y, max.z)]], axis: v(1, 0, 0), id: "d" },
    { a: v(min.x - off, min.y, max.z), b: v(min.x - off, max.y, max.z), ext: [[v(min.x - 0.02, min.y, max.z), v(min.x - off - 0.03, min.y, max.z)], [v(min.x - 0.02, max.y, max.z), v(min.x - off - 0.03, max.y, max.z)]], axis: v(1, 0, 0), id: "h" },
  ];
  return (
    <>
      {rows.map((r, i) => {
        const dir = r.b.clone().sub(r.a).normalize(), head = (p: THREE.Vector3, sgn: number) => [p.clone().addScaledVector(dir, sgn * t).addScaledVector(r.axis, t * 0.42), p, p.clone().addScaledVector(dir, sgn * t).addScaledVector(r.axis, -t * 0.42)];
        return (
          <group key={i}>
            <Line points={[r.a, r.b]} color={color} lineWidth={1.1} />
            {r.ext.map((e, j) => <Line key={j} points={e} color={color} lineWidth={0.8} />)}
            <Line points={head(r.a, 1)} color={color} lineWidth={1.1} /><Line points={head(r.b, -1)} color={color} lineWidth={1.1} />
            <Pin id={r.id} at={r.a.clone().lerp(r.b, 0.5)} tags={tags} />
          </group>
        );
      })}
    </>
  );
}

type Tags = React.RefObject<Record<string, HTMLElement | null>>;
/** Keeps a label in the page's own DOM on top of a point in the scene. */
function Pin({ id, at, tags }: { id: string; at: THREE.Vector3; tags: Tags }) {
  const point = useRef<THREE.Group>(null);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const el = tags.current[id];
    if (!el || !point.current) return;
    point.current.getWorldPosition(v).project(camera);
    el.style.transform = `translate(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px)`;
    el.style.visibility = v.z < 1 ? "visible" : "hidden";
  });
  useEffect(() => { const all = tags.current; return () => { const el = all[id]; if (el) el.style.visibility = "hidden"; }; }, [id, tags]);
  return <group ref={point} position={at} />;
}

const DIR: Record<ViewAngle, [number, number, number]> = { corner: [0.55, 0.86, 1], top: [0, 1, 0.0001], front: [0, 0.12, 1] };

/** Frames the object for the panel it is in, and glides there when the angle or explode state changes. */
function Rig({ box, angle, angleKey, spread, locked, tight }: { box: THREE.Box3; angle: ViewAngle; angleKey: number; spread: number; locked: boolean; tight: boolean }) {
  const { camera, size, invalidate } = useThree();
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const goal = useRef<{ pos: THREE.Vector3; at: THREE.Vector3 } | null>(null);
  const first = useRef(true);
  const boxKey = [...box.min.toArray(), ...box.max.toArray()].map((v) => v.toFixed(2)).join();
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    const dir = new THREE.Vector3(...DIR[angle]).normalize();
    const b = box.clone();
    // Room for keycaps, dimension lines and the exploded stack.
    b.expandByVector(tight ? new THREE.Vector3(0.09, 0, 0.09) : new THREE.Vector3(0.16, 0, 0.13));
    b.max.y += 0.1 + spread * 0.75; b.min.y -= spread * 0.5;
    const at = b.getCenter(new THREE.Vector3());
    const view = new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)).invert();
    const tanV = Math.tan((cam.fov * Math.PI) / 360), tanH = tanV * (size.width / size.height);
    let dist = 0;
    for (let i = 0; i < 8; i++) {
      const c = new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).sub(at).applyMatrix4(view);
      dist = Math.max(dist, Math.abs(c.x) / tanH + c.z, Math.abs(c.y) / tanV + c.z);
    }
    goal.current = { at, pos: at.clone().addScaledVector(dir, dist * (tight ? 1.06 : 1.1)) };
    if (first.current || matchMedia("(prefers-reduced-motion: reduce)").matches) { camera.position.copy(goal.current.pos); controls.current?.target.copy(at); controls.current?.update(); goal.current = null; first.current = false; }
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [angle, angleKey, boxKey, spread > 0.02, size.width, size.height]);
  useFrame((_, dt) => {
    const g = goal.current, c = controls.current;
    if (!g || !c) return;
    const k = 1 - Math.exp(-Math.min(dt, 0.05) * 7);
    camera.position.lerp(g.pos, k); c.target.lerp(g.at, k); c.update();
    if (camera.position.distanceTo(g.pos) < 0.004) goal.current = null; else invalidate();
  });
  return <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.12} enablePan={false} enableZoom={!locked} minDistance={1.2} maxDistance={14} maxPolarAngle={Math.PI * 0.93} onStart={() => { goal.current = null; }} />;
}

let webgl: boolean | null = null;
const canDraw3d = () => {
  if (webgl === null) { const gl = document.createElement("canvas").getContext("webgl2"); webgl = !!gl; gl?.getExtension("WEBGL_lose_context")?.loseContext(); }
  return webgl;
};

export default function ProductScene(props: SceneProps) {
  if (canDraw3d()) return <Scene {...props} />;
  return <div className={s.flat}><DevicePlan design={props.design} {...(props.selected === undefined ? {} : { selected: props.selected })} {...(props.onSelect ? { onSelect: props.onSelect } : {})} /><p className="muted small">This browser cannot show 3D, so this is the top view, to scale.</p></div>;
}

function Scene(props: SceneProps) {
  const ink = useInk();
  const { model, sketch } = useModel(props.design, props.glbUrl, props.onLoadError);
  const root = useMemo(() => {
    // Normalise once: scene units, resting on y = 0, centred over the origin.
    const r = model.root;
    r.scale.setScalar(UNITS); r.position.set(0, 0, 0); r.updateMatrixWorld(true);
    const m = indexModel(r, UNITS);
    const c = m.box.getCenter(new THREE.Vector3());
    r.position.set(-c.x, -m.box.min.y, -c.z); r.updateMatrixWorld(true);
    return { ...m, box: m.box.clone().translate(new THREE.Vector3(-c.x, -m.box.min.y, -c.z)) };
  }, [model]);
  const [still, setStill] = useState(true);
  const [basic, setBasic] = useState(false);
  const box = useMemo(softbox, []);
  useEffect(() => () => box.dispose(), [box]);
  const done = useRef(props.onReady); done.current = props.onReady;
  useEffect(() => { if (sketch) return; const t = requestAnimationFrame(() => requestAnimationFrame(() => done.current?.())); return () => cancelAnimationFrame(t); }, [sketch, model]);
  const { explode = 0, sizes = true, angle = "corner", angleKey = 0, selected } = props;
  const tags = useRef<Record<string, HTMLElement | null>>({});
  // The start page already has a still picture. Skip the invisible sketch
  // and its shadow maps while the finished assembly downloads.
  if (props.bare && sketch) return null;
  const showSizes = sizes && explode < 0.02;
  const size = root.box.getSize(new THREE.Vector3()).multiplyScalar(1000 / UNITS);
  return (
    <div className={`${s.scene} ${props.bare ? s.bare : ""}`} role="img" aria-label={props.label} data-sketch={sketch || undefined}>
      <Canvas onCreated={({ gl }) => setBasic(!canBake(gl))} frameloop="demand" dpr={[1, 2]} camera={{ fov: 24, near: 0.05, far: 60, position: [3, 4, 5] }} gl={{ antialias: true, toneMapping: THREE.NeutralToneMapping, toneMappingExposure: 1 }} shadows="percentage" onPointerMissed={() => { if (!props.bare) props.onSelect?.(null); }}>
        <hemisphereLight args={["#ffffff", ink.dark ? "#26425a" : "#dddcd9", ink.dark ? 0.2 : 0.3]} />
        {/* Fill from the front left, near enough that the sides are not one flat tone. */}
        <pointLight position={[-1.7, 0.9, 1.9]} decay={2} color="#f6f8ff" intensity={ink.dark ? 1.6 : 2.6} />
        {/* A lamp close by, not the sun: the light falls off gently across the device. */}
        <spotLight position={KEY} angle={0.62} penumbra={1} decay={2} color="#fffdfa" intensity={ink.dark ? 40 : 44} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0002} shadow-normalBias={0.008} shadow-radius={5} shadow-camera-near={1} shadow-camera-far={12} />
        <Suspense fallback={null}>
          <Environment resolution={256} frames={1}>
            <color attach="background" args={[ink.dark ? "#1a2935" : "#a9a8a6"]} />
            {/* A large soft box behind and to the left, a weaker one to the right, a low strip in front, and light coming back off the desk. */}
            <Lightformer form="rect" map={box} color="#fffdf9" intensity={ink.dark ? 4 : 4.5} position={[-4, 4.5, -4]} scale={[8, 7, 1]} target={[0, 0, 0]} />
            <Lightformer form="rect" map={box} color="#eef4ff" intensity={2} position={[6, 3, 1]} scale={[6, 6, 1]} target={[0, 0, 0]} />
            <Lightformer form="rect" map={box} intensity={ink.dark ? 1.6 : 2.6} position={[-2, 2.6, 7]} scale={[9, 5, 1]} target={[0, 0, 0]} />
            <Lightformer form="rect" color={ink.dark ? "#2b4256" : "#dcdad6"} intensity={ink.dark ? 0.5 : 0.8} position={[0, -4, 0]} scale={[14, 14, 1]} target={[0, 0, 0]} />
          </Environment>
        </Suspense>
        <Product key={root.root.uuid} model={root} sketch={sketch} props={props} ink={ink.line} tone={ink.shadow} deep={ink.dark ? 0.95 : 0.68} tags={tags} onStill={setStill} />
        {/* While the device is apart its shadow moves with the lowest part. */}
        {(basic || !still || explode > 0) && <ContactShadows position={[0, -explode * 0.62 - 0.004, 0]} scale={5} far={1.4} blur={2.4} opacity={ink.dark ? 0.75 : 0.45} color={ink.shadow} resolution={512} />}
        {showSizes && <Sizes box={root.box} color={ink.line} tags={tags} />}
        <Rig box={root.box} angle={angle} angleKey={angleKey} spread={explode} tight={!!props.bare} locked={!!props.bare || (!!props.live && !!props.onTurn)} />
      </Canvas>
      <div className={s.tags} aria-hidden="true">
        {showSizes && ([["w", size.x], ["d", size.z], ["h", size.y]] as const).map(([id, v]) => <div key={id} ref={(el) => { tags.current[id] = el; }} className={s.size}><span className="dim">{mm(v)}<small> mm</small></span></div>)}
        {selected && root.nodes.has(selected) && <div ref={(el) => { tags.current.callout = el; }} className={s.callout}><span>{callText(props.design, selected)}</span></div>}
      </div>
    </div>
  );
}

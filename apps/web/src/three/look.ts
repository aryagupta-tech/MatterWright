import * as THREE from "three";

/**
 * What makes the model read as a made object: a fine moulded grain, soft
 * darkening where surfaces meet, and glass over the display. Everything here is
 * made in code when the model loads. None of it changes a shape.
 */
export interface Look {
  /** Heights of the closed model seen from above: red the highest point, green the highest without knobs, blue ten minus the underside of a knob. */
  height: { value: THREE.Texture | null };
  /** How much of the lamp (red) and of the room (green) the surface seen from above misses. */
  hidden: { value: THREE.Texture | null };
  /** Centre x, centre z and side of the square that `height` covers, in world units. */
  field: { value: THREE.Vector3 };
  /** 1 for the closed device, 0 while it is apart or see-through. */
  shade: { value: number };
  grain: { value: THREE.Texture };
  /** How strong the grain is on the printed parts. */
  tooth: { value: number };
}

let grain: THREE.DataTexture | null = null;
/** Tiling noise: slope in red and green, height in blue. Seeded, so it is the same on every visit. */
function grainTexture() {
  if (grain) return grain;
  const n = 256, at = (x: number, y: number) => ((y + n) % n) * n + ((x + n) % n);
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
  let fine = Float32Array.from({ length: n * n }, rnd), broad = Float32Array.from({ length: n * n }, rnd);
  const blur = (a: Float32Array) => a.map((_, i) => { const x = i % n, y = (i / n) | 0; let v = 0; for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) v += a[at(x + k, y + j)]! * (j && k ? 1 : j || k ? 2 : 4); return v / 16; });
  fine = blur(fine); for (let i = 0; i < 5; i++) broad = blur(broad);
  const h = fine.map((v, i) => v * 1.5 + broad[i]! * 3), out = new Uint8Array(n * n * 4), b = (v: number) => Math.max(0, Math.min(255, Math.round(128 + v * 127)));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.set([b(h[at(x + 1, y)]! - h[at(x - 1, y)]!), b(h[at(x, y + 1)]! - h[at(x, y - 1)]!), b(h[at(x, y)]!), 255], at(x, y) * 4);
  grain = new THREE.DataTexture(out, n, n);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping; grain.magFilter = THREE.LinearFilter; grain.minFilter = THREE.LinearMipmapLinearFilter; grain.generateMipmaps = true; grain.anisotropy = 4; grain.needsUpdate = true;
  return grain;
}

export const newLook = (): Look => ({ height: { value: null }, hidden: { value: null }, field: { value: new THREE.Vector3(0, 0, 1) }, shade: { value: 0 }, grain: { value: grainTexture() }, tooth: { value: 1 } });

/** How much of a point at height y is inside something, softened over `soft`. A knob stands clear of the case, so light gets under it. */
const SOLID = `float solid(sampler2D heights, vec2 uv, float y, float soft) {
  vec3 h = texture2D(heights, uv).rgb;
  return max(smoothstep(0.0, soft, h.g - y), h.b > 0.0 ? min(smoothstep(0.0, soft, h.r - y), smoothstep(-soft, 0.0, y - 10.0 + h.b)) : 0.0);
}`;
const TAPS = 24;
/** Directions spread evenly over a sphere, each with its own reach. */
const KERNEL = Array.from({ length: TAPS }, (_, i) => {
  const y = 1 - (2 * i + 1) / TAPS, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)), reach = 0.012 + 0.1 * ((i * 7) % TAPS / TAPS) ** 1.6;
  return `vec4(${[Math.cos(a) * r, y, Math.sin(a) * r, reach].map((v) => v.toFixed(4)).join()})`;
}).join();

const PRINTED = /^(body|base|accent|keycap)\b/;

/** Adds grain and contact shading to one material. Call it again on a clone. */
export function dress(m: THREE.Material, look: Look) {
  if (!(m instanceof THREE.MeshStandardMaterial) || m.name === "screen") return;
  const printed = PRINTED.test(m.name);
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uHeight: look.height, uHidden: look.hidden, uField: look.field, uShade: look.shade, uGrain: look.grain, uTooth: look.tooth });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vMm; varying vec3 vOwn; varying vec3 vAt; varying vec3 vUpN;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvMm = position * 1000.0; vOwn = normal; vAt = (modelMatrix * vec4(position, 1.0)).xyz; vUpN = mat3(modelMatrix) * normal;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vMm; varying vec3 vOwn; varying vec3 vAt; varying vec3 vUpN;
uniform sampler2D uHeight, uHidden, uGrain; uniform vec3 uField; uniform float uShade, uTooth; uniform mat3 normalMatrix;
const vec4 TAPS[${TAPS}] = vec4[](${KERNEL});
${SOLID}
float openness(vec3 at, vec3 n) {
  float hidden = 0.0, total = 0.0, desk = cameraPosition.y > 0.0 ? 0.6 : 0.0;      // seen from below, it has been picked up
  for (int i = 0; i < ${TAPS}; i++) {
    vec3 d = TAPS[i].xyz; float k = dot(d, n); if (k < 0.0) { d = -d; k = -k; }
    vec3 p = at + n * 0.007 + d * TAPS[i].w;
    float w = 0.25 + k;
    hidden += w * max(solid(uHeight, (p.xz - uField.xy) / uField.z + 0.5, p.y, 0.7 * TAPS[i].w + 0.004), desk * (1.0 - smoothstep(-0.02, 0.012, p.y)));
    total += w;
  }
  return 1.0 - hidden / total;
}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
${printed ? `vec3 gw = pow(abs(normalize(vOwn)), vec3(4.0)); gw /= gw.x + gw.y + gw.z;
vec3 gx = texture2D(uGrain, vMm.yz / 34.0).xyz * 2.0 - 1.0, gy = texture2D(uGrain, vMm.xz / 34.0).xyz * 2.0 - 1.0, gz = texture2D(uGrain, vMm.xy / 34.0).xyz * 2.0 - 1.0;
roughnessFactor = clamp(roughnessFactor + 0.16 * uTooth * dot(gw, vec3(gx.z, gy.z, gz.z)), 0.08, 1.0);` : ""}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
${printed ? "normal = normalize(normal - normalMatrix * (gw.x * vec3(0.0, gx.xy) + gw.y * vec3(gy.x, 0.0, gy.y) + gw.z * vec3(gz.xy, 0.0)) * 0.42 * uTooth);" : ""}`)
      // Whatever can be seen from above uses the smooth values worked out at load; walls and undercuts are looked at here.
      .replace("#include <lights_fragment_begin>", `vec2 here = (vAt.xz - uField.xy) / uField.z + 0.5; vec4 baked = texture2D(uHidden, here);
float upward = normalize(vUpN).y, seen = uShade * smoothstep(0.35, 0.75, upward);
vec3 top = texture2D(uHeight, here).rgb; float over = top.g - vAt.y;
baked = mix(baked, vec4(1.0, 0.78, 0.0, 1.0), smoothstep(0.012, 0.04, over));      // under an overhang
if (vAt.y > 10.0 - top.b) baked *= smoothstep(0.02, 0.06, top.r - vAt.y);      // the knob itself, above it all
${THREE.ShaderChunk.lights_fragment_begin.replace(/getShadow\( spotShadowMap.*?\)(?= : 1\.0)/, (f) => `mix( ${f}, 1.0 - baked.r, seen )`)}`)
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>
if (uShade > 0.0) {
  float open = 1.0 - baked.g; if (seen < 0.99) open = mix(openness(vAt, normalize(vUpN)), open, seen);
  if (cameraPosition.y < 0.0) open = mix(open, 0.95, smoothstep(0.2, 0.7, -upward));      // picked up to look underneath
  open = mix(1.0, clamp(open * 1.1, 0.25, 1.0), uShade);
  reflectedLight.indirectDiffuse *= open; reflectedLight.indirectSpecular *= open * open;
  reflectedLight.directDiffuse *= mix(1.0, open, 0.45); reflectedLight.directSpecular *= open;
}`);
  };
  m.customProgramCacheKey = () => `look-${printed}`;
  m.needsUpdate = true;
}

const dressOf = (o: THREE.Mesh) => (Array.isArray(o.material) ? o.material : [o.material]) as THREE.Material[];
export function dressAll(root: THREE.Object3D, look: Look) { root.traverse((o) => { if (o instanceof THREE.Mesh) dressOf(o).forEach((m) => dress(m, look)); }); }

/** Looks at the closed model from above once and keeps the height of what it sees. Runs again only when the model changes. */
export function measure(gl: THREE.WebGLRenderer, root: THREE.Object3D, box: THREE.Box3, look: Look): () => void {
  const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()), side = Math.max(size.x, size.z) + 0.3;
  const target = new THREE.WebGLRenderTarget(1024, 1024, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  const paint = [0, 1].map((knob) => new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, vertexShader: "varying float vY; void main() { vec4 p = modelMatrix * vec4(position, 1.0); vY = p.y; gl_Position = projectionMatrix * viewMatrix * p; }", fragmentShader: `varying float vY; void main() { gl_FragColor = vec4(vY, ${knob ? "0.0, 10.0 - vY" : "vY, 0.0"}, 1.0); }` }));
  const cam = new THREE.OrthographicCamera(side / 2, -side / 2, side / 2, -side / 2, 0, 20);
  // Mirrored on purpose: image right is world +x and image up is world +z, so a texture coordinate is simply (x, z) scaled.
  cam.up.set(0, 0, 1); cam.position.set(c.x, 10, c.z); cam.lookAt(c.x, 0, c.z); cam.updateMatrixWorld(true);
  const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  const isKnob = (o: THREE.Object3D | null): boolean => !!o && (o.name.endsWith("_knob") || isKnob(o.parent));
  root.traverse((o) => { if (o instanceof THREE.Mesh) { swapped.push([o, o.material]); o.material = paint[isKnob(o) ? 1 : 0]!; } });
  const was = gl.getRenderTarget(), colour = gl.getClearColor(new THREE.Color()), alpha = gl.getClearAlpha(), auto = gl.shadowMap.autoUpdate;
  gl.shadowMap.autoUpdate = false; gl.setRenderTarget(target); gl.setClearColor(0x000000, 1); gl.clear(); gl.render(root, cam);
  gl.setRenderTarget(was); gl.setClearColor(colour, alpha); gl.shadowMap.autoUpdate = auto;
  for (const [o, m] of swapped) o.material = m;
  paint.forEach((p) => p.dispose());
  look.height.value = target.texture; look.field.value.set(c.x, c.z, side);
  return () => { look.height.value = null; look.shade.value = 0; target.dispose(); };
}

/** Where the key light stands, seen from the device. */
export const KEY = new THREE.Vector3(-2.7, 4, -1.1);

/**
 * Soft shadows, worked out once from the measured heights: how much of a large
 * lamp and of the open room each point misses. So they are dark and sharp where
 * things touch and get wider and fainter further out. For the desk the result
 * is a picture to lay under the device; for the device itself it goes to `look`.
 */
export function softShadow(gl: THREE.WebGLRenderer, look: Look, height: number, on: "desk" | "device", quick: boolean): { map: THREE.Texture; size: number; free: () => void } {
  const LAMP = quick ? 24 : 48, SKY = LAMP, desk = on === "desk", size = look.field.value.z + (desk ? 1.6 : 0), n = quick ? 256 : 512;
  const key = KEY.clone().normalize(), side = new THREE.Vector3(0, 1, 0).cross(key).normalize(), up = key.clone().cross(side);
  const golden = Math.PI * (3 - Math.sqrt(5)), rays: THREE.Vector4[] = [];
  for (let i = 0; i < LAMP; i++) { const a = i * golden, r = 0.26 * Math.sqrt((i + 0.5) / LAMP); const d = key.clone().addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize(); rays.push(new THREE.Vector4(d.x, d.y, d.z, 1 / LAMP)); }
  for (let i = 0; i < SKY; i++) { const a = i * golden, r = Math.sqrt((i + 0.5) / SKY); rays.push(new THREE.Vector4(Math.cos(a) * r, Math.sqrt(1 - r * r), Math.sin(a) * r, 1 / SKY)); }
  const target = new THREE.WebGLRenderTarget(n, n, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false });
  const paint = new THREE.ShaderMaterial({
    uniforms: { uHeight: look.height, uField: look.field, uRays: { value: rays }, uSize: { value: size }, uTop: { value: height } }, depthTest: false,
    vertexShader: "varying vec2 vUv2; void main() { vUv2 = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `varying vec2 vUv2; uniform sampler2D uHeight; uniform vec3 uField; uniform vec4 uRays[${LAMP + SKY}]; uniform float uSize, uTop;
${SOLID}
void main() {
  vec2 at = (vUv2 - 0.5) * uSize; float lamp = 0.0, room = 0.0, from = ${desk ? "0.0" : "texture2D(uHeight, vUv2).g + 0.003"};
  for (int i = 0; i < ${LAMP + SKY}; i++) {
    vec3 d = uRays[i].xyz; float far = min((uTop - from) / max(d.y, 0.05), 1.6), hit = 0.0;
    for (int k = 0; k < 14; k++) {
      float s = far * pow((float(k) + 0.6) / 14.0, 1.7); vec2 q = (at + d.xz * s) / uField.z + 0.5;
      if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) continue;
      hit = max(hit, solid(uHeight, q, from + (d.y - 0.06) * s, 0.03 + 0.3 * s));
    }
    if (i < ${LAMP}) lamp += hit * uRays[i].w; else room += hit * uRays[i].w;
  }
  ${desk ? "float dark = 0.5 * (lamp + room); gl_FragColor = vec4(vec3(1.0), smoothstep(0.012, 1.0, dark) * 0.35 + 0.65 * max(dark - 0.012, 0.0));" : "gl_FragColor = vec4(lamp, room, 0.0, 1.0);"}
}`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), paint); quad.frustumCulled = false;
  const was = gl.getRenderTarget();
  gl.setRenderTarget(target); gl.render(quad, new THREE.Camera()); gl.setRenderTarget(was);
  quad.geometry.dispose(); paint.dispose();
  if (!desk) look.hidden.value = target.texture;
  return { map: target.texture, size, free: () => { if (!desk) look.hidden.value = null; target.dispose(); } };
}

/**
 * The display behind its glass. With a picture it is switched on; without one
 * it stays dark. Pixels are drawn as separate dots once they are large enough
 * on the page to tell apart.
 */
export function panel(picture: THREE.Texture | null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ name: "screen", color: "#050608", roughness: 0.05, metalness: 0 });
  // Black glass throws back only a little of the room.
  const sheen = (f: string) => f.replace("#include <aomap_fragment>", "#include <aomap_fragment>\nreflectedLight.indirectSpecular *= 0.3;");
  m.customProgramCacheKey = () => `look-panel-${!!picture}`;
  if (!picture) { m.onBeforeCompile = (s) => { s.fragmentShader = sheen(s.fragmentShader); }; return m; }
  picture.magFilter = THREE.LinearFilter; picture.minFilter = THREE.LinearMipmapLinearFilter; picture.generateMipmaps = true; picture.anisotropy = 4; picture.colorSpace = THREE.SRGBColorSpace;
  m.emissive.set("#dcebff"); m.emissiveIntensity = 1.05; m.emissiveMap = picture;
  m.onBeforeCompile = (s) => {
    s.fragmentShader = sheen(s.fragmentShader).replace("#include <emissivemap_fragment>", `
vec2 res = vec2(textureSize(emissiveMap, 0)), at = vEmissiveMapUv * res, wide = max(fwidth(at), vec2(1e-4));
vec2 cell = floor(at - 0.5) + 0.5, part = clamp((at - cell - 0.5) / wide + 0.5, 0.0, 1.0);
vec3 lit = textureGrad(emissiveMap, (cell + part) / res, dFdx(vEmissiveMapUv), dFdy(vEmissiveMapUv)).rgb;
vec2 dot2 = vEmissiveMapUv * vec2(128.0, 64.0), dw = fwidth(dot2), edge = abs(fract(dot2) - 0.5);
vec2 gap = 1.0 - smoothstep(0.42 - dw * 0.5, 0.42 + dw * 0.5 + 0.02, edge);
lit *= mix(1.0, gap.x * gap.y, 0.8 * (1.0 - smoothstep(0.12, 0.45, max(dw.x, dw.y))));
totalEmissiveRadiance *= lit;`);
  };
  return m;
}

/** A soft box for the reflections: bright in the middle, fading to its edges. */
export function softbox(): THREE.CanvasTexture {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d")!, r = g.createRadialGradient(32, 32, 2, 32, 32, 34);
  r.addColorStop(0, "#fff"); r.addColorStop(0.45, "#c4c4c4"); r.addColorStop(1, "#000");
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

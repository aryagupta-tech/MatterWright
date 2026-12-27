import * as THREE from "three";

/**
 * What makes the model read as a made object: a fine moulded grain, soft
 * darkening where surfaces meet, and glass over the display. Everything here is
 * made in code when the model loads. None of it changes a shape.
 */
export interface Look {
  /** Height of the closed model seen from above. */
  height: { value: THREE.Texture | null };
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

export const newLook = (): Look => ({ height: { value: null }, field: { value: new THREE.Vector3(0, 0, 1) }, shade: { value: 0 }, grain: { value: grainTexture() }, tooth: { value: 1 } });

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
    Object.assign(s.uniforms, { uHeight: look.height, uField: look.field, uShade: look.shade, uGrain: look.grain, uTooth: look.tooth });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vMm; varying vec3 vOwn; varying vec3 vAt; varying vec3 vUpN;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvMm = position * 1000.0; vOwn = normal; vAt = (modelMatrix * vec4(position, 1.0)).xyz; vUpN = mat3(modelMatrix) * normal;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vMm; varying vec3 vOwn; varying vec3 vAt; varying vec3 vUpN;
uniform sampler2D uHeight, uGrain; uniform vec3 uField; uniform float uShade, uTooth; uniform mat3 normalMatrix;
const vec4 TAPS[${TAPS}] = vec4[](${KERNEL});
float openness(vec3 at, vec3 n) {
  float hidden = 0.0, total = 0.0;
  for (int i = 0; i < ${TAPS}; i++) {
    vec3 d = TAPS[i].xyz; float k = dot(d, n); if (k < 0.0) { d = -d; k = -k; }
    vec3 p = at + n * 0.002 + d * TAPS[i].w;
    float h = texture2D(uHeight, (p.xz - uField.xy) / uField.z + 0.5).r, w = 0.25 + k;
    hidden += w * max(smoothstep(0.0, 0.35 * TAPS[i].w + 0.004, h - p.y), 0.45 * (1.0 - smoothstep(-0.02, 0.012, p.y)));
    total += w;
  }
  return 1.0 - hidden / total;
}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
${printed ? `vec3 gw = pow(abs(normalize(vOwn)), vec3(4.0)); gw /= gw.x + gw.y + gw.z;
vec3 gx = texture2D(uGrain, vMm.yz / 34.0).xyz * 2.0 - 1.0, gy = texture2D(uGrain, vMm.xz / 34.0).xyz * 2.0 - 1.0, gz = texture2D(uGrain, vMm.xy / 34.0).xyz * 2.0 - 1.0;
roughnessFactor = clamp(roughnessFactor + 0.16 * uTooth * dot(gw, vec3(gx.z, gy.z, gz.z)), 0.08, 1.0);` : ""}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
${printed ? "normal = normalize(normal - normalMatrix * (gw.x * vec3(0.0, gx.xy) + gw.y * vec3(gy.x, 0.0, gy.y) + gw.z * vec3(gz.xy, 0.0)) * 0.2 * uTooth);" : ""}`)
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>
if (uShade > 0.0) {
  float open = openness(vAt, normalize(vUpN)); open = mix(1.0, clamp(open * 1.12, 0.0, 1.0), uShade);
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
  const target = new THREE.WebGLRenderTarget(1024, 1024, { format: THREE.RedFormat, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  const paint = new THREE.ShaderMaterial({ side: THREE.DoubleSide, vertexShader: "varying float vY; void main() { vec4 p = modelMatrix * vec4(position, 1.0); vY = p.y; gl_Position = projectionMatrix * viewMatrix * p; }", fragmentShader: "varying float vY; void main() { gl_FragColor = vec4(vY, 0.0, 0.0, 1.0); }" });
  const cam = new THREE.OrthographicCamera(side / 2, -side / 2, side / 2, -side / 2, 0, 20);
  // Mirrored on purpose: image right is world +x and image up is world +z, so a texture coordinate is simply (x, z) scaled.
  cam.up.set(0, 0, 1); cam.position.set(c.x, 10, c.z); cam.lookAt(c.x, 0, c.z); cam.updateMatrixWorld(true);
  const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  root.traverse((o) => { if (o instanceof THREE.Mesh) { swapped.push([o, o.material]); o.material = paint; } });
  const was = gl.getRenderTarget(), colour = gl.getClearColor(new THREE.Color()), alpha = gl.getClearAlpha(), auto = gl.shadowMap.autoUpdate;
  gl.shadowMap.autoUpdate = false; gl.setRenderTarget(target); gl.setClearColor(0x000000, 1); gl.clear(); gl.render(root, cam);
  gl.setRenderTarget(was); gl.setClearColor(colour, alpha); gl.shadowMap.autoUpdate = auto;
  for (const [o, m] of swapped) o.material = m;
  paint.dispose();
  look.height.value = target.texture; look.field.value.set(c.x, c.z, side);
  return () => { look.height.value = null; look.shade.value = 0; target.dispose(); };
}

/** Where the key light stands, seen from the device. */
export const KEY = new THREE.Vector3(-3.6, 5.2, -1.4);

/**
 * The shadow on the desk, worked out once from the measured heights: how much
 * of a large lamp and of the open sky each point still sees. So it is dark and
 * sharp where the device stands and gets wider and fainter further out.
 */
export function deskShadow(gl: THREE.WebGLRenderer, look: Look, height: number): { map: THREE.Texture; size: number; free: () => void } {
  const LAMP = 48, SKY = 48, size = look.field.value.z + 1.6, n = 512;
  const key = KEY.clone().normalize(), side = new THREE.Vector3(0, 1, 0).cross(key).normalize(), up = key.clone().cross(side);
  const golden = Math.PI * (3 - Math.sqrt(5)), rays: THREE.Vector4[] = [];
  for (let i = 0; i < LAMP; i++) { const a = i * golden, r = 0.3 * Math.sqrt((i + 0.5) / LAMP); const d = key.clone().addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize(); rays.push(new THREE.Vector4(d.x, d.y, d.z, 0.5 / LAMP)); }
  for (let i = 0; i < SKY; i++) { const a = i * golden, r = Math.sqrt((i + 0.5) / SKY); rays.push(new THREE.Vector4(Math.cos(a) * r, Math.sqrt(1 - r * r), Math.sin(a) * r, 0.5 / SKY)); }
  const target = new THREE.WebGLRenderTarget(n, n, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false });
  const paint = new THREE.ShaderMaterial({
    uniforms: { uHeight: look.height, uField: look.field, uRays: { value: rays }, uSize: { value: size }, uTop: { value: height } }, depthTest: false,
    vertexShader: "varying vec2 vUv2; void main() { vUv2 = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `varying vec2 vUv2; uniform sampler2D uHeight; uniform vec3 uField; uniform vec4 uRays[${LAMP + SKY}]; uniform float uSize, uTop;
void main() {
  vec2 at = (vUv2 - 0.5) * uSize; float dark = 0.0;
  for (int i = 0; i < ${LAMP + SKY}; i++) {
    vec3 d = uRays[i].xyz; float far = min(uTop / max(d.y, 0.05), 1.6), hit = 0.0;
    for (int k = 0; k < 14; k++) {
      float s = far * pow((float(k) + 0.6) / 14.0, 1.7); vec2 q = (at + d.xz * s) / uField.z + 0.5;
      if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) continue;
      hit = max(hit, smoothstep(0.0, 0.015 + 0.3 * s, texture2D(uHeight, q).r - d.y * s + 0.06 * s));
    }
    dark += hit * uRays[i].w;
  }
  gl_FragColor = vec4(vec3(1.0), smoothstep(0.012, 1.0, dark) * 0.35 + 0.65 * max(dark - 0.012, 0.0));
}`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), paint); quad.frustumCulled = false;
  const was = gl.getRenderTarget();
  gl.setRenderTarget(target); gl.render(quad, new THREE.Camera()); gl.setRenderTarget(was);
  quad.geometry.dispose(); paint.dispose();
  return { map: target.texture, size, free: () => target.dispose() };
}

/**
 * The display behind its glass. With a picture it is switched on; without one
 * it stays dark. Pixels are drawn as separate dots once they are large enough
 * on the page to tell apart.
 */
export function panel(picture: THREE.Texture | null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ name: "screen", color: "#050608", roughness: 0.09, metalness: 0, envMapIntensity: 0.45 });
  if (!picture) return m;
  picture.magFilter = picture.minFilter = THREE.LinearFilter; picture.generateMipmaps = false; picture.colorSpace = THREE.SRGBColorSpace;
  m.emissive.set("#dcebff"); m.emissiveIntensity = 1.05; m.emissiveMap = picture;
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace("#include <emissivemap_fragment>", `
vec2 res = vec2(textureSize(emissiveMap, 0)), at = vEmissiveMapUv * res, wide = max(fwidth(at), vec2(1e-4));
vec2 cell = floor(at - 0.5) + 0.5, part = clamp((at - cell - 0.5) / wide + 0.5, 0.0, 1.0);
vec3 lit = texture2D(emissiveMap, (cell + part) / res).rgb;
vec2 dot2 = vEmissiveMapUv * vec2(128.0, 64.0), dw = fwidth(dot2), edge = abs(fract(dot2) - 0.5);
vec2 gap = 1.0 - smoothstep(0.42 - dw * 0.5, 0.42 + dw * 0.5 + 0.02, edge);
lit *= mix(1.0, gap.x * gap.y, 0.8 * (1.0 - smoothstep(0.12, 0.45, max(dw.x, dw.y))));
totalEmissiveRadiance *= lit;`);
  };
  m.customProgramCacheKey = () => "look-panel";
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

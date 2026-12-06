import * as THREE from 'three'
import { smoothstep } from '@/core/math'
import type { DerivedState, Vec3 } from '@/types'
import { enuToThreeVector3 } from './adapters'
import { tileableNoiseTexture } from './textures'

export interface ReentryAppearance {
  intensity: number
  warmth: number
  ablation: number
}

export const REENTRY_IONIZATION_START = 12_000

export function reentryAppearance(
  { heatFlux = 0, dynamicPressure, altitude }: Pick<DerivedState, 'heatFlux' | 'altitude' | 'dynamicPressure'>,
  heat: number,
): ReentryAppearance {
  const ionization = smoothstep(REENTRY_IONIZATION_START, 115_000, heatFlux)
  if (heat <= 0 || ionization === 0) return { intensity: 0, warmth: 0, ablation: 0 }

  // 默认轨迹热流峰值在 70 km / 1.9 kPa，60–55 km 则降至 169–132 kW/m²、升至 3.7–4.7 kPa。
  const compression = smoothstep(250, 2600, dynamicPressure)
  const thinAir = 0.16 + 0.84 * smoothstep(8, 1100, dynamicPressure)
  const warmth = smoothstep(35_000, 125_000, heatFlux)
    * (0.34 + 0.66 * compression)
    * (1 - 0.30 * smoothstep(58_000, 86_000, altitude))
  return {
    intensity: ionization * thinAir * (0.46 + 0.34 * Math.sqrt(heat) + 0.20 * compression),
    warmth,
    ablation: smoothstep(0.18, 0.58, heat) * (0.45 + 0.55 * compression),
  }
}

const DEFAULT_FLOW = new THREE.Vector3(0, 0.35, 0.94).normalize()

/** +uAirDir 指向机体相对气流的上游，尾迹向反方向延伸。 */
export function localReentryFlow(
  enuVelocity: Vec3, bodyOrientation: THREE.Quaternion, out: THREE.Vector3, inverse: THREE.Quaternion,
): void {
  enuToThreeVector3(enuVelocity, out)
  if (out.lengthSq() < 1) out.copy(DEFAULT_FLOW)
  else out.normalize().applyQuaternion(inverse.copy(bodyOrientation).conjugate())
}

/** 瓦缝沿用原色贴图的细节，热辐射只加在隔热瓦材质上。 */
export function heatShieldEmission(
  material: THREE.MeshStandardMaterial, heat: { value: number }, airDir: THREE.Vector3, flap?: THREE.Vector4,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHeat = heat
    shader.uniforms.uAirDir = { value: airDir }
    shader.uniforms.uFlapShape = { value: flap ?? new THREE.Vector4() }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTilePos;\nvarying vec3 vTileNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTilePos = position;\nvTileNormal = objectNormal;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uHeat;
uniform vec3 uAirDir;
uniform vec4 uFlapShape;
varying vec3 vTilePos;
varying vec3 vTileNormal;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
if (uHeat > 0.0) {
  vec3 tileNormal = normalize(vTileNormal);
  float incidence = smoothstep(0.06, 0.98, dot(tileNormal, uAirDir));
  float center = smoothstep(0.15, 0.98, tileNormal.z);
  float nose = smoothstep(38.0, 50.5, vTilePos.y);
  float hotSpot = 0.48 * center + 0.52 * nose;
  if (uFlapShape.w > uFlapShape.z) {
    // 在铰链和机头侧前缘附近形成局部驻点，背风板面保持黑色。
    float span = clamp((vTilePos.y - uFlapShape.z) / (uFlapShape.w - uFlapShape.z), 0.0, 1.0);
    float rootDistance = abs(vTilePos.x - mix(uFlapShape.x, uFlapShape.y, span));
    float root = 1.0 - smoothstep(0.05, 0.95, rootDistance);
    float leading = smoothstep(0.72, 1.0, span);
    incidence *= smoothstep(0.0, 0.8, tileNormal.z);
    hotSpot = max(0.81 * leading, root);
  }
  float temperature = uHeat * incidence * (0.52 + 0.48 * hotSpot);
  vec3 radiation = mix(vec3(0.34, 0.014, 0.004), vec3(2.8, 0.46, 0.045),
    smoothstep(0.07, 0.64, temperature));
  radiation = mix(radiation, vec3(5.1, 2.45, 0.95), smoothstep(0.57, 0.93, temperature));
  float joints = mix(0.62, 1.0, smoothstep(0.006, 0.034, diffuseColor.r));
  totalEmissiveRadiance += radiation * temperature * joints;
}`)
  }
}

type Layer = 'BOW_SHOCK' | 'PRIMARY_TRAIL' | 'WRAP_SHEATH' | 'FLAP_WAKE'

// 轴向参数对应真实鼻锥/筒身轮廓。尾迹从两侧肩线起步，每侧单独划分，避免跨过船体的三角面。
function envelopeGeometry(layer: Layer, length: number, radiusAt: (y: number) => number): THREE.BufferGeometry {
  const columns = layer === 'BOW_SHOCK' ? 48 : 36
  const rows = 96
  const sides = layer === 'BOW_SHOCK' ? [1] : [-1, 1]
  const vertices: number[] = [], coordinates: number[] = [], indices: number[] = []
  for (const side of sides) {
    const base = vertices.length / 3
    for (let row = 0; row <= rows; row++) {
      const v = row / rows
      const y = THREE.MathUtils.lerp(0, length, v)
      const radius = radiusAt(y)
      for (let column = 0; column <= columns; column++) {
        vertices.push(side, y, radius)
        coordinates.push(column / columns, v)
        if (row === rows || column === columns) continue
        const a = base + row * (columns + 1) + column
        const b = a + columns + 1
        indices.push(a, a + 1, b, b, a + 1, b + 1)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(coordinates, 2))
  geometry.setIndex(indices)
  return geometry
}

const PLASMA_VERTEX = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform vec3 uAirDir;
uniform float uIntensity;
uniform float uWarmth;
uniform float uTime;
#ifdef FLAP_WAKE
uniform mat4 uFlap;
#endif
varying vec3 vViewPosition;
varying vec2 vUv;
varying float vSide;
varying float vIncidence;

void main() {
  vUv = uv;
  vSide = position.x;
  vIncidence = 1.0;
  vec3 p;
#ifdef FLAP_WAKE
  vec3 front = mat3(uFlap) * vec3(0.0, 0.0, 1.0);
  vIncidence = smoothstep(0.02, 0.75, dot(front, uAirDir));
  vec3 edge = (uFlap * vec4(position, 1.0)).xyz;
  float bulge = sin(3.14159 * uv.x) * sin(3.14159 * uv.y);
  p = edge - uAirDir * (0.35 + (8.0 + 9.0 * uIntensity) * uv.x)
    + front * (0.25 + bulge * (1.2 + 0.27 * sin(uv.y * 12.0 - uv.x * 11.0 + uTime * 4.1)));
#else
  vec2 crossflow = uAirDir.xz;
  vec3 wind = dot(crossflow, crossflow) > 1e-5
    ? normalize(vec3(crossflow.x, 0.0, crossflow.y)) : vec3(0.0, 0.0, 1.0);
  vec3 lateral = vec3(wind.z, 0.0, -wind.x);
  float radius = position.z;
  vec3 axis = vec3(0.0, position.y, 0.0);
#ifdef BOW_SHOCK
  float angle = (uv.x - 0.5) * 3.65;
  vec3 radial = cos(angle) * wind + sin(angle) * lateral;
  float tipScale = smoothstep(0.0, 2.2, radius);
  float standoff = (1.68 - 0.62 * uWarmth + 0.16 * uIntensity) * (0.48 + 0.52 * tipScale);
  float radialPad = mix(0.16, 0.62, tipScale);
  p = axis + radial * (radius + radialPad) + uAirDir * (standoff * (0.76 + 0.24 * cos(angle)));
#else
  float t = uv.x;
  float wave = sin(uv.y * 22.0 + vSide * 1.3 - t * 13.0 + uTime * 3.6);
  float bodyTaper = 0.18 + 0.82 * smoothstep(0.0, 3.2, radius);
  float endLengthScale = 0.42 + 0.58 * smoothstep(0.0, 0.14, uv.y) * (1.0 - smoothstep(0.82, 1.0, uv.y));
#ifdef WRAP_SHEATH
  float roll = mix(0.88, 1.92, smoothstep(0.08, 0.96, t));
  float crossWidth = (radius + (1.15 + 1.65 * sin(PI * t)) * bodyTaper + 0.22 * wave * t) * (1.0 - 0.14 * t);
  float wakeLength = (24.0 + 18.0 * uIntensity) * endLengthScale;
#else
  float roll = mix(0.90, 1.62, smoothstep(0.0, 0.65, t));
  float crossWidth = (radius + (0.38 + 0.78 * sin(PI * t)) * bodyTaper + 0.18 * wave * t) * (1.0 - 0.20 * t);
  float wakeLength = (13.0 + 15.0 * uIntensity) * endLengthScale;
#endif
  vec3 radial = cos(roll) * wind + vSide * sin(roll) * lateral;
  p = axis + radial * crossWidth - uAirDir * (wakeLength * t - 0.54 * bodyTaper);
#endif
#endif
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vViewPosition = mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`

const PLASMA_FRAGMENT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uNoise;
uniform float uIntensity;
uniform float uWarmth;
uniform float uTime;
varying vec3 vViewPosition;
varying vec2 vUv;
varying float vSide;
varying float vIncidence;

void main() {
  #include <logdepthbuf_fragment>
  // 视空间导数追随顶点变形，内外侧用同一条掠射曲线。
  vec3 normal = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  float rim = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 1.7);
  float nearFade = smoothstep(1.1, 8.0, length(vViewPosition));
  float x = vUv.x;
  float y = vUv.y;
  vec3 violet = vec3(0.45, 0.14, 0.72);
  vec3 magenta = vec3(1.55, 0.24, 0.48);
  vec3 deepOrange = vec3(3.0, 0.42, 0.08);
  vec3 orange = vec3(4.3, 0.92, 0.16);
  vec3 whiteHot = vec3(5.8, 3.2, 1.55);
  vec3 color;
  float opacity;
  float span = smoothstep(0.0, 0.15, y) * (1.0 - smoothstep(0.82, 0.99, y));
#ifdef BOW_SHOCK
  float angle = abs(2.0 * x - 1.0);
  float noseDistance = (y - 0.84) * 6.0;
  float nose = exp(-noseDistance * noseDistance);
  float core = (1.0 - smoothstep(0.17, 0.82, angle)) * (0.51 + 0.49 * nose);
  vec2 noiseUV = vec2(x * 0.55 + y * 0.28 - uTime * 0.36, y * 2.4 + uTime * 0.15);
  vec4 noise = texture2D(uNoise, noiseUV);
  float turbulence = 0.56 + 0.40 * noise.g + 0.28 * noise.a;
  vec3 ionTint = mix(violet, magenta, 0.65 + 0.30 * noise.b);
  vec3 hotShock = mix(deepOrange, mix(orange, whiteHot, core), 0.35 + 0.65 * core);
  color = mix(ionTint, hotShock, clamp(uWarmth * (0.58 + 0.55 * core), 0.0, 1.0));
  float bowSpan = smoothstep(0.0, 0.12, y) * (1.0 - smoothstep(0.88, 0.998, y));
  opacity = bowSpan * (1.0 - smoothstep(0.56, 1.0, angle))
    * (0.10 + 0.62 * rim + 0.36 * core * uWarmth) * turbulence;
#else
  // 高超声速细长拉丝噪声：沿流向极低频、横向高频，避免云团块感。
  vec2 stream = vec2(x * 0.42 - uTime * 1.45, y * 7.2 + sign(vSide) * 0.61);
  vec4 broad = texture2D(uNoise, stream * vec2(0.75, 0.72));
  vec4 fine = texture2D(uNoise, stream * vec2(1.75, 2.2) + vec2(0.0, broad.r * 0.08));
  float ribbons = 0.52 * broad.g + 0.48 * fine.b;
  float streak = smoothstep(0.42, 0.76, ribbons);
  float downstreamFade = smoothstep(0.0, 0.12, x) * pow(1.0 - smoothstep(0.18, 0.96, x), 1.85);
  float tailRim = rim * (1.0 - smoothstep(0.25, 0.86, x));
#ifdef WRAP_SHEATH
  vec3 sheathIon = mix(violet, magenta, 0.62 + 0.34 * broad.r);
  vec3 sheathWarm = mix(magenta, deepOrange, 0.42 * (1.0 - smoothstep(0.05, 0.62, x)));
  color = mix(sheathIon, sheathWarm, uWarmth * 0.72);
  opacity = span * downstreamFade * (0.015 + 0.34 * tailRim) * (0.36 + 0.68 * streak);
#else
  float head = 1.0 - smoothstep(0.06, 0.52, x);
  vec3 tailIon = mix(violet, magenta, 0.62 + 0.34 * broad.r);
  vec3 fireCore = mix(deepOrange, mix(orange, whiteHot, head * (0.38 + 0.54 * streak)), 0.35 + 0.65 * head);
  float fireMix = clamp(uWarmth * (1.08 - 0.72 * smoothstep(0.22, 0.90, x)), 0.0, 1.0);
  color = mix(tailIon, fireCore, fireMix);
#ifdef FLAP_WAKE
  // 襟翼尾迹用宽羽化曲线和拉丝噪声软化两侧边界，避免出现硬矩形片感。
  float flapFeather = pow(max(sin(PI * y), 0.0), 1.75);
  float flapTail = smoothstep(0.0, 0.15, x) * pow(1.0 - smoothstep(0.20, 0.95, x), 1.7);
  opacity = flapFeather * flapTail * (0.14 + 0.42 * tailRim) * (0.28 + 0.76 * streak) * vIncidence * 0.76;
#else
  opacity = span * downstreamFade * (0.18 + 0.48 * tailRim) * (0.30 + 0.74 * streak);
#endif
#endif
#endif
  gl_FragColor = vec4(color, opacity * uIntensity * nearFade);
}
`

export class ReentryPlasma {
  readonly group = new THREE.Group()
  private readonly noise = tileableNoiseTexture({ size: 128, seed: 233 })
  private readonly uniforms = {
    uAirDir: { value: DEFAULT_FLOW.clone() },
    uIntensity: { value: 0 },
    uWarmth: { value: 0 },
    uTime: { value: 0 },
    uNoise: { value: this.noise },
  }
  readonly flowDirLocal = this.uniforms.uAirDir.value
  private readonly meshes: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = []

  constructor(private readonly body: THREE.Group, length: number, radiusAt: (y: number) => number) {
    this.group.name = 'ship-reentry'
    this.add('BOW_SHOCK', 'ship-bow-shock', envelopeGeometry('BOW_SHOCK', length, radiusAt))
    this.add('PRIMARY_TRAIL', 'ship-plasma-trail', envelopeGeometry('PRIMARY_TRAIL', length, radiusAt))
    this.add('WRAP_SHEATH', 'ship-ion-sheath', envelopeGeometry('WRAP_SHEATH', length, radiusAt))
  }

  addFlapWake(pivot: THREE.Object3D, root: THREE.Vector3, tip: THREE.Vector3): void {
    const geometry = new THREE.PlaneGeometry(1, 1, 22, 12)
    const positions = geometry.getAttribute('position')
    const uv = geometry.getAttribute('uv')
    for (let i = 0; i < positions.count; i++) {
      const v = uv.getY(i)
      positions.setXYZ(i, THREE.MathUtils.lerp(root.x, tip.x, v), root.y, root.z)
    }
    // 每帧更新的铰链矩阵把该前缘与迎风法向带入机体坐标。
    this.add('FLAP_WAKE', 'ship-flap-wake', geometry, { uFlap: { value: pivot.matrix } })
  }

  private add(layer: Layer, name: string, geometry: THREE.BufferGeometry, uniforms?: { [key: string]: THREE.IUniform }): void {
    const material = new THREE.ShaderMaterial({
      defines: { [layer]: 1 },
      uniforms: { ...this.uniforms, ...uniforms },
      vertexShader: PLASMA_VERTEX,
      fragmentShader: PLASMA_FRAGMENT,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.visible = false
    mesh.frustumCulled = false // 包络由顶点着色器沿来流方向变形。
    mesh.renderOrder = 2
    this.group.add(mesh)
    this.meshes.push(mesh)
  }

  update(appearance: ReentryAppearance, dt: number): void {
    if (dt > 0) this.uniforms.uTime.value += dt
    this.uniforms.uIntensity.value = appearance.intensity
    this.uniforms.uWarmth.value = appearance.warmth
    const visible = appearance.intensity > 0
    for (const mesh of this.meshes) mesh.visible = visible
    if (visible && !this.group.parent) this.body.add(this.group)
    // Box3.setFromObject 也遍历隐藏对象，因此冷态时摘除特效节点。
    if (!visible) this.group.removeFromParent()
  }

  reset(time = 0): void {
    this.uniforms.uTime.value = time
    this.flowDirLocal.copy(DEFAULT_FLOW)
    this.update({ intensity: 0, warmth: 0, ablation: 0 }, 0)
  }

  dispose(): void {
    this.reset()
    for (const mesh of this.meshes) {
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    this.noise.dispose()
  }
}

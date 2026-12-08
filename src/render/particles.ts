/**
 * 粒子：起飞水汽云、上升尾迹烟、再入烧蚀、着陆扬尘/水汽、RCS 冷气与撞击特效。
 *
 * 单池、单 draw call：一个实例化四边形 + 每实例属性（位置/尺寸、颜色/透明度、
 * 旋转/种子），顶点着色器里做朝向相机的公告板。活粒子在数组前部紧密排列
 * （死粒子与末尾交换），`instanceCount` 只画活的那段。
 *
 * 两条约定（docs/12 §2）：
 *   - 伪随机走确定性 PRNG（mulberry32），`reset()` 时重新播种——同一次仿真每次
 *     重跑画面相同；
 *   - 粒子使用仿真步长，普通暂停时步长为 0，停机后的撞击尾效使用墙钟。
 */

import * as THREE from 'three'
import type { CompanionSnapshot, Phase } from '@/types'
import { CORN_RANCH_APRON_DROP, CORN_RANCH_TRENCH_HALF_EXTENT } from './cornRanchLayout'
import { tileableNoiseTexture } from './textures'
import type { PlumePropellant } from './vehicleModel'

export const MAX_PARTICLES = 4000
export type ImpactBurstKind = 'explosion' | 'hard' | 'splash'

export const PARTICLE_GLOW_COLORS: Record<PlumePropellant, readonly [number, number, number]> = {
  KEROSENE: [1.0, 0.55, 0.20],
  METHANE: [0.36, 0.68, 1.0],
  HYDROGEN: [0.72, 0.85, 1.0],
}

const IMPACT_GLOW_DURATION_S = 1.1
const IMPACT_GLOW_PEAK = 1.65

const IMPACT_BURSTS = {
  explosion: [
    // 火球、烟柱、飞散余烬。
    { count: 36, radius: 4, speed: [12, 30], rise: [7, 19], life: [0.45, 0.95], size: [3.5, 16],
      color: [new THREE.Color(0xffd89b), new THREE.Color(0xff7820)], alpha: 0.85, buoyancy: 5, drag: 0.6 },
    { count: 54, radius: 5, speed: [3, 11], rise: [5, 13], life: [1.8, 3.2], size: [4.5, 28],
      color: [new THREE.Color(0.10, 0.10, 0.10), new THREE.Color(0.22, 0.21, 0.20)], alpha: 0.61, buoyancy: 3.2, drag: 0.45 },
    { count: 28, radius: 3, speed: [15, 42], rise: [8, 26], life: [0.7, 1.5], size: [0.85, 0.2],
      color: [new THREE.Color(0xff9b3d), new THREE.Color(0xff4e18)], alpha: 0.92, buoyancy: -9.8, drag: 0.2 },
  ],
  splash: [
    // 抛物线水柱和贴近水面铺开的白雾。
    { count: 42, radius: 5, speed: [2, 12], rise: [12, 22], life: [1.2, 2.4], size: [1.8, 7],
      color: [new THREE.Color(0xffffff), new THREE.Color(0xbfdff8)], alpha: 0.68, buoyancy: -9.8, drag: 0.5 },
    { count: 33, radius: 8, speed: [12, 25], rise: [0.3, 1.5], life: [1, 2.4], size: [2.5, 15],
      color: [new THREE.Color(0xe8f7ff), new THREE.Color(0xb9d4e6)], alpha: 0.43, buoyancy: 0.15, drag: 0.75 },
  ],
  hard: [
    // 低矮的尘汽环和少量火星。
    { count: 33, radius: 4, speed: [8, 20], rise: [0.5, 3], life: [0.8, 1.8], size: [2.4, 10],
      color: [new THREE.Color(0xc8ad90), new THREE.Color(0xe5ebee)], alpha: 0.53, buoyancy: 0.6, drag: 0.8 },
    { count: 7, radius: 2.5, speed: [6, 16], rise: [4, 12], life: [0.8, 1.1], size: [0.65, 0.2],
      color: [new THREE.Color(0xffd89b), new THREE.Color(0xff7820)], alpha: 0.8, buoyancy: -9.8, drag: 0.35 },
  ],
} as const

/** 确定性 PRNG（mulberry32），输出 [0,1)。 */
export function createRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

export interface ReentryParticles {
  intensity: number
  downstream: THREE.Vector3
  emitters: readonly THREE.Vector3[]
}

/** 每帧喂给粒子系统的场景状态（全部是 Three 世界坐标）。 */
export interface ParticleContext {
  phase: Phase
  /** 粒子步长 (s)，包含倒计时和停机后的短暂尾效。 */
  dt: number
  /** 箭底（触地平面）世界坐标 */
  rocketBase: THREE.Vector3
  /** 箭体纵轴（机头方向）单位向量 */
  rocketAxis: THREE.Vector3
  enginesFiring: number
  throttle: number
  /** 箭体所在处的海拔 (m)，决定尾迹烟是否还在稠密大气里 */
  altitude: number
  rcsFiring: boolean
  /** RCS 羽流尺寸缩放（紧凑型亚轨道火箭按箭体尺度缩小）。 */
  rcsScale?: number
  /** RCS 喷口世界坐标与朝外方向（4 组） */
  rcsNozzles: ReadonlyArray<{ position: THREE.Vector3; direction: THREE.Vector3 }>
  /** 发射台中心世界坐标（y 为台面地面） */
  launchPad: THREE.Vector3
  /** 回收目标处的地面/甲板世界 y（场景原点处） */
  landingPad?: THREE.Vector3
  targetGroundY: number
  /** 着陆面是驳船甲板（白色水汽）还是陆地（黄褐尘土） */
  seaLanding: boolean
  reentry?: ReentryParticles
}

interface Emission {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  life: number
  startSize: number
  endSize: number
  r: number
  g: number
  b: number
  alpha: number
  /** 竖直浮力加速度 (m/s²)，水汽上升为正 */
  buoyancy: number
  /** 速度指数衰减率 (1/s) */
  drag: number
  reentryKind?: 1 | 2
  age?: number
}

const PARTICLE_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 iPositionSize;
attribute vec4 iColorAlpha;
attribute vec2 iSpin;
attribute vec4 iReentry;
uniform vec3 uGlowPosition;
uniform vec3 uGlowColor;
uniform float uGlowStrength;
uniform float uAmbient;
varying vec2 vUv;
varying vec4 vColor;
varying float vSeed;
varying float vReentry;

void main() {
  vUv = uv;
  vSeed = iSpin.y;
  vReentry = iReentry.w;
  // 尾焰给附近的烟汽补光，强度随到箭底的距离指数衰减。
  float glow = uGlowStrength * exp(-distance(iPositionSize.xyz, uGlowPosition) / 35.0);
  vColor = vec4(iColorAlpha.rgb * uAmbient + uGlowColor * glow, iColorAlpha.a);

  vec4 mvPosition = modelViewMatrix * vec4(iPositionSize.xyz, 1.0);
  float c = cos(iSpin.x);
  float s = sin(iSpin.x);
  vec2 corner = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
  if (vReentry > 0.0) {
    // 自发光粒子独立于烟尘的环境照度。火星沿视平面投影后的速度拉伸。
    vColor = iColorAlpha;
  }
  if (vReentry == 1.0) {
    vec2 velocity = (mat3(modelViewMatrix) * iReentry.xyz).xy;
    float extension = length(velocity) * 0.036;
    vec2 axis = extension > 0.01 ? normalize(velocity) : vec2(1.0, 0.0);
    mvPosition.xy += axis * position.x * (iPositionSize.w + extension)
      + vec2(-axis.y, axis.x) * position.y * iPositionSize.w;
  } else {
    #ifdef GROUND_DUST
      // 从侧面看，沙尘紧贴地面摊开；俯视时仍有完整的水平宽度。
      corner.y *= mix(1.0, 0.46, abs(viewMatrix[1].y));
    #endif
    mvPosition.xy += corner * iPositionSize.w;
  }
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uNoise;
varying vec2 vUv;
varying vec4 vColor;
varying float vSeed;
varying float vReentry;

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vUv - 0.5;
  if (vReentry == 1.0) {
    float core = (1.0 - smoothstep(0.08, 0.5, abs(p.y)))
      * smoothstep(0.0, 0.65, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));
    vec3 hotTip = mix(vColor.rgb, vColor.rgb * vec3(1.25, 1.65, 2.2), smoothstep(0.65, 0.92, vUv.x));
    gl_FragColor = vec4(hotTip, vColor.a * core);
    return;
  }
  // 团状外形：径向衰减被噪声揉出不规则的边缘
  float n = texture2D(uNoise, vUv * 0.6 + vSeed).g;
  float puff = 1.0 - smoothstep(0.12, 0.5, length(p) + (n - 0.5) * 0.28);
  // 伪光照：上半边亮、下半边暗，配合噪声给出体积感
  float shade = 0.72 + 0.35 * vUv.y + 0.25 * (n - 0.5);
  if (vReentry == 2.0) shade = 1.0;
  float alpha = puff * vColor.a;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor.rgb * shade, alpha);
}
`

function createParticleBillboards(capacity: number) {
  const quad = new THREE.PlaneGeometry(1, 1)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = quad.index
  geometry.setAttribute('position', quad.getAttribute('position'))
  geometry.setAttribute('uv', quad.getAttribute('uv'))
  const positionSize = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
  const colorAlpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
  const spin = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2)
  const reentryShape = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
  const attributes = [positionSize, colorAlpha, spin, reentryShape]
  for (const attribute of attributes) attribute.setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('iPositionSize', positionSize)
  geometry.setAttribute('iColorAlpha', colorAlpha)
  geometry.setAttribute('iSpin', spin)
  geometry.setAttribute('iReentry', reentryShape)
  geometry.instanceCount = 0

  const noise = tileableNoiseTexture({ size: 256, seed: 307 })
  const material = new THREE.ShaderMaterial({
    vertexShader: PARTICLE_VERTEX_SHADER,
    fragmentShader: PARTICLE_FRAGMENT_SHADER,
    uniforms: {
      uNoise: { value: noise },
      uGlowPosition: { value: new THREE.Vector3() },
      uGlowColor: { value: new THREE.Vector3(...PARTICLE_GLOW_COLORS.KEROSENE) },
      uGlowStrength: { value: 0 },
      uAmbient: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  // 实例散布在单位四边形的包围盒以外。
  mesh.frustumCulled = false
  return { mesh, positionSize, colorAlpha, spin, reentryShape, attributes, noise }
}

/** 载人舱反推时，一圈细沙先掠过地面，随后较慢的烟团从内侧抬升。 */
export function createCapsuleRetroDust() {
  const object = new THREE.Group()
  object.name = 'capsule-retro-dust'
  object.visible = false
  const count = 60
  const { mesh, positionSize, colorAlpha, spin, noise } = createParticleBillboards(count)
  mesh.material.defines.GROUND_DUST = 1
  mesh.geometry.instanceCount = count
  object.add(mesh)
  const random = createRandom(0xcaf5)
  const puffs = Array.from({ length: count }, (_, i) => {
    const layer = i % 3
    const angle = (i + random() * 0.8) * 2 * Math.PI / count
    const tint = random()
    colorAlpha.setXYZW(i, 0.52 + 0.22 * tint, 0.31 + 0.23 * tint, 0.18 + 0.16 * tint, 0)
    spin.setXY(i, random() * Math.PI * 2, random())
    return { x: Math.cos(angle), z: Math.sin(angle), layer, radius: 1.25 + random() * 0.65,
      speed: (12 - 3 * layer) * (0.8 + 0.4 * random()), life: 1.5 + layer * 0.5 + random() * 0.65,
      size: 1.2 + random() * 0.9, delay: 0.06 * layer + random() * 0.05 }
  })
  let ignitionTime: number | null = null
  let sampledAge: number | null = null
  return {
    object,
    update(snapshot: CompanionSnapshot | null, capsulePosition: THREE.Vector3, touchdownTailS = 0): void {
      if (!snapshot || (!snapshot.retroActive && snapshot.phase !== 'RETRO_CUSHION' && snapshot.phase !== 'TOUCHDOWN')) {
        ignitionTime = null
        sampledAge = null
        object.visible = false
        return
      }
      const t = snapshot.state.t
      if (ignitionTime === null || t < ignitionTime) {
        // 倍速或直接跳转可能越过不足一秒的点火脉冲；成功触地的首帧仍可还原沙尘。
        if (!snapshot.retroActive && snapshot.phase === 'TOUCHDOWN' && snapshot.outcome?.verdict !== 'SUCCESS') {
          object.visible = false
          return
        }
        ignitionTime = t - (snapshot.retroActive ? 0 : 0.3)
        object.position.copy(capsulePosition)
        object.position.y -= snapshot.altitudeAglM
      }
      const age = t - ignitionTime + (snapshot.phase === 'TOUCHDOWN' ? touchdownTailS : 0)
      object.visible = age < 3.4
      if (!object.visible || age === sampledAge) return
      sampledAge = age
      for (let i = 0; i < count; i++) {
        const p = puffs[i]!
        const a = Math.max(0, age + 0.045 - p.delay)
        const progress = Math.min(1, a / p.life)
        const travel = 1 - Math.exp(-a)
        const radius = p.radius + p.speed * travel
        const size = p.size * (0.55 + 2.5 * travel)
        positionSize.setXYZW(i, p.x * radius, 0.10 + (0.45 + p.layer * 0.85) * travel, p.z * radius, size)
        colorAlpha.setW(i, 0.56 * Math.min(1, 9 * a) * (1 - progress) ** 2)
      }
      positionSize.needsUpdate = true
      colorAlpha.needsUpdate = true
    },
    dispose(): void {
      mesh.geometry.dispose()
      mesh.material.dispose()
      noise.dispose()
    },
  }
}

export class ParticleSystem {
  readonly object: THREE.Mesh<THREE.InstancedBufferGeometry>

  private readonly geometry: THREE.InstancedBufferGeometry
  private readonly material: THREE.ShaderMaterial
  private readonly noise: THREE.DataTexture
  private readonly positionSize: THREE.InstancedBufferAttribute
  private readonly colorAlpha: THREE.InstancedBufferAttribute
  private readonly spin: THREE.InstancedBufferAttribute
  private readonly reentryShape: THREE.InstancedBufferAttribute
  private readonly instanceAttributes: readonly THREE.InstancedBufferAttribute[]

  // 每粒子状态（结构数组）
  private readonly px: Float32Array
  private readonly py: Float32Array
  private readonly pz: Float32Array
  private readonly vx: Float32Array
  private readonly vy: Float32Array
  private readonly vz: Float32Array
  private readonly age: Float32Array
  private readonly life: Float32Array
  private readonly size0: Float32Array
  private readonly size1: Float32Array
  private readonly color: Float32Array
  private readonly alpha0: Float32Array
  private readonly buoyancy: Float32Array
  private readonly drag: Float32Array
  private readonly spinRate: Float32Array
  private readonly followsRocket: Uint8Array
  private readonly landingDust: Uint8Array
  private readonly reentryKind: Uint8Array
  private readonly sourceIndex: Uint8Array
  private emissionSource = 0
  private reentryActive = false
  private readonly rcsRight = new THREE.Vector3()
  private readonly rcsUp = new THREE.Vector3()
  private readonly lastRocketBase = new THREE.Vector3()
  private readonly engineGlowColor = new THREE.Vector3(1.0, 0.55, 0.20)
  private propellant: PlumePropellant = 'KEROSENE'
  private readonly impactGlowPos = new THREE.Vector3()
  private impactGlowStrength = 0
  private impactGlowTimer = 0
  private impactTailRemainingS = 0
  private count = 0

  private random = createRandom(0x5eed)
  /** 每个发射源的小数生成量累加器（按速率 × dt 生成，余数留到下一帧） */
  private readonly carry = new Map<string, number>()

  constructor(private readonly maxParticles = MAX_PARTICLES) {
    this.sourceIndex = new Uint8Array(maxParticles)
    this.px = new Float32Array(maxParticles)
    this.py = new Float32Array(maxParticles)
    this.pz = new Float32Array(maxParticles)
    this.vx = new Float32Array(maxParticles)
    this.vy = new Float32Array(maxParticles)
    this.vz = new Float32Array(maxParticles)
    this.age = new Float32Array(maxParticles)
    this.life = new Float32Array(maxParticles)
    this.size0 = new Float32Array(maxParticles)
    this.size1 = new Float32Array(maxParticles)
    this.color = new Float32Array(maxParticles * 3)
    this.alpha0 = new Float32Array(maxParticles)
    this.buoyancy = new Float32Array(maxParticles)
    this.drag = new Float32Array(maxParticles)
    this.spinRate = new Float32Array(maxParticles)
    this.followsRocket = new Uint8Array(maxParticles)
    this.landingDust = new Uint8Array(maxParticles)
    this.reentryKind = new Uint8Array(maxParticles)
    const batch = createParticleBillboards(maxParticles)
    this.object = batch.mesh
    this.geometry = batch.mesh.geometry
    this.material = batch.mesh.material
    this.noise = batch.noise
    this.positionSize = batch.positionSize
    this.colorAlpha = batch.colorAlpha
    this.spin = batch.spin
    this.reentryShape = batch.reentryShape
    this.instanceAttributes = batch.attributes
    this.object.name = 'particles'
  }

  /**
   * 环境照度系数：粒子不走场景光照，颜色是按白天整定的固定值，夜间不压下来的话
   * 一团团白汽会在黑夜里自己发亮。发动机补光独立于环境照度。
   */
  setAmbientLevel(level: number): void {
    this.material.uniforms.uAmbient!.value = level
  }

  setGlowColor(r: number, g: number, b: number): void {
    this.engineGlowColor.set(r, g, b)
    if (this.impactGlowTimer === 0) this.material.uniforms.uGlowColor!.value.copy(this.engineGlowColor)
  }

  setPropellant(propellant: PlumePropellant): void {
    this.propellant = propellant
    this.setGlowColor(...PARTICLE_GLOW_COLORS[propellant])
  }

  triggerImpactBurst(origin: THREE.Vector3, kind: ImpactBurstKind): void {
    this.impactTailRemainingS = 3.5
    if (kind === 'explosion') {
      this.impactGlowPos.copy(origin)
      this.impactGlowTimer = IMPACT_GLOW_DURATION_S
      this.impactGlowStrength = IMPACT_GLOW_PEAK
    }

    const { lerp } = THREE.MathUtils
    for (const burst of IMPACT_BURSTS[kind]) {
      this.emit('impact', burst.count, 1, () => {
        const angle = this.random() * Math.PI * 2
        const x = Math.cos(angle), z = Math.sin(angle)
        const radius = this.random() * burst.radius
        const speed = lerp(burst.speed[0], burst.speed[1], this.random())
        const tint = this.random()
        const [light, dark] = burst.color
        return {
          x: origin.x + x * radius,
          y: origin.y + this.random() * burst.radius * 0.5,
          z: origin.z + z * radius,
          vx: x * speed,
          vy: lerp(burst.rise[0], burst.rise[1], this.random()),
          vz: z * speed,
          life: lerp(burst.life[0], burst.life[1], this.random()),
          startSize: burst.size[0],
          endSize: burst.size[1] * (0.85 + this.random() * 0.3),
          r: lerp(light.r, dark.r, tint),
          g: lerp(light.g, dark.g, tint),
          b: lerp(light.b, dark.b, tint),
          alpha: burst.alpha,
          buoyancy: burst.buoyancy,
          drag: burst.drag,
        }
      })
    }
  }

  hasTransientEffects(): boolean {
    return this.impactTailRemainingS > 0
  }

  /** 当前活粒子数（供单测与性能观测）。 */
  get liveCount(): number {
    return this.count
  }

  reset(): void {
    this.count = 0
    this.reentryActive = false
    this.random = createRandom(0x5eed)
    this.carry.clear()
    this.geometry.instanceCount = 0
    this.impactTailRemainingS = this.impactGlowTimer = this.impactGlowStrength = 0
    this.material.uniforms.uGlowColor!.value.copy(this.engineGlowColor)
    this.material.uniforms.uGlowStrength!.value = 0
  }

  update(context: ParticleContext, impactTailOnly = false): void {
    const dt = context.dt
    const endedReentry = this.reentryActive && !context.reentry
    if (endedReentry) {
      this.carry.delete('reentry')
      let i = 0
      while (i < this.count) {
        if (this.reentryKind[i]) this.swapRemove(i)
        else i++
      }
    }
    this.reentryActive = context.reentry !== undefined
    if (dt > 0) {
      if (!impactTailOnly) this.emitAll(context)
      this.advanceImpact(dt)
      if (context.phase === 'TOUCHDOWN' || context.phase === 'FAILED') {
        // 保留当前透明度与尺寸，将近地扬尘的剩余寿命压进接触缓冲窗口。
        for (let i = 0; i < this.count; i++) {
          const remaining = this.life[i]! - this.age[i]!
          if (this.landingDust[i] && remaining > 1.4) {
            const ratio = 1.4 / remaining
            this.life[i]! *= ratio
            this.age[i]! *= ratio
            this.landingDust[i] = 0
          }
        }
      }
      this.integrate(dt, impactTailOnly)
      if (!impactTailOnly && context.reentry && context.reentry.intensity > 0) this.emitReentry(context.reentry, context.rocketBase, dt)
    }
    if (dt > 0 || endedReentry || !this.lastRocketBase.equals(context.rocketBase)) this.upload(context.rocketBase)
    this.lastRocketBase.copy(context.rocketBase)
    this.updateGlow(context)
  }

  /** 上下文顺序在同一次飞行中固定，RCS 和生成量余数跟随各自的箭体。 */
  updateMulti(contexts: readonly ParticleContext[], impactTailOnly = false): void {
    const first = contexts[0]
    if (!first) return
    const dt = first.dt
    if (dt > 0) {
      this.advanceImpact(dt)
      this.integrate(dt, impactTailOnly)
      if (!impactTailOnly) {
        for (let i = 0; i < contexts.length; i++) {
          this.emissionSource = i
          this.emitAll(contexts[i]!, dt)
        }
        this.emissionSource = 0
      }
    }
    let strongest = first
    for (const source of contexts) {
      if (source.enginesFiring > 0 && (strongest.enginesFiring === 0 || source.throttle > strongest.throttle)) strongest = source
    }
    this.upload(first.rocketBase, contexts)
    this.updateGlow(strongest)
  }

  private advanceImpact(dt: number): void {
    if (this.impactTailRemainingS > 0) this.impactTailRemainingS = Math.max(0, this.impactTailRemainingS - dt)
    if (this.impactGlowTimer > 0) {
      this.impactGlowTimer = Math.max(0, this.impactGlowTimer - dt)
      this.impactGlowStrength = IMPACT_GLOW_PEAK * (this.impactGlowTimer / IMPACT_GLOW_DURATION_S) ** 2
    }
  }

  private updateGlow(context: ParticleContext): void {
    const { uGlowPosition, uGlowColor, uGlowStrength } = this.material.uniforms
    if (this.impactGlowTimer > 0) {
      uGlowPosition!.value.copy(this.impactGlowPos)
      uGlowColor!.value.set(1, 0.48, 0.14)
      uGlowStrength!.value = this.impactGlowStrength
    } else {
      uGlowPosition!.value.copy(context.rocketBase)
      uGlowColor!.value.copy(this.engineGlowColor)
      uGlowStrength!.value = context.enginesFiring > 0 ? 0.9 * context.throttle : 0
    }
  }

  // ------------------------------------------------------------
  // 发射源
  // ------------------------------------------------------------

  private emitAll(c: ParticleContext, dt = c.dt): void {
    const firing = c.enginesFiring > 0 && c.throttle > 0
    const hydrogen = this.propellant === 'HYDROGEN'
    const ascent = c.phase === 'LIFTOFF' || c.phase === 'PITCH_KICK' || c.phase === 'GRAVITY_TURN'
    const landing = c.phase === 'LANDING_BURN' || c.phase === 'LEG_DEPLOY'

    // 起飞水汽：导流槽两端出口 + 台面一圈。箭底离台面 300 m 内才有（尾焰够得着导流槽）
    const padDistance = c.rocketBase.distanceTo(c.launchPad)
    if (firing && (ascent || c.phase === 'PRELAUNCH') && padDistance < 300) {
      const strength = (1 - padDistance / 300) * (c.phase === 'PRELAUNCH' ? c.throttle : 1) * (hydrogen ? 1.55 : 1)
      for (const side of [-1, 1]) {
        this.emit(`trench${side}`, 55 * strength, dt, () => {
          const lateral = (this.random() - 0.5) * (hydrogen ? 1.8 * CORN_RANCH_TRENCH_HALF_EXTENT.x : 10)
          const outward = side * (14 + this.random() * 18)
          const rise = 3 + this.random() * 6
          const spread = (this.random() - 0.5) * 12
          return {
            x: c.launchPad.x + (hydrogen ? lateral : side * 36),
            y: c.launchPad.y + (hydrogen ? 0.18 - CORN_RANCH_APRON_DROP : 2),
            z: c.launchPad.z + (hydrogen ? side * CORN_RANCH_TRENCH_HALF_EXTENT.y : lateral),
            vx: hydrogen ? spread : outward,
            vy: rise,
            vz: hydrogen ? outward : spread,
            life: 9 + this.random() * 7,
            startSize: 6,
            endSize: 40 + this.random() * 20,
            r: hydrogen ? 1 : 0.93,
            g: hydrogen ? 1 : 0.93,
            b: hydrogen ? 1 : 0.94,
            alpha: 0.5,
            buoyancy: 0.6,
            drag: 0.25,
          }
        })
      }
      this.emit('padring', 30 * strength, dt, () => {
        const a = this.random() * Math.PI * 2
        const speed = 10 + this.random() * 12
        return {
          x: c.launchPad.x + Math.cos(a) * 6,
          y: c.launchPad.y + 1,
          z: c.launchPad.z + Math.sin(a) * 6,
          vx: Math.cos(a) * speed,
          vy: 2 + this.random() * 4,
          vz: Math.sin(a) * speed,
          life: 7 + this.random() * 5,
          startSize: 5,
          endSize: 28,
          r: hydrogen ? 1 : 0.9,
          g: hydrogen ? 1 : 0.9,
          b: hydrogen ? 1 : 0.9,
          alpha: 0.45,
          buoyancy: 0.5,
          drag: 0.35,
        }
      })
    }

    // 上升尾迹：稠密大气里（18 km 以下）沿弹道留下逐渐扩散的浅灰烟迹，原地不动
    if (firing && ascent && c.altitude < 18_000) {
      const thin = c.altitude / 18_000
      this.emit('trail', 28, dt, () => {
        const back = 6 + this.random() * 10
        return {
          x: c.rocketBase.x - c.rocketAxis.x * back + (this.random() - 0.5) * 3,
          y: c.rocketBase.y - c.rocketAxis.y * back + (this.random() - 0.5) * 3,
          z: c.rocketBase.z - c.rocketAxis.z * back + (this.random() - 0.5) * 3,
          vx: (this.random() - 0.5) * 2,
          vy: (this.random() - 0.5) * 2,
          vz: (this.random() - 0.5) * 2,
          life: 22 + this.random() * 8,
          startSize: 5,
          endSize: 30 + thin * 50,
          r: hydrogen ? 1 : 0.84,
          g: hydrogen ? 1 : 0.84,
          b: hydrogen ? 1 : 0.86,
          alpha: 0.38 * (1 - thin * 0.6),
          buoyancy: 0,
          drag: 0.5,
        }
      })
    }

    // 着陆扬尘/水汽：发动机点火、箭底离着陆面 60 m 内，从箭底正下方贴地径向扩散
    const heightAboveTarget = c.rocketBase.y - c.targetGroundY
    const nearTarget = Math.hypot(c.rocketBase.x - (c.landingPad?.x ?? 0), c.rocketBase.z - (c.landingPad?.z ?? 0)) < 500
    if (firing && landing && nearTarget && heightAboveTarget < 60) {
      const strength = 1 - Math.max(0, heightAboveTarget) / 60
      const [r, g, b] = c.seaLanding ? [0.9, 0.92, 0.95] : [0.74, 0.67, 0.56]
      // 速率、尺寸、不透明度都压着给：160/s × 0.5 时几百团 20 m 的烟叠成一整团
      // 不透明的棉花，盖住半条船（实机截图）
      this.emit('touchdown', 70 * strength, dt, () => {
        const a = this.random() * Math.PI * 2
        const speed = 18 + this.random() * 26
        return {
          x: c.rocketBase.x + Math.cos(a) * 2,
          y: c.targetGroundY + 0.6,
          z: c.rocketBase.z + Math.sin(a) * 2,
          vx: Math.cos(a) * speed,
          vy: 1 + this.random() * 3,
          vz: Math.sin(a) * speed,
          life: 2.5 + this.random() * 2,
          startSize: 2.5,
          endSize: 10 + this.random() * 6,
          r,
          g,
          b,
          alpha: 0.22,
          buoyancy: c.seaLanding ? 0.8 : 0.2,
          drag: 0.9,
        }
      })
    }

    // 短命冷气羽流以箭底为平移基准，高速飞行时仍从喷口连成锥形。
    if (c.rcsFiring) {
      const { lerp, smoothstep } = THREE.MathUtils
      const rcsScale = c.rcsScale ?? 1
      const highAlt = smoothstep(c.altitude, 2_000, 30_000)
      const rate = lerp(52, 150, highAlt) * Math.max(0.45, rcsScale)
      const startSize = lerp(0.55, 1.35, highAlt) * rcsScale
      const endSize = lerp(1.3, 8.2, highAlt) * rcsScale
      const lifeMin = lerp(0.18, 0.52, highAlt) * Math.max(0.55, rcsScale)
      const lifeVariation = lerp(0.10, 0.28, highAlt) * Math.max(0.55, rcsScale)
      const alpha = lerp(0.05, 0.12, highAlt) * Math.max(0.55, rcsScale)
      const speedMin = lerp(20, 26, highAlt) * Math.max(0.5, rcsScale)
      const coneSpread = lerp(0.04, 0.18, highAlt)
      const drag = lerp(2.5, 1.6, highAlt)
      c.rcsNozzles.forEach((nozzle, k) => {
        const { direction, position } = nozzle
        const right = this.rcsRight.set(0, 1, 0)
        if (Math.abs(direction.y) > 0.9) right.set(1, 0, 0)
        right.cross(direction).normalize()
        const up = this.rcsUp.crossVectors(direction, right)
        this.emit(`rcs${k}`, rate, dt, () => {
          const speed = speedMin + this.random() * 12
          const angle = this.random() * Math.PI * 2
          const spread = Math.sqrt(this.random()) * speed * coneSpread
          const lateral = Math.cos(angle) * spread
          const vertical = Math.sin(angle) * spread
          return {
            x: position.x - c.rocketBase.x,
            y: position.y - c.rocketBase.y,
            z: position.z - c.rocketBase.z,
            vx: direction.x * speed + right.x * lateral + up.x * vertical,
            vy: direction.y * speed + right.y * lateral + up.y * vertical,
            vz: direction.z * speed + right.z * lateral + up.z * vertical,
            life: lifeMin + this.random() * lifeVariation,
            startSize,
            endSize,
            r: 0.95,
            g: 0.97,
            b: 1,
            alpha,
            buoyancy: 0,
            drag,
          }
        }, true)
      })
    }
  }

  private emitReentry(source: ReentryParticles, base: THREE.Vector3, dt: number): void {
    if (!source.emitters.length) return
    this.emit('reentry', 220 * source.intensity, Math.min(dt, 0.22), () => {
      const emitter = source.emitters[Math.floor(this.random() * source.emitters.length)]!
      const spark = this.random() < 0.78
      const tint = this.random()
      const speed = spark ? 52 + 58 * this.random() : 28 + 24 * this.random()
      const vx = source.downstream.x * speed + (this.random() - 0.5) * 11
      const vy = source.downstream.y * speed + (this.random() - 0.5) * 11
      const vz = source.downstream.z * speed + (this.random() - 0.5) * 11
      const life = spark ? 0.28 + 0.36 * this.random() : 0.38 + 0.36 * this.random()
      const age = this.random() * Math.min(dt, life * 0.85)
      const size = spark ? 0.24 + 0.20 * this.random() : 0.34 + 0.36 * this.random()
      // 在本帧内错开发射时刻，倍速下也能看到短寿命火星。
      return {
        x: emitter.x - base.x + vx * age + (this.random() - 0.5) * 0.6,
        y: emitter.y - base.y + vy * age + (this.random() - 0.5) * 0.6,
        z: emitter.z - base.z + vz * age + (this.random() - 0.5) * 0.6,
        vx, vy, vz, life, age,
        startSize: size, endSize: size * (spark ? 0.35 : 2.1),
        r: spark ? 8.2 : 1.05 + 1.15 * tint,
        g: spark ? 2.1 + 3.0 * tint : 0.22 + 0.26 * tint,
        b: spark ? 0.32 + 0.95 * tint : 1.10 - 0.68 * tint,
        alpha: spark ? 0.94 : 0.34,
        buoyancy: 0, drag: spark ? 0.18 : 0.46,
        reentryKind: spark ? 1 : 2,
      }
    }, true)
  }

  /** 按速率 × dt 生成；小数部分累加到下一帧。池满时丢弃新粒子（老粒子先走完）。 */
  private emit(key: string, ratePerSecond: number, dt: number, make: () => Emission, followsRocket = false): void {
    const carryKey = this.emissionSource === 0 ? key : `${this.emissionSource}/${key}`
    const total = (this.carry.get(carryKey) ?? 0) + ratePerSecond * dt
    const n = Math.floor(total)
    this.carry.set(carryKey, total - n)
    for (let k = 0; k < n && this.count < this.maxParticles; k++) {
      const e = make()
      const i = this.count++
      this.sourceIndex[i] = this.emissionSource
      this.px[i] = e.x
      this.py[i] = e.y
      this.pz[i] = e.z
      this.vx[i] = e.vx
      this.vy[i] = e.vy
      this.vz[i] = e.vz
      this.age[i] = e.age ?? 0
      this.life[i] = e.life
      this.size0[i] = e.startSize
      this.size1[i] = e.endSize
      this.color[i * 3] = e.r
      this.color[i * 3 + 1] = e.g
      this.color[i * 3 + 2] = e.b
      this.alpha0[i] = e.alpha
      this.buoyancy[i] = e.buoyancy
      this.drag[i] = e.drag
      this.followsRocket[i] = Number(followsRocket)
      this.landingDust[i] = Number(key === 'touchdown')
      this.reentryKind[i] = e.reentryKind ?? 0
      this.spinRate[i] = (this.random() - 0.5) * 0.6
      this.spin.setXY(i, this.random() * Math.PI * 2, this.random())
    }
  }

  private integrate(dt: number, impactTailOnly: boolean): void {
    let i = 0
    while (i < this.count) {
      if (impactTailOnly && this.reentryKind[i]) {
        i++
        continue
      }
      this.age[i]! += dt
      if (this.age[i]! >= this.life[i]!) {
        this.swapRemove(i)
        continue
      }
      const damping = Math.exp(-this.drag[i]! * dt)
      this.vx[i]! *= damping
      this.vy[i] = this.vy[i]! * damping + this.buoyancy[i]! * dt
      this.vz[i]! *= damping
      this.px[i]! += this.vx[i]! * dt
      this.py[i]! += this.vy[i]! * dt
      this.pz[i]! += this.vz[i]! * dt
      this.spin.setX(i, this.spin.getX(i) + this.spinRate[i]! * dt)
      i++
    }
  }

  /** 用末尾的活粒子填补 i 位置，保持活粒子紧密排在数组前部。 */
  private swapRemove(i: number): void {
    const last = --this.count
    if (i === last) return
    this.sourceIndex[i] = this.sourceIndex[last]!
    this.px[i] = this.px[last]!
    this.py[i] = this.py[last]!
    this.pz[i] = this.pz[last]!
    this.vx[i] = this.vx[last]!
    this.vy[i] = this.vy[last]!
    this.vz[i] = this.vz[last]!
    this.age[i] = this.age[last]!
    this.life[i] = this.life[last]!
    this.size0[i] = this.size0[last]!
    this.size1[i] = this.size1[last]!
    this.color[i * 3] = this.color[last * 3]!
    this.color[i * 3 + 1] = this.color[last * 3 + 1]!
    this.color[i * 3 + 2] = this.color[last * 3 + 2]!
    this.alpha0[i] = this.alpha0[last]!
    this.buoyancy[i] = this.buoyancy[last]!
    this.drag[i] = this.drag[last]!
    this.followsRocket[i] = this.followsRocket[last]!
    this.landingDust[i] = this.landingDust[last]!
    this.reentryKind[i] = this.reentryKind[last]!
    this.spinRate[i] = this.spinRate[last]!
    this.spin.setXY(i, this.spin.getX(last), this.spin.getY(last))
  }

  private upload(base: THREE.Vector3, contexts?: readonly ParticleContext[]): void {
    this.geometry.instanceCount = this.count
    if (this.count === 0) return

    for (let i = 0; i < this.count; i++) {
      const t = this.age[i]! / this.life[i]!
      // 尺寸先快后慢地长大（膨胀的烟团），透明度淡入后线性淡出
      const grow = 1 - (1 - t) * (1 - t)
      const size = this.size0[i]! + (this.size1[i]! - this.size0[i]!) * grow
      const fade = Math.min(1, t * 8) * (1 - t)
      const rocketBase = contexts?.[this.sourceIndex[i]!]?.rocketBase ?? base
      const followsRocket = this.followsRocket[i]!
      this.positionSize.setXYZW(
        i,
        this.px[i]! + followsRocket * rocketBase.x,
        this.py[i]! + followsRocket * rocketBase.y,
        this.pz[i]! + followsRocket * rocketBase.z,
        size,
      )
      this.colorAlpha.setXYZW(i, this.color[i * 3]!, this.color[i * 3 + 1]!, this.color[i * 3 + 2]!, this.alpha0[i]! * fade)
      this.reentryShape.setXYZW(i, this.vx[i]!, this.vy[i]!, this.vz[i]!, this.reentryKind[i]!)
    }
    for (const attribute of this.instanceAttributes) {
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, this.count * attribute.itemSize)
      attribute.needsUpdate = true
    }
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
    this.noise.dispose()
  }
}

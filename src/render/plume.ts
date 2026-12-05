/**
 * 发动机尾焰 + 发动机光源（docs/12 §4 S7）。RCS 冷气由 particles.ts 的粒子表现。
 *
 * 尾焰是自写着色器的伪体积：一根单位圆筒在顶点着色器里按"沿轴距离 s"拉成尾焰
 * 外形，片元里叠沿轴亮度梯度、视角相关的软边、海平面马赫环与按仿真时间流动的
 * 湍流。外形与亮度由三个驱动量决定（语义与改造前一致）：
 *   - 节流 → 长度与亮度；
 *   - 大气密度 → 形状在"海平面紧凑锥 + 马赫环"与"真空大球状扩张"之间插值；
 *   - 点火台数 → 哪几台出焰（箭体的 `PlumeProfile.firingIndices`），台数多时单台减亮，
 *     免得多层加色叠成一片死白。
 * 喷口半径、长度范围、推进剂颜色都由箭体给出（`vehicleModel.ts::PlumeProfile`），
 * 本系统不认识具体箭型。核心亮度是 HDR（> 1），由 Bloom 晕开（docs/12 §3 HDR 约定）。
 */

import * as THREE from 'three'
import type { ActuatorState, DerivedState, EngineCount } from '@/types'
import { ATMOSPHERE } from '@/core/constants'
import { clamp, lerp } from '@/core/math'
import { vehicleSpec } from '@/vehicle/spec'
import type { PlumePropellant, VehicleModel } from './vehicleModel'
import { tileableNoiseTexture } from './textures'

// 以下均为渲染层视觉参数，不引自任何文档
const LENGTH_VACUUM_BOOST = 1.6
const SHUTDOWN_S = 0.18
const TEA_TEB_CORE = new THREE.Color(0.48, 1.0, 0.62)
const TEA_TEB_BODY = new THREE.Color(0.12, 0.92, 0.36)
const METHANE_FLASH_COLOR = new THREE.Color(0.75, 0.92, 1.0)
/** 海平面马赫环个数（沿尾焰全长） */
const MACH_DIAMOND_COUNT = 6

/**
 * 发动机光源：箭底一盏橙色点光，照亮发射台、甲板、着陆坪。强度 ∝ 节流 × √台数
 * （多台尾焰互相遮挡，总亮度不按台数线性涨）。单位是坎德拉，距地 30 m 时
 * 1500 cd 给出约 1.7 的照度——太阳是 4.5，白天能看出一层暖色，又不至于盖过太阳。
 */
const ENGINE_LIGHT_INTENSITY = 1500
const ENGINE_LIGHT_RANGE_M = 600

/** 猎鹰 9 号尾焰与仪表共用箭型规格里的喷口索引。 */
export const firingEngineIndices = vehicleSpec('FALCON9').firingNozzles

/** 猎鹰 9 号单台尾焰的亮度系数：台数越多单台越暗（加色叠加会把总亮度推得过高）。 */
export function perEngineIntensity(count: EngineCount): number {
  return count === 9 ? 0.55 : count === 3 ? 0.8 : 1
}

/** 尾焰系统只需要箭体的排气挂点与尾焰参数（超重顶上的飞船本体也能单独挂一套）。 */
export type PlumeSource = Pick<VehicleModel, 'plumeProfile' | 'getEngineExhaustMounts'>

const PLUME_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uLength;
uniform float uExitRadius;
uniform float uExpansion;
uniform float uDiamondCount;
varying float vS;
varying float vAngle;
varying vec3 vViewNormal;
varying vec3 vViewDir;

void main() {
  // 几何是 y ∈ [-1, 0] 的单位开口圆筒；s = 0 在喷口，s = 1 在尾端
  float s = -position.y;
  // 海平面：缓慢张开，马赫环处轻微收腰；真空：出口外迅速鼓成大泡
  // 海平面斜率 0.9：九台齐开时尾焰尾部合成一根比箭体还粗的火柱（起飞画面的标志外形）
  float seaShape = 1.0 + 0.9 * s - 0.08 * (1.0 - s) * (0.5 + 0.5 * cos(s * 6.2831853 * uDiamondCount));
  float vacuumShape = 1.0 + 7.0 * (1.0 - exp(-4.0 * s));
  float shape = mix(seaShape, vacuumShape, uExpansion);
  // 尾端收口，免得截面在尾部突然断掉
  shape *= mix(1.0, 0.55, smoothstep(0.8, 1.0, s));
  vec3 p = vec3(position.x * uExitRadius * shape, -s * uLength, position.z * uExitRadius * shape);

  vS = s;
  // CylinderGeometry 的周向 UV 从 +Z 向 +X 增长，重复采样自动跨过接缝。
  vAngle = 0.75 - uv.x;
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vec3 viewNormal = normalMatrix * vec3(position.x, 0.0, position.z);
  vViewNormal = viewNormal / max(length(viewNormal), 1e-5);
  vViewDir = -mvPosition.xyz / max(length(mvPosition.xyz), 1e-5);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`

const PLUME_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uIntensity;
uniform float uDiamondCount;
uniform float uDiamondStrength;
uniform float uTime;
uniform vec3 uCoreColor;
uniform vec3 uBodyColor;
uniform sampler2D uNoise;
varying float vS;
varying float vAngle;
varying vec3 vViewNormal;
varying vec3 vViewDir;

void main() {
  #include <logdepthbuf_fragment>
  // 视角软边：正对视线处最厚、轮廓处趋于 0——加色混合下近似一根发光的体积柱
  float normProduct = dot(vViewNormal, vViewNormal) * dot(vViewDir, vViewDir);
  float facing = clamp(abs(dot(vViewNormal, vViewDir)) * inversesqrt(max(normProduct, 1e-8)), 1e-5, 1.0);
  float body = pow(facing, 1.4);

  // 湍流：噪声沿轴向尾端流动（仿真时间驱动，暂停即冻结）
  float turbulence = texture2D(uNoise, vec2(vAngle * 2.0, vS * 2.5 - uTime * 3.0)).g;

  float tail = 1.0 - smoothstep(0.45, 1.0, vS);
  float core = exp(-vS * 8.0);
  float diamondCos = max(0.0, cos(vS * 6.2831853 * uDiamondCount));
  float d2 = diamondCos * diamondCos;
  float d4 = d2 * d2;
  float d8 = d4 * d4;
  float diamonds = d8 * d8 * (1.0 - vS) * uDiamondStrength;

  vec3 color = uBodyColor * tail * (0.55 + 0.7 * turbulence)
             + uCoreColor * (core * 2.5 + diamonds * 2.0);
  // 真空大泡又宽又薄：单位面积亮度按膨胀程度降下来——但不能降太多，高空再入燃烧
  // 的尾焰在实拍里是一团清晰可见的大火球（降到 0.35 时实机只剩一缕淡烟）
  color *= body * uIntensity;
  gl_FragColor = vec4(color, 1.0);
}
`

interface PlumeUniforms {
  [key: string]: THREE.IUniform
  uLength: THREE.IUniform<number>
  uExitRadius: THREE.IUniform<number>
  uExpansion: THREE.IUniform<number>
  uDiamondCount: THREE.IUniform<number>
  uDiamondStrength: THREE.IUniform<number>
  uIntensity: THREE.IUniform<number>
  uTime: THREE.IUniform<number>
  uCoreColor: THREE.IUniform<THREE.Color>
  uBodyColor: THREE.IUniform<THREE.Color>
  uNoise: THREE.IUniform<THREE.Texture>
}

// 颜色是线性 HDR：海平面煤油焰核心近白黄、主体橙；真空更淡、偏粉橙（稀薄环境下的煤油焰）
/**
 * 尾焰颜色：海平面与真空两端，按大气密度插值。煤油机海平面富燃燃烧，尾焰橙红、
 * 带烟炱；甲烷液氧几乎不出烟，海平面偏淡黄白，真空里是一层淡蓝紫的膨胀壳。
 */
const PLUME_COLORS: Record<
  PlumePropellant | 'BLUE_METHANE',
  { seaCore: THREE.Color; seaBody: THREE.Color; vacuumCore: THREE.Color; vacuumBody: THREE.Color }
> = {
  KEROSENE: {
    seaCore: new THREE.Color(1.0, 0.86, 0.6),
    seaBody: new THREE.Color(1.0, 0.42, 0.1),
    vacuumCore: new THREE.Color(1.0, 0.9, 0.8),
    vacuumBody: new THREE.Color(0.85, 0.55, 0.42),
  },
  METHANE: {
    seaCore: new THREE.Color(1.0, 0.92, 0.78),
    seaBody: new THREE.Color(1.0, 0.58, 0.26),
    vacuumCore: new THREE.Color(0.82, 0.86, 1.0),
    vacuumBody: new THREE.Color(0.42, 0.48, 0.95),
  },
  BLUE_METHANE: {
    seaCore: new THREE.Color(0.48, 0.69, 1.0),
    seaBody: new THREE.Color(0.17, 0.085, 0.76),
    vacuumCore: new THREE.Color(0.43, 0.55, 1.0),
    vacuumBody: new THREE.Color(0.26, 0.17, 0.80),
  },
}

export class PlumeSystem {
  private readonly geometry: THREE.CylinderGeometry
  private readonly noise: THREE.DataTexture
  private readonly plumeMeshes: THREE.Mesh[]
  private readonly plumeMaterials: THREE.ShaderMaterial[]
  private readonly flickerRow: Float32Array
  private readonly firingMasks: Uint8Array[]
  private readonly nozzleActive: Uint8Array
  private readonly ignitionAge: Float32Array
  private readonly shutdownAge: Float32Array
  private readonly lastThrottle: Float32Array
  private readonly lastLightEnvelope: Float32Array
  private lastSimTimeS: number | null = null
  private readonly engineLight: THREE.PointLight
  private readonly engineLightBaseColor: THREE.Color
  private readonly vehicle: PlumeSource

  constructor(vehicle: PlumeSource) {
    this.vehicle = vehicle
    this.geometry = new THREE.CylinderGeometry(1, 1, 1, 20, 24, true)
    this.geometry.translate(0, -0.5, 0)
    this.noise = tileableNoiseTexture({ size: 256, seed: 211 })

    // 原片元采样的纵坐标固定在 0.37。预插值蓝通道的两行，每台发动机每帧只需一次横向线性插值。
    const { width, height } = this.noise.image
    const data = this.noise.image.data!
    const row = 0.37 * height - 0.5
    const y = Math.floor(row)
    this.flickerRow = new Float32Array(width)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4 + 2
      this.flickerRow[x] = lerp(data[i]!, data[i + 4 * width]!, row - y) / 255
    }

    const exhaustMounts = vehicle.getEngineExhaustMounts()
    const { exitRadii, minLength, propellant, palette } = vehicle.plumeProfile
    const nozzleCount = exhaustMounts.length
    this.nozzleActive = new Uint8Array(nozzleCount)
    this.ignitionAge = new Float32Array(nozzleCount).fill(-1)
    this.shutdownAge = new Float32Array(nozzleCount).fill(-1)
    this.lastThrottle = new Float32Array(nozzleCount)
    this.lastLightEnvelope = new Float32Array(nozzleCount)
    // 一些箭型通过 slice 返回喷口索引，预先生成掩码以免切换台数时分配数组。
    this.firingMasks = Array.from({ length: nozzleCount + 1 }, (_, count) => {
      const mask = new Uint8Array(nozzleCount)
      for (const i of vehicle.plumeProfile.firingIndices(count)) mask[i] = 1
      return mask
    })
    // 顶点着色器拉伸几何。用最大真空焰长和半径包住所有挂点的局部尾焰，供视锥裁剪。
    const halfLength = vehicle.plumeProfile.maxLength * LENGTH_VACUUM_BOOST / 2
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, -halfLength, 0), Math.hypot(halfLength, 8 * Math.max(...exitRadii)))
    const colors = PLUME_COLORS[palette ?? propellant]
    this.plumeMeshes = []
    this.plumeMaterials = []
    exhaustMounts.forEach((mount, i) => {
      const uniforms: PlumeUniforms = {
        uLength: { value: minLength },
        uExitRadius: { value: exitRadii[i]! },
        uExpansion: { value: 0 },
        uDiamondCount: { value: MACH_DIAMOND_COUNT },
        uDiamondStrength: { value: 1 },
        uIntensity: { value: 1 },
        uTime: { value: 0 },
        uCoreColor: { value: colors.seaCore.clone() },
        uBodyColor: { value: colors.seaBody.clone() },
        uNoise: { value: this.noise },
      }
      const material = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: PLUME_VERTEX_SHADER,
        fragmentShader: PLUME_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(this.geometry, material)
      mesh.name = 'engine-plume'
      mesh.visible = false
      mount.add(mesh)
      this.plumeMeshes.push(mesh)
      this.plumeMaterials.push(material)
    })

    // 发动机光源常驻（强度为 0 时等于关闭）：灯的数量变化会让所有材质重新编译，
    // 每次点火/关机都会卡一帧
    this.engineLight = new THREE.PointLight(palette === 'BLUE_METHANE' ? 0x7a9fff : 0xffa860, 0, ENGINE_LIGHT_RANGE_M, 2)
    this.engineLightBaseColor = this.engineLight.color.clone()
    this.engineLight.position.y = -2
    exhaustMounts[0]!.add(this.engineLight)
  }

  reset(): void {
    this.nozzleActive.fill(0)
    this.ignitionAge.fill(-1)
    this.shutdownAge.fill(-1)
    this.lastThrottle.fill(0)
    this.lastLightEnvelope.fill(0)
    for (const mesh of this.plumeMeshes) mesh.visible = false
    this.engineLight.intensity = 0
    this.engineLight.color.copy(this.engineLightBaseColor)
    this.lastSimTimeS = null
  }

  update(derived: DerivedState, actuator: ActuatorState, simTimeS: number): void {
    const dt = this.lastSimTimeS === null ? null : simTimeS - this.lastSimTimeS
    const snap = dt === null || !Number.isFinite(dt) || dt < -1e-4 || dt > 1.5
    const stepS = snap ? 0 : Math.max(0, dt)
    this.lastSimTimeS = simTimeS
    const densityRatio = Number.isFinite(derived.airDensity) ? clamp(derived.airDensity / ATMOSPHERE.seaLevelDensity, 0, 1) : 0
    // 膨胀程度按密度的平方根插值：真空泡在 30~40 km 以上才真正鼓起来，海平面附近
    // 维持紧凑锥形
    const expansion = 1 - Math.sqrt(densityRatio)
    const throttle = Number.isFinite(actuator.throttleActual) ? clamp(actuator.throttleActual, 0, 1) : 0
    const time = Number.isFinite(simTimeS) ? simTimeS % 1000 : 0
    const profile = this.vehicle.plumeProfile
    const colors = PLUME_COLORS[profile.palette ?? profile.propellant]
    const length = lerp(profile.minLength, profile.maxLength, throttle) * lerp(LENGTH_VACUUM_BOOST, 1, densityRatio)
    const firingMask = this.firingMasks[actuator.enginesFiring]
    const intensity = (0.6 + 0.6 * throttle) * profile.perEngineIntensity(actuator.enginesFiring) * lerp(1, 0.65, expansion)
    const kerosene = profile.propellant === 'KEROSENE'
    const spoolS = kerosene ? 0.36 : 0.50
    const flashS = kerosene ? 0.22 : 0.20
    const staggerStepS = ((kerosene ? 0.14 : 0.18) - 0.03) / Math.max(1, this.plumeMeshes.length - 2)
    let lightPower = 0
    let flashTotal = 0
    let firingNozzles = 0

    for (let i = 0; i < this.plumeMeshes.length; i++) {
      const mesh = this.plumeMeshes[i]!
      const lit = throttle > 0 && firingMask?.[i] === 1
      const wasLit = this.nozzleActive[i] === 1
      this.nozzleActive[i] = lit ? 1 : 0
      const u = this.plumeMaterials[i]!.uniforms as PlumeUniforms
      const phase = time + i * 0.37 // 各台相位错开，免得多台同步闪烁

      if (!lit) {
        this.ignitionAge[i] = -1
        if (snap || !mesh.visible) {
          this.shutdownAge[i] = -1
          mesh.visible = false
          continue
        }
        const previousAge = wasLit ? 0 : this.shutdownAge[i]!
        this.shutdownAge[i] = previousAge + stepS
        const age = this.shutdownAge[i]!
        const previousFade = 1 - previousAge / SHUTDOWN_S
        const fade = age >= SHUTDOWN_S - 1e-7 ? 0 : 1 - age / SHUTDOWN_S
        // 从最后可见的一帧继续淡出，保留关机前的排焰长度和亮度。
        u.uLength.value *= lerp(0.25, 1, fade) / lerp(0.25, 1, previousFade)
        u.uIntensity.value *= fade / previousFade
        u.uTime.value = phase
        u.uCoreColor.value.lerpColors(colors.vacuumCore, colors.seaCore, densityRatio)
        u.uBodyColor.value.lerpColors(colors.vacuumBody, colors.seaBody, densityRatio)
        if (fade === 0) {
          this.shutdownAge[i] = -1
          mesh.visible = false
        }
        const lightThrottle = this.lastThrottle[i]! * this.lastLightEnvelope[i]! * fade
        lightPower += lightThrottle * lightThrottle
        continue
      }

      this.shutdownAge[i] = -1
      this.ignitionAge[i] = snap ? Infinity : (wasLit ? this.ignitionAge[i]! : 0) + stepS
      const staggerS = i === 0 ? 0 : Math.fround(0.03 + (i - 1) * staggerStepS)
      const localT = this.ignitionAge[i]! - staggerS
      mesh.visible = localT >= 0
      if (!mesh.visible) continue

      if (localT >= spoolS) this.ignitionAge[i] = Infinity
      const progress = clamp(localT / spoolS, 0, 1)
      const ease = 1 - (1 - progress) * (1 - progress)
      const flash = localT < flashS ? Math.sin(localT / flashS * Math.PI) : 0
      const intensityScale = lerp(0.28, 1, ease) * (kerosene ? 1 + 0.22 * flash : 1)
      u.uLength.value = length * lerp(0.16, 1, ease)
      u.uExpansion.value = expansion
      u.uDiamondStrength.value = densityRatio
      u.uTime.value = phase
      const x = phase * 0.7 * this.flickerRow.length - 0.5
      const left = Math.floor(x)
      const mask = this.flickerRow.length - 1 // 噪声宽度为 256，按纹理的 RepeatWrapping 取样
      const flicker = lerp(this.flickerRow[left & mask]!, this.flickerRow[(left + 1) & mask]!, x - left)
      u.uIntensity.value = intensity * (0.85 + 0.3 * flicker) * intensityScale
      u.uCoreColor.value.lerpColors(colors.vacuumCore, colors.seaCore, densityRatio)
      u.uBodyColor.value.lerpColors(colors.vacuumBody, colors.seaBody, densityRatio)
      if (flash > 0) {
        u.uCoreColor.value.lerp(kerosene ? TEA_TEB_CORE : METHANE_FLASH_COLOR, flash * (kerosene ? 0.82 : 0.45))
        u.uBodyColor.value.lerp(kerosene ? TEA_TEB_BODY : METHANE_FLASH_COLOR, flash * (kerosene ? 0.88 : 0.45))
      }
      this.lastThrottle[i] = throttle
      this.lastLightEnvelope[i] = intensityScale
      const lightThrottle = throttle * intensityScale
      lightPower += lightThrottle * lightThrottle
      flashTotal += flash
      firingNozzles++
    }

    // 各喷口按实际包络贡献亮度，稳态仍按点火台数的平方根缩放。
    this.engineLight.intensity = ENGINE_LIGHT_INTENSITY * Math.sqrt(lightPower)
    this.engineLight.color.copy(this.engineLightBaseColor)
    if (kerosene && firingNozzles > 0) this.engineLight.color.lerp(TEA_TEB_BODY, flashTotal / firingNozzles)
  }

  dispose(): void {
    this.geometry.dispose()
    this.noise.dispose()
    for (const material of this.plumeMaterials) material.dispose()
    this.engineLight.dispose()
  }
}

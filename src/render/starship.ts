/**
 * 星舰飞船模型（docs/13 §6.4）。尺寸取 docs/13 §3.3 的 V3 参数（2026-10 查阅），
 * 外形细节为渲染层视觉估计。
 *
 * 本地坐标：原点 = 尾裙底面（`derived.enuPosition` 对应的"箭底"），+Y 机头，
 * +Z 迎风面（腹部，贴隔热瓦）——与 `adapters.ts::attitudeToThreeQuaternion` 的
 * "X 侧向 / Y 机头 / Z 腹部"一致：箭体水平、滚转 0 时 +Z 朝下，正是腹部朝下下落
 * 的姿态。仿真侧（P3）必须让机体 +Z 对应同一面，见 docs/13 §8.3。
 *
 * 襟翼铰线在迎风 / 背风分界（±X）上，偏角 0 = 向背风面收拢贴合箱体，π/2 = 垂直
 * 展开（docs/13 §3.3 的约定）。
 */

import * as THREE from 'three'
import type { ActuatorState, DerivedState, EngineCount, VehicleState } from '@/types'
import { SHIP_CATCH_PIN_HEIGHT } from '@/core/constants'
import { vehicleSpec } from '@/vehicle/spec'
import { attitudeToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { axialFairingGeometry, catchHardpointGeometry, detailedNozzleGeometry, engineFlangesGeometry, heatShieldGeometry } from './rocketGeometry'
import { mergeAll } from './structureGeometry'
import { engineMetalMaterial, hexTileTextures, stainlessSteelTextures, type SurfaceTextures } from './textures'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

export const SHIP_LENGTH = 52 // [docs/13 §3.3]
export const SHIP_RADIUS = 4.5 // [docs/13 §3.3] 直径 9 m
const BARREL_TOP = 35
const NOSE_TIP_RADIUS = 0.55
const NOSE_LENGTH = SHIP_LENGTH - BARREL_TOP
// 卵形母圆与球冠内切，球冠的轴向顶点固定在 SHIP_LENGTH。
const OGIVE_RADIUS = (NOSE_LENGTH ** 2 - 2 * NOSE_LENGTH * NOSE_TIP_RADIUS + SHIP_RADIUS ** 2)
  / (2 * (SHIP_RADIUS - NOSE_TIP_RADIUS))
const NOSE_CAP_CENTER = SHIP_LENGTH - NOSE_TIP_RADIUS
const NOSE_CAP_BASE = BARREL_TOP + (NOSE_CAP_CENTER - BARREL_TOP) * OGIVE_RADIUS / (OGIVE_RADIUS - NOSE_TIP_RADIUS)
export { SHIP_CATCH_PIN_HEIGHT }

/** 海平面机：中心三台；真空机：外圈三台，大喷管 */
const SL_ENGINE_RADIUS = 1.3
const SL_EXIT_RADIUS = 0.6
const SL_NOZZLE_HEIGHT = 1.7
const RVAC_ENGINE_RADIUS = 3.1
const RVAC_EXIT_RADIUS = 1.15
const RVAC_NOZZLE_HEIGHT = 3.3
/** 喷管出口低于尾裙底面的量：两种喷管出口齐平 */
const NOZZLE_EXIT_BELOW_BASE = 0.3

export type FlapAngles = [forwardLeft: number, forwardRight: number, aftLeft: number, aftRight: number]

/** 襟翼：沿箭体轴线的根部区间与外伸长度（前襟翼随鼻锥收窄） */
const FORWARD_FLAP = { y0: 43.3, y1: 49, spanRoot: 2.5, spanTip: 1.35, offset0: 0.36, offset1: 0.72 }
const AFT_FLAP = { y0: 1.5, y1: 13.5, spanRoot: 4.6, spanTip: 3.8, offset0: 0.31, offset1: 0.31 }
const FLAP_THICKNESS = 0.3

/** 物理热流映射到辉光；5e4 W/m² 开始发光、3e5 饱和 [近似]。 */
const HEAT_FLUX_START = 5e4
const HEAT_FLUX_FULL = 3e5

export function shipHeatingLevel(heatFlux: number): number {
  const t = Math.min(1, Math.max(0, (heatFlux - HEAT_FLUX_START) / (HEAT_FLUX_FULL - HEAT_FLUX_START)))
  return t * t * (3 - 2 * t)
}

/** 正切卵形鼻锥与球冠的半径，y 为箭体坐标。 */
export function shipRadiusAt(y: number): number {
  if (y <= BARREL_TOP) return SHIP_RADIUS
  if (y >= SHIP_LENGTH) return 0
  if (y >= NOSE_CAP_BASE) return Math.sqrt(NOSE_TIP_RADIUS ** 2 - (y - NOSE_CAP_CENTER) ** 2)
  return SHIP_RADIUS + Math.sqrt(OGIVE_RADIUS ** 2 - (y - BARREL_TOP) ** 2) - OGIVE_RADIUS
}

function hullProfile(): THREE.Vector2[] {
  const points = [new THREE.Vector2(SHIP_RADIUS, 0)]
  for (let i = 0; i <= 24; i++) {
    const y = THREE.MathUtils.lerp(BARREL_TOP, NOSE_CAP_BASE, i / 24)
    points.push(new THREE.Vector2(shipRadiusAt(y), y))
  }
  const capAngle = Math.asin((NOSE_CAP_BASE - NOSE_CAP_CENTER) / NOSE_TIP_RADIUS)
  for (let i = 1; i <= 8; i++) {
    const y = NOSE_CAP_CENTER + NOSE_TIP_RADIUS * Math.sin(THREE.MathUtils.lerp(capAngle, Math.PI / 2, i / 8))
    points.push(new THREE.Vector2(shipRadiusAt(y), y))
  }
  return points
}

/** 迎风半周（+Z 一侧）的 phi 区间：Lathe/Cylinder 的 phi=0 指向 +Z */
const WINDWARD_START = -Math.PI / 2
const LEEWARD_START = Math.PI / 2

function texturesOf(t: SurfaceTextures): THREE.Texture[] {
  return [t.map, t.roughnessMap, ...(t.normalMap ? [t.normalMap] : [])]
}

/** 不锈钢箭体材质，沿实际箭长布置环向焊缝。 */
export function stainlessMaterial(rings: number): { material: THREE.MeshPhysicalMaterial; textures: THREE.Texture[] } {
  const tex = stainlessSteelTextures({ rings, seamColumns: 3, seed: 5 })
  const material = new THREE.MeshPhysicalMaterial({
    map: tex.map,
    roughnessMap: tex.roughnessMap,
    normalMap: tex.normalMap ?? null,
    metalness: 1,
    roughness: 1,
  })
  return { material, textures: texturesOf(tex) }
}

const PLASMA_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vViewNormal;
varying vec3 vViewDir;
varying float vAxial;
void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vViewNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPosition.xyz);
  vAxial = position.y / ${SHIP_LENGTH.toFixed(1)};
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`

const PLASMA_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uHeat;
varying vec3 vViewNormal;
varying vec3 vViewDir;
varying float vAxial;
void main() {
  #include <logdepthbuf_fragment>
  // 掠射边缘最亮（辉光壳是一层发光气体，边缘视线穿过的厚度最大）
  float rim = max(1.0 - abs(dot(normalize(vViewNormal), normalize(vViewDir))), 1e-5);
  float glow = pow(rim, 1.6) * uHeat;
  // 鼻锥一端略偏白热
  vec3 color = mix(vec3(2.4, 0.55, 0.32), vec3(3.2, 1.6, 1.1), smoothstep(0.75, 1.0, vAxial));
  gl_FragColor = vec4(color * glow, 1.0);
}
`

interface FlapRig {
  pivot: THREE.Object3D
  hingeAxis: THREE.Vector3
  /** +1 = 右侧（+X），-1 = 左侧 */
  side: 1 | -1
}

interface EngineRig {
  gimbalPivot?: THREE.Object3D
  exhaustExit: THREE.Object3D
}

/**
 * 飞船本体（不含位姿逻辑）：`StarshipModel` 直接用，超重模型把它当上面级挂在顶上。
 */
export class StarshipBody {
  readonly group = new THREE.Group()
  readonly heatUniform = { value: 0 }

  private readonly ownedGeometries: THREE.BufferGeometry[] = []
  private readonly materials: THREE.Material[] = []
  private readonly textures: THREE.Texture[] = []
  private readonly flaps: FlapRig[] = []
  readonly engines: EngineRig[] = []
  readonly rcsMounts: THREE.Object3D[] = []
  private readonly flapQuaternion = new THREE.Quaternion()

  constructor() {
    const steel = stainlessMaterial(28)
    const tileTex = hexTileTextures({ columns: 8, rows: 8, seed: 17 })
    // 瓦片约 0.9 m：迎风半周 14.1 m ≈ 16 片 → u 方向重复 2 次；v 方向按 1.33 m/行 × 8 行
    for (const texture of texturesOf(tileTex)) texture.repeat.set(2, SHIP_LENGTH / 9.3)
    const tile = new THREE.MeshStandardMaterial({
      map: tileTex.map,
      roughnessMap: tileTex.roughnessMap,
      normalMap: tileTex.normalMap ?? null,
      roughness: 1,
      metalness: 0.05,
    })
    const heat = this.heatUniform
    tile.onBeforeCompile = (shader) => {
      shader.uniforms.uHeat = heat
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uHeat;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(3.0, 0.95, 0.32) * uHeat * (0.75 + 0.5 * diffuseColor.r * 8.0);`,
        )
    }
    const aftDome = new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.9 })
    const pinSteel = new THREE.MeshStandardMaterial({ color: 0x8a8e93, metalness: 0.85, roughness: 0.35 })
    const slMetal = engineMetalMaterial('raptor')
    const vacMetal = engineMetalMaterial('raptor-vac')
    const plasma = new THREE.ShaderMaterial({
      uniforms: { uHeat: heat },
      vertexShader: PLASMA_VERTEX_SHADER,
      fragmentShader: PLASMA_FRAGMENT_SHADER,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    this.materials.push(steel.material, tile, aftDome, pinSteel, slMetal, vacMetal, plasma)
    this.textures.push(...steel.textures, ...texturesOf(tileTex))
    for (const { map } of [slMetal, vacMetal]) if (map) this.textures.push(map)

    // ---- 箭体：迎风半周瓦面 + 背风半周不锈钢，UV 沿全长连续 ----
    const profile = hullProfile()
    const hull = (start: number): THREE.BufferGeometry => {
      const g = new THREE.LatheGeometry(profile, 48, start, Math.PI)
      const uv = g.getAttribute('uv')
      const positions = g.getAttribute('position')
      for (let i = 0; i < uv.count; i++) uv.setY(i, positions.getY(i) / SHIP_LENGTH)
      return g
    }
    this.add(hull(WINDWARD_START), tile, 'ship-tiles')
    this.add(hull(LEEWARD_START), steel.material, 'ship-steel')
    this.add(axialFairingGeometry({
      angle: Math.PI / 2, y0: 14.5, y1: 33.1, width: 0.65, taperLength: 1.18, radiusAt: shipRadiusAt, riseAt: () => 0.22,
    }), steel.material, 'ship-raceway')
    // 将圆角舱门边线从展开面包回背风蒙皮。
    const door = new THREE.Path()
    door.moveTo(-1.72, 34.65)
    door.lineTo(1.72, 34.65)
    door.quadraticCurveTo(1.88, 34.65, 1.88, 34.81)
    door.lineTo(1.88, 35.48)
    door.quadraticCurveTo(1.88, 35.64, 1.72, 35.64)
    door.lineTo(-1.72, 35.64)
    door.quadraticCurveTo(-1.88, 35.64, -1.88, 35.48)
    door.lineTo(-1.88, 34.81)
    door.quadraticCurveTo(-1.88, 34.65, -1.72, 34.65)
    const doorEdge = door.getSpacedPoints(64).slice(0, -1).map(({ x, y }) => {
      const a = x / SHIP_RADIUS
      const r = shipRadiusAt(y) + 0.007
      return new THREE.Vector3(r * Math.sin(a), y, -r * Math.cos(a))
    })
    this.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(doorEdge, true), 80, 0.022, 5, true), pinSteel, 'ship-payload-door')

    // 等离子辉光壳：迎风半周外再包一层，略大 12%
    const shellScale = 1.12
    const shell = hull(WINDWARD_START)
    shell.scale(shellScale, 1, shellScale)
    shell.translate(0, -0.6, 0)
    const shellMesh = this.add(shell, plasma, 'ship-plasma-shell')
    shellMesh.renderOrder = 2
    shellMesh.frustumCulled = false

    // ---- 尾部：发动机舱底板（按 6 台开孔）+ 喷管 ----
    const slAngles = [90, 210, 330].map((d) => (d * Math.PI) / 180)
    const vacAngles = [30, 150, 270].map((d) => (d * Math.PI) / 180)
    const at = (radius: number, angle: number): [number, number] => [radius * Math.cos(angle), -radius * Math.sin(angle)]
    const enginePositions = [...slAngles.map((a) => at(SL_ENGINE_RADIUS, a)), ...vacAngles.map((a) => at(RVAC_ENGINE_RADIUS, a))]
    const holeRadii = [...slAngles.map(() => 1.015), ...vacAngles.map(() => 1.17)]
    // 防热板略微内凹，给海平面机摆动留出开口，同时露出更长的真空钟罩。
    const shieldY = 0.32
    this.add(heatShieldGeometry(SHIP_RADIUS, enginePositions, holeRadii).translate(0, shieldY, 0), aftDome, 'ship-aft-shield')
    this.add(engineFlangesGeometry(enginePositions, holeRadii, 0.102).translate(0, shieldY, 0), pinSteel, 'ship-aft-flanges')

    const slNozzle = detailedNozzleGeometry({ height: SL_NOZZLE_HEIGHT, throatRadius: 0.22, exitRadius: SL_EXIT_RADIUS }, 'raptor')
    const vacNozzle = detailedNozzleGeometry({ height: RVAC_NOZZLE_HEIGHT, throatRadius: 0.24, exitRadius: RVAC_EXIT_RADIUS, radialSegments: 48 }, 'raptor-vac')
    this.ownedGeometries.push(slNozzle, vacNozzle)
    for (const angle of slAngles) {
      const [x, z] = at(SL_ENGINE_RADIUS, angle)
      const gimbalPivot = new THREE.Group()
      gimbalPivot.position.set(x, SL_NOZZLE_HEIGHT - NOZZLE_EXIT_BELOW_BASE, z)
      const mesh = new THREE.Mesh(slNozzle, slMetal)
      mesh.name = 'ship-sl-nozzle'
      gimbalPivot.add(mesh)
      const exhaustExit = new THREE.Object3D()
      exhaustExit.position.y = -SL_NOZZLE_HEIGHT
      gimbalPivot.add(exhaustExit)
      this.group.add(gimbalPivot)
      this.engines.push({ gimbalPivot, exhaustExit })
    }
    for (const angle of vacAngles) {
      const [x, z] = at(RVAC_ENGINE_RADIUS, angle)
      const mount = new THREE.Group()
      mount.position.set(x, RVAC_NOZZLE_HEIGHT - NOZZLE_EXIT_BELOW_BASE, z)
      const mesh = new THREE.Mesh(vacNozzle, vacMetal)
      mesh.name = 'ship-rvac-nozzle'
      mount.add(mesh)
      const exhaustExit = new THREE.Object3D()
      exhaustExit.position.y = -RVAC_NOZZLE_HEIGHT
      mount.add(exhaustExit)
      this.group.add(mount)
      this.engines.push({ exhaustExit })
    }

    // ---- 襟翼 ----
    const windwardCovers: THREE.BufferGeometry[] = []
    const leewardCovers: THREE.BufferGeometry[] = []
    for (const spec of [FORWARD_FLAP, AFT_FLAP]) {
      for (const side of [-1, 1] as const) {
        const flap = this.buildFlap(spec, side, tile)
        this.flaps.push(flap)
        const rootR0 = shipRadiusAt(spec.y0) + spec.offset0
        const rootR1 = shipRadiusAt(spec.y1) + spec.offset1
        // 罩顶始终停在铰线内侧，避开整片襟翼的旋转扫掠区（含板厚）。
        const inset = (FLAP_THICKNESS / 2 + 0.04) / flap.hingeAxis.y
        const cover = {
          angle: side === 1 ? 0 : Math.PI, y0: spec.y0 - 0.56, y1: spec.y1 + 0.51,
          width: spec === FORWARD_FLAP ? 1.16 : 1.48, taperLength: 1.08, radiusAt: shipRadiusAt,
          riseAt: (y: number) => THREE.MathUtils.lerp(rootR0, rootR1, (y - spec.y0) / (spec.y1 - spec.y0))
            - shipRadiusAt(y) - inset + 0.035,
        }
        const windward = axialFairingGeometry({ ...cover, half: side })
        const uv = windward.getAttribute('uv')
        for (let i = 0; i < uv.count; i++) {
          uv.setXY(i, uv.getX(i) * cover.width / (Math.PI * SHIP_RADIUS), THREE.MathUtils.lerp(cover.y0, cover.y1, uv.getY(i)) / SHIP_LENGTH)
        }
        windwardCovers.push(windward)
        leewardCovers.push(axialFairingGeometry({ ...cover, half: side === 1 ? -1 : 1 }))
      }
    }
    this.add(mergeAll(windwardCovers), tile, 'ship-hinge-windward')
    this.add(mergeAll(leewardCovers), steel.material, 'ship-hinge-leeward')

    // ---- 捕获凸耳与前襟翼下方的承重底座 ----
    const fairingTop = FORWARD_FLAP.y0 - 0.1
    const pins = catchHardpointGeometry(shipRadiusAt(SHIP_CATCH_PIN_HEIGHT), shipRadiusAt(fairingTop), fairingTop - SHIP_CATCH_PIN_HEIGHT)
    this.add(pins, pinSteel, 'ship-catch-pins').position.y = SHIP_CATCH_PIN_HEIGHT

    // ---- RCS：鼻锥下部与尾裙上部各两组 ----
    for (const [y, angle] of [
      [37, Math.PI / 4],
      [37, (5 * Math.PI) / 4],
      [15, (3 * Math.PI) / 4],
      [15, (7 * Math.PI) / 4],
    ] as const) {
      const mount = new THREE.Object3D()
      const radius = shipRadiusAt(y)
      mount.position.set(radius * Math.cos(angle), y, -radius * Math.sin(angle))
      mount.rotation.y = angle
      this.group.add(mount)
      this.rcsMounts.push(mount)
    }

    this.setFlapAngles([Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4])
  }

  private add(geometry: THREE.BufferGeometry, material: THREE.Material, name: string): THREE.Mesh {
    this.ownedGeometries.push(geometry)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    this.group.add(mesh)
    return mesh
  }

  /**
   * 一片襟翼：展开态（偏角 π/2）的平板在 X-Y 平面内沿 ±X 伸出；铰线沿箭体表面
   * （前襟翼随鼻锥倾斜），绕铰线转 (π/2 − δ) 收向背风面（−Z）。
   */
  private buildFlap(spec: typeof FORWARD_FLAP, side: 1 | -1, material: THREE.Material): FlapRig {
    const root0 = new THREE.Vector3(side * (shipRadiusAt(spec.y0) + spec.offset0), spec.y0, 0)
    const root1 = new THREE.Vector3(side * (shipRadiusAt(spec.y1) + spec.offset1), spec.y1, 0)
    const pivot = new THREE.Object3D()
    pivot.position.copy(root0).add(root1).multiplyScalar(0.5)
    this.group.add(pivot)
    const local = (p: THREE.Vector3): THREE.Vector3 => p.clone().sub(pivot.position)
    const tip0 = local(root0).add(new THREE.Vector3(side * spec.spanRoot, 0, 0))
    const tip1 = local(root1).add(new THREE.Vector3(side * spec.spanTip, 0, 0))
    const outline = [local(root0), tip0, tip1, local(root1)]
    // 平板：外形在 X-Y 平面，沿 Z 挤出一个厚度
    const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p.x, p.y)))
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: FLAP_THICKNESS, bevelEnabled: false })
    geometry.translate(0, 0, -FLAP_THICKNESS / 2)
    this.ownedGeometries.push(geometry)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'ship-flap'
    pivot.add(mesh)
    const hingeAxis = new THREE.Vector3().subVectors(root1, root0).normalize()
    return { pivot, hingeAxis, side }
  }

  /** 4 片襟翼偏角 [前左, 前右, 后左, 后右]（rad），钳到 [0, π/2]。 */
  setFlapAngles(angles: FlapAngles): void {
    this.flaps.forEach((flap, i) => {
      const delta = Math.min(Math.PI / 2, Math.max(0, angles[i]!))
      // 右侧绕铰线正转把 +X 转向 −Z，左侧镜像
      this.flapQuaternion.setFromAxisAngle(flap.hingeAxis, flap.side * (Math.PI / 2 - delta))
      flap.pivot.quaternion.copy(this.flapQuaternion)
    })
  }

  /** 3 台海平面机的 TVC 摆角（真空机固定）。 */
  setGimbal(pitch: number, yaw: number): void {
    for (const engine of this.engines) {
      if (!engine.gimbalPivot) continue
      engine.gimbalPivot.rotation.x = pitch
      engine.gimbalPivot.rotation.z = yaw
    }
  }

  dispose(): void {
    for (const geometry of this.ownedGeometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.textures) texture.dispose()
  }
}

/** 飞船尾焰：3 台海平面机（挂点 0~2）+ 3 台真空机（3~5）。 */
export const STARSHIP_PLUME: PlumeProfile = {
  propellant: 'METHANE',
  exitRadii: [SL_EXIT_RADIUS, SL_EXIT_RADIUS, SL_EXIT_RADIUS, RVAC_EXIT_RADIUS, RVAC_EXIT_RADIUS, RVAC_EXIT_RADIUS],
  minLength: 6,
  maxLength: 48,
  firingIndices: vehicleSpec('STARSHIP').firingNozzles,
  perEngineIntensity: (count: EngineCount) => (count >= 6 ? 0.6 : count >= 3 ? 0.8 : 1),
}

export class StarshipModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly plumeProfile = STARSHIP_PLUME
  readonly body = new StarshipBody()

  private readonly bodyPositionScratch = new THREE.Vector3()

  constructor() {
    this.object.add(this.body.group)
  }

  update(_state: VehicleState, derived: DerivedState, actuator: ActuatorState, _dt: number): void {
    this.body.group.position.copy(enuToThreeVector3(derived.enuPosition))
    if (derived.targetEnuFrame && (_state.r.x !== 0 || _state.r.y !== 0 || _state.r.z !== 0)) {
      const nose = enuToThreeVector3(derived.targetEnuFrame.nose)
      const belly = enuToThreeVector3(derived.targetEnuFrame.belly)
      const lateral = new THREE.Vector3().crossVectors(nose, belly).normalize()
      this.body.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(lateral, nose, belly))
    } else {
      this.body.group.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    }
    this.body.setGimbal(actuator.gimbalPitch, actuator.gimbalYaw)
    if (actuator.flapActual) this.body.setFlapAngles(actuator.flapActual)
    this.body.heatUniform.value = shipHeatingLevel(derived.heatFlux ?? 0)
  }

  reset(): void {
    this.body.heatUniform.value = 0
  }

  dispose(): void {
    this.body.dispose()
  }

  getEngineExhaustMounts(): THREE.Object3D[] {
    return this.body.engines.map((e) => e.exhaustExit)
  }

  getRcsMounts(): THREE.Object3D[] {
    return this.body.rcsMounts
  }

  getBodyPosition(): THREE.Vector3 {
    return this.bodyPositionScratch
      .set(0, SHIP_LENGTH / 2, 0)
      .applyQuaternion(this.body.group.quaternion)
      .add(this.body.group.position)
  }

  getBasePosition(): THREE.Vector3 {
    return this.body.group.position
  }

  getBodyQuaternion(): THREE.Quaternion {
    return this.body.group.quaternion
  }

  /** 箭顶外侧、背风一侧回望箭尾：腹部朝下下落时镜头在上方，看得到襟翼与瓦面边缘的辉光 */
  getOnboardCameraOffset(): THREE.Vector3 {
    return new THREE.Vector3(10, SHIP_LENGTH / 2 + 14, -8)
  }

  getOnboardCameraAim(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, 0)
  }
}

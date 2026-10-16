/**
 * 超重助推器模型（docs/13 §6.3），顶上挂飞船作为上面级。尺寸取 docs/13 §3.2 的
 * V3 参数（2026-10 查阅），外形细节为渲染层视觉估计。
 *
 * 本地坐标：原点 = 尾裙底面（`derived.enuPosition` 对应的"箭底"），+Y 箭头。坐在
 * 发射台上时这个面贴着台面，33 台发动机的喷管伸进台面内孔；捕获时它在捕获面上。
 *
 * 33 台发动机分三环：中心 3 台、中环 10 台可摆（共 13 台），外环 20 台固定。排气
 * 挂点索引 0~2 中心、3~12 中环、13~32 外环——点火台数 3 / 13 / 33 正好取前 n 个。
 *
 * 3 片栅格翼不折叠（V3），方位 90° / 210° / 330°；两只捕获销在 0° / 180°（±X），
 * 落在栅格翼之间，夹臂从 ±X 两侧合拢时正好托住。
 */

import * as THREE from 'three'
import type { ActuatorState, DerivedState, EngineCount, Phase, VehicleState } from '@/types'
import { attitudeToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { bellNozzleGeometry, gridFinGeometry, heatShieldGeometry, tankDomeGeometry } from './rocketGeometry'
import { mergeAll } from './structureGeometry'
import { PlumeSystem } from './plume'
import { StarshipBody, STARSHIP_PLUME, stainlessMaterial } from './starship'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

export const BOOSTER_LENGTH = 72.3 // [docs/13 §3.2]
export const BOOSTER_RADIUS = 4.5 // [docs/13 §3.2] 直径 9 m
const AFT_SKIRT_TOP = 4.2
/** 热分离环：箭体顶端 2 m 的开孔格栅环 */
const HOT_STAGE_RING_HEIGHT = 2
/** 捕获销：底面在箭底以上 65 m（docs/13 §3.2），沿 ±X 伸出 */
export const BOOSTER_CATCH_PIN_HEIGHT = 65
const CATCH_PIN_RADIUS = 0.4
const CATCH_PIN_LENGTH = 1.2
/** 栅格翼：铰链高度、翼展（径向）、弦长（切向）、格栅深度 [近似]，单片约 20 m² */
const GRIDFIN_MOUNT_Y = 68
const GRIDFIN_SPAN = 4.6
const GRIDFIN_CHORD = 4.0
const GRIDFIN_DEPTH = 0.55
const GRIDFIN_PIVOT_OFFSET = 0.35
const GRIDFIN_AZIMUTHS_DEG = [90, 210, 330]

/** 发动机环：半径、台数、是否可摆；喷口半径 0.6 m，外环外缘贴齐箭体外壁 */
const ENGINE_RINGS = [
  { radius: 1.1, count: 3, gimbaled: true, phase: Math.PI / 2 },
  { radius: 2.6, count: 10, gimbaled: true, phase: 0 },
  { radius: 3.9, count: 20, gimbaled: false, phase: Math.PI / 20 },
] as const
const EXIT_RADIUS = 0.6
const NOZZLE_HEIGHT = 1.8

/**
 * 上面级（飞船）挂在箭顶的阶段，与 physics/rigidbody.ts 的上面级附着阶段一致：热分离段
 * 飞船已经点火、但还压在箭顶（docs/13 §7.3）。
 */
const UPPER_STAGE_ATTACHED: ReadonlySet<Phase> = new Set<Phase>([
  'PRELAUNCH',
  'LIFTOFF',
  'PITCH_KICK',
  'GRAVITY_TURN',
  'MECO',
  'HOT_STAGING',
])
/** 分离后飞船的示意性加速度 (m/s²)：6 台满推力对约 1,700 t 上面级，扣掉重力分量 */
const UPPER_STAGE_ACCELERATION = 8

export const SUPER_HEAVY_PLUME: PlumeProfile = {
  propellant: 'METHANE',
  exitRadii: Array.from({ length: 33 }, () => EXIT_RADIUS),
  minLength: 8,
  maxLength: 60,
  firingIndices: (count: EngineCount) => Array.from({ length: Math.min(33, Math.max(0, count)) }, (_, i) => i),
  perEngineIntensity: (count: EngineCount) => (count >= 33 ? 0.32 : count >= 13 ? 0.5 : count >= 3 ? 0.85 : 1),
}

interface EngineRig {
  gimbalPivot?: THREE.Object3D
  exhaustExit: THREE.Object3D
}

interface GridfinRig {
  deflectPivot: THREE.Object3D
}

export class SuperHeavyModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly plumeProfile = SUPER_HEAVY_PLUME

  private readonly stage = new THREE.Group()
  private readonly upper = new StarshipBody()
  /** 上面级自己的尾焰：热分离时飞船点火，由本模型驱动，不经外层 PlumeSystem */
  private readonly upperPlume: PlumeSystem
  private readonly upperActuator: ActuatorState = {
    throttleActual: 1,
    enginesFiring: 6,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
  }
  private readonly upperActuatorOff: ActuatorState = { ...this.upperActuator, throttleActual: 0, enginesFiring: 0 }
  private readonly ownedGeometries: THREE.BufferGeometry[] = []
  private readonly materials: THREE.Material[] = []
  private readonly textures: THREE.Texture[] = []
  private readonly engines: EngineRig[] = []
  private readonly gridfins: GridfinRig[] = []
  private readonly rcsMounts: THREE.Object3D[] = []

  private upperSeparated = false
  /** 自上次 reset 以来是否已更新过——首帧就已在分离后阶段时，视为早已分离 */
  private updatedSinceReset = false
  private upperSeparationTime = 0
  private readonly upperSeparationPosition = new THREE.Vector3()
  private readonly upperSeparationQuaternion = new THREE.Quaternion()
  private readonly upperDriftVelocity = new THREE.Vector3()
  private readonly upperNose = new THREE.Vector3()
  private readonly bodyPositionScratch = new THREE.Vector3()

  constructor() {
    this.build()
    this.object.add(this.stage)
    this.object.add(this.upper.group)
    this.upper.setFlapAngles([0.35, 0.35, 0.35, 0.35])
    this.upperPlume = new PlumeSystem({
      plumeProfile: STARSHIP_PLUME,
      getEngineExhaustMounts: () => this.upper.engines.map((e) => e.exhaustExit),
    })
  }

  private add(geometry: THREE.BufferGeometry, material: THREE.Material, name: string, parent: THREE.Object3D = this.stage): THREE.Mesh {
    this.ownedGeometries.push(geometry)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    parent.add(mesh)
    return mesh
  }

  private build(): void {
    const steel = stainlessMaterial()
    const skirt = new THREE.MeshStandardMaterial({ color: 0x8e9196, metalness: 0.85, roughness: 0.42 })
    const ringSteel = new THREE.MeshStandardMaterial({ color: 0x3a3c40, metalness: 0.7, roughness: 0.5, side: THREE.DoubleSide })
    const dome = new THREE.MeshStandardMaterial({ color: 0xa9adb2, metalness: 0.9, roughness: 0.32 })
    const aftShield = new THREE.MeshStandardMaterial({ color: 0x1d1e21, roughness: 0.9 })
    const conduit = new THREE.MeshStandardMaterial({ color: 0x9ea2a7, metalness: 0.8, roughness: 0.4 })
    const gridfin = new THREE.MeshStandardMaterial({ color: 0x5f5d59, metalness: 0.85, roughness: 0.5 })
    const housing = new THREE.MeshStandardMaterial({ color: 0x2c2e31, metalness: 0.5, roughness: 0.5 })
    const pinSteel = new THREE.MeshStandardMaterial({ color: 0x8a8e93, metalness: 0.85, roughness: 0.35 })
    const nozzleRegen = new THREE.MeshStandardMaterial({ color: 0x4a4d52, metalness: 0.85, roughness: 0.4, side: THREE.DoubleSide })
    const nozzleBell = new THREE.MeshStandardMaterial({ color: 0x6f6a64, metalness: 0.9, roughness: 0.3, side: THREE.DoubleSide })
    this.materials.push(steel.material, skirt, ringSteel, dome, aftShield, conduit, gridfin, housing, pinSteel, nozzleRegen, nozzleBell)
    this.textures.push(...steel.textures)

    const ringBottom = BOOSTER_LENGTH - HOT_STAGE_RING_HEIGHT
    const cylinder = (y0: number, y1: number, radius = BOOSTER_RADIUS): THREE.BufferGeometry => {
      const g = new THREE.CylinderGeometry(radius, radius, y1 - y0, 64, 1, true)
      g.translate(0, (y0 + y1) / 2, 0)
      return g
    }
    this.add(cylinder(AFT_SKIRT_TOP, ringBottom), steel.material, 'booster-body')
    this.add(cylinder(0, AFT_SKIRT_TOP, BOOSTER_RADIUS + 0.02), skirt, 'booster-aft-skirt')
    const domeGeometry = tankDomeGeometry(BOOSTER_RADIUS - 0.05, 1.6)
    domeGeometry.translate(0, ringBottom - 0.4, 0)
    this.add(domeGeometry, dome, 'booster-forward-dome')

    // 热分离环：上下两道环梁 + 24 根竖杆，杆间是排气窗口，能看见里面的圆顶
    const ringParts: THREE.BufferGeometry[] = []
    for (const y of [ringBottom + 0.15, BOOSTER_LENGTH - 0.15]) {
      const band = new THREE.TorusGeometry(BOOSTER_RADIUS, 0.15, 6, 64)
      band.rotateX(Math.PI / 2)
      band.translate(0, y, 0)
      ringParts.push(band)
    }
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2
      const bar = new THREE.BoxGeometry(0.22, HOT_STAGE_RING_HEIGHT, 0.5)
      bar.translate(BOOSTER_RADIUS, ringBottom + HOT_STAGE_RING_HEIGHT / 2, 0)
      bar.rotateY(angle)
      ringParts.push(bar)
    }
    this.add(mergeAll(ringParts), ringSteel, 'hot-stage-ring')

    // 沿箭体的两条外部管线，避开栅格翼与捕获销的方位
    const conduits = [45, 260].map((deg) => {
      const angle = (deg * Math.PI) / 180
      const pipe = new THREE.CylinderGeometry(0.28, 0.28, ringBottom - AFT_SKIRT_TOP - 1, 12)
      pipe.translate(BOOSTER_RADIUS + 0.2, (AFT_SKIRT_TOP + ringBottom) / 2, 0)
      pipe.rotateY(angle)
      return pipe
    })
    this.add(mergeAll(conduits), conduit, 'booster-conduits')

    // ---- 尾部：开孔底板 + 33 台喷管 ----
    const positions: Array<[number, number]> = []
    for (const ring of ENGINE_RINGS) {
      for (let k = 0; k < ring.count; k++) {
        const angle = ring.phase + (k / ring.count) * Math.PI * 2
        positions.push([ring.radius * Math.cos(angle), -ring.radius * Math.sin(angle)])
      }
    }
    this.add(heatShieldGeometry(BOOSTER_RADIUS, positions, 0.66), aftShield, 'booster-aft-shield')
    const nozzle = bellNozzleGeometry({ height: NOZZLE_HEIGHT, throatRadius: 0.22, exitRadius: EXIT_RADIUS, radialSegments: 24 })
    this.ownedGeometries.push(nozzle)
    let index = 0
    for (const ring of ENGINE_RINGS) {
      for (let k = 0; k < ring.count; k++) {
        const [x, z] = positions[index++]!
        const mount = new THREE.Group()
        mount.position.set(x, 0, z)
        const mesh = new THREE.Mesh(nozzle, [nozzleRegen, nozzleBell])
        mesh.name = 'booster-nozzle'
        mount.add(mesh)
        const exhaustExit = new THREE.Object3D()
        exhaustExit.position.y = -NOZZLE_HEIGHT
        mount.add(exhaustExit)
        this.stage.add(mount)
        this.engines.push(ring.gimbaled ? { gimbalPivot: mount, exhaustExit } : { exhaustExit })
      }
    }

    // ---- 栅格翼（不折叠，常驻展开态）----
    const finGeometry = gridFinGeometry({
      span: GRIDFIN_SPAN,
      chord: GRIDFIN_CHORD,
      depth: GRIDFIN_DEPTH,
      frameWidth: 0.18,
      plateThickness: 0.035,
      cellPitch: 0.42,
    })
    this.ownedGeometries.push(finGeometry)
    const housings: THREE.BufferGeometry[] = []
    for (const deg of GRIDFIN_AZIMUTHS_DEG) {
      const angle = (deg * Math.PI) / 180
      const mountPivot = new THREE.Object3D()
      mountPivot.position.set(BOOSTER_RADIUS * Math.cos(angle), GRIDFIN_MOUNT_Y, -BOOSTER_RADIUS * Math.sin(angle))
      mountPivot.rotation.y = angle
      this.stage.add(mountPivot)
      const deployPivot = new THREE.Object3D()
      deployPivot.rotation.z = -Math.PI / 2
      mountPivot.add(deployPivot)
      const deflectPivot = new THREE.Object3D()
      deflectPivot.position.x = GRIDFIN_PIVOT_OFFSET
      deployPivot.add(deflectPivot)
      const fin = new THREE.Mesh(finGeometry, gridfin)
      fin.name = 'booster-grid-fin'
      deflectPivot.add(fin)
      this.gridfins.push({ deflectPivot })
      const box = new THREE.BoxGeometry(0.8, 1.6, 1.6)
      box.translate(BOOSTER_RADIUS + 0.35, GRIDFIN_MOUNT_Y - 0.2, 0)
      box.rotateY(angle)
      housings.push(box)
    }
    this.add(mergeAll(housings), housing, 'booster-gridfin-housings')

    // ---- 捕获销 ----
    const pins = [-1, 1].map((side) => {
      const pin = new THREE.CylinderGeometry(CATCH_PIN_RADIUS, CATCH_PIN_RADIUS, CATCH_PIN_LENGTH, 16)
      pin.rotateZ(Math.PI / 2)
      pin.translate(side * (BOOSTER_RADIUS + CATCH_PIN_LENGTH / 2 - 0.1), BOOSTER_CATCH_PIN_HEIGHT + CATCH_PIN_RADIUS, 0)
      return pin
    })
    this.add(mergeAll(pins), pinSteel, 'booster-catch-pins')

    // ---- RCS：热分离环下方，方位与栅格翼错开 ----
    for (const deg of [30, 150, 270, 0]) {
      const angle = ((deg + 15) * Math.PI) / 180
      const mount = new THREE.Object3D()
      mount.position.set(BOOSTER_RADIUS * Math.cos(angle), ringBottom - 2, -BOOSTER_RADIUS * Math.sin(angle))
      mount.rotation.y = angle
      this.stage.add(mount)
      this.rcsMounts.push(mount)
    }
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, _dt: number): void {
    this.stage.position.copy(enuToThreeVector3(derived.enuPosition))
    this.stage.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    for (const engine of this.engines) {
      if (!engine.gimbalPivot) continue
      engine.gimbalPivot.rotation.x = actuator.gimbalPitch
      engine.gimbalPivot.rotation.z = actuator.gimbalYaw
    }
    this.gridfins.forEach((fin, i) => {
      fin.deflectPivot.rotation.y = actuator.gridfinActual[i] ?? 0
    })
    this.updateUpperStage(state.phase, state.t, derived)
  }

  /**
   * 飞船分离前刚性挂在箭顶；分离后点火加速远离。契约里没有上面级自己的状态，
   * 分离后的运动是渲染层的示意：分离瞬间速度 + 沿机头方向的恒定加速度。
   */
  private updateUpperStage(phase: Phase, t: number, derived: DerivedState): void {
    const attached = UPPER_STAGE_ATTACHED.has(phase)
    // 渲染器在飞行中途才创建（或中途切换任务）时，第一帧就已过了分离点：飞船早已
    // 飞远，不能在此刻才从箭顶"分离"出来
    const firstUpdate = !this.updatedSinceReset
    this.updatedSinceReset = true
    if (!attached && firstUpdate) {
      this.upperSeparated = true
      this.upper.group.visible = false
      this.upperPlume.update(derived, this.upperActuatorOff, t)
      return
    }
    if (!this.upper.group.visible) return
    if (!attached && !this.upperSeparated) {
      this.upperSeparated = true
      this.upperSeparationTime = t
      this.upperSeparationQuaternion.copy(this.stage.quaternion)
      this.upperSeparationPosition.set(0, BOOSTER_LENGTH, 0).applyQuaternion(this.stage.quaternion).add(this.stage.position)
      this.upperDriftVelocity.copy(enuToThreeVector3(derived.enuVelocity))
    }
    if (!this.upperSeparated) {
      this.upper.group.position.set(0, BOOSTER_LENGTH, 0).applyQuaternion(this.stage.quaternion).add(this.stage.position)
      this.upper.group.quaternion.copy(this.stage.quaternion)
      // 热分离：飞船在箭体相连时点火，尾焰从级间格栅环喷出
      this.upperPlume.update(derived, phase === 'HOT_STAGING' ? this.upperActuator : this.upperActuatorOff, t)
      return
    }
    const elapsed = t - this.upperSeparationTime
    this.upperNose.set(0, 1, 0).applyQuaternion(this.upperSeparationQuaternion)
    this.upper.group.position
      .copy(this.upperSeparationPosition)
      .addScaledVector(this.upperDriftVelocity, elapsed)
      .addScaledVector(this.upperNose, 0.5 * UPPER_STAGE_ACCELERATION * elapsed * elapsed)
    this.upper.group.quaternion.copy(this.upperSeparationQuaternion)
    this.upperPlume.update(derived, this.upperActuator, t)
  }

  reset(): void {
    this.upperSeparated = false
    this.updatedSinceReset = false
    this.upper.group.visible = true
    for (const fin of this.gridfins) fin.deflectPivot.rotation.y = 0
  }

  dispose(): void {
    for (const geometry of this.ownedGeometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.textures) texture.dispose()
    this.upper.dispose()
    this.upperPlume.dispose()
  }

  getEngineExhaustMounts(): THREE.Object3D[] {
    return this.engines.map((e) => e.exhaustExit)
  }

  getRcsMounts(): THREE.Object3D[] {
    return this.rcsMounts
  }

  getBodyPosition(): THREE.Vector3 {
    return this.bodyPositionScratch.set(0, BOOSTER_LENGTH / 2, 0).applyQuaternion(this.stage.quaternion).add(this.stage.position)
  }

  getBasePosition(): THREE.Vector3 {
    return this.stage.position
  }

  getBodyQuaternion(): THREE.Quaternion {
    return this.stage.quaternion
  }

  /** 箭顶外侧回望箭尾，与猎鹰 9 号同一取意：横向 14 m、箭顶之上 18 m */
  getOnboardCameraOffset(): THREE.Vector3 {
    return new THREE.Vector3(14, BOOSTER_LENGTH / 2 + 18, 0)
  }

  getOnboardCameraAim(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, 0)
  }
}

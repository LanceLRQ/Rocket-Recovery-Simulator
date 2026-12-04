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
import { BOOSTER_CATCH_PIN_HEIGHT } from '@/core/constants'
import { vehicleSpec } from '@/vehicle/spec'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import {
  annularCollarGeometry, axialFairingGeometry, catchHardpointGeometry, detailedNozzleGeometry,
  gridFinGeometry, gridFinHingeY, gridFinHousingGeometry, heatShieldGeometry, tankDomeGeometry,
} from './rocketGeometry'
import { beamGeometry, mergeAll } from './structureGeometry'
import { PlumeSystem } from './plume'
import { StarshipBody, STARSHIP_PLUME, stainlessMaterial } from './starship'
import { engineMetalMaterial } from './textures'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

export const BOOSTER_LENGTH = 72.3 // [docs/13 §3.2]
export const BOOSTER_RADIUS = 4.5 // [docs/13 §3.2] 直径 9 m
const AFT_SKIRT_TOP = 4.2
/** 热分离环：箭体顶端 2 m 的开孔格栅环 */
const HOT_STAGE_RING_HEIGHT = 2
export { BOOSTER_CATCH_PIN_HEIGHT }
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
  firingIndices: vehicleSpec('SUPER_HEAVY').firingNozzles,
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
  private readonly fixedNozzles: THREE.InstancedMesh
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
    this.fixedNozzles = this.build()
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

  private build(): THREE.InstancedMesh {
    const steel = stainlessMaterial()
    const skirt = new THREE.MeshStandardMaterial({ color: 0x8e9196, metalness: 0.85, roughness: 0.42 })
    const ringSteel = new THREE.MeshStandardMaterial({ color: 0x8d8e8e, metalness: 0.78, roughness: 0.43 })
    const dome = new THREE.MeshStandardMaterial({ color: 0xa9adb2, metalness: 0.9, roughness: 0.32 })
    const aftShield = new THREE.MeshStandardMaterial({ color: 0x1d1e21, roughness: 0.9 })
    const conduit = new THREE.MeshStandardMaterial({ color: 0x9ea2a7, metalness: 0.8, roughness: 0.4 })
    const gridfin = new THREE.MeshStandardMaterial({ color: 0x29292b, metalness: 0.74, roughness: 0.61 })
    const housing = new THREE.MeshStandardMaterial({ color: 0x2c2e31, metalness: 0.5, roughness: 0.5 })
    const pinSteel = new THREE.MeshStandardMaterial({ color: 0x8a8e93, metalness: 0.85, roughness: 0.35 })
    const nozzleMetal = engineMetalMaterial('raptor')
    const thermalShroud = new THREE.MeshStandardMaterial({ color: 0x53575a, metalness: 0.7, roughness: 0.52 })
    this.materials.push(steel.material, skirt, ringSteel, dome, aftShield, conduit, gridfin, housing, pinSteel, nozzleMetal, thermalShroud)
    this.textures.push(...steel.textures)
    if (nozzleMetal.map) this.textures.push(nozzleMetal.map)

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

    // 上下环梁之间按半节距错位连接，斜撑围出连续的三角排气窗。
    const ringParts = [
      annularCollarGeometry(BOOSTER_RADIUS - 0.23, BOOSTER_RADIUS + 0.04, ringBottom, ringBottom + 0.24, 64),
      annularCollarGeometry(BOOSTER_RADIUS - 0.23, BOOSTER_RADIUS + 0.04, BOOSTER_LENGTH - 0.24, BOOSTER_LENGTH, 64),
    ]
    const ringNode = (i: number, y: number): THREE.Vector3 => {
      const angle = i * Math.PI * 2 / 24
      return new THREE.Vector3((BOOSTER_RADIUS - 0.095) * Math.cos(angle), y, -(BOOSTER_RADIUS - 0.095) * Math.sin(angle))
    }
    for (let i = 0; i < 24; i++) {
      const apex = ringNode(i + 0.5, ringBottom + 0.12)
      for (const end of [i, i + 1]) ringParts.push(beamGeometry(apex, ringNode(end, BOOSTER_LENGTH - 0.12), 0.17))
    }
    this.add(mergeAll(ringParts), ringSteel, 'hot-stage-ring')

    const chines = [60, 240].map(deg => axialFairingGeometry({
      angle: THREE.MathUtils.degToRad(deg), y0: 1.1, y1: 24.1, width: 1.95, taperLength: 3.1,
      radiusAt: y => y < AFT_SKIRT_TOP ? BOOSTER_RADIUS + 0.02 : BOOSTER_RADIUS,
      riseAt: () => 0.94,
    }))
    this.add(mergeAll(chines), steel.material, 'booster-chines')

    // 在铰链底座和捕获销处缩短竖筋，连续环梁下仍可看到一圈密排肋条。
    const stringers: THREE.BufferGeometry[] = []
    const stringerTop = ringBottom - 0.04
    const distance = (a: number, b: number): number => Math.abs(THREE.MathUtils.euclideanModulo(a - b + 180, 360) - 180)
    for (let i = 0; i < 112; i++) {
      const deg = (i + 0.5) * 360 / 112
      const angle = THREE.MathUtils.degToRad(deg)
      const nearFin = GRIDFIN_AZIMUTHS_DEG.some(a => distance(deg, a) < 11)
      const nearPin = [0, 180].some(a => distance(deg, a) < 12)
      const bottom = nearFin ? GRIDFIN_MOUNT_Y + 0.81 : nearPin ? GRIDFIN_MOUNT_Y + 0.08 : ringBottom - 3.55
      const rib = new THREE.BoxGeometry(0.115, stringerTop - bottom, 0.082)
      rib.translate(BOOSTER_RADIUS + 0.018, (bottom + stringerTop) / 2, 0).rotateY(angle)
      stringers.push(rib)
    }
    this.add(mergeAll(stringers), pinSteel, 'booster-stringers')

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
    this.add(heatShieldGeometry(BOOSTER_RADIUS, positions, positions.map((_, i) => i < 13 ? 0.45 : 0.51)), aftShield, 'booster-aft-shield')
    const nozzle = detailedNozzleGeometry({ height: NOZZLE_HEIGHT, throatRadius: 0.22, exitRadius: EXIT_RADIUS, radialSegments: 24 }, 'raptor')
    this.ownedGeometries.push(nozzle)
    const outerRing = ENGINE_RINGS[2]
    const fixedNozzles = new THREE.InstancedMesh(nozzle, nozzleMetal, outerRing.count)
    fixedNozzles.name = 'booster-nozzle'
    const translation = new THREE.Matrix4()
    const shrouds: THREE.BufferGeometry[] = []
    let index = 0
    for (const ring of ENGINE_RINGS) {
      for (let k = 0; k < ring.count; k++) {
        const [x, z] = positions[index++]!
        const mount = new THREE.Group()
        mount.position.set(x, 0, z)
        if (ring.gimbaled) {
          const mesh = new THREE.Mesh(nozzle, nozzleMetal)
          mesh.name = 'booster-nozzle'
          mount.add(mesh)
        } else {
          fixedNozzles.setMatrixAt(k, translation.makeTranslation(x, 0, z))
          shrouds.push(annularCollarGeometry(0.50, BOOSTER_RADIUS - outerRing.radius - 0.012, -0.57, 0.04, 20).translate(x, 0, z))
        }
        const exhaustExit = new THREE.Object3D()
        exhaustExit.position.y = -NOZZLE_HEIGHT
        mount.add(exhaustExit)
        this.stage.add(mount)
        this.engines.push(ring.gimbaled ? { gimbalPivot: mount, exhaustExit } : { exhaustExit })
      }
    }
    fixedNozzles.instanceMatrix.needsUpdate = true
    fixedNozzles.computeBoundingSphere()
    this.stage.add(fixedNozzles)
    this.add(mergeAll(shrouds), thermalShroud, 'booster-engine-shrouds')

    // ---- 栅格翼（不折叠，常驻展开态）----
    const finGeometry = gridFinGeometry({
      profile: 'superHeavy',
      span: GRIDFIN_SPAN,
      chord: GRIDFIN_CHORD,
      depth: GRIDFIN_DEPTH,
      frameWidth: 0.10,
      plateThickness: 0.035,
      cellPitch: 0.54,
    })
    this.ownedGeometries.push(finGeometry)
    const housings: THREE.BufferGeometry[] = []
    for (const deg of GRIDFIN_AZIMUTHS_DEG) {
      const angle = (deg * Math.PI) / 180
      const mountPivot = new THREE.Object3D()
      const radius = BOOSTER_RADIUS + GRIDFIN_PIVOT_OFFSET
      mountPivot.position.set(radius * Math.cos(angle), GRIDFIN_MOUNT_Y, -radius * Math.sin(angle))
      mountPivot.rotation.y = angle
      this.stage.add(mountPivot)
      const deployPivot = new THREE.Object3D()
      deployPivot.rotation.z = -Math.PI / 2
      mountPivot.add(deployPivot)
      const deflectPivot = new THREE.Object3D()
      deployPivot.add(deflectPivot)
      const fin = new THREE.Mesh(finGeometry, [gridfin, pinSteel])
      fin.position.y = -gridFinHingeY(GRIDFIN_DEPTH)
      fin.name = 'booster-grid-fin'
      deflectPivot.add(fin)
      this.gridfins.push({ deflectPivot })
      const base = gridFinHousingGeometry(0.73, GRIDFIN_PIVOT_OFFSET)
      base.translate(BOOSTER_RADIUS, GRIDFIN_MOUNT_Y, 0).rotateY(angle)
      housings.push(base)
    }
    this.add(mergeAll(housings), housing, 'booster-gridfin-housings')

    // ---- 捕获凸耳与栅格翼下方的承重底座 ----
    const hardpointHeight = GRIDFIN_MOUNT_Y - 0.1 - BOOSTER_CATCH_PIN_HEIGHT
    const pins = catchHardpointGeometry(BOOSTER_RADIUS, BOOSTER_RADIUS, hardpointHeight)
    this.add(pins, pinSteel, 'booster-catch-pins').position.y = BOOSTER_CATCH_PIN_HEIGHT

    // ---- RCS：热分离环下方，方位与栅格翼错开 ----
    for (const deg of [30, 150, 270, 0]) {
      const angle = ((deg + 15) * Math.PI) / 180
      const mount = new THREE.Object3D()
      mount.position.set(BOOSTER_RADIUS * Math.cos(angle), ringBottom - 2, -BOOSTER_RADIUS * Math.sin(angle))
      mount.rotation.y = angle
      this.stage.add(mount)
      this.rcsMounts.push(mount)
    }
    return fixedNozzles
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, _dt: number): void {
    enuToThreeVector3(derived.enuPosition, this.stage.position)
    const frame = derived.localEnuFrame ?? derived.targetEnuFrame
    if (frame) {
      enuFrameToThreeQuaternion(frame, this.stage.quaternion)
    } else {
      this.stage.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    }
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
    this.fixedNozzles.dispose()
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

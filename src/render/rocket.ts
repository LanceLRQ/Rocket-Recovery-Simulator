/**
 * 箭体模型：一级 + 9 台喷管 + 4 片栅格翼 + 4 条着陆腿 + 二级/整流罩。
 *
 * 不追求外观精细，追求动作可读（docs/04 第 6.2 节）。
 * 尺寸标注 [docs/01] 的数值直接取自该文档；未标注的均为渲染层自定的
 * 视觉比例，不作为物理事实使用，也不导入 vehicle/falcon9.ts（render 层
 * 依赖仅限 core + types，见 docs/04 第 8 节依赖矩阵）。
 */

import * as THREE from 'three'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { attitudeToThreeQuaternion, enuToThreeVector3 } from './adapters'

// ============================================================
// 尺寸常量
// ============================================================

const BODY_DIAMETER = 3.66 // [docs/01] 箭体直径
const BODY_RADIUS = BODY_DIAMETER / 2
const STAGE1_LENGTH = 42.6 // [docs/01] 一级长度
const TOTAL_LENGTH = 70 // [docs/01] 全长（含整流罩）
const UPPER_LENGTH = TOTAL_LENGTH - STAGE1_LENGTH // 二级 + 整流罩，由全长与一级长度推得

const STAGE1_HALF = STAGE1_LENGTH / 2

const LEG_SPAN = 18.0 // [docs/01] 着陆腿展开跨度
const LEG_FOOT_RADIUS = LEG_SPAN / 2
const GRIDFIN_CHORD = 1.2 // [docs/01] 单片尺寸 ~1.2 × 1.5 m
const GRIDFIN_SPAN = 1.5

// 以下为渲染层视觉比例，不引自任何文档
const NOZZLE_OUTER_RADIUS = 1.15
const NOZZLE_HEIGHT = 1.1
const NOZZLE_EXIT_RADIUS = 0.34
const GRIDFIN_MOUNT_Y = STAGE1_HALF - 3.5
const LEG_MOUNT_Y = -STAGE1_HALF + 3.0
const LEG_STRUT_LENGTH = Math.hypot(LEG_FOOT_RADIUS - BODY_RADIUS, 3.3)
const LEG_DEPLOY_MAX_ANGLE = (65 * Math.PI) / 180
const GRIDFIN_DEPLOY_RATE = 1 / 2.0 // 1/s，展开耗时参考 docs/01 ~2s，渲染层独立取值

const ENGINE_ANGLES = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2)

// ============================================================
// 材质（模块级复用，dispose() 统一释放）
// ============================================================

function buildMaterials() {
  return {
    hull: new THREE.MeshStandardMaterial({ color: 0xe8e8ec, metalness: 0.4, roughness: 0.45 }),
    interstage: new THREE.MeshStandardMaterial({ color: 0x2c2f36, metalness: 0.5, roughness: 0.4 }),
    nozzle: new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.85, roughness: 0.35 }),
    gridfin: new THREE.MeshStandardMaterial({
      color: 0x5a5f66,
      metalness: 0.6,
      roughness: 0.5,
      side: THREE.DoubleSide,
    }),
    leg: new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.5, roughness: 0.55 }),
    fairing: new THREE.MeshStandardMaterial({ color: 0xf2f2f4, metalness: 0.2, roughness: 0.5 }),
  }
}

type Materials = ReturnType<typeof buildMaterials>

interface EngineRig {
  mount: THREE.Object3D
  gimbalPivot?: THREE.Object3D
  exhaustExit: THREE.Object3D
}

interface GridfinRig {
  mountPivot: THREE.Object3D
  deployPivot: THREE.Object3D
  deflectPivot: THREE.Object3D
  deployRatio: number
}

interface LegRig {
  mountPivot: THREE.Object3D
  deployPivot: THREE.Object3D
}

export class RocketModel {
  readonly object = new THREE.Group()

  private readonly materials: Materials
  private readonly stage1 = new THREE.Group()
  private readonly stage2 = new THREE.Group()
  private readonly engines: EngineRig[] = []
  private readonly gridfins: GridfinRig[] = []
  private readonly legs: LegRig[] = []
  private readonly rcsMounts: THREE.Object3D[] = []

  /**
   * 自建的 geometry 显式登记，dispose() 只释放这里登记的对象。
   * 不用 object.traverse() 盲扫场景树——羽流系统会把自己的网格挂到本类暴露的
   * 挂载点（exhaustExit / rcsMounts）上，traverse 会连带碰到那些外部资源，
   * 造成跨模块的释放耦合。
   */
  private readonly ownedGeometries: THREE.BufferGeometry[] = []

  private stage2Separated = false
  private readonly stage2DriftVelocity = new THREE.Vector3()
  private readonly stage2SeparationPosition = new THREE.Vector3()
  private readonly stage2SeparationQuaternion = new THREE.Quaternion()
  private stage2SeparationTime = 0
  private legDeployRatioSmoothed = 0

  constructor() {
    this.materials = buildMaterials()
    this.buildStage1()
    this.buildStage2()
    this.object.add(this.stage1)
    this.object.add(this.stage2)
  }

  /** 创建网格并登记其 geometry 供 dispose() 释放。 */
  private trackMesh(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
    this.ownedGeometries.push(geometry)
    return new THREE.Mesh(geometry, material)
  }

  private buildStage1(): void {
    const bodyGeometry = new THREE.CylinderGeometry(BODY_RADIUS, BODY_RADIUS, STAGE1_LENGTH, 24, 1, true)
    const body = this.trackMesh(bodyGeometry, this.materials.hull)
    this.stage1.add(body)

    const interstageGeometry = new THREE.CylinderGeometry(BODY_RADIUS * 1.01, BODY_RADIUS, 3, 24, 1, true)
    const interstage = this.trackMesh(interstageGeometry, this.materials.interstage)
    interstage.position.y = STAGE1_HALF - 1.5
    this.stage1.add(interstage)

    for (let i = 0; i < 8; i++) {
      this.engines.push(this.buildOuterEngine(ENGINE_ANGLES[i]!))
    }
    this.engines.unshift(this.buildCenterEngine())

    for (let i = 0; i < 4; i++) {
      this.gridfins.push(this.buildGridfin((i / 4) * Math.PI * 2))
    }
    for (let i = 0; i < 4; i++) {
      this.legs.push(this.buildLeg((i / 4) * Math.PI * 2 + Math.PI / 4))
    }

    // 冷气 RCS 推力器组，安装于箭体上部周向 [docs/01 §2.5]，位置为渲染层视觉估计
    const rcsY = STAGE1_HALF - 1.0
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2
      const mount = new THREE.Object3D()
      mount.position.set(BODY_RADIUS * Math.cos(angle), rcsY, -BODY_RADIUS * Math.sin(angle))
      mount.rotation.y = angle
      this.stage1.add(mount)
      this.rcsMounts.push(mount)
    }
  }

  private buildNozzleMesh(): THREE.Mesh {
    const geometry = new THREE.ConeGeometry(NOZZLE_EXIT_RADIUS, NOZZLE_HEIGHT, 14, 1, true)
    const mesh = this.trackMesh(geometry, this.materials.nozzle)
    mesh.position.y = -NOZZLE_HEIGHT / 2
    return mesh
  }

  private buildCenterEngine(): EngineRig {
    const gimbalPivot = new THREE.Group()
    gimbalPivot.position.set(0, -STAGE1_HALF, 0)
    const nozzle = this.buildNozzleMesh()
    gimbalPivot.add(nozzle)
    const exhaustExit = new THREE.Object3D()
    exhaustExit.position.y = -NOZZLE_HEIGHT
    gimbalPivot.add(exhaustExit)
    this.stage1.add(gimbalPivot)
    return { mount: gimbalPivot, gimbalPivot, exhaustExit }
  }

  private buildOuterEngine(angle: number): EngineRig {
    const mount = new THREE.Object3D()
    mount.position.set(
      NOZZLE_OUTER_RADIUS * Math.cos(angle),
      -STAGE1_HALF,
      NOZZLE_OUTER_RADIUS * Math.sin(angle),
    )
    const nozzle = this.buildNozzleMesh()
    mount.add(nozzle)
    const exhaustExit = new THREE.Object3D()
    exhaustExit.position.y = -NOZZLE_HEIGHT
    mount.add(exhaustExit)
    this.stage1.add(mount)
    return { mount, exhaustExit }
  }

  private buildGridfin(angle: number): GridfinRig {
    const mountPivot = new THREE.Object3D()
    mountPivot.position.set(BODY_RADIUS * Math.cos(angle), GRIDFIN_MOUNT_Y, -BODY_RADIUS * Math.sin(angle))
    mountPivot.rotation.y = angle
    this.stage1.add(mountPivot)

    const deployPivot = new THREE.Object3D()
    mountPivot.add(deployPivot)

    const deflectPivot = new THREE.Object3D()
    deployPivot.add(deflectPivot)

    const finGeometry = new THREE.BoxGeometry(GRIDFIN_CHORD, GRIDFIN_SPAN, 0.06)
    const fin = this.trackMesh(finGeometry, this.materials.gridfin)
    fin.position.y = GRIDFIN_SPAN / 2
    deflectPivot.add(fin)

    return { mountPivot, deployPivot, deflectPivot, deployRatio: 0 }
  }

  private buildLeg(angle: number): LegRig {
    const mountPivot = new THREE.Object3D()
    mountPivot.position.set(BODY_RADIUS * Math.cos(angle), LEG_MOUNT_Y, -BODY_RADIUS * Math.sin(angle))
    mountPivot.rotation.y = angle
    this.stage1.add(mountPivot)

    const deployPivot = new THREE.Object3D()
    mountPivot.add(deployPivot)

    const strutGeometry = new THREE.CylinderGeometry(0.12, 0.08, LEG_STRUT_LENGTH, 8)
    const strut = this.trackMesh(strutGeometry, this.materials.leg)
    strut.position.y = -LEG_STRUT_LENGTH / 2
    deployPivot.add(strut)

    const footGeometry = new THREE.CylinderGeometry(0.5, 0.5, 0.15, 12)
    const foot = this.trackMesh(footGeometry, this.materials.leg)
    foot.position.y = -LEG_STRUT_LENGTH
    deployPivot.add(foot)

    return { mountPivot, deployPivot }
  }

  private buildStage2(): void {
    const bodyGeometry = new THREE.CylinderGeometry(BODY_RADIUS * 0.98, BODY_RADIUS, UPPER_LENGTH * 0.55, 20)
    const body = this.trackMesh(bodyGeometry, this.materials.fairing)
    body.position.y = (UPPER_LENGTH * 0.55) / 2
    this.stage2.add(body)

    const noseGeometry = new THREE.ConeGeometry(BODY_RADIUS * 0.98, UPPER_LENGTH * 0.45, 20)
    const nose = this.trackMesh(noseGeometry, this.materials.fairing)
    nose.position.y = UPPER_LENGTH * 0.55 + (UPPER_LENGTH * 0.45) / 2
    this.stage2.add(nose)
  }

  /** 机载相机安装点（局部坐标系，随箭体固连）。 */
  getOnboardCameraOffset(): THREE.Vector3 {
    return new THREE.Vector3(BODY_RADIUS + 1.2, GRIDFIN_MOUNT_Y + 1.5, 0)
  }

  /** 供 PlumeSystem 挂载羽流网格；index 0 = 中心机，1~8 = 外圈八台。 */
  getEngineExhaustMounts(): THREE.Object3D[] {
    return this.engines.map((e) => e.exhaustExit)
  }

  /** 供 PlumeSystem 挂载 RCS 喷气效果，4 组，绕箭体上部周向均布。 */
  getRcsMounts(): THREE.Object3D[] {
    return this.rcsMounts
  }

  /** 一级当前世界坐标位置（供相机跟随使用）。 */
  getBodyPosition(): THREE.Vector3 {
    return this.stage1.position
  }

  /** 一级当前世界坐标姿态（供相机跟随使用）。 */
  getBodyQuaternion(): THREE.Quaternion {
    return this.stage1.quaternion
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt: number): void {
    const position = enuToThreeVector3(derived.enuPosition)
    const quaternion = attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll)
    this.stage1.position.copy(position)
    this.stage1.quaternion.copy(quaternion)

    const centerEngine = this.engines[0]!
    if (centerEngine.gimbalPivot) {
      centerEngine.gimbalPivot.rotation.x = actuator.gimbalPitch
      centerEngine.gimbalPivot.rotation.z = actuator.gimbalYaw
    }

    for (let i = 0; i < this.gridfins.length; i++) {
      const fin = this.gridfins[i]!
      const target = actuator.gridfinDeployed ? 1 : 0
      const step = GRIDFIN_DEPLOY_RATE * dt
      fin.deployRatio =
        fin.deployRatio < target
          ? Math.min(target, fin.deployRatio + step)
          : Math.max(target, fin.deployRatio - step)
      fin.deployPivot.rotation.z = -(Math.PI / 2) * fin.deployRatio
      const deflect = actuator.gridfinActual[i] ?? 0
      fin.deflectPivot.rotation.x = deflect
    }

    this.legDeployRatioSmoothed +=
      (actuator.legDeployRatio - this.legDeployRatioSmoothed) * Math.min(1, dt * 6)
    for (const leg of this.legs) {
      leg.deployPivot.rotation.z = -LEG_DEPLOY_MAX_ANGLE * this.legDeployRatioSmoothed
    }

    this.updateStage2Separation(state.phase, state.t, derived)
  }

  /**
   * 二级 + 整流罩分离前与一级刚性固连（挂在一级顶部）；分离后独立运动。
   *
   * 契约未提供二级自身的 VehicleState（VehicleState 只描述可回收的一级），
   * 分离后的二级运动因此只能是渲染层自行编造的示意性漂移——记录分离瞬间的
   * 位置、姿态与速度方向，此后按恒定速度外推，不再跟随一级后续的返场/
   * 再入/着陆运动。见交付报告「契约问题」。
   */
  private updateStage2Separation(phase: Phase, t: number, derived: DerivedState): void {
    const shouldBeSeparated =
      phase !== 'PRELAUNCH' &&
      phase !== 'LIFTOFF' &&
      phase !== 'PITCH_KICK' &&
      phase !== 'GRAVITY_TURN' &&
      phase !== 'MECO'

    if (shouldBeSeparated && !this.stage2Separated) {
      this.stage2Separated = true
      this.stage2SeparationTime = t

      const mountOffset = new THREE.Vector3(0, STAGE1_HALF, 0).applyQuaternion(this.stage1.quaternion)
      this.stage2SeparationPosition.copy(this.stage1.position).add(mountOffset)
      this.stage2SeparationQuaternion.copy(this.stage1.quaternion)

      const velocityThree = enuToThreeVector3(derived.enuVelocity)
      const noseDirection = new THREE.Vector3(0, 1, 0).applyQuaternion(this.stage1.quaternion)
      this.stage2DriftVelocity.copy(velocityThree).addScaledVector(noseDirection, 40)
    }

    if (!this.stage2Separated) {
      const mountOffset = new THREE.Vector3(0, STAGE1_HALF, 0).applyQuaternion(this.stage1.quaternion)
      this.stage2.position.copy(this.stage1.position).add(mountOffset)
      this.stage2.quaternion.copy(this.stage1.quaternion)
      return
    }

    const elapsed = t - this.stage2SeparationTime
    this.stage2.position
      .copy(this.stage2SeparationPosition)
      .addScaledVector(this.stage2DriftVelocity, elapsed)
    this.stage2.quaternion.copy(this.stage2SeparationQuaternion)
  }

  /** 重跑仿真时把二级放回一级顶部，恢复初始装配状态。 */
  reset(): void {
    this.stage2Separated = false
    this.legDeployRatioSmoothed = 0
    for (const fin of this.gridfins) {
      fin.deployRatio = 0
      fin.deployPivot.rotation.z = 0
      fin.deflectPivot.rotation.x = 0
    }
  }

  dispose(): void {
    for (const geometry of this.ownedGeometries) {
      geometry.dispose()
    }
    for (const material of Object.values(this.materials)) {
      material.dispose()
    }
  }
}

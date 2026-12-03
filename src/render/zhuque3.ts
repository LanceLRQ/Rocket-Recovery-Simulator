import * as THREE from 'three'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { ZHUQUE3_SPEC as spec } from '@/vehicle/zhuque3'
import { attitudeToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { bellNozzleGeometry, fairingGeometry, gridFinGeometry, heatShieldGeometry, legPanelGeometry } from './rocketGeometry'
import { paintSurfaceMap, stainlessSteelTextures } from './textures'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

export const ZHUQUE3_LENGTH = spec.totalLength
/** 视觉净空。发射工位支座、喷管最低点和展开后脚底使用同一模型基准。 */
export const ZHUQUE3_NOZZLE_CLEARANCE = 1.15
const RADIUS = spec.diameter / 2
const STAGE_JOINT_Y = ZHUQUE3_NOZZLE_CLEARANCE + spec.length
const INTERSTAGE_Y = STAGE_JOINT_Y - 4.15
const SKIRT_TOP_Y = ZHUQUE3_NOZZLE_CLEARANCE + 3.35
const NOZZLE_HEIGHT = 1.36
const NOZZLE_EXIT_RADIUS = 0.45
const LEG_HINGE_X = RADIUS + 0.12
const LEG_HINGE_Y = ZHUQUE3_NOZZLE_CLEARANCE + 2.9
const FOOT_RADIUS = 0.46
const FOOT_HEIGHT = 0.19
const LEG_REACH = spec.landingLegs!.span / 2 - FOOT_RADIUS - LEG_HINGE_X
const LEG_LENGTH = Math.hypot(LEG_REACH, LEG_HINGE_Y)
const LEG_DEPLOYED_ANGLE = Math.atan2(LEG_REACH, LEG_HINGE_Y)
const LEG_ACTUATOR_ANCHOR = new THREE.Vector3(-0.02, 4.6, 0)
const UP = new THREE.Vector3(0, 1, 0)
const ATTACHED_PHASES = new Set<Phase>(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'])

interface LandingLeg {
  radial: THREE.Group
  main: THREE.Group
  foot: THREE.Mesh
  sleeve: THREE.Mesh
  piston: THREE.Mesh
}

export class Zhuque3Model implements VehicleModel {
  readonly object = new THREE.Group()
  readonly plumeProfile: PlumeProfile = {
    propellant: 'METHANE',
    palette: 'BLUE_METHANE',
    exitRadii: Array.from({ length: spec.engine.count }, () => NOZZLE_EXIT_RADIUS),
    minLength: 7,
    maxLength: 29,
    firingIndices: spec.firingNozzles,
    perEngineIntensity: count => count === 9 ? 0.38 : count === 3 ? 0.63 : 0.82,
  }

  private readonly booster = new THREE.Group()
  private readonly upperStage = new THREE.Group()
  private readonly exhaust: THREE.Object3D[] = []
  private readonly gimbals: THREE.Group[] = []
  private readonly fins: { deployment: THREE.Group; deflection: THREE.Group }[] = []
  private readonly legs: LandingLeg[] = []
  private readonly rcs: THREE.Object3D[] = []
  private readonly geometries = new Set<THREE.BufferGeometry>()
  private readonly materials = new Set<THREE.Material>()
  private readonly textures = new Set<THREE.Texture>()
  private readonly bodyPosition = new THREE.Vector3()
  private readonly legDirection = new THREE.Vector3()
  private readonly legGroundNormal = new THREE.Vector3()
  private readonly bodyGroundNormal = new THREE.Vector3()
  private readonly inverseLegRotation = new THREE.Quaternion()
  private readonly separationPosition = new THREE.Vector3()
  private readonly separationVelocity = new THREE.Vector3()
  private separationTime: number | null = null

  constructor() {
    this.booster.name = 'zq3-first-stage'
    this.upperStage.name = 'zq3-upper-stage'
    this.object.add(this.booster, this.upperStage)

    const brushed = stainlessSteelTextures({ height: 1536, rings: 16, seamColumns: 3, seed: 303 })
    const livery = paintSurfaceMap(brushed.map, (ctx, width, height) => {
      ctx.fillStyle = '#1664d8'
      for (const start of [0.11, 0.87]) ctx.fillRect(0, height * start, width, height * 0.013)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      for (const u of [0.25, 0.75]) {
        ctx.save()
        ctx.translate(u * width, height * 0.42)
        ctx.rotate(-Math.PI / 2)
        ctx.font = 'bold 73px Arial, sans-serif'
        ctx.fillStyle = '#165eb7'
        ctx.fillText('LANDSPACE', 0, 0)
        ctx.restore()

        ctx.fillStyle = '#16436c'
        ctx.font = 'bold 28px "PingFang SC", "Noto Sans SC", sans-serif'
        ctx.fillText('朱雀三号', u * width, height * 0.65)
        ctx.font = 'bold 32px Arial, sans-serif'
        ctx.fillText('ZQ-3', u * width, height * 0.685)
      }
    })
    this.textures.add(brushed.map).add(brushed.roughnessMap).add(livery)
    if (brushed.normalMap) this.textures.add(brushed.normalMap)
    const steel = new THREE.MeshStandardMaterial({
      map: brushed.map, roughnessMap: brushed.roughnessMap, normalMap: brushed.normalMap ?? null,
      normalScale: new THREE.Vector2(0.48, 0.48), metalness: 0.78, roughness: 1,
    })
    const hull = steel.clone()
    hull.map = livery
    const dark = new THREE.MeshStandardMaterial({ color: 0x24282c, metalness: 0.32, roughness: 0.81 })
    const titanium = new THREE.MeshStandardMaterial({ color: 0x646a70, metalness: 0.65, roughness: 0.68 })
    const bell = new THREE.MeshStandardMaterial({ color: 0x74635d, metalness: 0.68, roughness: 0.68 })

    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], name = '') => {
      this.geometries.add(geometry)
      for (const item of Array.isArray(material) ? material : [material]) this.materials.add(item)
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = name
      parent.add(mesh)
      return mesh
    }
    const cylinder = (parent: THREE.Object3D, radius: number, bottom: number, top: number, material: THREE.Material, name = '') => {
      const mesh = add(parent, new THREE.CylinderGeometry(radius, radius, top - bottom, 64, 1, true), material, name)
      mesh.position.y = (bottom + top) / 2
      return mesh
    }

    cylinder(this.booster, RADIUS, SKIRT_TOP_Y, INTERSTAGE_Y, hull, 'zq3-core')
    cylinder(this.booster, RADIUS, INTERSTAGE_Y, STAGE_JOINT_Y, dark, 'zq3-interstage')
    cylinder(this.booster, RADIUS, ZHUQUE3_NOZZLE_CLEARANCE, SKIRT_TOP_Y, dark, 'zq3-heat-skirt')
    cylinder(this.booster, RADIUS + 0.035, STAGE_JOINT_Y - 0.18, STAGE_JOINT_Y, titanium)
    const interstageDeck = add(this.booster, new THREE.CircleGeometry(RADIUS, 64), dark)
    interstageDeck.rotation.x = -Math.PI / 2
    interstageDeck.position.y = STAGE_JOINT_Y - 1.55

    const fairingBase = 11.0
    const boattail = 1.25
    const fairingBarrel = 3.75
    cylinder(this.upperStage, RADIUS, 0, fairingBase, steel, 'zq3-second-stage')
    const fairing = add(this.upperStage, fairingGeometry({
      bodyRadius: RADIUS, fairingRadius: spec.fairingDiameter! / 2, boattailLength: boattail,
      cylinderLength: fairingBarrel, noseLength: ZHUQUE3_LENGTH - spec.length - fairingBase - boattail - fairingBarrel,
      radialSegments: 64,
    }), steel, 'zq3-fairing')
    fairing.position.y = fairingBase
    add(this.upperStage, heatShieldGeometry(RADIUS, [[0, 0]], 1.17), dark)
    // 二级喷管收在对接线内，分离后可从下方看到。
    const upperNozzle = add(this.upperStage, bellNozzleGeometry({ height: 1.5, throatRadius: 0.27, exitRadius: 1.08 }), [titanium, bell])
    upperNozzle.position.y = 0.08

    const enginePositions = spec.engineLayout.flatMap(ring => Array.from({ length: ring.count }, (_, i) => {
      const angle = 2 * Math.PI * i / ring.count
      const radius = RADIUS * 0.67 * ring.radius
      return [radius * Math.cos(angle), radius * Math.sin(angle)] as const
    }))
    const deck = add(this.booster, heatShieldGeometry(RADIUS, enginePositions, 0.26), dark, 'zq3-engine-deck')
    deck.position.y = ZHUQUE3_NOZZLE_CLEARANCE + NOZZLE_HEIGHT
    const nozzle = bellNozzleGeometry({ height: NOZZLE_HEIGHT, throatRadius: 0.18, exitRadius: NOZZLE_EXIT_RADIUS })
    enginePositions.forEach(([x, z], i) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, deck.position.y, z)
      this.booster.add(pivot)
      // 规格中的三机组是中心与一对相向外圈机。再加垂直方向的一对，形成五个可摆挂点。
      if (spec.engine.gimballedNozzles?.includes(i)) this.gimbals.push(pivot)
      add(pivot, nozzle, [titanium, bell], 'zq3-nozzle')
      const exit = new THREE.Object3D()
      exit.position.y = -NOZZLE_HEIGHT
      pivot.add(exit)
      this.exhaust.push(exit)
    })

    const strake = new THREE.Shape()
    strake.moveTo(RADIUS - 0.05, 8.1)
    strake.quadraticCurveTo(RADIUS + 0.47, 10.5, RADIUS + 0.53, 15.5)
    strake.lineTo(RADIUS + 0.53, 34.5)
    strake.quadraticCurveTo(RADIUS + 0.49, 37.3, RADIUS - 0.05, 39.9)
    strake.closePath()
    const strakeGeometry = new THREE.ExtrudeGeometry(strake, { depth: 0.18, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 2 })
    strakeGeometry.translate(0, 0, -0.09)
    for (const angle of [0, Math.PI]) add(this.booster, strakeGeometry, titanium, 'zq3-strake').rotation.y = angle

    const finSpan = 1.55
    const finGeometry = gridFinGeometry({ span: finSpan, chord: 1.78, depth: 0.22, cellPitch: 0.24 })
    const finVertices = finGeometry.getAttribute('position')
    for (let i = 0; i < finVertices.count; i++) {
      // 先收窄铰链端，再在宽端偏移外缘，形成 P 型局部后掠外框。
      const t = finVertices.getY(i) / finSpan
      const shoulder = THREE.MathUtils.smoothstep(t, 0.06, 0.48)
      const sweep = THREE.MathUtils.smoothstep(t, 0.57, 1)
      finVertices.setZ(i, finVertices.getZ(i) * (0.57 + 0.43 * shoulder) + 0.27 * sweep - 0.12 * (1 - shoulder))
    }
    finGeometry.computeVertexNormals()
    const finBracket = new THREE.BoxGeometry(0.34, 0.6, 0.79)
    const rcsBlock = new THREE.BoxGeometry(0.15, 0.32, 0.49)
    const finHeight = STAGE_JOINT_Y - 2.1
    for (let i = 0; i < spec.gridFin!.count; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = i * Math.PI / 2
      this.booster.add(radial)
      add(radial, finBracket, titanium).position.set(RADIUS + 0.09, finHeight - 0.17, 0)
      const deployment = new THREE.Group()
      deployment.position.set(RADIUS + 0.16, finHeight, 0)
      radial.add(deployment)
      const deflection = new THREE.Group()
      deflection.position.x = 0.15
      deployment.add(deflection)
      add(deflection, finGeometry, titanium, 'zq3-grid-fin')
      this.fins.push({ deployment, deflection })
      const port = add(radial, rcsBlock, dark, 'zq3-rcs-port')
      port.position.set(RADIUS + 0.06, finHeight - 1.26, 0.61)
      this.rcs.push(port)
    }

    const legGeometry = legPanelGeometry({
      length: LEG_LENGTH - 0.15, rootWidth: 1.18, tipWidth: 0.58, rootThickness: 0.44, tipThickness: 0.16,
    })
    const footGeometry = new THREE.CylinderGeometry(0.36, FOOT_RADIUS, FOOT_HEIGHT, 20)
    footGeometry.translate(0, FOOT_HEIGHT / 2, 0)
    const legHinge = new THREE.BoxGeometry(0.44, 0.78, 0.94)
    const sleeve = new THREE.CylinderGeometry(0.145, 0.145, 1, 12)
    const piston = new THREE.CylinderGeometry(0.084, 0.084, 1, 12)
    for (let i = 0; i < spec.landingLegs!.count; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = (i + 0.5) * Math.PI / 2
      radial.position.set(Math.cos(radial.rotation.y) * LEG_HINGE_X, LEG_HINGE_Y, -Math.sin(radial.rotation.y) * LEG_HINGE_X)
      radial.name = 'zq3-landing-leg'
      this.booster.add(radial)
      add(radial, legHinge, dark)
      const main = new THREE.Group()
      radial.add(main)
      add(main, legGeometry, titanium, 'zq3-leg-fairing')
      const foot = add(main, footGeometry, dark, 'zq3-foot')
      this.legs.push({ radial, main, foot, sleeve: add(radial, sleeve, dark), piston: add(radial, piston, titanium) })
    }
    this.reset()
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, _dt: number): void {
    enuToThreeVector3(derived.enuPosition, this.booster.position)
    this.booster.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    for (const gimbal of this.gimbals) gimbal.rotation.set(actuator.gimbalPitch, 0, actuator.gimbalYaw)
    this.fins.forEach(({ deployment, deflection }, i) => {
      deployment.rotation.z = -Math.PI / 2 * actuator.gridfinDeployRatio
      deflection.rotation.y = actuator.gridfinActual[i] ?? 0
    })
    this.setLegDeployment(actuator.legDeployRatio, state.phase === 'TOUCHDOWN')

    if (ATTACHED_PHASES.has(state.phase) || (state.phase === 'FAILED' && this.separationTime === null)) {
      this.separationTime = null
      this.attachUpperStage()
      return
    }
    if (this.separationTime === null) {
      this.attachUpperStage()
      this.separationTime = state.t
      this.separationPosition.copy(this.upperStage.position)
      enuToThreeVector3(derived.enuVelocity, this.separationVelocity)
      // 仿真只提供一级状态。离架后以分离瞬间的速度和沿箭轴的推离速度延续上面级画面。
      this.separationVelocity.addScaledVector(this.bodyPosition.copy(UP).applyQuaternion(this.booster.quaternion), 32)
    }
    this.upperStage.position.copy(this.separationPosition).addScaledVector(this.separationVelocity, state.t - this.separationTime)
  }

  private attachUpperStage(): void {
    this.upperStage.quaternion.copy(this.booster.quaternion)
    this.upperStage.position.set(0, STAGE_JOINT_Y, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }

  private setLegDeployment(ratio: number, touchdown = false): void {
    const angle = THREE.MathUtils.lerp(Math.PI, LEG_DEPLOYED_ANGLE, ratio)
    const lowerDistance = LEG_LENGTH * 0.63
    const direction = this.legDirection.set(lowerDistance * Math.sin(angle), -lowerDistance * Math.cos(angle), 0).sub(LEG_ACTUATOR_ANCHOR)
    const length = direction.length()
    direction.multiplyScalar(1 / Math.max(length, 1e-5))
    const settle = touchdown && ratio === 1
    if (settle) this.bodyGroundNormal.copy(UP).applyQuaternion(this.inverseLegRotation.copy(this.booster.quaternion).invert())
    for (const leg of this.legs) {
      leg.main.rotation.z = angle
      // 收拢时脚掌沿箭身竖贴；完全展开时旋回水平，脚垫底面落在物理触地平面上。
      leg.foot.position.set(0, -LEG_LENGTH, 0)
      leg.foot.rotation.set(0, 0, -angle + (1 - ratio) * Math.PI / 2)
      if (settle) {
        // 触地时脚垫补偿箭体剩余的小倾角。补偿范围受脚垫厚度限制，保留倾倒姿态。
        const normal = this.legGroundNormal.copy(this.bodyGroundNormal)
          .applyQuaternion(this.inverseLegRotation.copy(leg.radial.quaternion).invert())
          .applyQuaternion(this.inverseLegRotation.copy(leg.main.quaternion).invert())
        const offset = LEG_LENGTH * normal.y - this.bodyGroundNormal.dot(leg.radial.position)
        if (Math.abs(offset) <= FOOT_HEIGHT / 2) {
          leg.foot.position.addScaledVector(normal, offset)
          leg.foot.quaternion.setFromUnitVectors(UP, normal)
        }
      }
      leg.sleeve.position.copy(LEG_ACTUATOR_ANCHOR).addScaledVector(direction, length * 0.29)
      leg.sleeve.quaternion.setFromUnitVectors(UP, direction)
      leg.sleeve.scale.y = length * 0.58
      leg.piston.position.copy(LEG_ACTUATOR_ANCHOR).addScaledVector(direction, length * 0.75)
      leg.piston.quaternion.copy(leg.sleeve.quaternion)
      leg.piston.scale.y = length * 0.5
    }
  }

  reset(): void {
    this.separationTime = null
    this.attachUpperStage()
    for (const gimbal of this.gimbals) gimbal.rotation.set(0, 0, 0)
    for (const { deployment, deflection } of this.fins) {
      deployment.rotation.z = 0
      deflection.rotation.y = 0
    }
    this.setLegDeployment(0)
  }

  getEngineExhaustMounts(): THREE.Object3D[] { return this.exhaust }
  getRcsMounts(): THREE.Object3D[] { return this.rcs }
  getBasePosition(): THREE.Vector3 { return this.booster.position }
  getBodyQuaternion(): THREE.Quaternion { return this.booster.quaternion }
  getOnboardCameraOffset(): THREE.Vector3 { return new THREE.Vector3(8, spec.length * 0.86, 0) }
  getOnboardCameraAim(): THREE.Vector3 { return new THREE.Vector3() }

  getBodyPosition(): THREE.Vector3 {
    return this.bodyPosition.set(0, ZHUQUE3_NOZZLE_CLEARANCE + spec.length / 2, 0)
      .applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.textures) texture.dispose()
  }
}

import * as THREE from 'three'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { ZHUQUE3_SPEC as spec } from '@/vehicle/zhuque3'
import { attitudeToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { bellNozzleGeometry, fairingGeometry, gridFinGeometry, gridFinHingeY, gridFinHousingGeometry, heatShieldGeometry, zhuque3LegFairingGeometry } from './rocketGeometry'
import { beamGeometry, mergeAll } from './structureGeometry'
import type { PlumeProfile, VehicleModel } from './vehicleModel'
import { createZhuque3Livery } from './zhuque3Livery'

const VARIANTS = spec.variants!
const BASELINE = VARIANTS[0]!

export const ZHUQUE3_LENGTH = spec.totalLength
/** 视觉净空。发射工位支座、喷管最低点和展开后脚底使用同一模型基准。 */
export const ZHUQUE3_NOZZLE_CLEARANCE = 1.15
const RADIUS = spec.diameter / 2
const STAGE_JOINT_Y = ZHUQUE3_NOZZLE_CLEARANCE + spec.length
const INTERSTAGE_Y = STAGE_JOINT_Y - 5.55
const SKIRT_TOP_Y = ZHUQUE3_NOZZLE_CLEARANCE + 5.25
const NOZZLE_HEIGHT = 1.36
const NOZZLE_EXIT_RADIUS = 0.45
const SKIRT_BASE_Y = ZHUQUE3_NOZZLE_CLEARANCE + NOZZLE_HEIGHT
const SKIRT_BASE_RADIUS = RADIUS - 0.12
const LEG_HINGE_X = RADIUS + 0.27
const LEG_HINGE_Y = SKIRT_BASE_Y + 0.13
const FOOT_RADIUS = 0.46
const FOOT_HEIGHT = 0.19
const LEG_REACH = spec.landingLegs!.span / 2 - FOOT_RADIUS - LEG_HINGE_X
const LEG_LENGTH = Math.hypot(LEG_REACH, LEG_HINGE_Y)
const LEG_DEPLOYED_ANGLE = Math.atan2(LEG_REACH, LEG_HINGE_Y)
const LEG_ANKLE = new THREE.Vector3(0.025, -LEG_LENGTH + 0.41, 0)
const FOOT_FROM_ANKLE = new THREE.Vector3(0, -LEG_LENGTH, 0).sub(LEG_ANKLE)
const LEG_ACTUATOR_ANCHOR = new THREE.Vector3(0.055, 5.14 - LEG_HINGE_Y, 0)
const STRUT_STAGE_LENGTH = 2.34
const STRUT_TOP_OFFSET = 0.09
const STRUT_BOTTOM_OFFSET = 0.08
const UP = new THREE.Vector3(0, 1, 0)
const LEG_HINGE_AXIS = new THREE.Vector3(0, 0, 1)
const ATTACHED_PHASES = new Set<Phase>(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'])

interface LandingLeg {
  radial: THREE.Group
  main: THREE.Group
  foot: THREE.Mesh
  strut: THREE.Group
  middleSleeve: THREE.Mesh
  piston: THREE.Mesh
}

export class Zhuque3Model implements VehicleModel {
  readonly object = new THREE.Group()
  readonly variantId: string
  readonly stackLength: number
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
  private readonly textures: Set<THREE.Texture>
  private readonly bodyPosition = new THREE.Vector3()
  private readonly legDirection = new THREE.Vector3()
  private readonly legGroundNormal = new THREE.Vector3()
  private readonly bodyGroundNormal = new THREE.Vector3()
  private readonly inverseLegRotation = new THREE.Quaternion()
  private readonly separationPosition = new THREE.Vector3()
  private readonly separationVelocity = new THREE.Vector3()
  private separationTime: number | null = null

  constructor(environment?: THREE.Texture, variantId = spec.defaultVariant) {
    const variant = VARIANTS.find(item => item.id === variantId) ?? BASELINE
    this.variantId = variant.id
    this.stackLength = variant.totalLength
    this.booster.name = 'zq3-first-stage'
    this.upperStage.name = 'zq3-upper-stage'
    this.object.add(this.booster, this.upperStage)

    const fairingHeight = variant.fairingLength ?? this.stackLength - spec.length - 8.6
    const fairingBase = this.stackLength - spec.length - fairingHeight
    const boattail = 1.3
    const fairingBarrel = 6.15
    const livery = createZhuque3Livery(spec.fairingDiameter!, fairingHeight, boattail, environment)
    this.textures = livery.textures
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c2024, metalness: 0.32, roughness: 0.7 })
    const titanium = new THREE.MeshStandardMaterial({ color: 0x838c95, metalness: 0.72, roughness: 0.43 })
    const hardware = new THREE.MeshStandardMaterial({ color: 0xb4babf, metalness: 0.68, roughness: 0.37 })
    const polished = new THREE.MeshStandardMaterial({ color: 0xc4c9c8, metalness: 0.77, roughness: 0.27 })
    const bell = new THREE.MeshStandardMaterial({ color: 0x78736d, metalness: 0.75, roughness: 0.5 })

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

    cylinder(this.booster, RADIUS, SKIRT_TOP_Y, INTERSTAGE_Y, livery.hull, 'zq3-core')
    cylinder(this.booster, RADIUS, INTERSTAGE_Y, STAGE_JOINT_Y, livery.interstage, 'zq3-interstage')
    const skirt = new THREE.CylinderGeometry(RADIUS, SKIRT_BASE_RADIUS, SKIRT_TOP_Y - SKIRT_BASE_Y, 64, 1, true)
    add(this.booster, skirt, livery.white, 'zq3-heat-skirt').position.y = (SKIRT_TOP_Y + SKIRT_BASE_Y) / 2
    cylinder(this.booster, SKIRT_BASE_RADIUS + 0.045, SKIRT_BASE_Y, SKIRT_BASE_Y + 0.21, livery.white)
    cylinder(this.booster, SKIRT_BASE_RADIUS + 0.065, SKIRT_BASE_Y, SKIRT_BASE_Y + 0.075, hardware, 'zq3-skirt-lock-ring')
    cylinder(this.booster, RADIUS + 0.028, SKIRT_TOP_Y - 0.03, SKIRT_TOP_Y + 0.49, titanium)
    const skirtRibs = Array.from({ length: 88 }, (_, i) => new THREE.BoxGeometry(0.08, 0.52, 0.06)
      .translate(RADIUS + 0.04, SKIRT_TOP_Y + 0.24, 0).rotateY(i * 2 * Math.PI / 88))
    add(this.booster, mergeAll(skirtRibs), hardware, 'zq3-skirt-rib-ring')
    cylinder(this.booster, RADIUS + 0.035, STAGE_JOINT_Y - 0.11, STAGE_JOINT_Y, titanium)
    const interstageDeck = add(this.booster, new THREE.CircleGeometry(RADIUS, 64), dark)
    interstageDeck.rotation.x = -Math.PI / 2
    interstageDeck.position.y = STAGE_JOINT_Y - 1.55

    cylinder(this.upperStage, RADIUS, 0, fairingBase, livery.upper, 'zq3-second-stage')
    const fairingShell = fairingGeometry({
      bodyRadius: RADIUS, fairingRadius: spec.fairingDiameter! / 2, boattailLength: boattail,
      cylinderLength: fairingBarrel, noseLength: fairingHeight - boattail - fairingBarrel,
      radialSegments: 64,
    })
    // LatheGeometry 默认按轮廓顶点序号分配 v。按真实高度展开，让国旗与底部肋条落在各自分段。
    const fairingUv = fairingShell.getAttribute('uv')
    const fairingPositions = fairingShell.getAttribute('position')
    for (let i = 0; i < fairingUv.count; i++) fairingUv.setY(i, fairingPositions.getY(i) / fairingHeight)
    add(this.upperStage, fairingShell, livery.fairing, 'zq3-fairing').position.y = fairingBase
    add(this.upperStage, heatShieldGeometry(RADIUS, [[0, 0]], 1.17), dark)
    // 二级喷管收在对接线内，分离后可从下方看到。
    const upperNozzle = add(this.upperStage, bellNozzleGeometry({ height: 1.5, throatRadius: 0.27, exitRadius: 1.08 }), [titanium, bell])
    upperNozzle.position.y = 0.08

    const enginePositions = spec.engineLayout.flatMap(ring => Array.from({ length: ring.count }, (_, i) => {
      const angle = 2 * Math.PI * i / ring.count
      const radius = RADIUS * 0.67 * ring.radius
      return [radius * Math.cos(angle), radius * Math.sin(angle)] as const
    }))
    const deck = add(this.booster, heatShieldGeometry(SKIRT_BASE_RADIUS, enginePositions, 0.26), dark, 'zq3-engine-deck')
    deck.position.y = SKIRT_BASE_Y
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

    const strakeBottom = ZHUQUE3_NOZZLE_CLEARANCE + spec.length * 0.15
    const strakeTop = ZHUQUE3_NOZZLE_CLEARANCE + spec.length * 0.38
    const strakeReach = 1.02
    const strake = new THREE.Shape()
    strake.moveTo(RADIUS - 0.05, strakeBottom)
    strake.lineTo(RADIUS + strakeReach, strakeBottom + 1.03)
    strake.lineTo(RADIUS + strakeReach, strakeTop - 1.0)
    strake.lineTo(RADIUS - 0.05, strakeTop)
    strake.closePath()
    const strakeGeometry = new THREE.ExtrudeGeometry(strake, { depth: 0.18, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 2 })
    strakeGeometry.translate(0, 0, -0.09)
    const strakePositions = strakeGeometry.getAttribute('position')
    const strakeUv = strakeGeometry.getAttribute('uv')
    for (let i = 0; i < strakeUv.count; i++) {
      strakeUv.setXY(i, (strakePositions.getX(i) - RADIUS) / strakeReach, (strakePositions.getY(i) - strakeBottom) / (strakeTop - strakeBottom))
    }
    for (const angle of [Math.PI / 2, 3 * Math.PI / 2]) add(this.booster, strakeGeometry, livery.strake, 'zq3-strake').rotation.y = angle

    const finSpan = 1.8
    const finDepth = 0.22
    const standOff = 0.24
    const finGeometry = gridFinGeometry({ profile: 'zhuque3', span: finSpan, chord: 1.5, depth: finDepth, cellPitch: 0.21 })
    const gunmetal = new THREE.MeshStandardMaterial({ color: 0x1c2024, metalness: 0.74, roughness: 0.49 })
    const finBracket = gridFinHousingGeometry(0.34, standOff)
    const rcsBlock = new THREE.BoxGeometry(0.15, 0.32, 0.49)
    // 保持收起舵面的中心位于级间段接缝；+x 齿缘随展开从径向朝外转向箭底。
    const finHeight = INTERSTAGE_Y - finSpan / 2
    for (let i = 0; i < spec.gridFin!.count; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = i * Math.PI / 2
      this.booster.add(radial)
      add(radial, finBracket, titanium).position.set(RADIUS, finHeight, 0)
      const deployment = new THREE.Group()
      deployment.position.set(RADIUS + standOff, finHeight, 0)
      radial.add(deployment)
      const deflection = new THREE.Group()
      deployment.add(deflection)
      add(deflection, finGeometry, gunmetal, 'zq3-grid-fin').position.y = -gridFinHingeY(finDepth)
      this.fins.push({ deployment, deflection })
      const port = add(radial, rcsBlock, dark, 'zq3-rcs-port')
      port.position.set(RADIUS + 0.06, INTERSTAGE_Y - 0.61, 0.61)
      this.rcs.push(port)
    }

    const lathe = (profile: [number, number][], segments = 32) =>
      new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments)
    const blisterProfile = [new THREE.Vector2(0, 0), new THREE.Vector2(0.56, 0)]
    for (let i = 0; i <= 12; i++) {
      const angle = i * Math.PI / 24
      blisterProfile.push(new THREE.Vector2(0.56 * Math.cos(angle), 0.49 + 0.91 * Math.sin(angle)))
    }
    const blister = new THREE.LatheGeometry(blisterProfile, 32, 0, Math.PI)
      .scale(1.14, 1, 1).translate(2.015 - LEG_HINGE_X, -0.13, 0)
    const cover = zhuque3LegFairingGeometry(LEG_LENGTH)
    const beams = mergeAll([-1, 1].map(side => beamGeometry(
      new THREE.Vector3(0, 0, side * 0.88), new THREE.Vector3(LEG_ANKLE.x, LEG_ANKLE.y, side * 0.08), 0.255,
    )))
    const channels: THREE.BufferGeometry[] = []
    for (const [s, webX] of [[1.48, -0.35], [2.02, -0.35], [2.56, -0.355], [3.1, -0.34], [3.64, -0.315], [4.18, -0.28], [4.64, -0.24]] as const) {
      const t = s / -LEG_ANKLE.y
      const halfWidth = THREE.MathUtils.lerp(0.88, 0.08, t)
      // 槽底沿折面上翘并连到两根主梁。两道翻边留出中间凹槽及收起撑杆的净空。
      const web = [[LEG_ANKLE.x * t, -halfWidth], [webX, -halfWidth * 0.56],
        [webX, halfWidth * 0.56], [LEG_ANKLE.x * t, halfWidth]] as const
      for (const [y, depth, lip] of [[s - 0.08, 0.034, 0.047], [s - 0.046, 0.092, 0.015], [s + 0.046, 0.034, 0.047]] as const) {
        const outline = [...web.map(([x, z]) => new THREE.Vector2(x - 0.018, z)),
          ...web.map(([x, z]) => new THREE.Vector2(x + lip, z)).reverse()]
        channels.push(new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth, bevelEnabled: false })
          .rotateX(Math.PI / 2).translate(0, -y, 0))
      }
    }
    const ribs = mergeAll(channels)
    const footGeometry = lathe([[0, 0], [0.41, 0], [FOOT_RADIUS, 0.03], [FOOT_RADIUS, 0.066],
      [0.415, 0.095], [0.31, 0.103], [0.235, 0.153], [0.2, FOOT_HEIGHT], [0, FOOT_HEIGHT]]).scale(1, 1, 0.78)
    const lug = new THREE.Shape()
    lug.moveTo(-0.62, -0.16)
    lug.lineTo(0.02, -0.16)
    lug.quadraticCurveTo(0.18, -0.16, 0.18, 0)
    lug.quadraticCurveTo(0.18, 0.16, 0.02, 0.16)
    lug.lineTo(-0.36, 0.29)
    lug.lineTo(-0.62, 0.21)
    lug.closePath()
    const lugHole = new THREE.Path()
    lugHole.absarc(0, 0, 0.084, 0, Math.PI * 2, true)
    lug.holes.push(lugHole)
    const ear = new THREE.ExtrudeGeometry(lug, { depth: 0.075, bevelEnabled: false, curveSegments: 12 })
      .translate(0, 0, -0.0375)
    const clevis = mergeAll([ear.clone().translate(0, 0, -0.185), ear.translate(0, 0, 0.185)])
    const pin = new THREE.CylinderGeometry(0.082, 0.082, 0.54, 20).rotateX(Math.PI / 2)
    const pinHeads = mergeAll([-1, 1].map(side => new THREE.CylinderGeometry(0.11, 0.1, 0.065, 8)
      .rotateX(Math.PI / 2).translate(0, 0, side * 0.27)))
    const ankle = new THREE.CylinderGeometry(0.17, 0.17, 0.43, 24).rotateX(Math.PI / 2)
    const strutEye = new THREE.CylinderGeometry(0.143, 0.143, 0.27, 24).rotateX(Math.PI / 2)
    const barrel = (radius: number, bore: number) => lathe([
      [bore, 0], [radius + 0.015, 0], [radius + 0.015, 0.09], [radius, 0.11],
      [radius, STRUT_STAGE_LENGTH - 0.19], [radius + 0.019, STRUT_STAGE_LENGTH - 0.16],
      [radius + 0.019, STRUT_STAGE_LENGTH - 0.06], [radius + 0.006, STRUT_STAGE_LENGTH],
      [bore, STRUT_STAGE_LENGTH], [bore, 0],
    ])
    const outerBarrel = barrel(0.208, 0.18)
    const innerBarrel = barrel(0.155, 0.128)
    const piston = barrel(0.103, 0.073)
    for (let i = 0; i < spec.landingLegs!.count; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = (i + 0.5) * Math.PI / 2
      radial.position.set(Math.cos(radial.rotation.y) * LEG_HINGE_X, LEG_HINGE_Y, -Math.sin(radial.rotation.y) * LEG_HINGE_X)
      radial.name = 'zq3-landing-leg'
      this.booster.add(radial)
      add(radial, blister, livery.white, 'zq3-skirt-blister')
      for (const z of [-0.88, 0.88]) {
        add(radial, clevis, titanium, 'zq3-leg-hinge').position.z = z
        add(radial, pin, dark).position.z = z
        add(radial, pinHeads, hardware).position.z = z
      }
      add(radial, clevis, titanium, 'zq3-strut-clevis').position.copy(LEG_ACTUATOR_ANCHOR)
      add(radial, pin, dark).position.copy(LEG_ACTUATOR_ANCHOR)
      add(radial, pinHeads, hardware).position.copy(LEG_ACTUATOR_ANCHOR)
      const main = new THREE.Group()
      radial.add(main)
      add(main, cover, dark, 'zq3-leg-fairing')
      add(main, beams, dark, 'zq3-leg-frame')
      add(main, ribs, hardware, 'zq3-leg-channels')
      add(main, ankle, dark).position.copy(LEG_ANKLE)
      const foot = add(main, footGeometry, hardware, 'zq3-foot')
      const strut = new THREE.Group()
      strut.position.copy(LEG_ACTUATOR_ANCHOR)
      radial.add(strut)
      add(strut, strutEye, hardware)
      add(strut, outerBarrel, hardware, 'zq3-strut-barrel').position.y = STRUT_TOP_OFFSET
      const middleSleeve = add(strut, innerBarrel, hardware, 'zq3-strut-middle')
      const rod = add(strut, piston, polished, 'zq3-strut-piston')
      add(rod, strutEye, titanium).position.y = STRUT_STAGE_LENGTH + STRUT_BOTTOM_OFFSET
      this.legs.push({ radial, main, foot, strut, middleSleeve, piston: rod })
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
    const footAngle = THREE.MathUtils.lerp(Math.PI / 2, -LEG_DEPLOYED_ANGLE, ratio)
    const sin = Math.sin(angle)
    const cos = Math.cos(angle)
    const direction = this.legDirection.set(LEG_ANKLE.x * cos - LEG_ANKLE.y * sin, LEG_ANKLE.x * sin + LEG_ANKLE.y * cos, 0)
      .sub(LEG_ACTUATOR_ANCHOR)
    // 三段筒身各自等长，分摊伸长量，收展过程中相邻两级一直保留套合长度。
    const travel = direction.length() - STRUT_TOP_OFFSET - STRUT_STAGE_LENGTH - STRUT_BOTTOM_OFFSET
    direction.normalize()
    const settle = touchdown && ratio === 1
    if (settle) this.bodyGroundNormal.copy(UP).applyQuaternion(this.inverseLegRotation.copy(this.booster.quaternion).invert())
    for (const leg of this.legs) {
      leg.main.rotation.z = angle
      // 脚垫绕脚踝折入尖帽内侧；完全展开时底面回到物理触地平面。
      leg.foot.position.copy(FOOT_FROM_ANKLE).applyAxisAngle(LEG_HINGE_AXIS, footAngle + LEG_DEPLOYED_ANGLE).add(LEG_ANKLE)
      leg.foot.rotation.set(0, 0, footAngle)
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
      leg.strut.quaternion.setFromUnitVectors(UP, direction)
      leg.middleSleeve.position.y = STRUT_TOP_OFFSET + travel * 0.5
      leg.piston.position.y = STRUT_TOP_OFFSET + travel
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

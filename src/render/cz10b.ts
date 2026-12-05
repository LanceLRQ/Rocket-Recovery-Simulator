import * as THREE from 'three'
import type { ActuatorState, DerivedState, NetCatchMechanismState, Phase, VehicleState } from '@/types'
import { CZ10B_SPEC as spec } from '@/vehicle/cz10b'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { annularCollarGeometry, axialFairingGeometry, bellNozzleGeometry, fairingGeometry, gridFinGeometry, gridFinHousingGeometry, heatShieldGeometry, tankDomeGeometry } from './rocketGeometry'
import { beamGeometry, mergeAll, pipeGeometry } from './structureGeometry'
import { createCZ10BLivery } from './cz10bLivery'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

const VARIANTS = spec.variants!
const MAIDEN = VARIANTS[0]!
const RADIUS = spec.diameter / 2
const STAGE_JOINT = spec.length
const INTERSTAGE = 36.45
const SKIRT_TOP = 4.1
const NOZZLE_HEIGHT = 1.65
const EXIT_RADIUS = 0.55
const NOZZLE_RING_RADIUS = 1.64
const HOOK_BASE_Y = 29.45
const HOOK_PIVOT_X = RADIUS + 0.06
const HOOK_STOWED_ANGLE = -0.025
const HOOK_DEPLOYED_ANGLE = -Math.PI / 2
// 从展开后的承力点反算钩环安装位置，使模型接触点与物理网面一致。
const HOOK_CONTACT = new THREE.Vector2(spec.hooks!.span / 2 - HOOK_PIVOT_X, spec.hooks!.height - HOOK_BASE_Y)
  .rotateAround(new THREE.Vector2(), -HOOK_DEPLOYED_ANGLE)
const ATTACHED_PHASES = new Set<Phase>(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'])
const SOOT_RATES: Partial<Record<Phase, number>> = {
  ENTRY_BURN: 0.062, AERO_DESCENT: 0.024, LANDING_BURN: 0.018,
}
const SOOT_EASTER_EGG_FLOOR = 0.55

export class CZ10BModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly variantId: string
  readonly stackLength: number
  readonly plumeProfile: PlumeProfile = {
    propellant: 'KEROSENE',
    exitRadii: Array.from({ length: spec.engine.count }, () => EXIT_RADIUS),
    minLength: 8,
    maxLength: 33,
    firingIndices: spec.firingNozzles,
    perEngineIntensity: count => count === 7 ? 0.44 : count === 3 ? 0.64 : 0.86,
  }

  private readonly booster = new THREE.Group()
  private readonly upperStage = new THREE.Group()
  private readonly exhaust: THREE.Object3D[] = []
  private readonly rcs: THREE.Object3D[] = []
  private readonly gimbals: THREE.Group[] = []
  private readonly fins: { hinge: THREE.Group; deflection: THREE.Group }[] = []
  private readonly hooks: { hinge: THREE.Group; claw: THREE.Group }[] = []
  private readonly geometries = new Set<THREE.BufferGeometry>()
  private readonly materials = new Set<THREE.Material>()
  private readonly livery = createCZ10BLivery()
  private readonly bodyPosition = new THREE.Vector3()
  private readonly framingPosition = new THREE.Vector3()
  private readonly upperOrigin = new THREE.Vector3()
  private readonly upperVelocity = new THREE.Vector3()
  private readonly upperAttitude = new THREE.Quaternion()
  private readonly pitchAxis = new THREE.Vector3(1, 0, 0)
  private separationTime: number | null = null
  private sawAttachedStage = false
  private sootLevel = 0
  private sootEnabled = false

  constructor(variantId = spec.defaultVariant) {
    const variant = VARIANTS.find(item => item.id === variantId) ?? MAIDEN
    this.variantId = variant.id
    this.stackLength = variant.totalLength
    this.object.name = 'cz10b'
    this.booster.name = 'cz10b-first-stage'
    this.upperStage.name = 'cz10b-upper-stage'
    this.object.add(this.booster, this.upperStage)

    const white = new THREE.MeshStandardMaterial({ color: 0xe4e7e6, metalness: 0.23, roughness: 0.58 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x242830, metalness: 0.36, roughness: 0.72 })
    const titanium = new THREE.MeshStandardMaterial({ color: 0x939fa8, metalness: 0.62, roughness: 0.46 })
    const bell = new THREE.MeshStandardMaterial({ color: 0x57514d, metalness: 0.52, roughness: 0.64 })
    const gunmetal = new THREE.MeshStandardMaterial({ color: 0x292f37, metalness: 0.61, roughness: 0.53 })
    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], name = '') => {
      this.geometries.add(geometry)
      for (const item of Array.isArray(material) ? material : [material]) this.materials.add(item)
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = name
      parent.add(mesh)
      return mesh
    }
    const cylinder = (parent: THREE.Object3D, r: number, bottom: number, top: number, material: THREE.Material, name: string) => {
      const shell = new THREE.CylinderGeometry(r, r, top - bottom, 80, 1, true)
      return add(parent, shell.translate(0, (bottom + top) / 2, 0), material, name)
    }

    cylinder(this.booster, RADIUS, SKIRT_TOP, INTERSTAGE, this.livery.hull, 'cz10b-core')
    const skirt = new THREE.CylinderGeometry(RADIUS, RADIUS - 0.10, SKIRT_TOP - NOZZLE_HEIGHT, 80, 1, true)
    add(this.booster, skirt.translate(0, (NOZZLE_HEIGHT + SKIRT_TOP) / 2, 0), dark, 'cz10b-heat-skirt')
    const skirtDetails = [
      ...[1.67, 3.46, 4.04].map(y => annularCollarGeometry(2.33, y < 3 ? 2.42 : 2.51, y, y + 0.08, 80)),
      ...Array.from({ length: 52 }, (_, i) => new THREE.BoxGeometry(0.085, 0.63, 0.07)
        .translate(2.49, 3.72, 0).rotateY(i * Math.PI * 2 / 52)),
    ]
    add(this.booster, mergeAll(skirtDetails), gunmetal, 'cz10b-skirt-ribs')

    add(this.booster, annularCollarGeometry(2.33, RADIUS, INTERSTAGE, STAGE_JOINT, 80), white, 'cz10b-interstage')
    add(this.booster, tankDomeGeometry(2.33, 0.63, 64).translate(0, 36.57, 0), dark, 'cz10b-stage-dome')
    add(this.booster, mergeAll([
      annularCollarGeometry(2.15, 2.48, 38.83, STAGE_JOINT, 80),
      annularCollarGeometry(2.22, 2.36, 37.61, 37.78, 80),
      ...Array.from({ length: 36 }, (_, i) => new THREE.BoxGeometry(0.16, 2.13, 0.12)
        .translate(2.28, 37.84, 0).rotateY(i * Math.PI * 2 / 36)),
    ]), gunmetal, 'cz10b-interstage-ribs')

    for (const [yaw, start, end, width] of [[Math.PI / 2, 5.0, 35.5, 0.34], [Math.PI * 1.5, 4.35, 33.1, 0.47]] as const) {
      const shroud = axialFairingGeometry({ angle: 0, y0: start, y1: end, width, taperLength: 0.63, radiusAt: () => RADIUS, riseAt: () => 0.24 })
      const fittings = [shroud]
      for (let y = start + 0.65; y < end - 0.5; y += 1.13) {
        fittings.push(new THREE.BoxGeometry(0.11, 0.10, width + 0.1).translate(RADIUS + 0.11, y, 0))
      }
      add(this.booster, mergeAll(fittings), white, 'cz10b-cable-raceway').rotation.y = yaw
      add(this.booster, pipeGeometry(new THREE.Vector3(2.44, 2.0, 0), new THREE.Vector3(2.53, start + 0.34, 0), 0.12),
        titanium, 'cz10b-skirt-pipe').rotation.y = yaw
    }

    const enginePositions = spec.engineLayout.flatMap(ring => Array.from({ length: ring.count }, (_, i) => {
      // 从箭底看，以本地 +Z 为上方，与仪表机盘同序。
      const angle = (i / ring.count) * 2 * Math.PI - Math.PI / 2
      const r = NOZZLE_RING_RADIUS * ring.radius
      return [r * Math.cos(angle), -r * Math.sin(angle)] as const
    }))
    add(this.booster, heatShieldGeometry(2.4, enginePositions, 0.29).translate(0, NOZZLE_HEIGHT, 0), dark, 'cz10b-heat-shield')
    const nozzle = bellNozzleGeometry({ height: NOZZLE_HEIGHT, throatRadius: 0.21, exitRadius: EXIT_RADIUS, radialSegments: 40 })
    const rings = mergeAll([
      ...[[-0.24, 0.32], [-0.46, 0.39], [-0.72, 0.44], [-1.18, 0.51], [-1.57, 0.546]].map(([y, r]) =>
        new THREE.TorusGeometry(r!, 0.025, 8, 40).rotateX(Math.PI / 2).translate(0, y!, 0)),
      new THREE.CylinderGeometry(0.36, 0.32, 0.25, 24).translate(0, 0.045, 0),
    ])
    const actuatorBodies = mergeAll([-1, 1].map(sign =>
      pipeGeometry(new THREE.Vector3(sign * 0.39, 0.43, 0), new THREE.Vector3(sign * 0.36, -0.23, 0), 0.08, 12)))
    const actuatorRods = mergeAll([-1, 1].map(sign =>
      pipeGeometry(new THREE.Vector3(sign * 0.36, -0.12, 0), new THREE.Vector3(sign * 0.39, -0.53, 0), 0.042, 12)))
    enginePositions.forEach(([x, z], i) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, NOZZLE_HEIGHT, z)
      this.booster.add(pivot)
      add(pivot, nozzle, [titanium, bell], 'cz10b-nozzle')
      add(pivot, rings, gunmetal, 'cz10b-nozzle-cooling-rings')
      if (spec.engine.gimballedNozzles?.includes(i)) {
        this.gimbals.push(pivot)
        add(this.booster, actuatorBodies, gunmetal, 'cz10b-tvc-body').position.copy(pivot.position)
        add(pivot, actuatorRods, titanium, 'cz10b-tvc-rod')
      }
      const exit = new THREE.Object3D()
      exit.position.y = -NOZZLE_HEIGHT
      pivot.add(exit)
      this.exhaust.push(exit)
    })

    const finDepth = 0.22
    const fin = gridFinGeometry({ span: 1.7, chord: 1.55, depth: finDepth, cellPitch: 0.195 })
    const finHousing = gridFinHousingGeometry(0.31, 0.21)
    const finCapMat = new THREE.MeshStandardMaterial({ color: 0x1e4d9b, metalness: 0.38, roughness: 0.42 })
    const hookLight = new THREE.MeshStandardMaterial({ color: 0xcfd4d6, metalness: 0.45, roughness: 0.48 })
    const hookPadMat = new THREE.MeshStandardMaterial({ color: 0xd9d6cb, metalness: 0.18, roughness: 0.68 })
    const finCap = new THREE.CylinderGeometry(0.18, 0.19, 0.20, 16).rotateX(Math.PI / 2)

    // 抓钩安装段浅米灰瓦楞加强环带（对应参考图底部环带与竖向导槽）
    add(this.booster, annularCollarGeometry(RADIUS - 0.02, RADIUS + 0.045, 28.55, 29.22, 80), hookPadMat, 'cz10b-hook-collar')

    // 固定在箭壁上的双格栅底部基座与上部双横向导向卡座
    const hookFootMount = mergeAll([
      ...[-1, 1].flatMap(sign => [
        new THREE.BoxGeometry(0.10, 0.48, 0.42).translate(RADIUS + 0.02, HOOK_BASE_Y - 0.10, sign * 0.46),
        new THREE.BoxGeometry(0.18, 0.24, 0.14).translate(RADIUS + 0.08, HOOK_BASE_Y, sign * 0.46),
        new THREE.CylinderGeometry(0.055, 0.055, 0.18, 12).rotateX(Math.PI / 2).translate(HOOK_PIVOT_X + 0.04, HOOK_BASE_Y, sign * 0.46),
      ]),
      // 上部两道“丰”字形白色导向限位抱箍
      new THREE.BoxGeometry(0.22, 0.22, 0.78).translate(RADIUS + 0.08, 34.48, 0),
      new THREE.BoxGeometry(0.24, 0.22, 0.56).translate(RADIUS + 0.09, 33.76, 0),
      ...[-1, 1].map(sign => new THREE.BoxGeometry(0.14, 0.92, 0.12).translate(RADIUS + 0.11, 34.12, sign * 0.14)),
    ])

    // 人字形双斜撑腿 + 细长主纵杆（局部原点位于底部铰链，+Y 向上，+X 径向朝外）
    const junctionY = 2.05
    const hookStruts = mergeAll([
      ...[-1, 1].map(sign => pipeGeometry(
        new THREE.Vector3(0.04, 0, sign * 0.46),
        new THREE.Vector3(0.11, junctionY, sign * 0.06),
        0.055, 10,
      )),
      // 底部铰耳套筒
      ...[-1, 1].map(sign => new THREE.CylinderGeometry(0.075, 0.075, 0.16, 12).rotateX(Math.PI / 2).translate(0.04, 0, sign * 0.46)),
      // 主纵杆（由 Y 形三通笔直微倾延伸至顶部挂钩头）
      beamGeometry(new THREE.Vector3(0.11, junctionY + 0.15, 0), new THREE.Vector3(HOOK_CONTACT.x - 0.24, HOOK_CONTACT.y - 0.37, 0), 0.125),
      // 主杆背侧加强筋
      beamGeometry(new THREE.Vector3(0.05, junctionY + 0.35, 0), new THREE.Vector3(HOOK_CONTACT.x - 0.30, HOOK_CONTACT.y - 0.46, 0), 0.07),
    ])
    // 中部黑色/深灰 Y 形三通汇合接头
    const hookJunction = mergeAll([
      new THREE.BoxGeometry(0.18, 0.54, 0.22).translate(0.11, junctionY + 0.02, 0),
      ...[-1, 1].map(sign => beamGeometry(
        new THREE.Vector3(0.09, junctionY - 0.32, sign * 0.14),
        new THREE.Vector3(0.11, junctionY + 0.05, sign * 0.05),
        0.10,
      )),
    ])
    // 钩头以承力凹槽为原点。开口朝局部 +X，放平后朝下，允许两根主绳从下方进入。
    const jawShape = new THREE.Shape()
    jawShape.moveTo(-0.34, -0.46)
    jawShape.lineTo(-0.35, 0.12)
    jawShape.quadraticCurveTo(-0.34, 0.41, 0.18, 0.59)
    jawShape.quadraticCurveTo(0.45, 0.68, 0.55, 0.62)
    jawShape.lineTo(0.55, 0.44)
    jawShape.quadraticCurveTo(0.25, 0.40, -0.08, 0.38)
    jawShape.quadraticCurveTo(-0.22, 0.34, -0.22, 0.19)
    jawShape.lineTo(-0.22, -0.28)
    jawShape.quadraticCurveTo(-0.20, -0.38, 0.10, -0.40)
    jawShape.lineTo(0.15, -0.52)
    jawShape.closePath()
    const jaw = new THREE.ExtrudeGeometry(jawShape, {
      depth: 0.15, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2,
    }).translate(0, 0, -0.075)
    const portShape = mergeAll([
      new THREE.BoxGeometry(0.18, 0.37, 0.51),
      ...[-0.14, 0.14].map(z => new THREE.CylinderGeometry(0.07, 0.10, 0.18, 12).rotateZ(-Math.PI / 2).translate(0.13, 0, z)),
    ])
    for (let i = 0; i < 4; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = i * Math.PI / 2
      this.booster.add(radial)
      add(radial, finHousing, titanium, 'cz10b-fin-housing').position.set(RADIUS, 33.9, 0)
      add(radial, finCap, finCapMat, 'cz10b-fin-cap').position.set(RADIUS + 0.14, 34.08, 0)
      const hinge = new THREE.Group()
      hinge.position.set(RADIUS + 0.21, 33.9, 0)
      const deflection = new THREE.Group()
      hinge.add(deflection)
      radial.add(hinge)
      add(deflection, fin, gunmetal, 'cz10b-grid-fin')
      this.fins.push({ hinge, deflection })
      const rcsMount = add(radial, portShape, dark, 'cz10b-rcs-port')
      rcsMount.position.set(RADIUS + 0.04, 37.26, 0.57)
      this.rcs.push(rcsMount)

      const hookRadial = new THREE.Group()
      hookRadial.rotation.y = radial.rotation.y + Math.PI / 4
      this.booster.add(hookRadial)
      add(hookRadial, hookFootMount, white, 'cz10b-hook-bracket')
      const hook = new THREE.Group()
      hook.name = 'cz10b-capture-hook'
      hook.position.set(HOOK_PIVOT_X, HOOK_BASE_Y, 0)
      hookRadial.add(hook)
      add(hook, hookStruts, hookLight, 'cz10b-hook-linkage')
      add(hook, hookJunction, dark, 'cz10b-hook-junction')
      const claw = new THREE.Group()
      claw.name = 'cz10b-hook-claw'
      claw.position.set(HOOK_CONTACT.x, HOOK_CONTACT.y, 0)
      hook.add(claw)
      add(claw, jaw, titanium, 'cz10b-hook-jaw')
      const contact = new THREE.Object3D()
      contact.name = 'cz10b-hook-contact'
      claw.add(contact)
      this.hooks.push({ hinge: hook, claw })
    }

    const fairingLength = variant.fairingLength ?? MAIDEN.fairingLength!
    const secondStageLength = this.stackLength - STAGE_JOINT - fairingLength
    cylinder(this.upperStage, RADIUS, 0, secondStageLength, this.livery.upper, 'cz10b-second-stage')
    add(this.upperStage, heatShieldGeometry(2.49, [[0, 0]], 0.95).translate(0, 0.05, 0), dark)
    add(this.upperStage, bellNozzleGeometry({ height: 1.63, throatRadius: 0.29, exitRadius: 0.94 }), [titanium, bell])
      .position.y = 1.63
    const fairing = fairingGeometry({
      bodyRadius: RADIUS, fairingRadius: RADIUS, boattailLength: 0.045,
      cylinderLength: fairingLength * 0.49 - 0.045, noseLength: fairingLength * 0.51,
      noseTipRadius: 0.12, radialSegments: 96,
    })
    const uv = fairing.getAttribute('uv')
    const positions = fairing.getAttribute('position')
    for (let i = 0; i < uv.count; i++) uv.setY(i, positions.getY(i) / fairingLength)
    add(this.upperStage, fairing, this.livery.fairing, 'cz10b-fairing').position.y = secondStageLength
    this.reset()
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt: number, net?: NetCatchMechanismState | null): void {
    enuToThreeVector3(derived.enuPosition, this.booster.position)
    const frame = ATTACHED_PHASES.has(state.phase)
      ? (derived.localEnuFrame ?? derived.targetEnuFrame)
      : (derived.targetEnuFrame ?? derived.localEnuFrame)
    if (frame) {
      enuFrameToThreeQuaternion(frame, this.booster.quaternion)
    } else {
      this.booster.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    }
    for (const pivot of this.gimbals) pivot.rotation.set(actuator.gimbalPitch, 0, actuator.gimbalYaw)
    for (let i = 0; i < this.fins.length; i++) {
      const { hinge, deflection } = this.fins[i]!
      hinge.rotation.z = -Math.PI / 2 * actuator.gridfinDeployRatio
      deflection.rotation.y = actuator.gridfinActual[i] ?? 0
    }
    const deployT = THREE.MathUtils.smoothstep(actuator.hookDeployRatio ?? 0, 0, 1)
    const hookAngle = THREE.MathUtils.lerp(HOOK_STOWED_ANGLE, HOOK_DEPLOYED_ANGLE, deployT)
    const clawAngle = net?.hookEngaged ? 0.04 * THREE.MathUtils.smoothstep(net.settleElapsed, 0, 0.22) : 0
    for (const { hinge, claw } of this.hooks) {
      hinge.rotation.z = hookAngle
      claw.rotation.z = clawAngle
    }

    const sootRate = SOOT_RATES[state.phase] ?? 0
    const exposure = state.phase === 'AERO_DESCENT' ? THREE.MathUtils.smoothstep(derived.dynamicPressure, 200, 4_000)
      : actuator.enginesFiring > 0 ? actuator.throttleActual : 0
    this.sootLevel = Math.min(1, this.sootLevel + sootRate * exposure * dt)
    this.livery.soot.value = this.sootEnabled ? Math.max(this.sootLevel, SOOT_EASTER_EGG_FLOOR) : 0

    if (ATTACHED_PHASES.has(state.phase) || (state.phase === 'FAILED' && this.separationTime === null)) {
      this.separationTime = null
      this.sawAttachedStage = true
      this.upperStage.visible = true
      this.attachUpperStage()
      return
    }
    if (this.separationTime === null) {
      this.attachUpperStage()
      // 中途接入下降帧时没有分离位置，避免把已经抛离的上面级重新放到一级顶部。
      this.upperStage.visible = this.sawAttachedStage || state.phase === 'SEPARATION'
      this.separationTime = state.t
      this.upperOrigin.copy(this.upperStage.position)
      this.upperAttitude.copy(this.upperStage.quaternion)
      enuToThreeVector3(derived.enuVelocity, this.upperVelocity)
      this.upperVelocity.addScaledVector(this.bodyPosition.set(0, 1, 0).applyQuaternion(this.upperAttitude), 30)
    }
    const elapsed = state.t - this.separationTime
    this.upperStage.position.copy(this.upperOrigin).addScaledVector(this.upperVelocity, elapsed)
    this.upperStage.quaternion.copy(this.upperAttitude)
    this.upperStage.rotateOnAxis(this.pitchAxis, Math.min(0.26, elapsed * 0.027))
  }

  private attachUpperStage(): void {
    this.upperStage.quaternion.copy(this.booster.quaternion)
    this.upperStage.position.set(0, STAGE_JOINT, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }

  setSootEnabled(enabled: boolean): void {
    this.sootEnabled = enabled
    this.livery.soot.value = enabled ? Math.max(this.sootLevel, SOOT_EASTER_EGG_FLOOR) : 0
  }

  reset(): void {
    this.separationTime = null
    this.sawAttachedStage = false
    this.upperStage.visible = true
    this.attachUpperStage()
    this.sootLevel = 0
    this.livery.soot.value = this.sootEnabled ? SOOT_EASTER_EGG_FLOOR : 0
    for (const pivot of this.gimbals) pivot.rotation.set(0, 0, 0)
    for (const { hinge, deflection } of this.fins) {
      hinge.rotation.z = 0
      deflection.rotation.y = 0
    }
    for (const { hinge, claw } of this.hooks) {
      hinge.rotation.z = HOOK_STOWED_ANGLE
      claw.rotation.z = 0
    }
  }

  getEngineExhaustMounts(): THREE.Object3D[] { return this.exhaust }
  getRcsMounts(): THREE.Object3D[] { return this.rcs }
  getBasePosition(): THREE.Vector3 { return this.booster.position }
  getBodyQuaternion(): THREE.Quaternion { return this.booster.quaternion }
  getOnboardCameraOffset(): THREE.Vector3 { return new THREE.Vector3(5.1, 19, 0.72) }
  getOnboardCameraAim(): THREE.Vector3 { return new THREE.Vector3(0.9, -20, 0) }

  getFramingPosition(): THREE.Vector3 {
    const length = this.separationTime === null ? this.stackLength : STAGE_JOINT
    return this.framingPosition.set(0, length / 2, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }

  getBodyPosition(): THREE.Vector3 {
    return this.bodyPosition.set(0, STAGE_JOINT / 2, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.livery.textures) texture.dispose()
  }
}

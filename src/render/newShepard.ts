import * as THREE from 'three'
import type { ActuatorState, CompanionSnapshot, DerivedState, VehicleState } from '@/types'
import { NEW_SHEPARD_SPEC as spec } from '@/vehicle/newShepard'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { createCrewCapsule } from './capsuleChute'
import { plantLandingFoot } from './landingFoot'
import { createNewShepardLivery } from './newShepardLivery'
import { createCapsuleRetroDust } from './particles'
import { annularCollarGeometry, bellNozzleGeometry, heatShieldGeometry, sweptWing, tankDomeGeometry } from './rocketGeometry'
import { beamGeometry, mergeAll } from './structureGeometry'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

const TAU = 2 * Math.PI
const R = spec.diameter / 2
const EXIT_RADIUS = 0.69
const BELL_HEIGHT = 1.06
const EXIT_Y = 0.24
const BAY_BOTTOM = 1.28
const BAY_TOP = 3.18
const LEG_HINGE_R = 1.43
const LEG_HINGE_Y = 1.8
const FOOT_RADIUS = 0.245
const FOOT_OFFSET = new THREE.Vector3(0, -0.13, 0)
const LEG_REACH = spec.landingLegs.span / 2 - FOOT_RADIUS - LEG_HINGE_R
const LEG_DROP = LEG_HINGE_Y + FOOT_OFFSET.y
const LEG_LENGTH = Math.hypot(LEG_REACH, LEG_DROP)
const UP = new THREE.Vector3(0, 1, 0)

interface Piston {
  axis: THREE.Group
  rod: THREE.Mesh
  sleeveLength: number
}

interface LandingLeg {
  main: THREE.Group
  door: THREE.Group
  shoe: THREE.Mesh
  piston: THREE.Mesh
  stays: THREE.Mesh[]
}

function lathe(profile: readonly (readonly [number, number])[], segments = 64, start = 0, sweep = TAU) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments, start, sweep)
}

/** 共用轴向 UV，包括绕局部铰链旋转的四块活动裙板。 */
function skinSector(bottom: number, top: number, r0 = R, r1 = R, start = 0, sweep = TAU) {
  const g = new THREE.CylinderGeometry(r1, r0, top - bottom, Math.ceil(96 * sweep / TAU), 1, true, start, sweep)
  const uv = g.getAttribute('uv')
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (start + sweep * uv.getX(i)) / TAU, (bottom + (top - bottom) * uv.getY(i)) / spec.length)
  }
  return g.translate(0, (bottom + top) / 2, 0)
}

export class NewShepardModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly stackLength = spec.totalLength
  readonly plumeProfile: PlumeProfile = {
    propellant: spec.propellant, exitRadii: [EXIT_RADIUS], minLength: 3, maxLength: 17,
    firingIndices: spec.firingNozzles, perEngineIntensity: () => 1,
  }

  private readonly geometries = new Set<THREE.BufferGeometry>()
  private readonly materials = new Set<THREE.Material>()
  private readonly booster = new THREE.Group()
  private readonly crew = createCrewCapsule()
  private readonly dust = createCapsuleRetroDust()
  private readonly gimbal = new THREE.Group()
  private readonly nozzle = new THREE.Object3D()
  private readonly rcs: THREE.Object3D[] = []
  private readonly brakes: { hinge: THREE.Group; piston: Piston }[] = []
  private readonly tvc: Piston[] = []
  private readonly tailFins: THREE.Mesh[] = []
  private readonly legs: LandingLeg[] = []
  private readonly livery = createNewShepardLivery()
  private readonly skin = new THREE.MeshStandardMaterial({ map: this.livery.clean, metalness: 0.14, roughness: 0.62 })
  private readonly center = new THREE.Vector3()
  private readonly frameCenter = new THREE.Vector3()
  private readonly linkEnd = new THREE.Vector3()
  private readonly ankle = new THREE.Vector3()
  private readonly onboardOffset = new THREE.Vector3(1.9, 5.6, 0)
  private readonly onboardAim = new THREE.Vector3(1.8, -12, 0)
  private attached = true
  private touchdownTime: number | null = null
  private touchdownTail = 0
  private frameDt = 0

  constructor() {
    this.object.name = 'new-shepard'
    this.booster.name = 'ns-propulsion-module'
    this.object.add(this.booster, this.crew.object, this.dust.object)
    const white = new THREE.MeshStandardMaterial({ color: 0xecede9, metalness: 0.2, roughness: 0.53 })
    const blue = new THREE.MeshStandardMaterial({ color: 0x284c76, metalness: 0.24, roughness: 0.47 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x363b40, metalness: 0.32, roughness: 0.72 })
    const steel = new THREE.MeshStandardMaterial({ color: 0x929da3, metalness: 0.64, roughness: 0.39 })
    const copper = new THREE.MeshStandardMaterial({ color: 0x8e6654, metalness: 0.61, roughness: 0.48 })
    const mesh = (parent: THREE.Object3D, geometry: THREE.BufferGeometry,
      material: THREE.Material | THREE.Material[], name: string) => {
      const node = new THREE.Mesh(geometry, material)
      node.name = name
      node.castShadow = node.receiveShadow = true
      parent.add(node)
      this.geometries.add(geometry)
      for (const m of Array.isArray(material) ? material : [material]) this.materials.add(m)
      return node
    }
    const radial = (yaw: number) => {
      const frame = new THREE.Group()
      frame.rotation.y = yaw
      this.booster.add(frame)
      return frame
    }
    const makePiston = (parent: THREE.Group, anchor: THREE.Vector3, length: number, radius: number) => {
      const axis = new THREE.Group()
      axis.position.copy(anchor)
      parent.add(axis)
      mesh(axis, new THREE.CylinderGeometry(radius, radius, length, 12).translate(0, length / 2, 0), dark, 'ns-hydraulic-barrel')
      const rod = mesh(axis, new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, 1, 12).translate(0, 0.5, 0), steel, 'ns-hydraulic-rod')
      rod.position.y = length
      return { axis, rod, sleeveLength: length }
    }

    mesh(this.booster, skinSector(BAY_TOP, 11.98), this.skin, 'ns-barrel')
    const fixed = [skinSector(0, 0.25, 1.66, 1.69), skinSector(0.25, BAY_BOTTOM, 1.69, R),
      skinSector(11.98, 12.68, R, 1.56), skinSector(12.68, 14.29, 1.56, 1.56),
      skinSector(14.29, 14.45, 1.56, 1.81)]
    mesh(this.booster, annularCollarGeometry(1.50, 1.66, 0, 0.065, 72), dark, 'ns-base-ring')
    mesh(this.booster, annularCollarGeometry(1.49, 1.83, 14.42, spec.length, 72), steel, 'ns-separation-ring')
    mesh(this.booster, tankDomeGeometry(1.56, 0.32, 64).translate(0, 14.14, 0), dark, 'ns-bulkhead')

    // 窄环的内外蒙皮在后缘合拢；环下空气可穿过，环上是八扇独立的弧形翻板。
    mesh(this.booster, lathe([[2.064, 12.65], [2.12, 12.73], [2.148, 12.92], [2.142, 13.12],
      [2.11, 13.17], [2.04, 13.12], [2.002, 12.91], [2.026, 12.73], [2.064, 12.65]], 96), blue, 'ns-ring-fin')
    const brace = mergeAll([-1, 1].map(z => beamGeometry(new THREE.Vector3(1.51, 13.21, z * 0.25),
      new THREE.Vector3(2.082, 12.91, 0), 0.105)))
    const wedge = sweptWing([[0, -1.15, 0.83, 0.15], [0.18, -1.13, 0.55, 0.13], [0.52, -0.95, -0.39, 0.035]])
    const aft = sweptWing([[0, -0.95, 1.17, 0.125], [0.19, -0.93, 0.95, 0.115],
      [0.83, -0.93, -0.04, 0.048], [0.89, -0.89, -0.16, 0.028]])
    const brakeR = 2.105, brakeY = 13.17
    const brake = lathe([[2.10, 0.008], [2.134, 0.035], [2.055, 0.79], [2.015, 0.83],
      [1.987, 0.80], [2.08, 0.035], [2.10, 0.008]], 12, Math.PI / 2 - 0.374, 0.748).translate(-brakeR, 0, 0)
    const ribs = mergeAll([-0.40, 0, 0.40].map(z => {
      const x = Math.sqrt(2.08 ** 2 - z ** 2) - brakeR - 0.033
      return beamGeometry(new THREE.Vector3(x, 0.07, z), new THREE.Vector3(x - 0.082, 0.745, z), 0.052)
    }))
    const pin = new THREE.CylinderGeometry(0.052, 0.052, 0.72, 16).rotateX(Math.PI / 2)
    for (let i = 0; i < 8; i++) {
      const frame = radial(i * TAU / 8)
      const hinge = new THREE.Group()
      hinge.position.set(brakeR, brakeY, 0)
      hinge.name = 'ns-drag-brake'
      frame.add(hinge)
      mesh(hinge, brake, white, 'ns-brake-panel')
      mesh(hinge, ribs, dark, 'ns-brake-ribs')
      mesh(hinge, pin, steel, 'ns-brake-pin')
      this.brakes.push({ hinge, piston: makePiston(frame, new THREE.Vector3(1.54, 13.37, 0), 0.43, 0.046) })
      if (i % 2) continue
      mesh(frame, brace, steel, 'ns-ring-struts')
      mesh(frame, wedge, [white, steel], 'ns-wedge-fin').position.set(1.82, 11.39, 0)
      const fin = mesh(frame, aft, [dark, steel], 'ns-aft-fin')
      fin.position.set(1.81, 1.46, 0)
      this.tailFins.push(fin)
      const port = mesh(frame, lathe([[0.045, 0], [0.068, 0.062], [0.046, 0.068], [0.032, 0]], 16)
        .rotateZ(-Math.PI / 2), dark, 'ns-rcs-port')
      port.position.set(R, 10.05, 0)
      const jet = new THREE.Object3D()
      jet.position.x = 0.068
      port.add(jet)
      this.rcs.push(jet)
    }

    // 四扇舱门各自占用独立的裙板扇区，开门后能看见内衬与斜撑。
    const halfBay = 0.269
    const well = mergeAll([
      lathe([[R, BAY_BOTTOM], [1.21, BAY_BOTTOM], [1.21, BAY_TOP], [R, BAY_TOP]],
        9, Math.PI / 2 - halfBay, 2 * halfBay),
      ...[-halfBay, halfBay].map(angle => new THREE.BoxGeometry(R - 1.21, BAY_TOP - BAY_BOTTOM, 0.028)
        .translate((1.21 + R) / 2, (BAY_BOTTOM + BAY_TOP) / 2, 0).rotateY(angle)),
    ])
    const mainSleeve = new THREE.CylinderGeometry(0.118, 0.1, 1.09, 18).translate(0, -0.545, 0)
    const unitRod = new THREE.CylinderGeometry(0.076, 0.076, 1, 16).translate(0, -0.5, 0)
    const stay = new THREE.CylinderGeometry(0.045, 0.057, 1, 12).translate(0, 0.5, 0)
    const foot = lathe([[0, 0.015], [0.11, 0.015], [0.115, 0], [0.143, 0], [0.148, 0.012],
      [0.169, 0.012], [0.174, 0], [0.201, 0], [0.206, 0.012], [0.221, 0.012], [0.226, 0], [FOOT_RADIUS, 0], [FOOT_RADIUS, 0.039], [0.216, 0.078],
      [0.137, 0.088], [0.082, 0.13], [0, 0.13]], 40)
    for (let i = 0; i < 4; i++) {
      const yaw = (i + 0.5) * Math.PI / 2
      const frame = radial(yaw)
      const start = Math.PI / 2 + yaw - halfBay
      fixed.push(skinSector(BAY_BOTTOM, BAY_TOP, R, R, start + 2 * halfBay, Math.PI / 2 - 2 * halfBay))
      mesh(frame, well, dark, 'ns-leg-well')
      const door = new THREE.Group()
      door.name = 'ns-leg-door'
      door.position.set(R - 0.045, BAY_BOTTOM, 0)
      frame.add(door)
      const doorSkin = skinSector(BAY_BOTTOM + 0.013, BAY_TOP - 0.016, R, R, start + 0.005, 2 * halfBay - 0.01)
        .rotateY(-yaw).translate(-door.position.x, -BAY_BOTTOM, 0)
      mesh(door, doorSkin, this.skin, 'ns-door-skin')
      const liner = lathe([[R - 0.052, BAY_TOP - 0.03], [R - 0.052, BAY_BOTTOM + 0.022]],
        9, Math.PI / 2 - halfBay + 0.01, 2 * halfBay - 0.02).translate(-door.position.x, -BAY_BOTTOM, 0)
      mesh(door, liner, steel, 'ns-door-liner')
      const hinge = new THREE.Group()
      hinge.position.set(LEG_HINGE_R, LEG_HINGE_Y, 0)
      frame.add(hinge)
      const main = new THREE.Group()
      main.name = 'ns-leg'
      hinge.add(main)
      mesh(main, mainSleeve, dark, 'ns-leg-sleeve')
      const piston = mesh(main, unitRod, steel, 'ns-leg-piston')
      piston.position.y = -1.06
      const shoe = mesh(main, foot, dark, 'ns-leg-foot')
      const stays = [-1, 1].map(side => {
        const strut = mesh(hinge, stay, steel, 'ns-leg-stay')
        strut.position.set(0.09, -0.18, side * 0.265)
        return strut
      })
      this.legs.push({ main, door, shoe, piston, stays })
    }
    mesh(this.booster, mergeAll(fixed), this.skin, 'ns-fixed-shell')

    this.gimbal.position.y = EXIT_Y + BELL_HEIGHT
    this.booster.add(this.gimbal)
    mesh(this.booster, heatShieldGeometry(1.65, [[0, 0]], 0.49).translate(0, 1.52, 0), dark, 'ns-heat-shield')
    mesh(this.gimbal, bellNozzleGeometry({ throatRadius: 0.225, exitRadius: EXIT_RADIUS, height: BELL_HEIGHT,
      radialSegments: 56, regenFraction: 0.62 }), [copper, dark], 'ns-be3pm-bell')
    const rings = Array.from({ length: 14 }, (_, i) => {
      const s = 0.05 + i * 0.07
      const radius = THREE.MathUtils.lerp(0.225, EXIT_RADIUS, 1 - (1 - s) ** 2.2)
      return new THREE.TorusGeometry(radius, 0.012, 6, 48).rotateX(Math.PI / 2).translate(0, -s * BELL_HEIGHT, 0)
    })
    mesh(this.gimbal, mergeAll(rings), steel, 'ns-cooling-jacket')
    const turbinePipe = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.25, 0.13, 0), new THREE.Vector3(0.57, 0.03, 0), new THREE.Vector3(0.755, -0.23, 0),
      new THREE.Vector3(0.78, -0.45, 0), new THREE.Vector3(0.78, -0.74, 0),
    ])
    mesh(this.gimbal, new THREE.TubeGeometry(turbinePipe, 20, 0.072, 12, false), steel, 'ns-turbine-exhaust')
    mesh(this.gimbal, annularCollarGeometry(0.063, 0.081, -0.76, -0.72).translate(0.78, 0, 0), dark, 'ns-turbine-lip')
    mesh(this.gimbal, lathe([[0.225, 0], [0.28, 0.07], [0.28, 0.26], [0.22, 0.29]], 32), steel, 'ns-chamber')
    for (const anchor of [new THREE.Vector3(-0.79, 1.5, 0), new THREE.Vector3(0, 1.5, 0.79)]) {
      this.tvc.push(makePiston(this.booster, anchor, 0.37, 0.068))
    }
    this.nozzle.position.y = -BELL_HEIGHT
    this.nozzle.name = 'ns-exhaust'
    this.gimbal.add(this.nozzle)
    this.reset()
  }

  private aimPiston(piston: Piston, end: THREE.Vector3): void {
    const dir = end.sub(piston.axis.position)
    piston.rod.scale.y = dir.length() - piston.sleeveLength
    piston.axis.quaternion.setFromUnitVectors(UP, dir.normalize())
  }

  private setGimbal(pitch: number, yaw: number): void {
    this.gimbal.rotation.set(pitch, 0, yaw)
    for (const [i, piston] of this.tvc.entries()) {
      this.linkEnd.set(i === 0 ? -0.44 : 0, -0.28, i === 1 ? 0.44 : 0)
        .applyQuaternion(this.gimbal.quaternion).add(this.gimbal.position)
      this.aimPiston(piston, this.linkEnd)
    }
  }

  private setLegDeployment(ratio: number, contact?: DerivedState['groundContact']): void {
    const swing = THREE.MathUtils.smoothstep(ratio, 0.07, 1)
    const length = THREE.MathUtils.lerp(1.12, LEG_LENGTH, THREE.MathUtils.smoothstep(ratio, 0.32, 1))
    this.ankle.set(0, -length, 0)
    for (const leg of this.legs) {
      leg.door.rotation.z = -2.21 * THREE.MathUtils.smoothstep(ratio, 0, 0.93)
      leg.main.visible = ratio > 0
      leg.main.rotation.z = THREE.MathUtils.lerp(Math.PI, Math.atan2(LEG_REACH, LEG_DROP), swing)
      leg.piston.scale.y = length + leg.piston.position.y
      leg.shoe.rotation.z = -leg.main.rotation.z - (1 - swing) * Math.PI / 2
      leg.shoe.position.copy(FOOT_OFFSET).applyQuaternion(leg.shoe.quaternion).add(this.ankle)
      if (ratio >= 1 && contact) plantLandingFoot(leg.main, leg.shoe, this.ankle, FOOT_OFFSET, 0, contact.surfaceY, contact.upright)
      for (const stay of leg.stays) {
        stay.visible = leg.main.visible
        this.linkEnd.set(0, -length + 0.12, 0).applyQuaternion(leg.main.quaternion).sub(stay.position)
        stay.scale.y = this.linkEnd.length()
        stay.quaternion.setFromUnitVectors(UP, this.linkEnd.normalize())
      }
    }
  }

  update(_state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt = 0): void {
    enuToThreeVector3(derived.enuPosition, this.booster.position)
    const contact = derived.groundContact
    if (contact?.upright) this.booster.position.y = contact.surfaceY - contact.compression
    const frame = derived.localEnuFrame ?? derived.targetEnuFrame
    if (frame) enuFrameToThreeQuaternion(frame, this.booster.quaternion)
    else this.booster.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    this.setGimbal(actuator.gimbalPitch, actuator.gimbalYaw)
    this.tailFins.forEach((fin, i) => { fin.rotation.x = actuator.gridfinActual[i]! })
    this.setLegDeployment(actuator.legDeployRatio, contact)
    this.frameDt = dt
    if (this.attached) this.attachCapsule()
  }

  setDragBrakeDeploy(ratio: number): void {
    const angle = -THREE.MathUtils.degToRad(75) * THREE.MathUtils.clamp(ratio, 0, 1)
    for (const { hinge, piston } of this.brakes) {
      hinge.rotation.z = angle
      this.linkEnd.set(-0.11, 0.59, 0).applyQuaternion(hinge.quaternion).add(hinge.position)
      this.aimPiston(piston, this.linkEnd)
    }
  }

  private attachCapsule(): void {
    this.crew.object.position.set(0, spec.length, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
    this.crew.object.quaternion.copy(this.booster.quaternion)
  }

  setCompanionState(snapshot: CompanionSnapshot | null): THREE.Object3D {
    this.attached = !snapshot || snapshot.phase === 'ATTACHED'
    if (snapshot && !this.attached) {
      enuToThreeVector3(snapshot.enuPosition, this.crew.object.position)
      enuFrameToThreeQuaternion(snapshot.enuFrame, this.crew.object.quaternion)
    } else this.attachCapsule()
    this.crew.updateChutes(this.attached ? null : snapshot)
    const touchdown = snapshot?.phase === 'TOUCHDOWN' ? snapshot.state.t : null
    this.touchdownTail = touchdown !== null && touchdown === this.touchdownTime ? this.touchdownTail + this.frameDt : 0
    this.touchdownTime = touchdown
    this.frameDt = 0
    this.dust.update(this.attached ? null : snapshot, this.crew.object.position, this.touchdownTail)
    return this.crew.object
  }

  setSootEnabled(enabled: boolean): void {
    this.skin.map = enabled ? this.livery.soot : this.livery.clean
  }

  reset(): void {
    this.setDragBrakeDeploy(0)
    this.setGimbal(0, 0)
    for (const fin of this.tailFins) fin.rotation.x = 0
    this.setLegDeployment(0)
    this.setCompanionState(null)
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    this.livery.clean.dispose()
    this.livery.soot.dispose()
    this.crew.dispose()
    this.dust.dispose()
  }

  getEngineExhaustMounts(): THREE.Object3D[] { return [this.nozzle] }
  getRcsMounts(): THREE.Object3D[] { return this.rcs }
  getBasePosition(): THREE.Vector3 { return this.booster.position }
  getBodyQuaternion(): THREE.Quaternion { return this.booster.quaternion }
  getBodyPosition(): THREE.Vector3 {
    return this.center.set(0, spec.length / 2, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }
  getFramingPosition(): THREE.Vector3 {
    return this.frameCenter.set(0, (this.attached ? this.stackLength : spec.length) / 2, 0)
      .applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }
  getOnboardCameraOffset(): THREE.Vector3 { return this.onboardOffset }
  getOnboardCameraAim(): THREE.Vector3 { return this.onboardAim }
}

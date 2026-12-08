import * as THREE from 'three'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { NEW_GLENN_SPEC as spec } from '@/vehicle/newGlenn'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { plantLandingFoot } from './landingFoot'
import { createNewGlennLivery } from './newGlennLivery'
import {
  annularCollarGeometry, axialFairingGeometry, bellNozzleGeometry, engineFlangesGeometry,
  fairingGeometry, heatShieldGeometry, tankDomeGeometry,
} from './rocketGeometry'
import { beamGeometry, mergeAll, pipeGeometry } from './structureGeometry'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

const RADIUS = spec.diameter / 2
const SKIRT_RADIUS = RADIUS + 0.35
// 模型原点是脚垫接触面。箭体的轴向规格从喷口出口开始量。
const EXIT_Y = 0.75
const NOZZLE_HEIGHT = 1.9
const EXIT_RADIUS = 0.92
const JOINT = EXIT_Y + spec.length
const SKIRT_BASE = 2.5
const SKIRT_TOP = 10
const INTERSTAGE = JOINT - 5.3
const UP = new THREE.Vector3(0, 1, 0)
const HINGE_AXIS = new THREE.Vector3(0, 0, 1)
const ATTACHED = new Set<Phase>(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'])

const FOOT_RADIUS = 0.73
const FOOT_OFFSET = new THREE.Vector3(0, -0.32, 0)
const HINGE_R = 3.32
const HINGE_Y = 2.94
const REACH = spec.landingLegs.span / 2 - FOOT_RADIUS - HINGE_R
const LEG_ANGLE = Math.atan2(REACH, HINGE_Y + FOOT_OFFSET.y)
const ANKLE = new THREE.Vector3(0, -Math.hypot(REACH, HINGE_Y + FOOT_OFFSET.y), 0)
const ROD_EYE = ANKLE.clone().multiplyScalar(0.82)
const CYLINDER_MOUNT = new THREE.Vector3(-0.15, 2.3, 0)
const SLEEVE_LENGTH = 2.38

interface Leg {
  door: THREE.Group
  main: THREE.Group
  foot: THREE.Mesh
  cylinder: THREE.Group
  sleeve: THREE.Mesh
  rod: THREE.Mesh
}

/** 沿展向放样封闭翼面。每个站位给出径向位置、后缘、前缘和半厚；前缘分配独立材质。 */
function sweptWing(stations: readonly (readonly [number, number, number, number])[]): THREE.BufferGeometry {
  const profile = [[0, 0], [0.065, 0.58], [0.28, 1], [0.72, 0.53], [1, 0],
    [0.72, -0.53], [0.28, -1], [0.065, -0.58]] as const
  const positions: number[] = [], uv: number[] = [], skin: number[] = [], edge: number[] = []
  const count = profile.length
  for (const [i, [x, trailing, leading, thick]] of stations.entries()) {
    for (const [j, [chord, thickness]] of profile.entries()) {
      positions.push(x, THREE.MathUtils.lerp(leading, trailing, chord), thickness * thick)
      uv.push(i / (stations.length - 1), 1 - chord)
      if (i === stations.length - 1) continue
      const a = i * count + j, b = i * count + (j + 1) % count
      const indices = j === 0 || j === count - 1 ? edge : skin
      indices.push(a, b, a + count, b, b + count, a + count)
    }
  }
  const tip = (stations.length - 1) * count
  for (let j = 1; j < count - 1; j++) skin.push(tip, tip + j, tip + j + 1, 0, j + 1, j)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex([...skin, ...edge])
  g.addGroup(0, skin.length, 0)
  g.addGroup(skin.length, edge.length, 1)
  g.computeVertexNormals()
  return g
}

export class NewGlennModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly stackLength = spec.totalLength
  readonly plumeProfile: PlumeProfile = {
    propellant: spec.propellant, exitRadii: Array<number>(spec.engine.count).fill(EXIT_RADIUS),
    minLength: 14, maxLength: 44, firingIndices: spec.firingNozzles,
    perEngineIntensity: count => count <= 1 ? 1 : 1.5 / Math.sqrt(count),
  }
  private readonly booster = new THREE.Group()
  private readonly upper = new THREE.Group()
  private readonly exhaust: THREE.Object3D[] = []
  private readonly gimbals: THREE.Object3D[] = []
  private readonly fins: THREE.Object3D[] = []
  private readonly rcs: THREE.Object3D[] = []
  private readonly legs: Leg[] = []
  private readonly livery = createNewGlennLivery()
  private readonly geometries = new Set<THREE.BufferGeometry>()
  private readonly materials = new Set<THREE.Material>()
  private readonly bodyPosition = new THREE.Vector3()
  private readonly framingPosition = new THREE.Vector3()
  private readonly direction = new THREE.Vector3()
  private readonly upperOrigin = new THREE.Vector3()
  private readonly upperVelocity = new THREE.Vector3()
  private readonly upperAttitude = new THREE.Quaternion()
  private separationTime: number | null = null
  private sawStack = false
  private sootEnabled = false
  private sootLevel = 0
  // 仅记录熏黑实际增加的时间段，回退时可还原任意区间内的曝光量。
  private readonly exposure: { start: number; end: number; from: number; to: number }[] = []

  constructor() {
    this.object.name = 'new-glenn'
    this.booster.name = 'ng-first-stage'
    this.upper.name = 'ng-upper-stage'
    this.object.add(this.booster, this.upper)

    const steel = new THREE.MeshStandardMaterial({ color: 0x89959f, metalness: 0.67, roughness: 0.39 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x293540, metalness: 0.48, roughness: 0.61 })
    const pale = new THREE.MeshStandardMaterial({ color: 0xd8e0e2, metalness: 0.26, roughness: 0.48 })
    const nickel = new THREE.MeshStandardMaterial({ color: 0xafa59a, metalness: 0.72, roughness: 0.44 })
    const copper = new THREE.MeshStandardMaterial({ color: 0x806459, metalness: 0.73, roughness: 0.48 })
    const { hull, upper, fairing, interstage, skirt, strakeEdge } = this.livery
    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], name: string) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = name
      mesh.castShadow = mesh.receiveShadow = true
      this.geometries.add(geometry)
      for (const m of Array.isArray(material) ? material : [material]) this.materials.add(m)
      parent.add(mesh)
      return mesh
    }
    const barrel = (r: number, bottom: number, top: number) =>
      new THREE.CylinderGeometry(r, r, top - bottom, 80, 1, true).translate(0, (bottom + top) / 2, 0)
    const lathe = (profile: readonly (readonly [number, number])[], segments: number) =>
      new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments)
    add(this.booster, barrel(RADIUS, SKIRT_TOP, INTERSTAGE), hull, 'ng-core')
    add(this.booster, barrel(RADIUS, INTERSTAGE, JOINT), interstage, 'ng-interstage')
    add(this.booster, tankDomeGeometry(3.44, 0.78, 64).translate(0, INTERSTAGE + 0.1, 0), dark, 'ng-tank-dome')
    add(this.booster, lathe([[3.435, JOINT - 0.08], [3.435, INTERSTAGE + 0.08]], 80),
      dark, 'ng-interstage-liner')
    add(this.booster, mergeAll([
      annularCollarGeometry(3.27, RADIUS, JOINT - 0.16, JOINT, 80),
      annularCollarGeometry(3.27, 3.41, JOINT - 2.5, JOINT - 2.37, 72),
      ...Array.from({ length: 36 }, (_, i) => new THREE.BoxGeometry(0.1, 4.8, 0.095)
        .translate(3.38, JOINT - 2.55, 0).rotateY(i * Math.PI / 18)),
    ]), steel, 'ng-interstage-frame')
    const conduit = new THREE.MeshStandardMaterial({ color: 0x363533, roughness: 0.75, metalness: 0.18 })

    const fairingBase = this.stackLength - spec.length - 22
    add(this.upper, barrel(RADIUS, 0, fairingBase), upper, 'ng-second-stage')
    const nose = fairingGeometry({ bodyRadius: RADIUS, fairingRadius: spec.fairingDiameter! / 2,
      boattailLength: 0.55, cylinderLength: 10.45, noseLength: 11, radialSegments: 80 })
    const pos = nose.getAttribute('position'), uv = nose.getAttribute('uv')
    for (let i = 0; i < uv.count; i++) uv.setY(i, pos.getY(i) / 22)
    add(this.upper, nose, fairing, 'ng-fairing').position.y = fairingBase
    add(this.upper, mergeAll([0.03, fairingBase - 0.17, fairingBase + 0.1].map(y =>
      annularCollarGeometry(3.37, RADIUS + 0.018, y, y + 0.085, 80))), pale, 'ng-separation-bands')
    add(this.upper, heatShieldGeometry(RADIUS, [[-1.38, 0], [1.38, 0]], 0.34), dark, 'ng-upper-bulkhead')
    const vacuumBell = bellNozzleGeometry({ height: 2.75, throatRadius: 0.31, exitRadius: 1.19, radialSegments: 40 })
    for (const x of [-1.38, 1.38]) add(this.upper, vacuumBell, [steel, nickel], 'ng-be3u').position.x = x

    const enginePositions = spec.engineLayout.flatMap(ring => Array.from({ length: ring.count }, (_, i) => {
      const angle = (ring.angleOffset ?? 0) + i * Math.PI * 2 / ring.count
      return [2.345 * ring.radius * Math.cos(angle), 2.345 * ring.radius * Math.sin(angle)] as const
    }))
    const throatY = EXIT_Y + NOZZLE_HEIGHT
    add(this.booster, heatShieldGeometry(SKIRT_RADIUS, enginePositions, 0.45).translate(0, throatY + 0.2, 0), dark, 'ng-heat-shield')
    add(this.booster, engineFlangesGeometry(enginePositions, enginePositions.map(() => 0.45), 0.105)
      .translate(0, throatY + 0.2, 0), steel, 'ng-thrust-flanges')
    add(this.booster, mergeAll(enginePositions.slice(1).map(([x, z]) =>
      beamGeometry(new THREE.Vector3(x * 0.22, throatY + 0.1, z * 0.22),
        new THREE.Vector3(x * 0.74, throatY + 0.1, z * 0.74), 0.14))), nickel, 'ng-thrust-spokes')
    const bell = bellNozzleGeometry({ height: NOZZLE_HEIGHT, throatRadius: 0.29, exitRadius: EXIT_RADIUS, radialSegments: 48 })
    const cooling = mergeAll([0.06, 0.12, 0.2, 0.3, 0.42, 0.58, 0.82, 0.98].map(s => {
      const r = THREE.MathUtils.lerp(0.29, EXIT_RADIUS, 1 - (1 - s) ** 2.2)
      return new THREE.TorusGeometry(r, 0.019, 6, 40).rotateX(Math.PI / 2).translate(0, -s * NOZZLE_HEIGHT, 0)
    }))
    const yoke = mergeAll([-1, 1].map(side => pipeGeometry(new THREE.Vector3(0, 0.26, side * 0.52),
      new THREE.Vector3(0, -0.33, side * 0.49), 0.067, 10)))
    const chamber = lathe([[0.29, 0], [0.34, 0.1], [0.34, 0.36], [0, 0.36],
      [0, 0.31], [0.3, 0.31], [0.27, 0]], 32)
    enginePositions.forEach(([x, z], i) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, throatY, z)
      this.booster.add(pivot)
      add(pivot, bell, [copper, nickel], 'ng-nozzle')
      add(pivot, chamber, dark, 'ng-chamber')
      add(pivot, cooling, steel, 'ng-cooling-jackets')
      if (spec.engine.gimballedNozzles?.includes(i)) {
        this.gimbals.push(pivot)
        add(pivot, yoke, steel, 'ng-tvc-yoke')
      }
      const exit = new THREE.Object3D()
      exit.name = 'ng-exhaust'
      exit.position.y = -NOZZLE_HEIGHT
      pivot.add(exit)
      this.exhaust.push(exit)
    })

    const skirtRadiusAt = (y: number) => THREE.MathUtils.lerp(SKIRT_RADIUS, RADIUS,
      THREE.MathUtils.clamp((y - SKIRT_BASE) / (SKIRT_TOP - SKIRT_BASE), 0, 1))
    // 与边条翼根相邻，向下收在两扇活动舱门之间的固定裙板上。
    const raceway = axialFairingGeometry({ angle: 0, y0: SKIRT_BASE + 1.8, y1: INTERSTAGE + 0.18,
      width: 0.53, taperLength: 0.42, radiusAt: skirtRadiusAt, riseAt: () => 0.17 })
    for (const yaw of [0.21, Math.PI + 0.21]) add(this.booster, raceway, conduit, 'ng-raceway').rotation.y = yaw
    const strake = sweptWing([[3.45, 3.5, 21, 0.3], [3.88, 3.56, 19.4, 0.21],
      [4.71, 3.92, 13.2, 0.11], [4.98, 4.22, 8.9, 0.045]])
    const fillet = axialFairingGeometry({ angle: 0, y0: 3.45, y1: 21.2,
      width: 1.32, taperLength: 1.5, radiusAt: skirtRadiusAt, riseAt: () => 0.32 })
    for (const yaw of [0, Math.PI]) {
      add(this.booster, fillet, strakeEdge, 'ng-strake-fillet').rotation.y = yaw
      add(this.booster, strake, [skirt, strakeEdge], 'ng-strake').rotation.y = yaw
    }
    const finY = (INTERSTAGE + JOINT) / 2
    const fin = sweptWing([[0, -1.78, 1.78, 0.19], [0.24, -1.77, 1.77, 0.18],
      [2.99, -0.91, 0.91, 0.082], [3.15, -0.81, 0.81, 0.065], [3.2, -0.69, 0.69, 0.045]])
    // 翼面与筒段共用防热瓦贴图，在翼面上保持每块瓦的实际尺度。
    const finPos = fin.getAttribute('position'), finUV = fin.getAttribute('uv')
    for (let i = 0; i < finPos.count; i++) finUV.setXY(i,
      0.14 + finPos.getX(i) / (2 * Math.PI * RADIUS), 0.5 + finPos.getY(i) / (JOINT - INTERSTAGE))
    const housing = axialFairingGeometry({ angle: 0, y0: finY - 1.88, y1: finY + 1.88, width: 1.04,
      taperLength: 0.76, radiusAt: () => RADIUS, riseAt: () => 0.34 })
    const bearing = lathe([[0.24, 0], [0.38, 0.05], [0.38, 0.17], [0.29, 0.22],
      [0.29, 0.4], [0.22, 0.46]], 32).rotateZ(-Math.PI / 2)
    const leadingEdge = new THREE.MeshStandardMaterial({ color: 0xc3beb2, metalness: 0.54, roughness: 0.48 })
    const port = lathe([[0.078, 0], [0.14, 0.07], [0.115, 0.088], [0.068, 0.014]], 24).rotateZ(-Math.PI / 2)
    const portOffsets = [-0.48, -0.16, 0.16, 0.48]
    const ports = mergeAll(portOffsets.map(z => port.clone().translate(0, 0, z)))
    port.dispose()
    const portPlate = new THREE.BoxGeometry(0.13, 0.44, 1.38)
    const face = new THREE.Shape()
    face.moveTo(-0.67, -0.20).lineTo(0.67, -0.20).lineTo(0.67, 0.20).lineTo(-0.67, 0.20).closePath()
    for (const offset of portOffsets) {
      const opening = new THREE.Path()
      opening.absarc(offset, 0, 0.103, 0, Math.PI * 2, true)
      face.holes.push(opening)
    }
    const faceplate = new THREE.ShapeGeometry(face).rotateY(Math.PI / 2)
    const tpsPlate = new THREE.MeshStandardMaterial({ color: 0x897459, metalness: 0.23, roughness: 0.7 })
    for (const yaw of spec.gridFin.azimuths!) {
      const radial = new THREE.Group()
      radial.rotation.y = yaw
      this.booster.add(radial)
      add(radial, housing, strakeEdge, 'ng-fin-base')
      add(radial, bearing, steel, 'ng-fin-bearing').position.set(RADIUS, finY, 0)
      const blade = add(radial, fin, [interstage, leadingEdge], 'ng-forward-fin')
      blade.position.set(RADIUS + 0.41, finY, 0)
      this.fins.push(blade)
      const cluster = new THREE.Group()
      cluster.position.set(RADIUS - 0.02, INTERSTAGE + 0.6, 0)
      radial.add(cluster)
      add(cluster, portPlate, conduit, 'ng-rcs-base').position.x = 0.075
      add(cluster, faceplate, tpsPlate, 'ng-rcs-faceplate').position.x = 0.158
      add(cluster, ports, leadingEdge, 'ng-rcs-quad').position.x = 0.145
      const exit = new THREE.Object3D()
      exit.position.x = 0.235
      cluster.add(exit)
      this.rcs.push(exit)
    }

    // 用六段裙板围出腿舱开口。盖板以底部铰轴随主腿向外下翻，贴附在主腿外侧（避免侧向敞开成门板）。
    const step = Math.PI * 2 / spec.landingLegs.count, halfBay = 0.235
    const bottom = 2.95, top = 8.75
    const sector = (y0: number, y1: number, angle: number, sweep: number, inset = 0) => {
      const segments = Math.ceil(96 * sweep / (2 * Math.PI))
      const g = new THREE.CylinderGeometry(skirtRadiusAt(y1) - inset, skirtRadiusAt(y0) - inset,
        y1 - y0, segments, 1, true, angle, sweep).translate(0, (y0 + y1) / 2, 0)
      const uv = g.getAttribute('uv')
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (angle + uv.getX(i) * sweep) / (2 * Math.PI),
        (y0 + uv.getY(i) * (y1 - y0) - SKIRT_BASE) / (SKIRT_TOP - SKIRT_BASE))
      return g
    }
    const fixed = [sector(SKIRT_BASE, bottom, 0, Math.PI * 2), sector(top, SKIRT_TOP, 0, Math.PI * 2)]
    const pin = new THREE.CylinderGeometry(0.175, 0.175, 1.27, 24).rotateX(Math.PI / 2)
    const arm = mergeAll([-1, 1].flatMap(side => [
      beamGeometry(new THREE.Vector3(0, 0, side * 0.48), new THREE.Vector3(0, ANKLE.y, side * 0.16), 0.205),
      beamGeometry(new THREE.Vector3(0, ANKLE.y * 0.24, side * 0.4), new THREE.Vector3(0, ANKLE.y * 0.48, 0), 0.1),
    ]))
    const shoe = lathe([[0, 0], [FOOT_RADIUS, 0], [FOOT_RADIUS, 0.055],
      [FOOT_RADIUS, 0.11], [0.6, 0.16], [0.35, 0.2], [0.23, 0.32], [0, 0.32]], 40).scale(1, 1, 0.78)
    const anklePin = new THREE.CylinderGeometry(0.135, 0.135, 0.54, 24).rotateX(Math.PI / 2)
    const pickup = new THREE.CylinderGeometry(0.13, 0.13, 0.74, 24).rotateX(Math.PI / 2)
    const sleeve = (r: number, bore: number) => lathe([[bore, 0], [r, 0], [r, SLEEVE_LENGTH - 0.18],
      [r + 0.034, SLEEVE_LENGTH - 0.15], [r + 0.034, SLEEVE_LENGTH - 0.04], [bore, SLEEVE_LENGTH], [bore, 0]], 24)
    const outer = sleeve(0.185, 0.15), middle = sleeve(0.14, 0.11), rod = sleeve(0.10, 0.065)
    const doorAngle = Math.PI / 2 - halfBay
    const doorPivot = new THREE.Vector3(HINGE_R, HINGE_Y, 0)
    const innerPanel = sector(bottom + 0.04, top - 0.04, doorAngle + 0.003, halfBay * 2 - 0.006, 0.055)
    const innerIndex = innerPanel.getIndex()!
    for (let i = 0; i < innerIndex.count; i += 3) {
      const b = innerIndex.getX(i + 1)
      innerIndex.setX(i + 1, innerIndex.getX(i + 2))
      innerIndex.setX(i + 2, b)
    }
    innerPanel.computeVertexNormals()
    const liner = mergeAll([innerPanel, ...[3.2, 5.0, 6.8, 8.45].map(y =>
      new THREE.BoxGeometry(0.12, 0.08, 2 * (skirtRadiusAt(y) - 0.1) * Math.sin(halfBay))
        .translate(skirtRadiusAt(y) - 0.13, y, 0))]).translate(-doorPivot.x, -doorPivot.y, -doorPivot.z)
    const jambs = mergeAll([-1, 1].map(sign => {
      const rail = (y: number) => new THREE.Vector3((skirtRadiusAt(y) - 0.32) * Math.cos(halfBay),
        y, sign * (skirtRadiusAt(y) - 0.32) * Math.sin(halfBay))
      return beamGeometry(rail(bottom), rail(top), 0.15)
    }))
    for (let i = 0; i < spec.landingLegs.count; i++) {
      const yaw = (i + 0.5) * step
      const radial = new THREE.Group()
      radial.rotation.y = yaw
      this.booster.add(radial)
      const angle = doorAngle + yaw
      fixed.push(sector(bottom, top, angle + 2 * halfBay, step - 2 * halfBay))
      const door = new THREE.Group()
      door.name = 'ng-leg-door'
      door.position.copy(doorPivot)
      radial.add(door)
      const panel = sector(bottom + 0.025, top - 0.025, angle + 0.003, halfBay * 2 - 0.006)
        .rotateY(-yaw).translate(-doorPivot.x, -doorPivot.y, -doorPivot.z)
      add(door, panel, skirt, 'ng-door-panel')
      add(door, liner, steel, 'ng-door-liner')
      const back = sector(bottom, top, doorAngle, halfBay * 2, 0.67)
      add(radial, back, dark, 'ng-leg-well')
      add(radial, jambs, steel, 'ng-bay-jambs')
      const hinge = new THREE.Group()
      hinge.position.set(HINGE_R, HINGE_Y, 0)
      radial.add(hinge)
      add(hinge, pin, steel, 'ng-leg-hinge')
      const main = new THREE.Group()
      main.name = 'ng-leg'
      hinge.add(main)
      add(main, arm, pale, 'ng-leg-arm')
      add(main, pickup, steel, 'ng-strut-pin').position.copy(ROD_EYE)
      add(main, anklePin, steel, 'ng-ankle').position.copy(ANKLE)
      const foot = add(main, shoe, dark, 'ng-leg-foot')
      const cylinder = new THREE.Group()
      cylinder.position.copy(CYLINDER_MOUNT)
      hinge.add(cylinder)
      add(cylinder, outer, dark, 'ng-hydraulic-barrel')
      this.legs.push({ door, main, foot, cylinder,
        sleeve: add(cylinder, middle, steel, 'ng-hydraulic-sleeve'),
        rod: add(cylinder, rod, nickel, 'ng-hydraulic-rod') })
    }
    add(this.booster, mergeAll(fixed), skirt, 'ng-skirt')
    add(this.booster, annularCollarGeometry(3.56, SKIRT_RADIUS, SKIRT_BASE, SKIRT_BASE + 0.09, 96), steel, 'ng-skirt-rim')
    this.reset()
  }

  private setLegDeployment(ratio: number, contact?: DerivedState['groundContact']): void {
    const deploy = THREE.MathUtils.smoothstep(ratio, 0.08, 1)
    for (const leg of this.legs) {
      leg.main.visible = leg.cylinder.visible = ratio > 0
      leg.main.rotation.z = THREE.MathUtils.lerp(Math.PI, LEG_ANGLE, deploy)
      // 整流罩盖板绕底铰随主腿同步向外下翻（略微领先展腿，避免干涉腿臂），完全展开时贴附于主腿外下侧且离地留净空。
      leg.door.rotation.z = THREE.MathUtils.lerp(0, LEG_ANGLE - Math.PI, THREE.MathUtils.smoothstep(ratio, 0, 0.96))
      // 收拢时脚掌竖置；展开过程中脚踝独立回正，接地后补偿箭体倾角与支腿压缩。
      leg.foot.rotation.set(0, 0, -leg.main.rotation.z - (1 - deploy) * Math.PI / 2)
      leg.foot.position.copy(FOOT_OFFSET).applyQuaternion(leg.foot.quaternion).add(ANKLE)
      if (ratio >= 1 && contact) {
        plantLandingFoot(leg.main, leg.foot, ANKLE, FOOT_OFFSET, 0, contact.surfaceY, contact.upright)
      }
      const direction = this.direction.copy(ROD_EYE).applyAxisAngle(HINGE_AXIS, leg.main.rotation.z).sub(CYLINDER_MOUNT)
      const extension = direction.length() - SLEEVE_LENGTH
      leg.cylinder.quaternion.setFromUnitVectors(UP, direction.normalize())
      leg.sleeve.position.y = extension / 2
      leg.rod.position.y = extension
    }
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt: number): void {
    enuToThreeVector3(derived.enuPosition, this.booster.position)
    const contact = derived.groundContact
    if (contact?.upright) this.booster.position.y = contact.surfaceY - contact.compression
    const frame = derived.localEnuFrame ?? derived.targetEnuFrame
    if (frame) enuFrameToThreeQuaternion(frame, this.booster.quaternion)
    else this.booster.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    for (const pivot of this.gimbals) pivot.rotation.set(actuator.gimbalPitch, 0, actuator.gimbalYaw)
    this.fins.forEach((fin, i) => { fin.rotation.x = actuator.gridfinActual[i]! })
    this.setLegDeployment(actuator.legDeployRatio, contact ?? (state.phase === 'TOUCHDOWN'
      ? { surfaceY: this.booster.position.y, compression: 0, upright: true } : undefined))

    const rate = state.phase === 'ENTRY_BURN' ? actuator.throttleActual * 0.046
      : state.phase === 'AERO_DESCENT' ? THREE.MathUtils.smoothstep(derived.dynamicPressure, 200, 4_000) * 0.018 : 0
    if (rate > 0 && dt > 0 && this.sootLevel < 1) {
      const to = Math.min(1, this.sootLevel + dt * rate)
      this.exposure.push({ start: state.t - dt, end: state.t - dt + (to - this.sootLevel) / rate, from: this.sootLevel, to })
      this.sootLevel = to
      this.setSootEnabled(this.sootEnabled)
    }
    if (ATTACHED.has(state.phase) || (state.phase === 'FAILED' && this.separationTime === null && this.upper.visible)) {
      this.sawStack = true
      this.separationTime = null
      this.attachUpper()
    } else if (this.separationTime !== null) {
      this.flyUpper(state.t - this.separationTime)
    } else if (this.sawStack || state.phase === 'SEPARATION') {
      this.attachUpper()
      this.separationTime = state.t
      this.upperOrigin.copy(this.upper.position)
      this.upperAttitude.copy(this.upper.quaternion)
      enuToThreeVector3(derived.enuVelocity, this.upperVelocity)
      this.upperVelocity.addScaledVector(this.direction.copy(UP).applyQuaternion(this.upperAttitude), 12)
    } else {
      this.upper.visible = false
    }
  }

  private attachUpper(): void {
    this.upper.visible = true
    this.upper.quaternion.copy(this.booster.quaternion)
    this.upper.position.set(0, JOINT, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }

  private flyUpper(elapsed: number): void {
    this.upper.visible = elapsed < 18
    this.upper.position.copy(this.upperOrigin).addScaledVector(this.upperVelocity, elapsed)
    this.upper.quaternion.copy(this.upperAttitude)
  }

  rewindTo(timeS: number): void {
    while (this.exposure.length && this.exposure[this.exposure.length - 1]!.start >= timeS) this.exposure.pop()
    const last = this.exposure[this.exposure.length - 1]
    if (last && last.end > timeS) {
      last.to = THREE.MathUtils.lerp(last.from, last.to, (timeS - last.start) / (last.end - last.start))
      last.end = timeS
    }
    this.sootLevel = last?.to ?? 0
    this.setSootEnabled(this.sootEnabled)
    if (this.separationTime !== null) {
      if (timeS >= this.separationTime) this.flyUpper(timeS - this.separationTime)
      else {
        this.separationTime = null
        this.attachUpper()
      }
    }
  }

  setSootEnabled(enabled: boolean): void {
    this.sootEnabled = enabled
    this.livery.soot.value = enabled ? 0.32 + 0.68 * this.sootLevel : 0
  }

  reset(): void {
    this.sawStack = false
    this.separationTime = null
    this.exposure.length = 0
    this.sootLevel = 0
    this.setSootEnabled(this.sootEnabled)
    this.attachUpper()
    for (const gimbal of this.gimbals) gimbal.rotation.set(0, 0, 0)
    for (const fin of this.fins) fin.rotation.x = 0
    this.setLegDeployment(0)
  }

  getEngineExhaustMounts(): THREE.Object3D[] { return this.exhaust }
  getRcsMounts(): THREE.Object3D[] { return this.rcs }
  getBasePosition(): THREE.Vector3 { return this.booster.position }
  getBodyQuaternion(): THREE.Quaternion { return this.booster.quaternion }
  getOnboardCameraOffset(): THREE.Vector3 { return new THREE.Vector3(10, 0.75 * spec.length, 0) }
  getOnboardCameraAim(): THREE.Vector3 { return new THREE.Vector3() }
  getBodyPosition(): THREE.Vector3 {
    return this.bodyPosition.set(0, EXIT_Y + spec.length / 2, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }
  getFramingPosition(): THREE.Vector3 {
    const length = this.upper.visible && this.separationTime === null ? this.stackLength : spec.length
    return this.framingPosition.set(0, EXIT_Y + length / 2, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }
  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.livery.textures) texture.dispose()
  }
}

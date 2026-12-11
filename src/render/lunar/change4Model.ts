import * as THREE from 'three'
import { LUNAR_FOOT_ANGLES, LUNAR_LANDER } from '@/core/lunar/lunarConstants'
import type { LunarRenderFrame } from '@/core/lunar/types'
import { flagTexture, foilNormals, solarCells } from './change4Textures'
import { applyShadowFlags } from '../shadowRig'

/** glTF Y-up; all translations are in meters relative to the lander COM. */
export const CHANGE4_GLB_NODES = {
  footpads: ['CE4_FOOTPAD_0', 'CE4_FOOTPAD_1', 'CE4_FOOTPAD_2', 'CE4_FOOTPAD_3'],
  mainNozzle: 'CE4_MAIN_NOZZLE',
  landingCamera: 'CE4_LCAM',
} as const
export const CHANGE4_MAIN_NOZZLE_Y = LUNAR_LANDER.footpadZ + LUNAR_LANDER.nozzleClearanceM

/** Half of the centre-to-centre spacing on the four twin 150 N exhaust plates. */
export const CHANGE4_RCS_PAIR_OFFSET_M = 0.063

const down = new THREE.Vector3(0, -1, 0)
const bodyAxes = [
  { axis: 'x', direction: new THREE.Vector3(1, 0, 0), arm: new THREE.Vector3(0, 0, 1.16), height: 0.48 },
  { axis: 'y', direction: new THREE.Vector3(0, 0, -1), arm: new THREE.Vector3(1.16, 0, 0), height: 0.48 },
  { axis: 'z', direction: new THREE.Vector3(0, 1, 0), arm: new THREE.Vector3(1.3, 0, 0.78), height: 0.67 },
] as const

/** Pose of each opposing visual nozzle. The physics command is the equivalent signed torque on its body axis. */
export const CHANGE4_RCS_NOZZLES = bodyAxes.flatMap(({ axis, direction, arm, height }) =>
  ([-1, 1] as const).flatMap((side, index) => ([-1, 1] as const).flatMap(polarity => {
    const exhaust = new THREE.Vector3().crossVectors(arm, direction).normalize().multiplyScalar(side * polarity)
    const rotation = new THREE.Quaternion().setFromUnitVectors(down, exhaust)
    return ([150, 10] as const).map(ratedN => {
      const name = 'CE4_RCS_' + axis.toUpperCase() + '_' + (index === 0 ? 'A' : 'B')
        + '_' + (polarity > 0 ? 'POS' : 'NEG') + '_' + ratedN
      const position = arm.clone().multiplyScalar(side).addScaledVector(exhaust, 0.10)
      position.y = height - (ratedN === 10 ? 0.09 : 0)
      return { name, axis, polarity, ratedN, position, rotation, paired: ratedN === 150 && exhaust.y === -1 }
    })
  })),
)

interface NozzlePose {
  readonly position: THREE.Vector3
  readonly rotation: THREE.Quaternion
}

interface LegRig {
  pad: THREE.Object3D
  rest: THREE.Vector3
  strokeAxis: THREE.Vector3
  rods: {
    node: THREE.Object3D
    restAxis: THREE.Vector3
    restRotation: THREE.Quaternion
    restScale: number
    length: number
    strokeAxis: THREE.Vector3
  }[]
  stroke: number
}

// Transform a one-metre COM-space stroke into each mount's parent frame. Older GLBs
// can omit the rods and can nest their pad nodes under rotated or scaled parents.
function bindLeg(root: THREE.Group, pad: THREE.Object3D, index: number): LegRig {
  const parentStroke = (node: THREE.Object3D) => new THREE.Vector3(0, 1, 0).applyMatrix3(
    new THREE.Matrix3().setFromMatrix4(node.parent!.matrixWorld).invert())
  const rods: LegRig['rods'] = []
  for (const prefix of ['CE4_STRUT_', 'CE4_BRACE_', 'CE4_BRACE_B_']) {
    const node = root.getObjectByName(prefix + index)
    if (!node || !(node.userData.restLengthM > 0)) continue
    rods.push({
      node, restAxis: new THREE.Vector3(0, 1, 0).applyQuaternion(node.quaternion),
      restRotation: node.quaternion.clone(), restScale: node.scale.y,
      length: node.userData.restLengthM, strokeAxis: parentStroke(node),
    })
  }
  return { pad, rest: pad.position.clone(), strokeAxis: parentStroke(pad), rods, stroke: 0 }
}

function disposeModel(object: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  object.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return
    geometries.add(child.geometry)
    for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value)
      }
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
  for (const texture of textures) texture.dispose()
  object.removeFromParent()
}

export class Change4Model {
  readonly object = new THREE.Group()
  private readonly scaffold = new THREE.Group()
  private readonly stemDirection = new THREE.Vector3()
  private readonly up = new THREE.Vector3(0, 1, 0)
  private readonly legs: LegRig[] = []
  private readonly lcam = new THREE.Object3D()
  private readonly cameraOrientation = new THREE.Quaternion()
  private readonly pose = {
    position: new THREE.Vector3(), direction: new THREE.Vector3(), up: new THREE.Vector3(),
  }
  private asset?: {
    scene: THREE.Group
    legs: LegRig[]
    lcam?: THREE.Object3D
    nozzles: ReadonlyMap<string, NozzlePose>
  }
  private lastCompression: readonly number[] = []
  private loadVersion = 0
  private disposed = false

  constructor() {
    this.object.name = 'change4-com'
    this.scaffold.name = 'change4-procedural'
    this.object.add(this.scaffold)
    const gold = new THREE.MeshStandardMaterial({
      color: 0xcba252, metalness: 0.71, roughness: 0.36, normalMap: foilNormals(), normalScale: new THREE.Vector2(0.67, 0.67),
    })
    const foil = new THREE.MeshStandardMaterial({ color: 0xd5a65a, metalness: 0.64, roughness: 0.35 })
    const lightMetal = new THREE.MeshStandardMaterial({ color: 0xdddbcc, roughness: 0.37, metalness: 0.52 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x343235, roughness: 0.63, metalness: 0.35 })
    const cell = new THREE.MeshStandardMaterial({ map: solarCells(), roughness: 0.36, metalness: 0.29 })
    const flag = new THREE.MeshStandardMaterial({ map: flagTexture(), roughness: 0.66 })
    const box = (parent: THREE.Object3D, material: THREE.Material,
      w: number, h: number, d: number, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material)
      mesh.position.set(x, y, z)
      parent.add(mesh)
      return mesh
    }

    const dimensions = LUNAR_LANDER.bodySizeM
    // Cut the four RCS pockets into the blanket outline to leave the twin mouths clear.
    const footprint = new THREE.Shape(), half = dimensions.x / 2
    for (let side = 0; side < 4; side++) {
      const angle = side * Math.PI / 2, c = Math.cos(angle), s = Math.sin(angle)
      for (const [i, [u, v]] of [[half, -half + 0.19], [half, -0.16], [half - 0.13, -0.12],
        [half - 0.13, 0.12], [half, 0.16], [half, half - 0.19]].entries()) {
        const x = c * u - s * v, y = s * u + c * v
        if (side === 0 && i === 0) footprint.moveTo(x, y)
        else footprint.lineTo(x, y)
      }
    }
    footprint.closePath()
    const hull = new THREE.ExtrudeGeometry(footprint, { depth: dimensions.z - 0.19, bevelEnabled: false })
    hull.rotateX(-Math.PI / 2)
    const bus = new THREE.Mesh(hull, gold)
    bus.position.y = -0.34
    bus.name = 'CE4_BUS'
    this.scaffold.add(bus)
    box(this.scaffold, lightMetal, 2.16, 0.05, 2.16, 0, 1.084, 0).name = 'CE4_DECK'
    const cylinder = (parent: THREE.Object3D, material: THREE.Material,
      top: number, bottom: number, height: number, x: number, y: number, z: number, sides = 16) => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(top, bottom, height, sides), material)
      mesh.position.set(x, y, z)
      parent.add(mesh)
      return mesh
    }
    for (const side of [-1, 1]) {
      box(this.scaffold, gold, 0.57, 0.24, 1.6, side * 0.72, -0.41, 0)
      const tank = cylinder(this.scaffold, gold, 0.23, 0.23, 1.22, side * 0.91, 0.38, 0.96, 24)
      tank.name = 'CE4_TANK_' + side
      for (const y of [-0.23, 0.02, 0.76, 0.99]) {
        cylinder(this.scaffold, foil, 0.24, 0.24, 0.03, side * 0.91, y, 0.96)
      }
      const wing = new THREE.Group()
      wing.name = side < 0 ? 'CE4_SOLAR_PORT' : 'CE4_SOLAR_STARBOARD'
      wing.position.set(side * 1.97, 0.63, 0)
      wing.rotation.z = -side * 0.28
      this.scaffold.add(wing)
      box(wing, lightMetal, 1.88, 0.043, 1.29, 0, 0, 0)
      const array = new THREE.Mesh(new THREE.PlaneGeometry(1.84, 1.25), cell)
      array.rotation.x = -Math.PI / 2
      array.position.y = 0.025
      wing.add(array)
      for (const z of [-0.44, 0.44]) {
        box(this.scaffold, lightMetal, 0.28, 0.08, 0.07, side * 1.16, 0.83, z)
      }

      // Folded transfer tracks run against the aft wall during descent.
      const ramp = new THREE.Group()
      ramp.name = side < 0 ? 'CE4_ROVER_RAMP_L' : 'CE4_ROVER_RAMP_R'
      ramp.position.set(side * 0.45, 0.22, 1.18)
      ramp.rotation.x = -0.065
      this.scaffold.add(ramp)
      box(ramp, dark, 0.22, 1.30, 0.055, 0, 0, 0)
      for (const rail of [-0.12, 0.12]) box(ramp, lightMetal, 0.032, 1.33, 0.09, rail, 0, 0)
      for (let i = 0; i < 11; i++) box(ramp, lightMetal, 0.22, 0.029, 0.027, 0, -0.58 + i * 0.115, 0.041)
    }

    const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.91, 0.73), cell)
    panel.position.set(0.57, 0.62, -1.107)
    panel.rotation.y = Math.PI
    this.scaffold.add(panel)
    const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.50, 1 / 3), flag)
    badge.position.set(0.76, 0.79, -1.116)
    badge.rotation.y = Math.PI
    this.scaffold.add(badge)

    // The flag array and the neighbouring pale instrument plate identify the front face in the rover portraits.
    box(this.scaffold, lightMetal, 0.45, 0.75, 0.054, -0.59, 0.52, -1.12)
    box(this.scaffold, lightMetal, 0.32, 0.34, 0.09, -0.59, 0.49, -1.162)
    for (const [x, y, radius, cant] of [[-0.73, 0.49, 0.057, -0.44], [-0.46, 0.53, 0.064, 0.44],
      [-0.61, 0.78, 0.037, 0]]) {
      const head = cylinder(this.scaffold, lightMetal, radius, radius * 0.78, 0.085, x, y, -1.22)
      head.rotation.set(-Math.PI / 2, 0, cant)
      cylinder(head, dark, radius * 0.71, radius * 0.71, 0.006, 0, 0.045, 0)
    }
    for (const side of [-1, 1]) {
      box(this.scaffold, foil, 0.58, 0.025, 0.02, side * 0.58, 0.075, -1.105)
      box(this.scaffold, gold, 0.41, 0.16, 0.46, side * 0.55, 1.18, 0.49)
      box(this.scaffold, lightMetal, 0.39, 0.02, 0.42, side * 0.55, 1.263, 0.49)
    }

    const dish = new THREE.Group()
    dish.name = 'CE4_HGA'
    dish.position.set(-0.53, 1.22, -0.43)
    dish.rotation.x = -0.83
    dish.rotation.z = -0.18
    const bowl = new THREE.Mesh(new THREE.LatheGeometry(
      [new THREE.Vector2(0.03, 0), new THREE.Vector2(0.18, 0.025),
        new THREE.Vector2(0.36, 0.087), new THREE.Vector2(0.43, 0.135), new THREE.Vector2(0.51, 0.18)], 48),
    new THREE.MeshStandardMaterial({ color: 0xe9e5d3, roughness: 0.72, side: THREE.DoubleSide }))
    const feeder = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.055, 0.36, 8), dark)
    feeder.position.y = 0.15
    dish.add(bowl, feeder)
    this.scaffold.add(dish)
    cylinder(this.scaffold, lightMetal, 0.052, 0.079, 0.46, 0.58, 1.32, -0.55)
    box(this.scaffold, lightMetal, 0.26, 0.18, 0.22, 0.58, 1.59, -0.55)
    const lens = cylinder(this.scaffold, dark, 0.065, 0.072, 0.09, 0.58, 1.59, -0.69)
    lens.rotation.x = Math.PI / 2
    lens.name = 'CE4_TERRAIN_CAMERA'

    const whip = new THREE.CylinderGeometry(0.004, 0.013, 5, 8)
    for (const [i, [x, z, dx, dy, dz]] of [
      [-0.46, 0.35, -0.014, 1, 0.019], [0.84, 0.1, 1, 0.10, 0.19], [-0.92, -0.15, -1, 0.08, -0.18],
    ].entries()) {
      const direction = new THREE.Vector3(dx, dy, dz).normalize()
      const antenna = new THREE.Mesh(whip, lightMetal)
      antenna.name = 'CE4_LFRS_' + i
      antenna.quaternion.setFromUnitVectors(this.up, direction)
      antenna.position.set(x, 1.12, z).addScaledVector(direction, 2.5)
      cylinder(this.scaffold, foil, 0.045, 0.092, 0.12, x, 1.12, z)
      this.scaffold.add(antenna)
    }

    // The bell profiles start at their exit plane; the mount's local -Y is exhaust.
    const bellShape = (radius: number, length: number) => new THREE.LatheGeometry(
      [[1, 0], [0.86, 0.12], [0.60, 0.42], [0.4, 0.8], [0.38, 1], [0.28, 1],
        [0.31, 0.8], [0.54, 0.42], [0.79, 0.12], [0.92, 0], [1, 0]]
        .map(([r, y]) => new THREE.Vector2(r * radius, y * length)), 24)
    const mainMount = new THREE.Mesh(bellShape(0.245, 0.30), dark)
    mainMount.name = CHANGE4_GLB_NODES.mainNozzle
    mainMount.position.y = CHANGE4_MAIN_NOZZLE_Y
    this.scaffold.add(mainMount)

    const padShape = [[0, 0], [0.14, 0], [0.25, 0.025], [0.29, 0.062], [0.28, 0.077],
      [0.235, 0.047], [0.105, 0.029], [0.085, 0.098], [0, 0.098]]
    const dishPad = new THREE.LatheGeometry(padShape.map(([r, y]) => new THREE.Vector2(r, y)), 32)
    const pin = new THREE.SphereGeometry(0.077, 12, 8)
    for (const [i, angle] of LUNAR_FOOT_ANGLES.entries()) {
      const x = Math.cos(angle), z = -Math.sin(angle)
      const pad = new THREE.Group()
      pad.name = CHANGE4_GLB_NODES.footpads[i]
      pad.position.set(x * LUNAR_LANDER.footpadRadiusM, LUNAR_LANDER.footpadZ, z * LUNAR_LANDER.footpadRadiusM)
      const knuckle = new THREE.Mesh(pin, foil)
      knuckle.position.y = 0.105
      pad.add(new THREE.Mesh(dishPad, lightMetal), knuckle)
      this.scaffold.add(pad)
      for (const [j, prefix] of ['CE4_STRUT_', 'CE4_BRACE_', 'CE4_BRACE_B_'].entries()) {
        const rod = new THREE.Group()
        rod.name = prefix + i
        const side = j === 1 ? 0.40 : -0.40
        if (!j) rod.position.set(x * 1.47, 0.55, z * 1.47)
        else rod.position.set(x * 0.97 - z * side, -0.32, z * 0.97 + x * side)
        const delta = pad.position.clone().sub(rod.position)
        delta.y += knuckle.position.y
        const length = delta.length(), radius = j ? 0.034 : 0.067
        rod.quaternion.setFromUnitVectors(this.up, delta.normalize())
        rod.userData.restLengthM = length
        cylinder(rod, j ? lightMetal : foil, radius, radius * 1.15, length * 0.64, 0, length * 0.32, 0)
        cylinder(rod, lightMetal, radius * 0.66, radius * 0.64, length * 0.36, 0, length * 0.82, 0)
        cylinder(rod, dark, radius * 1.17, radius * 1.17, 0.038, 0, length * 0.635, 0)
        this.scaffold.add(rod)
      }
      this.legs.push(bindLeg(this.scaffold, pad, i))
    }

    const nozzle150 = bellShape(0.059, 0.115), twinBell = bellShape(0.043, 0.108), nozzle10 = bellShape(0.026, 0.06)
    for (const { name, axis, ratedN, position, rotation, paired } of CHANGE4_RCS_NOZZLES) {
      const port = new THREE.Group()
      port.name = name
      port.position.copy(position)
      port.quaternion.copy(rotation)
      this.scaffold.add(port)
      if (paired) {
        box(port, lightMetal, 0.22, 0.025, 0.024, 0, 0.121, 0.063)
        for (const side of [-1, 1]) {
          box(port, lightMetal, 0.058, 0.025, 0.13, side * 0.081, 0.121, 0)
          const bell = new THREE.Mesh(twinBell, dark)
          bell.position.x = side * CHANGE4_RCS_PAIR_OFFSET_M
          port.add(bell)
        }
      } else {
        const bell = new THREE.Mesh(ratedN === 150 ? nozzle150 : nozzle10, dark)
        port.add(bell)
        const radius = ratedN === 150 ? 0.06 : 0.031
        const collar = cylinder(port, lightMetal, radius, radius, 0.042, 0, ratedN === 150 ? 0.12 : 0.065, 0)
        if (ratedN === 150 && axis !== 'z') bell.scale.x = collar.scale.x = 0.31
      }
    }

    this.lcam.name = CHANGE4_GLB_NODES.landingCamera
    this.lcam.position.set(0.85, -0.562, -0.78)
    this.scaffold.add(this.lcam)
    box(this.scaffold, dark, 0.18, 0.15, 0.21, 0.85, -0.525, -0.78)
    this.updateLegs([])
    applyShadowFlags(this.scaffold)
  }

  update(frame: Pick<LunarRenderFrame, 'position' | 'attitude' | 'legCompression'>): void {
    const { position, attitude } = frame
    this.object.position.set(position.x, position.z, -position.y)
    this.object.quaternion.set(attitude.x, attitude.z, -attitude.y, attitude.w)
    this.lastCompression = frame.legCompression
    this.updateLegs(frame.legCompression)
  }

  private updateLegs(compression: readonly number[]): void {
    for (const [i, leg] of (this.asset?.legs ?? this.legs).entries()) {
      const stroke = THREE.MathUtils.clamp(compression[i] ?? 0, 0, LUNAR_LANDER.legStrokeM)
      if (leg.stroke === stroke) continue
      leg.stroke = stroke
      leg.pad.position.copy(leg.rest).addScaledVector(leg.strokeAxis, stroke)
      for (const rod of leg.rods) {
        const end = this.stemDirection.copy(rod.restAxis).multiplyScalar(rod.length).addScaledVector(rod.strokeAxis, stroke)
        rod.node.scale.y = rod.restScale * end.length() / rod.length
        rod.node.quaternion.setFromUnitVectors(rod.restAxis, end.normalize()).multiply(rod.restRotation)
      }
    }
  }

  getLandingCameraPose() {
    const mount = this.asset?.lcam ?? this.lcam
    mount.getWorldPosition(this.pose.position)
    mount.getWorldQuaternion(this.cameraOrientation)
    this.pose.direction.set(0, -1, 0).applyQuaternion(this.cameraOrientation)
    this.pose.up.set(0, 0, -1).applyQuaternion(this.cameraOrientation)
    return this.pose
  }

  getAssetNozzlePose(name: string): NozzlePose | undefined {
    return this.asset?.nozzles.get(name)
  }

  /** Meter-scale Y-up GLB with four named compression nodes and an optional LCAM empty. */
  async loadGlb(url: string): Promise<boolean> {
    if (typeof document === 'undefined' || this.disposed) return false
    const loadVersion = ++this.loadVersion
    try {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
      const { scene } = await new GLTFLoader().loadAsync(url)
      const pads = CHANGE4_GLB_NODES.footpads.map(name => scene.getObjectByName(name))
      if (this.disposed || loadVersion !== this.loadVersion || !pads.every(node => node?.parent)) {
        disposeModel(scene)
        return false
      }
      if (this.asset) disposeModel(this.asset.scene)
      applyShadowFlags(scene)
      scene.updateMatrixWorld(true)
      const nozzles = new Map<string, NozzlePose>()
      for (const name of [CHANGE4_GLB_NODES.mainNozzle, ...CHANGE4_RCS_NOZZLES.map(nozzle => nozzle.name)]) {
        const mount = scene.getObjectByName(name)
        if (mount) {
          nozzles.set(name, {
            position: mount.getWorldPosition(new THREE.Vector3()), rotation: mount.getWorldQuaternion(new THREE.Quaternion()),
          })
        }
      }
      this.asset = {
        scene,
        legs: pads.map((node, i) => bindLeg(scene, node!, i)),
        lcam: scene.getObjectByName(CHANGE4_GLB_NODES.landingCamera),
        nozzles,
      }
      this.object.add(scene)
      if (this.scaffold.parent) {
        disposeModel(this.scaffold)
        this.scaffold.clear()
        this.legs.length = 0
      }
      this.lcam.removeFromParent()
      if (!this.asset.lcam) this.object.add(this.lcam)
      this.updateLegs(this.lastCompression)
      return true
    } catch {
      return false
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.asset) disposeModel(this.asset.scene)
    disposeModel(this.scaffold)
    this.object.clear()
    this.object.removeFromParent()
  }
}

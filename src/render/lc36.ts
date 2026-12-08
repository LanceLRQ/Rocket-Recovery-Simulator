import * as THREE from 'three'
import type { TrackResource } from './launchComplex'
import { annularCollarGeometry } from './rocketGeometry'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { beamGeometry, latticeTowerGeometry, mergeAll, pipeGeometry, worldScaledBoxGeometry } from './structureGeometry'
import { concreteTextures } from './textures'

export const LC36_APRON_DROP = 8

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)
const tankShell = (profile: number[][]) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 40)

export function buildLc36(pad: THREE.Vector3, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'lc36-complex'
  group.position.copy(pad)
  const grade = -LC36_APRON_DROP
  const maps = concreteTextures({ baseColor: 0xbab6ac, seed: 36, stains: 0.64 })
  const concrete = new THREE.MeshStandardMaterial({ ...maps, normalScale: new THREE.Vector2(0.38, 0.38), roughness: 0.95 })
  const steel = new THREE.MeshStandardMaterial({ color: 0x838784, metalness: 0.45, roughness: 0.67 })
  const white = new THREE.MeshStandardMaterial({ color: 0xdce3e3, metalness: 0.18, roughness: 0.56 })
  const slate = new THREE.MeshStandardMaterial({ color: 0x4a5a60, metalness: 0.34, roughness: 0.72 })
  const sage = new THREE.MeshStandardMaterial({ color: 0x697365, metalness: 0.16, roughness: 0.6 })
  const hose = new THREE.MeshStandardMaterial({ color: 0xcf4926, roughness: 0.76 })
  const graphite = new THREE.MeshStandardMaterial({ color: 0x3b4950, metalness: 0.54, roughness: 0.67 })
  const refractory = new THREE.MeshStandardMaterial({ color: 0x63554c, roughness: 0.96 })
  const beacon = nightLampMaterial(0xff3831, 0.2, 4.4)
  const flood = nightLampMaterial(0xdceeff, 0.55, 7.2)
  const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name: string, parent = group) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
    track(geometry, material, material === concrete ? Object.values(maps) : undefined)
    return mesh
  }

  // 场坪分成两岸；中心孔和两端槽口都露出耐热衬板。槽底在场坪基准上方，地形不会穿出坡面。
  const apron = worldScaledBoxGeometry(46, 0.3, 91, 13)
  const abutment = worldScaledBoxGeometry(15.6, -grade - 0.52, 27, 10)
  const channelLength = 36, drop = 3.3
  const channel = new THREE.BoxGeometry(24, 0.28, Math.hypot(channelLength, drop))
  // 沟口向两端张开。内墙的顶缘向外翻，墙冠从台座标高逐渐降至沟口。
  const wall = worldScaledBoxGeometry(1, 1, 1, 1)
  const wp = wall.getAttribute('position'), wn = wall.getAttribute('normal'), wu = wall.getAttribute('uv')
  for (let i = 0; i < wp.count; i++) {
    const outer = wp.getX(i) + 0.5, top = wp.getY(i) + 0.5, end = wp.getZ(i) + 0.5
    const y = grade + top * (7.6 - 4.9 * end), z = 13.5 + end * 22.5
    const x = 6.1 + end * 3.8 + top * (3.4 - end) + outer * 1.15
    wp.setXYZ(i, x, y, z)
    wu.setXY(i, (Math.abs(wn.getZ(i)) > 0.5 ? x : z) / 8, (wn.getY(i) ? x : y) / 8)
  }
  wall.computeVertexNormals()
  for (const sign of [-1, 1]) {
    add(apron, concrete, 'lc36-apron').position.set(sign * 35, grade + 0.06, 0)
    add(abutment, concrete, 'lc36-pad-abutment').position.set(sign * 13.9, (grade - 0.52) / 2, 0)
    const floor = add(channel, refractory, 'lc36-flame-channel')
    floor.position.set(0, grade + 0.22 + drop / 2, sign * channelLength / 2)
    floor.rotation.x = sign * Math.atan2(drop, channelLength)
    for (const side of [-1, 1]) add(wall, concrete, 'lc36-flame-wall').scale.set(side, 1, sign)
  }
  add(annularCollarGeometry(4.46, 7.65, -1.61, -0.52, 48), concrete, 'lc36-mount-foundation')
  add(annularCollarGeometry(3.96, 7.24, -0.52, 0, 48), graphite, 'lc36-launch-mount')
  const clamp = mergeAll([
    box(1.8, 0.33, 1.14, 5.51, 0.165, 0),
    ...[-0.41, 0.41].map(z => beamGeometry(v(5.6, 0.23, z), v(4.52, 2.18, z), 0.28)),
    pipeGeometry(v(5.95, 0.31, 0), v(4.62, 1.98, 0), 0.25),
    pipeGeometry(v(4.95, 1.55, 0), v(4.4, 2.31, 0), 0.14),
    new THREE.CylinderGeometry(0.29, 0.29, 1.18, 12).rotateX(Math.PI / 2).translate(4.54, 2.13, 0),
    box(1.0, 0.3, 0.88, 4.29, 2.35, 0),
  ])
  for (let i = 0; i < 6; i++) add(clamp, steel, 'lc36-hold-down-clamp').rotation.y = i * Math.PI / 3

  // 单座复合起竖架。两片斜腹板之间留空，背桁架与上部箱体一起向远离箭体的方向后倾。
  const erector = new THREE.Group()
  erector.name = 'lc36-strongback'
  erector.position.set(-11, -0.52, 0)
  erector.rotation.z = 0.046
  group.add(erector)
  const feet: THREE.BufferGeometry[] = []
  const cheeks: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    const profile = new THREE.Shape()
    const outline = [[5.6, 0], [9.1, 0], [5.1, 21], [3.15, 36], [1.3, 36], [2.25, 20]] as const
    outline.forEach(([z, y], i) => i ? profile.lineTo(side * z, y) : profile.moveTo(side * z, y))
    cheeks.push(new THREE.ExtrudeGeometry(profile, { depth: 3.9, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(2.1, 0, 0))
    const heel = v(-6.8, 0.55, side * 9.8), knee = v(-3.6, 18, side * 5.5)
    feet.push(box(10.4, 0.7, 2.7, -2.5, 0.35, side * 8.25),
      beamGeometry(heel, knee, 0.64), beamGeometry(knee, v(-1.8, 33, side * 2.65), 0.54),
      beamGeometry(heel, v(1.55, 12, side * 6.6), 0.43),
      beamGeometry(v(1.55, 0.55, side * 7.15), knee, 0.48),
      beamGeometry(knee, v(1.55, 21, side * 4.5), 0.46))
  }
  add(mergeAll(cheeks), slate, 'lc36-erector-cheeks', erector)
  add(mergeAll(feet), graphite, 'lc36-erector-outriggers', erector)
  add(pipeGeometry(v(-0.2, 1.25, -9.1), v(-0.2, 1.25, 9.1), 0.86, 20), steel, 'lc36-erector-hinge', erector)

  const panels: THREE.BufferGeometry[] = []
  for (let i = 0; i < 8; i++) {
    const y = 23.5 + 5.6 * i
    panels.push(box(3.75, 5.52, 6.15, 0.12, y, 0))
    for (const z of [-2.91, 2.91]) panels.push(box(0.17, 5.2, 0.2, 2.04, y, z))
  }
  panels.push(box(3.72, 2.6, 6.03, 0.12, 66.8, 0))
  add(mergeAll(panels), slate, 'lc36-erector-box', erector)
  add(latticeTowerGeometry({ width: 4.8, depth: 6.5, height: 50, bayHeight: 3.65,
    columnSize: 0.39, braceSize: 0.22, platformEvery: 3 }).translate(-3.88, 19, 0), graphite, 'lc36-erector-spine', erector)
  add(latticeTowerGeometry({ width: 7.6, depth: 6.45, height: 18, taper: 0.16,
    bayHeight: 3.15, columnSize: 0.34, braceSize: 0.19 }).translate(-1.95, 68, 0), slate, 'lc36-erector-crown', erector)

  // 平台位于级间环旁，两半抱臂停在退避位，给上升经过的前舵留出净空。
  const platformY = 57.6
  const deck: THREE.BufferGeometry[] = [box(8, 0.52, 13.6, -1.25, 58.2, 0)]
  for (const side of [-1, 1]) {
    for (const x of [-5, -2.6, 0, 2.65]) deck.push(box(0.1, 1.1, 0.1, x, 59, side * 6.7))
    deck.push(box(7.8, 0.11, 0.11, -1.2, 59.53, side * 6.7),
      beamGeometry(v(-3.8, 54.7, side * 2.95), v(-3.8, 57.94, side * 6.5), 0.37))
    const arm: THREE.BufferGeometry[] = []
    let last = v(-7.95, platformY, side * 1.5)
    arm.push(beamGeometry(v(-13.2, platformY, side * 2.5), last, 0.45),
      beamGeometry(v(-13.3, platformY - 2.45, side * 2.5), last, 0.32))
    for (let j = 1; j <= 6; j++) {
      const a = 0.18 + j * 0.13
      const next = v(-8.1 * Math.cos(a), platformY, side * 8.1 * Math.sin(a))
      arm.push(beamGeometry(last, next, 0.39))
      last = next
    }
    add(mergeAll(arm), graphite, 'lc36-strongback-yoke')
  }
  add(mergeAll(deck), steel, 'lc36-service-platform', erector)

  const fittings: THREE.BufferGeometry[] = [], carriers: THREE.BufferGeometry[] = []
  for (const [i, height] of [73.2, 78.4].entries()) {
    const side = i === 0 ? -1 : 1
    const path = new THREE.CatmullRomCurve3([v(-15, height - 1.3, side * 2.1), v(-13.1, height - 1.9, side * 2.6),
      v(-10.2, height - 2.6, side * 2.15), v(-8.4, height - 0.52, side * 1.65), v(-7.65, height, side * 1.6)])
    const socket = path.getPoint(0.95)
    carriers.push(beamGeometry(v(-15.8, height + 0.45, side * 1.6), socket, 0.21),
      beamGeometry(v(-15.8, height + 2.3, side * 1.6), socket, 0.13))
    add(new THREE.TubeGeometry(path, 32, 0.24, 10, false), hose, 'lc36-purge-hose')
    for (const t of [0, 0.92]) fittings.push(pipeGeometry(path.getPoint(t), path.getPoint(t + 0.08), 0.28, 12))
  }
  add(mergeAll(carriers), graphite, 'lc36-hose-carriers')
  add(mergeAll(fittings), steel, 'lc36-hose-couplings')
  const supply: THREE.BufferGeometry[] = []
  for (const [i, r] of [0.36, 0.25, 0.18].entries()) {
    const z = 1.5 - i * 1.12
    supply.push(pipeGeometry(v(-39, grade + 0.14, z), v(-39, grade + 2.3, z), r),
      pipeGeometry(v(-39, grade + 2.3, z), v(-16.45, grade + 2.3, z), r),
      pipeGeometry(v(-16.45, grade + 2.3, z), v(-19.8, 60.5, z), r))
  }
  add(mergeAll(supply), steel, 'lc36-cryogenic-pipes')
  const saddles: THREE.BufferGeometry[] = []
  for (const x of [-37, -30, -23]) {
    for (const z of [-1.22, 2.1]) saddles.push(box(0.28, 1.84, 0.28, x, grade + 0.95, z))
    saddles.push(box(0.36, 0.22, 3.6, x, grade + 1.99, 0.44))
  }
  add(mergeAll(saddles), graphite, 'lc36-pipe-rack')

  const water = new THREE.Group()
  water.position.set(44, grade + 0.18, -32)
  group.add(water)
  const legs: THREE.BufferGeometry[] = []
  const column = (a: number, y: number) => v(Math.cos(a) * (7.1 - 0.017 * y), y, Math.sin(a) * (7.1 - 0.017 * y))
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3, b = (i + 1) * Math.PI / 3
    legs.push(pipeGeometry(column(a, 0), column(a, 58), 0.28, 12))
    for (const h of [0, 18, 36]) legs.push(beamGeometry(column(a, h), column(b, h + 18), 0.115),
      beamGeometry(column(b, h), column(a, h + 18), 0.115), beamGeometry(column(a, h + 18), column(b, h + 18), 0.2))
  }
  add(mergeAll(legs), sage, 'lc36-water-tower-frame', water)
  add(tankShell([[0, 53.3], [2.5, 53.65], [4.8, 54.5], [6.25, 55.9], [7.15, 57.5], [7.55, 59.2],
    [7.6, 60], [7.6, 65.2], [7.4, 66.4], [6.7, 67.4], [5.2, 68.3], [2.9, 68.9], [0, 69.1]]), sage, 'lc36-water-tower', water)
  add(pipeGeometry(v(0, 0, 0), v(0, 54, 0), 0.66, 16), sage, 'lc36-water-riser', water)
  add(new THREE.TorusGeometry(7.6, 0.09, 8, 64).rotateX(Math.PI / 2).translate(0, 60, 0),
    graphite, 'lc36-water-tank-seam', water)

  const poleHeight = 20
  const pole = new THREE.CylinderGeometry(0.82, 1.0, poleHeight, 32).translate(0, poleHeight / 2, 0)
  const spiral = Array.from({ length: 97 }, (_, i) => {
    const t = i / 96, a = t * Math.PI * 8, r = 1.04 - 0.18 * t
    return v(r * Math.cos(a), 0.3 + t * (poleHeight - 0.6), r * Math.sin(a))
  })
  const rib = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(spiral), 144, 0.19, 6, false)
  const redLens = new THREE.CylinderGeometry(0.29, 0.34, 0.47, 12)
  const lamps = mergeAll([-0.9, 0, 0.9].map(x => box(0.78, 0.65, 0.24, x, 0, 0)))
  for (const heavy of [true, false]) {
    const tower = new THREE.Group()
    tower.name = 'lc36-lightning-mast'
    tower.position.set(heavy ? -31 : 29, grade, heavy ? 17 : -17)
    group.add(tower)
    const h = heavy ? 101 : 99
    const lattice = heavy ? mergeAll([
      latticeTowerGeometry({ width: 12.8, depth: 10.6, height: 52, taper: 0.85, bayHeight: 5.8,
        columnSize: 0.59, braceSize: 0.3, platformEvery: 2 }),
      latticeTowerGeometry({ width: 10.88, depth: 9.01, height: h - 52, taper: 0.38, bayHeight: 4.9,
        columnSize: 0.44, braceSize: 0.25, platformEvery: 2 }).translate(0, 52, 0),
    ]) : latticeTowerGeometry({ width: 9, depth: 8.1, height: h, taper: 0.195, bayHeight: 8.2,
      columnSize: 0.38, braceSize: 0.19, platformEvery: 4 })
    add(lattice, steel, heavy ? 'lc36-heavy-lattice' : 'lc36-tapered-lattice', tower)
    if (heavy) {
      const annex: THREE.BufferGeometry[] = []
      // 两段递收的设备架与主塔相交，平台及折返楼梯从塔脚逐级上升。
      for (const [x, y, width, height] of [[-7.4, 0, 6.6, 32], [-5.9, 32, 4.8, 23]] as const) {
        annex.push(latticeTowerGeometry({ width, depth: 7.4, height, bayHeight: 4, columnSize: 0.34,
          braceSize: 0.19, platformEvery: 1 }).translate(x, y, 0))
        for (let j = 0; j < Math.round(height / 4); j++) {
          const bottom = y + j * 4, direction = j % 2 ? -1 : 1
          for (let k = 0; k < 12; k++) annex.push(box(1.35, 0.14, 0.46, x, bottom + (k + 1) / 3,
            direction * (-2.4 + k * 0.43)))
        }
      }
      add(mergeAll(annex), steel, 'lc36-equipment-annex', tower)
    }
    add(pole, white, 'lc36-white-mast', tower).position.y = h
    add(rib, white, 'lc36-helical-strake', tower).position.y = h
    add(redLens, beacon, 'lc36-lightning-beacon', tower).position.y = h + poleHeight + 0.24
    const y = heavy ? 63 : 67
    const shelf = add(box(6.1, 0.22, 2, 0, 0, 0), steel, 'lc36-lighting-gallery', tower)
    shelf.position.set(0, y, heavy ? -3.8 : 2.2)
    const light = add(lamps, flood, 'lc36-floodlight-head', tower)
    light.position.copy(shelf.position).y += 0.63
    light.rotation.y = Math.atan2(-tower.position.x, -tower.position.z)
    const source = light.position.clone().add(tower.position)
    addFloodlight(group, source, v(0, 35, 0), 17500, 0.76).color.setHex(0xdceeff)
  }
  return group
}

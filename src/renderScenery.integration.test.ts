import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EARTH } from './core/constants'
import { NET_GANTRY } from './core/netGeometry'
import { JIUQUAN_RTLS_PAD, MINQIN_LP } from './core/sites'
import { loadVehicleModel } from './render/vehicleLoader'
import { padStandoffDirection } from './render/cameras'
import { PlumeSystem } from './render/plume'
import { renderSetupFor } from './render/renderSetup'
import { RocketModel } from './render/rocket'
import { GROUND_PROJECTION_NAME, TrajectoryTrail } from './render/trajectory'
import { LAUNCH_PAD_CLUSTER_DIRECTION, WorldScenery } from './render/world'
import { createSimulation } from './sim/simulation'
import { defaultSimConfig } from './vehicle/falcon9'
import { missionConfig } from './vehicle/missions'

describe('发射支座与仿真初始位置', () => {
  it('Corn Ranch 的圆形着陆坪、发射台和氢氧箭体占位可独立构建', async () => {
    const config = missionConfig('NS_SUBORBITAL')
    const setup = renderSetupFor(config)
    expect(setup).toEqual({ vehicle: 'NEW_SHEPARD', site: 'CORN_RANCH' })
    const world = new WorldScenery({ ...config, ...setup })
    const rocket = await loadVehicleModel(setup.vehicle)
    try {
      const sim = createSimulation(config)
      rocket.update(sim.state, sim.derived, sim.actuator, 0)
      const capsule = rocket.setCompanionState!(sim.companion)
      expect(rocket.plumeProfile.propellant).toBe('HYDROGEN')
      expect(rocket.getEngineExhaustMounts()).toHaveLength(1)
      expect(capsule.position.distanceTo(rocket.getBasePosition())).toBeCloseTo(14.5)
      expect(world.westTexasDesert).toBe(true)
      expect(world.launchPadPosition.distanceTo(world.landingPadPositions.core)).toBeCloseTo(3205, 0)
      const pad = world.object.getObjectByName('landing-pad')!
      expect(new THREE.Box3().setFromObject(pad).getSize(new THREE.Vector3()).x).toBe(44)
      expect(Math.abs(world.launchPadPosition.y - rocket.getBasePosition().y)).toBeLessThan(0.01)
      const detached = rocket.setCompanionState!({ ...sim.companion!, phase: 'MAIN_CHUTE_DESCENT',
        enuPosition: { x: 150, y: 0, z: 250 } })
      expect(detached.position.toArray()).toEqual([150, 250, -0])
    } finally {
      rocket.dispose()
      world.dispose()
    }
  })
  it.each(['RTLS', 'ASDS'] as const)('%s 支座顶面与 t=0 箭体几何最低点之差 < 0.1 m', (recoveryMode) => {
    const config = { ...defaultSimConfig(), recoveryMode }
    const world = new WorldScenery({ recoveryMode, droneShipSite: config.droneShipSite })
    world.object.updateMatrixWorld(true)
    const mountTop = world.object.getObjectByName('launch-mount-top')
    expect(mountTop).toBeInstanceOf(THREE.Mesh)
    const mountTopY = new THREE.Box3().setFromObject(mountTop as THREE.Mesh).max.y

    // 箭体位置来自真实的仿真初始帧，独立于布景的支座定位公式。
    const sim = createSimulation(config)
    const rocket = new RocketModel()
    rocket.update(sim.state, sim.derived, sim.actuator, 0)
    rocket.object.updateMatrixWorld(true)
    const rocketLowestY = new THREE.Box3().setFromObject(rocket.object).min.y

    expect(Math.abs(mountTopY - rocketLowestY)).toBeLessThan(0.1)
    rocket.dispose()
    world.dispose()
  })

  it.each([
    ['ZQ3_DOWNRANGE', MINQIN_LP, 2],
    ['ZQ3_RTLS', JIUQUAN_RTLS_PAD, 1],
  ] as const)('%s 的戈壁地表与起降设施对齐', async (mission, target, patchCount) => {
    const config = missionConfig(mission)
    const world = new WorldScenery(config)
    const sim = createSimulation(config)
    const { x: east, y: north, z: up } = sim.derived.enuPosition

    expect(world.seaLanding).toBe(false)
    expect(world.object.getObjectByName('sea-surface')).toBeUndefined()
    expect(world.earthCenterY + EARTH.equatorialRadius).toBe(-target.elevation)
    expect(world.launchElevation).toBe(1_000)
    expect(sim.derived.altitude).toBeCloseTo(1_000, 5)
    expect(world.surfaceHeightAt(east, -north)).toBeCloseTo(up, 6)
    expect(world.surfaceHeightAt(0, 0)).toBe(0)
    expect(world.surfaceHeightAt(25, 25)).toBe(0)
    expect(Math.abs(world.surfaceHeightAt(100, 0))).toBeLessThan(0.1)

    const terrain = world.object.getObjectsByProperty('name', 'land-patch') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]
    expect(terrain).toHaveLength(patchCount)
    for (const mesh of terrain) {
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} }
      mesh.material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      expect(shader.uniforms).not.toHaveProperty('uCoastMask')
      expect(shader.uniforms).not.toHaveProperty('uOceanTime')
    }
    world.object.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(100, 30, 0), new THREE.Vector3(0, -1, 0))
    expect(ray.intersectObjects(terrain)[0]?.point.y).toBeCloseTo(world.surfaceHeightAt(100, 0), 1)

    const pad = world.object.getObjectByName('landing-pad')!
    const bounds = new THREE.Box3().setFromObject(pad)
    expect(bounds.max.y - (world.earthCenterY + EARTH.equatorialRadius)).toBeCloseTo(target.elevation, 6)
    const size = bounds.getSize(new THREE.Vector3())
    expect([size.x, size.z]).toEqual([60, 60])

    const setup = renderSetupFor(config)
    expect(setup).toEqual({ vehicle: 'zhuque3', site: 'JIUQUAN' })
    const rocket = await loadVehicleModel(setup.vehicle)
    rocket.update(sim.state, sim.derived, sim.actuator, 0)
    const mount = world.object.getObjectByName('launch-mount-top')!
    const mountTopY = new THREE.Box3().setFromObject(mount).max.y
    expect(mountTopY).toBeGreaterThan(up)
    expect(mountTopY).toBeCloseTo(new THREE.Box3().setFromObject(rocket.object, true).min.y, 4)
    const trenchBottom = world.object.getObjectByName('flame-trench')!
    expect(new THREE.Box3().setFromObject(trenchBottom).max.y).toBeLessThan(up)
    const floor = [-15, 10].map(z => new THREE.Raycaster(
      world.launchPadPosition.clone().add(new THREE.Vector3(0, 5, z)), new THREE.Vector3(0, -1, 0),
    ).intersectObject(trenchBottom)[0]?.point.y)
    expect(floor).toEqual([expect.any(Number), expect.any(Number)])
    expect(floor[0]).toBeGreaterThan(floor[1]! + 1)
    const padView = padStandoffDirection(world.launchPadPosition, new THREE.Vector3(), LAUNCH_PAD_CLUSTER_DIRECTION)
    const eye = padView.multiplyScalar(200).setY(8).add(world.launchPadPosition)
    const viewToRocket = new THREE.Ray(eye, rocket.getBodyPosition().clone().sub(eye).normalize())
    const towerBounds = new THREE.Box3().setFromObject(world.object.getObjectByName('lc96b-service-tower')!)
    expect(viewToRocket.intersectBox(towerBounds, new THREE.Vector3())?.distanceTo(eye) ?? Infinity).toBeGreaterThan(200)
    expect(towerBounds.max.y - up).toBeGreaterThanOrEqual(84)
    expect(towerBounds.max.y - up).toBeLessThanOrEqual(88)
    const towerGap = towerBounds.distanceToPoint(world.launchPadPosition.clone().setY(up + 40)) - 2.25
    expect(towerGap).toBeGreaterThanOrEqual(10)
    expect(towerGap).toBeLessThanOrEqual(13)
    const lightning = world.object.getObjectsByProperty('name', 'lc96b-lightning-mast')
    expect(lightning).toHaveLength(4)
    for (const mast of lightning) {
      const height = new THREE.Box3().setFromObject(mast).getSize(new THREE.Vector3()).y
      expect(height).toBeGreaterThanOrEqual(102)
      expect(height).toBeLessThanOrEqual(110)
    }

    const trail = new TrajectoryTrail((x, z) => world.surfaceHeightAt(x, z))
    trail.recordSample(new THREE.Vector3(east, up + 50, -north), 'LIFTOFF')
    trail.recordSample(new THREE.Vector3(0, 50, 0), 'LANDING_BURN')
    const line = trail.object.getObjectByName(GROUND_PROJECTION_NAME) as THREE.Line
    const positions = line.geometry.getAttribute('position')
    expect(positions.getY(0)).toBeCloseTo(up, 3)
    expect(positions.getY(1)).toBe(0)
    trail.dispose()
    rocket.dispose()
    world.dispose()
  })

  it('酒泉桁架摆臂从级间段和二级旁向塔侧摆开，并在重置时恢复', () => {
    const world = new WorldScenery(missionConfig('ZQ3_RTLS'))
    world.object.updateMatrixWorld(true)
    const arms = world.object.getObjectsByProperty('name', 'lc96b-service-arm')
    expect(arms).toHaveLength(2)
    const reach = (arm: THREE.Object3D) => {
      const bounds = new THREE.Box3().setFromObject(arm, true)
      const centerY = bounds.getCenter(new THREE.Vector3()).y
      return bounds.distanceToPoint(world.launchPadPosition.clone().setY(centerY))
    }
    for (const arm of arms) {
      const height = arm.position.y
      expect(height).toBeGreaterThanOrEqual(40)
      expect(height).toBeLessThanOrEqual(51)
      expect(reach(arm)).toBeGreaterThan(2.25)
      expect(reach(arm)).toBeLessThan(3.2)
    }
    world.update(0.7)
    expect(arms.every(arm => reach(arm) > 4)).toBe(true)
    world.update(2)
    expect(arms.every(arm => reach(arm) > 9)).toBe(true)
    world.update(0)
    expect(arms.every(arm => reach(arm) < 3.2)).toBe(true)
    world.dispose()
  })
})

describe('朱雀三号渲染模型', () => {
  it('具有独立的上下级、面对称边条翼、四舵四腿和九喷口', async () => {
    const sim = createSimulation(missionConfig('ZQ3_RTLS'))
    const rocket = await loadVehicleModel(renderSetupFor(missionConfig('ZQ3_RTLS')).vehicle)
    const derived = {
      ...sim.derived, localEnuFrame: undefined, targetEnuFrame: undefined,
      enuPosition: { x: 0, y: 0, z: 0 }, enuVelocity: { x: 0, y: 0, z: 0 }, pitch: Math.PI / 2, yaw: 0, roll: 0,
    }
    rocket.update(sim.state, derived, sim.actuator, 0)

    const count = (name: string) => rocket.object.getObjectsByProperty('name', name).length
    expect(count('zq3-strake')).toBe(2)
    expect(count('zq3-grid-fin')).toBe(4)
    expect(count('zq3-landing-leg')).toBe(4)
    expect(count('zq3-nozzle')).toBe(9)
    expect(rocket.getEngineExhaustMounts()).toHaveLength(9)
    expect(rocket.getRcsMounts()).toHaveLength(4)

    const boundsOf = (name: string) => new THREE.Box3().setFromObject(rocket.object.getObjectByName(name)!, true)
    expect(boundsOf('zq3-core').getSize(new THREE.Vector3()).x).toBeCloseTo(4.5, 5)
    expect(boundsOf('zq3-fairing').getSize(new THREE.Vector3()).x).toBeCloseTo(5.2, 5)
    const clearance = new THREE.Box3().setFromObject(rocket.object, true).min.y
    expect(boundsOf('zq3-first-stage').max.y - clearance).toBeCloseTo(45.5, 5)
    expect(boundsOf('zq3-upper-stage').max.y - clearance).toBeCloseTo(66.1, 5)
    const strake = boundsOf('zq3-strake')
    expect((strake.min.y - clearance) / 45.5).toBeCloseTo(0.15, 2)
    expect((strake.max.y - clearance) / 45.5).toBeLessThanOrEqual(0.42)
    const skirt = boundsOf('zq3-heat-skirt')
    expect(skirt.min.y).toBeGreaterThan(clearance + 1.2)
    const interstage = boundsOf('zq3-interstage')
    expect(boundsOf('zq3-grid-fin').getCenter(new THREE.Vector3()).y).toBeCloseTo(interstage.min.y, 0)

    const fin = rocket.object.getObjectByName('zq3-grid-fin')!
    const stowedFin = fin.getWorldQuaternion(new THREE.Quaternion())
    const stage = rocket.object.getObjectByName('zq3-upper-stage')!
    rocket.update({ ...sim.state, phase: 'SEPARATION', t: 100 }, derived, sim.actuator, 0.1)
    const separationY = stage.getWorldPosition(new THREE.Vector3()).y
    rocket.update({ ...sim.state, phase: 'LANDING_BURN', t: 101 }, derived, {
      ...sim.actuator, legDeployRatio: 1, gridfinDeployRatio: 1, gridfinActual: [0.2, -0.1, 0.1, 0],
      gimbalPitch: 0.07, gimbalYaw: -0.03,
    }, 0.1)
    expect(stage.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(separationY)
    expect(fin.getWorldQuaternion(new THREE.Quaternion()).angleTo(stowedFin)).toBeGreaterThan(Math.PI / 2)
    const legs = rocket.object.getObjectsByProperty('name', 'zq3-landing-leg')
    for (const leg of legs) expect(new THREE.Box3().setFromObject(leg, true).min.y).toBeCloseTo(0, 6)

    const exhaust = rocket.getEngineExhaustMounts()
    const upright = new THREE.Quaternion()
    const gimballed = exhaust.map((nozzle, i) => [i, nozzle.getWorldQuaternion(new THREE.Quaternion()).angleTo(upright)] as const)
      .filter(([, angle]) => angle > 0.03).map(([i]) => i)
    expect(gimballed).toHaveLength(5)
    expect(gimballed).toEqual(expect.arrayContaining([0, 1, 5]))

    rocket.update({ ...sim.state, phase: 'TOUCHDOWN', t: 102 }, { ...derived, pitch: Math.PI / 2 - 0.004 }, {
      ...sim.actuator, legDeployRatio: 1,
    }, 0.1)
    rocket.object.updateMatrixWorld(true)
    for (const foot of rocket.object.getObjectsByProperty('name', 'zq3-foot')) {
      expect(new THREE.Box3().setFromObject(foot, true).min.y).toBeCloseTo(0, 6)
    }

    rocket.reset()
    rocket.update(sim.state, derived, sim.actuator, 0)
    expect(stage.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(separationY, 6)
    expect(boundsOf('zq3-first-stage').min.y).toBeCloseTo(clearance, 6)
    rocket.dispose()
  })

  it('两级筒身使用拉丝钢 PBR，整流罩、级间段和尾裙为白色，舵和腿罩为深炭黑', async () => {
    const rocket = await loadVehicleModel('zhuque3')
    const materialOf = (name: string) => (rocket.object.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material
    for (const name of ['zq3-core', 'zq3-second-stage']) {
      const material = materialOf(name)
      expect(material.metalness).toBeGreaterThanOrEqual(0.86)
      expect(material.metalness).toBeLessThanOrEqual(0.92)
      expect(material.roughness).toBeGreaterThanOrEqual(0.24)
      expect(material.roughness).toBeLessThanOrEqual(0.36)
      expect(material.envMapIntensity).toBeGreaterThanOrEqual(1.25)
      expect(material.map?.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(material.roughnessMap?.colorSpace).toBe(THREE.NoColorSpace)
      expect(material.normalMap?.colorSpace).toBe(THREE.NoColorSpace)
    }
    for (const name of ['zq3-fairing', 'zq3-interstage', 'zq3-heat-skirt']) {
      expect(materialOf(name).color.getHex()).toBe(0xf1f3f5)
    }
    for (const name of ['zq3-grid-fin', 'zq3-leg-fairing']) {
      expect(materialOf(name).color.getHex()).toBe(0x1c2024)
    }
    rocket.dispose()
  })

  it('按任务点亮 9 / 3 / 1 台发动机并使用蓝紫尾焰', async () => {
    const config = missionConfig('ZQ3_RTLS')
    const sim = createSimulation(config)
    const rocket = await loadVehicleModel(renderSetupFor(config).vehicle)
    const plume = new PlumeSystem(rocket)
    const meshes = rocket.getEngineExhaustMounts().map(mount => mount.getObjectByName('engine-plume') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>)
    for (const [count, expected] of [[9, [0, 1, 2, 3, 4, 5, 6, 7, 8]], [3, [0, 1, 5]], [1, [0]], [0, []]] as const) {
      plume.reset()
      plume.update(sim.derived, { ...sim.actuator, throttleActual: 1, enginesFiring: count }, 0)
      expect(meshes.flatMap((mesh, i) => mesh.visible ? [i] : [])).toEqual(expected)
    }
    const blue = meshes[0]!.material.uniforms.uBodyColor!.value as THREE.Color
    expect(blue.b).toBeGreaterThan(blue.r)
    expect(blue.b).toBeGreaterThan(blue.g)
    plume.dispose()
    rocket.dispose()
  })
})

it('长征十号乙按箭底机盘的方位点亮尾焰，只有 N 型喷管可摆动', async () => {
  const config = missionConfig('CZ10B_NET_CATCH')
  const sim = createSimulation(config)
  const rocket = await loadVehicleModel(config.vehicle)
  const plume = new PlumeSystem(rocket)
  const nozzles = rocket.getEngineExhaustMounts()
  const pivots = nozzles.map(nozzle => nozzle.parent!)
  const radius = pivots[1]!.position.z
  expect(radius).toBeGreaterThan(0)
  for (const [index, pivot] of pivots.entries()) {
    const radians = (index - 1) * Math.PI / 3
    expect(pivot.position.x).toBeCloseTo(index === 0 ? 0 : radius * Math.sin(radians))
    expect(pivot.position.z).toBeCloseTo(index === 0 ? 0 : radius * Math.cos(radians))
  }
  for (const [enginesFiring, expected] of [[7, [0, 1, 2, 3, 4, 5, 6]], [2, [1, 4]], [3, [0, 2, 5]], [1, [0]]] as const) {
    const actuator = { ...sim.actuator, enginesFiring, throttleActual: 0.5, gimbalPitch: 0.05, gimbalYaw: 0.02 }
    rocket.update(sim.state, sim.derived, actuator, 0)
    plume.reset()
    plume.update(sim.derived, actuator, sim.state.t)
    expect(nozzles.flatMap((nozzle, index) => nozzle.getObjectByName('engine-plume')?.visible ? [index] : []))
      .toEqual(expected)
    expect(pivots.flatMap((pivot, index) => pivot.rotation.x !== 0 ? [index] : [])).toEqual([0, 1, 4])
  }
  plume.dispose()
  rocket.dispose()
})

it('长征十号乙初始喷口与 LC-2 台面对齐', async () => {
  const config = missionConfig('CZ10B_NET_CATCH')
  const setup = renderSetupFor(config)
  expect(setup).toEqual({ vehicle: 'CZ10B', site: 'WENCHANG' })
  const world = new WorldScenery({ ...config, site: setup.site })
  const sim = createSimulation(config)
  const rocket = await loadVehicleModel(setup.vehicle, undefined, config.variantId)
  rocket.update(sim.state, sim.derived, sim.actuator, 0, sim.netCatchMechanism)
  world.object.updateMatrixWorld(true)
  const mount = world.object.getObjectByName('launch-mount-top')!
  expect(new THREE.Box3().setFromObject(mount, true).max.y)
    .toBeCloseTo(new THREE.Box3().setFromObject(rocket.object, true).min.y, 4)
  rocket.dispose()
  world.dispose()
})

it('NG_ASDS 的六个夹持头对正尾裙，七个喷口下方直通 LC-36 双向导流槽', async () => {
  const config = missionConfig('NG_ASDS')
  const setup = renderSetupFor(config)
  expect(setup).toEqual({ vehicle: 'NEW_GLENN', site: 'CAPE_LC36' })
  const world = new WorldScenery(config)
  const site = world.object.getObjectByName('lc36-complex')!
  expect(world.object.getObjectByName('jacklyn-complex')).toBeDefined()
  const sim = createSimulation(config)
  const rocket = await loadVehicleModel(setup.vehicle)
  rocket.update(sim.state, sim.derived, sim.actuator, 0)
  world.object.updateMatrixWorld(true)
  rocket.object.updateMatrixWorld(true)
  const down = new THREE.Vector3(0, -1, 0)
  const floorAt = (x: number, z: number) => new THREE.Raycaster(
    world.launchPadPosition.clone().add(new THREE.Vector3(x, 6, z)), down,
  ).intersectObject(site)[0]!
  const skirtBottom = new THREE.Box3().setFromObject(rocket.object.getObjectByName('ng-skirt')!, true).min.y
  expect(site.getObjectsByProperty('name', 'lc36-hold-down-clamp')).toHaveLength(6)
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3
    const hit = floorAt(3.82 * Math.cos(a), 3.82 * Math.sin(a))
    expect(hit.object.name).toBe('lc36-hold-down-clamp')
    expect(Math.abs(hit.point.y - skirtBottom)).toBeLessThan(0.08)
  }
  const outlets = rocket.getEngineExhaustMounts()
  const padAndTerrain = [site, world.object.getObjectByName('land-patch')!]
  expect(outlets).toHaveLength(7)
  for (const mount of outlets) {
    const exit = mount.getWorldPosition(new THREE.Vector3())
    for (const [x, z] of [[0, 0], [0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9]]) {
      const start = exit.clone().add(new THREE.Vector3(x, 0, z))
      expect(new THREE.Raycaster(start, down).intersectObjects(padAndTerrain)[0]?.object.name).toBe('lc36-flame-channel')
    }
  }
  for (const sign of [-1, 1]) {
    const inner = floorAt(0, sign * 3)
    const outer = floorAt(0, sign * 20)
    expect(outer.object.name).toBe('lc36-flame-channel')
    expect(inner.point.y - outer.point.y).toBeGreaterThan(0.7)
  }
  const towers = site.getObjectsByProperty('name', 'lc36-lightning-mast')
  expect(towers).toHaveLength(2)
  const tip = new THREE.Box3().setFromObject(rocket.object.getObjectByName('ng-fairing')!, true).max.y
  for (const mast of towers) expect(new THREE.Box3().setFromObject(mast, true).max.y).toBeGreaterThan(tip)
  const radialBounds = (meshes: THREE.Object3D[]) => {
    let near = Infinity, far = 0
    const p = new THREE.Vector3()
    const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3()
    for (const root of meshes) root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return
      const g = object.geometry, pos = g.getAttribute('position')
      const vertex = (i: number, out: THREE.Vector3) =>
        out.fromBufferAttribute(pos, g.index ? g.index.getX(i) : i).applyMatrix4(object.matrixWorld).sub(world.launchPadPosition).setY(0)
      // 也检查三角形的边，避免一根横跨净空圆柱的长梁仅靠两个远端顶点通过。
      for (let i = 0; i < (g.index?.count ?? pos.count); i += 3) {
        vertex(i, a)
        vertex(i + 1, b)
        vertex(i + 2, p)
        far = Math.max(far, a.length(), b.length(), p.length())
        for (const [from, to] of [[a, b], [b, p], [p, a]]) {
          d.subVectors(to!, from!)
          const t = THREE.MathUtils.clamp(-from!.dot(d) / (d.lengthSq() || 1), 0, 1)
          near = Math.min(near, d.multiplyScalar(t).add(from!).length())
        }
      }
    })
    return { near, far }
  }
  const fins = rocket.object.getObjectsByProperty('name', 'ng-forward-fin')
  const yokes = site.getObjectsByProperty('name', 'lc36-strongback-yoke')
  expect(fins).toHaveLength(4)
  expect(yokes).toHaveLength(2)
  expect(site.getObjectByName('lc36-umbilical-tower')).toBeUndefined()
  const frame = site.getObjectByName('lc36-strongback')!
  const crown = new THREE.Box3().setFromObject(frame, true).max.y - world.launchPadPosition.y
  expect(crown).toBeGreaterThan(82)
  expect(crown).toBeLessThan(88)
  const hoses = site.getObjectsByProperty('name', 'lc36-purge-hose')
  expect(hoses).toHaveLength(2)
  const steelwork = [frame, ...yokes, ...hoses, site.getObjectByName('lc36-hose-carriers')!, site.getObjectByName('lc36-hose-couplings')!]
  const swept = radialBounds([...fins, ...rocket.object.getObjectsByProperty('name', 'ng-strake')])
  expect(radialBounds(steelwork).near).toBeGreaterThan(swept.far + 0.1)
  const beacon = site.getObjectByName('lc36-lightning-beacon') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const floodlights = site.getObjectsByProperty('name', 'site-floodlight') as THREE.SpotLight[]
  expect(floodlights).toHaveLength(2)
  const daytime = beacon.material.emissiveIntensity
  world.setNightMode(true)
  expect(beacon.material.emissiveIntensity).toBeGreaterThan(daytime)
  expect(floodlights.every(light => light.intensity > 0 && !light.castShadow)).toBe(true)
  world.setNightMode(false)
  expect(beacon.material.emissiveIntensity).toBe(daytime)
  expect(floodlights.every(light => light.intensity === 0)).toBe(true)
  const apron = site.getObjectByName('lc36-apron') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const disposed: string[] = []
  for (const key of ['map', 'normalMap', 'roughnessMap'] as const) {
    expect(apron.material[key]).toBeInstanceOf(THREE.Texture)
    apron.material[key]!.addEventListener('dispose', () => disposed.push(key))
  }
  rocket.dispose()
  world.dispose()
  expect(disposed.sort()).toEqual(['map', 'normalMap', 'roughnessMap'])
})

it('NG_ASDS 标称着陆后，六个脚垫的底面都贴在 Jacklyn 的钢甲板上', async () => {
  const config = { ...missionConfig('NG_ASDS'), windEnabled: false }
  const sim = createSimulation(config)
  while (!sim.stopReason && sim.state.t < 1_100) sim.step()
  expect(sim.outcome?.verdict).toBe('SUCCESS')
  const world = new WorldScenery(config)
  const rocket = await loadVehicleModel('NEW_GLENN')
  rocket.update(sim.state, sim.derived, sim.actuator, 0)
  world.object.updateMatrixWorld(true)
  rocket.object.updateMatrixWorld(true)
  const deck = world.object.getObjectByName('jacklyn-deck')!
  const feet = rocket.object.getObjectsByProperty('name', 'ng-leg-foot')
  expect(feet).toHaveLength(6)
  for (const foot of feet) {
    const center = foot.getWorldPosition(new THREE.Vector3())
    const ray = new THREE.Raycaster(center.clone().add(new THREE.Vector3(0, 2, 0)), new THREE.Vector3(0, -1, 0))
    const deckHit = ray.intersectObject(deck)[0]!
    expect(new THREE.Box3().setFromObject(foot, true).min.y).toBeCloseTo(deckHit.point.y, 6)
    expect(new THREE.Vector3(0, 1, 0).transformDirection(foot.matrixWorld).y).toBeCloseTo(1, 7)
  }
  rocket.dispose()
  world.dispose()
}, 60_000)

it.each([0, 5])('领航者在 %i m/s 风中保持栅格舵净空，四个钩头随绳网下沉', async windSpeed => {
  const config = { ...missionConfig('CZ10B_NET_CATCH'), windEnabled: windSpeed > 0, windSpeed }
  const world = new WorldScenery({ ...config, site: renderSetupFor(config).site })
  const sim = createSimulation(config)
  const rocket = await loadVehicleModel(config.vehicle)
  const fins = rocket.object.getObjectsByProperty('name', 'cz10b-grid-fin') as THREE.Mesh[]
  const hooks = rocket.object.getObjectsByProperty('name', 'cz10b-hook-contact')
  const nodes = world.object.getObjectsByProperty('name', 'net-crossing')
  const ship = nodes[0]!.parent!
  const ropes = world.object.getObjectsByProperty('name', 'net-main-rope') as THREE.Mesh[]
  const auxiliary = world.object.getObjectByName('net-auxiliary-ropes') as THREE.InstancedMesh
  auxiliary.geometry.computeBoundingBox()
  for (const fin of fins) fin.geometry.computeBoundingBox()
  const matrix = new THREE.Matrix4()
  const bounds = new THREE.Box3()
  let maxHookGap = 0
  let firstContactHeight: number | undefined
  while (sim.state.t < 900 && !sim.stopReason) {
    sim.step()
    const { state, derived, actuator } = sim
    const net = sim.netCatchMechanism!
    if (derived.altitude > 80 || (state.phase !== 'LANDING_BURN' && state.phase !== 'CATCH')) continue
    rocket.update(state, derived, actuator, 0, net)
    world.updateNetCatch(net)
    rocket.object.updateMatrixWorld(true)
    ship.updateWorldMatrix(true, true)
    const ropeBoxes = ropes.map(rope => new THREE.Box3().setFromBufferAttribute(rope.geometry.getAttribute('position') as THREE.BufferAttribute)
      .applyMatrix4(rope.matrixWorld))
    if (net.cinchRatio > 0.02) {
      for (let i = 0; i < auxiliary.count; i++) {
        auxiliary.getMatrixAt(i, matrix)
        ropeBoxes.push(auxiliary.geometry.boundingBox!.clone().applyMatrix4(matrix.premultiply(auxiliary.matrixWorld)))
      }
    }
    for (const fin of fins) {
      bounds.copy(fin.geometry.boundingBox!).applyMatrix4(fin.matrixWorld)
      expect(ropeBoxes.some(rope => rope.intersectsBox(bounds))).toBe(false)
    }
    if (net.hookEngaged) {
      firstContactHeight ??= rocket.getBasePosition().y - world.targetSurfaceY
      const nodePositions = nodes.map(node => node.getWorldPosition(new THREE.Vector3()))
      for (const hook of hooks) {
        const position = hook.getWorldPosition(new THREE.Vector3())
        maxHookGap = Math.max(maxHookGap, Math.min(...nodePositions.map(node => node.distanceTo(position))))
      }
    }
  }
  expect(sim.outcome?.verdict).toBe('CAUGHT')
  expect(firstContactHeight).toBeCloseTo(26.8, 3)
  expect(maxHookGap).toBeLessThan(NET_GANTRY.mainRopeRadius / 2)
  expect(sim.netCatchMechanism?.hookDrop).toBe(12.8)
  expect(rocket.getBasePosition().y - world.targetSurfaceY).toBeCloseTo(14, 6)
  expect(nodes[0]!.getWorldPosition(new THREE.Vector3()).y - world.targetSurfaceY).toBeCloseTo(43.2, 6)
  rocket.dispose()
  world.dispose()
}, 60_000)

import { afterEach, describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import {
  WorldScenery,
  groundEnuZ,
  launchPadWorldPosition,
  LAND_TEXTURE_FINE_FREQUENCY,
  LAND_TEXTURE_MID_FREQUENCY,
  LAND_TEXTURE_COARSE_FREQUENCY,
  SEA_RIPPLE_FREQUENCY,
  SEA_SWELL_FREQUENCY,
  DRONE_SHIP_FREEBOARD_M,
  buildEarthSurfaceTextures,
  enuToEcefMatrix,
  type WorldSceneryConfig,
} from './world'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { preciseGeodeticOffsetEnu } from './adapters'
import { CLOUD_SHADOW_GLSL, CLOUD_UNIFORMS, CloudLayer } from './clouds'
import { NOZZLE_GROUND_GAP } from './rocket'
import { coastSignedDistance, waterPolygonsInScene } from './coastline'
import { EARTH, RECOVERY_GEOMETRY, SITES } from '@/core/constants'
import type { GeodeticSite } from '@/types'

/** 测试里反复要用到的 config 快捷构造，避免每处都手写完整对象。 */
function rtlsConfig(): WorldSceneryConfig {
  return { recoveryMode: 'RTLS', droneShipSite: null }
}
function asdsConfig(droneShipSite: GeodeticSite | null = null): WorldSceneryConfig {
  return { recoveryMode: 'ASDS', droneShipSite }
}

it('Corn Ranch 沙地在排焰沟处开孔，着陆坪的碎石坡露出地表，外围灯响应昼夜切换', () => {
  const world = new WorldScenery({ ...rtlsConfig(), vehicle: 'NEW_SHEPARD' })
  world.object.updateMatrixWorld(true)
  const land = world.object.getObjectByName('land-patch') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const launch = world.object.getObjectByName('corn-ranch-launch')!
  const landing = world.object.getObjectByName('corn-ranch-landing')!
  const down = new THREE.Vector3(0, -1, 0)
  const rayAt = (x: number, z: number, center: THREE.Vector3) =>
    new THREE.Raycaster(center.clone().add(new THREE.Vector3(x, 5, z)), down)
  expect(land.material.defines?.WEST_TEXAS_DESERT).toBe(1)
  for (const x of [-1.5, 0, 1.5]) {
    for (const z of [-9.8, 9.8]) {
      const ray = rayAt(x, z, world.launchPadPosition)
      expect(ray.intersectObject(land)).toHaveLength(0)
      expect(ray.intersectObject(launch)[0]?.object.name).toBe('corn-ranch-trench-floor')
    }
  }
  for (const [x, z] of [[2.2, 4], [0, 10.1], [-2.2, -4], [0, -10.1]]) {
    expect(rayAt(x, z, world.launchPadPosition).intersectObject(land)).not.toHaveLength(0)
  }
  for (const direction of [-1, 1]) {
    for (const [r, name] of [[21.6, 'landing-pad'], [24, 'corn-ranch-gravel-shoulder'], [27, 'land-patch']] as const) {
      expect(rayAt(direction * r, 0, world.landingPadPositions.core).intersectObjects([land, landing])[0]?.object.name).toBe(name)
    }
  }
  for (const [x, z] of [[150, world.launchPadPosition.z], [0, world.launchPadPosition.z / 2], [98, 124], [-2500, 350]]) {
    const hit = rayAt(x, z, world.landingPadPositions.core).intersectObject(land)[0]!
    const naturalGround = groundEnuZ(Math.hypot(x, z), 1120, 1120)
    expect(Math.abs(hit.point.y - naturalGround)).toBeLessThan(0.025)
    expect(Math.abs(world.surfaceHeightAt(x, z) - naturalGround)).toBeLessThan(0.01)
  }
  const lights = landing.getObjectByName('corn-ranch-perimeter-beacons') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const daylight = lights.material.emissiveIntensity
  world.setNightMode(true)
  expect(lights.material.emissiveIntensity).toBeGreaterThan(daylight)
  world.setNightMode(false)
  expect(lights.material.emissiveIntensity).toBe(daylight)
  world.dispose()
})

it('Corn Ranch 圆坪在同一张顶面 DataTexture 上印出带缺刻的蓝羽毛、警示圈、方位标线与水泥分缝', () => {
  const world = new WorldScenery({ ...rtlsConfig(), vehicle: 'NEW_SHEPARD' })
  const pad = world.object.getObjectByName('landing-pad') as THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial[]>
  const map = pad.material[1].map as THREE.DataTexture
  expect(map).toBeInstanceOf(THREE.DataTexture)
  expect(map).not.toBe(pad.material[0].map)
  const { width, height, data } = map.image as { width: number; height: number; data: Uint8Array }
  const pixel = (u: number, v: number) => {
    const i = 4 * (Math.floor(v * height) * width + Math.floor(u * width))
    return [data[i], data[i + 1], data[i + 2]]
  }
  const isBlue = (u: number, v: number) => {
    const [r, g, b] = pixel(u, v)
    return b > g + 30 && g > r + 30
  }
  expect(isBlue(0.50, 0.52)).toBe(true)
  expect(isBlue(0.71, 0.59)).toBe(true)
  expect(isBlue(0.72, 0.50)).toBe(false)
  expect(isBlue(0.532, 0.561)).toBe(true)
  expect(isBlue(0.546, 0.561)).toBe(false) // 羽片上缘的缺刻
  expect(isBlue(0.563, 0.561)).toBe(true)
  for (const angle of [0, 0.31, Math.PI / 2, 2.47, 4.32]) {
    const paint = pixel(0.5 + 0.46 * Math.cos(angle), 0.5 + 0.46 * Math.sin(angle))
    expect(paint[0]).toBeGreaterThan(221)
    expect(paint[1]).toBeGreaterThan(213)
  }
  expect(pixel(0.50, 0.94)[0]).toBeGreaterThan(221) // 方位刻度伸向圆内
  expect(pixel(0.51, 0.94)[0]).toBeLessThan(210)
  expect(pixel(1 / 3, 0.71)[0]).toBeLessThan(pixel(1 / 3 + 0.012, 0.71)[0] - 25)
  expect(pixel(0.71, 1 / 3)[0]).toBeLessThan(pixel(0.71, 1 / 3 + 0.012)[0] - 25)
  world.dispose()
})

it('LC-36 场景的 Jacklyn 甲板尺寸与地表查询一致', () => {
  const world = new WorldScenery({ ...asdsConfig(), site: 'CAPE_LC36' })
  expect(world.object.getObjectByName('lc36-complex')).toBeDefined()
  const deck = new THREE.Box3().setFromObject(world.object.getObjectByName('jacklyn-deck')!)
  expect(deck.max.x - deck.min.x).toBeCloseTo(115.9)
  expect(deck.max.z - deck.min.z).toBeCloseTo(45.72)
  expect(deck.max.y).toBeCloseTo(world.touchdownGroundY)
  expect(world.surfaceHeightAt(50, 20)).toBeCloseTo(deck.max.y)
  expect(world.surfaceHeightAt(59, 0)).toBeLessThan(deck.max.y)
  const deckMesh = world.object.getObjectByName('jacklyn-deck')!
  for (const [x, z, onDeck] of [[56, 0, true], [56, 21, false], [-57, -22, false]] as const) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, deck.max.y + 2, z), new THREE.Vector3(0, -1, 0))
    expect(ray.intersectObject(deckMesh).length > 0).toBe(onDeck)
    expect(world.surfaceHeightAt(x, z) === world.touchdownGroundY).toBe(onDeck)
  }
  world.dispose()
})

it('LC-36 两座不等宽钢塔各有一根白色螺旋桅杆，水罐立在修长的多柱架上', () => {
  const world = new WorldScenery({ ...asdsConfig(), site: 'CAPE_LC36' })
  const site = world.object.getObjectByName('lc36-complex')!
  const extent = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o, true).getSize(new THREE.Vector3())
  const towers = site.getObjectsByProperty('name', 'lc36-lightning-mast')
  expect(towers).toHaveLength(2)
  for (const tower of towers) {
    expect(extent(tower).y).toBeGreaterThanOrEqual(115)
    expect(extent(tower).y).toBeLessThanOrEqual(125)
    const pole = tower.getObjectByName('lc36-white-mast')!
    expect(extent(pole).y).toBeGreaterThanOrEqual(18)
    expect(extent(pole).y).toBeLessThanOrEqual(22)
    expect(extent(tower.getObjectByName('lc36-helical-strake')!).x).toBeGreaterThan(extent(pole).x)
    expect(tower.getObjectByName('lc36-floodlight-head')!.position.y).toBeGreaterThan(50)
  }
  expect(extent(site.getObjectByName('lc36-heavy-lattice')!).x)
    .toBeGreaterThan(extent(site.getObjectByName('lc36-tapered-lattice')!).x * 1.3)
  expect(site.getObjectsByProperty('name', 'lc36-equipment-annex')).toHaveLength(1)
  const tank = site.getObjectByName('lc36-water-tower') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  expect(tank.material.color.getHex()).toBe(0x697365)
  expect(extent(site.getObjectByName('lc36-water-tower-frame')!).y).toBeGreaterThan(extent(tank).x * 3.4)
  expect(extent(site.getObjectByName('lc36-pad-abutment')!).y).toBeGreaterThan(7)
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  site.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    resources.add(o.geometry)
    for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
      resources.add(material)
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) resources.add(value)
    }
  })
  const dispose = [...resources].map(r => vi.spyOn(r, 'dispose'))
  world.dispose()
  expect(dispose.every(spy => spy.mock.calls.length === 1)).toBe(true)
})

it('Jacklyn 防焰墙隔开桥楼与靶圈，回收车停在侧舷，四角吊舱位于水线以下', () => {
  const world = new WorldScenery({ ...asdsConfig(), vehicle: 'NEW_GLENN' })
  const ship = world.object.getObjectByName('jacklyn-complex')!
  const bounds = (name: string) => new THREE.Box3().setFromObject(ship.getObjectByName('jacklyn-' + name)!)
  const shield = bounds('flame-shield')
  expect(shield.max.y - shield.min.y).toBeGreaterThan(8)
  expect(shield.min.x).toBeGreaterThan(bounds('target').max.x)
  expect(shield.max.x).toBeLessThan(bounds('bridge').min.x)
  expect(bounds('radar').max.y).toBeGreaterThan(bounds('bridge').max.y)
  expect(bounds('rov').min.z).toBeGreaterThan(bounds('target').max.z)
  expect(bounds('garage').max.x).toBeLessThan(bounds('rov').min.x)
  const pods = ship.children.filter(o => o.name === 'jacklyn-thruster')
  expect(pods).toHaveLength(4)
  const quadrants = new Set<string>()
  for (const pod of pods) {
    const box = new THREE.Box3().setFromObject(pod)
    const center = box.getCenter(new THREE.Vector3())
    quadrants.add(`${Math.sign(center.x)},${Math.sign(center.z)}`)
    expect(box.max.y).toBeLessThanOrEqual(world.touchdownGroundY - 5)
  }
  expect(quadrants.size).toBe(4)
  world.dispose()
})

it('Jacklyn 夜航切换灯具亮度，卸载场景时释放船上全部网格、材质与钢板/灼痕贴图', () => {
  const world = new WorldScenery({ ...asdsConfig(), vehicle: 'NEW_GLENN' })
  const ship = world.object.getObjectByName('jacklyn-complex')!
  const lamp = (name: string) => (ship.getObjectByName('jacklyn-' + name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material
  const lights = [lamp('deck-light'), lamp('bridge-windows')]
  const day = lights.map(m => m.emissiveIntensity)
  const spot = ship.getObjectByProperty('type', 'SpotLight') as THREE.SpotLight
  expect(spot.intensity).toBe(0)
  world.setNightMode(true)
  expect(spot.intensity).toBeGreaterThan(0)
  expect(lights.every((m, i) => m.emissiveIntensity > day[i]!)).toBe(true)
  world.setNightMode(false)
  expect(spot.intensity).toBe(0)
  expect(lights.map(m => m.emissiveIntensity)).toEqual(day)
  expect(lamp('deck').normalMap).toBeInstanceOf(THREE.Texture)
  expect(lamp('deck').roughnessMap).toBeInstanceOf(THREE.Texture)
  expect(lamp('scorch').map).toBeInstanceOf(THREE.Texture)
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  ship.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    resources.add(o.geometry)
    for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
      resources.add(material)
      for (const prop of Object.values(material)) if (prop instanceof THREE.Texture) resources.add(prop)
    }
  })
  const dispose = Array.from(resources, resource => vi.spyOn(resource, 'dispose'))
  world.dispose()
  expect(dispose.every(spy => spy.mock.calls.length === 1)).toBe(true)
})

function compileSurface(world: WorldScenery, name: string) {
  const mesh = world.object.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, THREE.IUniform> }
  mesh.material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  return { mesh, shader }
}

describe('地球地理坐标', () => {
  it.each([SITES.launchPad, SITES.starbase])('$name 的站点天顶、正东与正北映射到 ECEF', (site) => {
    const matrix = enuToEcefMatrix(site)
    const up = new THREE.Vector3(0, 1, 0).applyMatrix3(matrix)
    const east = new THREE.Vector3(1, 0, 0).applyMatrix3(matrix)
    const north = new THREE.Vector3(0, 0, -1).applyMatrix3(matrix)
    const toDeg = THREE.MathUtils.radToDeg
    expect(toDeg(Math.atan2(up.y, up.x))).toBeCloseTo(site.longitude, 10)
    expect(toDeg(Math.asin(up.z))).toBeCloseTo(site.latitude, 10)
    const towardEast = up.clone().addScaledVector(east, 1e-6).normalize()
    const towardNorth = up.clone().addScaledVector(north, 1e-6).normalize()
    expect(toDeg(Math.atan2(towardEast.y, towardEast.x))).toBeGreaterThan(site.longitude)
    expect(toDeg(Math.asin(towardNorth.z))).toBeGreaterThan(site.latitude)
    expect(east.z).toBe(0)
    expect(north.distanceTo(up.clone().cross(east))).toBeLessThan(1e-12)
    expect(matrix.determinant()).toBeCloseTo(1, 12)
  })

  it.each([
    [rtlsConfig(), SITES.landingZone],
    [asdsConfig(SITES.droneShipSolved), SITES.droneShipSolved],
    [{ ...rtlsConfig(), site: 'STARBASE' }, SITES.starbase],
  ] as const)('按场景的实际 ENU 原点对齐全球底图 %#', (config, site) => {
    const world = new WorldScenery(config)
    const { mesh, shader } = compileSurface(world, 'earth')
    const up = new THREE.Vector3(0, 1, 0).applyMatrix3(shader.uniforms.uEnuToEcef!.value as THREE.Matrix3)
    expect(THREE.MathUtils.radToDeg(Math.atan2(up.y, up.x))).toBeCloseTo(site.longitude, 10)
    expect(THREE.MathUtils.radToDeg(Math.asin(up.z))).toBeCloseTo(site.latitude, 10)
    expect(mesh.frustumCulled).toBe(false)
    expect(shader.fragmentShader).toMatch(/length\(ecefNormal\.xy\)\s*<=\s*1e-6\s*\?\s*0\.0\s*:\s*atan\(/)
    expect(shader.fragmentShader).toContain('uEnuToEcef * surfaceNormal')
    expect(shader.fragmentShader).toContain('textureGrad(uEarthWaterMap, earthUv, earthUvDx, earthUvDy)')
    expect(shader.fragmentShader).toContain('mix(0.88, 0.32, waterMask)')
    expect(shader.fragmentShader).toContain('dotEye > 0.0 && impact <= surfaceRadius')
    expect(shader.fragmentShader).toContain('max(dotEye + halfChord, 1e-4)')
    expect(shader.fragmentShader).toMatch(/float distanceKm = clamp\([\s\S]+?,\s*1e-4,\s*eyeRadius \+ surfaceRadius/)
    expect(shader.fragmentShader).toContain('log2(max(1.0 + surfaceViewPosition.z, 1.0))')
    expect(shader.fragmentShader).toContain('max(surfaceClip.w, 1e-4)')
    expect(shader.fragmentShader).toContain('earthUvDx.x -= round(earthUvDx.x)')
    expect(shader.fragmentShader).toContain('earthUvDy.x -= round(earthUvDy.x)')
    expect(shader.fragmentShader).toContain('if (!hitSurface) discard;')
    world.dispose()
  })
})

describe('groundEnuZ', () => {
  it('目标点自身（d=0，海拔与目标点相同）恒为 0——ENU 原点锚定在目标点地表', () => {
    expect(groundEnuZ(0, 3, 3)).toBeCloseTo(0, 9)
    expect(groundEnuZ(0, 0, 0)).toBeCloseTo(0, 9)
  })

  it('RTLS：发射场距着陆区 14.85 km，曲率下沉约 17.28 m [派工契约 §0 实测]', () => {
    // LC-39A 海拔 3 m，LZ-1（RTLS 目标）海拔 3 m
    const z = groundEnuZ(14_850, 3, 3)
    expect(z).toBeCloseTo(-17.28, 1)
  })

  it('ASDS：发射场距驳船 403 km，曲率下沉约 12.7 km [派工契约 §0 实测]', () => {
    // LC-39A 海拔 3 m，驳船（ASDS 目标）海拔 0 m
    const z = groundEnuZ(403_000, 3, 0)
    expect(z).toBeCloseTo(-12_727.5, -2)
  })

  it('目标点与地标海拔不同、距离为 0 时，退化为纯海拔差', () => {
    expect(groundEnuZ(0, 5, 2)).toBeCloseTo(3, 9)
  })

  it('曲率下沉随距离单调递增（幅值），保证越远地形沉得越深', () => {
    const near = groundEnuZ(1_000, 3, 3)
    const far = groundEnuZ(10_000, 3, 3)
    expect(far).toBeLessThan(near)
  })
})

describe('WorldScenery 场景几何', () => {
  // 浮点曲率计算允许的容差
  const EPSILON = 1e-3

  function findLandPatchMesh(world: WorldScenery): THREE.Mesh {
    const mesh = world.object.children.find((child) => child.name === 'land-patch')
    if (!(mesh instanceof THREE.Mesh)) throw new Error('land-patch mesh 未找到')
    return mesh
  }

  it('发射场建筑群：每个 mesh 的包围盒底面都不低于其所在位置的 groundEnuZ（不许陷入地里）', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)

    const group = world.object.getObjectByName('launch-pad-complex')
    expect(group).toBeTruthy()

    // 组内下沉基准现在锚在精确的 launchPadWorldPosition().y（见 buildLaunchPad
    // 的返工说明），每栋建筑相对**发射台中心**（不是 ENU 原点）的局部偏移才
    // 走 groundEnuZ 的曲率差分——期望值必须按这套新公式重算，不能再用旧的
    // "distance 从 ENU 原点算" 那条路径，否则厘米级差异会让这条测试本身
    // 因为公式不一致而误报。
    const padPos = launchPadWorldPosition('RTLS')
    let meshCount = 0

    group!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      meshCount += 1

      const box = new THREE.Box3().setFromObject(child)
      const worldPos = new THREE.Vector3()
      child.getWorldPosition(worldPos)
      const localDistanceM = Math.hypot(worldPos.x - padPos.x, worldPos.z - padPos.z)
      const groundY = padPos.y + groundEnuZ(localDistanceM, SITES.launchPad.elevation, SITES.launchPad.elevation)

      expect(box.min.y).toBeGreaterThanOrEqual(groundY - EPSILON)
    })

    // 防止「组是空的所以断言全部空过」——见派工契约：测试必须能在改坏后真正变红
    expect(meshCount).toBeGreaterThan(5)
  })

  it('LZ-1 附属建筑：包围盒底面不低于着陆区地面高度', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)

    const group = world.object.getObjectByName('target-site-complex')
    expect(group).toBeTruthy()

    const groundY = -SITES.landingZone.elevation
    let meshCount = 0

    group!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      meshCount += 1
      const box = new THREE.Box3().setFromObject(child)
      expect(box.min.y).toBeGreaterThanOrEqual(groundY - EPSILON)
    })

    expect(meshCount).toBeGreaterThan(3)
  })

  it('建筑群整体水平位置落在发射台附近', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)

    const group = world.object.getObjectByName('launch-pad-complex')!
    const box = new THREE.Box3().setFromObject(group)
    const center = box.getCenter(new THREE.Vector3())
    const padPos = launchPadWorldPosition('RTLS')

    const horizontalDistanceM = Math.hypot(center.x - padPos.x, center.z - padPos.z)
    // 建筑群跨度约几百米（HIF 在发射台西南约 300 m），500 m 足以确认它「就在
    // 发射台附近」而非散落到别处（比如着陆区，13.5 km 外）
    expect(horizontalDistanceM).toBeLessThan(500)
  })

  it('火焰导流道顶面明确高于发射台圆盘顶面，不共面——共面会 z-fighting（实机截图确认表现为箭体周围一片黑白交错的麻点）', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)

    const pad = world.object.getObjectByName('launch-pad-surface')
    const trench = world.object.getObjectByName('flame-trench')
    expect(pad).toBeInstanceOf(THREE.Mesh)
    expect(trench).toBeInstanceOf(THREE.Mesh)

    const padTopY = new THREE.Box3().setFromObject(pad as THREE.Mesh).max.y
    const trenchBox = new THREE.Box3().setFromObject(trench as THREE.Mesh)
    const groundY = world.launchPadPosition.y
    expect(padTopY - groundY).toBeCloseTo(0.3, 6)
    expect(trenchBox.min.y - groundY).toBeCloseTo(0.35, 6)
    expect(trenchBox.max.y - groundY).toBeCloseTo(0.65, 6)

    // 底面也不能低于圆盘顶面（否则导流道下半截又会扎进圆盘里，另一种共面/
    // 穿插），必须整段都在圆盘之上，留出可辨的间隙。
    expect(trenchBox.min.y).toBeGreaterThan(padTopY + 1e-3)
  })

  it('LC-39A 勤务塔位于 [26, 6]，两根避雷线由塔上 24 m 桅杆引至南北地锚', () => {
    const world = new WorldScenery(rtlsConfig())
    const group = world.object.getObjectByName('launch-pad-complex')!
    const pad = world.launchPadPosition
    const tower = group.getObjectByName('fixed-service-structure')!
    const mast = group.getObjectByName('lightning-mast')!
    const wires = group.getObjectByName('lightning-catenary') as THREE.LineSegments
    group.updateWorldMatrix(true, true)
    expect(tower).toBeInstanceOf(THREE.Mesh)
    expect(tower.position.x - pad.x).toBeCloseTo(26, 6)
    expect(tower.position.z - pad.z).toBeCloseTo(6, 6)

    const towerBox = new THREE.Box3().setFromObject(tower)
    const mastBox = new THREE.Box3().setFromObject(mast)
    expect(towerBox.max.y - tower.position.y).toBeCloseTo(82, 6)
    expect(mastBox.min.y).toBeCloseTo(towerBox.max.y, 6)
    expect(mastBox.max.y - mastBox.min.y).toBeCloseTo(24, 6)
    expect(wires).toBeInstanceOf(THREE.LineSegments)
    const ends = []
    const positions = wires.geometry.getAttribute('position')
    let mastConnections = 0
    for (let i = 0; i < positions.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(wires.matrixWorld)
      if (Math.abs(point.y - mastBox.max.y) < EPSILON) mastConnections++
      if (point.y - pad.y < 2) ends.push(point)
    }
    expect(mastConnections).toBe(2)
    expect(ends).toHaveLength(2)
    expect(ends.some(point => point.z < pad.z)).toBe(true)
    expect(ends.some(point => point.z > pad.z)).toBe(true)
    for (const point of ends) {
      expect(Math.max(Math.abs(point.x - pad.x), Math.abs(point.z - pad.z))).toBeGreaterThanOrEqual(69)
    }
    expect(new THREE.Box3().setFromObject(group).max.y - pad.y).toBeLessThan(110)
    world.dispose()
  })

  it('LC-39A 起竖架及顶部夹爪约高 65 m', () => {
    const world = new WorldScenery(rtlsConfig())
    for (const name of ['strongback', 'strongback-claw']) {
      const object = world.object.getObjectByName(name)!
      expect(object).toBeInstanceOf(THREE.Mesh)
      expect(new THREE.Box3().setFromObject(object).max.y - world.launchPadPosition.y).toBeCloseTo(65, 0)
    }
    world.dispose()
  })

  it('陆地色块顶点高度仍满足曲率下沉公式（几何逻辑未被材质改动破坏；圆心基准是精确 up，不是 groundEnuZ 绝对值反推——缺陷 5 修复后的口径）', () => {
    const world = new WorldScenery(rtlsConfig())
    const mesh = findLandPatchMesh(world)

    const position = mesh.geometry.getAttribute('position')
    expect(position.count).toBeGreaterThan(300) // 1 圆心 + 8 环 * 48 段

    // 圆心顶点（index 0）必须精确落在 launchPadWorldPosition 给出的 up，
    // 不能再用 groundEnuZ(到 ENU 原点的距离, …) 反推（那条路径在 ASDS 尺度
    // 会把发射台圆盘埋进地里 34.6 m，见 groundEnuZ 的函数注释与交付报告）。
    const centerY = position.getY(0)
    const expectedCenterY = launchPadWorldPosition('RTLS').y
    // position 用 Float32BufferAttribute 存储，只有约 7 位有效数字，容差放宽到
    // 厘米级（对 17 m 量级的下沉值而言足够严格）
    expect(centerY).toBeCloseTo(expectedCenterY, 2)

    // 随机取最外环上一个顶点，核对局部曲率差分仍然成立（离圆心越远，越往下沉）
    const lastIndex = position.count - 1
    const y = position.getY(lastIndex)
    expect(y).toBeLessThan(expectedCenterY)
  })

  /**
   * 缺陷 5：陆地色块顶点若仍走 groundEnuZ(到 ENU 原点的距离, …) 算绝对高度，
   * ASDS 下发射场色块圆心离原点 ~580 km，二阶近似的截断误差把整片色块抬到
   * 发射台圆盘上方 34.6 m——箭体、支座、圆盘全部被"埋"进色块里。
   *
   * 期望值**不**经由 groundEnuZ 反推（那是拿同一个公式验自己）：直接取
   * `land-patch` geometry 里离发射台中心最近的顶点，变换到世界坐标后读 y，
   * 与 `launch-pad-surface` 的 AABB 顶面比较——和坐标系无关的两个"实体测量"
   * 互相比较，不依赖任何共享公式。
   */
  function nearestLandPatchVertexWorldY(mesh: THREE.Mesh, padWorldPos: THREE.Vector3): number {
    mesh.updateMatrixWorld(true)
    const position = mesh.geometry.getAttribute('position')
    let nearestIndex = 0
    let nearestDistSq = Infinity
    const local = new THREE.Vector3()
    for (let i = 0; i < position.count; i++) {
      local.set(position.getX(i), position.getY(i), position.getZ(i))
      const world = local.clone().applyMatrix4(mesh.matrixWorld)
      const dx = world.x - padWorldPos.x
      const dz = world.z - padWorldPos.z
      const distSq = dx * dx + dz * dz
      if (distSq < nearestDistSq) {
        nearestDistSq = distSq
        nearestIndex = i
      }
    }
    const nearest = new THREE.Vector3(
      position.getX(nearestIndex),
      position.getY(nearestIndex),
      position.getZ(nearestIndex),
    ).applyMatrix4(mesh.matrixWorld)
    return nearest.y
  }

  it('发射台圆盘顶面高于其所在位置的陆地色块表面（RTLS）', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)
    const landMesh = findLandPatchMesh(world)
    const padSurface = world.object.getObjectByName('launch-pad-surface')
    expect(padSurface).toBeInstanceOf(THREE.Mesh)

    const padWorldPos = launchPadWorldPosition('RTLS')
    const landPatchY = nearestLandPatchVertexWorldY(landMesh, padWorldPos)
    const padTopY = new THREE.Box3().setFromObject(padSurface as THREE.Mesh).max.y

    expect(padTopY).toBeGreaterThan(landPatchY)
  })

  it('发射台圆盘顶面高于其所在位置的陆地色块表面（ASDS，发射场离 ENU 原点 ~580 km——这是缺陷 5 实际会炸的尺度）', () => {
    const site = SITES.droneShipSolved
    const world = new WorldScenery(asdsConfig(site))
    world.object.updateMatrixWorld(true)
    const landMesh = findLandPatchMesh(world)
    const padSurface = world.object.getObjectByName('launch-pad-surface')
    expect(padSurface).toBeInstanceOf(THREE.Mesh)

    const padWorldPos = launchPadWorldPosition('ASDS', site)
    const landPatchY = nearestLandPatchVertexWorldY(landMesh, padWorldPos)
    const padTopY = new THREE.Box3().setFromObject(padSurface as THREE.Mesh).max.y

    expect(padTopY).toBeGreaterThan(landPatchY)
  })

  it('陆地色块着色改为片元级 GLSL 注入：不再有顶点色 attribute，onBeforeCompile 真的往内置着色器里写代码', () => {
    const world = new WorldScenery(rtlsConfig())
    const mesh = findLandPatchMesh(world)
    const material = mesh.material as THREE.MeshStandardMaterial

    // 顶点色曾是这次返工要修的根因（385 个顶点插值在近距离视角下被抹平成
    // 纯色，见 buildLandPatch 注释）——它不该再存在
    expect(mesh.geometry.getAttribute('color')).toBeUndefined()
    expect(typeof material.onBeforeCompile).toBe('function')

    // 用带锚点的最小 GLSL 片段模拟 three 内置模板，验证 onBeforeCompile
    // 真的执行了字符串替换、而不是只声明了一个空函数
    const fakeShader = {
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <color_fragment>\n}',
      uniforms: {} as Record<string, { value: unknown }>,
    }
    material.onBeforeCompile(
      fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer,
    )

    // 顶点着色器：按世界坐标（不是 UV）算出的世界位置被传给片元着色器
    expect(fakeShader.vertexShader).toContain(
      'vLandWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz + uWorldOffset;',
    )

    expect(fakeShader.uniforms.uWorldOffset).toBe(WORLD_OFFSET_UNIFORM)

    // 片元着色器：diffuseColor 被替换成按世界坐标算出的颜色，而不是保留 three
    // 默认的常量 diffuse 或退回顶点色插值
    expect(fakeShader.fragmentShader).toContain(
      'diffuseColor.rgb = landPatchSurfaceColor(vLandWorldPosition.xz, patchDx, patchDy, waveFootprint);',
    )

    // 多尺度地貌噪声：三个独立频率项都要出现在片元着色器里，少一个就是退回
    // 单一尺度（回到"整块纯色"问题的根因——采样点太稀被插值/被单一低频噪声抹平）
    expect(fakeShader.fragmentShader).toContain('landFbm(worldXZ * uFineFrequency, footprint * uFineFrequency)')
    expect(fakeShader.fragmentShader).toContain('landFbm(worldXZ * uMidFrequency, footprint * uMidFrequency)')
    expect(fakeShader.fragmentShader).toContain('landFbm(worldXZ * uCoarseFrequency, footprint * uCoarseFrequency)')

    // uniform 真的被赋值了对应的频率常量，不是只在 GLSL 文本里声明了却没接线
    expect(fakeShader.uniforms.uFineFrequency?.value).toBeCloseTo(LAND_TEXTURE_FINE_FREQUENCY, 12)
    expect(fakeShader.uniforms.uMidFrequency?.value).toBeCloseTo(LAND_TEXTURE_MID_FREQUENCY, 12)
    expect(fakeShader.uniforms.uCoarseFrequency?.value).toBeCloseTo(LAND_TEXTURE_COARSE_FREQUENCY, 12)
  })

  it('多尺度地貌噪声的三个频率分别落在几十米/几百米/公里量级，且从细到粗单调递减', () => {
    const fineWavelengthM = 1 / LAND_TEXTURE_FINE_FREQUENCY
    const midWavelengthM = 1 / LAND_TEXTURE_MID_FREQUENCY
    const coarseWavelengthM = 1 / LAND_TEXTURE_COARSE_FREQUENCY

    expect(fineWavelengthM).toBeGreaterThanOrEqual(10)
    expect(fineWavelengthM).toBeLessThan(100)

    expect(midWavelengthM).toBeGreaterThanOrEqual(100)
    expect(midWavelengthM).toBeLessThan(1_000)

    expect(coarseWavelengthM).toBeGreaterThanOrEqual(1_000)
    expect(coarseWavelengthM).toBeLessThan(100_000)

    expect(LAND_TEXTURE_FINE_FREQUENCY).toBeGreaterThan(LAND_TEXTURE_MID_FREQUENCY)
    expect(LAND_TEXTURE_MID_FREQUENCY).toBeGreaterThan(LAND_TEXTURE_COARSE_FREQUENCY)
  })

  it('陆地和驳船海面与地球共用昼夜空气透视，透明外缘不写入深度', () => {
    const world = new WorldScenery(asdsConfig())
    const earth = compileSurface(world, 'earth')
    expect(earth.mesh.material.fog).toBe(false)
    const clouds = new CloudLayer()
    clouds.updateForCamera(new THREE.Vector3(0, 200_000, 0), world.earthCenterY)
    for (const name of ['land-patch', 'sea-surface']) {
      const { mesh, shader } = compileSurface(world, name)
      expect(mesh.material).toMatchObject({ fog: false, transparent: true, depthWrite: true })
      expect(mesh.material.depthFunc).toBe(name === 'land-patch' ? THREE.AlwaysDepth : THREE.LessEqualDepth)
      expect(mesh.receiveShadow).toBe(true)
      expect(mesh.renderOrder).toBeGreaterThan(earth.mesh.renderOrder)
      expect(mesh.renderOrder).toBeLessThan(clouds.object.children[0]!.renderOrder)
      expect(shader.uniforms.uLandNoise).toBe(earth.shader.uniforms.uLandNoise)
      expect(shader.uniforms.uLandNoise?.value).toMatchObject({
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter, format: THREE.RGFormat,
      })
      expect(shader.uniforms.uEarthNight).toBe(earth.shader.uniforms.uEarthNight)
      expect(shader.uniforms.uEarthCenterY?.value).toBe(world.earthCenterY)
      expect(shader.fragmentShader).toContain('1.0 - smoothstep(0.60, 0.98, radiusFraction)')
      expect(shader.fragmentShader).toMatch(/1\.0 - smoothstep\([^,]+, [^,]+, patchDistanceM\)/)
      expect(shader.fragmentShader).toContain('diffuseColor.a *=')
      expect(shader.fragmentShader).toContain('if (diffuseColor.a <= 0.0) discard;')
      expect(shader.fragmentShader).toContain('outgoingLight = surfaceAerialPerspective(')
      expect(shader.fragmentShader).toContain('scatterAtmosphere(eye * (radius / eyeRadius)')
    }
    world.setNightMode(true)
    expect(earth.shader.uniforms.uEarthNight?.value).toBe(1)
    clouds.dispose()
    world.dispose()
  })

  it('dispose() 后不残留未释放的 disposables（仅回归性冒烟，不重复验证 three.js 内部行为）', () => {
    const world = new WorldScenery(asdsConfig())
    expect(() => world.dispose()).not.toThrow()
  })

  // ============================================================
  // 布景随配置重建：ASDS 驳船站点必须来自 config.droneShipSite，不能永远
  // 读常量 SITES.droneShip（两者相差约 178 km，是这次要修的核心缺陷）
  // ============================================================

  it('传入自定义 droneShipSite 时，launchPadWorldPosition 的水平距离随之改变', () => {
    // siteFar 经度 -80.5，非常接近发射场经度 -80.604333——发射场几乎就在
    // ENU 原点正上方；siteNear 经度 -75.5，与发射场经度差约 5.1°，水平距离
    // 应明显更远。只要实现真的读了传入的站点而不是常量，这个差值必然可辨。
    const siteNear: GeodeticSite = { name: 'near', latitude: 28.36, longitude: -75.5, elevation: 0 }
    const siteFar: GeodeticSite = { name: 'far', latitude: 28.36, longitude: -80.5, elevation: 0 }
    const posNear = launchPadWorldPosition('ASDS', siteNear)
    const posFar = launchPadWorldPosition('ASDS', siteFar)
    const distNear = Math.hypot(posNear.x, posNear.z)
    const distFar = Math.hypot(posFar.x, posFar.z)
    expect(distNear).toBeGreaterThan(distFar + 300_000)
  })

  it('droneShipSite 为 null 时回退到 SITES.droneShip（与 sim/simulation.ts::pickTargetSite 同一回退语义，不能各写一套）', () => {
    const posNull = launchPadWorldPosition('ASDS', null)
    const posExplicit = launchPadWorldPosition('ASDS', SITES.droneShip)
    expect(posNull.x).toBeCloseTo(posExplicit.x, 6)
    expect(posNull.y).toBeCloseTo(posExplicit.y, 6)
    expect(posNull.z).toBeCloseTo(posExplicit.z, 6)
  })

  // ============================================================
  // ASDS 驳船布景：海面 + 甲板细化（用户反馈"没有贴图"的对应修复）
  // ============================================================

  it('ASDS 模式下场景里存在驳船甲板与海面（按 name 定位）', () => {
    const world = new WorldScenery(asdsConfig())
    const deck = world.object.getObjectByName('drone-ship-deck')
    const sea = world.object.getObjectByName('sea-surface')
    expect(deck).toBeInstanceOf(THREE.Mesh)
    expect(sea).toBeInstanceOf(THREE.Mesh)
  })

  it('海面着色改为片元级 GLSL 注入：onBeforeCompile 真的往内置着色器里写代码，叠加涟漪/涌浪两个尺度的噪声（不是纯色平面）', () => {
    const world = new WorldScenery(asdsConfig())
    const seaMesh = world.object.getObjectByName('sea-surface') as THREE.Mesh
    const material = seaMesh.material as THREE.MeshStandardMaterial
    expect(typeof material.onBeforeCompile).toBe('function')

    const fakeShader = {
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <color_fragment>\n}',
      uniforms: {} as Record<string, { value: unknown }>,
    }
    material.onBeforeCompile(
      fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer,
    )

    expect(fakeShader.uniforms.uWorldOffset).toBe(WORLD_OFFSET_UNIFORM)
    expect(fakeShader.vertexShader).toContain('vSeaWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz + uWorldOffset;')
    expect(fakeShader.fragmentShader).toContain(
      'diffuseColor.rgb = seaPatchSurfaceColor(vSeaWorldPosition.xz, waveFootprint);',
    )
    expect(fakeShader.fragmentShader).toContain('landFbm(colorXZ * uSeaSwellFrequency, footprint * uSeaSwellFrequency)')
    expect(fakeShader.fragmentShader).toContain('landFbm(colorXZ * uSeaRippleFrequency, footprint * uSeaRippleFrequency)')
    expect(fakeShader.uniforms.uSeaRippleFrequency?.value).toBeCloseTo(SEA_RIPPLE_FREQUENCY, 12)
    expect(fakeShader.uniforms.uSeaSwellFrequency?.value).toBeCloseTo(SEA_SWELL_FREQUENCY, 12)
  })

  it('沿岸水面和驳船海面压缩直射高光，干地沿用原有高光', () => {
    const world = new WorldScenery(asdsConfig())
    for (const name of ['land-patch', 'sea-surface']) {
      const mesh = world.object.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} }
      mesh.material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      const specularKnee = shader.fragmentShader.match(/#include <lights_fragment_end>\s+reflectedLight\.directSpecular = ([^;]+);/)?.[1] ?? ''
      expect(specularKnee).toContain('reflectedLight.directSpecular / (1.0 + reflectedLight.directSpecular / 0.65)')
      if (name === 'land-patch') expect(specularKnee).toContain(', reflectedLight.directSpecular, landPatchLandness)')
    }
    world.dispose()
  })

  it('镜头净空参考 ASDS 发射场、驳船甲板及周围海面的实际高度', () => {
    const shipElevation = 2
    const shipSite = { ...SITES.droneShip, elevation: shipElevation }
    const world = new WorldScenery(asdsConfig(shipSite))
    const pad = launchPadWorldPosition('ASDS', shipSite)
    expect(world.surfaceHeightAt(pad.x, pad.z)).toBeCloseTo(pad.y, 5)
    const outward = 1 + 1_250 / Math.hypot(pad.x, pad.z)
    expect(world.surfaceHeightAt(pad.x * outward, pad.z * outward)).toBeCloseTo(pad.y + groundEnuZ(1_250, 0, 0), 5)
    expect(world.surfaceHeightAt(0, 0)).toBe(-shipElevation)
    expect(world.surfaceHeightAt(100, 0)).toBeCloseTo(-shipElevation - DRONE_SHIP_FREEBOARD_M + groundEnuZ(100, 0, 0), 5)
    expect(world.surfaceHeightAt(20_000, 0)).toBeCloseTo(-shipElevation - DRONE_SHIP_FREEBOARD_M + groundEnuZ(20_000, 0, 0), 5)
    world.dispose()
  })

  // ============================================================
  // 驳船甲板顶面必须钉死在触地平面（返工：早前实现甲板顶面在 groundY+4，
  // 箭体脚底在 groundY，箭体落下来整个发动机段陷进甲板 4 m，见交付报告）。
  // ============================================================

  it('甲板顶面 y 等于触地平面 y（不是拍脑袋抬高的一个数）', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const deck = world.object.getObjectByName('drone-ship-deck')
    expect(deck).toBeInstanceOf(THREE.Mesh)

    const box = new THREE.Box3().setFromObject(deck as THREE.Mesh)
    // 触地平面高度：altitude=0 对应 enuZ=−站点海拔（见 buildTargetSite 注释，
    // 与 groundEnuZ(0,e,e) 无关，这里直接按该注释里记录的公式算，不经由
    // world.ts 的任何私有函数）
    const touchdownY = -SITES.droneShip.elevation
    expect(box.max.y).toBeCloseTo(touchdownY, 3)
  })

  it('ASDS 驳船甲板附属几何（标线、围堰、掩体）不低于甲板顶面', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const group = world.object.getObjectByName('target-site-complex')
    expect(group).toBeTruthy()

    const deckTopY = -SITES.droneShip.elevation
    const belowDeckTopNames = new Set(['drone-ship-deck', 'drone-ship-hull-draft', 'drone-ship-thruster', 'drone-ship-hull-shell'])
    let meshCount = 0
    group!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      if (belowDeckTopNames.has(child.name)) return
      meshCount += 1
      const box = new THREE.Box3().setFromObject(child)
      expect(box.min.y).toBeGreaterThanOrEqual(deckTopY - EPSILON)
    })

    expect(meshCount).toBeGreaterThan(10)
  })

  it('甲板附属物紧贴顶面，包围盒容差覆盖防 z-fighting 的标线抬升', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const group = world.object.getObjectByName('target-site-complex')
    expect(group).toBeTruthy()

    const deckTopY = -SITES.droneShip.elevation
    const belowDeckTopNames = new Set(['drone-ship-deck', 'drone-ship-hull-draft', 'drone-ship-thruster', 'drone-ship-hull-shell'])
    // 标线与烧灼贴花微抬离甲板面，其余设备的支座贴住甲板。
    const FLOAT_TOLERANCE_M = 0.1
    let meshCount = 0
    group!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      if (belowDeckTopNames.has(child.name)) return
      meshCount += 1
      const box = new THREE.Box3().setFromObject(child)
      expect(box.min.y).toBeGreaterThanOrEqual(deckTopY - EPSILON)
      expect(box.min.y).toBeLessThanOrEqual(deckTopY + FLOAT_TOLERANCE_M)
    })
    expect(meshCount).toBeGreaterThan(10)
  })

  it('驳船舷侧吃水刻意探入水面以下（避免看起来贴在水面上的纸片），紧接在甲板底面之下，吃水深度符合设计值，不是穿模', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const hull = world.object.getObjectByName('drone-ship-hull-draft')
    expect(hull).toBeInstanceOf(THREE.Mesh)

    const box = new THREE.Box3().setFromObject(hull as THREE.Mesh)
    const deckTopY = -SITES.droneShip.elevation
    const deckBottomY = deckTopY - DRONE_SHIP_FREEBOARD_M
    // 顶面紧贴甲板底面（deckBottomY，不是甲板顶面/触地平面），底面在其下方
    // 6 m（见 buildTargetSite 里的 hullDraftM），不多不少
    expect(box.max.y).toBeCloseTo(deckBottomY, 1)
    expect(box.min.y).toBeCloseTo(deckBottomY - 6, 1)
  })

  it('艏艉斜坡船壳（刻意占据甲板以下空间的例外）整体不高于甲板顶面、不深于船底——例外名单不能变成随便放东西的口袋', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const shell = world.object.getObjectByName('drone-ship-hull-shell')
    expect(shell).toBeInstanceOf(THREE.Mesh)
    const box = new THREE.Box3().setFromObject(shell as THREE.Mesh)
    const deckTopY = -SITES.droneShip.elevation
    const hullBottomY = deckTopY - DRONE_SHIP_FREEBOARD_M - 6
    expect(box.max.y).toBeLessThanOrEqual(deckTopY + 1e-6)
    expect(box.min.y).toBeGreaterThanOrEqual(hullBottomY - 1e-6)
  })

  it('ASDS 甲板中央宽 50 m、双端倒角收至 30 m，水线贴合窄船体', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const deck = world.object.getObjectByName('drone-ship-deck')!
    const draft = world.object.getObjectByName('drone-ship-hull-draft')!
    const bounds = new THREE.Box3()
    const size = new THREE.Vector3()
    bounds.setFromObject(deck, true).getSize(size)
    expect(size.toArray()).toEqual([RECOVERY_GEOMETRY.deckLengthM, DRONE_SHIP_FREEBOARD_M, RECOVERY_GEOMETRY.deckWidthM])
    expect(bounds.max.y).toBe(world.touchdownGroundY)
    bounds.setFromObject(draft, true).getSize(size)
    expect(size.toArray()).toEqual([RECOVERY_GEOMETRY.deckLengthM - 2, 6, 30])
    const { shader } = compileSurface(world, 'sea-surface')
    expect(shader.uniforms.uShipFoamHalfExtent!.value.toArray()).toEqual([45, 16])

    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
    for (const side of [-1, 1]) {
      ray.ray.origin.set(28, 10, side * 24)
      expect(ray.intersectObject(deck)).not.toHaveLength(0)
      ray.ray.origin.set(43, 10, side * 24)
      expect(ray.intersectObject(deck)).toHaveLength(0)
      ray.ray.origin.set(-44.5, 10, side * 14.9)
      expect(ray.intersectObject(deck)[0]?.point.y).toBeCloseTo(world.touchdownGroundY, 5)
    }
    world.dispose()
  })

  it('ASDS 双端设施贴住甲板，四座动力塔与水下推进舱对齐', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const group = world.object.getObjectByName('target-site-complex')!
    for (const suffix of ['coaming', 'border', 'markings', 'scorch', 'blast-wall-aft', 'blast-wall-fwd', 'garage', 'robot']) {
      expect(group.getObjectByName(`drone-ship-${suffix}`)).toBeInstanceOf(THREE.Mesh)
    }
    for (const suffix of ['hazard-stripes', 'railing', 'crane']) {
      expect(group.getObjectByName(`drone-ship-${suffix}`)).toBeUndefined()
    }
    const towers = group.getObjectByName('drone-ship-thruster-decks')!
    const pods = group.getObjectByName('drone-ship-thruster')!
    expect(towers).toBeInstanceOf(THREE.Mesh)
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        ray.ray.origin.set(sx * 37.5, 10, sz * 12.5)
        expect(ray.intersectObject(towers)[0]?.point.y).toBeGreaterThan(world.touchdownGroundY + 1.5)
        expect(ray.intersectObject(pods)[0]?.point.y).toBeLessThan(world.touchdownGroundY - DRONE_SHIP_FREEBOARD_M)
      }
    }
    world.dispose()
  })

  it('海面色块圆心低于甲板顶面，差值等于设计的干舷高度 DRONE_SHIP_FREEBOARD_M——这是把 E56 类不自洽从"箭体-甲板"这个主体推给海面这个装饰量的实现', () => {
    const world = new WorldScenery(asdsConfig())
    world.object.updateMatrixWorld(true)
    const sea = world.object.getObjectByName('sea-surface')
    expect(sea).toBeInstanceOf(THREE.Mesh)

    // 海面网格圆心（曲率下沉最少的顶点）就是包围盒的最高点
    const seaBox = new THREE.Box3().setFromObject(sea as THREE.Mesh)
    const deckTopY = -SITES.droneShip.elevation
    expect(deckTopY - seaBox.max.y).toBeCloseTo(DRONE_SHIP_FREEBOARD_M, 2)
  })

  // ============================================================
  // 发射台支座（launch mount）：托住箭体收起态最低几何，两种回收模式都要画
  // ============================================================

  it('支座顶面高度 = 触地平面高度 + NOZZLE_GROUND_GAP（对齐箭体收起态最低几何，不是拍脑袋的视觉近似）', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)
    const top = world.object.getObjectByName('launch-mount-top')
    expect(top).toBeInstanceOf(THREE.Mesh)

    const box = new THREE.Box3().setFromObject(top as THREE.Mesh)
    const expectedTopY = launchPadWorldPosition('RTLS').y + NOZZLE_GROUND_GAP
    // 环形几何本身没有厚度，min/max.y 应几乎重合且等于设计高度
    expect(box.min.y).toBeCloseTo(expectedTopY, 2)
    expect(box.max.y).toBeCloseTo(expectedTopY, 2)
  })

  it('ASDS 模式下发射台也有支座——发射场仍是 LC-39A（只是离 ENU 原点 700 km），不能只在 RTLS 分支画', () => {
    const site = SITES.droneShipSolved
    const world = new WorldScenery(asdsConfig(site))
    world.object.updateMatrixWorld(true)
    const top = world.object.getObjectByName('launch-mount-top')
    expect(top).toBeInstanceOf(THREE.Mesh)

    const box = new THREE.Box3().setFromObject(top as THREE.Mesh)
    const expectedTopY = launchPadWorldPosition('ASDS', site).y + NOZZLE_GROUND_GAP
    expect(box.min.y).toBeCloseTo(expectedTopY, 1)
  })

  it('支座（四条支腿 + 顶面环 + 脐带塔 + 摆臂）没有任何顶点低于其所在地面', () => {
    const world = new WorldScenery(rtlsConfig())
    world.object.updateMatrixWorld(true)
    const mountGroup = world.object.getObjectByName('launch-mount')
    expect(mountGroup).toBeTruthy()

    // 同上一条建筑群测试：基准是精确的 launchPadWorldPosition().y，局部曲率
    // 差分按到发射台中心（不是 ENU 原点）的距离算。
    const padPos = launchPadWorldPosition('RTLS')
    let meshCount = 0
    mountGroup!.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      meshCount += 1
      const box = new THREE.Box3().setFromObject(child)
      const worldPos = new THREE.Vector3()
      child.getWorldPosition(worldPos)
      const localDistanceM = Math.hypot(worldPos.x - padPos.x, worldPos.z - padPos.z)
      const groundY = padPos.y + groundEnuZ(localDistanceM, SITES.launchPad.elevation, SITES.launchPad.elevation)
      expect(box.min.y).toBeGreaterThanOrEqual(groundY - EPSILON)
    })

    // 4 条支腿 + 1 顶面环 + 1 脐带塔 + 1 摆臂 = 7
    expect(meshCount).toBeGreaterThan(3)
  })

})

/**
 * 回归：地球贴图的字节必须是 sRGB 编码值，不能是 THREE.Color 的线性分量。
 *
 * three r152 起 ColorManagement 默认开启，`new THREE.Color(hex)` 把十六进制按
 * sRGB 解释后转成**线性**存进 .r/.g/.b。若直接 `color.r * 255` 写字节、又把
 * 贴图标成 SRGBColorSpace，同一段数据会被线性化两次，albedo 暗约 11 倍——
 * 实机表现是整个地球黑掉（采样 #000105），贴图算得再准也看不见。
 *
 * 这条断言盯的是「字节值域」而不是某个具体像素：像素落在海还是陆由噪声决定，
 * 正确转换后，冰盖像素的分量峰值接近冰盖基色的 sRGB 分量。
 */
describe('地球贴图采样', () => {
  it('颜色和水域掩码贴图都在掠射角使用各向异性三线性过滤', () => {
    const { colorMap, waterMap } = buildEarthSurfaceTextures()
    for (const map of [colorMap, waterMap]) {
      expect(map.image.width).toBe(1024)
      expect(map.image.height).toBe(512)
      expect(map.magFilter).toBe(THREE.LinearFilter)
      expect(map.minFilter).toBe(THREE.LinearMipmapLinearFilter)
      expect(map.generateMipmaps).toBe(true)
      expect(map.anisotropy).toBe(8)
      expect(map.wrapS).toBe(THREE.RepeatWrapping)
      expect(map.wrapT).toBe(THREE.ClampToEdgeWrapping)
      map.dispose()
    }
    expect(colorMap.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(waterMap.colorSpace).toBe(THREE.NoColorSpace)
  })

  it('布景之间复用像素，释放第一组贴图后仍能构造独立的贴图', () => {
    const first = buildEarthSurfaceTextures()
    first.colorMap.dispose()
    first.waterMap.dispose()
    const second = buildEarthSurfaceTextures()
    for (const key of ['colorMap', 'waterMap'] as const) {
      expect(second[key] === first[key]).toBe(false)
      expect(second[key].source === first[key].source).toBe(false)
      expect(second[key].image.data === first[key].image.data).toBe(true)
      second[key].dispose()
    }
  })

  it('颜色和水域掩码在经度接缝处的变化与相邻列同量级', () => {
    const { colorMap, waterMap } = buildEarthSurfaceTextures()
    for (const map of [colorMap, waterMap]) {
      const { width, height } = map.image
      const data = map.image.data as Uint8Array
      const diff = (a: number, b: number): number => {
        let sum = 0
        for (let row = 0; row < height; row++) {
          for (let c = 0; c < 3; c++) sum += Math.abs(data[(row * width + a) * 4 + c]! - data[(row * width + b) * 4 + c]!)
        }
        return sum / height
      }
      const seam = diff(width - 1, 0)
      const typical = (diff(0, 1) + diff(width / 2, width / 2 + 1)) / 2
      expect(seam).toBeLessThan(typical * 3 + 1)
      map.dispose()
    }
  })

  it('程序贴图的南极在首行，北半球卡纳维拉尔角和博卡奇卡都是西陆东海', () => {
    const { colorMap, waterMap } = buildEarthSurfaceTextures()
    expect(colorMap.flipY).toBe(false)
    expect(waterMap.flipY).toBe(false)
    const { width, height, data } = waterMap.image
    const waterAt = (lat: number, lon: number) =>
      data![(Math.floor((lat + 90) / 180 * height) * width + Math.floor((lon + 180) / 360 * width)) * 4]
    expect(waterAt(28.6, -81.1)).toBeLessThan(40)
    expect(waterAt(28.6, -80.1)).toBeGreaterThan(215)
    expect(waterAt(26, -97.7)).toBeLessThan(40)
    expect(waterAt(26, -96.7)).toBeGreaterThan(215)
    colorMap.dispose()
    waterMap.dispose()
  })

  it('南海回收海域的首帧兜底使用蓝色并标记为水域', () => {
    const { colorMap, waterMap } = buildEarthSurfaceTextures()
    const { width, height } = colorMap.image
    for (const [latitude, longitude] of [[16.69, 113.69], [15.5, 114.5]]) {
      const i = (Math.floor((latitude! + 90) / 180 * height) * width + Math.floor((longitude! + 180) / 360 * width)) * 4
      const [r, g, b] = colorMap.image.data!.slice(i, i + 3)
      expect(b).toBeGreaterThan(Math.max(r!, g!))
      expect(waterMap.image.data![i]).toBeGreaterThan(240)
    }
    colorMap.dispose()
    waterMap.dispose()
  })
})

describe('浏览器全球贴图的资源生命周期', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function holdImageLoads() {
    vi.stubGlobal('window', {})
    vi.stubGlobal('Image', class {})
    const pending = new Map<string, { texture: THREE.Texture; complete: () => void }>()
    vi.spyOn(THREE.TextureLoader.prototype, 'load').mockImplementation((url, onLoad) => {
      const texture = new THREE.Texture<HTMLImageElement>()
      pending.set(url, { texture, complete: () => onLoad?.(texture) })
      return texture
    })
    return pending
  }

  it.each([
    ['卡纳维拉尔角', rtlsConfig()],
    ['文昌', { vehicle: 'CZ10B', site: 'WENCHANG', recoveryMode: 'NET_CATCH', droneShipSite: null }],
  ] as const)('%s 以同步贴图首帧渲染，独立切换并释放颜色图和水域掩码', (_site, config) => {
    const pending = holdImageLoads()
    const world = new WorldScenery(config)
    const { mesh, shader } = compileSurface(world, 'earth')
    const fallbackColor = mesh.material.map!
    const fallbackWater = shader.uniforms.uEarthWaterMap!.value as THREE.Texture
    expect(fallbackColor).toBeInstanceOf(THREE.DataTexture)
    expect(fallbackWater).toBeInstanceOf(THREE.DataTexture)
    const releaseColor = vi.spyOn(fallbackColor, 'dispose')
    const releaseWater = vi.spyOn(fallbackWater, 'dispose')
    const releaseMaterial = vi.spyOn(mesh.material, 'dispose')
    const releaseGeometry = vi.spyOn(mesh.geometry, 'dispose')
    const color = pending.get(`${import.meta.env.BASE_URL}textures/earth-bluemarble.jpg`)!
    const water = pending.get(`${import.meta.env.BASE_URL}textures/earth-water.jpg`)!
    water.complete()
    expect(releaseWater).toHaveBeenCalledOnce()
    expect(mesh.material.map).toBe(fallbackColor)
    expect(shader.uniforms.uEarthWaterMap!.value).toBe(water.texture)
    expect(shader.uniforms.uEarthSatellite!.value).toBe(0)
    color.complete()
    expect(releaseColor).toHaveBeenCalledOnce()
    expect(mesh.material.map).toBe(color.texture)
    expect(shader.uniforms.uEarthSatellite!.value).toBe(1)
    for (const [texture, colorSpace] of [[color.texture, THREE.SRGBColorSpace], [water.texture, THREE.NoColorSpace]] as const) {
      expect(texture).toMatchObject({ colorSpace, flipY: true, wrapS: THREE.RepeatWrapping,
        wrapT: THREE.ClampToEdgeWrapping, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 8 })
    }
    const releases = [color.texture, water.texture].map((texture) => vi.spyOn(texture, 'dispose'))
    world.dispose()
    world.dispose()
    for (const release of [...releases, releaseColor, releaseWater, releaseMaterial, releaseGeometry]) {
      expect(release).toHaveBeenCalledOnce()
    }
  })

  it('场景销毁后才完成下载的贴图立即释放，材质不再被更新', () => {
    const pending = holdImageLoads()
    const world = new WorldScenery(rtlsConfig())
    const { mesh, shader } = compileSurface(world, 'earth')
    const firstColor = mesh.material.map
    const firstWater = shader.uniforms.uEarthWaterMap!.value
    world.dispose()
    expect(pending.size).toBe(2)
    for (const { texture, complete } of pending.values()) {
      const release = vi.spyOn(texture, 'dispose')
      complete()
      expect(release).toHaveBeenCalledOnce()
    }
    expect(mesh.material.map).toBe(firstColor)
    expect(shader.uniforms.uEarthWaterMap!.value).toBe(firstWater)
  })
})

describe('地球贴图的色彩空间编码', () => {
  it('贴图字节是 sRGB 值，不是被二次线性化的暗值', () => {
    const { colorMap, waterMap } = buildEarthSurfaceTextures()
    const data = colorMap.image.data as Uint8Array

    let maxR = 0
    let maxG = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > maxR) maxR = data[i]
      if (data[i + 1] > maxG) maxG = data[i + 1]
    }

    // 冰盖接近 sRGB (214,229,237)，线性值直接写入时红绿通道只剩约 (171,200)。
    expect(maxR).toBeGreaterThan(190)
    expect(maxG).toBeGreaterThan(212)
    colorMap.dispose()
    waterMap.dispose()
  })
})

describe('地球地平线与云壳', () => {
  it('编译前后切换夜间模式都会同步地球空气透视', () => {
    const world = new WorldScenery(rtlsConfig())
    const earth = world.object.getObjectByName('earth') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, THREE.IUniform> }
    world.setNightMode(true)
    earth.material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.uEarthNight!.value).toBe(1)
    world.setNightMode(false)
    expect(shader.uniforms.uEarthNight!.value).toBe(0)
    world.dispose()
  })

  it('从 50 m 到 250 km 沿不同方位掠射时，地球网格覆盖解析地平线内侧', () => {
    const world = new WorldScenery(rtlsConfig())
    const earth = world.object.getObjectByName('earth')!
    world.object.updateMatrixWorld(true)
    const radius = EARTH.equatorialRadius
    const up = new THREE.Vector3()
    const east = new THREE.Vector3()
    const raycaster = new THREE.Raycaster()

    for (const [altitude, offset] of [
      [50, 0], [1_000, 0], [15_000, 0], [188_000, 0.06], [240_000, 0.2], [250_000, 0.38],
    ] as const) {
      up.set(Math.sin(offset), Math.cos(offset), 0)
      east.set(Math.cos(offset), -Math.sin(offset), 0)
      // 背景球下沉 20 m，射线瞄准其轮廓内侧 1 m。
      const viewAngle = Math.acos((radius - 21) / (radius + altitude))
      raycaster.ray.origin.copy(up).multiplyScalar(radius + altitude).y += world.earthCenterY
      for (let i = 0; i < 12; i++) {
        const azimuth = i * Math.PI / 6 + 0.077
        const direction = raycaster.ray.direction.copy(east).multiplyScalar(Math.cos(azimuth))
        direction.z = Math.sin(azimuth)
        direction.multiplyScalar(Math.cos(viewAngle)).addScaledVector(up, -Math.sin(viewAngle))
        const [hit] = raycaster.intersectObject(earth)
        expect(hit?.face?.normal.dot(direction), `${altitude} m，方位 ${azimuth}`).toBeGreaterThan(0)
      }
    }
    world.dispose()
  })

  it('仅在当前视口的完整地块内启用地球遮挡，隐藏地块时立即恢复底图', () => {
    const world = new WorldScenery({ ...rtlsConfig(), site: 'STARBASE' })
    const { mesh, shader } = compileSurface(world, 'earth')
    const patch = world.object.getObjectByName('land-patch')!
    const camera = new THREE.PerspectiveCamera(50, 1, 0.4)
    camera.position.copy(world.launchPadPosition).y += 100
    const update = () => {
      camera.updateMatrixWorld()
      mesh.onBeforeRender({} as THREE.WebGLRenderer, new THREE.Scene(), camera, mesh.geometry, mesh.material, new THREE.Group())
      return shader.uniforms.uCoreCameraNear!.value
    }
    expect(update()).toBe(camera.near)
    const bounds = shader.uniforms.uOpaqueCore!.value as THREE.Vector4
    expect(bounds.z).toBeLessThan(world.launchPadPosition.y)
    expect(bounds.w).toBeGreaterThan(world.launchPadPosition.y)
    patch.visible = false
    expect(update()).toBeLessThan(0)
    patch.visible = true
    camera.position.x += 20_000
    expect(update()).toBeLessThan(0)
    world.dispose()
  })

  it('每个视口只绘制一个云层三角形，按球面海拔切换细节和天气云', () => {
    const clouds = new CloudLayer()
    const camera = new THREE.Vector3()
    expect(clouds.object.children).toHaveLength(1)
    const mesh = clouds.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    expect(mesh).toBeInstanceOf(THREE.Mesh)
    expect(mesh).toMatchObject({ name: 'cloud-layer', frustumCulled: false, renderOrder: -10 })
    expect(mesh.material).toMatchObject({ transparent: true, depthWrite: false, premultipliedAlpha: true })
    expect(mesh.geometry.getAttribute('position').count).toBe(3)
    const { uDetailOpacity, uCloudWeatherBlend } = mesh.material.uniforms
    expect(uCloudWeatherBlend).toBe(CLOUD_UNIFORMS.uCloudWeatherBlend)
    for (const [altitude, detail, weather] of [
      [10_000, 1, 0],
      [20_000, 0.5, 0.009972],
      [25_000, 0, 0.038266],
      [57_500, 0, 0.5],
      [188_000, 0, 1],
      [5_000, 1, 0],
    ] as const) {
      clouds.updateForCamera(camera.set(0, altitude, 0))
      expect(mesh.visible).toBe(true)
      expect(uDetailOpacity!.value).toBeCloseTo(detail, 6)
      expect(uCloudWeatherBlend!.value).toBeCloseTo(weather, 5)
    }
    clouds.dispose()
  })

  it('云场种子可复现，云壳与地表共用云影参数', () => {
    const clouds = new CloudLayer()
    const offset = CLOUD_UNIFORMS.uCloudSeedOffset.value
    const bias = CLOUD_UNIFORMS.uCloudCoverageBias
    const originalOffset = offset.clone()
    const originalBias = bias.value
    const snapshot = () => [...offset.toArray(), bias.value]
    clouds.randomize(419)
    const first = snapshot()
    clouds.randomize(420)
    expect(offset.toArray()).not.toEqual(first.slice(0, 2))
    clouds.randomize(419)
    expect(snapshot()).toEqual(first)
    for (const value of offset.toArray()) expect(Math.abs(value)).toBeLessThanOrEqual(900_000)
    expect(bias.value).toBeGreaterThanOrEqual(-0.03)
    expect(bias.value).toBeLessThanOrEqual(0.035)

    const world = new WorldScenery(rtlsConfig())
    const { shader } = compileSurface(world, 'land-patch')
    expect(shader.uniforms.uCloudSeedOffset).toBe(CLOUD_UNIFORMS.uCloudSeedOffset)
    expect(shader.uniforms.uCloudCoverageBias).toBe(bias)
    expect(shader.uniforms.uCloudWeatherBlend).toBe(CLOUD_UNIFORMS.uCloudWeatherBlend)
    expect(shader.uniforms.uCloudShadowStrength).toBe(CLOUD_UNIFORMS.uCloudShadowStrength)
    expect(shader.fragmentShader).toContain(CLOUD_SHADOW_GLSL)
    offset.copy(originalOffset)
    bias.value = originalBias
    world.dispose()
    clouds.dispose()
  })

  it('188 km 的云盘在外缘淡出前延伸过地平线', () => {
    const clouds = new CloudLayer()
    const earthCenterY = -EARTH.equatorialRadius - 37
    const cameraRadius = EARTH.equatorialRadius + 188_000
    // 偏离 ENU 原点时，平面 y 可以低于 25 km，球面海拔仍是 188 km。
    const camera = new THREE.Vector3(cameraRadius * Math.sin(0.32), earthCenterY + cameraRadius * Math.cos(0.32), 0)
    expect(camera.y).toBeLessThan(25_000)
    clouds.updateForCamera(camera, earthCenterY)
    const mesh = clouds.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    // 188 km 处地平线距海拔投影点约 1,514 km，外缘需再留一段渐隐距离。
    expect(mesh.material.uniforms.uDiscRadius!.value).toBeGreaterThan(1_600_000)
    expect(clouds.object.children.filter((child) => child.visible)).toHaveLength(1)
    clouds.dispose()
  })
})

describe('卡纳维拉尔角岸线与陆地色块高度（S5）', () => {
  it('发射台与 LZ-1 都在陆地上，LZ-1 正东 3 km 内是大西洋（改造前 LZ-1 落在"以发射台为圆心的圆形海岸"之外的海里）', () => {
    const water = waterPolygonsInScene(SITES.landingZone)
    const pad = launchPadWorldPosition('RTLS')
    expect(coastSignedDistance(pad.x, pad.z, water).distance).toBeGreaterThan(500)
    // 场景原点就是 LZ-1
    expect(coastSignedDistance(0, 0, water).distance).toBeGreaterThan(200)
    const east = coastSignedDistance(3_000, 0, water)
    expect(east.distance).toBeLessThan(0)
    expect(east.lagoon).toBe(false)
  })

  it('发射台西南的香蕉河是潟湖而不是外海', () => {
    const water = waterPolygonsInScene(SITES.landingZone)
    // 香蕉河中段约 (28.48, -80.62)：换到 LZ-1 的场景坐标约西 7.4 km、北 0 km 附近
    let found = false
    for (let x = -9_000; x <= -6_000 && !found; x += 250) {
      const sample = coastSignedDistance(x, 0, water)
      if (sample.distance < 0 && sample.lagoon) found = true
    }
    expect(found).toBe(true)
  })

  /** 从高处向下打一条射线，返回与陆地色块的交点 y。 */
  function landPatchHeightAt(world: WorldScenery, x: number, z: number): number {
    world.object.updateMatrixWorld(true)
    const mesh = world.object.children.find((child) => child.name === 'land-patch') as THREE.Mesh
    const raycaster = new THREE.Raycaster(new THREE.Vector3(x, 10_000, z), new THREE.Vector3(0, -1, 0))
    const hit = raycaster.intersectObject(mesh)[0]
    if (!hit) throw new Error('射线没有打到陆地色块')
    return hit.point.y
  }

  it('RTLS：着陆区（场景原点）处的陆地表面就在触地平面 y = −3 上，而不是低 34.6 m（漏掉切平面倾斜项时的实测值）', () => {
    const world = new WorldScenery(rtlsConfig())
    expect(landPatchHeightAt(world, 0, 0)).toBeCloseTo(-SITES.landingZone.elevation, 1)
  })

  it('RTLS：着陆区 2 km 外的陆地也贴合目标点切平面下的真实球面（误差 < 0.2 m）', () => {
    const world = new WorldScenery(rtlsConfig())
    for (const [x, z] of [
      [2_000, 0],
      [0, 2_000],
      [-1_500, -1_500],
    ] as const) {
      const expected = -SITES.landingZone.elevation - (x * x + z * z) / (2 * 6_378_137)
      // simGroundElevation 的 3 m 斜坡在 2 km 处只贡献 ~0.4 m，留作容差内的已知偏移
      expect(Math.abs(landPatchHeightAt(world, x, z) - expected)).toBeLessThan(0.6)
    }
  })

  it('ASDS：发射台 2 km 内保持"局部水平"（箭体在场景里竖直绘制，地面不能随真实球面倾斜 5.2°）', () => {
    const site = SITES.droneShipSolved
    const world = new WorldScenery(asdsConfig(site))
    const pad = launchPadWorldPosition('ASDS', site)
    const center = landPatchHeightAt(world, pad.x, pad.z)
    // 沿任意方向 1 km：局部水平时只差曲率 −d²/2R ≈ −0.08 m；若按真实球面倾斜会差 ~90 m
    for (const [dx, dz] of [
      [1_000, 0],
      [0, 1_000],
      [-1_000, 0],
    ] as const) {
      expect(Math.abs(landPatchHeightAt(world, pad.x + dx, pad.z + dz) - center)).toBeLessThan(0.5)
    }
  })

  it('ASDS：发射场补丁的整个渐隐带贴着地球，靠近驳船的一侧不会先被球面切断', () => {
    const site = SITES.droneShipSolved
    const world = new WorldScenery(asdsConfig(site))
    const pad = launchPadWorldPosition('ASDS', site)
    const radius = EARTH.equatorialRadius
    for (const distance of [18_000, 24_000, 29_400]) {
      for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        const x = pad.x + Math.cos(angle) * distance
        const z = pad.z + Math.sin(angle) * distance
        const globeY = world.earthCenterY + Math.sqrt(radius * radius - x * x - z * z)
        expect(landPatchHeightAt(world, x, z)).toBeCloseTo(globeY, -1)
      }
    }
    world.dispose()
  })
})

describe('近景岸线轮廓', () => {
  const cape = waterPolygonsInScene(SITES.landingZone)
  const boca = waterPolygonsInScene(SITES.starbase, 'BOCA_CHICA')

  it.each([
    ['香蕉河南段', SITES.landingZone, cape, 28.36, -80.646, true],
    ['印第安河', SITES.landingZone, cape, 28.608, -80.773, true],
    ['卡纳维拉尔港航道', SITES.landingZone, cape, 28.411, -80.599, false],
    ['南湾', SITES.starbase, boca, 26.028, -97.195, true],
    ['马德雷潟湖', SITES.starbase, boca, 26.10171, -97.17006, true],
    ['布拉索斯圣地亚哥水道', SITES.starbase, boca, 26.0645, -97.1614, false],
    ['格兰德河入海河段', SITES.starbase, boca, 25.9592, -97.1585, true],
  ] as const)('%s 保持为连续水面', (_, site, water, latitude, longitude, lagoon) => {
    const { east, north } = preciseGeodeticOffsetEnu(site, { latitude, longitude, elevation: 0 },
      EARTH.equatorialRadius, EARTH.polarRadius)
    const result = coastSignedDistance(east, -north, water)
    expect(result.distance).toBeLessThan(-45)
    expect(result.lagoon).toBe(lagoon)
  })

  it.each([
    ['梅里特岛', SITES.landingZone, cape, 28.43, -80.68],
    ['南帕德雷岛', SITES.starbase, boca, 26.10, -97.160],
    ['Starbase 发射台', SITES.starbase, boca, SITES.starbase.latitude, SITES.starbase.longitude],
  ] as const)('%s 保持陆地覆盖', (_, site, water, latitude, longitude) => {
    const { east, north } = preciseGeodeticOffsetEnu(site, { latitude, longitude, elevation: 0 },
      EARTH.equatorialRadius, EARTH.polarRadius)
    expect(coastSignedDistance(east, -north, water).distance).toBeGreaterThan(150)
  })
})

it('海南商发二号工位使用文昌海岸和领航者甲板高程', () => {
  const world = new WorldScenery({ vehicle: 'CZ10B', site: 'WENCHANG', recoveryMode: 'NET_CATCH', droneShipSite: null })
  expect(world.launchElevation).toBe(10)
  expect(world.seaLanding).toBe(true)
  expect(world.object.getObjectByName('linghangzhe-gantry-ring')).toBeDefined()
  expect(world.object.getObjectByName('lc2-fixed-service-tower')).toBeDefined()
  expect(world.object.getObjectsByProperty('name', 'lc2-lightning-tower')).toHaveLength(4)
  const arms = world.object.getObjectsByProperty('name', 'lc2-umbilical-arm')
  const attached = arms.map(arm => arm.rotation.y)
  expect(attached).toHaveLength(4)
  world.update(1.2, 'LIFTOFF')
  expect(arms.every((arm, i) => arm.rotation.y < attached[i]! && arm.rotation.y > attached[i]! - 1.56)).toBe(true)
  world.update(5, 'LIFTOFF')
  expect(arms.every((arm, i) => arm.rotation.y === attached[i]! - 1.56)).toBe(true)
  world.update(0, 'PRELAUNCH')
  expect(arms.map(arm => arm.rotation.y)).toEqual(attached)
  const { shader } = compileSurface(world, 'land-patch')
  expect(shader.uniforms.uVegetationColor!.value.getHex()).toBe(0x1e492d)
  expect(world.surfaceHeightAt(24, 70)).toBe(0)
  expect(world.surfaceHeightAt(27, 30)).toBeCloseTo(-5.5, 3)
  world.setNightMode(true)
  const lights = world.object.getObjectsByProperty('name', 'site-floodlight') as THREE.SpotLight[]
  expect(lights.filter(light => light.intensity > 0)).toHaveLength(4)
  world.dispose()
})

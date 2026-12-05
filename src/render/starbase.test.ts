import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { CatchMechanismState } from '@/types'
import { SITES, TOWER } from '@/core/constants'
import { buildStarbase } from './starbase'
import { WorldScenery, launchPadWorldPosition } from './world'
import { coastSignedDistance, waterPolygonsInScene } from './coastline'
import { enuToThreeVector3, preciseGeodeticOffsetEnu } from './adapters'
import { EARTH } from '@/core/constants'

const FLAT = { groundYAtLocal: () => 0, track: () => {} }

function meshNamed(root: THREE.Object3D, name: string): THREE.Mesh {
  const found = root.getObjectByName(name)
  if (!(found instanceof THREE.Mesh)) throw new Error(`找不到网格 ${name}`)
  return found
}

function worldBox(object: THREE.Object3D): THREE.Box3 {
  object.updateWorldMatrix(true, true)
  return new THREE.Box3().setFromObject(object)
}

function mechanism(armOpenAngle: number, carriageHeight: number = TOWER.boosterCatchHeight): CatchMechanismState {
  return { armOpenAngle, carriageHeight, quickDisconnectAngle: 0 }
}

/** 夹臂内侧边与箭体轴线所在横截面（z = 0）的交点 x。 */
function innerEdgeXAtAxis(starbase: ReturnType<typeof buildStarbase>, side: 'left' | 'right'): number {
  const pivot = starbase.group.getObjectByName(side === 'left' ? 'catch-arm-left' : 'catch-arm-right')!
  pivot.updateWorldMatrix(true, false)
  const innerX = side === 'left' ? TOWER.armWidth / 2 : -TOWER.armWidth / 2
  // 沿内侧边二分找 z_world = 0 的点
  let lo = 0
  let hi: number = TOWER.armLength
  const at = (s: number) => pivot.localToWorld(new THREE.Vector3(innerX, 0, s))
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (at(mid).z < 0) lo = mid
    else hi = mid
  }
  return at(lo).x
}

describe('星舰基地几何不变量', () => {
  const starbase = buildStarbase(FLAT)

  it('发射台台面顶面 = 地面 + mountTopHeight（起飞时箭底高度）', () => {
    expect(worldBox(meshNamed(starbase.group, 'launch-mount-top')).max.y).toBeCloseTo(TOWER.mountTopHeight, 6)
  })

  it('塔身朝发射台一侧的外表面到箭体轴线正好 faceToAxis；桁架 + 绞车房合计高 TOWER.height、上下贴合不悬空', () => {
    const lattice = worldBox(meshNamed(starbase.group, 'tower'))
    const housing = worldBox(meshNamed(starbase.group, 'tower-top-housing'))
    expect(lattice.max.z).toBeCloseTo(-TOWER.faceToAxis, 6)
    expect(lattice.max.x - lattice.min.x).toBeCloseTo(TOWER.width, 6)
    expect(housing.max.y).toBeCloseTo(TOWER.height, 6)
    // 绞车房底面不高于桁架顶面（贴合或略微嵌入，不能留缝）
    const housingMesh = meshNamed(starbase.group, 'tower-top-housing')
    const positions = housingMesh.geometry.getAttribute('position')
    let housingBottomAboveGround = Infinity
    for (let i = 0; i < positions.count; i++) {
      const y = positions.getY(i)
      if (y > 10) housingBottomAboveGround = Math.min(housingBottomAboveGround, y)
    }
    expect(housingBottomAboveGround).toBeLessThanOrEqual(lattice.max.y + 1e-6)
  })

  it('夹臂全合时两臂内侧在轴线处的间隙 = armClosedGap，箭体（半径 4.5 m）两侧各留 0.3 m', () => {
    starbase.setMechanism(mechanism(0))
    const gap = innerEdgeXAtAxis(starbase, 'right') - innerEdgeXAtAxis(starbase, 'left')
    expect(gap).toBeCloseTo(TOWER.armClosedGap, 6)
  })

  it('夹臂越张越开，全开时轴线处间隙 > 25 m（足够让箭体从两臂之间落下）', () => {
    const gapAt = (angle: number) => {
      starbase.setMechanism(mechanism(angle))
      return innerEdgeXAtAxis(starbase, 'right') - innerEdgeXAtAxis(starbase, 'left')
    }
    const half = gapAt(TOWER.armMaxOpenAngle / 2)
    const full = gapAt(TOWER.armMaxOpenAngle)
    expect(half).toBeGreaterThan(TOWER.armClosedGap)
    expect(full).toBeGreaterThan(half)
    expect(full).toBeGreaterThan(25)
  })

  it('0.5 m 宽导轨坐在臂梁上，承力面高度 = 滑车高度', () => {
    starbase.setMechanism(mechanism(0, 87))
    const left = starbase.group.getObjectByName('catch-arm-left')!
    const rail = worldBox(meshNamed(left, 'catch-rail'))
    const beam = worldBox(meshNamed(left, 'catch-arm-beam'))
    expect(rail.max.y).toBeCloseTo(87, 9)
    expect(rail.min.y).toBe(beam.max.y)
    expect(rail.max.x).toBeCloseTo(-TOWER.armClosedGap / 2, 6)
    expect(rail.max.x - rail.min.x).toBeCloseTo(0.5, 6)
  })

  it('夹爪全部在箭体外壁（半径 4.5 m）之外，坐在台面上', () => {
    const clamps = meshNamed(starbase.group, 'mount-clamps')
    const positions = clamps.geometry.getAttribute('position')
    let minRadius = Infinity
    let minY = Infinity
    for (let i = 0; i < positions.count; i++) {
      minRadius = Math.min(minRadius, Math.hypot(positions.getX(i), positions.getZ(i)))
      minY = Math.min(minY, positions.getY(i))
    }
    expect(minRadius).toBeGreaterThan(4.6)
    expect(minY).toBeCloseTo(TOWER.mountTopHeight, 6)
  })

  it('固定设施底面都不低于地面（可动的滑车 / 夹臂 / 加注臂不在此列）', () => {
    const movable = new Set(['carriage', 'quick-disconnect-arm'])
    for (const child of starbase.group.children) {
      if (movable.has(child.name) || !(child instanceof THREE.Mesh)) continue
      expect(worldBox(child).min.y, child.name).toBeGreaterThanOrEqual(-1e-6)
    }
  })

  it('一级加注护罩落在场坪上，最高点到达台面以上 3.5 m，整座设施留在箭体西侧', () => {
    const apron = worldBox(meshNamed(starbase.group, 'pad-apron'))
    const bqd = worldBox(meshNamed(starbase.group, 'booster-quick-disconnect'))
    expect(bqd.min.y).toBe(apron.max.y)
    expect(bqd.max.y).toBeCloseTo(TOWER.mountTopHeight + 3.5, 6)
    expect(bqd.max.x).toBeLessThan(-4.5)
  })

  it('罐区位于 90–220 m 内，储罐与配套设施各自合批且场站网格数不增加', () => {
    for (const name of ['tank-farm-tank', 'tank-farm-infra']) {
      expect(starbase.group.children.filter(child => child.name === name)).toHaveLength(1)
    }
    const tanks = meshNamed(starbase.group, 'tank-farm-tank')
    const positions = tanks.geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      const distance = Math.hypot(positions.getX(i), positions.getZ(i))
      expect(distance).toBeGreaterThanOrEqual(90)
      expect(distance).toBeLessThanOrEqual(220)
    }
    let meshCount = 0
    starbase.group.traverse(child => { if (child instanceof THREE.Mesh) meshCount++ })
    expect(meshCount).toBeLessThanOrEqual(24)
  })
})

describe('星舰基地接入 WorldScenery', () => {
  const world = new WorldScenery({ recoveryMode: 'RTLS', droneShipSite: null, site: 'STARBASE' })

  it('只建星舰基地，不建 LC-39A 发射场与 LZ-1 着陆区', () => {
    expect(world.object.getObjectByName('starbase')).toBeDefined()
    expect(world.object.getObjectByName('launch-pad-complex')).toBeUndefined()
    expect(world.object.getObjectByName('landing-zone')).toBeUndefined()
  })

  it('发射点与目标点同一处经纬度：发射台地面在场景原点（捕获面）正下方 35 m', () => {
    const pad = launchPadWorldPosition('RTLS', null, 'STARBASE')
    expect(Math.hypot(pad.x, pad.z)).toBeLessThan(1e-6)
    expect(pad.y).toBeCloseTo(-TOWER.catchPlaneHeight, 3)
  })

  it('setCatchMechanism 透传到夹臂：导轨顶面离地高度即滑车高度', () => {
    world.setCatchMechanism(mechanism(0, 60))
    const groundY = launchPadWorldPosition('RTLS', null, 'STARBASE').y
    const armTop = worldBox(meshNamed(world.object.getObjectByName('catch-arm-right')!, 'catch-rail')).max.y
    expect(armTop - groundY).toBeCloseTo(60, 3)
  })

  it('捕获面恰好是超重捕获时的箭底高度：夹臂在捕获高度时，臂顶比原点高出捕获销高度', () => {
    world.setCatchMechanism(mechanism(0, TOWER.boosterCatchHeight))
    const armTop = worldBox(meshNamed(world.object.getObjectByName('catch-arm-right')!, 'catch-rail')).max.y
    expect(armTop).toBeCloseTo(TOWER.boosterCatchHeight - TOWER.catchPlaneHeight, 3)
  })
})

describe('博卡奇卡岸线', () => {
  const water = waterPolygonsInScene(SITES.starbase, 'BOCA_CHICA')
  const scenePoint = (latitude: number, longitude: number) => {
    const { east, north } = preciseGeodeticOffsetEnu(
      SITES.starbase,
      { latitude, longitude, elevation: 0 },
      EARTH.equatorialRadius,
      EARTH.polarRadius,
    )
    return enuToThreeVector3({ x: east, y: north, z: 0 })
  }

  it('发射台在陆地上，离海岸约 0.4~0.5 km；正东 1 km 是墨西哥湾外海', () => {
    const pad = coastSignedDistance(0, 0, water)
    expect(pad.distance).toBeGreaterThan(350)
    expect(pad.distance).toBeLessThan(550)
    const east = coastSignedDistance(1_000, 0, water)
    expect(east.distance).toBeLessThan(0)
    expect(east.lagoon).toBe(false)
  })

  it('西北的南湾是潟湖而不是外海', () => {
    const p = scenePoint(26.025, -97.19)
    const bay = coastSignedDistance(p.x, p.z, water)
    expect(bay.distance).toBeLessThan(0)
    expect(bay.lagoon).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EARTH } from './core/constants'
import { JIUQUAN_LC96B, MINQIN_LP } from './core/sites'
import { RocketModel } from './render/rocket'
import { WorldScenery } from './render/world'
import { createSimulation } from './sim/simulation'
import { defaultSimConfig } from './vehicle/falcon9'

describe('发射支座与仿真初始位置', () => {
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

  it('目标 ENU 原点位于高程 1250 m 的接触面，1000 m 发射场与箭体共用同一个球心基准', () => {
    const config = { ...defaultSimConfig(), launchSite: JIUQUAN_LC96B, targetSite: MINQIN_LP }
    const world = new WorldScenery(config)
    const sim = createSimulation(config)
    const { x: east, y: north, z: up } = sim.derived.enuPosition

    expect(world.earthCenterY + EARTH.equatorialRadius).toBe(-1250)
    expect(world.surfaceHeightAt(east, -north)).toBeCloseTo(up, 6)
    expect(world.surfaceHeightAt(0, 0)).toBe(0)
    expect(world.object.getObjectByName('landing-pad')?.position.y).toBe(0)
    world.dispose()
  })
})

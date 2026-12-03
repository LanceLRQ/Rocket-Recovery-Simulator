import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EARTH } from './core/constants'
import { JIUQUAN_RTLS_PAD, MINQIN_LP } from './core/sites'
import { renderSetupFor } from './render/renderSetup'
import { RocketModel } from './render/rocket'
import { WorldScenery } from './render/world'
import { createSimulation } from './sim/simulation'
import { defaultSimConfig } from './vehicle/falcon9'
import { missionConfig } from './vehicle/missions'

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

  it.each([
    ['ZQ3_DOWNRANGE', MINQIN_LP],
    ['ZQ3_RTLS', JIUQUAN_RTLS_PAD],
  ] as const)('%s 使用与仿真共用高程的固定方坪', (mission, target) => {
    const config = missionConfig(mission)
    const world = new WorldScenery(config)
    const sim = createSimulation(config)
    const { x: east, y: north, z: up } = sim.derived.enuPosition

    expect(renderSetupFor(config).vehicle).toBe('FALCON9')
    expect(world.seaLanding).toBe(false)
    expect(world.earthCenterY + EARTH.equatorialRadius).toBe(-target.elevation)
    expect(world.surfaceHeightAt(east, -north)).toBeCloseTo(up, 6)
    expect(world.surfaceHeightAt(0, 0)).toBe(0)
    expect(world.surfaceHeightAt(25, 25)).toBe(0)
    const pad = world.object.getObjectByName('landing-pad')!
    expect(pad.position.y).toBe(0)
    const size = new THREE.Box3().setFromObject(pad).getSize(new THREE.Vector3())
    expect([size.x, size.z]).toEqual([60, 60])
    world.dispose()
  })
})

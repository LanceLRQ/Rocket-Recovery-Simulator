import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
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
})

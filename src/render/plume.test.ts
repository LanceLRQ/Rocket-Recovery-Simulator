import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import type { ActuatorState, DerivedState } from '@/types'
import { ATMOSPHERE } from '@/core/constants'
import { PlumeSystem, firingEngineIndices, perEngineIntensity } from './plume'

describe('尾焰点火台数映射', () => {
  it('台数与参与点火的发动机索引一一对应（0 = 中心机）', () => {
    expect(firingEngineIndices(0)).toEqual([])
    expect(firingEngineIndices(1)).toEqual([0])
    expect(firingEngineIndices(3)).toHaveLength(3)
    expect(firingEngineIndices(3)).toContain(0)
    expect(firingEngineIndices(9)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('3 台点火时两台外圈机关于中心对称（外圈 8 台按 45° 均布，索引差 4 = 相隔 180°）', () => {
    const [, a, b] = firingEngineIndices(3)
    expect(Math.abs(a! - b!)).toBe(4)
  })

  it('单台亮度随台数递减，但台数越多总亮度仍越高（叠加不能反而变暗）', () => {
    const counts = [1, 3, 9] as const
    const single = counts.map((n) => perEngineIntensity(n))
    const total = counts.map((n) => perEngineIntensity(n) * n)
    expect(single[0]).toBeGreaterThan(single[1]!)
    expect(single[1]).toBeGreaterThan(single[2]!)
    expect(total[1]).toBeGreaterThan(total[0]!)
    expect(total[2]).toBeGreaterThan(total[1]!)
  })
})

it('多机切换清掉已关喷口，倒计时的负时间仍产生可复现的错相频闪', () => {
  const mounts = Array.from({ length: 9 }, () => new THREE.Object3D())
  const firingIndices = vi.fn(firingEngineIndices)
  const plumes = new PlumeSystem({
    getEngineExhaustMounts: () => mounts,
    plumeProfile: { propellant: 'KEROSENE', minLength: 4, maxLength: 42, exitRadii: mounts.map(() => 0.4), firingIndices, perEngineIntensity },
  })
  const meshes = mounts.map(m => m.getObjectByName('engine-plume') as THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>)
  const derived = { airDensity: ATMOSPHERE.seaLevelDensity } as DerivedState
  const actuator = { enginesFiring: 9, throttleActual: 1 } as ActuatorState

  plumes.update(derived, actuator, -1)
  expect(meshes.every(m => m.visible)).toBe(true)
  const intensities = meshes.map(m => m.material.uniforms.uIntensity.value)
  expect(intensities.every(Number.isFinite)).toBe(true)
  expect(new Set(intensities).size).toBeGreaterThan(1)
  plumes.update(derived, actuator, -1)
  expect(meshes.map(m => m.material.uniforms.uIntensity.value)).toEqual(intensities)
  expect(firingIndices).toHaveBeenCalledTimes(1)

  actuator.enginesFiring = 3
  plumes.update(derived, actuator, 3)
  expect(meshes.map((m, i) => m.visible ? i : -1).filter(i => i >= 0)).toEqual([...firingEngineIndices(3)].sort())
  actuator.throttleActual = 0
  plumes.update(derived, actuator, 4)
  expect(meshes.every(m => !m.visible)).toBe(true)
  plumes.dispose()
})

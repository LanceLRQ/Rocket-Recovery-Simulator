/**
 * 发动机羽流 + RCS 冷气喷气效果。
 *
 * 长度 ∝ 节流，扩张角 ∝ 1/大气密度：真空中 Merlin 羽流呈巨大球状扩散，
 * 海平面则是紧凑锥形（docs/04 第 6.2 节）。
 */

import * as THREE from 'three'
import type { ActuatorState, DerivedState } from '@/types'
import { ATMOSPHERE } from '@/core/constants'
import { clamp, lerp } from '@/core/math'
import type { RocketModel } from './rocket'

// 以下均为渲染层视觉参数，不引自任何文档
const PLUME_MIN_LENGTH = 2.5
const PLUME_MAX_LENGTH = 22
const PLUME_EXIT_RADIUS = 0.34
const EXPANSION_SEA_LEVEL = 1.4
const EXPANSION_VACUUM = 9.0
const LENGTH_VACUUM_BOOST = 1.3

const RCS_PUFF_LENGTH = 1.6
const RCS_PUFF_RADIUS = 0.18

/** 发动机点火台数 -> 参与点火的发动机索引（0 = 中心机，1~8 = 外圈八台）。 */
export function firingEngineIndices(count: 0 | 1 | 3 | 9): number[] {
  switch (count) {
    case 0:
      return []
    case 1:
      return [0]
    case 3:
      return [0, 1, 5] // 中心机 + 对称两台（docs/02 §2 “3 台点火”）
    case 9:
      return Array.from({ length: 9 }, (_, i) => i)
  }
}

export class PlumeSystem {
  private readonly plumeMeshes: THREE.Mesh[]
  private readonly plumeMaterials: THREE.MeshBasicMaterial[]
  private readonly rcsPuffs: THREE.Mesh[]
  private readonly rcsMaterial: THREE.MeshBasicMaterial

  constructor(rocket: RocketModel) {
    const exhaustMounts = rocket.getEngineExhaustMounts()
    this.plumeMeshes = []
    this.plumeMaterials = []
    for (const mount of exhaustMounts) {
      const geometry = new THREE.ConeGeometry(PLUME_EXIT_RADIUS, 1, 16, 1, true)
      const material = new THREE.MeshBasicMaterial({
        color: 0xffb060,
        transparent: true,
        opacity: 0.75,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.visible = false
      mount.add(mesh)
      this.plumeMeshes.push(mesh)
      this.plumeMaterials.push(material)
    }

    const rcsMounts = rocket.getRcsMounts()
    this.rcsMaterial = new THREE.MeshBasicMaterial({
      color: 0xcfe8ff,
      transparent: true,
      opacity: 0.6,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
    this.rcsPuffs = rcsMounts.map((mount) => {
      const geometry = new THREE.ConeGeometry(RCS_PUFF_RADIUS, RCS_PUFF_LENGTH, 10, 1, true)
      const mesh = new THREE.Mesh(geometry, this.rcsMaterial)
      // mount 的局部 +X 是径向外侧（见 rocket.ts 的挂载点约定）。
      // 绕 Z 转 +90° 把锥体尖端（局部 +Y）转到 -X（贴近箭体），底面（宽口）转到 +X（向外喷）。
      mesh.rotation.z = Math.PI / 2
      mesh.position.x = RCS_PUFF_LENGTH / 2
      mesh.visible = false
      mount.add(mesh)
      return mesh
    })
  }

  update(derived: DerivedState, actuator: ActuatorState): void {
    const densityRatio = clamp(derived.airDensity / ATMOSPHERE.seaLevelDensity, 0, 1)
    const expansion = lerp(EXPANSION_VACUUM, EXPANSION_SEA_LEVEL, densityRatio)
    const lengthBoost = lerp(LENGTH_VACUUM_BOOST, 1, densityRatio)
    const throttle = actuator.throttleActual
    const length = lerp(PLUME_MIN_LENGTH, PLUME_MAX_LENGTH, throttle) * lengthBoost
    const exitColor = new THREE.Color().lerpColors(
      new THREE.Color(0xaad4ff),
      new THREE.Color(0xffa040),
      densityRatio,
    )

    const firing = new Set(firingEngineIndices(actuator.enginesFiring as 0 | 1 | 3 | 9))

    for (let i = 0; i < this.plumeMeshes.length; i++) {
      const mesh = this.plumeMeshes[i]!
      const material = this.plumeMaterials[i]!
      const active = firing.has(i) && throttle > 0
      mesh.visible = active
      if (!active) continue

      mesh.scale.set(expansion, length, expansion)
      mesh.position.y = -length / 2
      material.color.copy(exitColor)
      material.opacity = 0.55 + 0.35 * throttle
    }

    for (const puff of this.rcsPuffs) {
      puff.visible = actuator.rcsFiring
    }
  }

  dispose(): void {
    for (let i = 0; i < this.plumeMeshes.length; i++) {
      this.plumeMeshes[i]!.geometry.dispose()
      this.plumeMaterials[i]!.dispose()
    }
    for (const puff of this.rcsPuffs) {
      puff.geometry.dispose()
    }
    this.rcsMaterial.dispose()
  }
}

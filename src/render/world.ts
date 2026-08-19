/**
 * 地球曲面 / 海面 / 发射场 / 着陆区 LZ-1 / 无人驳船。
 *
 * docs/04 第 6.2 节。场景以当前回收任务的目标着陆点为 ENU 原点
 * （types.ts：DerivedState.enuPosition 相对目标着陆点），因此世界背景元素
 * 均以该原点为基准布置。
 */

import * as THREE from 'three'
import type { RecoveryMode } from '@/types'
import { EARTH, SITES } from '@/core/constants'
import { approxGeodeticOffsetEnu, enuToThreeVector3 } from './adapters'

export class WorldScenery {
  readonly object = new THREE.Group()

  private readonly disposables: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }> = []

  constructor(recoveryMode: RecoveryMode) {
    this.buildEarth()
    this.buildLandPatch(recoveryMode)
    this.buildLaunchPad(recoveryMode)
    this.buildTargetSite(recoveryMode)
  }

  private track(geometry: THREE.BufferGeometry, material: THREE.Material): void {
    this.disposables.push({ geometry, material })
  }

  private buildEarth(): void {
    const geometry = new THREE.SphereGeometry(EARTH.equatorialRadius, 96, 96)
    const material = new THREE.MeshStandardMaterial({ color: 0x0b3d5c, metalness: 0.1, roughness: 0.85 })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(0, -EARTH.equatorialRadius, 0)
    this.object.add(mesh)
    this.track(geometry, material)
  }

  /** 发射场附近陆地的示意色块，与海洋背景做区分（Florida 海岸线，纯装饰）。 */
  private buildLandPatch(recoveryMode: RecoveryMode): void {
    const offset = launchPadOffset(recoveryMode)
    const geometry = new THREE.CircleGeometry(30_000, 48)
    const material = new THREE.MeshStandardMaterial({ color: 0x2c6b3a, roughness: 0.95 })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.set(offset.x, 0.5, offset.z)
    this.object.add(mesh)
    this.track(geometry, material)
  }

  private buildLaunchPad(recoveryMode: RecoveryMode): void {
    const offset = launchPadOffset(recoveryMode)

    const towerGeometry = new THREE.BoxGeometry(6, 90, 6)
    const towerMaterial = new THREE.MeshStandardMaterial({ color: 0x555555, metalness: 0.3, roughness: 0.6 })
    const tower = new THREE.Mesh(towerGeometry, towerMaterial)
    tower.position.set(offset.x + 15, 45, offset.z)
    this.object.add(tower)
    this.track(towerGeometry, towerMaterial)

    const padGeometry = new THREE.CircleGeometry(40, 32)
    const padMaterial = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.9 })
    const pad = new THREE.Mesh(padGeometry, padMaterial)
    pad.rotation.x = -Math.PI / 2
    pad.position.set(offset.x, 0.3, offset.z)
    this.object.add(pad)
    this.track(padGeometry, padMaterial)
  }

  private buildTargetSite(recoveryMode: RecoveryMode): void {
    if (recoveryMode === 'RTLS') {
      const padGeometry = new THREE.CircleGeometry(45, 32)
      const padMaterial = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.9 })
      const pad = new THREE.Mesh(padGeometry, padMaterial)
      pad.rotation.x = -Math.PI / 2
      pad.position.y = 0.15
      this.object.add(pad)
      this.track(padGeometry, padMaterial)
    } else {
      const deckGeometry = new THREE.BoxGeometry(90, 4, 50)
      const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.85 })
      const deck = new THREE.Mesh(deckGeometry, deckMaterial)
      deck.position.y = 2
      this.object.add(deck)
      this.track(deckGeometry, deckMaterial)

      const houseGeometry = new THREE.BoxGeometry(10, 12, 14)
      const houseMaterial = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 })
      const house = new THREE.Mesh(houseGeometry, houseMaterial)
      house.position.set(-30, 10, 15)
      this.object.add(house)
      this.track(houseGeometry, houseMaterial)
    }
  }

  dispose(): void {
    for (const { geometry, material } of this.disposables) {
      geometry.dispose()
      material.dispose()
    }
  }
}

/**
 * 发射场相对当前回收目标点（ENU 原点）的三维场景坐标偏移。
 * 采用等距圆柱近似（见 adapters.ts），仅供背景布景使用。
 */
function launchPadOffset(recoveryMode: RecoveryMode): THREE.Vector3 {
  const targetSite = recoveryMode === 'RTLS' ? SITES.landingZone : SITES.droneShip
  const { east, north } = approxGeodeticOffsetEnu(targetSite, SITES.launchPad, EARTH.equatorialRadius)
  return enuToThreeVector3({ x: east, y: north, z: 0 })
}

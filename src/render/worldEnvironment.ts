import * as THREE from 'three'
import { CloudLayer } from './clouds'
import { applyShadowFlags } from './shadowRig'
import { SkyAtmosphere } from './sky'
import type { WorldScenery } from './world'

/** 渲染世界坐标以 y 向上；dt 为仿真秒，多视口共用同一步时只推进一次。 */
export interface WorldEnvironment {
  readonly kind: 'EARTH' | 'ASTEROID' | 'LUNAR' | 'MARS'
  readonly object: THREE.Group
  update(camera: THREE.Camera, focusWorld?: THREE.Vector3, dt?: number): void
  surfaceHeightAt(x: number, z: number): number
  dispose(): void
}

export class EarthWorldEnvironment implements WorldEnvironment {
  readonly kind = 'EARTH'
  readonly object = new THREE.Group()
  private readonly sky = new SkyAtmosphere()
  private readonly clouds = new CloudLayer()
  private readonly cameraPosition = new THREE.Vector3()
  private time = 0

  /** 接管已装配的布景，复用其网格与贴图，随整个环境一起释放。 */
  constructor(private readonly world: WorldScenery) {
    applyShadowFlags(this.world.object)
    this.clouds.randomize(0)
    this.object.add(this.world.object, this.sky.object, this.clouds.object)
  }

  update(camera: THREE.Camera, _focusWorld?: THREE.Vector3, dt = 0): void {
    this.time += dt
    this.world.update(this.time)
    this.clouds.update(this.time)
    this.sky.update(camera, true, this.world.earthCenterY)
    this.clouds.updateForCamera(camera.getWorldPosition(this.cameraPosition), this.world.earthCenterY)
  }

  surfaceHeightAt(x: number, z: number): number {
    return this.world.surfaceHeightAt(x, z)
  }

  dispose(): void {
    this.world.dispose()
    this.sky.dispose()
    this.clouds.dispose()
    this.object.clear()
    this.object.removeFromParent()
  }
}

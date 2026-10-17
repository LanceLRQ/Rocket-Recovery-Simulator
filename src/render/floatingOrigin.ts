import * as THREE from 'three'

/** 世界采样使用全局坐标，投影仍使用相对坐标。 */
export const WORLD_OFFSET_UNIFORM = { value: new THREE.Vector3() }

export class FloatingOrigin {
  readonly root = new THREE.Group()

  constructor(scene: THREE.Scene) {
    this.root.add(...scene.children)
    scene.add(this.root)
  }

  /** CameraRig 始终保留全局坐标；偏移只在当前视口的同步绘制期间存在。 */
  render(camera: THREE.Camera, enabled: boolean, draw: () => void): void {
    if (!enabled) {
      draw()
      return
    }
    const position = camera.position.clone()
    camera.getWorldPosition(WORLD_OFFSET_UNIFORM.value)
    this.root.position.copy(WORLD_OFFSET_UNIFORM.value).negate()
    camera.position.sub(WORLD_OFFSET_UNIFORM.value)
    this.root.updateMatrixWorld(true)
    camera.updateMatrixWorld(true)
    try {
      draw()
    } finally {
      camera.position.copy(position)
      this.root.position.set(0, 0, 0)
      WORLD_OFFSET_UNIFORM.value.set(0, 0, 0)
      this.root.updateMatrixWorld(true)
      camera.updateMatrixWorld(true)
    }
  }
}

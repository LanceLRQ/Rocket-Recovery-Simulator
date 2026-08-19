/**
 * 场景、光照、渲染器。
 *
 * 场景跨度 0 ~ 140 km（docs/02 第 2 节，boostback 峰值 ~140 km），必须开启
 * logarithmicDepthBuffer，否则普通深度缓冲在这个尺度下会 z-fighting
 * （docs/04 第 6.1 节）。
 */

import * as THREE from 'three'

export interface SceneContext {
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  sun: THREE.DirectionalLight
  resize(width: number, height: number): void
  dispose(): void
}

export function createSceneContext(container: HTMLElement): SceneContext {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x05070d)
  scene.fog = new THREE.FogExp2(0x0a0f1a, 0.000006)

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    logarithmicDepthBuffer: true,
    powerPreference: 'high-performance',
  })
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.0
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  container.appendChild(renderer.domElement)

  const sun = new THREE.DirectionalLight(0xfff4e0, 3.2)
  sun.position.set(1, 0.6, 0.4).normalize().multiplyScalar(200_000)
  scene.add(sun)

  const fill = new THREE.HemisphereLight(0x668ccf, 0x1a1408, 0.6)
  scene.add(fill)

  const ambient = new THREE.AmbientLight(0xffffff, 0.15)
  scene.add(ambient)

  function resize(width: number, height: number): void {
    renderer.setSize(width, height, true)
  }

  function dispose(): void {
    scene.remove(sun, fill, ambient)
    renderer.dispose()
    if (renderer.domElement.parentElement === container) {
      container.removeChild(renderer.domElement)
    }
  }

  return { scene, renderer, sun, resize, dispose }
}

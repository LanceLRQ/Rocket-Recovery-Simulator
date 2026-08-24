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
  // 背景不再写死纯黑：改由 sky.ts 的 SkyAtmosphere 穹顶（跟随相机、按高度
  // 渐变）覆盖整个视口，scene.background 留空即可（装配点在 render/index.ts）。
  scene.background = null
  // 雾色原先是 0x0a0f1a（偏黑的深蓝），配纯黑背景时不违和；换成渐变天空后，
  // 远处物体被雾"吃掉"时应该融入地面附近的天空色而不是融入黑色，否则地平线
  // 附近会出现一圈发黑的雾边，跟天空的暖橙/浅蓝显得脱节。改成更亮的中蓝灰，
  // 贴近 sky.ts 里地面天顶色（0.3, 0.5, 0.85）与地平线色（0.95, 0.65, 0.4）
  // 的混合观感。密度不动——它是按场景跨度（0~140 km）整定的，只是配色问题。
  scene.fog = new THREE.FogExp2(0x5c7aa0, 0.000006)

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

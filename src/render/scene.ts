/**
 * 场景、光照、渲染器。
 *
 * 场景跨度 0 ~ 140 km（docs/02 第 2 节，boostback 峰值 ~140 km），必须开启
 * logarithmicDepthBuffer，否则普通深度缓冲在这个尺度下会 z-fighting
 * （docs/04 第 6.1 节）。
 */

import * as THREE from 'three'
import { HORIZON_FALLOFF_EXPONENT, SUN_DIRECTION, skyColorAtAltitude } from './sky'
import { ShadowRig } from './shadowRig'
import type { RenderQuality } from './quality'

export { defaultRenderQuality, type RenderQuality } from './quality'

export function renderPixelRatio(devicePixelRatio: number, quality: RenderQuality): number {
  return Math.min(devicePixelRatio || 1, quality === 'high' ? 2 : 1.25)
}

export function setSunShadowForAltitude(sun: THREE.DirectionalLight, altitude: number): void {
  sun.castShadow = altitude <= 600
}

export function orderSurfacePatches(scene: THREE.Scene): void {
  let orderedList: ReturnType<THREE.WebGLRenderer['renderLists']['get']> | undefined
  scene.onBeforeRender = renderer => {
    const list = renderer.renderLists.get(scene, 0)
    if (orderedList === list) return
    orderedList = list
    const sort = list.sort
    // Three.js 在独立队列内按 renderOrder 排序。地表需要在同一次渲染中
    // 混合地球底图、写入深度，再由设施与箭体做深度测试。
    list.sort = (...args) => {
      for (let i = list.transparent.length - 1; i >= 0; i--) {
        const item = list.transparent[i]!
        if (item.object.name === 'land-patch' || item.object.name === 'sea-surface') {
          list.transparent.splice(i, 1)
          list.opaque.push(item)
        }
      }
      sort(...args)
    }
  }
}

/**
 * 色调映射算子，由 postprocessing.ts 的 OutputPass 读取 `renderer.toneMapping` 执行
 * （场景本身画进线性 HDR 目标，材质里不做色调映射）。AgX 对高亮（尾焰、Bloom
 * 核心）的去饱和更自然，不会像 ACES 那样把橙色尾焰推成饱和黄；ACES / Neutral
 * 作为对照候选，截图对比后在这里改一处即可。
 */
export const TONE_MAPPING: THREE.ToneMapping = THREE.AgXToneMapping


/** 降低直射峰值与 AgX 曝光，略抬天光以保留阴影里的结构。 */
export const SUN_INTENSITY = 3.3
export const TONE_MAPPING_EXPOSURE = 1.12
export const ENVIRONMENT_INTENSITY = 0.8

/**
 * 环境天空的去饱和比例。天顶色转线性后是 (0.07, 0.21, 0.69)——几乎纯蓝，直接当
 * 光源用，阴影里的混凝土会被染成饱和的深蓝（实测 (56,88,127)，R/B 仅 0.44）。
 * 真实晴天阴影只是略偏冷：漫射光是整片天空的积分，地平线一圈泛白的天光占了
 * 很大份量。按亮度向灰去饱和一半，阴影回到灰蓝。只影响光照，不影响天空穹的颜色。
 */
const ENVIRONMENT_SKY_DESATURATION = 0.5

/**
 * 地平线以下的环境色（线性）：暗的偏褐绿，模拟植被/土壤地面向上反射的那点光。
 * 量级按"反照率 ~0.15 的地面被太阳照亮后的辐亮度"估：3.2 × sin29° / π × 0.15 ≈ 0.07。
 */
const ENVIRONMENT_GROUND_COLOR = new THREE.Color(0.07, 0.075, 0.045)

/**
 * 夜间模式（docs/12 S9b）：太阳换成偏冷的月光、环境光降到月光量级，场景主要靠
 * 发动机光、场站照明灯与航行灯照亮。月光不按物理比例（满月照度约为太阳的
 * 1/40 万）——人眼夜间会暗适应，画面若按真实比例只剩一片黑；这里取能看出结构
 * 轮廓、又明显是夜晚的量级。光源与阴影设置不变，只改强度与颜色，切换时不触发
 * 材质重新编译。
 */
const NIGHT = {
  moonIntensity: 0.35,
  moonColor: new THREE.Color(0xa9bfff),
  environmentIntensity: 0.05,
  fillIntensity: 0.03,
  fogColor: new THREE.Color(0x0a111d),
}
const SUN_COLOR = new THREE.Color(0xfff4e0)
const FILL_INTENSITY = 0.15
const FOG_COLOR = new THREE.Color(0x5c7aa0)

const ENVIRONMENT_VERTEX_SHADER = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 地平线以上与 sky.ts 天空穹在地面高度时同一条渐变公式；地平线处留一条窄过渡带：
// PMREM 的低粗糙度级几乎不模糊，硬切线会在光滑金属的镜面反射里出锯齿。
const ENVIRONMENT_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform float uHorizonFalloff;
uniform float uDesaturation;
uniform bool uSteelReflections;
uniform vec2 uSunAzimuth;
void main() {
  vec3 direction = normalize(vDir);
  float up = direction.y;
  vec3 sky = mix(uZenith, uHorizon, pow(1.0 - clamp(up, 0.0, 1.0), uHorizonFalloff));
  sky = mix(sky, vec3(dot(sky, vec3(0.2126, 0.7152, 0.0722))), uDesaturation);
  vec3 environment = mix(uGround, sky, smoothstep(-0.02, 0.0, up));
  if (uSteelReflections) {
    // 太阳方向的亮地平线与背光侧的开阔天光在圆筒上形成随视角移动的纵向反光。
    float sunward = dot(direction.xz, uSunAzimuth) / max(length(direction.xz), 0.0001);
    float sunGlow = 0.73 * pow(clamp(sunward, 0.0, 1.0), 48.0);
    float skyGlow = 0.30 * pow(clamp(-sunward, 0.0, 1.0), 12.0);
    float elevation = up - 0.08;
    environment += exp(-10.0 * elevation * elevation) * (vec3(1.0, 0.97, 0.92) * sunGlow + vec3(0.81, 0.91, 1.0) * skyGlow);
  }
  gl_FragColor = vec4(environment, 1.0);
}
`

/**
 * 用天空同款配色渲一个小球进 PMREMGenerator，得到 scene.environment。
 *
 * 只取地面高度的天空（高空天空发黑时环境光照不随之变暗）：环境贴图一次生成、
 * 不逐帧重算，PMREM 每次生成要几十次全屏 pass，承受不起每帧做。
 * 天空配色常量是 sRGB 显示值，这里经 Color 的 SRGBColorSpace 入口转成线性
 * （与 sky.ts 片元末尾的解码同一回事）。
 */
function createEnvironmentTarget(renderer: THREE.WebGLRenderer, steelReflections = false): THREE.WebGLRenderTarget {
  const zenith = skyColorAtAltitude(0, 1)
  const horizon = skyColorAtAltitude(0, 0)
  const geometry = new THREE.SphereGeometry(10, 64, 32)
  const material = new THREE.ShaderMaterial({
    vertexShader: ENVIRONMENT_VERTEX_SHADER,
    fragmentShader: ENVIRONMENT_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color().setRGB(zenith.r, zenith.g, zenith.b, THREE.SRGBColorSpace) },
      uHorizon: { value: new THREE.Color().setRGB(horizon.r, horizon.g, horizon.b, THREE.SRGBColorSpace) },
      uGround: { value: ENVIRONMENT_GROUND_COLOR },
      uHorizonFalloff: { value: HORIZON_FALLOFF_EXPONENT },
      uDesaturation: { value: ENVIRONMENT_SKY_DESATURATION },
      uSteelReflections: { value: steelReflections },
      uSunAzimuth: { value: new THREE.Vector2(SUN_DIRECTION.x, SUN_DIRECTION.z).normalize() },
    },
  })
  const envScene = new THREE.Scene()
  envScene.add(new THREE.Mesh(geometry, material))

  const pmrem = new THREE.PMREMGenerator(renderer)
  const target = pmrem.fromScene(envScene)
  pmrem.dispose()
  geometry.dispose()
  material.dispose()
  return target
}

export type SceneLightingProfile = 'EARTH_DAY' | 'EARTH_NIGHT' | 'DEEP_SPACE'

export interface DeepSpaceLightingOptions {
  /** 世界坐标中从焦点指向太阳的方向。 */
  sunDirection?: THREE.Vector3
  sunIntensity?: number
  fillIntensity?: number
  environmentIntensity?: number
}

export interface SceneContext {
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  sun: THREE.DirectionalLight
  /** 每个视口渲染前调用，把太阳阴影相机对准焦点（见 shadowRig.ts）。 */
  shadowRig: ShadowRig
  steelEnvironment(): THREE.Texture
  setNightMode(night: boolean): void
  setLightingProfile(profile: SceneLightingProfile, options?: DeepSpaceLightingOptions): void
  setQuality(quality: RenderQuality): void
  resize(width: number, height: number): void
  dispose(): void
}

export interface SceneOptions {
  initialQuality?: RenderQuality
  onContextLostChange?(lost: boolean): void
}

export function createSceneContext(
  container: HTMLElement, { initialQuality = 'high', onContextLostChange }: SceneOptions = {},
): SceneContext {
  const scene = new THREE.Scene()
  orderSurfacePatches(scene)
  // 背景不再写死纯黑：改由 sky.ts 的 SkyAtmosphere 穹顶（跟随相机、按高度
  // 渐变）覆盖整个视口，scene.background 留空即可（装配点在 render/index.ts）。
  scene.background = null
  // 雾色原先是 0x0a0f1a（偏黑的深蓝），配纯黑背景时不违和；换成渐变天空后，
  // 远处物体被雾"吃掉"时应该融入地面附近的天空色而不是融入黑色，否则地平线
  // 附近会出现一圈发黑的雾边，跟天空的暖橙/浅蓝显得脱节。改成更亮的中蓝灰，
  // 贴近 sky.ts 里地面天顶色（0.3, 0.5, 0.85）与地平线色（0.95, 0.65, 0.4）
  // 的混合观感。密度不动——它是按场景跨度（0~140 km）整定的，只是配色问题。
  const fog = new THREE.FogExp2(FOG_COLOR.getHex(), 0.000006)
  scene.fog = fog

  const renderer = new THREE.WebGLRenderer({
    // 画布本身不开 MSAA：场景画进 postprocessing.ts 的 MSAA 渲染目标，画布只
    // 接收最后一张全屏三角形，默认帧缓冲再开多重采样纯属浪费显存带宽。
    antialias: false,
    depth: false, // 画布只写输出三角形；场景深度由离屏 MSAA 目标持有。
    logarithmicDepthBuffer: true,
    powerPreference: 'high-performance',
  })
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = TONE_MAPPING
  renderer.toneMappingExposure = TONE_MAPPING_EXPOSURE
  let quality = initialQuality
  renderer.setPixelRatio(renderPixelRatio(window.devicePixelRatio, quality))
  // three r185 已弃用 PCFSoftShadowMap（设了也只会告警后回退到 PCF）；新版 PCF
  // 是硬件比较 + Vogel 盘采样，软边宽度由 light.shadow.radius 控制（见 shadowRig.ts）。
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  container.appendChild(renderer.domElement)

  const sun = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY)
  sun.position.copy(SUN_DIRECTION)
  scene.add(sun)
  // target 必须在场景里，matrixWorld 才会随渲染更新，阴影相机才对得准焦点。
  scene.add(sun.target)
  const shadowRig = new ShadowRig(sun, SUN_DIRECTION)

  // 环境光照接管了原来 AmbientLight 的"兜底照亮背光面"职责（且带方向性与天空色），
  // AmbientLight 删除；半球光只留补光量级，给环境贴图照不到的细节一点冷暖分别。
  const fill = new THREE.HemisphereLight(0x668ccf, 0x1a1408, FILL_INTENSITY)
  scene.add(fill)

  const environmentTarget = createEnvironmentTarget(renderer)
  scene.environment = environmentTarget.texture
  scene.environmentIntensity = ENVIRONMENT_INTENSITY
  let steelEnvironmentTarget: THREE.WebGLRenderTarget | undefined

  function steelEnvironment(): THREE.Texture {
    return (steelEnvironmentTarget ??= createEnvironmentTarget(renderer, true)).texture
  }

  function onContextLost(event: Event): void {
    event.preventDefault()
    onContextLostChange?.(true)
  }

  function onContextRestored(): void {
    // Three.js 重建 GPU 状态后，重新生成离屏环境贴图，保留材质引用的纹理对象。
    for (const [target, steel] of [[environmentTarget, false], [steelEnvironmentTarget, true]] as const) {
      if (!target) continue
      const restored = createEnvironmentTarget(renderer, steel)
      renderer.initRenderTarget(target)
      renderer.copyTextureToTexture(restored.texture, target.texture)
      restored.dispose()
    }
    onContextLostChange?.(false)
  }

  renderer.domElement.addEventListener('webglcontextlost', onContextLost)
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored)

  // 深空不采样地球天空贴图，用中性环境光照亮背光面。
  const spaceAmbient = new THREE.AmbientLight(0xffffff, 0.04)
  const spaceBackground = new THREE.Color(0x000000)
  let profile: SceneLightingProfile = 'EARTH_DAY'

  function setLightingProfile(next: SceneLightingProfile, options: DeepSpaceLightingOptions = {}): void {
    profile = next
    if (next === 'DEEP_SPACE') {
      scene.fog = null
      scene.background = spaceBackground
      scene.environment = null
      scene.environmentIntensity = options.environmentIntensity ?? 0.04
      spaceAmbient.intensity = scene.environmentIntensity
      if (spaceAmbient.parent !== scene) scene.add(spaceAmbient)
      sun.color.setHex(0xffffff)
      sun.intensity = options.sunIntensity ?? 3.6
      fill.intensity = options.fillIntensity ?? 0.03
      shadowRig.setSunDirection(options.sunDirection ?? SUN_DIRECTION)
    } else {
      scene.remove(spaceAmbient)
      shadowRig.setSunDirection(SUN_DIRECTION)
      scene.fog = fog
      scene.background = null
      scene.environment = environmentTarget.texture
      setNightMode(next === 'EARTH_NIGHT')
    }
  }

  function setNightMode(night: boolean): void {
    if (profile === 'DEEP_SPACE') return
    profile = night ? 'EARTH_NIGHT' : 'EARTH_DAY'
    sun.color.copy(night ? NIGHT.moonColor : SUN_COLOR)
    sun.intensity = night ? NIGHT.moonIntensity : SUN_INTENSITY
    fill.intensity = night ? NIGHT.fillIntensity : FILL_INTENSITY
    scene.environmentIntensity = night ? NIGHT.environmentIntensity : ENVIRONMENT_INTENSITY
    fog.color.copy(night ? NIGHT.fogColor : FOG_COLOR)
  }

  function setQuality(next: RenderQuality): void {
    quality = next
    const dpr = renderPixelRatio(window.devicePixelRatio, quality)
    if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr)
  }

  function resize(width: number, height: number): void {
    setQuality(quality)
    renderer.setSize(width, height, true)
  }

  function dispose(): void {
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
    renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored)
    scene.remove(sun, sun.target, fill, spaceAmbient)
    scene.environment = null
    environmentTarget.dispose()
    steelEnvironmentTarget?.dispose()
    sun.shadow.dispose()
    renderer.forceContextLoss()
    renderer.dispose()
    if (renderer.domElement.parentElement === container) {
      container.removeChild(renderer.domElement)
    }
  }

  return { scene, renderer, sun, shadowRig, steelEnvironment, setNightMode, setLightingProfile, setQuality, resize, dispose }
}

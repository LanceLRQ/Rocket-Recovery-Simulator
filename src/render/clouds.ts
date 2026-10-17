/**
 * 云层（docs/12 §4 S9）：晴天积云，三层同心球壳（1.9 / 2.15 / 2.4 km）共用一个
 * 密度场——中层覆盖最广、上下两层收窄，侧看时云团中间鼓、上下收，近似积云的
 * 穹顶外形，不用真正的体积光线步进。
 *
 * 网格是一张跟随相机水平移动的极坐标圆盘（内密外疏），顶点着色器按顶点的世界
 * 水平坐标把它压到地球同心球面上：y = h − d²/(S + √(S² − d²))，S = R + h。这是
 * √(S² − d²) − R 的等价改写，避开两个 6.4e6 量级的数相减（float32 下直接相减
 * 误差到米级）。密度场按世界坐标采样，圆盘随相机走、云不跟着走。
 *
 * 地面云影：陆地/海面着色器沿太阳方向把像素投到中层高度，查同一个密度场压暗
 * 漫反射（`cloudShadowChunk`）。共享的 uniform 对象（噪声贴图、风漂移、太阳方向）
 * 是模块级单例：布景随配置重建时新材质直接引用同一份，不用逐个重新接线。
 */

import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { SUN_DIRECTION } from './sky'
import { tileableNoiseTexture } from './textures'

const LAYER_ALTITUDES_M = [1900, 2150, 2400] as const
/** 一张噪声贴图铺满的地面尺寸 (m)：R 通道周期 4 → 云团主尺度 ~4 km，A 通道 ~500 m 细节。 */
const CLOUD_TILE_M = 16_000
/** 圆盘半径 (m)：200 km 高空看到的地平线远在 1600 km 外，云只铺到 600 km，外圈淡出。 */
const CLOUD_DISC_RADIUS_M = 600_000
/** 风：西南风 8 m/s（积云日的典型低层风速），云与地面云影一起漂。 */
const WIND_M_S = new THREE.Vector2(6, -5.3)

export const CLOUD_UNIFORMS = {
  uWorldOffset: WORLD_OFFSET_UNIFORM,
  uCloudNoise: { value: tileableNoiseTexture({ size: 256, seed: 419 }) as THREE.Texture },
  /** 风漂移（噪声贴图坐标），update() 按仿真时间推进，暂停时云也停 */
  uCloudDrift: { value: new THREE.Vector2() },
  uCloudSunDirection: { value: SUN_DIRECTION.clone() },
  /** 地面云影强度：白天 0.45（云影处直射光少一半左右），夜间 0 */
  uCloudShadowStrength: { value: 0.45 },
}

/**
 * GLSL：`cloudNoise(xz)` 返回 0..1 的云密度噪声；`cloudLayerDensity(xz, layer)` 按层
 * 收窄阈值，layer = 0/1/2 自下而上。阈值 0.53 时中层约 30% 覆盖率（晴天积云）。
 */
export const CLOUD_DENSITY_GLSL = /* glsl */ `
uniform sampler2D uCloudNoise;
uniform vec2 uCloudDrift;
uniform vec3 uCloudSunDirection;
uniform float uCloudShadowStrength;

float cloudNoise(vec2 xz) {
  vec2 p = xz / ${CLOUD_TILE_M.toFixed(1)} + uCloudDrift;
  // 细节通道换一个旋转角采样：同一张值噪声贴图的各倍频格子都沿坐标轴，直接叠会
  // 叠出直角块（同海面色块的教训）
  vec2 q = mat2(0.8, 0.6, -0.6, 0.8) * p;
  vec4 a = texture2D(uCloudNoise, p);
  vec4 b = texture2D(uCloudNoise, q * 1.7 + 0.31);
  return a.r * 0.5 + b.g * 0.28 + a.b * 0.14 + b.a * 0.08;
}

float cloudLayerDensity(float n, float layer) {
  float threshold = 0.53 + abs(layer - 1.0) * 0.05;
  return smoothstep(threshold, threshold + 0.09, n);
}
`

/**
 * GLSL 片段（片元着色器里、`diffuseColor` 定好之后）：按云影压暗 `diffuseColor`。
 * 只压漫反射：云影挡的是直射阳光，天光与环境反射照旧。
 */
export function cloudShadowChunk(worldPositionVar: string): string {
  return `
{
  float cloudRise = ${LAYER_ALTITUDES_M[1].toFixed(1)} - ${worldPositionVar}.y;
  vec2 cloudXZ = ${worldPositionVar}.xz + uCloudSunDirection.xz / max(uCloudSunDirection.y, 0.05) * cloudRise;
  float cloudShade = cloudLayerDensity(cloudNoise(cloudXZ), 1.0);
  diffuseColor.rgb *= 1.0 - uCloudShadowStrength * cloudShade;
}
`
}

const CLOUD_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uAltitude;
uniform float uEarthRadius;
uniform vec3 uWorldOffset;
varying vec3 vWorldPosition;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec2 globalXZ = world.xz + uWorldOffset.xz;
  float d2 = dot(globalXZ, globalXZ);
  float shell = uEarthRadius + uAltitude;
  world.y = uAltitude - d2 / (shell + sqrt(max(shell * shell - d2, 0.0))) - uWorldOffset.y;
  vWorldPosition = world.xyz + uWorldOffset;
  gl_Position = projectionMatrix * viewMatrix * world;
  #include <logdepthbuf_vertex>
}
`

const CLOUD_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${CLOUD_DENSITY_GLSL}
uniform vec3 uWorldOffset;
uniform float uLayer;
uniform float uLight;
uniform vec3 uLightColor;
uniform vec3 uHazeColor;
uniform vec2 uDiscCenter;
uniform float uDiscRadius;
varying vec3 vWorldPosition;

void main() {
  #include <logdepthbuf_fragment>
  float n = cloudNoise(vWorldPosition.xz);
  float density = cloudLayerDensity(n, uLayer);
  if (density < 0.01) discard;

  // 迎光面亮、背光面暗：朝太阳方向偏 400 m 再查一次，那边云越厚这里越暗
  float towardSun = cloudNoise(vWorldPosition.xz + normalize(uCloudSunDirection.xz) * 400.0);
  float selfShadow = clamp((towardSun - n) * 4.0 + 0.5, 0.0, 1.0);
  // 云底灰、云顶白（下层接收到的阳光被上层挡掉一部分）
  float height = uLayer * 0.5;
  vec3 lit = mix(vec3(0.62, 0.65, 0.72), vec3(0.97, 0.96, 0.94), height * 0.6 + (1.0 - selfShadow) * 0.4);
  vec3 color = lit * uLightColor * uLight;

  float dist = length(cameraPosition + uWorldOffset - vWorldPosition);
  // 空气透视：远处的云融进地平线的天色
  color = mix(color, uHazeColor, 1.0 - exp(-dist / 90000.0));

  float alpha = density * 0.55;
  // 圆盘外圈淡出；穿云时贴着相机的云片淡掉，免得整屏糊一块白
  alpha *= 1.0 - smoothstep(0.55 * uDiscRadius, uDiscRadius, length(vWorldPosition.xz - uDiscCenter));
  alpha *= smoothstep(60.0, 400.0, dist);
  gl_FragColor = vec4(color, alpha);
}
`

/** 极坐标圆盘：环半径按几何级数增长，中心 150 m 一格、外圈 ~30 km 一格。 */
function buildDiscGeometry(): THREE.BufferGeometry {
  const segments = 96
  const radii = [0]
  for (let r = 150; r < CLOUD_DISC_RADIUS_M; r *= 1.12) radii.push(r)
  radii.push(CLOUD_DISC_RADIUS_M)

  const positions: number[] = []
  for (const r of radii) {
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2
      positions.push(r * Math.cos(a), 0, r * Math.sin(a))
    }
  }
  const index: number[] = []
  for (let ring = 0; ring < radii.length - 1; ring++) {
    for (let s = 0; s < segments; s++) {
      const a = ring * segments + s
      const b = ring * segments + ((s + 1) % segments)
      const c = a + segments
      const d = b + segments
      index.push(a, c, b, b, c, d)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(index)
  return geometry
}

// 白天的天色（地平线色转线性）与夜间的暗蓝：云的空气透视往这里收
const DAY_HAZE = new THREE.Color().setRGB(0.72, 0.8, 0.88, THREE.SRGBColorSpace)
const NIGHT_HAZE = new THREE.Color().setRGB(0.07, 0.1, 0.17, THREE.SRGBColorSpace)
const DAY_LIGHT = new THREE.Color(1, 0.98, 0.95)
const NIGHT_LIGHT = new THREE.Color(0xa9bfff)

export class CloudLayer {
  readonly object = new THREE.Group()

  private readonly geometry: THREE.BufferGeometry
  private readonly layers: { mesh: THREE.Mesh; material: THREE.ShaderMaterial; altitude: number }[] = []

  constructor() {
    this.geometry = buildDiscGeometry()
    LAYER_ALTITUDES_M.forEach((altitude, layer) => {
      const material = new THREE.ShaderMaterial({
        vertexShader: CLOUD_VERTEX_SHADER,
        fragmentShader: CLOUD_FRAGMENT_SHADER,
        uniforms: {
          ...CLOUD_UNIFORMS,
          uAltitude: { value: altitude },
          uEarthRadius: { value: EARTH.equatorialRadius },
          uLayer: { value: layer },
          uLight: { value: 1 },
          uLightColor: { value: DAY_LIGHT.clone() },
          uHazeColor: { value: DAY_HAZE.clone() },
          uDiscCenter: { value: new THREE.Vector2() },
          uDiscRadius: { value: CLOUD_DISC_RADIUS_M },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(this.geometry, material)
      mesh.name = 'cloud-layer'
      // 顶点在着色器里重新落位，几何包围盒不代表实际位置
      mesh.frustumCulled = false
      this.object.add(mesh)
      this.layers.push({ mesh, material, altitude })
    })
  }

  /** 每帧调用一次：风漂移吃仿真时间（暂停时云也停）。 */
  update(simTimeS: number): void {
    CLOUD_UNIFORMS.uCloudDrift.value.copy(WIND_M_S).multiplyScalar(-simTimeS / CLOUD_TILE_M)
  }

  /**
   * 每个视口渲染前调用：圆盘移到相机正下方；三层按相机高度排绘制顺序（远的先画），
   * 并整体排在其他半透明物体（尾焰、粒子）之前——相机与箭体同在云的一侧时
   * （起飞、着陆）尾焰才会正确地叠在云前面。
   */
  updateForCamera(cameraPosition: THREE.Vector3): void {
    for (const { mesh, material, altitude } of this.layers) {
      mesh.position.set(cameraPosition.x, 0, cameraPosition.z)
      ;(material.uniforms.uDiscCenter!.value as THREE.Vector2).set(cameraPosition.x, cameraPosition.z)
      const below = cameraPosition.y < altitude
      // 相机在下方：高层先画；在上方：低层先画
      mesh.renderOrder = -10 + (below ? -altitude : altitude) / 1000
    }
  }

  setNightMode(night: boolean): void {
    for (const { material } of this.layers) {
      material.uniforms.uLight!.value = night ? 0.05 : 1
      ;(material.uniforms.uLightColor!.value as THREE.Color).copy(night ? NIGHT_LIGHT : DAY_LIGHT)
      ;(material.uniforms.uHazeColor!.value as THREE.Color).copy(night ? NIGHT_HAZE : DAY_HAZE)
    }
    CLOUD_UNIFORMS.uCloudShadowStrength.value = night ? 0 : 0.45
  }

  dispose(): void {
    this.geometry.dispose()
    for (const { material } of this.layers) material.dispose()
  }
}

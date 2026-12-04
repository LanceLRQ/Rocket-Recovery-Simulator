/**
 * 云层（docs/12 §4 S9）：晴天积云，三层同心球壳（1.9 / 2.15 / 2.4 km）共用一个
 * 密度场——中层覆盖最广、上下两层收窄，侧看时云团中间鼓、上下收，近似积云的
 * 穹顶外形，不用真正的体积光线步进。
 *
 * 片元按视线与同心球壳的交点采样云场，按星下点切平面上的距离渐隐。相机越高，
 * 云盘覆盖越远，积云逐渐混入大尺度天气云带。
 *
 * 地面云影：陆地/海面着色器沿太阳方向把像素投到中层高度，查同一个密度场压暗
 * 漫反射（`CLOUD_SHADOW_GLSL`）。共享的 uniform 对象（噪声贴图、风漂移、太阳方向）
 * 是模块级单例：布景随配置重建时新材质直接引用同一份，不用逐个重新接线。
 */

import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { EARTH_MESH_SINK_M, SUN_DIRECTION } from './sky'
import { tileableNoiseTexture } from './textures'

const LAYER_ALTITUDES_M = [1900, 2150, 2400] as const
const MAIN_LAYER = 1
/** 一张噪声贴图铺满的地面尺寸 (m)：R 通道周期 4 → 云团主尺度 ~4 km，A 通道 ~500 m 细节。 */
const CLOUD_TILE_M = 16_000
const CLOUD_WEATHER_TILE_M = 1_800_000
const CLOUD_MIN_RADIUS_M = 600_000
const CLOUD_WEATHER_START_M = 15_000
const CLOUD_WEATHER_END_M = 100_000
const CLOUD_DETAIL_CUTOFF_M = 25_000
/** 风：西南风 8 m/s（积云日的典型低层风速），云与地面云影一起漂。 */
const WIND_M_S = new THREE.Vector2(6, -5.3)

export const CLOUD_UNIFORMS = {
  uWorldOffset: WORLD_OFFSET_UNIFORM,
  uCloudNoise: { value: tileableNoiseTexture({ size: 256, seed: 419 }) as THREE.Texture },
  /** 风漂移（噪声贴图坐标），update() 按仿真时间推进，暂停时云也停 */
  uCloudDrift: { value: new THREE.Vector2() },
  uCloudSunDirection: { value: SUN_DIRECTION.clone() },
  uCloudWeatherBlend: { value: 0 },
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
uniform float uCloudWeatherBlend;
uniform float uCloudShadowStrength;

vec4 cloudBandLimit(vec4 cyclesPerPixel) {
  return 1.0 - smoothstep(0.15, 0.65, cyclesPerPixel);
}

float cloudNoise(vec2 xz, vec2 dx, vec2 dy) {
  vec2 p = xz / ${CLOUD_TILE_M.toFixed(1)} + uCloudDrift;
  // 细节通道换一个旋转角采样：同一张值噪声贴图的各倍频格子都沿坐标轴，直接叠会
  // 叠出直角块（同海面色块的教训）
  mat2 detailBasis = mat2(0.8, 0.6, -0.6, 0.8) * 1.7;
  dx /= ${CLOUD_TILE_M.toFixed(1)};
  dy /= ${CLOUD_TILE_M.toFixed(1)};
  vec4 a = textureGrad(uCloudNoise, p, dx, dy);
  vec4 b = textureGrad(uCloudNoise, detailBasis * p + 0.31, detailBasis * dx, detailBasis * dy);
  // 各向异性过滤仍会保留掠射方向的高频对比。按每像素覆盖的周期数逐档去除。
  vec4 detail = cloudBandLimit(length(abs(dx) + abs(dy)) * vec4(4.0, 13.6, 16.0, 54.4));
  return 0.5 + dot((vec4(a.r, b.g, a.b, b.a) - 0.5) * detail, vec4(0.5, 0.28, 0.14, 0.08));
}

float cloudLayerDensity(float n, float layer) {
  float threshold = 0.53 + abs(layer - 1.0) * 0.05;
  return smoothstep(threshold, threshold + 0.09, n);
}
`

/** 在可能剔除相邻片元之前，沿太阳方向投影并计算云影的纹理足迹。 */
export function cloudShadowCoordinates(worldPosition: string): string {
  return `
  float cloudRise = ${LAYER_ALTITUDES_M[MAIN_LAYER].toFixed(1)} - ${worldPosition}.y;
  vec2 cloudXZ = ${worldPosition}.xz + uCloudSunDirection.xz / max(uCloudSunDirection.y, 0.05) * cloudRise;
  vec2 cloudDx = dFdx(cloudXZ);
  vec2 cloudDy = dFdy(cloudXZ);`
}

/** 云影只压漫反射，环境反射与天光沿用原来的照明。 */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
if (uCloudShadowStrength > 0.0 && uCloudWeatherBlend < 1.0) {
  float cloudShade = cloudLayerDensity(cloudNoise(cloudXZ, cloudDx, cloudDy), 1.0);
  diffuseColor.rgb *= 1.0 - uCloudShadowStrength * (1.0 - uCloudWeatherBlend) * cloudShade;
}
`

const CLOUD_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldRay;
varying float vViewZ;

void main() {
  vec3 viewRay = (inverse(projectionMatrix) * vec4(position.xy, 0.0, 1.0)).xyz;
  vWorldRay = transpose(mat3(viewMatrix)) * viewRay;
  vViewZ = viewRay.z;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const CLOUD_FRAGMENT_SHADER = /* glsl */ `
#include <common>
${CLOUD_DENSITY_GLSL}
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
uniform float logDepthBufFC;
#else
uniform mat4 projectionMatrix;
#endif
uniform float uLayer;
uniform float uAltitude;
uniform float uLayerOpacity;
uniform float uCameraAltitude;
uniform vec3 uCameraRelativeToEarth;
uniform float uDiscRadius;
uniform float uLight;
uniform vec3 uLightColor;
uniform vec3 uHazeColor;
varying vec3 vWorldRay;
varying float vViewZ;

// 用较粗的风场扭曲并拉长云带，四档周期覆盖约 30–500 km。
vec2 weatherCloud(vec2 xz, vec2 sunXZ, vec2 dx, vec2 dy) {
  vec2 p = (xz + uCloudDrift * ${CLOUD_TILE_M.toFixed(1)}) / ${CLOUD_WEATHER_TILE_M.toFixed(1)};
  dx /= ${CLOUD_WEATHER_TILE_M.toFixed(1)};
  dy /= ${CLOUD_WEATHER_TILE_M.toFixed(1)};
  vec2 flow = textureGrad(uCloudNoise, p * 0.53 + vec2(0.39, 0.71), dx * 0.53, dy * 0.53).rg - 0.5;
  mat2 rotate = mat2(0.82, 0.57, -0.57, 0.82);
  vec2 stretch = vec2(0.82, 1.85);
  vec2 q = (rotate * (p + flow * 0.44)) * stretch;
  // 风场低频偏移；沿云带的主轴、拉伸比例和球面交点决定采样椭圆。
  dx = (rotate * dx) * stretch;
  dy = (rotate * dy) * stretch;
  vec4 weights = vec4(0.41, 0.32, 0.19, 0.08)
    * cloudBandLimit(length(abs(dx) + abs(dy)) * vec4(4.0, 8.0, 16.0, 32.0));
  float n = 0.5 + dot(textureGrad(uCloudNoise, q, dx, dy) - 0.5, weights);
  if (n <= 0.46 && uCloudWeatherBlend == 1.0) discard;
  vec2 lightOffset = (rotate * sunXZ) * stretch * (32000.0 / ${CLOUD_WEATHER_TILE_M.toFixed(1)});
  float towardSun = 0.5 + dot(textureGrad(uCloudNoise, q + lightOffset, dx, dy) - 0.5, weights);
  return vec2(smoothstep(0.46, 0.70, n), clamp((towardSun - n) * 3.0 + 0.5, 0.0, 1.0));
}

void main() {
  // 使用球心相对的 km 坐标，并用稳定的近根公式处理贴近云层时的差值。
  const float earthRadius = ${EARTH.equatorialRadius / 1000};
  // 屏幕三角形上线性变化的视线只需求导一次，在任何非一致分支之前取值。
  vec3 rayDx = dFdx(vWorldRay);
  vec3 rayDy = dFdy(vWorldRay);
  float invLength = inversesqrt(dot(vWorldRay, vWorldRay));
  vec3 viewDir = vWorldRay * invLength;
  vec3 eye = uCameraRelativeToEarth;
  float cameraRadius = earthRadius + 0.001 * uCameraAltitude;
  float shell = earthRadius + 0.001 * uAltitude;
  float closestT = -dot(eye, viewDir);
  float impact = length(cross(eye, viewDir));
  bool inside = uCameraAltitude < uAltitude;
  if (impact >= shell || (!inside && closestT <= 0.0)) discard;
  // 壳内向下看的第二交点在地球背面。壳外取的近交点始终早于地表。
  if (inside && closestT > 0.0 && impact < earthRadius - ${EARTH_MESH_SINK_M / 1000}) discard;
  float halfChord = sqrt((shell - impact) * (shell + impact));
  float radiusDelta = 0.001 * (uCameraAltitude - uAltitude) * (cameraRadius + shell);
  float nearT = radiusDelta / max(closestT + halfChord, 0.001);
  float farT = closestT >= 0.0 ? closestT + halfChord : -radiusDelta / max(halfChord - closestT, 0.001);
  float distanceKm = clamp(inside ? farT : nearT, 0.0, cameraRadius + shell);
  vec3 cloudPoint = eye + viewDir * distanceKm;
  float dist = distanceKm * 1000.0;
  float discDistance = distanceKm * impact / cameraRadius * 1000.0;
  float viewCos = (inside ? -halfChord : halfChord) / shell;
  float edge = mix(1.0, smoothstep(0.015, 0.10, abs(viewCos)), smoothstep(5000.0, 40000.0, dist));
  edge *= (1.0 - smoothstep(0.82 * uDiscRadius, uDiscRadius, discDistance)) * smoothstep(60.0, 400.0, dist);
  if (edge * uLayerOpacity <= 0.0) discard;

  // P = eye + t D，球面切平面约束 dot(P,dP)=0。沿 D 的归一化导数项相消。
  float radialDot = (inside ? 1.0 : -1.0) * max(halfChord, 0.001);
  vec2 dx = (rayDx.xz - viewDir.xz * (dot(cloudPoint, rayDx) / radialDot)) * (dist * invLength);
  vec2 dy = (rayDy.xz - viewDir.xz * (dot(cloudPoint, rayDy) / radialDot)) * (dist * invLength);
  vec2 xz = cloudPoint.xz * 1000.0;
  vec2 sunXZ = normalize(uCloudSunDirection.xz);
  vec2 field = vec2(0.0);
  // 每次绘制共用同一混合系数，低空和 100 km 以上各自只采样所需的云场。
  if (uCloudWeatherBlend < 1.0) {
    float n = cloudNoise(xz, dx, dy);
    float density = cloudLayerDensity(n, uLayer);
    if (density == 0.0 && (uCloudWeatherBlend == 0.0 || uLayer != ${MAIN_LAYER.toFixed(1)})) discard;
    float towardSun = cloudNoise(xz + sunXZ * 400.0, dx, dy);
    field = vec2(density, clamp((towardSun - n) * 4.0 + 0.5, 0.0, 1.0));
  }
  if (uCloudWeatherBlend > 0.0 && uLayer == ${MAIN_LAYER.toFixed(1)}) {
    field = mix(field, weatherCloud(xz, sunXZ, dx, dy), uCloudWeatherBlend);
  }
  if (field.x <= 0.0) discard;

  vec3 up = normalize(cloudPoint);
  float sunElevation = dot(up, uCloudSunDirection);
  float sunlight = mix(0.16, 1.0, smoothstep(-0.06, 0.45, sunElevation));
  float lit = mix(uLayer * 0.5, 1.0, uCloudWeatherBlend) * 0.6 + (1.0 - field.y) * 0.4;
  vec3 color = mix(vec3(0.40, 0.46, 0.57), vec3(0.91, 0.92, 0.94), lit) * uLightColor * (uLight * sunlight);
  float airMass = min(dist / 90000.0, 0.19 / (abs(viewCos) + 0.07));
  float towardSun = max(dot(viewDir, uCloudSunDirection), 0.0);
  vec3 haze = uHazeColor * mix(0.55, 1.0, sunlight) * mix(vec3(0.71, 0.83, 1.0), vec3(1.0), towardSun);
  color = mix(color, haze, 1.0 - exp(-airMass));

  float alpha = field.x * mix(0.55, 0.80, uCloudWeatherBlend) * uLayerOpacity * edge;
  float viewDepth = -vViewZ * invLength * dist;
  #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
    gl_FragDepth = log2(1.0 + viewDepth) * logDepthBufFC * 0.5;
  #else
    vec4 cloudClip = projectionMatrix * vec4(0.0, 0.0, -viewDepth, 1.0);
    gl_FragDepth = 0.5 + 0.5 * cloudClip.z / cloudClip.w;
  #endif
  gl_FragColor = vec4(color, alpha);
}
`

// 白天的天色（地平线色转线性）与夜间的暗蓝：云的空气透视往这里收
const DAY_HAZE = new THREE.Color().setRGB(0.72, 0.8, 0.88, THREE.SRGBColorSpace)
const NIGHT_HAZE = new THREE.Color().setRGB(0.07, 0.1, 0.17, THREE.SRGBColorSpace)
const DAY_LIGHT = new THREE.Color(1, 0.98, 0.95)
const NIGHT_LIGHT = new THREE.Color(0xa9bfff)

export class CloudLayer {
  readonly object = new THREE.Group()

  private readonly geometry = new THREE.BufferGeometry().setAttribute(
    'position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
  )
  private readonly layers: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = []
  private readonly cameraRelativeToEarth = { value: new THREE.Vector3(0, EARTH.equatorialRadius / 1000, 0) }
  private readonly discRadius = { value: CLOUD_MIN_RADIUS_M }
  private readonly cameraAltitude = { value: 0 }

  constructor() {
    LAYER_ALTITUDES_M.forEach((altitude, layer) => {
      const material = new THREE.ShaderMaterial({
        vertexShader: CLOUD_VERTEX_SHADER,
        fragmentShader: CLOUD_FRAGMENT_SHADER,
        uniforms: {
          ...CLOUD_UNIFORMS,
          uAltitude: { value: altitude },
          uLayer: { value: layer },
          uLayerOpacity: { value: 1 },
          uCameraAltitude: this.cameraAltitude,
          uCameraRelativeToEarth: this.cameraRelativeToEarth,
          uLight: { value: 1 },
          uLightColor: { value: DAY_LIGHT.clone() },
          uHazeColor: { value: DAY_HAZE.clone() },
          uDiscRadius: this.discRadius,
        },
        transparent: true,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(this.geometry, material)
      mesh.name = 'cloud-layer'
      // 屏幕三角形的像素测试由云壳交点决定。
      mesh.frustumCulled = false
      this.object.add(mesh)
      this.layers.push(mesh)
    })
  }

  /** 每帧调用一次：风漂移吃仿真时间（暂停时云也停）。 */
  update(simTimeS: number): void {
    CLOUD_UNIFORMS.uCloudDrift.value.copy(WIND_M_S).multiplyScalar(-simTimeS / CLOUD_TILE_M)
  }

  /**
   * 每个视口使用自己的球面高度与地平线。远处云层先画，三层都排在尾焰前。
   */
  updateForCamera(cameraPosition: THREE.Vector3, earthCenterY = -EARTH.equatorialRadius): void {
    const radius = EARTH.equatorialRadius
    const eye = this.cameraRelativeToEarth.value.copy(cameraPosition)
    eye.y -= earthCenterY
    const cameraRadius = eye.length()
    eye.multiplyScalar(0.001)
    const altitude = cameraRadius - radius
    this.cameraAltitude.value = altitude

    const horizon = radius * Math.sqrt(Math.max(0, 1 - (radius / cameraRadius) ** 2))
    this.discRadius.value = THREE.MathUtils.clamp(horizon * 1.2, CLOUD_MIN_RADIUS_M, radius * 0.98)
    const { smoothstep } = THREE.MathUtils
    CLOUD_UNIFORMS.uCloudWeatherBlend.value = smoothstep(altitude, CLOUD_WEATHER_START_M, CLOUD_WEATHER_END_M)
    const detailedOpacity = 1 - smoothstep(altitude, CLOUD_WEATHER_START_M, CLOUD_DETAIL_CUTOFF_M)
    for (let i = 0; i < this.layers.length; i++) {
      const mesh = this.layers[i]!
      mesh.visible = i === MAIN_LAYER || altitude <= CLOUD_DETAIL_CUTOFF_M
      mesh.material.uniforms.uLayerOpacity!.value = i === MAIN_LAYER ? 1 : detailedOpacity
      mesh.renderOrder = -10 - Math.abs(altitude - LAYER_ALTITUDES_M[i]!) / 1000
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

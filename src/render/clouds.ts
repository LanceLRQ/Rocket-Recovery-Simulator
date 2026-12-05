/**
 * 云层（docs/12 §4 S9）：晴天积云，三层同心球壳（1.9 / 2.15 / 2.4 km）共用一个
 * 密度场——中层覆盖最广、上下两层收窄，侧看时云团中间鼓、上下收，近似积云的
 * 穹顶外形，不用真正的体积光线步进。
 *
 * 一个全屏三角形按视线与各球壳的交点采样并合成云场，按星下点切平面上的距离渐隐。
 * 相机越高，云盘覆盖越远，积云逐渐混入大尺度天气云带。
 *
 * 地面云影：陆地/海面着色器沿太阳方向把像素投到中层高度，查同一个密度场压暗
 * 漫反射（`CLOUD_SHADOW_GLSL`）。共享的 uniform 对象（噪声贴图、风漂移、太阳方向）
 * 是模块级单例：布景随配置重建时新材质直接引用同一份，不用逐个重新接线。
 */

import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { EARTH_MESH_SINK_M, SUN_DIRECTION } from './sky'
import { cloudNoiseTexture, hash2 } from './textures'

const LAYER_ALTITUDES_M = [1900, 2150, 2400] as const
const MAIN_LAYER = 1
/** 主采样尺度 (m)：R 通道周期 4，云团主尺度约 4.5 km。 */
const CLOUD_TILE_M = 18_000
const CLOUD_WEATHER_TILE_M = 1_800_000
const CLOUD_MIN_RADIUS_M = 600_000
const CLOUD_WEATHER_START_M = 15_000
const CLOUD_WEATHER_END_M = 100_000
const CLOUD_DETAIL_CUTOFF_M = 25_000
/** 风：西南风 8 m/s（积云日的典型低层风速），云与地面云影一起漂。 */
const WIND_M_S = new THREE.Vector2(6, -5.3)

export const CLOUD_UNIFORMS = {
  uWorldOffset: WORLD_OFFSET_UNIFORM,
  uCloudNoise: { value: cloudNoiseTexture({ size: 256, seed: 419 }) },
  uCloudSeedOffset: { value: new THREE.Vector2() },
  uCloudCoverageBias: { value: 0 },
  /** 风漂移（噪声贴图坐标），update() 按仿真时间推进，暂停时云也停 */
  uCloudDrift: { value: new THREE.Vector2() },
  uCloudSunDirection: { value: SUN_DIRECTION.clone() },
  uCloudWeatherBlend: { value: 0 },
  /** 地面云影强度：白天 0.45（云影处直射光少一半左右），夜间 0 */
  uCloudShadowStrength: { value: 0.45 },
}

/**
 * GLSL：`cloudNoise(xz)` 返回 0..1 的云密度噪声；`cloudLayerDensity(xz, layer)` 按层
 * 收窄阈值，layer = 0/1/2 自下而上。中层覆盖最广，上下层保留较密的云团。
 */
export const CLOUD_DENSITY_GLSL = /* glsl */ `
uniform sampler2D uCloudNoise;
uniform vec2 uCloudSeedOffset;
uniform float uCloudCoverageBias;
uniform vec2 uCloudDrift;
uniform vec3 uCloudSunDirection;
uniform float uCloudWeatherBlend;
uniform float uCloudShadowStrength;

vec4 cloudBandLimit(vec4 cyclesPerPixel) {
  return 1.0 - smoothstep(0.15, 0.65, cyclesPerPixel);
}

float cloudNoise(vec2 xz, vec2 dx, vec2 dy) {
  xz += uCloudSeedOffset + uCloudDrift * ${CLOUD_TILE_M.toFixed(1)};
  const mat2 macroBasis = mat2(0.8910, 0.4540, -0.4540, 0.8910) / 140000.0;
  vec2 macro = textureGrad(uCloudNoise, macroBasis * xz, macroBasis * dx, macroBasis * dy).rg;
  float macroCoverage = mix(0.78, 1.18, smoothstep(0.27, 0.76, mix(macro.r, macro.g, 0.28)));
  vec2 warp = (macro - vec2(0.52, 0.58)) * 5200.0;

  const float tileA = ${CLOUD_TILE_M.toFixed(1)};
  // 尺度比为黄金分割，第二组再旋转 53°，避免大范围出现共同的平铺网格。
  const mat2 basisB = mat2(0.601815, 0.798636, -0.798636, 0.601815) / (tileA * 1.61803399);
  vec2 dxA = dx / tileA;
  vec2 dyA = dy / tileA;
  vec2 dxB = basisB * dx;
  vec2 dyB = basisB * dy;
  vec4 a = textureGrad(uCloudNoise, (xz + warp) / tileA, dxA, dyA);
  vec4 b = textureGrad(uCloudNoise, basisB * (xz - warp * 0.6) + vec2(0.37, 0.71), dxB, dyB);
  float footprintA = length(abs(dxA) + abs(dyA));
  float footprintB = length(abs(dxB) + abs(dyB));
  vec4 detail = cloudBandLimit(vec4(footprintA * 4.0, footprintB * 4.0, footprintB * 8.0, footprintA * 16.0));
  float fluff = cloudBandLimit(vec4(footprintB * 32.0)).x * (b.a - 0.58);
  float shape = dot((vec4(a.r, b.r, b.g, a.b) - vec4(0.52, 0.52, 0.58, 0.53)) * detail,
    vec4(0.43, 0.25, 0.19, 0.08)) + fluff * 0.05;
  return 0.5 + shape * macroCoverage + (macroCoverage - 1.0) * 0.23 * max(detail.x, detail.y);
}

float cloudLayerDensity(float n, float layer) {
  float threshold = 0.51 + abs(layer - 1.0) * 0.04 - uCloudCoverageBias;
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
uniform float uDetailOpacity;
uniform float uCameraAltitude;
uniform vec3 uCameraRelativeToEarth;
uniform float uDiscRadius;
uniform float uLight;
uniform vec3 uLightColor;
uniform vec3 uHazeColor;
varying vec3 vWorldRay;
varying float vViewZ;

// 用较粗的风场扭曲并拉长云带，四档周期覆盖约 30–500 km。
vec2 weatherCloud(vec2 xz, vec2 dx, vec2 dy) {
  vec2 p = (xz + uCloudSeedOffset + uCloudDrift * ${CLOUD_TILE_M.toFixed(1)}) / ${CLOUD_WEATHER_TILE_M.toFixed(1)};
  dx /= ${CLOUD_WEATHER_TILE_M.toFixed(1)};
  dy /= ${CLOUD_WEATHER_TILE_M.toFixed(1)};
  vec2 flow = textureGrad(uCloudNoise, p * 0.53 + vec2(0.39, 0.71), dx * 0.53, dy * 0.53).rg - 0.5;
  mat2 rotate = mat2(0.82, 0.57, -0.57, 0.82);
  vec2 stretch = vec2(0.82, 1.85);
  vec2 q = (rotate * (p + flow * 0.21)) * stretch;
  // 风场低频偏移；沿云带的主轴、拉伸比例和球面交点决定采样椭圆。
  dx = (rotate * dx) * stretch;
  dy = (rotate * dy) * stretch;
  const mat2 secondaryBasis = mat2(0.743145, -0.669131, 0.669131, 0.743145) * 0.70710678;
  vec4 a = textureGrad(uCloudNoise, q, dx, dy);
  vec4 b = textureGrad(uCloudNoise, secondaryBasis * q + vec2(0.47, 0.19), secondaryBasis * dx, secondaryBasis * dy);
  vec4 weights = vec4(0.41, 0.32, 0.19, 0.08)
    * cloudBandLimit(length(abs(dx) + abs(dy)) * vec4(4.0, 8.0, 16.0, 32.0));
  float n = 0.5 + dot(mix(a, b, 0.33) - vec4(0.52, 0.58, 0.53, 0.58), weights) + uCloudCoverageBias;
  return vec2(smoothstep(0.46, 0.68, n), smoothstep(0.46, 0.69, n));
}

const float earthRadius = ${EARTH.equatorialRadius / 1000};
const vec3 layerAltitudes = vec3(${LAYER_ALTITUDES_M.map(altitude => altitude.toFixed(1)).join(', ')});

struct CloudRay {
  vec3 eye;
  vec3 viewDir;
  vec3 dx;
  vec3 dy;
  float invLength;
  float cameraRadius;
  float closestT;
  float impact;
  bool hitsEarth;
};

void compositeLayer(int layer, CloudRay ray, inout vec4 accum, inout float nearestDist) {
  float altitude = layerAltitudes[layer];
  bool mainLayer = layer == ${MAIN_LAYER};
  float layerOpacity = mainLayer ? 1.0 : uDetailOpacity;
  float shell = earthRadius + 0.001 * altitude;
  bool inside = uCameraAltitude < altitude;
  // 壳内向下看的第二交点在地球背面。壳外取的近交点始终早于地表。
  if (ray.impact >= shell || (inside ? ray.hitsEarth : ray.closestT <= 0.0)) return;
  // 使用球心相对的 km 坐标，并用稳定的近根公式处理贴近云层时的差值。
  float halfChord = sqrt((shell - ray.impact) * (shell + ray.impact));
  float radiusDelta = 0.001 * (uCameraAltitude - altitude) * (ray.cameraRadius + shell);
  float nearT = radiusDelta / max(ray.closestT + halfChord, 0.001);
  float farT = ray.closestT >= 0.0 ? ray.closestT + halfChord : -radiusDelta / max(halfChord - ray.closestT, 0.001);
  float distanceKm = clamp(inside ? farT : nearT, 0.0, ray.cameraRadius + shell);
  vec3 cloudPoint = ray.eye + ray.viewDir * distanceKm;
  float dist = distanceKm * 1000.0;
  float discDistance = distanceKm * ray.impact / ray.cameraRadius * 1000.0;
  float viewCos = (inside ? -halfChord : halfChord) / shell;
  float edge = mix(1.0, smoothstep(0.015, 0.10, abs(viewCos)), smoothstep(5000.0, 40000.0, dist));
  edge *= (1.0 - smoothstep(0.82 * uDiscRadius, uDiscRadius, discDistance)) * smoothstep(60.0, 400.0, dist);
  if (edge * layerOpacity <= 0.0) return;

  // P = eye + t D，球面切平面约束 dot(P,dP)=0。沿 D 的归一化导数项相消。
  float radialDot = (inside ? 1.0 : -1.0) * max(halfChord, 0.001);
  vec2 dx = (ray.dx.xz - ray.viewDir.xz * (dot(cloudPoint, ray.dx) / radialDot)) * (dist * ray.invLength);
  vec2 dy = (ray.dy.xz - ray.viewDir.xz * (dot(cloudPoint, ray.dy) / radialDot)) * (dist * ray.invLength);
  vec2 xz = cloudPoint.xz * 1000.0;
  // 顺风切变只移动上下层，中层仍和地面云影对齐。
  xz -= (float(layer) - 1.0) * 220.0 * normalize(vec2(${WIND_M_S.x.toFixed(1)}, ${WIND_M_S.y.toFixed(1)}));
  vec2 field = vec2(0.0);
  // 每次绘制共用同一混合系数，低空和 100 km 以上各自只采样所需的云场。
  if (uCloudWeatherBlend < 1.0) {
    float n = cloudNoise(xz, dx, dy);
    float density = cloudLayerDensity(n, float(layer));
    if (density == 0.0 && (uCloudWeatherBlend == 0.0 || !mainLayer)) return;
    field = vec2(density, smoothstep(0.51, 0.75, n + uCloudCoverageBias));
  }
  if (mainLayer && uCloudWeatherBlend > 0.0) {
    field = mix(field, weatherCloud(xz, dx, dy), uCloudWeatherBlend);
  }
  if (field.x <= 0.0) return;

  vec3 up = normalize(cloudPoint);
  float sunElevation = dot(up, uCloudSunDirection);
  float sunlight = mix(0.16, 1.0, smoothstep(-0.06, 0.45, sunElevation));
  float lit = mix(float(layer) * 0.5, 1.0, uCloudWeatherBlend) * 0.6 + (1.0 - field.y) * 0.4;
  vec3 color = mix(vec3(0.40, 0.46, 0.57), vec3(0.91, 0.92, 0.94), lit) * uLightColor * (uLight * sunlight);
  float airMass = min(dist / 90000.0, 0.19 / (abs(viewCos) + 0.07));
  float towardSun = max(dot(ray.viewDir, uCloudSunDirection), 0.0);
  float rim = smoothstep(0.02, 0.22, field.x) * (1.0 - smoothstep(0.28, 0.86, field.x));
  color += uLightColor * (0.45 * pow(towardSun, 6.0) * rim * sunlight * uLight);
  vec3 haze = uHazeColor * mix(0.55, 1.0, sunlight) * mix(vec3(0.71, 0.83, 1.0), vec3(1.0), towardSun);
  color = mix(color, haze, 1.0 - exp(-airMass));

  float alpha = field.x * mix(0.55, 0.80, uCloudWeatherBlend) * layerOpacity * edge;
  accum = vec4(color * alpha, alpha) + accum * (1.0 - alpha);
  nearestDist = min(nearestDist, dist);
}

void main() {
  // 全屏三角形的视线导数在任何非一致分支之前计算，由三个球壳复用。
  vec3 rayDx = dFdx(vWorldRay);
  vec3 rayDy = dFdy(vWorldRay);
  float invLength = inversesqrt(dot(vWorldRay, vWorldRay));
  vec3 viewDir = vWorldRay * invLength;
  vec3 eye = uCameraRelativeToEarth;
  float cameraRadius = earthRadius + 0.001 * uCameraAltitude;
  float closestT = -dot(eye, viewDir);
  float impact = length(cross(eye, viewDir));
  const float shellMax = earthRadius + 0.001 * layerAltitudes.z;
  bool hitsEarth = closestT > 0.0 && impact < earthRadius - ${EARTH_MESH_SINK_M / 1000};
  if (impact >= shellMax || (uCameraAltitude >= layerAltitudes.z && closestT <= 0.0)
      || (uCameraAltitude < layerAltitudes.x && hitsEarth)) discard;

  CloudRay ray = CloudRay(eye, viewDir, rayDx, rayDy, invLength, cameraRadius, closestT, impact, hitsEarth);
  vec4 accum = vec4(0.0);
  float nearestDist = (cameraRadius + shellMax) * 1000.0;
  if (uDetailOpacity <= 0.001) {
    compositeLayer(${MAIN_LAYER}, ray, accum, nearestDist);
  } else {
    // 沿用按球面海拔距离排序的规则。中层最近时，先合成外侧两层。
    ivec3 backToFront = uCameraAltitude < layerAltitudes.y ? ivec3(2, 1, 0) : ivec3(0, 1, 2);
    if (uCameraAltitude >= 0.5 * (layerAltitudes.x + layerAltitudes.y)
        && uCameraAltitude < 0.5 * (layerAltitudes.y + layerAltitudes.z)) {
      backToFront.yz = backToFront.zy;
    }
    for (int i = 0; i < 3; ++i) compositeLayer(backToFront[i], ray, accum, nearestDist);
  }
  if (accum.a <= 1e-4) discard;

  float viewDepth = -vViewZ * invLength * nearestDist;
  #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
    gl_FragDepth = log2(1.0 + viewDepth) * logDepthBufFC * 0.5;
  #else
    vec4 cloudClip = projectionMatrix * vec4(0.0, 0.0, -viewDepth, 1.0);
    gl_FragDepth = 0.5 + 0.5 * cloudClip.z / cloudClip.w;
  #endif
  gl_FragColor = accum;
}
`

// 白天的天色（地平线色转线性）与夜间的暗蓝：云的空气透视往这里收
const DAY_HAZE = new THREE.Color().setRGB(0.72, 0.8, 0.88, THREE.SRGBColorSpace)
const NIGHT_HAZE = new THREE.Color().setRGB(0.07, 0.1, 0.17, THREE.SRGBColorSpace)
const DAY_LIGHT = new THREE.Color(1, 0.98, 0.95)
const NIGHT_LIGHT = new THREE.Color(0xa9bfff)

export class CloudLayer {
  readonly object = new THREE.Group()

  private readonly uniforms = {
    ...CLOUD_UNIFORMS,
    uDetailOpacity: { value: 1 },
    uCameraAltitude: { value: 0 },
    uCameraRelativeToEarth: { value: new THREE.Vector3(0, EARTH.equatorialRadius / 1000, 0) },
    uLight: { value: 1 },
    uLightColor: { value: DAY_LIGHT.clone() },
    uHazeColor: { value: DAY_HAZE.clone() },
    uDiscRadius: { value: CLOUD_MIN_RADIUS_M },
  }
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>

  constructor() {
    const geometry = new THREE.BufferGeometry().setAttribute(
      'position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    )
    const material = new THREE.ShaderMaterial({
      vertexShader: CLOUD_VERTEX_SHADER,
      fragmentShader: CLOUD_FRAGMENT_SHADER,
      uniforms: this.uniforms,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
    })
    this.mesh = new THREE.Mesh(geometry, material)
    this.mesh.name = 'cloud-layer'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -10
    this.object.add(this.mesh)
  }

  /** 只更新共享云场参数，地表云影与三个云壳同时换到同一位置。 */
  randomize(seed = Math.floor(Math.random() * 0x1_0000_0000)): void {
    CLOUD_UNIFORMS.uCloudSeedOffset.value.set(
      (hash2(0, 0, seed) * 2 - 1) * 900_000,
      (hash2(1, 0, seed) * 2 - 1) * 900_000,
    )
    CLOUD_UNIFORMS.uCloudCoverageBias.value = -0.03 + hash2(0, 1, seed) * 0.065
  }

  /** 每帧调用一次：风漂移吃仿真时间（暂停时云也停）。 */
  update(simTimeS: number): void {
    CLOUD_UNIFORMS.uCloudDrift.value.copy(WIND_M_S).multiplyScalar(-simTimeS / CLOUD_TILE_M)
  }

  /**
   * 每个视口使用自己的球面高度与地平线。云层在尾焰前合成。
   */
  updateForCamera(cameraPosition: THREE.Vector3, earthCenterY = -EARTH.equatorialRadius): void {
    const radius = EARTH.equatorialRadius
    const eye = this.uniforms.uCameraRelativeToEarth.value.copy(cameraPosition)
    eye.y -= earthCenterY
    const cameraRadius = eye.length()
    eye.multiplyScalar(0.001)
    const altitude = cameraRadius - radius
    this.uniforms.uCameraAltitude.value = altitude

    const horizon = radius * Math.sqrt(Math.max(0, 1 - (radius / cameraRadius) ** 2))
    this.uniforms.uDiscRadius.value = THREE.MathUtils.clamp(horizon * 1.2, CLOUD_MIN_RADIUS_M, radius * 0.98)
    const { smoothstep } = THREE.MathUtils
    CLOUD_UNIFORMS.uCloudWeatherBlend.value = smoothstep(altitude, CLOUD_WEATHER_START_M, CLOUD_WEATHER_END_M)
    this.uniforms.uDetailOpacity.value = 1 - smoothstep(altitude, CLOUD_WEATHER_START_M, CLOUD_DETAIL_CUTOFF_M)
  }

  setNightMode(night: boolean): void {
    this.uniforms.uLight.value = night ? 0.05 : 1
    this.uniforms.uLightColor.value.copy(night ? NIGHT_LIGHT : DAY_LIGHT)
    this.uniforms.uHazeColor.value.copy(night ? NIGHT_HAZE : DAY_HAZE)
    CLOUD_UNIFORMS.uCloudShadowStrength.value = night ? 0 : 0.45
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}

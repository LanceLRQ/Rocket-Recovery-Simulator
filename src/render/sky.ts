/** 地球中心相对坐标下的单次大气散射。背景、星点和日月盘共用一个全屏三角形。 */

import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'

export interface SkyColor {
  r: number
  g: number
  b: number
}

/**
 * 太阳方向（单位向量，指向太阳；Three 坐标 +X 东、+Y 上、−Z 北）。高度角约 29°，
 * 从东偏南照来。光照（scene.ts）、天空太阳盘、云层迎光面与地面云影共用这一个。
 */
export const SUN_DIRECTION = new THREE.Vector3(1, 0.6, 0.4).normalize()

/** 背景球面下沉 20 m，局部地表和海面覆盖在它上方。 */
export const EARTH_MESH_SINK_M = 20

/** Rayleigh 密度标高 (m)，海平面附近密度剖面的单指数近似。 */
export const ATMOSPHERE_SCALE_HEIGHT_M = 8_500

/** 环境贴图使用的晴天天顶和地平线 sRGB 配色。 */
const GROUND_ZENITH: SkyColor = { r: 0.3, g: 0.5, b: 0.85 }
const GROUND_HORIZON: SkyColor = { r: 0.72, g: 0.8, b: 0.88 }
const SPACE_COLOR: SkyColor = { r: 0.01, g: 0.01, b: 0.02 }
export const SKY_SPACE_COLOR = new THREE.Color().setRGB(SPACE_COLOR.r, SPACE_COLOR.g, SPACE_COLOR.b, THREE.SRGBColorSpace)

function lerpColor(a: SkyColor, b: SkyColor, t: number): SkyColor {
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t }
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x))
}

/**
 * 大气浓度因子：地面为 1，随高度指数衰减趋于 0。
 * 负高度（数值噪声或相机稍稍插到地表以下）钳到 0 处理，不外推出 >1。
 */
export function atmosphereDensityFactor(altitudeM: number): number {
  const h = Math.max(0, altitudeM)
  return Math.exp(-h / ATMOSPHERE_SCALE_HEIGHT_M)
}

/** 环境贴图中地平线配色随仰角的衰减指数。 */
export const HORIZON_FALLOFF_EXPONENT = 6

/** 兼容的 sRGB 天空配色函数，供环境贴图使用。 */
export function skyColorAtAltitude(altitudeM: number, viewDirDotUp: number): SkyColor {
  const density = atmosphereDensityFactor(altitudeM)
  const zenith = lerpColor(SPACE_COLOR, GROUND_ZENITH, density)
  const horizon = lerpColor(SPACE_COLOR, GROUND_HORIZON, density)
  const horizonWeight = Math.pow(1 - clamp01(Math.abs(viewDirDotUp)), HORIZON_FALLOFF_EXPONENT)
  return lerpColor(zenith, horizon, horizonWeight)
}

const GLOW_FADE_START_M = 60_000
const GLOW_FADE_END_M = 200_000

/** 兼容旧调用方的高度可见度曲线 [0, 1]。 */
export function glowVisibility(altitudeM: number): number {
  return smoothstep(GLOW_FADE_START_M, GLOW_FADE_END_M, altitudeM)
}

const STAR_FADE_START_M = 20_000
const STAR_FADE_END_M = 90_000

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/** 星点的高度淡入曲线 [0, 1]。 */
export function starVisibility(altitudeM: number): number {
  return smoothstep(STAR_FADE_START_M, STAR_FADE_END_M, altitudeM)
}

/** 天空、散射和星点在线性 HDR 场景缓冲中的亮度上限，低于 Bloom 阈值。 */
export const SKY_MAX_LUMINANCE = 0.68

const SKY_VERTEX_SHADER = /* glsl */ `
uniform mat4 uProjectionInverse;
varying vec3 vViewDir;

void main() {
  vec3 viewRay = (uProjectionInverse * vec4(position.xy, 0.0, 1.0)).xyz;
  // 只取相机的旋转，保持视线方向与世界平移无关。
  vViewDir = transpose(mat3(viewMatrix)) * viewRay;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

/** 地球掠射边缘与天空使用同一套散射积分和亮度曲线。 */
export const ATMOSPHERE_SCATTER_GLSL = /* glsl */ `
// 使用 km 及 km⁻¹，视线和光照方向都在世界坐标系中。
const float EARTH_RADIUS = ${EARTH.equatorialRadius / 1000};
const float ATMOSPHERE_RADIUS = EARTH_RADIUS + 110.0;
const vec2 SCALE_HEIGHTS = vec2(${ATMOSPHERE_SCALE_HEIGHT_M / 1000}, 1.2);
const int SAMPLE_COUNT = 8;
const vec3 RAYLEIGH_SCATTERING = vec3(0.0058, 0.0135, 0.0331);
const vec3 RAYLEIGH_EXTINCTION = (RAYLEIGH_SCATTERING + 0.015) * 0.5;
const float MIE_SCATTERING = 0.014;
const float MIE_EXTINCTION = 0.018;

float rayleighPhaseAt(float sunCos) {
  return 0.0596831 * (1.0 + sunCos * sunCos); // 3 / (16π)
}

vec3 atmosphereLight(vec3 radiance, float maxLuminance, float night) {
  vec3 nightTint = mix(vec3(1.0), vec3(0.012, 0.02, 0.045), night);
  return maxLuminance * (1.0 - exp(-26.0 * radiance)) * nightTint;
}

vec3 scatterAtmosphere(
  vec3 origin, float radius, vec3 viewDir, vec3 sunDirection, float sunCos,
  out vec3 viewTransmittance, out bool hitsEarth
) {
  float closestT = -dot(origin, viewDir);
  float impact = length(cross(origin, viewDir));
  hitsEarth = closestT > 0.0 && impact < EARTH_RADIUS;
  viewTransmittance = vec3(1.0);
  if (impact >= ATMOSPHERE_RADIUS) return vec3(0.0);

  float halfChord = sqrt((ATMOSPHERE_RADIUS - impact) * (ATMOSPHERE_RADIUS + impact));
  float startT = max(0.0, closestT - halfChord);
  float endT = closestT + halfChord;
  if (hitsEarth) {
    // 稳定形式的近根，避免贴地时两个近似相等的距离相减。
    float groundHalfChord = sqrt(max(0.0, (EARTH_RADIUS - impact) * (EARTH_RADIUS + impact)));
    float groundT = max(radius - EARTH_RADIUS, 0.0) * (radius + EARTH_RADIUS) / max(closestT + groundHalfChord, 1e-4);
    // 切点附近保留散射以覆盖解析球与下沉网格之间的细缝，地球随后遮挡背景。
    endT = mix(groundT, endT, smoothstep(EARTH_RADIUS - 1.0, EARTH_RADIUS, impact));
  }
  if (endT <= startT) return vec3(0.0);

  float rayleighPhase = rayleighPhaseAt(sunCos);
  const float g = 0.76;
  float miePhase = 0.0795775 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * sunCos, 1.5);

  // 在路径最低处加密采样，短标高的气溶胶和掠过地球的切线都能用同一组步数积分。
  float nearestT = clamp(closestT, startT, endT);
  float cursor = -sqrt(max(0.0, nearestT - startT));
  float stepSize = (sqrt(max(0.0, endT - nearestT)) - cursor) / float(SAMPLE_COUNT);
  float sunAlongOrigin = dot(origin, sunDirection);
  vec3 radiance = vec3(0.0);
  for (int i = 0; i < SAMPLE_COUNT; ++i) {
    float next = cursor + stepSize;
    float a = cursor * abs(cursor);
    float b = next * abs(next);
    float t = nearestT + (a + b) * 0.5;
    cursor = next;

    float sampleRadius = max(length(vec2(impact, t - closestT)), 1e-4);
    float altitude = max(sampleRadius - EARTH_RADIUS, 0.0);
    vec2 density = exp(-altitude / SCALE_HEIGHTS);

    // 局部地平线受曲率压低。用平滑过渡表现暮光，气团质量近似太阳路径的消光。
    float sunAlongSample = sunAlongOrigin + t * sunCos;
    float horizonDip = sqrt(max(0.0, altitude * (sampleRadius + EARTH_RADIUS)));
    float sunlight = smoothstep(-0.035, 0.065, (sunAlongSample + horizonDip) / sampleRadius);
    float airMass = 1.0 / (max(sunAlongSample / sampleRadius, 0.0) + 0.07);
    sunlight *= exp(-airMass * dot(density * SCALE_HEIGHTS, vec2(0.012, MIE_EXTINCTION)));

    vec3 extinction = RAYLEIGH_EXTINCTION * density.x + MIE_EXTINCTION * density.y;
    vec3 stepTransmittance = exp(-extinction * (b - a));
    vec3 source = RAYLEIGH_SCATTERING * (rayleighPhase * density.x) + MIE_SCATTERING * miePhase * density.y;
    radiance += viewTransmittance * sunlight * source * (1.0 - stepTransmittance) / max(extinction, vec3(1e-8));
    viewTransmittance *= stepTransmittance;
  }
  return radiance;
}
`

export const SKY_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vViewDir;
uniform vec3 uCameraRelativeToEarth;
uniform float uAltitude;
uniform vec3 uSpaceColor;
uniform float uMaxLuminance;
uniform float uNight;
uniform vec3 uSunDirection;
uniform vec3 uSunDiskColor;
${ATMOSPHERE_SCATTER_GLSL}
const vec3 LUMINANCE_WEIGHTS = vec3(0.2126, 0.7152, 0.0722);

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 viewDir = normalize(vViewDir);
  vec3 eye = uCameraRelativeToEarth * 0.001;
  float cameraRadius = max(length(eye), 1e-4);
  vec3 localUp = eye / cameraRadius;
  float radius = max(cameraRadius, EARTH_RADIUS);
  vec3 origin = eye * (radius / cameraRadius);
  float sunCos = clamp(dot(viewDir, uSunDirection), -1.0, 1.0);

  vec3 transmittance;
  bool hitsEarth;
  vec3 radiance = scatterAtmosphere(origin, radius, viewDir, uSunDirection, sunCos, transmittance, hitsEarth);
  vec3 linearColor = uSpaceColor + atmosphereLight(radiance, uMaxLuminance, uNight);

  float starFade = smoothstep(${STAR_FADE_START_M}.0, ${STAR_FADE_END_M}.0, uAltitude);
  if (starFade > 0.0 || uNight > 0.0) {
    float nightStars = uNight * smoothstep(0.0, 0.2, dot(viewDir, localUp));
    float starVisible = max(starFade, nightStars) * dot(transmittance, LUMINANCE_WEIGHTS);
    vec3 starGrid = viewDir * 400.0;
    vec3 cell = floor(starGrid);
    vec3 center = vec3(hash(cell + 3.1), hash(cell + 7.7), hash(cell + 11.3)) * 0.6 + 0.2;
    float pixel = length(fwidth(starGrid));
    float point = 1.0 - smoothstep(0.4 * pixel, 1.2 * pixel, length(fract(starGrid) - center));
    float starHash = hash(cell + 17.0);
    float magnitude = 0.25 + 0.75 * starHash * starHash * starHash;
    if (!hitsEarth) linearColor += vec3(step(0.9975, hash(cell)) * point * starVisible * magnitude * magnitude);
  }

  float luminance = dot(linearColor, LUMINANCE_WEIGHTS);
  linearColor *= min(1.0, uMaxLuminance / max(luminance, 1e-4));

  // 保留日月盘的 HDR 峰值，由 Bloom 生成窄光晕。
  float sunAngle = length(cross(viewDir, uSunDirection));
  float edge = max(fwidth(sunAngle), 1e-5);
  float disk = (1.0 - smoothstep(0.0052 - edge, 0.0052 + edge, sunAngle)) * step(0.0, sunCos);
  if (!hitsEarth) linearColor += uSunDiskColor * disk;
  gl_FragColor = vec4(linearColor, 1.0);
}
`

const SUN_DISK_COLOR = new THREE.Color(10, 9.3, 8.3)
const MOON_DISK_COLOR = new THREE.Color(1.6, 1.65, 1.75)

export class SkyAtmosphere {
  readonly object = new THREE.Group()

  private readonly cameraRelativeToEarth = new THREE.Vector3(0, EARTH.equatorialRadius, 0)
  private readonly uniforms = {
    uCameraRelativeToEarth: { value: this.cameraRelativeToEarth },
    uProjectionInverse: { value: new THREE.Matrix4() },
    uAltitude: { value: 0 },
    uSpaceColor: { value: SKY_SPACE_COLOR },
    uMaxLuminance: { value: SKY_MAX_LUMINANCE },
    uNight: { value: 0 },
    uSunDirection: { value: SUN_DIRECTION.clone() },
    uSunDiskColor: { value: SUN_DISK_COLOR.clone() },
  }

  private readonly geometry = new THREE.BufferGeometry().setAttribute(
    'position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
  )
  private readonly material = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    depthTest: true,
    depthFunc: THREE.EqualDepth,
    depthWrite: false,
    toneMapped: false,
    uniforms: this.uniforms,
  })

  constructor() {
    const background = new THREE.Mesh(this.geometry, this.material)
    // r185 先按 Group.renderOrder 排不透明队列；只在深度仍为清屏值 1 的像素积分。
    this.object.renderOrder = 10_000
    background.frustumCulled = false
    this.object.add(background)
  }

  /** 每个视口绘制前更新该相机的世界位置与投影。 */
  update(camera: THREE.Camera, curved = false, earthCenterY: number = -EARTH.equatorialRadius): void {
    const relative = camera.getWorldPosition(this.cameraRelativeToEarth).add(WORLD_OFFSET_UNIFORM.value)
    const flatAltitude = relative.y
    relative.y -= earthCenterY
    this.uniforms.uAltitude.value = curved ? relative.length() - EARTH.equatorialRadius : flatAltitude
    this.uniforms.uProjectionInverse.value = camera.projectionMatrixInverse
  }

  /** 兼容旧调用。球心相对向量已在 update 中恢复为全局坐标。 */
  setWorldOffset(_offset: THREE.Vector3): void {}

  setNightMode(night: boolean): void {
    this.uniforms.uNight.value = night ? 1 : 0
    this.uniforms.uSunDiskColor.value.copy(night ? MOON_DISK_COLOR : SUN_DISK_COLOR)
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
  }
}

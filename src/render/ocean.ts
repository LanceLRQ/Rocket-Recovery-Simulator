/**
 * 海面法线（docs/12 §4 S6）：驳船海面色块与岸线海域（陆地色块里的水像素）共用。
 *
 * 不做顶点位移：海面网格的格距是公里级（曲率下沉网格），位移不出浪形。改为在
 * 片元里叠加若干组方向波的**解析斜率**扰动法线，再交给 three 的 PBR 管线——低
 * 粗糙度 + 环境贴图自然给出天空反射与菲涅尔（掠射发白、俯视透出水色），太阳
 * 光在浪尖上给出高光（HDR > 1 时被 Bloom 点成闪烁的碎光）。不自写光照公式。
 *
 * 波长从 96 m 涌浪到 1.6 m 碎浪共 12 组，方向围绕主风向交错散开——只有 6 组时
 * 从几公里高空俯视，几组长波互相干涉出规则的菱形格纹（实机截图）。
 *
 * 抗锯齿按**像素覆盖的海面尺寸**（屏幕空间导数）而不是视距：掠射角下一个像素
 * 沿视线方向覆盖的海面是视距估算的几十倍，按视距淡出时中远处仍会闪出一道道
 * 横向摩尔纹。波长不足几个像素的波被淡出，它丢掉的坡度方差折算进粗糙度
 * （LEAN 映射的思路），远海的高光因此变成一片柔和亮带而不是噪点。
 */

/**
 * GLSL：`oceanFootprint(worldPosition)` 给出本像素覆盖的海面尺寸（米）；
 * `oceanWaveSlope(xz, t, footprint)` 返回海面在世界 x/z 方向的坡度 (∂h/∂x, ∂h/∂z)；
 * `oceanRoughness(footprint)` 给出含亚像素浪的粗糙度。时间 t 是仿真时间（秒）——
 * 暂停时浪也停（docs/12 §2.6）。
 */
export const OCEAN_WAVES_GLSL = /* glsl */ `
// (方向角 rad, 波长 m, 坡度幅值, 相速度 m/s)。坡度幅值 = 2π·A/λ，取 0.035~0.065，
// 对应 3~4 级海况的典型波陡（长涌浪偏缓）；相速度按深水色散 c = sqrt(gλ/2π)。
const int OCEAN_WAVE_COUNT = 12;
const vec4 OCEAN_WAVES[OCEAN_WAVE_COUNT] = vec4[OCEAN_WAVE_COUNT](
  vec4(0.3, 96.0, 0.035, 12.24),
  vec4(-0.15, 61.0, 0.045, 9.76),
  vec4(0.85, 43.5, 0.055, 8.24),
  vec4(-0.6, 29.0, 0.06, 6.73),
  vec4(0.55, 20.5, 0.065, 5.66),
  vec4(1.25, 13.3, 0.065, 4.56),
  vec4(-0.95, 9.4, 0.065, 3.83),
  vec4(0.05, 6.6, 0.06, 3.21),
  vec4(1.6, 4.4, 0.06, 2.62),
  vec4(-0.4, 3.1, 0.055, 2.2),
  vec4(0.95, 2.2, 0.05, 1.85),
  vec4(-1.3, 1.6, 0.045, 1.58)
);

float oceanFootprint(vec3 worldPosition) {
  return max(length(dFdx(worldPosition.xz)), length(dFdy(worldPosition.xz)));
}

// 一组波的保留比例：波长 ≥ 8 像素全保留，≤ 3 像素归零（奈奎斯特是 2 像素，留余量）
float oceanWaveKeep(float wavelength, float footprint) {
  return smoothstep(3.0, 8.0, wavelength / max(footprint, 1e-4));
}

vec2 oceanWaveSlope(vec2 xz, float t, float footprint) {
  vec2 slope = vec2(0.0);
  for (int i = 0; i < OCEAN_WAVE_COUNT; i++) {
    vec4 w = OCEAN_WAVES[i];
    vec2 dir = vec2(cos(w.x), sin(w.x));
    float k = 6.2831853 / w.y;
    float phase = k * (dot(dir, xz) - w.w * t);
    slope += dir * (w.z * cos(phase) * oceanWaveKeep(w.y, footprint));
  }
  return slope;
}

float oceanRoughness(float footprint) {
  // 淡出的波的坡度方差（幅值²/2）并入 GGX：alpha² ≈ alpha₀² + 2σ²
  float lostVariance = 0.0;
  for (int i = 0; i < OCEAN_WAVE_COUNT; i++) {
    vec4 w = OCEAN_WAVES[i];
    float lost = 1.0 - oceanWaveKeep(w.y, footprint);
    lostVariance += lost * lost * w.z * w.z * 0.5;
  }
  float alpha = sqrt(0.0036 * 0.0036 + 2.0 * lostVariance);
  // 上限 0.3：再糙远海就看不出天空反射，整片发灰
  return min(sqrt(alpha), 0.3);
}
`

/**
 * GLSL 片段：在 `#include <normal_fragment_begin>` 之后把 `normal` 换成"曲率法线 +
 * 波浪坡度"。依赖调用方已声明：`worldPositionVar`（片元世界坐标 varying）、
 * `curvatureCenterUniform`（曲率中心）、`uOceanTime`、`OCEAN_WAVES_GLSL`，以及一个
 * 0..1 的 `waterWeight` 表达式（1 = 全是水，0 = 陆地保持原法线）。
 */
export function oceanNormalChunk(worldPositionVar: string, curvatureCenterUniform: string, waterWeight: string): string {
  return `
{
  vec3 oceanUp = normalize(${worldPositionVar} - ${curvatureCenterUniform});
  vec2 oceanSlope = oceanWaveSlope(${worldPositionVar}.xz, uOceanTime, oceanFootprint(${worldPositionVar})) * (${waterWeight});
  vec3 oceanWorldNormal = normalize(oceanUp - vec3(oceanSlope.x, 0.0, oceanSlope.y));
  normal = normalize((viewMatrix * vec4(oceanWorldNormal, 0.0)).xyz);
}
`
}

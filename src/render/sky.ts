/**
 * 大气天空穹 + 地球边缘辉光。
 *
 * docs/04 未单独列这一节（原场景背景是写死的纯黑色），这里补上「随观察者
 * 高度渐变的天空」：地面淡蓝、中层深蓝地平线泛白、高空近黑见星，从太空回望
 * 地球时边缘有大气辉光。
 *
 * 大气散射模型说明（简化 Rayleigh 近似，不是完整的 Bruneton 多次散射模型）：
 * 真实大气散射强度正比于沿视线路径积分的空气密度，而密度本身随高度按
 * 标高（scale height）指数衰减——US Standard Atmosphere 1976 的密度剖面
 * 在 0~50 km 内用单一指数标高 ~8.5 km 拟合，误差在可视化用途下完全可以
 * 接受（真实大气标高随温度分层有 ±20% 摆动，但那是给弹道力学用的精度
 * 要求，不是给天空配色用的）。这里直接用 `exp(-h/H)` 当作"大气浓度因子"，
 * 而不做真正的路径积分，换来的是：
 *   1. 高度升高时颜色连续单调过渡，不会有台阶（积分逼近法容易在层与层
 *      之间因为解析式切换出现肉眼可见的边界）；
 *   2. TS 侧（单测）与 GLSL 侧（渲染）能共用同一套常数与同一条曲线，
 *      不用维护两份对不上的参数。
 *
 * TS 侧只导出纯函数用于单测；shader 里的 GLSL 版本手工保持与这里的常数
 * 同步（GLSL 不能 import TS 常量，这是当前 three.js ShaderMaterial 的
 * 硬限制，只能靠注释互相指认）。
 */

import * as THREE from 'three'
import { EARTH } from '@/core/constants'

// ============================================================
// 纯函数部分（可单测，shader 侧的 GLSL 需保持数值同步）
// ============================================================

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

/** 大气标高 (m)。US1976 海平面附近密度剖面的单指数拟合值，见文件头注释。 */
export const ATMOSPHERE_SCALE_HEIGHT_M = 8_500

/** 地面天顶色：晴天顶空的淡蓝。 */
const GROUND_ZENITH: SkyColor = { r: 0.3, g: 0.5, b: 0.85 }
/**
 * 地面地平线色：泛白的浅蓝，略偏暖。
 *
 * 不是日落那种饱和暖橙——白天贴近地平线的天空之所以发白，是因为视线穿过的
 * 大气路径长、经过多次散射后各波长趋于均匀，而不是蓝光被散尽只剩红光（那是
 * 太阳低角度时穿过更长路径才会发生的事）。这个区分在本项目里不是学究之争：
 * 跟随相机俯视箭体时可见天空只覆盖地平线以上 0~4.3°，整片天空都取这个颜色，
 * 选错就等于把每一次发射都画成黄昏（实测暖橙版起飞画面天空带是 #efa467）。
 */
const GROUND_HORIZON: SkyColor = { r: 0.72, g: 0.8, b: 0.88 }
/**
 * 夜间模式的地面天顶/地平线色（显示值）：天顶近黑的深蓝，地平线留一圈稍亮的
 * 蓝灰——晴夜的天光与远处城镇光污染在贴地几度内抬起的那点亮度。
 */
const NIGHT_ZENITH: SkyColor = { r: 0.02, g: 0.035, b: 0.09 }
const NIGHT_HORIZON: SkyColor = { r: 0.07, g: 0.1, b: 0.17 }
/** 大气浓度趋近于 0 时的颜色——太空黑，不是纯 0，留一点点色温避免死黑一片。 */
const SPACE_COLOR: SkyColor = { r: 0.01, g: 0.01, b: 0.02 }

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

/**
 * 地平线暖色的角度衰减指数。
 *
 * 线性衰减（即指数取 1）实测不可用：相机贴地时可见天空只覆盖 0~5° 仰角，
 * 线性权重在这个范围内几乎恒为 1，于是**整片天空都被涂成地平线的暖色**，
 * 起飞画面变成一条橙带（实测扫描线：地平线以上 75 px 全是 #e8a36c~#f1a566）。
 * 真实大气里暖色只集中在贴近地平线的几度内，再往上很快过渡到天顶蓝，
 * 所以改成幂次衰减：指数 6 时 45° 仰角权重已降到 6e-4（纯天顶蓝），
 * 5° 仰角仍有 0.58（保住地平线的暖调），与肉眼观感一致。
 */
export const HORIZON_FALLOFF_EXPONENT = 6

/**
 * 给定观察者高度与视线方向（对"上"方向的点积，[-1, 1]），返回天空颜色。
 *
 * viewDirDotUp：1 = 正对天顶，0 = 贴地平线，-1 = 正对天底。只关心视线偏离
 * 地平线的程度（|dot| 越小越接近地平线，越亮），所以对 dot 的符号不敏感——
 * 这是简化：真实天空天顶比天底暗是因为天底方向被地面/海面挡住看不到大气
 * 散射，但天空穹是套在相机外的几何体，不区分"看得到地面"这件事，索性做成
 * 关于地平线对称，避免额外引入一个不连续的地面遮挡判断。
 */
export function skyColorAtAltitude(altitudeM: number, viewDirDotUp: number): SkyColor {
  const density = atmosphereDensityFactor(altitudeM)
  const zenith = lerpColor(SPACE_COLOR, GROUND_ZENITH, density)
  const horizon = lerpColor(SPACE_COLOR, GROUND_HORIZON, density)
  const horizonWeight = Math.pow(1 - clamp01(Math.abs(viewDirDotUp)), HORIZON_FALLOFF_EXPONENT)
  return lerpColor(zenith, horizon, horizonWeight)
}

/** 大气辉光壳开始显现的高度 (m)。 */
const GLOW_FADE_START_M = 60_000
/** 大气辉光壳完全显现的高度 (m)。 */
const GLOW_FADE_END_M = 200_000

/**
 * 大气辉光壳的可见度 [0, 1]：近地为 0，高空为 1。
 *
 * 辉光壳表现的是"从太空回望时地球边缘那圈散射光"。观察者身处大气**内部**时
 * 这层散射已经由天空穹本身建模了，辉光壳再叠一层就是重复计一次——实测起飞
 * 画面里它把地平线的暖橙推到 #ffe4d9（红分量饱和到 255）过曝发白，正是这个
 * 重复叠加的结果。所以按观察者高度门控：还在大气里就不画。
 */
export function glowVisibility(altitudeM: number): number {
  return smoothstep(GLOW_FADE_START_M, GLOW_FADE_END_M, altitudeM)
}

/** 星点开始显现的高度 (m)——低于这个高度大气浓度还很高，星光会被"天光"淹没。 */
const STAR_FADE_START_M = 20_000
/** 星点完全显现的高度 (m)，往上大气浓度已接近 0。 */
const STAR_FADE_END_M = 90_000

/** 平滑阶跃，边界处一阶导数为 0，避免星点淡入/淡出时出现视觉折角。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/** 星点可见度 [0, 1]：地面为 0，STAR_FADE_END_M 以上为 1。 */
export function starVisibility(altitudeM: number): number {
  return smoothstep(STAR_FADE_START_M, STAR_FADE_END_M, altitudeM)
}

// ============================================================
// GLSL 侧：与上面纯函数手工保持同步的着色器实现
// ============================================================

/**
 * 天空（穹顶 + 辉光壳叠加后）亮度上限，线性 HDR、按 Bloom 高通同一组 Rec.601
 * 权重算的亮度。docs/12 §3 约定天空 < Bloom 阈值 1.0：穹顶自己压到 0.68，
 * 辉光壳最亮处（掠射 fresnel=1）加色贡献约 0.30，两者叠加仍 < 1。
 * 地面地平线色转线性后亮度约 0.58，不受这道上限影响；真正被压住的只有高空
 * 星点（原先是 1.0 的纯白，进线性管线后会越过阈值触发 Bloom）。
 */
export const SKY_MAX_LUMINANCE = 0.68

/**
 * 配色常量（GROUND_ZENITH 等）按"显示值"（sRGB 编码后的值）整定——当初是直接
 * 写进屏幕帧缓冲、肉眼对着调的。现在场景先画进线性 HDR 目标，再由 OutputPass
 * 统一做色调映射与 sRGB 编码，若着色器继续输出显示值，会被再编码一次而整体发白。
 * 所以片元末尾把颜色按 sRGB EOTF 解码回线性。
 *
 * 用精确的分段式 EOTF（IEC 61966-2-1）而不是 pow(c, 2.2)：两者在亮部差别很小，
 * 但暗部分歧大——太空色 0.01 落在线性段，精确解码为 7.7e-4，pow 2.2 会压到
 * 4e-5，等于把 SPACE_COLOR 注释里"留一点色温避免死黑"的那点底色抹掉。
 */
const SRGB_TO_LINEAR_GLSL = /* glsl */ `
vec3 skySrgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}
`

/**
 * 天空穹顶点着色器。
 *
 * 穹顶几何体每帧跟随相机平移（见 SkyAtmosphere.update），因此顶点在模型
 * 空间的位置方向就近似等于"从相机看出去的视线方向"——不需要额外算
 * cameraPosition - worldPosition，省一次向量减法，代价是穹顶半径必须远大于
 * 场景尺度使这个近似成立（半径取 400 km，场景跨度 0~140 km，足够）。
 */
const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vViewDir;
void main() {
  vViewDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

/**
 * 导出仅为让单测能守卫「GLSL 公式与 TS 纯函数逐步骤一致」。
 *
 * 常数走 uniform 注入（uScaleHeight 等的值直接来自本文件的 TS 常量），本身
 * 不会失配；真正的风险在**公式手抄了两份**——TS 侧改了插值方式而 GLSL 侧
 * 忘改，纯函数单测依然全绿，画面却已经错了。测试对着这份源码断言关键表达式
 * 存在，把这条盲缝堵上。
 */
export const SKY_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vViewDir;
uniform float uAltitude;
uniform float uScaleHeight;
uniform vec3 uGroundZenith;
uniform vec3 uGroundHorizon;
uniform vec3 uSpaceColor;
uniform float uStarFadeStart;
uniform float uStarFadeEnd;
uniform float uHorizonFalloff;
uniform float uMaxLuminance;
uniform float uNight;
uniform vec3 uSunDirection;
uniform vec3 uSunDiskColor;
${SRGB_TO_LINEAR_GLSL}
/** hash 噪声：只用来撒星点，不追求密码学质量，够用即可。 */
float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  float h = max(uAltitude, 0.0);
  float density = exp(-h / uScaleHeight);

  vec3 zenith = mix(uSpaceColor, uGroundZenith, density);
  vec3 horizon = mix(uSpaceColor, uGroundHorizon, density);
  float horizonWeight = pow(1.0 - clamp(abs(vViewDir.y), 0.0, 1.0), uHorizonFalloff);
  vec3 color = mix(zenith, horizon, horizonWeight);

  // 星点：只在大气稀薄（高空）或夜间显现，用视线方向做噪声种子，让星点
  // 固定在"天球"上不随相机平移而闪烁跳动。夜间贴地平线的星被大气消光淡掉。
  float starVisible = max(smoothstep(uStarFadeStart, uStarFadeEnd, h), uNight * smoothstep(0.0, 0.2, vViewDir.y));
  if (starVisible > 0.0) {
    vec3 starGrid = vViewDir * 400.0;
    vec3 cell = floor(starGrid);
    float n = hash(cell);
    // 星画成格内随机位置的一个点，半径按像素（fwidth）而不是按格子：整格点亮时，
    // 地面机位的长焦镜头把每颗星放大成一块块方形/三角形的亮斑（实机截图）
    vec3 center = vec3(hash(cell + 3.1), hash(cell + 7.7), hash(cell + 11.3)) * 0.6 + 0.2;
    float pixel = length(fwidth(starGrid));
    float point = 1.0 - smoothstep(0.4 * pixel, 1.2 * pixel, length(fract(starGrid) - center));
    // 亮度按第二个哈希分档：少数亮星、多数暗星，不是满天一样亮的白点
    float magnitude = 0.25 + 0.75 * pow(hash(cell + 17.0), 3.0);
    float star = step(0.9975, n) * point * starVisible * magnitude;
    color += vec3(star);
  }

  // 显示值 → 线性（原因见 SRGB_TO_LINEAR_GLSL），再按亮度等比压到上限以内：
  // 等比缩放保住色相，不会像逐分量钳位那样把星点以外的颜色掰偏。
  vec3 linearColor = skySrgbToLinear(color);
  float luminance = dot(linearColor, vec3(0.299, 0.587, 0.114));
  linearColor *= min(1.0, uMaxLuminance / max(luminance, 1e-4));

  // 太阳盘（夜间是月亮）：在亮度上限之后叠加——它是 HDR 光源，应当越过 Bloom
  // 阈值晕开（docs/12 §3 HDR 约定里允许 > 1 的少数几样之一）。视半径 0.3°，
  // 边缘按像素宽度柔化；外围一圈窄的日晕只在白天有。
  vec3 viewDir = normalize(vViewDir);
  float sunCos = dot(viewDir, uSunDirection);
  // |cross| = sin(夹角)，小角度时就是夹角本身；不用 acos——它在盘心导数发散，fwidth 失真
  float sunAngle = length(cross(viewDir, uSunDirection));
  float edge = max(fwidth(sunAngle), 1e-5);
  float disk = (1.0 - smoothstep(0.0052 - edge, 0.0052 + edge, sunAngle)) * step(0.0, sunCos);
  float halo = pow(max(sunCos, 0.0), 2000.0) * 0.6 * (1.0 - uNight);
  linearColor += uSunDiskColor * disk + vec3(1.0, 0.92, 0.8) * halo;
  gl_FragColor = vec4(linearColor, 1.0);
}
`

/**
 * 大气辉光壳顶点/片元着色器（limb glow）。
 *
 * fresnel 项用视线方向与球面法线的夹角：法线与视线接近垂直（掠射，即
 * 从太空看向地球边缘）时辉光最强，法线正对相机（看向球心方向，即地球
 * 正中央）时辉光趋于 0——这是"边缘发光、中心透明"这个视觉特征的标准做法，
 * 不是物理精确的大气路径积分，但足够还原"从太空俯瞰地球边缘一圈蓝光"的
 * 观感。
 */
const GLOW_VERTEX_SHADER = /* glsl */ `
varying vec3 vNormal;
varying vec3 vWorldPosition;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPosition = worldPosition.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`

const GLOW_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vNormal;
varying vec3 vWorldPosition;
uniform vec3 uCameraPosition;
uniform vec3 uGlowColor;
uniform float uGlowPower;
uniform float uGlowVisibility;
${SRGB_TO_LINEAR_GLSL}
void main() {
  vec3 viewDir = normalize(uCameraPosition - vWorldPosition);
  // SphereGeometry 的顶点法线朝外（背离球心）。BackSide 渲染时看到的是壳的
  // **内表面**，fresnel 要用朝向观察者所在那一侧（球心一侧）的法线来算，
  // 所以取负得到朝内法线。两种观察位置下这个取法都成立：
  //   - 相机在壳外（从太空看地球）：只有远侧半球被绘制，其朝内法线大致指向
  //     相机，球心方向 dot≈1 → fresnel≈0 不发光；壳边缘掠射处 dot≈0 →
  //     fresnel≈1，形成"地球边缘一圈蓝光"。
  //   - 相机在壳内（在地面/低空）：整个壳都被绘制，天顶方向朝内法线与视线
  //     同向 dot≈1 → 不发光；地平线方向夹角大 → 泛蓝，即近地大气的地平线辉光。
  vec3 normal = normalize(-vNormal);
  float fresnel = 1.0 - clamp(dot(normal, viewDir), 0.0, 1.0);
  // uGlowVisibility 由观察者高度门控（见 TS 侧 glowVisibility）：还在大气层内时
  // 天空穹已经建模了同一层散射，辉光壳必须让位，否则两层叠加会把地平线推过曝。
  float intensity = pow(fresnel, uGlowPower) * uGlowVisibility;
  // uGlowColor 同样是显示值，解码回线性（同穹顶）。alpha 是混合权重不是颜色，不解码。
  gl_FragColor = vec4(skySrgbToLinear(uGlowColor) * intensity, intensity);
}
`

// ============================================================
// 场景对象
// ============================================================

/**
 * 太阳盘线性 HDR 颜色：越过 Bloom 阈值晕出一圈光，但不能太亮——取 40 时太阳刚出
 * 画面边缘，Bloom 最粗一级 mip 就在半个画面上铺一层白纱（实机截图）。月亮只略过
 * 阈值，淡淡一圈。
 */
const SUN_DISK_COLOR = new THREE.Color(10, 9.3, 8.3)
const MOON_DISK_COLOR = new THREE.Color(1.6, 1.65, 1.75)

/** 天空穹半径 (m)：远大于场景跨度（0~140 km），让"顶点方向≈视线方向"的近似成立。 */
const SKY_DOME_RADIUS_M = 400_000
/** 大气辉光壳半径 = 地球半径 + 大气厚度余量 (m)，与需求里"+100 km"一致。 */
const GLOW_SHELL_RADIUS_M = EARTH.equatorialRadius + 100_000

export class SkyAtmosphere {
  readonly object = new THREE.Group()

  private readonly domeGeometry: THREE.SphereGeometry
  private readonly domeMaterial: THREE.ShaderMaterial
  private readonly domeMesh: THREE.Mesh

  private readonly glowGeometry: THREE.SphereGeometry
  private readonly glowMaterial: THREE.ShaderMaterial
  private readonly glowMesh: THREE.Mesh

  constructor() {
    this.domeGeometry = new THREE.SphereGeometry(SKY_DOME_RADIUS_M, 32, 24)
    this.domeMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
      uniforms: {
        uAltitude: { value: 0 },
        uScaleHeight: { value: ATMOSPHERE_SCALE_HEIGHT_M },
        uGroundZenith: { value: new THREE.Vector3(GROUND_ZENITH.r, GROUND_ZENITH.g, GROUND_ZENITH.b) },
        uGroundHorizon: { value: new THREE.Vector3(GROUND_HORIZON.r, GROUND_HORIZON.g, GROUND_HORIZON.b) },
        uSpaceColor: { value: new THREE.Vector3(SPACE_COLOR.r, SPACE_COLOR.g, SPACE_COLOR.b) },
        uStarFadeStart: { value: STAR_FADE_START_M },
        uStarFadeEnd: { value: STAR_FADE_END_M },
        uHorizonFalloff: { value: HORIZON_FALLOFF_EXPONENT },
        uMaxLuminance: { value: SKY_MAX_LUMINANCE },
        uNight: { value: 0 },
        uSunDirection: { value: SUN_DIRECTION.clone() },
        uSunDiskColor: { value: SUN_DISK_COLOR.clone() },
      },
    })
    this.domeMesh = new THREE.Mesh(this.domeGeometry, this.domeMaterial)
    // 天空穹必须最先画、且不写深度，否则会把后画的箭体/地景当"更远"而盖住。
    this.domeMesh.renderOrder = -10_000
    this.domeMesh.frustumCulled = false
    this.object.add(this.domeMesh)

    this.glowGeometry = new THREE.SphereGeometry(GLOW_SHELL_RADIUS_M, 64, 48)
    this.glowMaterial = new THREE.ShaderMaterial({
      vertexShader: GLOW_VERTEX_SHADER,
      fragmentShader: GLOW_FRAGMENT_SHADER,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      uniforms: {
        uCameraPosition: { value: new THREE.Vector3() },
        uGlowColor: { value: new THREE.Vector3(0.35, 0.55, 1.0) },
        uGlowPower: { value: 2.5 },
        uGlowVisibility: { value: 0 },
      },
    })
    this.glowMesh = new THREE.Mesh(this.glowGeometry, this.glowMaterial)
    // 辉光壳球心须与 world.ts 里地球网格的球心一致（(0, -equatorialRadius, 0)），
    // 否则从太空看会出现辉光圈与地球边缘对不上的错位。
    this.glowMesh.position.set(0, -EARTH.equatorialRadius, 0)
    this.glowMesh.frustumCulled = false
    this.object.add(this.glowMesh)
  }

  /**
   * 每个激活相机各调一次（分屏时两个相机高度可能不同，天空必须按各自相机算，
   * 不能只按第一个相机算一次——分屏下两个视口会共享同一套 uniform 从而互相
   * 污染）。调用方须保证在渲染该相机之前完成这次 update。
   */
  update(camera: THREE.Camera, curved = false): void {
    const cameraPosition = camera.getWorldPosition(new THREE.Vector3())
    this.domeMesh.position.copy(cameraPosition)

    const altitude = curved ? cameraPosition.clone().add(new THREE.Vector3(0, EARTH.equatorialRadius, 0)).length() - EARTH.equatorialRadius : cameraPosition.y
    this.domeMaterial.uniforms.uAltitude.value = altitude
    ;(this.glowMaterial.uniforms.uCameraPosition.value as THREE.Vector3).copy(cameraPosition)
    this.glowMaterial.uniforms.uGlowVisibility.value = glowVisibility(altitude)
  }

  /** 辉光顶点在渲染坐标系中，视点必须使用同一坐标系。 */
  setWorldOffset(offset: THREE.Vector3): void {
    ;(this.glowMaterial.uniforms.uCameraPosition.value as THREE.Vector3).sub(offset)
  }

  /** 夜间：地面天顶/地平线换成夜空配色（高空仍按同一条公式过渡到太空黑），星点常显。 */
  setNightMode(night: boolean): void {
    const zenith = night ? NIGHT_ZENITH : GROUND_ZENITH
    const horizon = night ? NIGHT_HORIZON : GROUND_HORIZON
    const uniforms = this.domeMaterial.uniforms
    ;(uniforms.uGroundZenith.value as THREE.Vector3).set(zenith.r, zenith.g, zenith.b)
    ;(uniforms.uGroundHorizon.value as THREE.Vector3).set(horizon.r, horizon.g, horizon.b)
    uniforms.uNight.value = night ? 1 : 0
    ;(uniforms.uSunDiskColor.value as THREE.Color).copy(night ? MOON_DISK_COLOR : SUN_DISK_COLOR)
  }

  dispose(): void {
    this.domeGeometry.dispose()
    this.domeMaterial.dispose()
    this.glowGeometry.dispose()
    this.glowMaterial.dispose()
  }
}

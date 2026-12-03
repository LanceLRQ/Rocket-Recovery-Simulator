/**
 * 地球曲面 / 海面 / 发射场 / 着陆区 LZ-1 / 无人驳船。
 *
 * docs/04 第 6.2 节。场景以当前回收任务的目标着陆点为 ENU 原点
 * （types.ts：DerivedState.enuPosition 相对目标着陆点），因此世界背景元素
 * 均以该原点为基准布置。
 */

import * as THREE from 'three'
import type { CatchMechanismState, GeodeticSite, RecoveryMode } from '@/types'
import { EARTH, RECOVERY_GEOMETRY, SITES, STARBASE_SITES } from '@/core/constants'
import { preciseGeodeticOffsetEnu, enuToThreeVector3, type PreciseGeodeticOffsetEnu } from './adapters'
import { buildLaunchComplex } from './launchComplex'
import { buildCoastMaskTexture, COAST_MASK_RANGE_M } from './coastline'
import { buildStarbase, type Starbase } from './starbase'
import type { RenderSite } from './renderSetup'
import { buildLandingZone } from './landingZone'
import { buildDroneShip } from './droneShip'
import { OCEAN_WAVES_GLSL, oceanNormalChunk } from './ocean'
import { applySiteNightMode } from './siteLighting'
import { CLOUD_DENSITY_GLSL, CLOUD_UNIFORMS, cloudShadowChunk } from './clouds'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { ATMOSPHERE_SCATTER_GLSL, SKY_MAX_LUMINANCE, SKY_SPACE_COLOR, SUN_DIRECTION } from './sky'
import { tileableFbm } from './textures'

/**
 * 地球背景球与大气同心，半径下沉 20 m，让真实球面上的陆地和驳船海面色块盖住它。
 */
const EARTH_MESH_SINK_M = 20

/** 地球球体直射高光的软上限（线性 HDR 渐近值），见 buildEarth。 */
const EARTH_SPECULAR_KNEE = 0.8
/** 近景浪尖的直射峰值，给漫反射和环境反射留出 Bloom 阈值以下的余量。 */
const OCEAN_SPECULAR_KNEE = 0.65
const OCEAN_DIRECT_SPECULAR_GLSL =
  `reflectedLight.directSpecular / (1.0 + reflectedLight.directSpecular / ${OCEAN_SPECULAR_KNEE})`

/** 陆地色块倾斜项的平滑开启区间（到色块圆心的距离），见 buildLandPatchGeometry。 */
const TILT_BLEND_START_M = 2_000
const TILT_BLEND_END_M = 8_000

/** 陆地色块半径 (m)。真实数值，用于按环细分逐点下沉，见 buildLandPatchGeometry。 */
const LAND_PATCH_RADIUS = 30_000
/**
 * 沿半径方向的同心环数 / 每环段数。网格只负责高度，颜色与法线都在片元里逐像素算，
 * 所以分辨率只受"线性插值能多贴近二次曲面"约束：环距 1.25 km 时插值误差
 * h²/(8R) ≈ 3 cm，着陆坪 8 cm 厚的板不会被地面吞掉（8 环、环距 3.75 km 时是 28 cm）。
 */
const LAND_PATCH_RINGS = 24
const LAND_PATCH_SEGMENTS = 96

// ============================================================
// 配色（地球材质与陆地色块共用「深海」色，边缘渐隐时对接不留缝）
// ============================================================

const EARTH_OCEAN_DEEP_COLOR = new THREE.Color(0x0a2f4a)
const EARTH_OCEAN_SHALLOW_COLOR = new THREE.Color(0x247484)
const EARTH_LAND_LOW_COLOR = new THREE.Color(0x3a4d2c)
const EARTH_LAND_PLAIN_COLOR = new THREE.Color(0x687d47)
const EARTH_LAND_HIGH_COLOR = new THREE.Color(0x887967)
const EARTH_DESERT_COLOR = new THREE.Color(0xc3a169)
const EARTH_ICE_COLOR = new THREE.Color(0xd6e5ed)

const LAND_COLOR_SAND = new THREE.Color(0xc2b280)
const LAND_COLOR_VEGETATION = new THREE.Color(0x4a5f3a)
const LAND_COLOR_WETLAND = new THREE.Color(0x6b7355)
const LAND_COLOR_SHALLOW_SEA = new THREE.Color(0x1e4d5c)

/** ASDS 驳船周围海面色块的深/浅两档颜色，用于波纹明暗混合（见 buildSeaPatch）。 */
const SEA_PATCH_DEEP_COLOR = new THREE.Color(0x0b3552)
const SEA_PATCH_SHALLOW_COLOR = new THREE.Color(0x1c6f8c)

// ============================================================
// 陆地色块地貌噪声的空间尺度 (1/m)，覆盖"近处碎块 / 中距离地块 / 远景大区域"
// 三个量级——片元着色器按世界坐标逐像素采样，任何观察距离都不会被插值抹平
// （返工背景见 buildLandPatch 注释）。
// ============================================================

/** 细碎地貌尺度：特征宽度 ~40 m（几十米量级，跟随相机近距离可辨）。 */
export const LAND_TEXTURE_FINE_FREQUENCY = 1 / 40
/** 中等地块尺度：特征宽度 ~400 m（几百米量级）。 */
export const LAND_TEXTURE_MID_FREQUENCY = 1 / 400
/** 远景大区域尺度：特征宽度 ~4000 m（公里量级）。 */
export const LAND_TEXTURE_COARSE_FREQUENCY = 1 / 4_000

/**
 * 岸线细节：coastline.ts 的掩码分辨率约 117 m/纹素、多边形本身是直边，叠一档几百米
 * 波长、几十米幅度的噪声把岸线揉出自然的弯曲。
 */
const LAND_COAST_WIGGLE_FREQUENCY = 1 / 700
const LAND_COAST_WIGGLE_M = 70
/** 潟湖（香蕉河/印第安河）水色：比外海浅、偏绿褐的内陆水。 */
const LAND_COLOR_LAGOON = new THREE.Color(0x2c4a46)

/**
 * ASDS 驳船甲板的干舷高度 (m)：甲板顶面（触地平面所在处）高出水面的量。
 *
 * 这是仿真层 E56 类不自洽在 ASDS 侧的同源分支（docs/06）：仿真把 ASDS 的
 * 触地判据钉在海平面（`SITES.droneShip.elevation = 0`，`altitude<=0` 触地），
 * 但真实驳船甲板本就高出海面若干米——甲板顶面与海面之间本该差一个干舷，
 * 仿真却把两者等同了。
 *
 * 渲染层在这里做的取舍：**箭体与甲板的接触是主体，必须严格对齐**（甲板顶面
 * 钉死在触地平面 `groundY`，见 buildTargetSite），这份不自洽因此只能推给
 * 海面高度这个纯装饰量去背——`buildSeaPatch` 把海面整体下移这一个干舷，
 * 甲板才会看起来"高出水面"而不是"和水面齐平像条沉船"。4 m 就取甲板本身的
 * 厚度，没有更精确的依据（真实 ASOG 干舷约 5~6 m，这里贴近甲板厚度只是让
 * 两个数字不必再引入第三个自由量，纯视觉取舍）。
 */
export const DRONE_SHIP_FREEBOARD_M = 4

/** 驳船四周白浪带的内边界（船体水线处的半长/半宽，含艏艉斜坡外伸，见 droneShip.ts）。 */
const DRONE_SHIP_FOAM_HALF_LENGTH_M = 51
const DRONE_SHIP_FOAM_HALF_WIDTH_M = 26

/**
 * 发射场建筑群的质心方向，供 `cameras.ts` 的 PAD 机位选边。由 launchComplex.ts 从
 * 建筑布局表算出（改布局只改那张表），这里转出口保持原有导入路径不变。
 */
export { LAUNCH_PAD_CLUSTER_DIRECTION } from './launchComplex'

/** 海面波纹的两个空间尺度：细碎涟漪 ~25 m，大尺度涌浪 ~300 m。导出供单测核对
 *  onBeforeCompile 真的把这两个常量接线进了 uniform，而不是只在 GLSL 文本里
 *  声明了却没赋值（与 LAND_TEXTURE_*_FREQUENCY 导出同一个目的）。 */
export const SEA_RIPPLE_FREQUENCY = 1 / 25
export const SEA_SWELL_FREQUENCY = 1 / 300

/**
 * `WorldScenery` 需要的最小配置——只取 `SimConfig` 里与布景相关的两个字段，
 * 不整体依赖 `SimConfig`（render/ 只依赖 core + types，见文件头注释），也不用
 * 裸的 `RecoveryMode` 参数（原实现的缺陷：驳船站点永远读常量 `SITES.droneShip`，
 * 与仿真实际使用的 `config.droneShipSite`（面板解算得出）相差约 178 km，见交付
 * 报告背景）。
 */
export interface WorldSceneryConfig {
  recoveryMode: RecoveryMode
  /** ASDS 驳船的实际站点；`null` 时回退到 `SITES.droneShip`（与
   *  sim/simulation.ts::pickTargetSite 的回退语义保持一致，不能各写一套）。 */
  droneShipSite: GeodeticSite | null
  /**
   * 场站，缺省为卡纳维拉尔角（猎鹰 9 号两个剖面）。星舰基地的发射台同时是捕获
   * 工位：发射点 = 目标点 = ENU 原点，不另建着陆区（docs/13 §6.1）。
   */
  site?: RenderSite
}

interface LandPatchSurface {
  center: THREE.Vector3
  siteElevationM: number
  launchDistanceM: number
  tiltBlend: boolean
}

export class WorldScenery {
  readonly object = new THREE.Group()
  readonly earthCenterY: number
  private readonly landPatch: LandPatchSurface
  private seaLevelY: number | null = null

  private readonly disposables: Array<{
    geometry: THREE.BufferGeometry
    material: THREE.Material
    textures?: THREE.Texture[]
  }> = []

  /** 海浪时间（仿真秒），岸线海域与驳船海面共用同一个 uniform 对象。 */
  private readonly oceanTime = { value: 0 }
  private readonly earthNight = { value: 0 }

  /** 星舰基地的可动机构（滑车、夹臂、加注臂），卡纳维拉尔角布景为 null */
  private readonly starbase: Starbase | null = null

  constructor(config: WorldSceneryConfig) {
    // 星舰基地的 ENU 原点在捕获面，地球与大气共用下移后的球心。
    const originAboveSea = config.site === 'STARBASE' ? targetSiteElevation(config) : 0
    this.earthCenterY = -EARTH.equatorialRadius - originAboveSea
    const center = launchPadWorldPosition(config.recoveryMode, config.droneShipSite, config.site)
    const launchDistanceM = Math.hypot(center.x, center.z)
    this.landPatch = {
      center,
      siteElevationM: launchSite(config).elevation,
      launchDistanceM,
      tiltBlend: launchDistanceM < LAND_PATCH_RADIUS,
    }
    this.buildEarth()
    this.buildLandPatch(config)
    if (config.site === 'STARBASE') {
      this.starbase = this.buildStarbase(config)
      return
    }
    this.buildLaunchPad(config)
    this.buildTargetSite(config)
  }

  /** 摄像机脚下的地表高度。近景色块沿用网格的曲率与场站高程。 */
  surfaceHeightAt(x: number, z: number): number {
    const distanceM = Math.hypot(x, z)
    let asdsY = -Infinity
    if (this.seaLevelY !== null && distanceM <= LAND_PATCH_RADIUS) {
      const { deckLengthM, deckWidthM } = RECOVERY_GEOMETRY
      const aboveDeck = Math.abs(x) <= deckLengthM / 2 && Math.abs(z) <= deckWidthM / 2
      asdsY = aboveDeck ? this.seaLevelY + DRONE_SHIP_FREEBOARD_M : groundEnuZ(distanceM, this.seaLevelY, 0)
    }
    const { center } = this.landPatch
    const landDistanceM = Math.hypot(x - center.x, z - center.z)
    if (landDistanceM <= LAND_PATCH_RADIUS) {
      return Math.max(asdsY, landPatchHeightAt(this.landPatch, x, z, landDistanceM))
    }
    if (asdsY !== -Infinity) return asdsY
    const radius = EARTH.equatorialRadius - EARTH_MESH_SINK_M
    return distanceM <= radius ? this.earthCenterY + Math.sqrt((radius - distanceM) * (radius + distanceM)) : -Infinity
  }

  private track(geometry: THREE.BufferGeometry, material: THREE.Material, textures?: THREE.Texture[]): void {
    this.disposables.push({ geometry, material, textures })
  }

  private buildEarth(): void {
    const geometry = buildEarthGeometry()
    const { colorMap, roughnessMap } = buildEarthSurfaceTextures()
    const material = new THREE.MeshStandardMaterial({
      map: colorMap,
      roughnessMap,
      metalness: 0.1,
      roughness: 1, // 实际逐像素粗糙度由 roughnessMap 决定，这里的标量只是它的乘数基准
      fog: false, // 地球使用球面空气透视，场景雾按近景设施的尺度整定。
      // 离屏驱动会漏绘靠近相机且跨视口边缘的细长正面。背面覆盖同一轮廓，
      // 且投影更稳定。片元按射线的近交点恢复地表纹理、法线和深度。
      side: THREE.BackSide,
    })
    // 直射高光软上限 s/(1 + s/k)：朝太阳方向掠射看海时，GGX 耀斑是 Bloom 阈值的几十
    // 上百倍，这颗背景球上的耀斑一铺就是四分之一个画面，被 Bloom 晕成一整片白纱
    // （上升段追踪实机截图）。硬上限 min() 会把这一片削成一块平坦的灰白，软上限保住
    // 由中心向外渐暗的耀斑形状、整体压在阈值以下。
    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uEarthNight = this.earthNight
      shader.uniforms.uEarthCenterY = { value: this.earthCenterY }
      shader.uniforms.uEarthSunDirection = { value: SUN_DIRECTION }
      shader.uniforms.uEarthSpaceColor = { value: SKY_SPACE_COLOR }
      shader.uniforms.uWorldOffset = WORLD_OFFSET_UNIFORM
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uEarthNight;
          uniform float uEarthCenterY;
          uniform vec3 uEarthSunDirection;
          uniform vec3 uEarthSpaceColor;
          uniform vec3 uWorldOffset;
          uniform mat4 projectionMatrix;
          ${ATMOSPHERE_SCATTER_GLSL}
        `)
        .replace('#include <logdepthbuf_fragment>', `
          vec3 viewRay = normalize(vViewPosition);
          vec3 towardCamera = transformDirectionByInverseViewMatrix(viewRay, viewMatrix);
          vec3 eye = (cameraPosition + uWorldOffset - vec3(0.0, uEarthCenterY, 0.0)) * 0.001;
          float eyeRadius = max(length(eye), 1e-4);
          const float surfaceRadius = EARTH_RADIUS - ${EARTH_MESH_SINK_M / 1000};
          float impact = length(cross(eye, towardCamera));
          float dotEye = dot(eye, towardCamera);
          bool hitSurface = dotEye > 0.0 && impact <= surfaceRadius;
          float halfChord = sqrt(max(0.0, (surfaceRadius - impact) * (surfaceRadius + impact)));
          float eyeAbove = max(eyeRadius - surfaceRadius, 0.0);
          float distanceKm = clamp(
            eyeAbove * (eyeRadius + surfaceRadius) / max(dotEye + halfChord, 1e-4),
            1e-4,
            eyeRadius + surfaceRadius
          );
          vec3 surfacePoint = eye - distanceKm * towardCamera;
          vec3 surfaceNormal = normalize(length(surfacePoint) > 1e-4 ? surfacePoint : vec3(0.0, 1.0, 0.0));
          vec3 surfaceViewPosition = viewRay * (1000.0 * distanceKm);
          #define vViewPosition surfaceViewPosition

          #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
            gl_FragDepth = log2(max(1.0 + surfaceViewPosition.z, 1.0)) * logDepthBufFC * 0.5;
          #else
            vec4 surfaceClip = projectionMatrix * vec4(-surfaceViewPosition, 1.0);
            gl_FragDepth = clamp(0.5 + 0.5 * surfaceClip.z / max(surfaceClip.w, 1e-4), 0.0, 1.0);
          #endif

          vec2 lonVec = length(surfaceNormal.xz) > 1e-6 ? vec2(surfaceNormal.z, -surfaceNormal.x) : vec2(0.0, 1.0);
          vec2 earthUv = vec2(atan(lonVec.x, lonVec.y) * RECIPROCAL_PI2,
            0.5 + asin(clamp(surfaceNormal.y, -1.0, 1.0)) * RECIPROCAL_PI);
          vec2 earthUvDx = dFdx(earthUv);
          vec2 earthUvDy = dFdy(earthUv);
          // 经度跨接缝时取周期内的梯度，避免一列像素误选整球最低分辨率的 mip。
          earthUvDx.x -= round(earthUvDx.x);
          earthUvDy.x -= round(earthUvDy.x);
          if (!hitSurface) discard;
        `)
        .replace('#include <map_fragment>', 'diffuseColor *= textureGrad(map, earthUv, earthUvDx, earthUvDy);')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * textureGrad(roughnessMap, earthUv, earthUvDx, earthUvDy).g;')
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
          normal = mat3(viewMatrix) * surfaceNormal;
          nonPerturbedNormal = normal;
        `)
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>\nreflectedLight.directSpecular /= 1.0 + reflectedLight.directSpecular / ${EARTH_SPECULAR_KNEE.toFixed(2)};`,
        )
        .replace('#include <opaque_fragment>', `
          float viewCos = max(dot(surfaceNormal, towardCamera), 0.0);
          float sunCos = -dot(towardCamera, uEarthSunDirection);
          float sunElevation = dot(surfaceNormal, uEarthSunDirection);

          // 曲率限制掠射光程。短距离用实走光程，长距离渐近于大气柱深度。
          float airLength = SCALE_HEIGHTS.x / (viewCos + sqrt(2.0 * SCALE_HEIGHTS.x / EARTH_RADIUS));
          float column = airLength * (1.0 - exp(-distanceKm / airLength));
          vec3 transmission = exp(-RAYLEIGH_EXTINCTION * column);
          float sunlight = smoothstep(-0.035, 0.12, sunElevation) * exp(-0.10 / (max(sunElevation, 0.0) + 0.07));
          vec3 earthRadiance = (1.0 - transmission) * (RAYLEIGH_SCATTERING / RAYLEIGH_EXTINCTION)
            * (rayleighPhaseAt(sunCos) * sunlight);
          outgoingLight = outgoingLight * transmission + atmosphereLight(earthRadiance, ${SKY_MAX_LUMINANCE}, uEarthNight);

          float limbWeight = (1.0 - smoothstep(0.025, 0.13, viewCos)) * smoothstep(2.0, 24.0, distanceKm);
          if (limbWeight > 0.0) {
            float radius = max(eyeRadius, EARTH_RADIUS);
            vec3 transmittance;
            bool hitsEarth;
            vec3 limb = scatterAtmosphere(eye * (radius / eyeRadius), radius, -towardCamera,
              uEarthSunDirection, sunCos, transmittance, hitsEarth);
            outgoingLight = mix(outgoingLight, uEarthSpaceColor + atmosphereLight(limb, ${SKY_MAX_LUMINANCE}, uEarthNight), limbWeight);
          }
          float surfaceLuminance = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
          outgoingLight *= min(1.0, 0.95 / max(surfaceLuminance, 1e-4)); // 线性 HDR，低于 Bloom 阈值。
          #include <opaque_fragment>
        `)
    }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'earth'
    mesh.frustumCulled = false
    mesh.position.y = this.earthCenterY + EARTH.equatorialRadius
    this.object.add(mesh)
    this.track(geometry, material, [colorMap, roughnessMap])
  }

  /**
   * 发射场附近陆地的示意色块，与海洋背景做区分（Florida 海岸线，纯装饰）。
   *
   * 半径 30 km，跨度上曲率下沉约 70 m——若仍用一张平面圆（如原实现），边缘会
   * 穿出 buildEarth() 画的地球球体。这里改成按到 ENU 原点的距离逐环细分的网格
   * （而不是球冠）：每个顶点的高度都直接调用 groundEnuZ，与发射台/塔共用同一套
   * 下沉公式，保证陆地表面与台/塔的落点严格自洽；球冠虽然能精确贴合地球球面，
   * 但需要额外一套球面参数化，且与 groundEnuZ 的抛物线近似（对 d 的二阶展开）
   * 会有微小（厘米级、可忽略）的不一致，不值得为装饰性色块引入两套曲率模型。
   *
   * 顶点高度计算保持原样不变（曲率下沉逻辑一个字没动）。着色不再走顶点色：
   * 半径 30 km 的地块只有 385 个顶点，沿半径每格 3750 m，跟随相机能看到的
   * 范围只有几百米，整个画面落在单个三角形内部——顶点色线性插值必然抹平成
   * 一片纯色（实机像素采样证实：跟随镜头下全画面是均匀的 #475133）。改成
   * `onBeforeCompile` 注入 GLSL，在片元着色器里按**世界坐标**逐像素算噪声，
   * 不依赖网格分辨率，任意观察距离都有细节。
   *
   * 权衡 `onBeforeCompile` vs 自写 `ShaderMaterial`：后者要自己重新实现
   * directionalLight/hemisphereLight 的光照积分，代价远大于收益；
   * `onBeforeCompile` 只替换 `diffuseColor`，PBR 光照仍走 three 内置管线，
   * 换来的风险是它注入的 `#include <xxx>` 锚点名称由 three 版本决定——
   * 已核对当前 three@0.185.1 的 meshphysical.glsl.js 仍有 `#include <common>`
   * （顶点/片元各一处）与 `#include <begin_vertex>`/`#include <color_fragment>`
   * 这三个锚点，跨大版本升级时需要重新核对。
   */
  private buildLandPatch(config: WorldSceneryConfig): void {
    const { center } = this.landPatch
    const geometry = buildLandPatchGeometry(this.landPatch)
    const coastMask = buildCoastMaskTexture(
      targetSite(config),
      new THREE.Vector2(center.x, center.z),
      LAND_PATCH_RADIUS,
      config.site === 'STARBASE' ? 'BOCA_CHICA' : 'CAPE_CANAVERAL',
    )
    const material = new THREE.MeshStandardMaterial({ roughness: 0.92 })

    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      Object.assign(shader.uniforms, CLOUD_UNIFORMS)
      shader.uniforms.uLandPatchCenter = { value: new THREE.Vector2(center.x, center.z) }
      shader.uniforms.uLandPatchRadius = { value: LAND_PATCH_RADIUS }
      shader.uniforms.uCoastMask = { value: coastMask }
      shader.uniforms.uCoastMaskHalfSize = { value: LAND_PATCH_RADIUS }
      shader.uniforms.uCoastMaskRange = { value: COAST_MASK_RANGE_M }
      shader.uniforms.uCoastWiggleFrequency = { value: LAND_COAST_WIGGLE_FREQUENCY }
      shader.uniforms.uCoastWiggleM = { value: LAND_COAST_WIGGLE_M }
      shader.uniforms.uLagoonColor = { value: LAND_COLOR_LAGOON }
      shader.uniforms.uRimLandColor = { value: EARTH_LAND_LOW_COLOR }
      // 逐像素法线的曲率中心：色块圆心正下方一个地球半径（圆心附近地面"局部水平"
      // 的口径，与箭体在发射台上竖直绘制一致）。RTLS 远端真实球面与之相差 0.13°，
      // 法线上不可辨。
      shader.uniforms.uCurvatureCenter = { value: new THREE.Vector3(center.x, center.y - EARTH.equatorialRadius, center.z) }
      shader.uniforms.uOceanTime = this.oceanTime
      shader.uniforms.uFineFrequency = { value: LAND_TEXTURE_FINE_FREQUENCY }
      shader.uniforms.uMidFrequency = { value: LAND_TEXTURE_MID_FREQUENCY }
      shader.uniforms.uCoarseFrequency = { value: LAND_TEXTURE_COARSE_FREQUENCY }
      shader.uniforms.uShallowSeaColor = { value: LAND_COLOR_SHALLOW_SEA }
      shader.uniforms.uOceanDeepColor = { value: EARTH_OCEAN_DEEP_COLOR }
      shader.uniforms.uVegetationColor = { value: LAND_COLOR_VEGETATION }
      shader.uniforms.uWetlandColor = { value: LAND_COLOR_WETLAND }
      shader.uniforms.uSandColor = { value: LAND_COLOR_SAND }
      injectLandPatchShaderCode(shader)
    }

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'land-patch'
    this.object.add(mesh)
    this.track(geometry, material, [coastMask])
  }

  /**
   * 发射场（launchComplex.ts）。整簇的**基准**锚在 `launchPadWorldPosition` 给出的
   * 精确 `up`，不能用 `groundEnuZ(到 ENU 原点的距离, …)` 反推——那条路径在 ASDS
   * 尺度（发射场距驳船 ~600 km）会把距离上的微小误差经 `d²/(2R)` 平方放大成上百米
   * 的竖向错位。组内每个设施相对发射台中心的**局部**下沉（半径几百米）用
   * `groundEnuZ` 的二阶近似仍然成立：基准 + 只吃局部偏移的曲率差分。
   */
  private buildLaunchPad(config: WorldSceneryConfig): void {
    const padBaseY = launchPadWorldPosition(config.recoveryMode, config.droneShipSite).y
    const siteElevationM = SITES.launchPad.elevation
    // siteElevationM 传两次（等价于只取 −d²/(2R) 的纯曲率项）：组内设施都假定与
    // 发射台中心同一名义海拔，彼此的差异只来自曲率。
    const groundYAtLocal = (dxM: number, dzM: number): number =>
      padBaseY + groundEnuZ(Math.hypot(dxM, dzM), siteElevationM, siteElevationM)
    const group = buildLaunchComplex({
      offset: launchPadOffset(config),
      groundYAtLocal,
      track: (geometry, material, textures) => this.track(geometry, material, textures),
    })
    this.object.add(group)
  }

  /**
   * 星舰基地（starbase.ts）。发射台在 ENU 原点正下方：原点是捕获面（离地 35 m，与仿真
   * 同一个站点），地面在 `launchPadWorldPosition(...).y`，组内局部下沉用 `groundEnuZ`
   * 做小范围曲率差分（同 buildLaunchPad 的口径）。
   */
  private buildStarbase(config: WorldSceneryConfig): Starbase {
    const siteElevationM = SITES.starbase.elevation
    const groundY = launchPadWorldPosition(config.recoveryMode, config.droneShipSite, config.site).y
    const starbase = buildStarbase({
      groundYAtLocal: (dxM, dzM) => groundY + groundEnuZ(Math.hypot(dxM, dzM), siteElevationM, siteElevationM),
      track: (geometry, material, textures) => this.track(geometry, material, textures),
    })
    this.object.add(starbase.group)
    return starbase
  }

  private buildTargetSite(config: WorldSceneryConfig): void {
    // 着陆区（RTLS 的坪 / ASDS 的驳船甲板）在 ENU 原点，d=0，所以没有曲率项。
    //
    // ⚠️ 这里**不能**用 `groundEnuZ(0, e, e)`（恒为 0，即站点的名义海拔面）。
    // 仿真的触地判据是 `derived.altitude <= 0`，即**海平面**，而 RTLS 着陆区
    // 名义海拔 3 m——箭体实际停在名义地表以下 3 m（docs/06 E56）。布景若画在
    // 名义海拔面上，落地瞬间箭体就有 3 m 陷进坪里。
    //
    // 渲染层的职责是画出物体**真实所在**，所以地面画在"仿真实际视为地面"的
    // 高度：altitude = 0 对应 enuZ = −站点海拔。发射台那侧不同——箭体确实停在
    // 发射场的名义地表上（altitude = 3），所以它仍按 groundEnuZ 走，两端各自
    // 贴合真实接触面。两端不等高正是 E56 这个仿真层不自洽在画面上的样子，
    // 不是渲染层的补偿。E56 的精确数字已在 06 文档留档。
    const targetElevationM = targetSiteElevation(config)
    const groundY = -targetElevationM
    const recoveryMode = config.recoveryMode

    if (recoveryMode === 'RTLS') {
      this.object.add(buildLandingZone(groundY, (geometry, material, textures) => this.track(geometry, material, textures)))
      return
    }

    // ASDS：驳船（droneShip.ts）+ 周围海面。甲板顶面**必须**钉死在触地平面 groundY
    // ——那是箭体与甲板的真实接触面；甲板本体向下延伸一个干舷，海面整体下移同样
    // 的量（见 DRONE_SHIP_FREEBOARD_M 与 buildSeaPatch）。
    this.object.add(
      buildDroneShip(groundY, DRONE_SHIP_FREEBOARD_M, (geometry, material, textures) => this.track(geometry, material, textures)),
    )
    this.buildSeaPatch(targetElevationM)
  }

  /**
   * ASDS 驳船周围的海面色块。中心取 ENU 原点（0,0,0）——驳船站点本身就是
   * ENU 原点，不像陆地色块那样需要偏移到发射场。复用 `buildLandPatchGeometry`
   * 的曲率下沉网格：圆心距 ENU 原点 d=0，`groundEnuZ` 在这里没有"到原点距离"
   * 的绝对值问题（缺陷 5 只发生在圆心远离原点的陆地色块上）——圆心的精确
   * 世界 Y 直接传 `-targetElevationM`（即 buildTargetSite 里的触地平面
   * `groundY`，也是甲板顶面所在高度），`siteElevationM` 传 0（驳船站点海拔
   * 本身就是 0），顶点高度逻辑本身不改。
   *
   * 但海面不能画在 `groundY`：那是箭体/甲板的接触面，真实驳船甲板本就高出
   * 水面一个干舷，仿真把两者等同是 E56 类不自洽在 ASDS 侧的同源分支（见
   * `DRONE_SHIP_FREEBOARD_M` 注释）。这里把箭体-甲板的自洽放在主体位置，
   * 用整体下移 `mesh.position.y = -DRONE_SHIP_FREEBOARD_M` 把这份不自洽推给
   * 海面这个纯装饰量——只平移网格，不碰 `buildLandPatchGeometry` 的顶点
   * 高度公式，曲率下沉逻辑原样保留。
   *
   * 着色同陆地色块的教训：不能走顶点色（同样的网格密度会被插值抹平成纯色，
   * 见 buildLandPatch 注释），改用 onBeforeCompile 在片元着色器里按世界坐标
   * 逐像素叠加两个尺度的噪声（细碎涟漪 + 大尺度涌浪），做出可辨的明暗变化。
   */
  private buildSeaPatch(targetElevationM: number): void {
    const geometry = buildLandPatchGeometry({
      center: new THREE.Vector3(0, -targetElevationM, 0),
      siteElevationM: 0,
      launchDistanceM: 0,
      tiltBlend: false,
    })
    // 粗糙度由着色器按距离给（ocean.ts），这里的标量只是占位
    const material = new THREE.MeshStandardMaterial({ roughness: 0.1, metalness: 0 })
    const seaLevelY = -targetElevationM - DRONE_SHIP_FREEBOARD_M
    this.seaLevelY = seaLevelY

    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      Object.assign(shader.uniforms, CLOUD_UNIFORMS)
      shader.uniforms.uOceanTime = this.oceanTime
      shader.uniforms.uSeaCurvatureCenter = { value: new THREE.Vector3(0, seaLevelY - EARTH.equatorialRadius, 0) }
      shader.uniforms.uShipFoamHalfExtent = { value: new THREE.Vector2(DRONE_SHIP_FOAM_HALF_LENGTH_M, DRONE_SHIP_FOAM_HALF_WIDTH_M) }
      shader.uniforms.uSeaPatchRadius = { value: LAND_PATCH_RADIUS }
      shader.uniforms.uSeaRippleFrequency = { value: SEA_RIPPLE_FREQUENCY }
      shader.uniforms.uSeaSwellFrequency = { value: SEA_SWELL_FREQUENCY }
      shader.uniforms.uSeaShallowColor = { value: SEA_PATCH_SHALLOW_COLOR }
      shader.uniforms.uSeaDeepColor = { value: SEA_PATCH_DEEP_COLOR }
      injectSeaPatchShaderCode(shader)
    }

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'sea-surface'
    mesh.position.y = -DRONE_SHIP_FREEBOARD_M
    this.object.add(mesh)
    this.track(geometry, material)
  }

  /** 每帧调用：推进海浪（吃仿真时间，暂停时浪也停）。 */
  update(simTimeS: number): void {
    this.oceanTime.value = simTimeS
  }

  /** 星舰基地机构状态（滑车高度、夹臂开合、加注臂）；卡纳维拉尔角布景下为空操作。 */
  setCatchMechanism(state: CatchMechanismState): void {
    this.starbase?.setMechanism(state)
  }

  /** 场站灯光与地球空气透视共用昼夜状态。 */
  setNightMode(night: boolean): void {
    this.earthNight.value = night ? 1 : 0
    applySiteNightMode(this.object, night)
  }

  dispose(): void {
    for (const { geometry, material, textures } of this.disposables) {
      geometry.dispose()
      material.dispose()
      if (textures) {
        for (const texture of textures) texture.dispose()
      }
    }
  }
}

/**
 * 距 ENU 原点水平距离 `distanceM`、海拔 `siteElevationM` 的地面点，在场景 ENU 系
 * 里的 z（即 Three 场景的 y，见 adapters.ts 的 enuToThreeVector3）。
 *
 * 由实测反推的关系式（派工契约 §0，已用几何核算对上）：
 *   derived.enuPosition.z = altitude − elevation(目标点) − d²/(2R)
 * 这里把「箭体高度」换成「地面点自身海拔」，同一套公式就能算任意地面地标的
 * 下沉量。distanceM=0 且 siteElevationM=targetElevationM（即目标点自身）时
 * 结果恒为 0——ENU 原点锚定在目标点的地表，不是海平面。
 *
 * 仅供布景使用，不参与任何物理判据。
 *
 * ⚠️ **这只是个二阶泰勒近似，只在 `distanceM` 是"小尺度局部差分"时可靠**，
 * 不能拿它去算离 ENU 原点几百公里外某点的绝对高度。`d²/(2R)` 是球面弧垂
 * `R(1−cos(d/R))` 的二阶展开，d 越大截断误差越大：实测 d=580 km（ASDS 发射场
 * 距驳船的量级）时两者本身就已经相差约 30 m；如果喂进这个函数的 `distanceM`
 * 还是靠另一个近似（例如早前的等距圆柱经纬度展开）算出来的，误差还会因为
 * 是**距离误差**而不是直接的高度误差，被 `d²/(2R)` 的导数 `d/R`（在这个尺度
 * 约 0.09）放大——两者叠加实测能到 **104.7 m**（缺陷 2）。同一个坑后来又在
 * 陆地色块的顶点高度上踩了一次：色块圆心锚在发射台，顶点高度却仍按"到 ENU
 * 原点的全程距离"调用本函数，ASDS 下把发射台圆盘、支座、箭体下段整个埋进
 * 地里 34.6 m（缺陷 5，见交付报告）。
 *
 * 本文件目前对本函数的用法审计（供后来人添加新调用点时对照）：
 *   - `buildLaunchPad` 的 `groundYAtLocal`：✅ 局部差分。基准锚定精确
 *     `launchPadWorldPosition(...).y`，`distanceM` 只传"到发射台中心"的局部
 *     偏移（半径几百米），不传到 ENU 原点的距离。
 *   - `buildLandPatchGeometry`：✅ 局部差分（缺陷 5 修复后）。基准锚定
 *     `centerY`（陆地色块传精确 `up`，海面色块传 `-targetElevationM`，两者
 *     在各自圆心都是精确值），`distanceM` 只传"到色块圆心"的局部偏移
 *     （半径 ≤ `LAND_PATCH_RADIUS`=30 km，二阶近似在这个尺度成立）。
 *   - `trajectory.ts::appendGroundProjectionPoint`：⚠️ 绝对值用法，未修。
 *     传入的是历史轨迹点到 ENU 原点的**真实**水平距离（这个距离本身是精确的
 *     ENU 坐标算出来的，不含等距圆柱近似那一层误差），只承担 `d²/(2R)` 自身
 *     的二阶截断误差——量级上是"缺陷 5 两个误差源里较小的那一个"（约几十米
 *     量级，ASDS 全程上限），不是"缺陷 2/5 那种百米级"。这是一条纯装饰性的
 *     地面投影虚线（不是实体几何，不会把任何东西"埋起来"），且只在箭体离
 *     ENU 原点很远时才明显偏差——那也正是箭体本身离镜头最远、误差最不显眼
 *     的阶段。因为轨迹点的水平距离逐帧连续变化、没有单一"色块圆心"可供局部
 *     差分，要精确修复需要给每个轨迹点单独做 ECEF 级换算，超出这次返工的
 *     范围，如实记录为已知限制，未处理。
 */
export function groundEnuZ(distanceM: number, siteElevationM: number, targetElevationM: number): number {
  return siteElevationM - targetElevationM - (distanceM * distanceM) / (2 * EARTH.equatorialRadius)
}

/**
 * 回收目标站点（ENU 原点所在地）本身。RTLS 是固定设施 LZ-1；ASDS 是按当次
 * 弹道布放的驳船——`config.droneShipSite` 为 `null` 时才退回 `SITES.droneShip`
 * 这个典型值，与 `sim/simulation.ts::pickTargetSite` 的回退语义严格一致
 * （两处若不一致，布景画的驳船位置就会和仿真实际使用的对不上，正是这次要修
 * 的缺陷）。
 */
function targetSite(config: WorldSceneryConfig): GeodeticSite {
  // 超重 / 飞船的 ENU 原点在捕获面上，与仿真 core/sites.ts targetSiteFor 同一个站点
  if (config.site === 'STARBASE') return STARBASE_SITES.catch
  if (config.recoveryMode === 'RTLS') return SITES.landingZone
  return config.droneShipSite ?? SITES.droneShip
}

/** 回收目标点（ENU 原点所在地）的海拔 (m)。 */
function targetSiteElevation(config: WorldSceneryConfig): number {
  return targetSite(config).elevation
}

/**
 * 发射场相对当前回收目标点（ENU 原点）的精确 ENU 偏移。ECEF 差分 + 旋转
 * （`adapters.ts::preciseGeodeticOffsetEnu`），任意距离都准，取代了原来在
 * RTLS 尺度凑合、在 ASDS 尺度（~600 km）会错出 14+ km 的等距圆柱近似
 * （详见 preciseGeodeticOffsetEnu 的注释与本次交付报告）。
 */
function launchPadOffsetEnu(config: WorldSceneryConfig): PreciseGeodeticOffsetEnu {
  return preciseGeodeticOffsetEnu(targetSite(config), launchSite(config), EARTH.equatorialRadius, EARTH.polarRadius)
}

/** 发射工位：猎鹰 9 号在 LC-39A，超重 / 飞船在星舰基地（与捕获工位同一处）。 */
function launchSite(config: WorldSceneryConfig): GeodeticSite {
  return config.site === 'STARBASE' ? SITES.starbase : SITES.launchPad
}

/**
 * 发射场相对当前回收目标点（ENU 原点）的水平场景坐标偏移（x/z 分量，y 分量
 * 由调用方另行处理——建筑群整体基准用 `launchPadWorldPosition` 的精确 `up`，
 * 组内每栋建筑的局部下沉用 `groundEnuZ` 做小范围曲率差分，这里恒为 0）。
 */
function launchPadOffset(config: WorldSceneryConfig): THREE.Vector3 {
  const { east, north } = launchPadOffsetEnu(config)
  return enuToThreeVector3({ x: east, y: north, z: 0 })
}

/**
 * 发射台在场景坐标系里的世界位置（含 y）。y 直接取
 * `preciseGeodeticOffsetEnu` 的精确 `up`，**不再**经 `groundEnuZ(距离,…)` 反推
 * ——那是把 ECEF 精确解换成一个二阶泰勒近似再用，distance 稍有误差就会被
 * `d²/(2R)` 平方放大（ASDS 尺度上实测放大成 104.7 m 的竖向错位，装不下箭体，
 * 见交付报告）。凡是要跟箭体/触地判据严格对齐的量都必须走这条路径。
 *
 * 供 PAD 相机机位与发射台支座（launchComplex.ts buildLaunchMount）使用——PAD 机位需要在发射台
 * 与着陆区两个候选点间按距火箭远近切换（见 cameras.ts selectPadSite），这里只
 * 负责给出前者的真实坐标，后者（着陆区）就是 ENU 原点，调用方直接用
 * `Vector3(0, 0, 0)` 即可，不需要另开函数。
 */
export function launchPadWorldPosition(
  recoveryMode: RecoveryMode,
  droneShipSite: GeodeticSite | null = null,
  site: RenderSite = 'CAPE',
): THREE.Vector3 {
  const config: WorldSceneryConfig = { recoveryMode, droneShipSite, site }
  const { east, north, up } = launchPadOffsetEnu(config)
  const horizontal = enuToThreeVector3({ x: east, y: north, z: 0 })
  return new THREE.Vector3(horizontal.x, up, horizontal.z)
}

/**
 * 陆地色块几何：以 `center`（发射场的场景坐标偏移）为圆心、半径
 * `LAND_PATCH_RADIUS` 的同心环网格，每个顶点按其到 ENU 原点（场景坐标系原点）
 * 的真实水平距离调用 groundEnuZ 下沉，而不是整体贴一个常数高度——半径 30 km
 * 的跨度上边缘比圆心多沉约 70 m，一张平面圆会在边缘处穿出地球球体。
 */
/**
 * 某一点的**地面海拔**，按仿真实际把哪儿当地面来取，而不是站点的名义海拔。
 *
 * 仿真在两端对"地面"的取法不一致（docs/06 E56）：着陆区的触地判据是
 * `altitude <= 0`（海平面），而箭体在发射场停在站点名义海拔 3 m 上。
 * **没有任何单一等高面能同时贴合这两个接触点**——所以这里在两端之间按水平
 * 距离线性过渡：原点（着陆区）取 0，发射场取其站点海拔。
 *
 * RTLS 下落差 3 m 摊在 14.85 km 上，坡度 0.02%，视觉上不可辨；ASDS 的目标点
 * 海拔本就是 0，两端一致，过渡项退化为无影响。
 *
 * 这不是补偿——它让布景在两个真实接触点上都精确，中间那点差值是仿真层不自洽
 * 在画面上的样子。E56 的精确数字已在 06 文档留档。
 */
export function simGroundElevation(
  distanceM: number,
  launchDistanceM: number,
  launchElevationM: number,
): number {
  if (launchDistanceM <= 0) return launchElevationM
  const ratio = Math.min(1, Math.max(0, distanceM / launchDistanceM))
  return ratio * launchElevationM
}

/**
 * 圆心的世界 Y 取精确坐标。二阶曲率近似只用于圆心周围 30 km。
 *
 * `center.y + groundEnuZ(到圆心的局部距离, …)` 求的是**圆心处切平面**里的曲率下沉，
 * 而场景坐标系是**回收目标点（ENU 原点）处**的切平面，两者之间差一个线性倾斜项
 * `−(P−C)·C / R`（二阶展开 −|P|²/2R 与 −|C|²/2R − |P−C|²/2R 之差）。只用局部下沉
 * 时，RTLS 色块在着陆区一侧比真实地面低 34.6 m（着陆区周围根本没有陆地，露出的
 * 是地球球体的海洋贴图），最远处差 69.6 m；ASDS 色块边缘差 2.7 km（实测探针）。
 *
 * 但发射台附近必须保持"局部水平"：箭体按仿真姿态在场景里竖直绘制，ASDS 下发射场
 * 离原点 580 km，真实球面在场景里倾斜 5.2°，照搬会让箭体与地面肉眼可见地歪斜，
 * 建筑群也按局部水平落地（launchComplex.ts）。所以倾斜项按到圆心的距离平滑开启：
 * 2 km 内为 0（与建筑群、箭体一致），8 km 外全量（目标点附近与 −|P|²/2R 精确一致）。
 * 只有目标点落在色块内（RTLS）时才开——ASDS 的目标点远在色块外，色块只服务
 * 发射场一带，保持局部水平即可。
 */
function landPatchHeightAt(patch: LandPatchSurface, x: number, z: number, localDistanceM: number): number {
  const { center, siteElevationM, launchDistanceM, tiltBlend } = patch
  const elevation = simGroundElevation(Math.hypot(x, z), launchDistanceM, siteElevationM)
  let y = center.y + groundEnuZ(localDistanceM, elevation, siteElevationM)
  if (tiltBlend) {
    const t = THREE.MathUtils.clamp((localDistanceM - TILT_BLEND_START_M) / (TILT_BLEND_END_M - TILT_BLEND_START_M), 0, 1)
    const weight = t * t * (3 - 2 * t)
    y -= (weight * ((x - center.x) * center.x + (z - center.z) * center.z)) / EARTH.equatorialRadius
  }
  return y
}

function buildLandPatchGeometry(patch: LandPatchSurface): THREE.BufferGeometry {
  const { center } = patch
  const positions: number[] = []
  const indices: number[] = []

  const pushVertex = (worldX: number, worldZ: number): void => {
    const localDistanceM = Math.hypot(worldX - center.x, worldZ - center.z)
    positions.push(worldX, landPatchHeightAt(patch, worldX, worldZ, localDistanceM), worldZ)
  }

  // index 0：圆心
  pushVertex(center.x, center.z)

  // 之后每环 LAND_PATCH_SEGMENTS 个顶点，ring 从 1 到 LAND_PATCH_RINGS
  for (let ring = 1; ring <= LAND_PATCH_RINGS; ring++) {
    const radius = (ring / LAND_PATCH_RINGS) * LAND_PATCH_RADIUS
    for (let seg = 0; seg < LAND_PATCH_SEGMENTS; seg++) {
      const theta = (seg / LAND_PATCH_SEGMENTS) * Math.PI * 2
      pushVertex(center.x + radius * Math.cos(theta), center.z + radius * Math.sin(theta))
    }
  }

  const ringStartIndex = (ring: number): number => 1 + (ring - 1) * LAND_PATCH_SEGMENTS

  // 圆心到第一环：三角扇。顶点顺序 (中心, b, a) 而非 (中心, a, b)——法线要朝 +Y
  // （地面朝上、朝向相机），叉积按右手定则算出来的朝向由绕行方向决定，写反了
  // 地块在默认单面材质下会从上方看不见。
  for (let seg = 0; seg < LAND_PATCH_SEGMENTS; seg++) {
    const a = ringStartIndex(1) + seg
    const b = ringStartIndex(1) + ((seg + 1) % LAND_PATCH_SEGMENTS)
    indices.push(0, b, a)
  }

  // 相邻环之间：四边形拆两个三角形，同样为保证 +Y 朝上的绕行方向
  for (let ring = 1; ring < LAND_PATCH_RINGS; ring++) {
    for (let seg = 0; seg < LAND_PATCH_SEGMENTS; seg++) {
      const nextSeg = (seg + 1) % LAND_PATCH_SEGMENTS
      const innerA = ringStartIndex(ring) + seg
      const innerB = ringStartIndex(ring) + nextSeg
      const outerA = ringStartIndex(ring + 1) + seg
      const outerB = ringStartIndex(ring + 1) + nextSeg
      indices.push(innerA, outerB, outerA, innerA, innerB, outerB)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/**
 * 用 SphereGeometry 的闭合拓扑，在 ENU 上方加密纬线。掠射时每一段弦都要贴近
 * 解析球面，尤其是低空相机正对的极点附近。顶点直接写成相对海平面的坐标，避免
 * 在 GPU 上让 6378 km 量级的平移与顶点坐标相消，再计算近地深度。
 */
function buildEarthGeometry(): THREE.SphereGeometry {
  const radius = EARTH.equatorialRadius - EARTH_MESH_SINK_M
  const widthSegments = 256
  const heightSegments = 192
  const geometry = new THREE.SphereGeometry(radius, widthSegments, heightSegments)
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const uv = geometry.getAttribute('uv')

  for (let row = 0; row <= heightSegments; row++) {
    const angle = Math.PI * row / heightSegments
    const theta = angle - 0.65 * Math.sin(angle)
    const radial = row === 0 || row === heightSegments ? 0 : Math.sin(theta)
    const up = Math.cos(theta)
    const y = -EARTH_MESH_SINK_M - 2 * radius * Math.sin(theta / 2) ** 2
    for (let col = 0; col <= widthSegments; col++) {
      const phi = 2 * Math.PI * (col % widthSegments) / widthSegments
      const x = -Math.cos(phi) * radial
      const z = Math.sin(phi) * radial
      const i = row * (widthSegments + 1) + col
      position.setXYZ(i, radius * x, y, radius * z)
      normal.setXYZ(i, x, up, z)
      uv.setY(i, 1 - theta / Math.PI)
    }
  }
  return geometry
}

const EARTH_TEXTURE_WIDTH = 1024
const EARTH_TEXTURE_HEIGHT = 512
let earthSurfacePixels: ReturnType<typeof generateEarthSurfacePixels> | undefined

/** 生成同源的颜色和粗糙度像素，低频地貌在经度方向平铺。 */
function generateEarthSurfacePixels() {
  const width = EARTH_TEXTURE_WIDTH
  const height = EARTH_TEXTURE_HEIGHT
  const color = new Uint8Array(width * height * 4)
  const roughness = new Uint8Array(width * height * 4)
  const sea = new THREE.Color()
  const land = new THREE.Color()
  const srgb = { r: 0, g: 0, b: 0 }
  const { smoothstep, lerp } = THREE.MathUtils

  // UV 极点是 ENU 上轴。把地理极点向正北倾斜，卡纳维拉尔角附近落在中纬度。
  const referenceLatitude = THREE.MathUtils.degToRad(SITES.launchPad.latitude)
  const sinLatitude = Math.sin(referenceLatitude)
  const cosLatitude = Math.cos(referenceLatitude)
  const longitudeSin = new Float64Array(width)
  const longitudeCos = new Float64Array(width)
  for (let col = 0; col < width; col++) {
    const phi = 2 * Math.PI * (col + 0.5) / width
    longitudeSin[col] = Math.sin(phi)
    longitudeCos[col] = Math.cos(phi)
  }

  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / height
    const theta = (1 - v) * Math.PI
    const radial = Math.sin(theta)
    const axial = Math.cos(theta) * sinLatitude
    // UV 两极的所有经线汇合，在极点收敛到同一颜色。
    const poleBlend = smoothstep(radial, 0, 0.075)
    const localCoast = smoothstep(v, 0.89, 0.965)
    for (let col = 0; col < width; col++) {
      const u = (col + 0.5) / width
      const latitude = Math.abs(axial - radial * longitudeSin[col]! * cosLatitude)
      const detail = lerp(0.5, tileableFbm(u, v, 24, 4, 113), poleBlend)
      const aridity = lerp(0.5, tileableFbm(u, v, 6, 2, 79), poleBlend)
      const continents = lerp(0.43, tileableFbm(u + (aridity - 0.5) * 0.08, v, 3, 5, 41), poleBlend)
      // 近站点只保留西侧大片陆地与东侧大西洋的方向关系，近景岸线由陆地色块负责。
      const west = radial * longitudeCos[col]!
      const coastalPlain = lerp(0.42, 0.69, smoothstep(west + (detail - 0.5) * 0.035, 0.01, 0.055))
      const elevation = lerp(continents, coastalPlain, localCoast) + (detail - 0.5) * 0.10
      const shelf = smoothstep(elevation, 0.44, 0.58)
      const inland = smoothstep(elevation, 0.57, 0.67)
      const landness = smoothstep(elevation, 0.566, 0.604)
      const ridge = 1 - Math.abs(2 * detail - 1)
      const highland = smoothstep(elevation + 0.08 * ridge, 0.71, 0.87)

      const dryBelt = smoothstep(latitude, 0.20, 0.37) * (1 - smoothstep(latitude, 0.53, 0.72))
      const desert = dryBelt * smoothstep(aridity, 0.42, 0.66)
      const ice = smoothstep(latitude + (detail - 0.5) * 0.08, 0.88, 0.97)

      sea.copy(EARTH_OCEAN_DEEP_COLOR).lerp(EARTH_OCEAN_SHALLOW_COLOR, shelf)
      land.copy(EARTH_LAND_PLAIN_COLOR).lerp(EARTH_LAND_LOW_COLOR, inland * (0.35 + 0.65 * detail))
        .lerp(EARTH_LAND_HIGH_COLOR, highland).lerp(EARTH_DESERT_COLOR, desert)
      sea.lerp(land, landness).lerp(EARTH_ICE_COLOR, ice * (0.9 + 0.1 * detail))
      // THREE.Color 的分量在线性空间，颜色贴图的字节按 sRGB 编码。
      sea.getRGB(srgb, THREE.SRGBColorSpace)

      const i = (row * width + col) * 4
      color[i] = Math.round(srgb.r * 255)
      color[i + 1] = Math.round(srgb.g * 255)
      color[i + 2] = Math.round(srgb.b * 255)
      color[i + 3] = 255
      const seaRoughness = lerp(0.34, 0.28, shelf)
      const landRoughness = lerp(0.84, 0.97, Math.max(highland, desert))
      const roughnessByte = Math.round(lerp(lerp(seaRoughness, landRoughness, landness), 0.92, ice) * 255)
      roughness[i] = roughnessByte
      roughness[i + 1] = roughnessByte
      roughness[i + 2] = roughnessByte
      roughness[i + 3] = 255
    }
  }

  return { color, roughness }
}

export function buildEarthSurfaceTextures(): { colorMap: THREE.DataTexture; roughnessMap: THREE.DataTexture } {
  // 缓存像素，贴图和 GPU 资源仍由每个布景单独持有。
  const { color, roughness } = (earthSurfacePixels ??= generateEarthSurfacePixels())
  const colorMap = new THREE.DataTexture(color, EARTH_TEXTURE_WIDTH, EARTH_TEXTURE_HEIGHT, THREE.RGBAFormat)
  const roughnessMap = new THREE.DataTexture(roughness, EARTH_TEXTURE_WIDTH, EARTH_TEXTURE_HEIGHT, THREE.RGBAFormat)
  colorMap.colorSpace = THREE.SRGBColorSpace
  roughnessMap.colorSpace = THREE.NoColorSpace
  for (const map of [colorMap, roughnessMap]) {
    map.wrapS = THREE.RepeatWrapping
    map.wrapT = THREE.ClampToEdgeWrapping
    map.magFilter = THREE.LinearFilter
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.generateMipmaps = true
    map.anisotropy = 8
    map.needsUpdate = true
  }

  return { colorMap, roughnessMap }
}

// ============================================================
// 陆地色块的片元级着色器（onBeforeCompile 注入，见 buildLandPatch 注释）
//
// ⚠️ 已知限制：陆地色块仍然吃场景雾（按要求保留，其 30 km 半径与雾的整定
// 尺度一致），而地球球体已关闭雾（buildEarth 的 fog:false）。两者在色块最外
// 两环渐隐到 EARTH_OCEAN_DEEP_COLOR 的交界处，理论上可能出现台阶——色块这
// 一侧的颜色经过雾混合，地球那一侧是原始色，相机距离越远两者差异越明显。
// 近距离（发射/回收阶段的主要观察范围，色块边缘距相机多在数十公里内，雾
// 遮蔽 <15%）这个差异很小；未做远距离下的实机验证，也没有尝试让渐隐目标色
// 按雾混合后的观感动态取值——那需要在 shader 里重新实现 three 内置的雾公式
// 并保持和 scene.ts 的 FogExp2 参数同步，复杂度和收益不成比例，如实记录不
// 强行解决。
// ============================================================

/**
 * 噪声函数：sin 哈希 + 双线性值噪声，按世界坐标逐像素采样（GLSL 不能 import
 * TS，这是 onBeforeCompile 这条路子的固有限制，见 sky.ts 头部注释同类说明）。
 * landFbm 固定 3 个倍频，不用可变长度循环——避免不同 GLSL/WebGL 版本对变量
 * 边界循环的兼容性差异，装饰性噪声不需要更多倍频。
 */
const LAND_PATCH_NOISE_GLSL = /* glsl */ `
float landHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float landValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float n00 = landHash(i);
  float n10 = landHash(i + vec2(1.0, 0.0));
  float n01 = landHash(i + vec2(0.0, 1.0));
  float n11 = landHash(i + vec2(1.0, 1.0));
  return mix(mix(n00, n10, u.x), mix(n01, n11, u.x), u.y);
}
float landFbm(vec2 p) {
  float sum = 0.0;
  float amplitude = 0.5;
  float frequency = 1.0;
  float normalizer = 0.0;
  for (int i = 0; i < 3; i++) {
    sum += landValueNoise(p * frequency) * amplitude;
    normalizer += amplitude;
    amplitude *= 0.5;
    frequency *= 2.0;
  }
  return sum / normalizer;
}
`

/**
 * 陆地色块主色函数：岸线判据（东侧过渡为大西洋，噪声扰动海岸线走向）+
 * 沙岸/植被/湿地混合，与原来的 TS 版 landPatchColor 逻辑一一对应（该函数
 * 已删除，颜色现在只在 GPU 侧算一份，不再维护两份）。
 *
 * 在此基础上叠加三个独立尺度的地貌细节噪声——uFineFrequency（几十米）/
 * uMidFrequency（几百米）/ uCoarseFrequency（公里级）——按世界坐标逐像素
 * 采样，是这次返工要解决的核心问题：原来的顶点色在 385 个顶点上插值，
 * 30 km 范围每格 3.75 km，跟随相机看到的几百米范围整个落在一个三角形内部，
 * 插值必然抹平成纯色（实机像素采样证实：起飞画面全屏 #475133）；片元着色器
 * 不依赖网格分辨率，任意观察距离都有未被插值抹平的细节。
 */
const LAND_PATCH_COLOR_GLSL = /* glsl */ `
uniform vec2 uLandPatchCenter;
uniform float uLandPatchRadius;
uniform vec3 uCurvatureCenter;
uniform sampler2D uCoastMask;
uniform float uCoastMaskHalfSize;
uniform float uCoastMaskRange;
uniform float uCoastWiggleFrequency;
uniform float uCoastWiggleM;
uniform float uFineFrequency;
uniform float uMidFrequency;
uniform float uCoarseFrequency;
uniform vec3 uShallowSeaColor;
uniform vec3 uOceanDeepColor;
uniform vec3 uLagoonColor;
uniform vec3 uRimLandColor;
uniform vec3 uVegetationColor;
uniform vec3 uWetlandColor;
uniform vec3 uSandColor;

/** 本像素是陆地的程度 [0,1]，由 landPatchSurfaceColor 写出，供后面的粗糙度注入读取。 */
float landPatchLandness = 1.0;

/**
 * 把 fbm 的输出重新拉伸到接近满量程 [0,1]。
 *
 * 多倍频叠加把分布压向中值：实测 20000 个采样点，p5~p95 只跨 0.430，90% 的
 * 值挤在 [0.285, 0.715] 内。直接拿这样的值当 mix() 的权重，两个端点色永远
 * 混成中间那一个均值色——纯植被和纯湿地一次都不会出现，画面上就是一片
 * 均匀色。这不是振幅不够，是**分布形状**不对，靠调大系数解决不了。
 * smoothstep 在实测的 p5/p95 位置上做重映射，把中间那一坨拉开。
 */
float landContrast(float noise) {
  return smoothstep(0.285, 0.715, noise);
}

vec3 landPatchSurfaceColor(vec2 worldXZ) {
  vec2 offset = worldXZ - uLandPatchCenter;

  // 岸线：coastline.ts 烘焙的有符号距离（陆地正、水域负），再叠一档几百米波长的
  // 噪声把多边形直边揉弯。
  vec4 mask = texture2D(uCoastMask, (offset + uCoastMaskHalfSize) / (2.0 * uCoastMaskHalfSize));
  float coastDistM = (mask.r * 255.0 - 128.0) / 127.0 * uCoastMaskRange;
  if (coastDistM < uCoastWiggleM + 120.0) {
    coastDistM += (landFbm(worldXZ * uCoastWiggleFrequency) - 0.5) * 2.0 * uCoastWiggleM;
  }
  // 水陆交界 30 m 内软过渡，避免一条锯齿硬边
  landPatchLandness = smoothstep(-15.0, 15.0, coastDistM);
  // 陆地的水深权重恒为 0；保留原 mix 的浅水端点，避免驱动重排插值时变一个尾数位。
  bool lagoon = mask.g > 0.5;
  vec3 color = lagoon ? uLagoonColor * 1.15 : uShallowSeaColor;
  if (landPatchLandness < 1.0) {
    // 外海离岸 2.5 km 内由浅转深，潟湖浅而偏绿褐、很快到底。
    float depthT = clamp(-coastDistM / (lagoon ? 800.0 : 2500.0), 0.0, 1.0);
    color = lagoon
      ? mix(uLagoonColor * 1.15, uLagoonColor * 0.8, depthT)
      : mix(uShallowSeaColor, uOceanDeepColor, depthT);
  }
  if (landPatchLandness > 0.0) {
    float fineN = landFbm(worldXZ * uFineFrequency);
    float midN = landFbm(worldXZ * uMidFrequency);
    float coarseN = landFbm(worldXZ * uCoarseFrequency);
    float inlandNoise = midN * 0.7 + fineN * 0.3;
    vec3 land = mix(uVegetationColor, uWetlandColor, landContrast(inlandNoise));
    float sandPatch = landContrast(landFbm(worldXZ * uCoarseFrequency + 17.0));
    float beach = 1.0 - smoothstep(25.0, 110.0, coastDistM);
    land = mix(land, uSandColor, max(beach * 0.85, sandPatch * 0.4));
    color = mix(color, land, landPatchLandness);

    float fineDetail = landContrast(fineN) - 0.5;
    float midDetail = landContrast(midN) - 0.5;
    float coarseDetail = landContrast(coarseN) - 0.5;
    float detail = fineDetail * 0.10 + midDetail * 0.14 + coarseDetail * 0.16;
    color *= 1.0 + detail * landPatchLandness;
  }

  // 色块外缘渐隐：陆地向深绿、水域向深海——外面是程序化地球，按各自的类别收口，
  // 不再一律收成一圈海色（西侧大片陆地突然变成一道环形海岸）。
  float edgeFade = clamp(length(offset) / uLandPatchRadius, 0.0, 1.0);
  float fadeT = smoothstep(0.75, 1.0, edgeFade);
  color = mix(color, mix(uOceanDeepColor, uRimLandColor, landPatchLandness), fadeT);

  return color;
}
`

/**
 * 把上面两段 GLSL 注入 MeshStandardMaterial 的内置着色器模板，替换掉
 * `diffuseColor`、粗糙度和法线，并按水域覆盖率压缩 three 算出的直射高光。
 *
 * 导出仅为让单测能独立验证「真的执行了注入」而不是重新实现一遍字符串替换
 * （与 sky.ts 导出 SKY_FRAGMENT_SHADER 供守卫测试同一个目的）。
 */
export function injectLandPatchShaderCode(shader: { vertexShader: string; fragmentShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `uniform vec3 uWorldOffset;\nvarying vec3 vLandWorldPosition;\n#include <common>`)
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\nvLandWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz + uWorldOffset;`,
    )

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `varying vec3 vLandWorldPosition;\nuniform float uOceanTime;\n${LAND_PATCH_NOISE_GLSL}\n${OCEAN_WAVES_GLSL}\n${CLOUD_DENSITY_GLSL}\n${LAND_PATCH_COLOR_GLSL}\n#include <common>`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>\ndiffuseColor.rgb = landPatchSurfaceColor(vLandWorldPosition.xz);\n${cloudShadowChunk('vLandWorldPosition')}`,
    )
    // 水面低粗糙度（随距离抬高，见 ocean.ts）：吃环境贴图得到天空反射与菲涅尔，陆地保持哑光
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
       float waveFootprint = oceanFootprint(vLandWorldPosition);
       if (landPatchLandness < 1.0) {
         roughnessFactor = mix(oceanRoughness(waveFootprint), roughnessFactor, landPatchLandness);
       }`,
    )
    // 逐像素曲率法线 + 水域叠海浪坡度：网格每个三角形跨一公里多，插值法线在低粗糙度
    // 水面上会显出一块块折面高光；直接按"指向曲率中心的反方向"算，任何尺度都光滑。
    .replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n${oceanNormalChunk('vLandWorldPosition', 'uCurvatureCenter', '1.0 - landPatchLandness')}`,
    )
    .replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
       reflectedLight.directSpecular = mix(${OCEAN_DIRECT_SPECULAR_GLSL}, reflectedLight.directSpecular, landPatchLandness);`,
    )
}

// ============================================================
// ASDS 海面色块的片元级着色器（onBeforeCompile 注入，见 buildSeaPatch 注释）
// ============================================================

/**
 * 海面主色函数：两个独立尺度的噪声（细碎涟漪 + 大尺度涌浪）叠加出明暗变化，
 * 不是纯色平面。噪声函数复用 `LAND_PATCH_NOISE_GLSL`（landHash/landValueNoise/
 * landFbm 与陆地色块共用同一份手写 GLSL 噪声实现，见该常量注释——GLSL 不能
 * import TS，两处各自的 onBeforeCompile 独立注入，互不干扰）。
 *
 * 涌浪尺度（~300 m）决定深浅色的大块分布，涟漪尺度（~25 m）叠加在明暗上做
 * 细节——同陆地色块 landContrast 的教训：直接拿原始 fbm（分布挤在中值附近）
 * 当权重会让整片混成同一个中间色，这里用同一个重映射函数把分布拉开。
 */
const SEA_PATCH_COLOR_GLSL = /* glsl */ `
uniform float uSeaPatchRadius;
uniform float uSeaRippleFrequency;
uniform float uSeaSwellFrequency;
uniform vec3 uSeaShallowColor;
uniform vec3 uSeaDeepColor;
uniform vec2 uShipFoamHalfExtent;
uniform float uOceanTime;

/** 本像素的白沫覆盖率 [0,1]：船体四周的一圈白浪 + 浪尖零星碎浪。粗糙度注入也读它。 */
float seaFoam = 0.0;

vec3 seaPatchSurfaceColor(vec2 worldXZ) {
  // 值噪声的格子沿坐标轴排列，从几公里高空俯视会拼出一块块直角迷宫纹（实机截图）：
  // 采样域转一个角度并不做对比度拉伸，只留柔和的深浅起伏
  vec2 colorXZ = mat2(0.8, 0.6, -0.6, 0.8) * worldXZ;
  float swell = landFbm(colorXZ * uSeaSwellFrequency);
  vec3 color = mix(uSeaDeepColor, uSeaShallowColor, 0.38 + swell * 0.24);

  // 涟漪只调明暗（±12%），不改变色相——真实水面近距离看是同一片水在闪，
  // 不是深浅两种颜色的马赛克。像素覆盖超过几米就淡出：远处的细节交给海浪法线
  float ripple = landContrast(landFbm(colorXZ * uSeaRippleFrequency));
  float rippleKeep = 1.0 - smoothstep(1.0, 3.0, oceanFootprint(vSeaWorldPosition));
  color *= 1.0 + (ripple - 0.5) * 0.24 * rippleKeep;

  float edgeFade = clamp(length(worldXZ) / uSeaPatchRadius, 0.0, 1.0);
  if (edgeFade > 0.6) {
    float fadeT = clamp((edgeFade - 0.6) / 0.4, 0.0, 1.0);
    color = mix(color, uSeaDeepColor, fadeT);
  }

  // 船体四周白浪：贴着船壳 1~7 m 内，被噪声撕成断续的一圈、向外淡出（整圈实心时
  // 像船浮在冰上，实机截图）
  vec2 outside = max(abs(worldXZ) - uShipFoamHalfExtent, vec2(0.0));
  float hullDistance = length(outside);
  float churn = landFbm(worldXZ * 0.22 + vec2(uOceanTime * 0.35, -uOceanTime * 0.2));
  float wake = (1.0 - smoothstep(1.0, 7.0, hullDistance)) * smoothstep(0.45, 0.7, churn) * 0.8;
  // 浪尖碎浪：低频涌浪噪声的高位 × 高频噪声，只留零星小块
  float crest = smoothstep(0.74, 0.84, landFbm(worldXZ * 0.02 + uOceanTime * 0.01)) * smoothstep(0.66, 0.86, landFbm(worldXZ * 0.35));
  seaFoam = clamp(max(wake, crest * 0.35), 0.0, 1.0);
  color = mix(color, vec3(0.86, 0.9, 0.92), seaFoam);

  return color;
}
`

/**
 * 把海面着色注入 MeshStandardMaterial 的内置着色器模板，与
 * `injectLandPatchShaderCode` 同一套机制（替换 diffuseColor，PBR 光照走
 * three 内置管线），varying 另起 `vSeaWorldPosition` 避免与陆地色块的
 * `vLandWorldPosition` 混淆（两者是不同材质实例各自的 onBeforeCompile，
 * 命名互不影响，只是读代码时分清楚）。
 *
 * 导出理由同 `injectLandPatchShaderCode`：供单测独立验证注入是否真的发生。
 */
export function injectSeaPatchShaderCode(shader: { vertexShader: string; fragmentShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `uniform vec3 uWorldOffset;\nvarying vec3 vSeaWorldPosition;\n#include <common>`)
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\nvSeaWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz + uWorldOffset;`,
    )

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `varying vec3 vSeaWorldPosition;\nuniform vec3 uSeaCurvatureCenter;\n${LAND_PATCH_NOISE_GLSL}\n${OCEAN_WAVES_GLSL}\n${CLOUD_DENSITY_GLSL}\nfloat landContrast(float noise) { return smoothstep(0.285, 0.715, noise); }\n${SEA_PATCH_COLOR_GLSL}\n#include <common>`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>\ndiffuseColor.rgb = seaPatchSurfaceColor(vSeaWorldPosition.xz);\n${cloudShadowChunk('vSeaWorldPosition')}`,
    )
    // 白沫是哑光的，其余水面按距离给粗糙度（ocean.ts）
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
       float waveFootprint = oceanFootprint(vSeaWorldPosition);
       roughnessFactor = mix(oceanRoughness(waveFootprint), 0.9, seaFoam);`,
    )
    .replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n${oceanNormalChunk('vSeaWorldPosition', 'uSeaCurvatureCenter', '1.0 - seaFoam * 0.7')}`,
    )
    .replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
       reflectedLight.directSpecular = ${OCEAN_DIRECT_SPECULAR_GLSL};`,
    )
}

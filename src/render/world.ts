/// <reference types="vite/client" />

/**
 * 地球曲面 / 海面 / 发射场 / 着陆区 LZ-1 / 无人驳船。
 *
 * docs/04 第 6.2 节。场景以当前回收任务的目标着陆点为 ENU 原点
 * （types.ts：DerivedState.enuPosition 相对目标着陆点），因此世界背景元素
 * 均以该原点为基准布置。
 */

import * as THREE from 'three'
import type { BoosterId, CatchMechanismState, GeodeticSite, HeavyCoreRecoveryMode, HeavySideRecoveryMode, NetCatchMechanismState, Phase, RecoveryMode, Site, VehicleId } from '@/types'
import { NET_GANTRY } from '@/core/netGeometry'
import { EARTH, FH_WORLD_ORIGIN, RECOVERY_GEOMETRY, SITES, TOWER } from '@/core/constants'
import { heavySideShipSites, JACKLYN_DECK, JIUQUAN_RTLS_PAD, launchSiteFor, surfaceElevationOf, targetSiteFor } from '@/core/sites'
import { ZHUQUE3_SPEC } from '@/vehicle/zhuque3'
import { preciseGeodeticOffsetEnu, enuToThreeVector3 } from './adapters'
import { buildJiuquanLaunchComplex, buildLaunchComplex, LC96B_TRENCH_HALF_SCALE, type JiuquanLaunchComplex } from './launchComplex'
import { buildCoastMaskTexture, COAST_MASK_RANGE_M } from './coastline'
import { buildStarbase, type Starbase } from './starbase'
import type { RenderSite } from './renderSetup'
import { buildLandingZone, buildSquareLandingZone, LANDSPACE_APRON_DROP_M, LANDSPACE_APRON_WIDTH_M } from './landingZone'
import { buildDroneShip } from './droneShip'
import { buildJacklyn, JACKLYN_FREEBOARD_M, jacklynDeckContains } from './jacklyn'
import { buildLc36, LC36_APRON_DROP } from './lc36'
import { buildCornRanch, CORN_RANCH_APRON_DROP, CORN_RANCH_SHOULDER_DROP, CORN_RANCH_TRENCH_HALF_EXTENT } from './cornRanch'
import { Linghangzhe } from './linghangzhe'
import { LC2_APRON_DROP, buildWenchangCommercial } from './wenchangCommercial'
import { OCEAN_WAVES_GLSL, oceanNormalChunk } from './ocean'
import { applySiteNightMode } from './siteLighting'
import { CLOUD_DENSITY_GLSL, CLOUD_SHADOW_GLSL, CLOUD_UNIFORMS, cloudShadowCoordinates } from './clouds'
import { WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { ATMOSPHERE_SCATTER_GLSL, EARTH_MESH_SINK_M, SKY_MAX_LUMINANCE, SKY_SPACE_COLOR, SUN_DIRECTION } from './sky'
import { LAND_NOISE_PERIOD, LAND_NOISE_TEXELS_PER_CELL, landNoiseTexture, tileableFbm } from './textures'
import { ZHUQUE3_NOZZLE_CLEARANCE } from './padClearance'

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
const FH_LANDING_ZONES = [
  ['sideLeft', SITES.landingZone, 'lz1-complex'],
  ['sideRight', SITES.landingZone2, 'lz2-complex'],
] as const
const LAND_PATCH_RADIUS = 30_000
/**
 * 沿半径方向的同心环数 / 每环段数。网格只负责高度，颜色与法线都在片元里逐像素算，
 * 所以分辨率只受"线性插值能多贴近二次曲面"约束：环距 1.25 km 时插值误差
 * h²/(8R) ≈ 3 cm，着陆坪 8 cm 厚的板不会被地面吞掉（8 环、环距 3.75 km 时是 28 cm）。
 */
const LAND_PATCH_RINGS = 24
const LAND_PATCH_SEGMENTS = 96
// 非镂空地块中央 7.5 km 内的 alpha 恒为 1（观察距离还须小于 12 km）。
const OPAQUE_CORE_RADIUS = LAND_PATCH_RADIUS / 4
// scene.ts 将近景地表排在地球之后、设施与箭体之前，材质仍按 Alpha 混合。
const EARTH_RENDER_ORDER = -2_000
const SURFACE_PATCH_RENDER_ORDER = -1_000

// ============================================================
// 配色（地球材质与陆地色块共用「深海」色，边缘渐隐时对接不留缝）
// ============================================================

const EARTH_OCEAN_DEEP_COLOR = new THREE.Color(0x1c4279)
const EARTH_OCEAN_SHALLOW_COLOR = new THREE.Color(0x325f75)
const EARTH_LAND_LOW_COLOR = new THREE.Color(0x304128)
const EARTH_LAND_PLAIN_COLOR = new THREE.Color(0x687d47)
const EARTH_LAND_HIGH_COLOR = new THREE.Color(0x887967)
const EARTH_DESERT_COLOR = new THREE.Color(0xc3a169)
const EARTH_ICE_COLOR = new THREE.Color(0xd6e5ed)

const LAND_COLOR_SAND = new THREE.Color(0xa59a72)
const LAND_COLOR_WETLAND = new THREE.Color(0x4a5938)
const LAND_COLOR_TEXAS_VEGETATION = new THREE.Color(0x515132)
const LAND_COLOR_TEXAS_WETLAND = new THREE.Color(0x5c5e44)
const WENCHANG_VEGETATION = new THREE.Color(0x1e492d)
const WENCHANG_WETLAND = new THREE.Color(0x3a5a32)
const WENCHANG_SHALLOW_WATER = new THREE.Color(0x296f7b)
const WENCHANG_DEEP_WATER = new THREE.Color(0x144367)

/** ASDS 驳船周围海面色块的深/浅两档颜色，用于波纹明暗混合（见 buildSeaPatch）。 */
const SEA_PATCH_DEEP_COLOR = new THREE.Color(0x07152e)
const SEA_PATCH_SHALLOW_COLOR = new THREE.Color(0x183657)

// ============================================================
// 陆地色块地貌噪声的空间尺度 (1/m)，覆盖"近处碎块 / 中距离地块 / 远景大区域"
// 三个量级。片元着色器按世界坐标采样，使细节独立于网格顶点间距。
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
const LAND_COAST_WIGGLE_M = 30
/** 潟湖（香蕉河/印第安河）水色：比外海浅、偏绿褐的内陆水。 */
const LAND_COLOR_LAGOON = new THREE.Color(0x2a4948)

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

/** 驳船四周白浪带的内边界，比 88 × 30 m 水线向外留 1 m。 */
const DRONE_SHIP_FOAM_HALF_LENGTH_M = 45
const DRONE_SHIP_FOAM_HALF_WIDTH_M = 16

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

/** 布景需要的箭型、任务站点和场站模型数据。 */
export interface WorldSceneryConfig {
  vehicle?: VehicleId
  recoveryMode: RecoveryMode
  /** ASDS 驳船当次布放点。 */
  droneShipSite: GeodeticSite | null
  heavySideMode?: HeavySideRecoveryMode
  heavyCoreMode?: HeavyCoreRecoveryMode
  sideDroneShipLeftSite?: GeodeticSite | null
  sideDroneShipRightSite?: GeodeticSite | null
  launchSite?: Site
  targetSite?: Site
  /** 场站模型，缺省为卡纳维拉尔角。 */
  site?: RenderSite
}

interface OffshoreFrame {
  group: THREE.Group
  up: THREE.Vector3
  inverse: THREE.Quaternion
}

interface LandPatchSurface {
  center: THREE.Vector3
  siteElevationM: number
  launchDistanceM: number
  tiltBlend: boolean
  targetElevationM?: number
  globeLevelY?: number
  gobi?: true
  cornRanchPadRadius?: number
}

/** Three 的东、上、南三轴在 ECEF 中的单位向量，分别写入矩阵的三列。 */
export function enuToEcefMatrix(site: GeodeticSite): THREE.Matrix3 {
  const lat = THREE.MathUtils.degToRad(site.latitude)
  const lon = THREE.MathUtils.degToRad(site.longitude)
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  return new THREE.Matrix3().set(
    -sinLon, cosLat * cosLon, sinLat * cosLon,
    cosLon, cosLat * sinLon, sinLat * sinLon,
    0, sinLat, -cosLat,
  )
}

export class WorldScenery {
  readonly object = new THREE.Group()
  readonly earthCenterY: number
  readonly launchPadPosition: THREE.Vector3
  readonly landingPadPositions: Readonly<Record<BoosterId, THREE.Vector3>>
  private readonly heavyLandingZones: readonly (typeof FH_LANDING_ZONES[number])[]
  private readonly offshoreShips: OffshoreFrame[] = []
  private readonly offshoreSeas: OffshoreFrame[] = []
  private readonly offshoreLocal = new THREE.Vector3()
  readonly launchElevation: number
  readonly targetSurfaceY: number
  readonly touchdownGroundY: number
  readonly gobiLanding: boolean
  readonly westTexasDesert: boolean
  private readonly landPatch: LandPatchSurface
  private readonly targetGobiPatch: LandPatchSurface | null
  private readonly landingPad: Required<Pick<Site, 'padShape' | 'padHalfSize'>> | null
  private seaLevelY: number | null = null
  private netShip: Linghangzhe | null = null
  private readonly netRecovery: boolean
  private readonly jacklyn: boolean
  private readonly wenchang: ReturnType<typeof buildWenchangCommercial> | null = null

  private readonly disposables: Array<{
    geometry: THREE.BufferGeometry
    material: THREE.Material
    textures?: THREE.Texture[]
  }> = []
  private disposed = false

  /** 海浪时间（仿真秒），岸线海域与驳船海面共用同一个 uniform 对象。 */
  private readonly oceanTime = { value: 0 }
  private readonly earthNight = { value: 0 }
  private readonly opaqueCores: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>; bounds: THREE.Vector4 }[] = []
  private readonly landNoise = { value: landNoiseTexture() }
  private readonly surfaceAtmosphere: Record<string, THREE.IUniform>

  /** 星舰基地的可动机构（滑车、夹臂、加注臂），卡纳维拉尔角布景为 null */
  private readonly starbase: Starbase | null = null
  private readonly jiuquan: JiuquanLaunchComplex | null = null

  constructor(config: WorldSceneryConfig) {
    const { launch, target, vehicle } = scenerySites(config)
    const site = config.site ?? (vehicle === 'CZ10B' ? 'WENCHANG' : vehicle === 'NEW_GLENN' ? 'CAPE_LC36' : vehicle === 'NEW_SHEPARD' ? 'CORN_RANCH' : undefined)
    const starbase = site === 'STARBASE'
    const wenchang = site === 'WENCHANG'
    const lc36 = site === 'CAPE_LC36'
    this.netRecovery = config.recoveryMode === 'NET_CATCH'
    this.jacklyn = vehicle === 'NEW_GLENN' && config.recoveryMode === 'ASDS'
    const gobiLaunch = launch.biome === 'gobi_desert'
    this.gobiLanding = target.biome === 'gobi_desert'
    this.westTexasDesert = target.biome === 'west_texas_desert'
    const launchGround = starbase ? { ...launch, elevation: launch.elevation - TOWER.mountTopHeight } : launch
    const targetElevation = surfaceElevationOf(target)
    // 发射场以实际海拔锚定，地球和大气的公共球心在目标 ENU 原点下方。
    // 既有 LZ-1 与布放甲板沿用场景用过的零位。
    const heavy = vehicle === 'FALCON_HEAVY'
    const origin = heavy ? FH_WORLD_ORIGIN : target
    const originAboveSea = !heavy && target.legacyPredictionDatum ? targetElevation : origin.elevation
    this.earthCenterY = -EARTH.equatorialRadius - originAboveSea
    this.launchElevation = launch.elevation
    this.launchPadPosition = siteWorldPosition(origin, launchGround)
    const singlePad = new THREE.Vector3(0, targetElevation - target.elevation, 0)
    const seaSides = heavy && config.heavySideMode === 'ASDS'
    const seaCore = heavy && config.heavyCoreMode !== 'EXPENDABLE'
    this.heavyLandingZones = heavy && !seaSides ? FH_LANDING_ZONES : []
    const ships = heavySideShipSites(config)
    const sideLeftSite = seaSides ? ships.sideLeftSite : SITES.landingZone
    const sideRightSite = seaSides ? ships.sideRightSite : SITES.landingZone2
    const coreSite = seaCore
      ? config.droneShipSite ?? (seaSides ? SITES.fhTripleAsdsCoreShipSolved : SITES.fhDroneShipSolved)
      : sideLeftSite
    this.landingPadPositions = heavy ? {
      sideLeft: siteWorldPosition(origin, sideLeftSite),
      sideRight: siteWorldPosition(origin, sideRightSite),
      core: siteWorldPosition(origin, coreSite),
    } : { core: singlePad, sideLeft: singlePad, sideRight: singlePad }
    this.targetSurfaceY = seaSides && !seaCore ? this.landingPadPositions.sideLeft.y
      : this.landingPadPositions.core.y + (heavy && !seaCore ? surfaceElevationOf(coreSite) - coreSite.elevation : 0)
    this.touchdownGroundY = starbase ? this.launchPadPosition.y + TOWER.mountTopHeight : this.targetSurfaceY
    this.landingPad = !heavy && !starbase && !this.netRecovery && (config.recoveryMode === 'RTLS' || target.padShape === 'square' || this.gobiLanding || this.westTexasDesert)
      ? { padShape: target.padShape ?? 'circle', padHalfSize: target.padHalfSize ?? RECOVERY_GEOMETRY.padRadiusM }
      : null
    this.surfaceAtmosphere = {
      uLandNoise: this.landNoise,
      uEarthNight: this.earthNight,
      uEarthCenterY: { value: this.earthCenterY },
      uEarthSunDirection: { value: SUN_DIRECTION },
      uEarthSpaceColor: { value: SKY_SPACE_COLOR },
      uWorldOffset: WORLD_OFFSET_UNIFORM,
    }
    const apronDrop = wenchang ? LC2_APRON_DROP : lc36 ? LC36_APRON_DROP : 0
    const center = apronDrop ? this.launchPadPosition.clone().add(new THREE.Vector3(0, -apronDrop, 0)) : this.launchPadPosition
    const launchDistanceM = Math.hypot(center.x, center.z)
    const sharedGobi = gobiLaunch && this.gobiLanding && launchDistanceM < LAND_PATCH_RADIUS * 0.6
    this.landPatch = {
      center,
      siteElevationM: launchGround.elevation - apronDrop,
      launchDistanceM,
      tiltBlend: true,
      targetElevationM: heavy ? surfaceElevationOf(SITES.landingZone) : starbase || (gobiLaunch && !sharedGobi) ? launchGround.elevation : targetElevation,
      globeLevelY: -originAboveSea,
      gobi: gobiLaunch || this.westTexasDesert ? true : undefined,
      cornRanchPadRadius: this.westTexasDesert ? this.landingPad?.padHalfSize : undefined,
    }
    this.targetGobiPatch = this.gobiLanding && !sharedGobi ? {
      center: new THREE.Vector3(0, this.targetSurfaceY, 0),
      siteElevationM: targetElevation,
      launchDistanceM: 0,
      tiltBlend: false,
      globeLevelY: -originAboveSea,
      gobi: true,
    } : null

    const trench = gobiLaunch && vehicle === 'zhuque3'
      ? LC96B_TRENCH_HALF_SCALE.clone().multiplyScalar(ZHUQUE3_SPEC.diameter) : undefined
    this.buildEarth(origin)
    if (gobiLaunch || this.westTexasDesert) this.buildDesertPatch(this.landPatch, launch, trench)
    else this.buildLandPatch(site, origin)
    if (this.targetGobiPatch) this.buildDesertPatch(this.targetGobiPatch, target)
    if (this.westTexasDesert) {
      this.object.add(buildCornRanch(this.launchPadPosition, this.landingPadPositions.core,
        target.padHalfSize ?? RECOVERY_GEOMETRY.padRadiusM, this.surfaceHeightAt.bind(this), this.track.bind(this)))
      return
    }
    if (starbase) {
      this.starbase = this.buildStarbase()
      return
    }
    if (wenchang) {
      this.wenchang = buildWenchangCommercial(this.launchPadPosition, (geometry, material, textures) => this.track(geometry, material, textures))
      this.object.add(this.wenchang.group)
    } else if (lc36) {
      this.object.add(buildLc36(this.launchPadPosition, this.track.bind(this)))
    } else {
      this.jiuquan = this.buildLaunchPad(trench)
    }
    if (heavy) {
      const track = this.track.bind(this)
      for (const [id, pad, name] of this.heavyLandingZones) {
        const complex = buildLandingZone(surfaceElevationOf(pad) - pad.elevation, track)
        complex.name = name
        complex.position.copy(this.landingPadPositions[id])
        this.object.add(complex)
      }
      const addShip = (name: string, position: THREE.Vector3) => {
        const frame = this.offshoreFrame(name, position)
        frame.group.add(buildDroneShip(0, DRONE_SHIP_FREEBOARD_M, track))
        this.offshoreShips.push(frame)
        return frame
      }
      if (seaSides) {
        const { sideLeft, sideRight } = this.landingPadPositions
        const left = addShip('asog-complex', sideLeft)
        const right = addShip('jrti-complex', sideRight)
        const separation = sideLeft.distanceTo(sideRight)
        if (separation <= LAND_PATCH_RADIUS * 1.2) {
          const midpoint = sideLeft.clone().lerp(sideRight, 0.5)
          // 两端连线的中点在海面以下，按半弦长的曲率下沉量抬回海面。
          const up = new THREE.Vector3(midpoint.x, midpoint.y - this.earthCenterY, midpoint.z).normalize()
          midpoint.y -= groundEnuZ(separation / 2, 0, 0) / up.y
          this.addOffshoreSea(this.offshoreFrame('side-offshore-sea', midpoint),
            new THREE.Vector2(sideLeft.x - midpoint.x, sideLeft.z - midpoint.z))
        } else {
          this.addOffshoreSea(left)
          this.addOffshoreSea(right)
        }
      }
      if (seaCore) this.addOffshoreSea(addShip('ocisly-complex', this.landingPadPositions.core))
    } else {
      this.buildTargetSite(target)
    }
  }

  get seaLanding(): boolean {
    return this.seaLevelY !== null
  }

  private offshoreFrame(name: string, position: THREE.Vector3): OffshoreFrame {
    const group = new THREE.Group()
    group.name = name
    group.position.copy(position)
    const up = new THREE.Vector3(position.x, position.y - this.earthCenterY, position.z).normalize()
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up)
    this.object.add(group)
    return { group, up, inverse: group.quaternion.clone().invert() }
  }

  private addOffshoreSea(frame: OffshoreFrame, foamOffset?: THREE.Vector2): void {
    const { x, z } = frame.group.position
    this.offshoreSeas.push(frame)
    this.buildSeaPatch(0, DRONE_SHIP_FREEBOARD_M, new THREE.Vector2(x, z), frame.group, foamOffset)
  }

  /** 求世界竖线与场址切平面的交点，同时将交点写入局部坐标暂存向量。 */
  private offshoreTangentY(frame: OffshoreFrame, dx: number, dz: number): number {
    const { up } = frame
    const dy = -(dx * up.x + dz * up.z) / up.y
    this.offshoreLocal.set(dx, dy, dz).applyQuaternion(frame.inverse)
    return frame.group.position.y + dy
  }

  /** 摄像机脚下的地表高度。近景色块沿用网格的曲率与场站高程。 */
  surfaceHeightAt(x: number, z: number): number {
    for (const [id, site] of this.heavyLandingZones) {
      const pad = this.landingPadPositions[id]
      if (Math.hypot(x - pad.x, z - pad.z) <= site.padHalfSize) return pad.y + surfaceElevationOf(site) - site.elevation
    }
    for (const frame of this.offshoreShips) {
      const { position } = frame.group
      const deckY = this.offshoreTangentY(frame, x - position.x, z - position.z)
      if (Math.abs(this.offshoreLocal.x) <= RECOVERY_GEOMETRY.deckLengthM / 2
        && Math.abs(this.offshoreLocal.z) <= RECOVERY_GEOMETRY.deckWidthM / 2) return deckY
    }
    for (const frame of this.offshoreSeas) {
      const { position } = frame.group
      const tangentY = this.offshoreTangentY(frame, x - position.x, z - position.z)
      const radius = Math.hypot(this.offshoreLocal.x, this.offshoreLocal.z)
      if (radius <= LAND_PATCH_RADIUS) return tangentY + groundEnuZ(radius, -DRONE_SHIP_FREEBOARD_M, 0) / frame.up.y
    }
    const distanceM = Math.hypot(x, z)
    if (this.landingPad) {
      const { padShape, padHalfSize } = this.landingPad
      const extent = padShape === 'square' ? Math.max(Math.abs(x), Math.abs(z)) : distanceM
      if (extent <= padHalfSize) return this.targetSurfaceY
      if (this.gobiLanding && padShape === 'square' && extent <= padHalfSize + LANDSPACE_APRON_WIDTH_M) {
        return this.targetSurfaceY - LANDSPACE_APRON_DROP_M
      }
    }
    let asdsY = -Infinity
    if (!this.offshoreSeas.length && this.seaLevelY !== null && distanceM <= LAND_PATCH_RADIUS) {
      const { deckLengthM, deckWidthM } = RECOVERY_GEOMETRY
      const deckX = this.netRecovery ? NET_GANTRY.deckWidth : deckLengthM
      const deckZ = this.netRecovery ? NET_GANTRY.deckLength : deckWidthM
      const aboveDeck = this.jacklyn ? jacklynDeckContains(x, z) : Math.abs(x) <= deckX / 2 && Math.abs(z) <= deckZ / 2
      asdsY = aboveDeck ? this.targetSurfaceY : groundEnuZ(distanceM, this.seaLevelY, 0)
    }
    const { center } = this.landPatch
    const landDistanceM = Math.hypot(x - center.x, z - center.z)
    let groundY = asdsY
    if (landDistanceM <= LAND_PATCH_RADIUS) {
      groundY = Math.max(groundY, landPatchHeightAt(this.landPatch, x, z, landDistanceM))
    }
    if (this.targetGobiPatch && distanceM <= LAND_PATCH_RADIUS) {
      groundY = Math.max(groundY, landPatchHeightAt(this.targetGobiPatch, x, z, distanceM))
    }
    if (groundY !== -Infinity) return groundY
    const radius = EARTH.equatorialRadius - EARTH_MESH_SINK_M
    return distanceM <= radius ? this.earthCenterY + Math.sqrt((radius - distanceM) * (radius + distanceM)) : -Infinity
  }

  private track(geometry: THREE.BufferGeometry, material: THREE.Material, textures?: THREE.Texture[]): void {
    this.disposables.push({ geometry, material, textures })
  }

  /** 取相交三角形的高度界。内圈边界再向外多取一圈，涵盖经向边和对角线。 */
  private registerOpaqueCore(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>, center: THREE.Vector3): void {
    const positions = mesh.geometry.getAttribute('position')
    let bottom = Infinity
    let top = -Infinity
    const limit = OPAQUE_CORE_RADIUS + 2 * LAND_PATCH_RADIUS / LAND_PATCH_RINGS
    for (let i = 0; i < positions.count; i++) {
      if (Math.hypot(positions.getX(i) - center.x, positions.getZ(i) - center.z) > limit) continue
      const y = positions.getY(i) + mesh.position.y
      bottom = Math.min(bottom, y)
      top = Math.max(top, y)
    }
    this.opaqueCores.push({ mesh, bounds: new THREE.Vector4(center.x, center.z, bottom - 1, top + 1) })
  }

  private buildEarth(site: GeodeticSite): void {
    const geometry = buildEarthGeometry()
    const { colorMap, waterMap } = buildEarthSurfaceTextures()
    const enuToEcef = enuToEcefMatrix(site)
    const earthTextures: THREE.Texture[] = [colorMap, waterMap, this.landNoise.value]
    const earthWaterMap = { value: waterMap as THREE.Texture }
    const earthSatellite = { value: 0 }
    // xy = 内圈圆心的 xz，zw = 网格在内圈的最低/最高 y。
    const core = { value: new THREE.Vector4() }
    const cameraNear = { value: -1 }
    const material = new THREE.MeshStandardMaterial({
      map: colorMap,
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
      Object.assign(shader.uniforms, this.surfaceAtmosphere, CLOUD_UNIFORMS)
      shader.uniforms.uEnuToEcef = { value: enuToEcef }
      shader.uniforms.uEarthWaterMap = earthWaterMap
      shader.uniforms.uEarthSatellite = earthSatellite
      shader.uniforms.uOpaqueCore = core
      shader.uniforms.uCoreCameraNear = cameraNear
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <lights_fragment_begin>', SURFACE_LIGHTS_BEGIN)
        .replace('#include <lights_physical_fragment>', SURFACE_PHYSICAL)
        .replace('#include <common>', `#include <common>
          uniform mat3 uEnuToEcef;
          uniform sampler2D uEarthWaterMap;
          uniform float uEarthSatellite;
          uniform vec4 uOpaqueCore;
          uniform float uCoreCameraNear;
          uniform mat4 projectionMatrix;
          ${SURFACE_ATMOSPHERE_GLSL}
          ${LAND_PATCH_NOISE_GLSL}
          ${CLOUD_DENSITY_GLSL}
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

          vec3 ecefNormal = uEnuToEcef * surfaceNormal;
          float lat = asin(clamp(ecefNormal.z, -1.0, 1.0));
          float lon = length(ecefNormal.xy) <= 1e-6 ? 0.0 : atan(ecefNormal.y, ecefNormal.x);
          vec2 earthUv = vec2(0.5 + lon * RECIPROCAL_PI2, 0.5 + lat * RECIPROCAL_PI);
          vec2 earthUvDx = dFdx(earthUv);
          vec2 earthUvDy = dFdy(earthUv);
          // 经度跨接缝时取周期内的梯度，避免一列像素误选整球最低分辨率的 mip。
          earthUvDx.x -= round(earthUvDx.x);
          earthUvDy.x -= round(earthUvDy.x);
          float surfaceFootprintKm = max(length(dFdx(surfacePoint)), length(dFdy(surfacePoint)));
          vec3 surfaceWorldPosition = surfacePoint * 1000.0 + vec3(0.0, uEarthCenterY, 0.0);
          ${cloudShadowCoordinates('surfaceWorldPosition')}
          vec3 baseSurfaceNormal = mat3(viewMatrix) * surfaceNormal;
          vec3 surfaceNormalDxy = max(abs(dFdx(baseSurfaceNormal)), abs(dFdy(baseSurfaceNormal)));
          if (!hitSurface) discard;
          if (uCoreCameraNear > 0.0 && towardCamera.y > 0.0) {
            vec3 cameraWorld = cameraPosition + uWorldOffset;
            float atNearY = cameraWorld.y - towardCamera.y * uCoreCameraNear / viewRay.z;
            float t = (cameraWorld.y - uOpaqueCore.z) / towardCamera.y;
            vec2 endXZ = cameraWorld.xz - uOpaqueCore.xy - towardCamera.xz * t;
            // 两端都在凸圆盘内。近裁剪面高于整个网格，终点低于整个网格，
            // 且终点仍在地球前、羽化距离内：中途必有一个全不透明的正面交点。
            if (atNearY > uOpaqueCore.w && t < min(11900.0, distanceKm * 1000.0 - 1.0)
                && dot(endXZ, endXZ) < ${OPAQUE_CORE_RADIUS ** 2}.0) discard;
          }
        `)
        .replace('#include <map_fragment>', `
          diffuseColor *= textureGrad(map, earthUv, earthUvDx, earthUvDy);
          float waterMask = textureGrad(uEarthWaterMap, earthUv, earthUvDx, earthUvDy).r;
          float detailWeight = (1.0 - smoothstep(0.05, 0.45, waterMask)) * (1.0 - smoothstep(70.0, 120.0, distanceKm));
          if (uEarthSatellite > 0.0 && detailWeight > 0.0) {
            vec2 detailUv = mat2(0.8, 0.6, -0.6, 0.8) * surfacePoint.xz;
            float fine = (landValueNoise(detailUv / 0.65, surfaceFootprintKm / 0.65) - 0.5) * (1.0 - smoothstep(0.08, 0.33, surfaceFootprintKm));
            float mid = (landValueNoise(detailUv / 1.8 + 17.0, surfaceFootprintKm / 1.8) - 0.5) * (1.0 - smoothstep(0.23, 0.9, surfaceFootprintKm));
            diffuseColor.rgb *= 1.0 + detailWeight * (fine * 0.10 + mid * 0.07);
          }
          ${CLOUD_SHADOW_GLSL}
        `)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.88, 0.32, waterMask);')
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
          normal = baseSurfaceNormal;
          nonPerturbedNormal = normal;
        `)
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>\nreflectedLight.directSpecular /= 1.0 + reflectedLight.directSpecular / ${EARTH_SPECULAR_KNEE.toFixed(2)};`,
        )
        .replace('#include <opaque_fragment>', `
          outgoingLight = surfaceAerialPerspective(outgoingLight, eye, surfaceNormal, towardCamera, distanceKm);
          #include <opaque_fragment>
        `)
    }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'earth'
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      cameraNear.value = -1
      if (!(camera instanceof THREE.PerspectiveCamera)) return
      const x = camera.matrixWorld.elements[12] + WORLD_OFFSET_UNIFORM.value.x
      const z = camera.matrixWorld.elements[14] + WORLD_OFFSET_UNIFORM.value.z
      for (const { mesh: patch, bounds } of this.opaqueCores) {
        if (!patch.visible || !patch.layers.test(camera.layers) || !patch.material.visible || patch.material.opacity < 1 || patch.material.wireframe) continue
        if ((x - bounds.x) ** 2 + (z - bounds.y) ** 2 < OPAQUE_CORE_RADIUS ** 2) {
          core.value.copy(bounds)
          cameraNear.value = camera.near
          break
        }
      }
    }
    mesh.renderOrder = EARTH_RENDER_ORDER
    mesh.frustumCulled = false
    mesh.position.y = this.earthCenterY + EARTH.equatorialRadius
    this.object.add(mesh)
    this.track(geometry, material, earthTextures)

    // DataTexture 首帧可用，浏览器图片各自加载成功后再交换。加载失败时保留对应的兜底。
    if (typeof window !== 'undefined' && typeof Image !== 'undefined') {
      const loader = new THREE.TextureLoader()
      const textureBase = `${import.meta.env.BASE_URL}textures/`
      loader.load(`${textureBase}earth-bluemarble.jpg`, texture => {
        if (this.disposed) return texture.dispose()
        configureEarthTexture(texture, THREE.SRGBColorSpace)
        material.map = texture
        earthSatellite.value = 1
        earthTextures[0] = texture
        colorMap.dispose()
      })
      loader.load(`${textureBase}earth-water.jpg`, texture => {
        if (this.disposed) return texture.dispose()
        configureEarthTexture(texture, THREE.NoColorSpace)
        earthWaterMap.value = texture
        earthTextures[1] = texture
        waterMap.dispose()
      })
    }
  }

  /** 近景网格与设施高程对齐。岸线和地貌在片元按世界坐标采样，保留 PBR 光照和近景阴影。 */
  private buildLandPatch(site: RenderSite | undefined, target: GeodeticSite): void {
    const { center } = this.landPatch
    const geometry = buildLandPatchGeometry(this.landPatch)
    const isStarbase = site === 'STARBASE'
    const isWenchang = site === 'WENCHANG'
    const coastMask = buildCoastMaskTexture(
      target,
      new THREE.Vector2(center.x, center.z),
      LAND_PATCH_RADIUS,
      isWenchang ? 'WENCHANG' : isStarbase ? 'BOCA_CHICA' : 'CAPE_CANAVERAL',
    )
    const material = new THREE.MeshStandardMaterial({
      roughness: 0.88,
      fog: false,
      transparent: true,
      depthWrite: true,
      // ASDS 发射台的局部水平面有一侧低于球面。它紧接地球绘制，
      // 以自己的深度为随后绘制的场站设施与箭体提供地面遮挡。
      depthFunc: this.landPatch.launchDistanceM >= LAND_PATCH_RADIUS ? THREE.AlwaysDepth : THREE.LessEqualDepth,
    })

    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      Object.assign(shader.uniforms, CLOUD_UNIFORMS, this.surfaceAtmosphere)
      shader.uniforms.uPatchCenter = { value: new THREE.Vector2(center.x, center.z) }
      shader.uniforms.uPatchRadius = { value: LAND_PATCH_RADIUS }
      shader.uniforms.uCoastMask = { value: coastMask }
      shader.uniforms.uCoastMaskRange = { value: COAST_MASK_RANGE_M }
      shader.uniforms.uCoastWiggleFrequency = { value: LAND_COAST_WIGGLE_FREQUENCY }
      shader.uniforms.uCoastWiggleM = { value: LAND_COAST_WIGGLE_M }
      shader.uniforms.uLagoonColor = { value: LAND_COLOR_LAGOON }
      // 逐像素法线的曲率中心：色块圆心正下方一个地球半径（圆心附近地面"局部水平"
      // 的口径，与箭体在发射台上竖直绘制一致）。RTLS 远端真实球面与之相差 0.13°，
      // 法线上不可辨。
      shader.uniforms.uCurvatureCenter = { value: new THREE.Vector3(center.x, center.y - EARTH.equatorialRadius, center.z) }
      shader.uniforms.uOceanTime = this.oceanTime
      shader.uniforms.uFineFrequency = { value: LAND_TEXTURE_FINE_FREQUENCY }
      shader.uniforms.uMidFrequency = { value: LAND_TEXTURE_MID_FREQUENCY }
      shader.uniforms.uCoarseFrequency = { value: LAND_TEXTURE_COARSE_FREQUENCY }
      shader.uniforms.uShallowSeaColor = { value: isWenchang ? WENCHANG_SHALLOW_WATER : EARTH_OCEAN_SHALLOW_COLOR }
      shader.uniforms.uOceanDeepColor = { value: isWenchang ? WENCHANG_DEEP_WATER : EARTH_OCEAN_DEEP_COLOR }
      shader.uniforms.uVegetationColor = { value: isWenchang ? WENCHANG_VEGETATION : isStarbase ? LAND_COLOR_TEXAS_VEGETATION : EARTH_LAND_LOW_COLOR }
      shader.uniforms.uWetlandColor = { value: isWenchang ? WENCHANG_WETLAND : isStarbase ? LAND_COLOR_TEXAS_WETLAND : LAND_COLOR_WETLAND }
      shader.uniforms.uSandColor = { value: LAND_COLOR_SAND }
      injectLandPatchShaderCode(shader)
    }

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'land-patch'
    mesh.renderOrder = SURFACE_PATCH_RENDER_ORDER
    mesh.receiveShadow = true
    this.object.add(mesh)
    this.registerOpaqueCore(mesh, center)
    this.track(geometry, material, [coastMask])
  }

  private buildDesertPatch(patch: LandPatchSurface, site: GeodeticSite, trenchHalfExtent = new THREE.Vector2()): void {
    const material = new THREE.MeshStandardMaterial({ fog: false, transparent: true, roughness: 0.96 })
    if (this.westTexasDesert) material.defines = { ...material.defines, WEST_TEXAS_DESERT: 1 }
    const center = new THREE.Vector2(patch.center.x, patch.center.z)
    const apronHalfSize = this.landingPad?.padShape === 'square' ? this.landingPad.padHalfSize + LANDSPACE_APRON_WIDTH_M : 0
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, CLOUD_UNIFORMS, this.surfaceAtmosphere, {
        uPatchCenter: { value: center },
        uPatchRadius: { value: LAND_PATCH_RADIUS },
        uTrenchHalfExtent: { value: trenchHalfExtent },
        uApronHalfSize: { value: apronHalfSize },
        uGobiSeed: { value: new THREE.Vector2(site.longitude, site.latitude) },
        uGobiGravel: { value: new THREE.Color(this.westTexasDesert ? 0x96664d : 0x947249) },
        uGobiSand: { value: new THREE.Color(this.westTexasDesert ? 0xc3a37b : 0xcbae7a) },
      })
      injectGobiPatchShaderCode(shader)
    }
    const mesh = new THREE.Mesh(buildLandPatchGeometry(patch, this.westTexasDesert ? CORN_RANCH_TRENCH_HALF_EXTENT : undefined), material)
    mesh.position.copy(patch.center)
    mesh.name = 'land-patch'
    mesh.renderOrder = SURFACE_PATCH_RENDER_ORDER
    mesh.receiveShadow = true
    this.object.add(mesh)
    this.track(mesh.geometry, material)
  }

  /**
   * 发射场（launchComplex.ts）。整簇的**基准**锚在 `launchPadWorldPosition` 给出的
   * 精确 `up`，不能用 `groundEnuZ(到 ENU 原点的距离, …)` 反推——那条路径在 ASDS
   * 尺度（发射场距驳船 ~600 km）会把距离上的微小误差经 `d²/(2R)` 平方放大成上百米
   * 的竖向错位。组内每个设施相对发射台中心的**局部**下沉（半径几百米）用
   * `groundEnuZ` 的二阶近似仍然成立：基准 + 只吃局部偏移的曲率差分。
   */
  private buildLaunchPad(trench?: THREE.Vector2): JiuquanLaunchComplex | null {
    const { x, y, z } = this.launchPadPosition
    const groundYAtLocal = (dxM: number, dzM: number): number =>
      y + groundEnuZ(Math.hypot(dxM, dzM), 0, 0)
    const context = {
      offset: new THREE.Vector3(x, 0, z),
      groundYAtLocal,
      track: (geometry: THREE.BufferGeometry, material: THREE.Material, textures?: THREE.Texture[]) => this.track(geometry, material, textures),
    }
    if (trench) {
      const complex = buildJiuquanLaunchComplex(context, ZHUQUE3_SPEC.diameter, ZHUQUE3_NOZZLE_CLEARANCE, trench)
      this.object.add(complex.group)
      return complex
    }
    this.object.add(buildLaunchComplex(context))
    return null
  }

  /**
   * 星舰基地（starbase.ts）。发射台在 ENU 原点正下方：原点是捕获面（离地 35 m，与仿真
   * 同一个站点），地面在 `launchPadWorldPosition(...).y`，组内局部下沉用 `groundEnuZ`
   * 做小范围曲率差分（同 buildLaunchPad 的口径）。
   */
  private buildStarbase(): Starbase {
    const groundY = this.launchPadPosition.y
    const starbase = buildStarbase({
      groundYAtLocal: (dxM, dzM) => groundY + groundEnuZ(Math.hypot(dxM, dzM), 0, 0),
      track: (geometry, material, textures) => this.track(geometry, material, textures),
    })
    this.object.add(starbase.group)
    return starbase
  }

  private buildTargetSite(target: GeodeticSite): void {
    const groundY = this.targetSurfaceY
    if (this.netRecovery) {
      this.netShip = new Linghangzhe(groundY)
      this.object.add(this.netShip.object)
      this.buildSeaPatch(groundY, NET_GANTRY.freeboard)
      return
    }
    if (this.landingPad?.padShape === 'square') {
      const siteMark = target.name === JIUQUAN_RTLS_PAD.name ? '中国酒泉' : '中国民勤'
      this.object.add(buildSquareLandingZone(groundY, this.landingPad.padHalfSize, siteMark,
        (geometry, material, textures) => this.track(geometry, material, textures)))
      return
    }
    if (this.landingPad) {
      this.object.add(buildLandingZone(groundY, (geometry, material, textures) => this.track(geometry, material, textures)))
      return
    }

    // 甲板顶面与触地平面重合，周围海面按对应船型的干舷下移。
    const track = this.track.bind(this)
    const freeboard = this.jacklyn ? JACKLYN_FREEBOARD_M : DRONE_SHIP_FREEBOARD_M
    this.object.add(this.jacklyn ? buildJacklyn(groundY, track) : buildDroneShip(groundY, freeboard, track))
    this.buildSeaPatch(groundY, freeboard)
  }

  /**
   * ASDS 驳船周围的海面色块。中心取 ENU 原点（0,0,0）——驳船站点本身就是
   * ENU 原点，不像陆地色块那样需要偏移到发射场。复用 `buildLandPatchGeometry`
   * 的曲率下沉网格：圆心距 ENU 原点 d=0，`groundEnuZ` 在这里没有"到原点距离"
   * 的绝对值问题（缺陷 5 只发生在圆心远离原点的陆地色块上）——圆心的精确
   * 世界 Y 直接传 `deckY`（即 buildTargetSite 里的触地平面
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
   * 片元着色器按世界坐标叠加细碎涟漪和大尺度涌浪，共用陆地的空气透视与边缘渐隐。
   */
  private buildSeaPatch(deckY: number, freeboard: number, centerXZ = new THREE.Vector2(), parent = this.object, foamOffset = new THREE.Vector2()): void {
    const geometry = buildLandPatchGeometry({
      center: new THREE.Vector3(0, deckY, 0),
      siteElevationM: 0,
      launchDistanceM: 0,
      tiltBlend: false,
    })
    // 粗糙度由着色器按距离给（ocean.ts），这里的标量只是占位
    const material = new THREE.MeshStandardMaterial({ fog: false, transparent: true, depthWrite: true,
      depthFunc: parent !== this.object ? THREE.AlwaysDepth : THREE.LessEqualDepth,
    })
    const seaLevelY = deckY - freeboard
    this.seaLevelY = seaLevelY

    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      Object.assign(shader.uniforms, CLOUD_UNIFORMS, this.surfaceAtmosphere)
      shader.uniforms.uPatchCenter = { value: centerXZ }
      shader.uniforms.uShipFoamOffset = { value: foamOffset }
      shader.uniforms.uPatchRadius = { value: LAND_PATCH_RADIUS }
      shader.uniforms.uOceanTime = this.oceanTime
      shader.uniforms.uSeaCurvatureCenter = { value: parent !== this.object ? new THREE.Vector3(0, this.earthCenterY, 0) : new THREE.Vector3(0, seaLevelY - EARTH.equatorialRadius, 0) }
      shader.uniforms.uShipFoamHalfExtent = { value: this.netRecovery
        ? new THREE.Vector2(NET_GANTRY.deckWidth / 2, NET_GANTRY.deckLength / 2)
        : this.jacklyn ? new THREE.Vector2(JACKLYN_DECK.length / 2, JACKLYN_DECK.width / 2)
          : new THREE.Vector2(DRONE_SHIP_FOAM_HALF_LENGTH_M, DRONE_SHIP_FOAM_HALF_WIDTH_M) }
      shader.uniforms.uShipPropWash = { value: this.netRecovery ? new THREE.Vector2(22.7, 58) : new THREE.Vector2() }
      shader.uniforms.uSeaRippleFrequency = { value: SEA_RIPPLE_FREQUENCY }
      shader.uniforms.uSeaSwellFrequency = { value: SEA_SWELL_FREQUENCY }
      shader.uniforms.uSeaShallowColor = { value: this.netRecovery ? WENCHANG_SHALLOW_WATER : SEA_PATCH_SHALLOW_COLOR }
      shader.uniforms.uSeaDeepColor = { value: this.netRecovery ? WENCHANG_DEEP_WATER : SEA_PATCH_DEEP_COLOR }
      injectSeaPatchShaderCode(shader)
    }

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'sea-surface'
    mesh.renderOrder = SURFACE_PATCH_RENDER_ORDER
    mesh.receiveShadow = true
    mesh.position.y = -freeboard
    if (parent === this.object) this.registerOpaqueCore(mesh, mesh.position)
    parent.add(mesh)
    this.track(geometry, material)
  }

  /** 海浪与酒泉脐带臂共用仿真时钟，暂停停住，重置回到初态。 */
  update(simTimeS: number, phase?: Phase): void {
    this.oceanTime.value = simTimeS
    this.wenchang?.setUmbilicalDeployment(phase === 'PRELAUNCH' ? 0 : THREE.MathUtils.smoothstep(simTimeS, 0.22, 2.4))
    this.jiuquan?.setUmbilicalAngle(Math.PI / 2 * THREE.MathUtils.smoothstep(simTimeS, 0, 1.4))
  }

  updateNetCatch(mechanism: NetCatchMechanismState | null): void {
    this.netShip?.update(mechanism)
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
    if (this.disposed) return
    this.disposed = true
    this.netShip?.dispose()
    const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
    for (const { geometry, material, textures } of this.disposables) {
      resources.add(geometry)
      resources.add(material)
      if (textures) for (const texture of textures) resources.add(texture)
    }
    for (const resource of resources) resource.dispose()
    this.disposables.length = 0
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
 * 布景与仿真共用站点解析。星舰基地的场站模型包含发射台与捕获塔。
 */
function scenerySites(config: WorldSceneryConfig) {
  const starbase = config.site === 'STARBASE'
  const sites = {
    ...config,
    vehicle: config.vehicle ?? (starbase ? 'SUPER_HEAVY' : config.site === 'JIUQUAN' ? 'zhuque3' : config.site === 'WENCHANG' ? 'CZ10B' : config.site === 'CAPE_LC36' ? 'NEW_GLENN' : config.site === 'CORN_RANCH' ? 'NEW_SHEPARD' : 'FALCON9'),
    recoveryMode: starbase ? 'TOWER_CATCH' as const : config.recoveryMode,
  }
  return { launch: launchSiteFor(sites), target: targetSiteFor(sites), vehicle: sites.vehicle }
}

/**
 * 发射场相对当前回收目标点（ENU 原点）的精确 ENU 偏移。ECEF 差分 + 旋转
 * （`adapters.ts::preciseGeodeticOffsetEnu`），任意距离都准，取代了原来在
 * RTLS 尺度凑合、在 ASDS 尺度（~600 km）会错出 14+ km 的等距圆柱近似
 * （详见 preciseGeodeticOffsetEnu 的注释与本次交付报告）。
 */
function siteWorldPosition(target: GeodeticSite, site: GeodeticSite): THREE.Vector3 {
  const { east, north, up } = preciseGeodeticOffsetEnu(target, site, EARTH.equatorialRadius, EARTH.polarRadius)
  return enuToThreeVector3({ x: east, y: north, z: up })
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
  const { launch, target } = scenerySites({ recoveryMode, droneShipSite, site })
  return siteWorldPosition(target, site === 'STARBASE' ? { ...launch, elevation: launch.elevation - TOWER.mountTopHeight } : launch)
}

/**
 * 陆地色块几何：以 `center`（发射场的场景坐标偏移）为圆心、半径
 * `LAND_PATCH_RADIUS` 的同心环网格，每个顶点按其到 ENU 原点（场景坐标系原点）
 * 的真实水平距离调用 groundEnuZ 下沉，而不是整体贴一个常数高度——半径 30 km
 * 的跨度上边缘比圆心多沉约 70 m，一张平面圆会在边缘处穿出地球球体。
 */
/**
 * 近景色块在起降接触面之间按水平距离过渡。
 */
export function simGroundElevation(
  distanceM: number,
  launchDistanceM: number,
  launchElevationM: number,
  targetElevationM = 0,
): number {
  if (launchDistanceM <= 0) return launchElevationM
  const ratio = Math.min(1, Math.max(0, distanceM / launchDistanceM))
  return targetElevationM + ratio * (launchElevationM - targetElevationM)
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
 * 2 km 内与建筑群、箭体一致，8 km 外完全贴合球面。RTLS 保留着陆区高程过渡，
 * ASDS 的长距离使用解析球面高度，让陆地补丁的透明边缘始终盖在地球底图上。
 */
function landPatchHeightAt(patch: LandPatchSurface, x: number, z: number, localDistanceM: number): number {
  const { center, siteElevationM, launchDistanceM, tiltBlend, targetElevationM = 0, globeLevelY = 0 } = patch
  const distanceM = Math.hypot(x, z)
  const elevation = simGroundElevation(distanceM, launchDistanceM, siteElevationM, targetElevationM)
  let y = center.y + groundEnuZ(localDistanceM, elevation, siteElevationM)
  if (patch.gobi) {
    const radius = EARTH.equatorialRadius - EARTH_MESH_SINK_M
    const globeY = globeLevelY + Math.sqrt(Math.max(0, (radius - distanceM) * (radius + distanceM))) - EARTH.equatorialRadius
    // LC-96B 附近保持局部水平，随后接入区域曲率，外圈让高程和透明度一同归入底图。
    const regionalY = globeY + EARTH_MESH_SINK_M + elevation
    const edgeWeight = THREE.MathUtils.smoothstep(localDistanceM, LAND_PATCH_RADIUS * 0.6, LAND_PATCH_RADIUS)
    if (patch.cornRanchPadRadius) {
      // 两处设施局部整平。场外沿等海拔曲面，伴飞舱在天然沙地触地。
      const launchGrade = THREE.MathUtils.lerp(y - CORN_RANCH_APRON_DROP, regionalY, THREE.MathUtils.smoothstep(localDistanceM, 70, 110))
      const r = patch.cornRanchPadRadius
      const landingCut = CORN_RANCH_SHOULDER_DROP * (1 - THREE.MathUtils.smoothstep(distanceM, r + 18, r + 48))
      return THREE.MathUtils.lerp(launchGrade - landingCut, globeY, edgeWeight)
    }
    const localWeight = THREE.MathUtils.smoothstep(localDistanceM, 250, 1_800)
    return THREE.MathUtils.lerp(THREE.MathUtils.lerp(y, regionalY, localWeight), globeY, edgeWeight)
  }
  if (tiltBlend) {
    const radius = EARTH.equatorialRadius
    const weight = THREE.MathUtils.smoothstep(localDistanceM, TILT_BLEND_START_M, TILT_BLEND_END_M)
    if (launchDistanceM >= LAND_PATCH_RADIUS) {
      const globeY = globeLevelY + Math.sqrt(Math.max(0, (radius - distanceM) * (radius + distanceM))) - radius
      y = THREE.MathUtils.lerp(y, globeY, weight)
    } else {
      y -= (weight * ((x - center.x) * center.x + (z - center.z) * center.z)) / radius
    }
  }
  return y
}

function buildLandPatchGeometry(patch: LandPatchSurface, trench?: THREE.Vector2): THREE.BufferGeometry {
  const { center } = patch
  const ringCount = patch.gobi ? 42 : LAND_PATCH_RINGS
  const radii = Array.from({ length: ringCount }, (_, i) => {
    const fraction = (i + 1) / ringCount
    return (patch.gobi ? fraction * Math.sqrt(fraction) : fraction) * LAND_PATCH_RADIUS
  })
  const angles = Array.from({ length: LAND_PATCH_SEGMENTS }, (_, i) => i / LAND_PATCH_SEGMENTS * Math.PI * 2)
  if (patch.cornRanchPadRadius) {
    // 只在起降设施的削坡边界加密。回收坪在主网格圆心以外 3.21 km，
    // 通过回收坪的径向与环向剖分同时加密，避免大三角形盖住碎石缓坡。
    const targetBearing = (Math.atan2(-center.z, -center.x) + 2 * Math.PI) % (2 * Math.PI)
    const distance = patch.launchDistanceM
    radii.push(70, 90, 110, distance)
    for (const offset of [patch.cornRanchPadRadius + 5, patch.cornRanchPadRadius + 48]) {
      radii.push(distance - offset, distance + offset)
      for (const side of [-1, 1]) angles.push(targetBearing + Math.atan2(side * offset, distance))
    }
    radii.sort((a, b) => a - b)
    angles.sort((a, b) => a - b)
  }
  const segments = angles.length
  const positions: number[] = []
  const indices: number[] = []

  const pushVertex = (worldX: number, worldZ: number): void => {
    const localDistanceM = Math.hypot(worldX - center.x, worldZ - center.z)
    const y = landPatchHeightAt(patch, worldX, worldZ, localDistanceM)
    if (patch.gobi) positions.push(worldX - center.x, y - center.y, worldZ - center.z)
    else positions.push(worldX, y, worldZ)
  }

  // 有实体地下沟的地块从矩形沟沿开始；由相同数量的顶点连接第一圈，不跨过沟口。
  if (trench) {
    for (const theta of angles) {
      const dx = Math.cos(theta), dz = Math.sin(theta)
      const scale = 1 / Math.max(Math.abs(dx), Math.abs(dz))
      pushVertex(center.x + trench.x * dx * scale, center.z + trench.y * dz * scale)
    }
  } else {
    pushVertex(center.x, center.z)
  }

  // 戈壁在内圈加密，让发射台与方坪周围的网格贴近解析地表。
  for (const radius of radii) {
    for (const theta of angles) {
      pushVertex(center.x + radius * Math.cos(theta), center.z + radius * Math.sin(theta))
    }
  }

  const ringStartIndex = (ring: number): number => (trench ? segments : 1) + (ring - 1) * segments

  // 圆心到第一环：三角扇。顶点顺序 (中心, b, a) 而非 (中心, a, b)——法线要朝 +Y
  // （地面朝上、朝向相机），叉积按右手定则算出来的朝向由绕行方向决定，写反了
  // 地块在默认单面材质下会从上方看不见。
  for (let seg = 0; seg < segments; seg++) {
    const a = ringStartIndex(1) + seg
    const b = ringStartIndex(1) + ((seg + 1) % segments)
    if (trench) {
      indices.push(seg, b, a, seg, (seg + 1) % segments, b)
    } else {
      indices.push(0, b, a)
    }
  }

  // 相邻环之间：四边形拆两个三角形，同样为保证 +Y 朝上的绕行方向
  for (let ring = 1; ring < radii.length; ring++) {
    for (let seg = 0; seg < segments; seg++) {
      const nextSeg = (seg + 1) % segments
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
 * 网格覆盖解析球的投影，片元负责实际交点、地表纹理和深度。每条纬带沿法线
 * 外扩到包住球面，因此可减少面数而不在地平线露缝。近极点加密以限制贴地时的过绘。
 */
function buildEarthGeometry(): THREE.SphereGeometry {
  const radius = EARTH.equatorialRadius - EARTH_MESH_SINK_M
  const widthSegments = 96
  const heightSegments = 64
  const geometry = new THREE.SphereGeometry(radius, widthSegments, heightSegments)
  const position = geometry.getAttribute('position')
  const latitudes = Array.from({ length: heightSegments + 1 }, (_, i) => {
    const angle = Math.PI * i / heightSegments
    return angle - 0.9 * Math.sin(angle)
  })
  const halfLongitudeTangent = Math.tan(Math.PI / widthSegments)
  const bandScales = latitudes.slice(1).map((theta, i) => {
    const prev = latitudes[i]!
    const mid = 0.5 * (theta + prev)
    // 一块经纬四边形的平面到单位球心的距离是下面这个比例的倒数。
    return Math.hypot(1, Math.sin(mid) * halfLongitudeTangent) / Math.cos(0.5 * (theta - prev))
  })

  for (let row = 0; row <= heightSegments; row++) {
    const theta = latitudes[row]!
    const scale = Math.max(bandScales[row - 1] ?? 1, bandScales[row] ?? 1)
    const radial = row === 0 || row === heightSegments ? 0 : Math.sin(theta)
    const y = -EARTH_MESH_SINK_M + radius * ((scale - 1) - 2 * scale * Math.sin(theta / 2) ** 2)
    for (let col = 0; col <= widthSegments; col++) {
      const phi = 2 * Math.PI * (col % widthSegments) / widthSegments
      position.setXYZ(row * (widthSegments + 1) + col,
        -radius * scale * Math.cos(phi) * radial, y, radius * scale * Math.sin(phi) * radial)
    }
  }
  return geometry
}

const EARTH_TEXTURE_WIDTH = 1024
const EARTH_TEXTURE_HEIGHT = 512
let earthSurfacePixels: ReturnType<typeof generateEarthSurfacePixels> | undefined

/** 生成同源的颜色和水域掩码，首行朝南以匹配 flipY 后的浏览器图片。 */
function generateEarthSurfacePixels() {
  const width = EARTH_TEXTURE_WIDTH
  const height = EARTH_TEXTURE_HEIGHT
  const color = new Uint8Array(width * height * 4)
  const water = new Uint8Array(width * height * 4)
  const sea = new THREE.Color()
  const land = new THREE.Color()
  const srgb = { r: 0, g: 0, b: 0 }
  const { smoothstep, lerp } = THREE.MathUtils

  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / height
    const latitudeDeg = 180 * v - 90
    const latitudeRad = THREE.MathUtils.degToRad(latitudeDeg)
    const latitude = Math.abs(Math.sin(latitudeRad))
    // UV 两极的所有经线汇合，在极点收敛到同一颜色。
    const poleBlend = smoothstep(Math.cos(latitudeRad), 0, 0.075)
    for (let col = 0; col < width; col++) {
      const u = (col + 0.5) / width
      const longitudeDeg = 360 * u - 180
      const detail = lerp(0.5, tileableFbm(u, v, 24, 4, 113), poleBlend)
      const aridity = lerp(0.5, tileableFbm(u, v, 6, 2, 79), poleBlend)
      const continents = lerp(0.43, tileableFbm(u + (aridity - 0.5) * 0.08, v, 3, 5, 41), poleBlend)
      // 临时底图在两座沿岸场站都保留西陆东海的方向关系。
      const site = longitudeDeg < -90 ? SITES.starbase : SITES.launchPad
      const west = site.longitude - longitudeDeg
      const localCoast = 1 - smoothstep(Math.hypot(latitudeDeg - site.latitude, west), 0.8, 2.4)
      const coastalPlain = lerp(0.42, 0.73, smoothstep(west + (detail - 0.5) * 0.15, -0.15, 0.15))
      const elevation = lerp(continents, coastalPlain, localCoast) + (detail - 0.5) * 0.10
      const shelf = smoothstep(elevation, 0.44, 0.58)
      const inland = smoothstep(elevation, 0.57, 0.67)
      // Blue Marble 首帧前，中国西北保持内陆旱地底色，南海海域保持蓝色深海。
      const gobi = 1 - smoothstep(Math.hypot((latitudeDeg - 40) / 4.5, (longitudeDeg - 102) / 7), 0.58, 1)
      const southChinaSea = (1 - smoothstep(Math.hypot((latitudeDeg - 14.5) / 7.5, (longitudeDeg - 114.5) / 5.5), 0.72, 1))
        * smoothstep(Math.hypot((latitudeDeg - 19.2) / 1.15, (longitudeDeg - 109.7) / 1.25), 0.85, 1.15)
      const landness = Math.max(gobi, smoothstep(elevation, 0.566, 0.604) * (1 - southChinaSea))
      const ridge = 1 - Math.abs(2 * detail - 1)
      const highland = smoothstep(elevation + 0.08 * ridge, 0.71, 0.87)

      const dryBelt = smoothstep(latitude, 0.20, 0.37) * (1 - smoothstep(latitude, 0.53, 0.72))
      const desert = Math.max(gobi * 0.87, dryBelt * smoothstep(aridity, 0.42, 0.66))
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
      const waterByte = Math.round((1 - Math.max(landness, ice)) * 255)
      water[i] = waterByte
      water[i + 1] = waterByte
      water[i + 2] = waterByte
      water[i + 3] = 255
    }
  }

  return { color, water }
}

function configureEarthTexture(map: THREE.Texture, colorSpace: string): void {
  map.colorSpace = colorSpace
  map.wrapS = THREE.RepeatWrapping
  map.wrapT = THREE.ClampToEdgeWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.anisotropy = 8
  map.needsUpdate = true
}

export function buildEarthSurfaceTextures(): { colorMap: THREE.DataTexture; waterMap: THREE.DataTexture } {
  // 缓存像素，贴图和 GPU 资源仍由每个布景单独持有。
  const { color, water } = (earthSurfacePixels ??= generateEarthSurfacePixels())
  const colorMap = new THREE.DataTexture(color, EARTH_TEXTURE_WIDTH, EARTH_TEXTURE_HEIGHT, THREE.RGBAFormat)
  const waterMap = new THREE.DataTexture(water, EARTH_TEXTURE_WIDTH, EARTH_TEXTURE_HEIGHT, THREE.RGBAFormat)
  configureEarthTexture(colorMap, THREE.SRGBColorSpace)
  configureEarthTexture(waterMap, THREE.NoColorSpace)
  return { colorMap, waterMap }
}

// r185 用几何法线的像素导数修正 GGX 粗糙度。地表的导数在遮挡、孔洞和渐隐剔除前计算。
const SURFACE_PHYSICAL = THREE.ShaderChunk.lights_physical_fragment
  .replace('max( abs( dFdx( nonPerturbedNormal ) ), abs( dFdy( nonPerturbedNormal ) ) )', 'surfaceNormalDxy')

// 所有场站聚光灯白天强度为零。r185 仍会逐盏执行 RE_Direct；夜间沿用完整的 PBR。
const SURFACE_LIGHTS_BEGIN = THREE.ShaderChunk.lights_fragment_begin
  .replace('SpotLight spotLight;', 'if (uEarthNight > 0.0) {\n SpotLight spotLight;')
  .replace(/#endif\s*#if \( NUM_DIR_LIGHTS/, '}\n#endif\n#if ( NUM_DIR_LIGHTS')

/** 球面近地光程及掠射散射，地球与近景面片使用同一套昼夜光照。 */
const SURFACE_ATMOSPHERE_GLSL = /* glsl */ `
uniform float uEarthNight;
uniform float uEarthCenterY;
uniform vec3 uEarthSunDirection;
uniform vec3 uEarthSpaceColor;
uniform vec3 uWorldOffset;
${ATMOSPHERE_SCATTER_GLSL}

vec3 surfaceAerialPerspective(vec3 color, vec3 eye, vec3 surfaceNormal, vec3 towardCamera, float distanceKm) {
  float viewCos = max(dot(surfaceNormal, towardCamera), 0.0);
  float sunCos = -dot(towardCamera, uEarthSunDirection);
  float sunElevation = dot(surfaceNormal, uEarthSunDirection);

  // 曲率限制掠射光程。短距离用实走光程，长距离渐近于大气柱深度。
  float airLength = SCALE_HEIGHTS.x / (viewCos + sqrt(2.0 * SCALE_HEIGHTS.x / EARTH_RADIUS));
  float column = airLength * (1.0 - exp(-distanceKm / airLength));
  vec3 transmission = exp(-RAYLEIGH_EXTINCTION * column);
  float sunlight = smoothstep(-0.035, 0.12, sunElevation) * exp(-0.10 / (max(sunElevation, 0.0) + 0.07));
  vec3 radiance = (1.0 - transmission) * (RAYLEIGH_SCATTERING / RAYLEIGH_EXTINCTION)
    * (rayleighPhaseAt(sunCos) * sunlight);
  // 俯视时保留地表与海色的对比，接近地平线时衔接天空散射的亮度。
  float aerialLuminance = ${SKY_MAX_LUMINANCE} * mix(1.0, 0.22, smoothstep(0.13, 0.80, viewCos));
  color = color * transmission + atmosphereLight(radiance, aerialLuminance, uEarthNight);

  float limbWeight = (1.0 - smoothstep(0.025, 0.13, viewCos)) * smoothstep(2.0, 24.0, distanceKm);
  if (limbWeight > 0.0) {
    float eyeRadius = max(length(eye), 1e-4);
    float radius = max(eyeRadius, EARTH_RADIUS);
    vec3 transmittance;
    bool hitsEarth;
    vec3 limb = scatterAtmosphere(eye * (radius / eyeRadius), radius, -towardCamera,
      uEarthSunDirection, sunCos, transmittance, hitsEarth);
    color = mix(color, uEarthSpaceColor + atmosphereLight(limb, ${SKY_MAX_LUMINANCE}, uEarthNight), limbWeight);
  }
  float surfaceLuminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
  return color * min(1.0, 0.95 / max(surfaceLuminance, 1e-4));
}
`

function injectSurfacePatch(shader: { fragmentShader: string }, worldPosition: string): void {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <lights_fragment_begin>', SURFACE_LIGHTS_BEGIN)
    .replace('#include <lights_physical_fragment>', SURFACE_PHYSICAL)
    .replace('#include <logdepthbuf_fragment>', `#include <logdepthbuf_fragment>
      vec3 baseSurfaceNormal = normalize(vNormal);
      vec3 surfaceNormalDxy = max(abs(dFdx(baseSurfaceNormal)), abs(dFdy(baseSurfaceNormal)));
      vec2 patchDx = dFdx(${worldPosition}.xz);
      vec2 patchDy = dFdy(${worldPosition}.xz);
      float waveFootprint = max(length(patchDx), length(patchDy));
      ${cloudShadowCoordinates(worldPosition)}
    `)
    .replace('#include <common>', `#include <common>
      uniform vec2 uPatchCenter;
      uniform float uPatchRadius;
      ${SURFACE_ATMOSPHERE_GLSL}
    `)
    .replace('#include <color_fragment>', `#include <color_fragment>
      float radiusFraction = length(${worldPosition}.xz - uPatchCenter) / max(uPatchRadius, 1e-4);
      float patchDistanceM = length(vViewPosition);
      float edgeKeep = 1.0 - smoothstep(0.60, 0.98, radiusFraction);
      float distanceKeep = 1.0 - smoothstep(12000.0, 42000.0, patchDistanceM);
      diffuseColor.a *= edgeKeep * distanceKeep;
      if (diffuseColor.a <= 0.0) discard;
    `)
    .replace('#include <opaque_fragment>', `
      vec3 earthCenter = vec3(0.0, uEarthCenterY, 0.0);
      vec3 eye = (cameraPosition + uWorldOffset - earthCenter) * 0.001;
      vec3 radial = ${worldPosition} - earthCenter;
      vec3 surfaceNormal = radial / max(length(radial), 1e-4);
      vec3 viewRay = patchDistanceM > 1e-4 ? vViewPosition / patchDistanceM : vec3(0.0, 0.0, 1.0);
      vec3 towardCamera = transformDirectionByInverseViewMatrix(viewRay, viewMatrix);
      outgoingLight = surfaceAerialPerspective(outgoingLight, eye, surfaceNormal, towardCamera, patchDistanceM * 0.001);
      #include <opaque_fragment>
    `)
}

// 噪声的世界尺度由调用方提供。传入分支前求出的像素足迹，岸线两侧也能稳定选 mip。
const LAND_PATCH_NOISE_GLSL = /* glsl */ `
uniform sampler2D uLandNoise;
vec2 landNoise(vec2 p, float footprint) {
  float lod = log2(max(1.0, footprint * ${LAND_NOISE_TEXELS_PER_CELL.toFixed(1)}));
  return textureLod(uLandNoise, p / ${LAND_NOISE_PERIOD.toFixed(1)}, lod).rg;
}
float landFbm(vec2 p, float footprint) { return landNoise(p, footprint).r; }
float landValueNoise(vec2 p, float footprint) { return landNoise(p, footprint).g; }
`

const GOBI_PATCH_COLOR_GLSL = /* glsl */ `
uniform vec3 uGobiGravel;
uniform vec3 uGobiSand;
uniform vec2 uGobiSeed;
uniform vec2 uTrenchHalfExtent;
uniform float uApronHalfSize;

vec3 gobiSurfaceColor(vec2 local, float footprint) {
  // 公里级的沙丘色差、几十米砾带与地面机位可见的风蚀沟纹。
  vec2 wind = mat2(0.86, -0.51, 0.51, 0.86) * local;
  float dunes = landFbm(wind * vec2(0.00068, 0.00023) + 3.7 * uGobiSeed, footprint * 0.00068);
  float beds = landValueNoise(wind * vec2(0.053, 0.012) + uGobiSeed, footprint * 0.053);
  float bedWeight = 1.0 - smoothstep(7.0, 36.0, footprint);
  float sand = smoothstep(0.26, 0.76, 0.73 * dunes + 0.27 * mix(0.5, beds, bedWeight));
  vec3 color = mix(uGobiGravel, uGobiSand, sand);

  #ifdef WEST_TEXAS_DESERT
  // 奇瓦瓦冲积平原：浅色沙砾聚成蜿蜒的干沟，暗绿色灌丛在砾质地面稀疏成斑。
  float wash = abs(landFbm(wind * vec2(0.0017, 0.00072) + 29.0, footprint * 0.0017) - 0.49);
  float channel = 1.0 - smoothstep(0.008, 0.045, wash);
  color = mix(color, uGobiSand * 1.08, 0.58 * channel);
  float cover = landFbm(local * 0.018 + uGobiSeed, footprint * 0.018);
  float scrub = smoothstep(0.68, 0.88, landValueNoise(local * 0.65, footprint * 0.65));
  color = mix(color, vec3(0.075, 0.092, 0.049), scrub * smoothstep(0.32, 0.63, cover) * (1.0 - 0.65 * channel));
  float pebbles = landValueNoise(local * 4.5, footprint * 4.5) - 0.5;
  return color * (1.0 + 0.23 * pebbles);
  #else
  // 按片元覆盖范围淡出高频，俯视拉远时砾石不会跳变成摩尔纹。
  float ripplesKeep = 1.0 - smoothstep(0.14, 0.55, footprint);
  float gravelKeep = 1.0 - smoothstep(0.027, 0.16, footprint);
  float phase = wind.x * 5.5 + 6.0 * landValueNoise(wind * vec2(0.18, 0.037), footprint * 0.18);
  float ripples = sin(phase) * ripplesKeep;
  float coarse = landValueNoise(local * 2.4, footprint * 2.4);
  float grain = landValueNoise(local * 10.0 + vec2(17.0, 4.0), footprint * 10.0);
  float stones = smoothstep(0.57, 0.83, coarse);
  return color * (1.0 + 0.10 * ripples + gravelKeep * (0.32 * (grain - 0.5) - 0.34 * stones));
  #endif
}
`

function injectGobiPatchShaderCode(shader: { vertexShader: string; fragmentShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      uniform vec3 uWorldOffset;
      varying vec3 vGobiWorldPosition;
      varying vec2 vGobiLocal;
    `)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vGobiLocal = transformed.xz;
      vGobiWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz + uWorldOffset;
    `)
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec3 vGobiWorldPosition;
      varying vec2 vGobiLocal;
      ${LAND_PATCH_NOISE_GLSL}
      ${GOBI_PATCH_COLOR_GLSL}
      ${CLOUD_DENSITY_GLSL}
    `)
    .replace('#include <map_fragment>', `#include <map_fragment>
      float gobiFootprint = max(length(dFdx(vGobiLocal)), length(dFdy(vGobiLocal)));
    `)
    .replace('#include <color_fragment>', `#include <color_fragment>
      if (all(lessThan(abs(vGobiLocal), uTrenchHalfExtent))) discard;
      vec2 fromTarget = abs(vGobiWorldPosition.xz);
      if (max(fromTarget.x, fromTarget.y) < uApronHalfSize) discard;
      diffuseColor.rgb = gobiSurfaceColor(vGobiLocal, gobiFootprint);
      ${CLOUD_SHADOW_GLSL}
    `)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      vec3 gobiSpecular = clamp(reflectedLight.directSpecular, 0.0, 16.0);
      reflectedLight.directSpecular = gobiSpecular / (1.0 + 2.0 * gobiSpecular);
    `)
  injectSurfacePatch(shader, 'vGobiWorldPosition')
}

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
uniform vec3 uCurvatureCenter;
uniform sampler2D uCoastMask;
uniform float uCoastMaskRange;
uniform float uCoastWiggleFrequency;
uniform float uCoastWiggleM;
uniform float uFineFrequency;
uniform float uMidFrequency;
uniform float uCoarseFrequency;
uniform vec3 uShallowSeaColor;
uniform vec3 uOceanDeepColor;
uniform vec3 uLagoonColor;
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

vec3 landPatchSurfaceColor(vec2 worldXZ, vec2 dx, vec2 dy, float footprint) {
  vec2 offset = worldXZ - uPatchCenter;

  // 岸线：coastline.ts 烘焙的有符号距离（陆地正、水域负），再叠一档几百米波长的
  // 噪声把多边形直边揉弯。
  vec4 mask = textureGrad(uCoastMask, 0.5 + offset / (2.0 * uPatchRadius), dx / (2.0 * uPatchRadius), dy / (2.0 * uPatchRadius));
  float coastDistM = (mask.r * 255.0 - 128.0) / 127.0 * uCoastMaskRange;
  if (coastDistM < uCoastWiggleM + 120.0) {
    coastDistM += (landFbm(worldXZ * uCoastWiggleFrequency, footprint * uCoastWiggleFrequency) - 0.5) * 2.0 * uCoastWiggleM;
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
    float fineN = mix(0.5, landFbm(worldXZ * uFineFrequency, footprint * uFineFrequency), 1.0 - smoothstep(0.12, 0.5, footprint * uFineFrequency));
    float midN = mix(0.5, landFbm(worldXZ * uMidFrequency, footprint * uMidFrequency), 1.0 - smoothstep(0.12, 0.5, footprint * uMidFrequency));
    float coarseN = landFbm(worldXZ * uCoarseFrequency, footprint * uCoarseFrequency);
    float inlandNoise = midN * 0.7 + fineN * 0.3;
    vec3 land = mix(uVegetationColor, uWetlandColor, landContrast(inlandNoise));
    float sandPatch = landContrast(landFbm(worldXZ * uCoarseFrequency + 17.0, footprint * uCoarseFrequency));
    float beach = 1.0 - smoothstep(25.0, 110.0, coastDistM);
    land = mix(land, uSandColor, max(beach * 0.85, sandPatch * 0.4));
    color = mix(color, land, landPatchLandness);

    float fineDetail = landContrast(fineN) - 0.5;
    float midDetail = landContrast(midN) - 0.5;
    float coarseDetail = landContrast(coarseN) - 0.5;
    float detail = fineDetail * 0.10 + midDetail * 0.14 + coarseDetail * 0.16;
    color *= 1.0 + detail * landPatchLandness;
  }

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
      `#include <common>\nvarying vec3 vLandWorldPosition;\nuniform float uOceanTime;\n${LAND_PATCH_NOISE_GLSL}\n${OCEAN_WAVES_GLSL}\n${CLOUD_DENSITY_GLSL}\n${LAND_PATCH_COLOR_GLSL}`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>\ndiffuseColor.rgb = landPatchSurfaceColor(vLandWorldPosition.xz, patchDx, patchDy, waveFootprint);\n${CLOUD_SHADOW_GLSL}`,
    )
    // 水面低粗糙度（随距离抬高，见 ocean.ts）：吃环境贴图得到天空反射与菲涅尔，陆地保持哑光
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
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
  injectSurfacePatch(shader, 'vLandWorldPosition')
}

// ============================================================
// ASDS 海面色块的片元级着色器（onBeforeCompile 注入，见 buildSeaPatch 注释）
// ============================================================

/**
 * 海面主色函数：两个独立尺度的噪声（细碎涟漪 + 大尺度涌浪）叠加出明暗变化，
 * 与陆地共用一张预滤波噪声贴图。
 *
 * 涌浪尺度（~300 m）决定深浅色的大块分布，涟漪尺度（~25 m）叠加在明暗上做
 * 细节——同陆地色块 landContrast 的教训：直接拿原始 fbm（分布挤在中值附近）
 * 当权重会让整片混成同一个中间色，这里用同一个重映射函数把分布拉开。
 */
const SEA_PATCH_COLOR_GLSL = /* glsl */ `
uniform float uSeaRippleFrequency;
uniform float uSeaSwellFrequency;
uniform vec3 uSeaShallowColor;
uniform vec3 uSeaDeepColor;
uniform vec2 uShipFoamHalfExtent;
uniform vec2 uShipFoamOffset;
uniform vec2 uShipPropWash;
uniform float uOceanTime;

/** 本像素的白沫覆盖率 [0,1]：船体四周的一圈白浪 + 浪尖零星碎浪。粗糙度注入也读它。 */
float seaFoam = 0.0;

vec3 seaPatchSurfaceColor(vec2 worldXZ, float footprint) {
  // 值噪声的格子沿坐标轴排列，从几公里高空俯视会拼出一块块直角迷宫纹（实机截图）：
  // 采样域转一个角度并不做对比度拉伸，只留柔和的深浅起伏
  vec2 colorXZ = mat2(0.8, 0.6, -0.6, 0.8) * worldXZ;
  float swell = landFbm(colorXZ * uSeaSwellFrequency, footprint * uSeaSwellFrequency);
  vec3 color = mix(uSeaDeepColor, uSeaShallowColor, 0.38 + swell * 0.24);

  // 涟漪只调明暗（±12%），不改变色相——真实水面近距离看是同一片水在闪，
  // 不是深浅两种颜色的马赛克。像素覆盖超过几米就淡出：远处的细节交给海浪法线
  float ripple = landContrast(landFbm(colorXZ * uSeaRippleFrequency, footprint * uSeaRippleFrequency));
  float rippleKeep = 1.0 - smoothstep(1.0, 3.0, footprint);
  color *= 1.0 + (ripple - 0.5) * 0.24 * rippleKeep;

  // 船体四周白浪：贴着船壳 1~7 m 内，被噪声撕成断续的一圈、向外淡出（整圈实心时
  // 像船浮在冰上，实机截图）
  vec2 shipXZ = worldXZ - uPatchCenter;
  // 双船共享海面时，以较近船体为白浪中心；单船的偏移为零。
  shipXZ -= dot(shipXZ, uShipFoamOffset) >= 0.0 ? uShipFoamOffset : -uShipFoamOffset;
  vec2 outside = max(abs(shipXZ) - uShipFoamHalfExtent, vec2(0.0));
  float hullDistance = length(outside);
  float churn = landFbm(worldXZ * 0.22 + vec2(uOceanTime * 0.35, -uOceanTime * 0.2), footprint * 0.22);
  float wake = (1.0 - smoothstep(1.0, 7.0, hullDistance)) * smoothstep(0.45, 0.7, churn) * 0.8;
  // 浪尖碎浪：低频涌浪噪声的高位 × 高频噪声，只留零星小块
  float crest = smoothstep(0.74, 0.84, landFbm(worldXZ * 0.02 + uOceanTime * 0.01, footprint * 0.02)) * smoothstep(0.66, 0.86, landFbm(worldXZ * 0.35, footprint * 0.35));
  if (uShipPropWash.x > 0.0) {
    vec2 washOffset = abs(shipXZ) - uShipPropWash;
    float washRadius = length(washOffset * vec2(1.0, 0.58));
    float ring = (1.0 - smoothstep(0.75, 3.8, abs(washRadius - 7.0 + churn * 1.7)));
    float outsideHull = 1.0 - smoothstep(-0.8, 0.6, uShipFoamHalfExtent.x - abs(shipXZ.x));
    wake = max(wake, ring * smoothstep(0.3, 0.73, churn) * outsideHull * 0.83);
  }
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
      `#include <common>\nvarying vec3 vSeaWorldPosition;\nuniform vec3 uSeaCurvatureCenter;\n${LAND_PATCH_NOISE_GLSL}\n${OCEAN_WAVES_GLSL}\n${CLOUD_DENSITY_GLSL}\nfloat landContrast(float noise) { return smoothstep(0.285, 0.715, noise); }\n${SEA_PATCH_COLOR_GLSL}`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>\ndiffuseColor.rgb = seaPatchSurfaceColor(vSeaWorldPosition.xz, waveFootprint);\n${CLOUD_SHADOW_GLSL}`,
    )
    // 白沫是哑光的，其余水面按距离给粗糙度（ocean.ts）
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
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
  injectSurfacePatch(shader, 'vSeaWorldPosition')
}

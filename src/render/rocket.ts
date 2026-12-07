/**
 * 箭体模型：一级（箭体 + 级间段 + 9 台梅林 + 4 片栅格翼 + 4 条着陆腿）+ 二级/整流罩。
 *
 * 外形与涂装参照猎鹰 9 号 Block 5。零件几何在 rocketGeometry.ts，这里负责组装、材质与动画。
 * 尺寸标注 [docs/01] 的数值直接取自该文档；未标注的均为渲染层自定的视觉比例，
 * 不作为物理事实使用，也不导入 vehicle/falcon9.ts（render 层依赖仅限 core +
 * types，见 docs/04 第 8 节依赖矩阵）。
 */

import * as THREE from 'three'
import { plantLandingFoot } from './landingFoot'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { falcon9FairingMap, falcon9HullMap, falcon9LegShadowMap } from './falcon9Livery'
import {
  bellNozzleGeometry,
  detailedNozzleGeometry,
  engineFlangesGeometry,
  falcon9FootpadGeometry,
  falcon9LegShellGeometry,
  fairingGeometry,
  gridFinGeometry,
  gridFinHingeY,
  gridFinHousingGeometry,
  heatShieldGeometry,
  tankDomeGeometry,
} from './rocketGeometry'
import { beamGeometry, mergeAll } from './structureGeometry'
import { firingEngineIndices, perEngineIntensity } from './plume'
import { NOZZLE_GROUND_GAP } from './padClearance'
import type { PlumeProfile, VehicleModel } from './vehicleModel'
import {
  carbonWeaveTextures,
  engineMetalMaterial,
  paintedMetalTextures,
  tileableNoiseTexture,
  type SurfaceTextures,
} from './textures'

// ============================================================
// 尺寸常量
// ============================================================

const BODY_DIAMETER = 3.66 // [docs/01] 箭体直径
const BODY_RADIUS = BODY_DIAMETER / 2
const STAGE1_LENGTH = 42.6 // [docs/01] 一级长度
export const TOTAL_LENGTH = 70 // [docs/01] 全长（含整流罩）
const UPPER_LENGTH = TOTAL_LENGTH - STAGE1_LENGTH // 二级 + 整流罩，由全长与一级长度推得

const STAGE1_HALF = STAGE1_LENGTH / 2

const LEG_SPAN = 18.0 // [docs/01] 着陆腿展开跨度
const LEG_FOOT_RADIUS = LEG_SPAN / 2
const GRIDFIN_CHORD = 1.2 // [docs/01] 单片尺寸 ~1.2 × 1.5 m
const GRIDFIN_SPAN = 1.5

// 以下为渲染层视觉比例，不引自任何文档
const NOZZLE_OUTER_RADIUS = 1.15
const NOZZLE_HEIGHT = 1.1
const NOZZLE_THROAT_RADIUS = 0.17
/**
 * 喷管出口半径。外圈 8 台中心相距 2·1.15·sin(22.5°) = 0.88 m，出口直径 0.80 m
 * 留 8 cm 间隙；中心机与外圈相隔 1.15 − 2·0.40 = 0.35 m；外圈出口外沿 1.55 m，
 * 仍在箭体半径 1.83 m 以内（俯视时喷管不出箭体轮廓，与真实八角结构一致）。
 */
const NOZZLE_EXIT_RADIUS = 0.4

// 喷管出口离触地平面的净空——渲染层自定的视觉比例，不是文档数值。
// 真实猎鹰9着陆时是着陆腿把箭体撑起来，发动机钟罩离地约1m，不是插进坪面。
//
// 导出供 world.ts 的发射台支座使用：支座顶面必须恰好托住箭体收起态最低几何
// （喷管出口），这个高度只能从这里算，不能在 world.ts 里另猜一个数
// （见 launchComplex.ts buildLaunchMount 的推导注释）。
export { NOZZLE_GROUND_GAP }
const GROUND_CLEARANCE = NOZZLE_HEIGHT + NOZZLE_GROUND_GAP // = 2.1

/** 级间段长度：Block 5 的黑色碳纤维级间段，栅格翼与 RCS 都装在它上面。 */
const INTERSTAGE_LENGTH = 6.5
const STAGE1_BODY_LENGTH = STAGE1_LENGTH - INTERSTAGE_LENGTH
const OCTAWEB_SKIRT_HEIGHT = 2.7
/** 栅格翼铰链高度（hull 系）：收起时翼面朝上贴着级间段，顶端距级间段上沿 0.7 m。 */
const GRIDFIN_MOUNT_Y = STAGE1_HALF - 2.2
const GRIDFIN_DEPTH = 0.25
/** 栅格翼偏转轴相对铰链的径向外移：收起时格栅整体落在箭体外壁之外。 */
const GRIDFIN_PIVOT_OFFSET = 0.16
const LEG_MOUNT_HEIGHT = 3.0
const LEG_MOUNT_Y = -STAGE1_HALF + LEG_MOUNT_HEIGHT
const LEG_FIRST_AZIMUTH = Math.PI / 4

// 着陆腿几何由三点反解，不写魔数：
// - 安装点到箭体轴线的水平距离 = BODY_RADIUS（腿装在箭体外壁上）
// - 展开后脚底到轴线的水平距离 = LEG_FOOT_RADIUS（[docs/01] LEG_SPAN/2）
// - 展开后脚底垂直落差 = 安装点比箭底高出的量。hull（几何中心系原点）整体抬高
//   GROUND_CLEARANCE 后，LEG_MOUNT_Y（相对 hull 的坐标）不用变，但它对应的世界
//   高度跟着抬高了，而箭底（触地平面）本身没有动，两者的落差因此要多算上
//   GROUND_CLEARANCE，脚底才能恰好落在箭底平面（触地平面）上，而不是悬空或
//   探入地下。
const LEG_FOOT_RADIAL_DELTA = LEG_FOOT_RADIUS - BODY_RADIUS
const LEG_VERTICAL_DROP = LEG_MOUNT_Y + STAGE1_HALF + GROUND_CLEARANCE
const LEG_STRUT_LENGTH = Math.hypot(LEG_FOOT_RADIAL_DELTA, LEG_VERTICAL_DROP)

// deployPivot 绕局部 Z 轴旋转 θ 时，脚底（挂在 deployPivot 下方 -Y 方向
// LEG_STRUT_LENGTH 处）相对 mountPivot 的偏移是 (L·sinθ, -L·cosθ)，其中
// +X 是 mountPivot 局部系下的径向朝外方向（mountPivot.rotation.y = angle 之后）。
// θ = π（主腿指向 +Y，即贴箭体外壁朝上）时偏移为 (0, L)——收起态，脚底与安装点
// 同径向、只是被抬高，绝不会探到箭底以下。
const LEG_STOWED_ANGLE = Math.PI
// θ 从反正切解出，使 (L·sinθ, -L·cosθ) = (LEG_FOOT_RADIAL_DELTA, -LEG_VERTICAL_DROP)，
// 即展开后脚底半径 = BODY_RADIUS + LEG_FOOT_RADIAL_DELTA = LEG_FOOT_RADIUS，
// 脚底恰好比安装点低 LEG_VERTICAL_DROP、与箭底齐平。
const LEG_DEPLOYED_ANGLE = Math.atan2(LEG_FOOT_RADIAL_DELTA, LEG_VERTICAL_DROP)

// 展开后外壳的包围盒虚角比真实尖端更低，按最大外拱深度留出净空。
const LEG_SHELL_DEPTH = 0.46
const LEG_SHELL_LENGTH = LEG_STRUT_LENGTH - LEG_SHELL_DEPTH * Math.tan(LEG_DEPLOYED_ANGLE)

const LEG_FOOT_PAD_RADIUS = 0.5 // 渲染层视觉比例，脚垫外观半径
const LEG_FOOT_PAD_HEIGHT = 0.15 // 渲染层视觉比例，脚垫厚度
const LEG_ANKLE_HEIGHT = 0.31
// 把触地平面上方的脚踝中心逆旋回主腿局部坐标，外端销与脚垫共用此铰点。
const LEG_ANKLE = new THREE.Vector3(
  LEG_ANKLE_HEIGHT * Math.sin(LEG_DEPLOYED_ANGLE),
  -LEG_STRUT_LENGTH + LEG_ANKLE_HEIGHT * Math.cos(LEG_DEPLOYED_ANGLE),
  0,
)

/**
 * 伸缩支柱（主展开/锁定支柱）：连接**主腿端部**与箭体侧壁高处——Block 5 着陆腿
 * 的承力三角就是"箭体—主腿—支柱"。收起时腿端翻到上方、几乎贴着支柱上挂点，
 * 支柱缩到最短藏在腿下；展开后被拉成一根多级套筒，斜撑在箭体与脚端之间。
 * 上挂点（mountPivot 系）取收起态腿端略上方，下挂点与脚踝销共用。
 */
const LEG_STRUT_UPPER_ATTACH = new THREE.Vector3(0.13, LEG_STRUT_LENGTH + 0.14, 0)
const LEG_STRUT_STAGE_RADII = [0.18, 0.135, 0.108, 0.085]
/** 铰链处的短推杆：展开初段给主腿一个外推（之后由重力与主支柱阻尼接管）。 */
const LEG_PUSHER_UPPER_ATTACH = new THREE.Vector3(0.06, 1.7, 0)
const LEG_PUSHER_LOWER_ATTACH = new THREE.Vector3(0, -1.3, 0)
const LEG_PUSHER_STAGE_RADII = [0.09, 0.065]

/**
 * 上面级分段（自二级底面起）：二级贮箱 12.6 + 船尾锥 1.5 + 罩圆柱段 6.9 + 头锥
 * 6.4 = 27.4 m = UPPER_LENGTH。整流罩直径 5.2 m（比箭体粗）是猎鹰 9 号的标志轮廓。
 */
const STAGE2_TANK_LENGTH = 12.6
const FAIRING_RADIUS = 2.6
const FAIRING_BOATTAIL = 1.5
const FAIRING_CYLINDER = 6.9
const FAIRING_NOSE = UPPER_LENGTH - STAGE2_TANK_LENGTH - FAIRING_BOATTAIL - FAIRING_CYLINDER
/** 真空版梅林（MVac）喷管：分离前藏在级间段里，分离后从二级底部露出。 */
const MVAC_LENGTH = 3.0
const MVAC_EXIT_RADIUS = 1.55

const ENGINE_ANGLES = Array.from({ length: 8 }, (_, i) => (i / 8) * Math.PI * 2)

// ============================================================
// 积碳 / 再入加热
// ============================================================

/** 复用过的箭体出厂即带一层旧烟炱。 */
const SOOT_INITIAL = 0.12
const SOOT_EASTER_EGG_FLOOR = 0.58
const SOOT_MAX = 0.88
/** 各阶段发动机点火时每秒新增的积碳量：再入燃烧箭体逆着自己的尾焰下冲，最脏。 */
const SOOT_RATE_PER_SECOND: Partial<Record<Phase, number>> = {
  BOOSTBACK: 0.004,
  ENTRY_BURN: 0.026,
  LANDING_BURN: 0.012,
  LEG_DEPLOY: 0.012,
}
/** 只有下降段才算再入加热：上升段 Max-Q 的 q·v 也不小，但真实箭体那时不发光。 */
const HEATING_PHASES: ReadonlySet<Phase> = new Set<Phase>(['ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN'])
/** 气动加热 ∝ ρv³ = 2·q·v；按再入峰值量级（q ~ 30 kPa、v ~ 1.5 km/s）归一。 */
const HEATING_QV_START = 5e6
const HEATING_QV_FULL = 4e7

/** 再入加热把 q·v 映射成 [0,1] 的发光强度（纯函数，供单测）。 */
export function heatingLevel(phase: Phase, dynamicPressure: number, airSpeed: number): number {
  if (!HEATING_PHASES.has(phase)) return 0
  const t = (dynamicPressure * airSpeed - HEATING_QV_START) / (HEATING_QV_FULL - HEATING_QV_START)
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}

/**
 * 给喷漆箭体材质注入积碳与再入加热。积碳按贴图纵向坐标（v=0 箭底）自下而上
 * 变淡，叠加竖向条纹噪声（烟炱顺着气流在箭体上拉出的流痕），把基色压暗、
 * 粗糙度抬高、清漆层削弱；加热只在箭底一段发橙红自发光（HDR，可触发 Bloom）。
 */
function injectSootAndHeat(
  material: THREE.MeshPhysicalMaterial,
  uniforms: { uSoot: { value: number }; uHeat: { value: number }; uSootNoise: { value: THREE.Texture }; uLegShadow: { value: THREE.Texture } },
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uSoot;
uniform float uHeat;
uniform sampler2D uSootNoise;
uniform sampler2D uLegShadow;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
// 竖向流痕：u 方向高频、v 方向低频地查噪声
float sootStreak = texture2D(uSootNoise, vec2(vMapUv.x * 7.0, vMapUv.y * 0.31)).b;
float sootPatch = texture2D(uSootNoise, vMapUv * vec2(2.0, 0.6)).g;
float sootHeight = 1.0 - smoothstep(0.58, 0.84, vMapUv.y + (sootPatch - 0.5) * 0.10);
float sootFlow = clamp(0.93 + (sootStreak - 0.5) * 0.31 + (sootPatch - 0.5) * 0.16, 0.0, 1.0);
float legShadow = texture2D(uLegShadow, vMapUv + vec2((sootStreak - 0.5) * 0.002, 0.0)).r;
float sootMask = sootHeight * sootFlow * smoothstep(0.05, 0.84, uSoot) * mix(1.0, 0.07, legShadow);
vec3 stainedPaint = diffuseColor.rgb * vec3(0.09, 0.072, 0.058);
diffuseColor.rgb = mix(diffuseColor.rgb, stainedPaint, sootMask);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.92, sootMask);`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
material.clearcoat *= 1.0 - sootMask;
#endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float heatT = clamp(1.0 - vMapUv.y / 0.16, 0.0, 1.0);
float heatMask = heatT * heatT * (0.75 + sootStreak * 0.5);
totalEmissiveRadiance += vec3(3.2, 0.9, 0.25) * uHeat * heatMask;`,
      )
  }
}

// ============================================================
// 材质
// ============================================================

function texturesOf(t: SurfaceTextures): THREE.Texture[] {
  return [t.map, t.roughnessMap, ...(t.normalMap ? [t.normalMap] : [])]
}

function buildMaterials() {
  // 一级箭体：贴图 v 沿箭体全长 36.1 m（不含级间段）。焊缝环大致落在贮箱筒段的
  // 拼接处（每 ~2.6 m 一段）与共底附近，纵向 4 道浅接缝。
  const seamRows = Array.from({ length: 13 }, (_, i) => (1.2 + i * 2.6) / STAGE1_BODY_LENGTH)
  const hullTex = paintedMetalTextures({
    baseColor: 0xf9faf9,
    width: 1024,
    height: 2048,
    seamRows,
    seamColumns: 4,
    grime: 0.12,
    seed: 101,
  })
  const stage2Tex = paintedMetalTextures({
    baseColor: 0xf8f9f8,
    width: 512,
    height: 512,
    seamRows: [0.015, 0.45, 0.7, 0.95],
    seamColumns: 2,
    grime: 0.15,
    seed: 103,
  })
  // 整流罩两半的分离线：lathe 的 u 沿周向，seamColumns 2 = u=0 与 0.5 两道
  const fairingTex = paintedMetalTextures({
    baseColor: 0xf9faf9,
    width: 512,
    height: 512,
    seamRows: [],
    seamColumns: 2,
    grime: 0.1,
    seed: 105,
  })
  const carbonTex = carbonWeaveTextures({ repeatCells: 20 })
  const sootNoise = tileableNoiseTexture({ size: 256, seed: 107 })
  const legShadow = falcon9LegShadowMap(BODY_RADIUS, STAGE1_BODY_LENGTH, LEG_MOUNT_HEIGHT, LEG_SHELL_LENGTH, 0.25 + LEG_FIRST_AZIMUTH / (2 * Math.PI))
  const hullMap = falcon9HullMap(hullTex.map, BODY_RADIUS, STAGE1_BODY_LENGTH, OCTAWEB_SKIRT_HEIGHT)
  const fairingMap = falcon9FairingMap(fairingTex.map)
  const sootUniforms = {
    uSoot: { value: 0 }, uHeat: { value: 0 }, uSootNoise: { value: sootNoise }, uLegShadow: { value: legShadow },
  }
  const whiteClearcoat = { clearcoat: 0.16, clearcoatRoughness: 0.52, normalScale: new THREE.Vector2(0.29, 0.29) }

  const hull = new THREE.MeshPhysicalMaterial({
    map: hullMap,
    roughnessMap: hullTex.roughnessMap,
    normalMap: hullTex.normalMap ?? null,
    roughness: 1,
    metalness: 0,
    ...whiteClearcoat,
  })
  injectSootAndHeat(hull, sootUniforms)

  // 薄而粗的清漆：亚光碳纤维。清漆层太光滑时，大块平板（着陆腿面板）会把太阳
  // 镜面高光推过 Bloom 阈值，整条腿闪出一道白光（实机截图里出现过）。
  const carbon = (side: THREE.Side): THREE.MeshPhysicalMaterial =>
    new THREE.MeshPhysicalMaterial({
      map: carbonTex.map,
      roughnessMap: carbonTex.roughnessMap,
      normalMap: carbonTex.normalMap ?? null,
      roughness: 0.90,
      normalScale: new THREE.Vector2(0.40, 0.40),
      metalness: 0.1,
      clearcoat: 0.10,
      clearcoatRoughness: 0.75,
      side,
    })

  const nozzle = engineMetalMaterial('merlin')
  const materials = {
    hull,
    raceway: carbon(THREE.FrontSide),
    // 开口筒，双面——分离后从开口能看见内壁与贮箱顶盖
    interstage: carbon(THREE.DoubleSide),
    interstageLip: new THREE.MeshStandardMaterial({ color: 0x2b2d30, metalness: 0.7, roughness: 0.4 }),
    tankDome: new THREE.MeshStandardMaterial({ color: 0xb9bcc0, metalness: 0.75, roughness: 0.35 }),
    heatShield: new THREE.MeshStandardMaterial({ color: 0x232322, roughness: 0.95, metalness: 0.05 }),
    engineBoot: new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.9 }),
    nozzle,
    engineFlange: new THREE.MeshStandardMaterial({ color: 0x77736c, metalness: 0.75, roughness: 0.5 }),
    gridfin: new THREE.MeshStandardMaterial({ color: 0x565451, metalness: 0.85, roughness: 0.55 }),
    gridfinHousing: new THREE.MeshStandardMaterial({ color: 0x8c8c89, metalness: 0.5, roughness: 0.5 }),
    leg: carbon(THREE.DoubleSide),
    legFoot: new THREE.MeshStandardMaterial({ color: 0x7a7d7e, metalness: 0.58, roughness: 0.53 }),
    legTruss: new THREE.MeshStandardMaterial({ color: 0x8f9495, metalness: 0.55, roughness: 0.43 }),
    legStrut: new THREE.MeshStandardMaterial({ color: 0xb1b6bc, metalness: 0.78, roughness: 0.29 }),
    legHinge: new THREE.MeshStandardMaterial({ color: 0x515254, metalness: 0.57, roughness: 0.51 }),
    rcsPod: new THREE.MeshStandardMaterial({ color: 0x2c2e31, metalness: 0.4, roughness: 0.6 }),
    stage2: new THREE.MeshPhysicalMaterial({
      map: stage2Tex.map,
      roughnessMap: stage2Tex.roughnessMap,
      normalMap: stage2Tex.normalMap ?? null,
      roughness: 1,
      ...whiteClearcoat,
    }),
    adapterRing: new THREE.MeshStandardMaterial({ color: 0xe1e4e4, metalness: 0.2, roughness: 0.52 }),
    fairing: new THREE.MeshPhysicalMaterial({
      map: fairingMap,
      roughnessMap: fairingTex.roughnessMap,
      normalMap: fairingTex.normalMap ?? null,
      roughness: 1,
      ...whiteClearcoat,
    }),
    mvacRegen: new THREE.MeshStandardMaterial({ color: 0x5e3f2c, metalness: 0.85, roughness: 0.4, side: THREE.DoubleSide }),
    // 铌合金辐射冷却延伸段：深灰带一点青铜
    mvacExtension: new THREE.MeshStandardMaterial({ color: 0x45403a, metalness: 0.8, roughness: 0.38, side: THREE.DoubleSide }),
  }
  const textures = new Set([...[hullTex, stage2Tex, fairingTex, carbonTex].flatMap(texturesOf), hullMap, fairingMap, sootNoise, legShadow])
  if (nozzle.map) textures.add(nozzle.map)
  return { materials, textures, sootUniforms }
}

type Materials = ReturnType<typeof buildMaterials>['materials']

interface EngineRig {
  mount: THREE.Object3D
  gimbalPivot?: THREE.Object3D
  exhaustExit: THREE.Object3D
}

interface GridfinRig {
  mountPivot: THREE.Object3D
  deployPivot: THREE.Object3D
  deflectPivot: THREE.Object3D
  deployRatio: number
}

/** 一根多级伸缩杆，各节及端口法兰随同一根轴线移动。 */
interface TelescopeRig {
  stages: { barrel: THREE.Mesh; collar: THREE.Mesh | null }[]
  upper: THREE.Vector3
  lower: THREE.Vector3
}

interface LegRig {
  mountPivot: THREE.Object3D
  deployPivot: THREE.Object3D
  footPivot: THREE.Object3D
  foot: THREE.Mesh
  strut: TelescopeRig
  pusher: TelescopeRig
}

const UP = new THREE.Vector3(0, 1, 0)
const LEG_HINGE_AXIS = new THREE.Vector3(0, 0, 1)
const FOOT_OFFSET = new THREE.Vector3()

/** 猎鹰 9 号尾焰：9 台 Merlin 同一喷口半径，煤油推进剂。 */
const FALCON9_PLUME: PlumeProfile = {
  propellant: 'KEROSENE',
  exitRadii: Array.from({ length: 9 }, () => NOZZLE_EXIT_RADIUS),
  minLength: 4,
  maxLength: 42,
  firingIndices: firingEngineIndices,
  perEngineIntensity,
}

export class RocketModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly plumeProfile = FALCON9_PLUME

  private readonly materials: Materials
  private readonly ownedTextures: Set<THREE.Texture>
  private readonly sootUniforms: { uSoot: { value: number }; uHeat: { value: number } }
  /**
   * `stage1` 的原点是箭底（着陆腿触地平面）——`derived.enuPosition` 追踪的就是这一点
   * [见 render-contract §0 实测]，`update()` 直接把它当 `stage1.position` 用。
   *
   * 箭体几何天然围绕**几何中心**布置，所以用 `hull` 这一层内部分组：它是 `stage1`
   * 的子节点，局部原点固定偏移 `+STAGE1_HALF + GROUND_CLEARANCE`，箭体全部子件按
   * 「以几何中心为原点」的坐标挂在 `hull` 下。`stage1` 旋转时 `hull` 随之绕箭底转动。
   */
  private readonly stage1 = new THREE.Group()
  private readonly hull = new THREE.Group()
  private readonly stage2 = new THREE.Group()
  private readonly engines: EngineRig[] = []
  private readonly gridfins: GridfinRig[] = []
  private readonly gridfinHousings: THREE.Mesh
  private recoveryHardwareVisible = true
  private readonly legs: LegRig[] = []
  private readonly rcsMounts: THREE.Object3D[] = []

  /**
   * 自建的 geometry 显式登记，dispose() 只释放这里登记的对象。
   * 不用 object.traverse() 盲扫场景树——羽流系统会把自己的网格挂到本类暴露的
   * 挂载点（exhaustExit / rcsMounts）上，traverse 会连带碰到那些外部资源。
   */
  private readonly ownedGeometries: THREE.BufferGeometry[] = []

  private stage2Separated = false
  private readonly stage2DriftVelocity = new THREE.Vector3()
  private readonly stage2SeparationPosition = new THREE.Vector3()
  private readonly stage2SeparationQuaternion = new THREE.Quaternion()
  private stage2SeparationTime = 0
  private legDeployRatioSmoothed = 0
  private soot = SOOT_INITIAL
  private sootEnabled = false

  /** getBodyPosition() 每帧被相机消费，热路径不 new，复用这个暂存向量。 */
  private readonly bodyPositionScratch = new THREE.Vector3()
  private readonly telescopeLower = new THREE.Vector3()
  private readonly telescopeDirection = new THREE.Vector3()

  constructor(sideNoseHeight?: number) {
    const built = buildMaterials()
    this.materials = built.materials
    this.ownedTextures = built.textures
    this.sootUniforms = built.sootUniforms
    this.gridfinHousings = this.buildStage1()
    this.object.add(this.stage1)
    if (sideNoseHeight !== undefined) {
      const radius = (BODY_RADIUS ** 2 + sideNoseHeight ** 2) / (2 * BODY_RADIUS)
      const points = Array.from({ length: 25 }, (_, i) => {
        const y = sideNoseHeight * i / 24
        return new THREE.Vector2(Math.max(0, Math.sqrt(radius ** 2 - y ** 2) + BODY_RADIUS - radius), y)
      })
      const nose = this.trackMesh(new THREE.LatheGeometry(points, 64), this.materials.stage2, 'side-nose-cone')
      nose.position.y = STAGE1_HALF
      this.hull.add(nose)
    } else {
      this.buildStage2()
      this.object.add(this.stage2)
    }
    this.updateLegs()
  }

  /** 创建网格并登记其 geometry 供 dispose() 释放。 */
  private trackMesh(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], name = ''): THREE.Mesh {
    this.ownedGeometries.push(geometry)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    return mesh
  }

  private buildStage1(): THREE.Mesh {
    // hull 局部原点 = 几何中心相对箭底的偏移，见类字段注释。额外加上
    // GROUND_CLEARANCE 把整根箭体抬高，给挂在 hull 下的发动机喷管让出离地间隙。
    this.hull.position.set(0, STAGE1_HALF + GROUND_CLEARANCE, 0)
    this.stage1.add(this.hull)

    const bodyTopY = STAGE1_HALF - INTERSTAGE_LENGTH
    const body = this.trackMesh(new THREE.CylinderGeometry(BODY_RADIUS, BODY_RADIUS, STAGE1_BODY_LENGTH, 64, 1, true), this.materials.hull, 'stage1-body')
    body.position.y = -STAGE1_HALF + STAGE1_BODY_LENGTH / 2
    this.hull.add(body)

    // 电缆走线槽（raceway）：沿箭体 0° 方位一条主槽 + 180° 方位一条细槽，避开
    // 45° 系列的着陆腿与级间段上的栅格翼。
    const raceways = mergeAll([
      this.racewayGeometry(0, 0.34, 0.17, -STAGE1_HALF + 3.6, bodyTopY),
      this.racewayGeometry(Math.PI, 0.2, 0.12, -STAGE1_HALF + 3.6, bodyTopY),
      this.racewayGeometry(0, 0.47, 0.24, bodyTopY - 1.85, bodyTopY - 0.20),
      this.racewayGeometry(0, 0.44, 0.21, -STAGE1_HALF + 6.2, -STAGE1_HALF + 7.6),
    ])
    this.hull.add(this.trackMesh(raceways, this.materials.raceway, 'raceway'))

    // 级间段：开口碳纤维筒（材质双面，见 buildMaterials）
    const interstageGeometry = new THREE.CylinderGeometry(BODY_RADIUS + 0.01, BODY_RADIUS + 0.01, INTERSTAGE_LENGTH, 64, 1, true)
    const interstage = this.trackMesh(interstageGeometry, this.materials.interstage, 'interstage')
    interstage.position.y = STAGE1_HALF - INTERSTAGE_LENGTH / 2
    this.hull.add(interstage)

    const lip = this.trackMesh(new THREE.TorusGeometry(BODY_RADIUS + 0.02, 0.05, 8, 64), this.materials.interstageLip)
    lip.rotation.x = Math.PI / 2
    lip.position.y = STAGE1_HALF - 0.05
    this.hull.add(lip)

    const dome = this.trackMesh(tankDomeGeometry(BODY_RADIUS - 0.02, 0.95), this.materials.tankDome, 'tank-dome')
    dome.position.y = bodyTopY
    this.hull.add(dome)

    // 底部：热防护板（按 9 台发动机开孔）+ 每台发动机的柔性热防护套
    const enginePositions: Array<[number, number]> = [
      [0, 0],
      ...ENGINE_ANGLES.map((a): [number, number] => [NOZZLE_OUTER_RADIUS * Math.cos(a), NOZZLE_OUTER_RADIUS * Math.sin(a)]),
    ]
    const shield = this.trackMesh(heatShieldGeometry(BODY_RADIUS, enginePositions, 0.3), this.materials.heatShield, 'heat-shield')
    shield.position.y = -STAGE1_HALF
    this.hull.add(shield)
    const flanges = engineFlangesGeometry(enginePositions, enginePositions.map(() => 0.3), 0.085)
    flanges.translate(0, -STAGE1_HALF, 0)
    this.hull.add(this.trackMesh(flanges, this.materials.engineFlange, 'octaweb-flanges'))
    const boots = mergeAll(
      enginePositions.map(([x, z]) => {
        const boot = new THREE.CylinderGeometry(0.3, 0.2, 0.28, 20, 1, true)
        boot.translate(x, -STAGE1_HALF - 0.14, z)
        return boot
      }),
    )
    this.hull.add(this.trackMesh(boots, this.materials.engineBoot, 'engine-boots'))

    const nozzleGeometry = detailedNozzleGeometry({
      height: NOZZLE_HEIGHT,
      throatRadius: NOZZLE_THROAT_RADIUS,
      exitRadius: NOZZLE_EXIT_RADIUS,
    }, 'merlin')
    this.ownedGeometries.push(nozzleGeometry)
    this.engines.push(this.buildCenterEngine(nozzleGeometry))
    for (let i = 0; i < 8; i++) this.engines.push(this.buildOuterEngine(nozzleGeometry, ENGINE_ANGLES[i]!))

    const finGeometry = gridFinGeometry({ profile: 'falcon9', span: GRIDFIN_SPAN, chord: GRIDFIN_CHORD, depth: GRIDFIN_DEPTH })
    this.ownedGeometries.push(finGeometry)
    const housings: THREE.BufferGeometry[] = []
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2
      this.gridfins.push(this.buildGridfin(finGeometry, angle))
      const housing = gridFinHousingGeometry(0.25, GRIDFIN_PIVOT_OFFSET)
      housing.translate(BODY_RADIUS, GRIDFIN_MOUNT_Y, 0)
      housing.rotateY(angle)
      housings.push(housing)
    }
    const gridfinHousings = this.trackMesh(mergeAll(housings), this.materials.gridfinHousing, 'gridfin-housings')
    this.hull.add(gridfinHousings)

    for (let i = 0; i < 4; i++) this.legs.push(this.buildLeg(i * Math.PI / 2 + LEG_FIRST_AZIMUTH))

    // 冷气 RCS 推力器组：级间段上部，方位与栅格翼错开 45°（同方位会压在收起的
    // 翼面上）[docs/01 §2.5，位置为渲染层视觉估计]
    const rcsY = STAGE1_HALF - 1.0
    const pods: THREE.BufferGeometry[] = []
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4
      const mount = new THREE.Object3D()
      mount.position.set(BODY_RADIUS * Math.cos(angle), rcsY, -BODY_RADIUS * Math.sin(angle))
      mount.rotation.y = angle
      this.hull.add(mount)
      this.rcsMounts.push(mount)
      const pod = new THREE.BoxGeometry(0.3, 0.55, 0.6)
      pod.translate(BODY_RADIUS + 0.1, rcsY, 0)
      pod.rotateY(angle)
      pods.push(pod)
    }
    this.hull.add(this.trackMesh(mergeAll(pods), this.materials.rcsPod, 'rcs-pods'))
    return gridfinHousings
  }

  /** 沿箭体外壁的走线槽，首尾渐收至蒙皮，两肩倒角。 */
  private racewayGeometry(angle: number, width: number, thickness: number, y0: number, y1: number): THREE.BufferGeometry {
    const profile = new THREE.Shape()
    profile.moveTo(-0.028, y0)
    profile.quadraticCurveTo(thickness * 0.88, y0 + 0.28, thickness, y0 + 0.65)
    profile.lineTo(thickness, y1 - 0.65)
    profile.quadraticCurveTo(thickness * 0.88, y1 - 0.28, -0.028, y1)
    profile.closePath()
    const bevel = Math.min(width, thickness) * 0.23
    const depth = width - bevel * 2
    const geometry = new THREE.ExtrudeGeometry(profile, { depth, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 8 })
    const p = geometry.getAttribute('position')
    const uv = geometry.getAttribute('uv')
    for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + p.getZ(i)) / width, p.getY(i) / width)
    geometry.translate(BODY_RADIUS, 0, -depth / 2)
    geometry.rotateY(angle)
    return geometry
  }

  private buildNozzleMesh(geometry: THREE.BufferGeometry): THREE.Mesh {
    // 几何本身占 y ∈ [-NOZZLE_HEIGHT, 0]，挂载点就是喷管顶（喉部）
    const mesh = new THREE.Mesh(geometry, this.materials.nozzle)
    mesh.name = 'engine-nozzle'
    return mesh
  }

  private buildCenterEngine(geometry: THREE.BufferGeometry): EngineRig {
    const gimbalPivot = new THREE.Group()
    gimbalPivot.position.set(0, -STAGE1_HALF, 0)
    gimbalPivot.add(this.buildNozzleMesh(geometry))
    const exhaustExit = new THREE.Object3D()
    exhaustExit.position.y = -NOZZLE_HEIGHT
    gimbalPivot.add(exhaustExit)
    this.hull.add(gimbalPivot)
    return { mount: gimbalPivot, gimbalPivot, exhaustExit }
  }

  private buildOuterEngine(geometry: THREE.BufferGeometry, angle: number): EngineRig {
    const mount = new THREE.Object3D()
    mount.position.set(NOZZLE_OUTER_RADIUS * Math.cos(angle), -STAGE1_HALF, NOZZLE_OUTER_RADIUS * Math.sin(angle))
    const mesh = this.buildNozzleMesh(geometry)
    mesh.rotation.y = -angle
    mount.add(mesh)
    const exhaustExit = new THREE.Object3D()
    exhaustExit.position.y = -NOZZLE_HEIGHT
    mount.add(exhaustExit)
    this.hull.add(mount)
    return { mount, exhaustExit }
  }

  /**
   * 栅格翼。层级：mountPivot（铰链，绕箭轴的方位）→ deployPivot（绕切向轴 z 展开
   * 90°）→ deflectPivot（绕翼展轴 y 偏转）→ 格栅。
   *
   * 格栅几何的面法线沿局部 x（见 rocketGeometry.gridFinGeometry）：收起时 x 是
   * 径向，格栅面贴着级间段；展开后 x 转到 −箭轴方向，格栅面正对来流。
   */
  private buildGridfin(geometry: THREE.BufferGeometry, angle: number): GridfinRig {
    const mountPivot = new THREE.Object3D()
    const radius = BODY_RADIUS + GRIDFIN_PIVOT_OFFSET
    mountPivot.position.set(radius * Math.cos(angle), GRIDFIN_MOUNT_Y, -radius * Math.sin(angle))
    mountPivot.rotation.y = angle
    this.hull.add(mountPivot)

    const deployPivot = new THREE.Object3D()
    mountPivot.add(deployPivot)

    const deflectPivot = new THREE.Object3D()
    deployPivot.add(deflectPivot)

    // 几何四片共享，已在 buildStage1 里单独登记，这里不再走 trackMesh
    const fin = new THREE.Mesh(geometry, this.materials.gridfin)
    fin.position.y = -gridFinHingeY(GRIDFIN_DEPTH) // 耳孔中心对准固定短轴
    fin.name = 'grid-fin'
    deflectPivot.add(fin)
    return { mountPivot, deployPivot, deflectPivot, deployRatio: 0 }
  }

  private buildTelescope(parent: THREE.Object3D, radii: readonly number[], upper: THREE.Vector3, lower: THREE.Vector3): TelescopeRig {
    const stages = radii.map((radius, k) => {
      // 单位高度的圆柱，每帧按当前长度在 y 方向缩放
      const geometry = new THREE.CylinderGeometry(radius, radius, 1, 24)
      const barrel = this.trackMesh(geometry, k === 0 ? this.materials.raceway : this.materials.legStrut, k === 0 ? 'leg-strut-sleeve' : 'leg-strut-stage')
      parent.add(barrel)
      const collar = k < radii.length - 1
        ? this.trackMesh(new THREE.CylinderGeometry(radius * 1.23, radius * 1.16, 0.078, 24), this.materials.legHinge, 'leg-strut-collar')
        : null
      if (collar) parent.add(collar)
      return { barrel, collar }
    })
    return { stages, upper, lower }
  }

  private buildLeg(angle: number): LegRig {
    const mountPivot = new THREE.Object3D()
    mountPivot.position.set(BODY_RADIUS * Math.cos(angle), LEG_MOUNT_Y, -BODY_RADIUS * Math.sin(angle))
    mountPivot.rotation.y = angle
    this.hull.add(mountPivot)

    const hinge = this.trackMesh(mergeAll([
      new THREE.CylinderGeometry(0.14, 0.14, 1.79, 20).rotateX(Math.PI / 2),
      ...[-0.76, 0.76].map(z => new THREE.CylinderGeometry(0.22, 0.35, 0.22, 20)
        .rotateX(Math.PI / 2).translate(-0.018, -0.07, z)),
      new THREE.BoxGeometry(0.23, 0.48, 1.65).translate(-0.04, -0.12, 0),
    ]), this.materials.legHinge, 'leg-hinge')
    mountPivot.add(hinge)

    const deployPivot = new THREE.Object3D()
    mountPivot.add(deployPivot)

    const panel = this.trackMesh(
      falcon9LegShellGeometry(LEG_SHELL_LENGTH, LEG_SHELL_DEPTH),
      this.materials.leg,
      'leg-panel',
    )
    deployPivot.add(panel)

    // 内侧承力双梁在脚踝处收拢，与外壳之间留空以露出双叉和横梁。
    const rails = [-1, 1].map(sign => beamGeometry(
      new THREE.Vector3(0.025, -0.09, sign * 0.76),
      new THREE.Vector3(LEG_ANKLE.x, LEG_ANKLE.y + 0.24, sign * 0.12),
      0.27,
    ))
    rails.push(
      new THREE.BoxGeometry(0.24, 0.23, 1.43).translate(0.026, -0.73, 0),
      new THREE.BoxGeometry(0.19, 0.18, 0.49).translate(LEG_ANKLE.x - 0.02, LEG_ANKLE.y + 1.53, 0),
    )
    deployPivot.add(this.trackMesh(mergeAll(rails), this.materials.legTruss, 'leg-a-frame'))
    const yoke = mergeAll([-0.11, 0.11].map(z => new THREE.CylinderGeometry(0.17, 0.15, 0.14, 18)
      .rotateX(Math.PI / 2).translate(LEG_ANKLE.x, LEG_ANKLE.y + 0.11, z)))
    deployPivot.add(this.trackMesh(yoke, this.materials.legTruss, 'leg-ankle-yoke'))

    const footPivot = new THREE.Object3D()
    footPivot.position.copy(LEG_ANKLE)
    deployPivot.add(footPivot)

    const [sole, honeycomb] = falcon9FootpadGeometry(LEG_FOOT_PAD_RADIUS, LEG_FOOT_PAD_HEIGHT)
    const foot = this.trackMesh(sole, this.materials.legFoot, 'leg-foot')
    foot.position.y = LEG_FOOT_PAD_HEIGHT / 2 - LEG_ANKLE_HEIGHT
    const core = this.trackMesh(honeycomb, this.materials.legHinge, 'leg-foot-honeycomb')
    core.position.y = LEG_FOOT_PAD_HEIGHT - LEG_ANKLE_HEIGHT - 0.008
    const pin = this.trackMesh(new THREE.CylinderGeometry(0.104, 0.104, 0.55, 16).rotateX(Math.PI / 2), this.materials.legStrut, 'leg-ankle-pin')
    const clevis = mergeAll([-0.15, 0.15].map(z => new THREE.CylinderGeometry(0.14, 0.18, 0.12, 18)
      .rotateX(Math.PI / 2).translate(0, -0.028, z)))
    footPivot.add(foot, core, pin, this.trackMesh(clevis, this.materials.legTruss, 'leg-ankle-clevis'))

    const lock = mergeAll([
      new THREE.CylinderGeometry(0.09, 0.35, 0.91, 24).scale(0.76, 1, 1).translate(-0.015, 0.11, 0),
      new THREE.CylinderGeometry(0.12, 0.13, 0.48, 20).rotateX(Math.PI / 2).translate(LEG_STRUT_UPPER_ATTACH.x, 0, 0),
    ])
    const anchor = this.trackMesh(lock, this.materials.legHinge, 'leg-strut-anchor')
    anchor.position.y = LEG_STRUT_UPPER_ATTACH.y
    mountPivot.add(anchor)

    const strut = this.buildTelescope(mountPivot, LEG_STRUT_STAGE_RADII, LEG_STRUT_UPPER_ATTACH, LEG_ANKLE)
    const pusher = this.buildTelescope(mountPivot, LEG_PUSHER_STAGE_RADII, LEG_PUSHER_UPPER_ATTACH, LEG_PUSHER_LOWER_ATTACH)
    return { mountPivot, deployPivot, footPivot, foot, strut, pusher }
  }

  private buildStage2(): void {
    const tank = this.trackMesh(
      new THREE.CylinderGeometry(BODY_RADIUS, BODY_RADIUS, STAGE2_TANK_LENGTH, 64, 1, true),
      this.materials.stage2,
      'stage2-tank',
    )
    tank.position.y = STAGE2_TANK_LENGTH / 2
    this.stage2.add(tank)

    // 二级底面（分离后从下方可见）+ MVac 喷管
    const bottom = this.trackMesh(new THREE.CircleGeometry(BODY_RADIUS, 48), this.materials.adapterRing)
    bottom.rotation.x = Math.PI / 2
    this.stage2.add(bottom)
    const mvac = this.trackMesh(
      bellNozzleGeometry({ height: MVAC_LENGTH, throatRadius: 0.22, exitRadius: MVAC_EXIT_RADIUS, regenFraction: 0.22, wallThickness: 0.015 }),
      [this.materials.mvacRegen, this.materials.mvacExtension],
      'mvac-nozzle',
    )
    this.stage2.add(mvac)

    const adapter = this.trackMesh(new THREE.CylinderGeometry(BODY_RADIUS + 0.02, BODY_RADIUS + 0.02, 0.3, 64, 1, true), this.materials.adapterRing)
    adapter.position.y = STAGE2_TANK_LENGTH - 0.15
    this.stage2.add(adapter)

    const fairing = this.trackMesh(
      fairingGeometry({
        bodyRadius: BODY_RADIUS,
        fairingRadius: FAIRING_RADIUS,
        boattailLength: FAIRING_BOATTAIL,
        cylinderLength: FAIRING_CYLINDER,
        noseLength: FAIRING_NOSE,
      }),
      this.materials.fairing,
      'fairing',
    )
    fairing.position.y = STAGE2_TANK_LENGTH
    this.stage2.add(fairing)
  }

  /**
   * 机载相机安装点，**相对 `getBodyPosition()`（一级几何中心）** 的箭体固连偏移。
   *
   * ⚠️ 参照系必须是几何中心，不是箭底：`cameras.ts` 拿到的 `CameraTarget.position`
   * 就是 `getBodyPosition()`，它把本方法的返回值直接加在那上面。
   *
   * 取值意图是「箭顶外侧回望箭尾」：横向 8 m、箭底以上 58 m（即箭顶 42.6 m 之上
   * 15.4 m），远离栅格翼/着陆腿/发动机等一切活动部件。此时相机到几何中心 37.6 m，
   * 70° FOV 下可见高度 52.7 m，42.6 m 全箭完整入画且四周留边。
   */
  getOnboardCameraOffset(): THREE.Vector3 {
    return new THREE.Vector3(8, 58 - STAGE1_HALF, 0)
  }

  /** 机载相机的瞄准点：一级几何中心本身，故在中心系里是原点。 */
  getOnboardCameraAim(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, 0)
  }

  /** 供 PlumeSystem 挂载羽流网格；index 0 = 中心机，1~8 = 外圈八台。 */
  getEngineExhaustMounts(): THREE.Object3D[] {
    return this.engines.map((e) => e.exhaustExit)
  }

  /** 供 PlumeSystem 挂载 RCS 喷气效果，4 组，绕级间段上部周向均布。 */
  getRcsMounts(): THREE.Object3D[] {
    return this.rcsMounts
  }

  /** 当前积碳程度 [0,1]（供单测与调试读取）。 */
  getSootLevel(): number {
    return this.soot
  }

  setSootEnabled(enabled: boolean): void {
    this.sootEnabled = enabled
    this.sootUniforms.uSoot.value = enabled ? Math.max(this.soot, SOOT_EASTER_EGG_FLOOR) : 0
  }

  /**
   * 一级几何中心的世界坐标（供相机跟随使用）。60 fps 热路径，复用
   * `bodyPositionScratch`，不每帧 new。
   */
  getBodyPosition(): THREE.Vector3 {
    return this.bodyPositionScratch
      .copy(this.hull.position)
      .applyQuaternion(this.stage1.quaternion)
      .add(this.stage1.position)
  }

  /** 箭底（着陆腿触地平面）世界坐标，即 `derived.enuPosition` 对应的那个点。 */
  getBasePosition(): THREE.Vector3 {
    return this.stage1.position
  }

  /** 一级当前世界坐标姿态（供相机跟随使用）。 */
  getBodyQuaternion(): THREE.Quaternion {
    return this.stage1.quaternion
  }

  isRecoveryHardwareVisible(): boolean {
    return this.recoveryHardwareVisible
  }

  setRecoveryHardwareVisible(visible: boolean): void {
    this.recoveryHardwareVisible = visible
    this.gridfinHousings.visible = visible
    for (const fin of this.gridfins) fin.mountPivot.visible = visible
    for (const leg of this.legs) leg.mountPivot.visible = visible
    if (!visible) this.stowRecoveryHardware()
  }

  private stowRecoveryHardware(): void {
    this.legDeployRatioSmoothed = 0
    for (const fin of this.gridfins) {
      fin.deployRatio = 0
      fin.deployPivot.rotation.z = 0
      fin.deflectPivot.rotation.y = 0
    }
    this.updateLegs()
  }

  update(state: VehicleState, derived: DerivedState & { contactPlane?: THREE.Plane }, actuator: ActuatorState, dt: number): void {
    enuToThreeVector3(derived.enuPosition, this.stage1.position)
    const contact = derived.groundContact
    if (contact?.upright) {
      if (derived.contactPlane) derived.contactPlane.projectPoint(this.stage1.position, this.stage1.position)
      else this.stage1.position.y = contact.surfaceY
    }
    this.hull.position.y = STAGE1_HALF + GROUND_CLEARANCE - (contact?.compression ?? 0)
    const frame = derived.localEnuFrame ?? derived.targetEnuFrame
    if (frame) {
      enuFrameToThreeQuaternion(frame, this.stage1.quaternion)
    } else {
      this.stage1.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    }

    const centerEngine = this.engines[0]!
    if (centerEngine.gimbalPivot) {
      centerEngine.gimbalPivot.rotation.x = actuator.gimbalPitch
      centerEngine.gimbalPivot.rotation.z = actuator.gimbalYaw
    }

    if (this.recoveryHardwareVisible) {
      for (let i = 0; i < this.gridfins.length; i++) {
        const fin = this.gridfins[i]!
        // gridfinDeployRatio 是连续量（[0,1]），直接作为展开动画的目标值。
        fin.deployRatio = actuator.gridfinDeployRatio
        fin.deployPivot.rotation.z = -(Math.PI / 2) * fin.deployRatio
        // 偏转绕翼展轴（局部 y，展开后即径向）——栅格翼的转轴就是它自己的翼展方向
        fin.deflectPivot.rotation.y = actuator.gridfinActual[i] ?? 0
      }

      this.legDeployRatioSmoothed += (actuator.legDeployRatio - this.legDeployRatioSmoothed) * Math.min(1, dt * 6)
      if (contact && actuator.legDeployRatio === 1) this.legDeployRatioSmoothed = 1
      this.updateLegs(contact, derived.contactPlane)
    }

    const rate = SOOT_RATE_PER_SECOND[state.phase]
    if (rate !== undefined && actuator.enginesFiring > 0 && actuator.throttleActual > 0) {
      this.soot = Math.min(SOOT_MAX, this.soot + rate * dt)
    }
    this.sootUniforms.uSoot.value = this.sootEnabled ? Math.max(this.soot, SOOT_EASTER_EGG_FLOOR) : 0
    this.sootUniforms.uHeat.value = heatingLevel(state.phase, derived.dynamicPressure, derived.groundSpeed)

    if (this.stage2.parent) this.updateStage2Separation(state.phase, state.t, derived)
  }

  private updateLegs(contact?: DerivedState['groundContact'], plane?: THREE.Plane): void {
    for (const leg of this.legs) {
      // 从收起角线性插值到展开角，中途会经过 90°（水平外展）再落到 LEG_DEPLOYED_ANGLE。
      leg.deployPivot.rotation.z =
        LEG_STOWED_ANGLE + (LEG_DEPLOYED_ANGLE - LEG_STOWED_ANGLE) * this.legDeployRatioSmoothed
      // 脚垫收起时绕脚踝折向内侧，触地前放平。
      leg.footPivot.position.copy(LEG_ANKLE)
      leg.footPivot.rotation.set(0, 0, -leg.deployPivot.rotation.z - Math.PI / 2 * (1 - this.legDeployRatioSmoothed))
      if (contact && this.legDeployRatioSmoothed === 1) {
        plantLandingFoot(leg.deployPivot, leg.footPivot, LEG_ANKLE, FOOT_OFFSET, LEG_ANKLE_HEIGHT, contact.surfaceY, contact.upright, plane)
      }
      this.updateTelescope(leg.strut, leg.deployPivot.rotation.z)
      this.updateTelescope(leg.pusher, leg.deployPivot.rotation.z)
    }
  }

  /**
   * 将主腿上的挂点旋入 mountPivot 系。较粗的外筒更长，各级有少量搭接，
   * 法兰沿轴平移并保持自身厚度。
   */
  private updateTelescope(rig: TelescopeRig, deployAngle: number): void {
    const lower = this.telescopeLower.copy(rig.lower).applyAxisAngle(LEG_HINGE_AXIS, deployAngle)
    const direction = this.telescopeDirection.subVectors(lower, rig.upper)
    const length = direction.length()
    direction.divideScalar(Math.max(length, 1e-6))
    const n = rig.stages.length
    const step = 2 * length / (n * (n + 1))
    const overlap = length / n * 0.05
    let offset = 0
    for (let k = 0; k < n; k++) {
      const { barrel, collar } = rig.stages[k]!
      const start = Math.max(0, offset - overlap)
      offset += (n - k) * step
      const end = Math.min(length, offset + overlap)
      barrel.position.copy(rig.upper).addScaledVector(direction, (start + end) / 2)
      barrel.quaternion.setFromUnitVectors(UP, direction)
      barrel.scale.y = end - start
      if (collar) {
        collar.position.copy(rig.upper).addScaledVector(direction, end - Math.min(0.040, (end - start) / 2))
        collar.quaternion.copy(barrel.quaternion)
      }
    }
  }

  /**
   * 二级 + 整流罩分离前与一级刚性固连（挂在一级顶部）；分离后独立运动。
   *
   * 契约未提供二级自身的 VehicleState，分离后的二级运动只能是渲染层自行编造的
   * 示意性漂移——记录分离瞬间的位置、姿态与速度方向，此后按恒定速度外推。
   */
  private updateStage2Separation(phase: Phase, t: number, derived: DerivedState): void {
    const shouldBeSeparated =
      phase !== 'PRELAUNCH' &&
      phase !== 'LIFTOFF' &&
      phase !== 'PITCH_KICK' &&
      phase !== 'GRAVITY_TURN' &&
      phase !== 'BECO' &&
      phase !== 'MECO'

    if (shouldBeSeparated && !this.stage2Separated) {
      this.stage2Separated = true
      this.stage2SeparationTime = t

      // 二级挂载点在一级顶端 = 箭底 + GROUND_CLEARANCE + 一级全长
      const mountOffset = new THREE.Vector3(0, STAGE1_LENGTH + GROUND_CLEARANCE, 0).applyQuaternion(this.stage1.quaternion)
      this.stage2SeparationPosition.copy(this.stage1.position).add(mountOffset)
      this.stage2SeparationQuaternion.copy(this.stage1.quaternion)

      const velocityThree = enuToThreeVector3(derived.enuVelocity)
      const noseDirection = new THREE.Vector3(0, 1, 0).applyQuaternion(this.stage1.quaternion)
      this.stage2DriftVelocity.copy(velocityThree).addScaledVector(noseDirection, 40)
    }

    if (!this.stage2Separated) {
      const mountOffset = new THREE.Vector3(0, STAGE1_LENGTH + GROUND_CLEARANCE, 0).applyQuaternion(this.stage1.quaternion)
      this.stage2.position.copy(this.stage1.position).add(mountOffset)
      this.stage2.quaternion.copy(this.stage1.quaternion)
      return
    }

    const elapsed = t - this.stage2SeparationTime
    this.stage2.position.copy(this.stage2SeparationPosition).addScaledVector(this.stage2DriftVelocity, elapsed)
    this.stage2.quaternion.copy(this.stage2SeparationQuaternion)
  }

  rewindUpperStage(timeS: number): void {
    if (timeS < this.stage2SeparationTime) this.stage2Separated = false
  }

  /** 重跑仿真时把二级放回一级顶部、积碳归位，恢复初始装配状态。 */
  reset(): void {
    this.hull.position.y = STAGE1_HALF + GROUND_CLEARANCE
    this.stage2Separated = false
    this.soot = SOOT_INITIAL
    this.sootUniforms.uSoot.value = this.sootEnabled ? SOOT_EASTER_EGG_FLOOR : 0
    this.sootUniforms.uHeat.value = 0
    this.stowRecoveryHardware()
  }

  dispose(): void {
    for (const geometry of this.ownedGeometries) geometry.dispose()
    for (const material of Object.values(this.materials)) material.dispose()
    for (const texture of this.ownedTextures) texture.dispose()
  }
}

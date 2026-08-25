/**
 * 地球曲面 / 海面 / 发射场 / 着陆区 LZ-1 / 无人驳船。
 *
 * docs/04 第 6.2 节。场景以当前回收任务的目标着陆点为 ENU 原点
 * （types.ts：DerivedState.enuPosition 相对目标着陆点），因此世界背景元素
 * 均以该原点为基准布置。
 */

import * as THREE from 'three'
import type { GeodeticSite, RecoveryMode } from '@/types'
import { EARTH, SITES } from '@/core/constants'
import { preciseGeodeticOffsetEnu, enuToThreeVector3, type PreciseGeodeticOffsetEnu } from './adapters'
import { NOZZLE_GROUND_GAP } from './rocket'

/** 陆地色块半径 (m)。真实数值，用于按环细分逐点下沉，见 buildLandPatchGeometry。 */
const LAND_PATCH_RADIUS = 30_000
/** 沿半径方向的同心环数——环越多，曲率下沉的分段越平滑，但只是装饰不必追求高保真。 */
const LAND_PATCH_RINGS = 8
const LAND_PATCH_SEGMENTS = 48

// ============================================================
// 程序化噪声（海陆材质 / 陆地色块共用，避免两处各写一套）
// ============================================================

/** 二维哈希，输出 [0,1)。纯函数，同一坐标恒定输出——不是随机数，是伪随机场。 */
function hashNoise2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return s - Math.floor(s)
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

/** 双线性插值的格点值噪声，坐标可以是任意连续值（经纬度或米制局部坐标）。 */
function valueNoise2D(x: number, y: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const u = smoothstep(x - xi)
  const v = smoothstep(y - yi)
  const n00 = hashNoise2D(xi, yi)
  const n10 = hashNoise2D(xi + 1, yi)
  const n01 = hashNoise2D(xi, yi + 1)
  const n11 = hashNoise2D(xi + 1, yi + 1)
  return n00 * (1 - u) * (1 - v) + n10 * u * (1 - v) + n01 * (1 - u) * v + n11 * u * v
}

/** 多倍频叠加，振幅逐倍减半——保证整体以低频（大块）特征为主，不是一片雪花噪点。 */
function fbmNoise2D(x: number, y: number, octaves: number): number {
  let sum = 0
  let amplitude = 0.5
  let frequency = 1
  let normalizer = 0
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * frequency, y * frequency) * amplitude
    normalizer += amplitude
    amplitude *= 0.5
    frequency *= 2
  }
  return sum / normalizer
}

// ============================================================
// 配色（地球材质与陆地色块共用「深海」色，边缘渐隐时对接不留缝）
// ============================================================

const EARTH_OCEAN_DEEP_COLOR = new THREE.Color(0x0a2f4a)
const EARTH_OCEAN_SHALLOW_COLOR = new THREE.Color(0x1f5570)
const EARTH_LAND_LOW_COLOR = new THREE.Color(0x3a4d2c)
const EARTH_LAND_HIGH_COLOR = new THREE.Color(0x6b5a3f)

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

/** 岸线基准（圆心以东多少米开始是海）与噪声扰动幅度，见 landPatchColor 曾用的同一套参数。 */
const LAND_COAST_BOUNDARY_M = 8_000
const LAND_COAST_NOISE_FREQUENCY = 1 / 2_500
const LAND_COAST_NOISE_AMPLITUDE_M = 3_000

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

/**
 * 发射场建筑群相对发射台中心的质心方向（Three 场景 x/z 分量，y 恒 0），仅供
 * `cameras.ts` 的 PAD 机位选边使用——PAD 机位沿"发射台→目标点"连线的法向
 * 站位，两个候选法向里必须选**背离**这个方向的那个，否则镜头会被建筑群
 * （水塔/液氧煤油罐/HIF/道路……）整片挡死（实机截图确认：RTLS 下画面被三个
 * 大圆柱罐和水塔填满，箭体完全看不见）。
 *
 * 数值是 `buildLaunchPad` 里每栋建筑 `(dxM, dzM)` 局部偏移的**未加权向量和**
 * 归一化后的结果（避雷塔三塔与支座四腿因对称分布自动抵消，贡献为零，不需要
 * 手动排除）：
 *   服务塔(40,0) + 水塔/水罐(-55,-35)×2 + 液氧罐(-70,10)+(-90,10) +
 *   煤油罐(-80,35) + HIF(-260,140) + 道路(-130,70) + 脐带塔(6,0) + 摆臂(4.15,0)
 *   = (-689.85, 195.00)，归一化后约 (-0.962, 0.272)。
 *
 * 这是发射场建筑布局的固有属性，与 RTLS/ASDS 无关（两种模式下 buildLaunchPad
 * 的 (dxM,dzM) 布局本身不变，只是整体锚点不同），因此不必按 recoveryMode 分开
 * 定义。⚠️ 若以后改了 buildLaunchPad 里任何建筑的坐标，这个常量需要跟着手动
 * 重算——没有做成运行时从场景图读取，是因为那需要先构造一整个 `WorldScenery`
 * （含地球程序化贴图生成）才能拿到方向，为一个纯装饰性的相机朝向选择支付
 * 这个构造成本不值得。
 */
export const LAUNCH_PAD_CLUSTER_DIRECTION = new THREE.Vector3(-0.9622939260439879, 0, 0.27201176426553264)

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
}

export class WorldScenery {
  readonly object = new THREE.Group()

  private readonly disposables: Array<{
    geometry: THREE.BufferGeometry
    material: THREE.Material
    textures?: THREE.Texture[]
  }> = []

  constructor(config: WorldSceneryConfig) {
    this.buildEarth()
    this.buildLandPatch(config)
    this.buildLaunchPad(config)
    this.buildTargetSite(config)
  }

  private track(geometry: THREE.BufferGeometry, material: THREE.Material, textures?: THREE.Texture[]): void {
    this.disposables.push({ geometry, material, textures })
  }

  /**
   * 地球球体材质：不用外部贴图（离线可用、无版权问题），CPU 侧按 UV（对应经纬度）
   * 生成一张海陆分布的 DataTexture + 一张同源的粗糙度 DataTexture。低频噪声超过
   * 阈值判为陆地，阈值以下按噪声值在浅海/深海间过渡；粗糙度海面低、陆地高，
   * 呈现出海面更亮、陆地更暗哑的视觉分层。
   *
   * `fog: false`——场景雾（scene.ts 的 FogExp2，密度按箭体轨迹 0~140 km 尺度
   * 整定）套用在跨度 6378 km 的地球上时，公式 `1-exp(-(density·dist)²)` 在
   * 300 km 距离就已经 96% 雾遮蔽（实算：30 km→3.2%，140 km→50.6%，300 km→
   * 96.1%）——地球表面除了正对相机脚下那一小块，几乎全被替换成纯雾色，贴图
   * 再准也会被整片糊掉（实机像素采样证实：140 km 高空看地球是均匀的
   * #7e8fa8，没有任何贴图痕迹）。这不是新问题，只是原来雾色接近黑
   * （0x0a0f1a）时地球被吞掉后正好糊进黑背景，不易察觉。让服务近景大气透视
   * 的雾去处理一个跨地球直径的物体，量级差两个数量级，关掉雾是这个物体唯一
   * 讲得通的处理方式。陆地色块（半径仅 30 km，雾遮蔽 3.2%，量级和雾的整定
   * 尺度一致）保持吃雾，不受影响。
   */
  private buildEarth(): void {
    const geometry = new THREE.SphereGeometry(EARTH.equatorialRadius, 96, 96)
    const { colorMap, roughnessMap } = buildEarthSurfaceTextures()
    const material = new THREE.MeshStandardMaterial({
      map: colorMap,
      roughnessMap,
      metalness: 0.1,
      roughness: 1, // 实际逐像素粗糙度由 roughnessMap 决定，这里的标量只是它的乘数基准
      fog: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'earth'
    mesh.position.set(0, -EARTH.equatorialRadius, 0)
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
    const offset = launchPadOffset(config)
    // 圆心的精确世界 Y——不能用 groundEnuZ(到原点距离,…) 反推（ASDS 下发射场
    // 色块圆心离 ENU 原点 ~580 km，那条路径的二阶近似误差达 34.6 m，见
    // buildLandPatchGeometry 与 groundEnuZ 的注释）。
    const centerY = launchPadWorldPosition(config.recoveryMode, config.droneShipSite).y
    const geometry = buildLandPatchGeometry(offset, centerY, SITES.launchPad.elevation)
    const material = new THREE.MeshStandardMaterial({ roughness: 0.92 })

    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uLandPatchCenter = { value: new THREE.Vector2(offset.x, offset.z) }
      shader.uniforms.uLandPatchRadius = { value: LAND_PATCH_RADIUS }
      shader.uniforms.uCoastBoundaryM = { value: LAND_COAST_BOUNDARY_M }
      shader.uniforms.uCoastNoiseFrequency = { value: LAND_COAST_NOISE_FREQUENCY }
      shader.uniforms.uCoastNoiseAmplitudeM = { value: LAND_COAST_NOISE_AMPLITUDE_M }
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
    this.track(geometry, material)
  }

  /**
   * 发射场建筑群，按 LC-39A 的真实布局简化：固定勤务塔、避雷塔三角、水塔、
   * 液氧/煤油储罐、水平总装厂房 HIF、连接 HIF 与发射台的道路、火焰导流道
   * （示意为扁平色带而非真挖的凹槽——凹槽会让底面低于所在地面，与「建筑不许
   * 陷进地里」的校验冲突，扁平示意足以传达视觉意图）。
   *
   * 所有建筑都放进一个具名子 Group，方便测试单独定位这一簇、并与地球/陆地色块
   * /着陆区区分开。每栋建筑的落地高度都用 groundYAt 单独按自己的水平位置算，
   * 不复用发射台中心的单一下沉量——半径几百米的建筑群跨度上曲率下沉的差异虽然
   * 是厘米级，但「每栋建筑各自贴合自己脚下的地面」比「整群共用一个值」更严谨，
   * 也是 groundEnuZ 本来的用法。
   *
   * ⚠️ 整簇的**基准**（`padBaseY`）必须锚在 `launchPadWorldPosition` 给出的
   * 精确 `up`，不能再用 `groundEnuZ(到 ENU 原点的距离, …)` 反推——那条路径在
   * ASDS 尺度（发射场距驳船 ~600 km）会把距离上的微小误差经 `d²/(2R)` 平方
   * 放大成上百米的竖向错位（见 launchPadWorldPosition 注释）。组内每栋建筑
   * 相对 `padBaseY` 的**局部**下沉差异（半径几百米量级）用 `groundEnuZ` 的
   * 二阶近似仍然成立——这里的 `groundYAtLocal` 因此拆成两截：精确基准 +
   * 只吃"到发射台中心的局部偏移"（而不是"到 ENU 原点的全程距离"）的曲率差分。
   */
  private buildLaunchPad(config: WorldSceneryConfig): void {
    const offset = launchPadOffset(config)
    const padBaseY = launchPadWorldPosition(config.recoveryMode, config.droneShipSite).y
    const siteElevationM = SITES.launchPad.elevation

    const group = new THREE.Group()
    group.name = 'launch-pad-complex'

    // 注意入参是「到发射台中心的局部偏移」（dxM/dzM 本身），不是「到 ENU 原点
    // 的距离」——后者才是原来那条在 ASDS 尺度会出问题的路径。这里
    // siteElevationM 传两次（等价于只取 −d²/(2R) 的纯曲率项）：组内建筑都
    // 假定与发射台中心同一名义海拔，彼此的差异只来自曲率，不来自海拔。
    const groundYAtLocal = (dxM: number, dzM: number): number =>
      padBaseY + groundEnuZ(Math.hypot(dxM, dzM), siteElevationM, siteElevationM)

    const addBox = (
      dxM: number,
      dzM: number,
      sizeX: number,
      sizeY: number,
      sizeZ: number,
      color: number,
      rotationY = 0,
      // 底面离地的额外抬升 (m)，默认 0（贴地放置）。火焰导流道要用非零值
      // 避开发射台圆盘的共面 z-fighting，见调用处注释。
      riseM = 0,
      // mesh 名称，默认空——只有需要单测按 name 定位的几栋（发射台面/
      // 火焰导流道）才传，其余建筑不需要被单独取用。
      name = '',
    ): void => {
      const geometry = new THREE.BoxGeometry(sizeX, sizeY, sizeZ)
      const material = new THREE.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.75 })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = name
      mesh.rotation.y = rotationY
      mesh.position.set(offset.x + dxM, groundYAtLocal(dxM, dzM) + riseM + sizeY / 2, offset.z + dzM)
      group.add(mesh)
      this.track(geometry, material)
    }

    const addCylinder = (dxM: number, dzM: number, radius: number, height: number, color: number): void => {
      const geometry = new THREE.CylinderGeometry(radius, radius, height, 16)
      const material = new THREE.MeshStandardMaterial({ color, metalness: 0.25, roughness: 0.6 })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(offset.x + dxM, groundYAtLocal(dxM, dzM) + height / 2, offset.z + dzM)
      group.add(mesh)
      this.track(geometry, material)
    }

    // 固定勤务塔：原来贴在箭体旁 15 m，跟随相机视角下把整根火箭挡了大半
    // （实机截图核实），挪远到 40 m 外，箭体在主流机位下能露出来
    addBox(40, 0, 6, 90, 6, 0x555555)

    // 发射台面
    const padGeometry = new THREE.CircleGeometry(40, 32)
    const padMaterial = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.9 })
    const pad = new THREE.Mesh(padGeometry, padMaterial)
    pad.name = 'launch-pad-surface'
    pad.rotation.x = -Math.PI / 2
    pad.position.set(offset.x, groundYAtLocal(0, 0) + 0.3, offset.z)
    group.add(pad)
    this.track(padGeometry, padMaterial)

    // 火焰导流道：扁平深色带示意（见函数注释，不建模为凹槽）。
    //
    // ⚠️ 必须让导流道**整段**（底面到顶面）都高于发射台圆盘顶面，不能只是
    // "往上抬一点"：圆盘顶面在 groundYAtLocal(0,0)+0.3（0 厚度的
    // CircleGeometry），若只把导流道的底面从贴地（+0）抬到 +0.1，0.3 厚的
    // 导流道占据 [+0.1, +0.4]，仍与圆盘的 +0.3 相交——那是比共面更糟的
    // 实体穿插，第一版返工的 riseM=0.1 就踩了这个坑（`底面 = ground+riseM`，
    // 忘了跟圆盘顶面的 +0.3 比较，只跟裸地比较）。riseM=0.35 让导流道占据
    // [+0.35, +0.65]，底面已经比圆盘顶面（+0.3）高出 0.05 m，整段都在圆盘
    // 之上——量级参考旁边着陆坪同心圆相对坪面的 +0.05 m 增量（pad+0.15 →
    // ring+0.2）。
    addBox(0, 0, 70, 0.3, 12, 0x1a1a1a, 0, 0.35, 'flame-trench')

    // 避雷塔三角：真实 LC-39A 由三根塔围成三角形保护发射台，半径约 180 m、
    // 塔高约 180 m（原来半径 90/塔高 120 偏小，实机在跟随视角下还糊到镜头
    // 边缘——按真实数值放大后三塔间距更开，不会顶到相机近裁面）
    const lightningTowerRadiusM = 180
    const lightningTowerHeightM = 180
    // 三塔按方位角（bearing，正北=0°，顺时针）均匀分布 0° / 120° / 240°：
    // 东向偏移 = R·sin(bearing)，北向偏移 = R·cos(bearing)，Three 场景
    // dz = -北向偏移（adapters.ts 的 ENU 约定）
    const lightningTowerOffsets: Array<[number, number]> = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3].map(
      (bearing): [number, number] => [
        lightningTowerRadiusM * Math.sin(bearing),
        -lightningTowerRadiusM * Math.cos(bearing),
      ],
    )
    for (const [dxM, dzM] of lightningTowerOffsets) {
      addCylinder(dxM, dzM, 1.5, lightningTowerHeightM, 0x888888)
    }

    // 水塔：支撑柱 + 球罐
    addCylinder(-55, -35, 3, 15, 0x999999)
    const waterTankGeometry = new THREE.SphereGeometry(7, 16, 12)
    const waterTankMaterial = new THREE.MeshStandardMaterial({ color: 0xaaaaaa, metalness: 0.2, roughness: 0.5 })
    const waterTank = new THREE.Mesh(waterTankGeometry, waterTankMaterial)
    waterTank.position.set(offset.x - 55, groundYAtLocal(-55, -35) + 15 + 7, offset.z - 35)
    group.add(waterTank)
    this.track(waterTankGeometry, waterTankMaterial)

    // 液氧 / 煤油储罐
    addCylinder(-70, 10, 9, 18, 0xd6d6d6)
    addCylinder(-90, 10, 9, 18, 0xd6d6d6)
    addCylinder(-80, 35, 7, 14, 0xc4bfa8)

    // 水平总装厂房 HIF，发射台西南方向
    addBox(-260, 140, 90, 22, 45, 0xb8b8b8)

    // 连接 HIF 与发射台的道路：长条盒子，旋转到指向 HIF 的方向，居中在两点中点
    const roadDxM = -260
    const roadDzM = 140
    const roadLength = Math.hypot(roadDxM, roadDzM)
    // Three 绕 Y 轴转角 θ 后 +X 方向变为 (cosθ, 0, -sinθ)；要让它指向 (dx,dz)
    // （即 atan2(dz,dx)=φ 方向），需要 θ = -φ
    const roadAngle = -Math.atan2(roadDzM, roadDxM)
    addBox(roadDxM / 2, roadDzM / 2, roadLength, 0.2, 8, 0x4a4a4a, roadAngle)

    this.buildLaunchMount(group, offset, groundYAtLocal)

    this.object.add(group)
  }

  /**
   * 发射台支座（launch mount）：箭体触地平面（着陆腿脚底定义）天然在箭体本体
   * 上方 GROUND_CLEARANCE，收起腿时最低几何（喷管出口）离触地平面还有
   * NOZZLE_GROUND_GAP——发射台圆盘（上面 `pad`，仅抬高 0.3 m）与之间留了一段
   * 可见悬空。真实猎鹰 9 发射前是坐在支座（launch mount）上的，钟罩离甲板本就
   * 有数米，所以正确做法是把这段支座画出来，而不是压低箭体或改 rocket.ts 的
   * 任何数值（那样会牵动仿真判据）。
   *
   * 支座顶面高度直接从 rocket.ts 的 NOZZLE_GROUND_GAP 反解：`groundYAtLocal(0,0)`
   * 是触地平面本身的世界高度，+NOZZLE_GROUND_GAP 就是收起态喷管出口的世界高度
   * ——支座顶面画在这里，箭体最低几何恰好落在支座上，不多不少。
   *
   * 顶面用环形（而非实心圆盘）：内孔让发动机喷口有开孔感，不会看起来像一块
   * 铁板糊住了喷管。四条腿的落地高度各自调用 groundYAtLocal(dx,dz)，与本函数
   * 其余建筑用同一套下沉基准，不单独另起一份。
   */
  private buildLaunchMount(
    group: THREE.Group,
    offset: THREE.Vector3,
    groundYAtLocal: (dxM: number, dzM: number) => number,
  ): void {
    const mountTopY = groundYAtLocal(0, 0) + NOZZLE_GROUND_GAP

    const mountGroup = new THREE.Group()
    mountGroup.name = 'launch-mount'

    // 四条支腿按 45°/135°/225°/315° 方位角分布在支座中心外 2.4 m——箭体收起态
    // 着陆腿贴着箭体外壁（半径 ~1.83 m），支腿再往外错开一点，视觉上不会和
    // 收起的着陆腿重叠。
    const legOffsetM = 2.4
    const legHalfSizeM = 0.35
    const legBearings = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4]
    const legMaterial = new THREE.MeshStandardMaterial({ color: 0x4a4a4a, metalness: 0.4, roughness: 0.6 })
    for (const bearing of legBearings) {
      const legDx = legOffsetM * Math.sin(bearing)
      const legDz = -legOffsetM * Math.cos(bearing)
      const legBaseY = groundYAtLocal(legDx, legDz)
      const legHeight = mountTopY - legBaseY
      const legGeometry = new THREE.BoxGeometry(legHalfSizeM * 2, legHeight, legHalfSizeM * 2)
      const leg = new THREE.Mesh(legGeometry, legMaterial)
      leg.position.set(offset.x + legDx, legBaseY + legHeight / 2, offset.z + legDz)
      mountGroup.add(leg)
      this.track(legGeometry, legMaterial)
    }

    // 支座顶面：环形，内孔半径 2.0 m（大于外圈发动机的最大展布半径，喷管不会
    // 穿模），外沿 3.2 m。
    const topGeometry = new THREE.RingGeometry(2.0, 3.2, 24)
    const topMaterial = new THREE.MeshStandardMaterial({
      color: 0x555555,
      metalness: 0.5,
      roughness: 0.55,
      side: THREE.DoubleSide,
    })
    const top = new THREE.Mesh(topGeometry, topMaterial)
    top.name = 'launch-mount-top'
    top.rotation.x = -Math.PI / 2
    top.position.set(offset.x, mountTopY, offset.z)
    mountGroup.add(top)
    this.track(topGeometry, topMaterial)

    // 简化脐带塔 + 摆臂：紧贴支座一侧，示意发射前给箭体供气/供电/复位的连接结构。
    const umbilicalDxM = 6
    const umbilicalMastHeightM = 34
    const umbilicalMastBaseY = groundYAtLocal(umbilicalDxM, 0)
    const mastGeometry = new THREE.BoxGeometry(1.2, umbilicalMastHeightM, 1.2)
    const mastMaterial = new THREE.MeshStandardMaterial({ color: 0x666666, metalness: 0.4, roughness: 0.6 })
    const mast = new THREE.Mesh(mastGeometry, mastMaterial)
    mast.position.set(offset.x + umbilicalDxM, umbilicalMastBaseY + umbilicalMastHeightM / 2, offset.z)
    mountGroup.add(mast)
    this.track(mastGeometry, mastMaterial)

    // 摆臂：从脐带塔水平伸向箭体，落在箭体中段高度（触地平面以上约 20 m）
    const armHeightAboveGroundM = 20
    const armLengthM = umbilicalDxM - 2.3 // 伸到箭体外壁（半径 1.83 m）外一点
    const armGeometry = new THREE.BoxGeometry(armLengthM, 0.6, 0.6)
    const armMaterial = new THREE.MeshStandardMaterial({ color: 0x777777, metalness: 0.4, roughness: 0.6 })
    const arm = new THREE.Mesh(armGeometry, armMaterial)
    arm.position.set(
      offset.x + umbilicalDxM - armLengthM / 2,
      groundYAtLocal(0, 0) + armHeightAboveGroundM,
      offset.z,
    )
    mountGroup.add(arm)
    this.track(armGeometry, armMaterial)

    group.add(mountGroup)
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

    const group = new THREE.Group()
    group.name = 'target-site-complex'

    if (recoveryMode === 'RTLS') {
      const padGeometry = new THREE.CircleGeometry(45, 32)
      const padMaterial = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.9 })
      const pad = new THREE.Mesh(padGeometry, padMaterial)
      pad.rotation.x = -Math.PI / 2
      pad.position.y = groundY + 0.15
      group.add(pad)
      this.track(padGeometry, padMaterial)

      // 着陆坪同心圆标识（真实 LZ-1 坪面有同心圆引导标线，纯装饰）
      const ringRadii: Array<[number, number]> = [
        [40, 41.5],
        [25, 26.5],
      ]
      for (const [inner, outer] of ringRadii) {
        const ringGeometry = new THREE.RingGeometry(inner, outer, 48)
        const ringMaterial = new THREE.MeshStandardMaterial({
          color: 0xdedede,
          roughness: 0.8,
          side: THREE.DoubleSide,
        })
        const ring = new THREE.Mesh(ringGeometry, ringMaterial)
        ring.rotation.x = -Math.PI / 2
        ring.position.y = groundY + 0.2
        group.add(ring)
        this.track(ringGeometry, ringMaterial)
      }

      // 附属建筑：控制室 + 小型设备棚，落在坪外围
      const controlRoomGeometry = new THREE.BoxGeometry(8, 6, 6)
      const controlRoomMaterial = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.7 })
      const controlRoom = new THREE.Mesh(controlRoomGeometry, controlRoomMaterial)
      controlRoom.position.set(60, groundY + 3, 20)
      group.add(controlRoom)
      this.track(controlRoomGeometry, controlRoomMaterial)

      const equipmentShedGeometry = new THREE.BoxGeometry(5, 4, 4)
      const equipmentShedMaterial = new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 0.7 })
      const equipmentShed = new THREE.Mesh(equipmentShedGeometry, equipmentShedMaterial)
      equipmentShed.position.set(-55, groundY + 2, -25)
      group.add(equipmentShed)
      this.track(equipmentShedGeometry, equipmentShedMaterial)
    } else {
      // 甲板顶面**必须**钉死在触地平面 groundY——这是箭体与甲板的真实接触面，
      // 不能像早前实现那样另起一个 +4（复核实测：甲板顶面在 +4、箭体脚底在
      // 0，箭体落下来整个发动机段陷进甲板 4 m）。甲板本体因此改为向下
      // 延伸（顶面 groundY，底面 groundY − DRONE_SHIP_FREEBOARD_M），船体
      // 吃水接着往下排，见下方 hull。
      const deckTopY = groundY
      const deckThicknessM = DRONE_SHIP_FREEBOARD_M
      const deckBottomY = deckTopY - deckThicknessM

      // 真实 ASDS 甲板约 91×52 m，现有 90×50 已经贴近，不改。
      const deckGeometry = new THREE.BoxGeometry(90, deckThicknessM, 50)
      const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.85 })
      const deck = new THREE.Mesh(deckGeometry, deckMaterial)
      deck.name = 'drone-ship-deck'
      deck.position.y = deckTopY - deckThicknessM / 2
      group.add(deck)
      this.track(deckGeometry, deckMaterial)

      this.buildSeaPatch(targetElevationM)

      // 舷侧吃水：船体从甲板底面（deckBottomY，不再是 groundY——甲板本身现在
      // 就占了 groundY 以下一段厚度）继续向下延伸一截，避免看起来像贴在水面
      // 上的一张纸片。真实驳船大半船体在水下，这里只示意一小段露出的舷侧
      // （6 m），不追求精确排水量几何。
      const hullDraftM = 6
      const hullGeometry = new THREE.BoxGeometry(92, hullDraftM, 52)
      const hullMaterial = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.8, metalness: 0.1 })
      const hull = new THREE.Mesh(hullGeometry, hullMaterial)
      hull.name = 'drone-ship-hull-draft'
      hull.position.y = deckBottomY - hullDraftM / 2
      group.add(hull)
      this.track(hullGeometry, hullMaterial)

      // 着陆标线：中心圆环 + 十字标记，真实 ASDS 甲板正是白色圆环 + 中心标记
      const markingY = deckTopY + 0.03 // 略高于甲板面，避免 z-fighting
      const markingMaterial = new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.7 })
      const markingRingGeometry = new THREE.RingGeometry(17, 18.5, 48)
      const markingRing = new THREE.Mesh(markingRingGeometry, markingMaterial)
      markingRing.rotation.x = -Math.PI / 2
      markingRing.position.y = markingY
      group.add(markingRing)
      this.track(markingRingGeometry, markingMaterial)

      const crossBarLength = 8
      const crossBarWidth = 0.8
      const crossGeometryA = new THREE.BoxGeometry(crossBarLength, 0.05, crossBarWidth)
      const crossA = new THREE.Mesh(crossGeometryA, markingMaterial)
      crossA.position.y = markingY
      group.add(crossA)
      this.track(crossGeometryA, markingMaterial)

      const crossGeometryB = new THREE.BoxGeometry(crossBarWidth, 0.05, crossBarLength)
      const crossB = new THREE.Mesh(crossGeometryB, markingMaterial)
      crossB.position.y = markingY
      group.add(crossB)
      this.track(crossGeometryB, markingMaterial)

      // 甲板边缘黄黑警戒条纹：沿四条边分段铺设，颜色交替
      this.buildDeckHazardStripes(group, deckTopY)

      // 艏艉推进器舱：真实 ASDS 靠艏艉两组方位推进器（azimuth thruster）自主
      // 保持船位，示意为半沉在船体两端的圆柱舱——锚在新的船体（hull）顶面
      // 往下一点，而不是甲板，方位推进器本来就装在船体上，不在甲板上。
      const thrusterGeometry = new THREE.CylinderGeometry(2, 2, 3, 12)
      const thrusterMaterial = new THREE.MeshStandardMaterial({ color: 0x2f2f2f, metalness: 0.3, roughness: 0.6 })
      for (const dxM of [42, -42]) {
        const thruster = new THREE.Mesh(thrusterGeometry, thrusterMaterial)
        thruster.name = 'drone-ship-thruster'
        thruster.position.set(dxM, deckBottomY - 1, 0)
        group.add(thruster)
      }
      this.track(thrusterGeometry, thrusterMaterial)

      // 集装箱 / 设备箱：散落在着陆标线外围，不挡在中心标线上
      const containerMaterial = new THREE.MeshStandardMaterial({ color: 0xb5541f, roughness: 0.75 })
      const containerLayout: Array<[number, number, number, number, number]> = [
        [-32, -18, 6, 2.5, 2.5],
        [-32, -12, 6, 2.5, 2.5],
        [28, 16, 5, 2.2, 8],
        [-28, 18, 4, 2, 4],
      ]
      for (const [dxM, dzM, sizeX, sizeY, sizeZ] of containerLayout) {
        const containerGeometry = new THREE.BoxGeometry(sizeX, sizeY, sizeZ)
        const container = new THREE.Mesh(containerGeometry, containerMaterial)
        container.position.set(dxM, deckTopY + sizeY / 2, dzM)
        group.add(container)
        this.track(containerGeometry, containerMaterial)
      }

      // 甲板室（原有的控制/设备房）：甲板顶面下移 4 m 后，房子的落地高度
      // 跟着从 groundY+10 降到 groundY+6，房高本身不变（12 m）。
      const houseGeometry = new THREE.BoxGeometry(10, 12, 14)
      const houseMaterial = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 })
      const house = new THREE.Mesh(houseGeometry, houseMaterial)
      house.position.set(-30, deckTopY + 6, 15)
      group.add(house)
      this.track(houseGeometry, houseMaterial)
    }

    this.object.add(group)
  }

  /**
   * 甲板边缘黄黑警戒条纹：真实 ASDS/直升机甲板边缘常见的施工安全标线。
   * 沿四条边分段铺设短条（每段 9 m），颜色按段序交替，而不是画一整条纯色
   * 长条——那样看不出"条纹"，只是换了个边框颜色。
   */
  private buildDeckHazardStripes(group: THREE.Group, deckTopY: number): void {
    const halfLengthM = 45
    const halfWidthM = 25
    // 条纹本身有 0.05 m 的竖向厚度（下方 addSegment 的 BoxGeometry），中心
    // 抬高到 deckTopY + 0.03 才能让底面（-0.025）仍留在甲板面以上，不然会
    // 有 5 mm 探进甲板以下，踩了"不许低于地面"的检验（见 markingY 同一处理）。
    const stripeY = deckTopY + 0.03
    const stripeThicknessM = 1.5
    const segmentLengthM = 9
    const colors = [0xf2c14e, 0x1a1a1a]

    const addSegment = (centerX: number, centerZ: number, length: number, rotationY: number, colorIndex: number): void => {
      const geometry = new THREE.BoxGeometry(length, 0.05, stripeThicknessM)
      const material = new THREE.MeshStandardMaterial({ color: colors[colorIndex % 2], roughness: 0.8 })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.rotation.y = rotationY
      mesh.position.set(centerX, stripeY, centerZ)
      group.add(mesh)
      this.track(geometry, material)
    }

    // 沿 X 的两条长边（南北两侧）
    for (const edgeZ of [-halfWidthM + stripeThicknessM / 2, halfWidthM - stripeThicknessM / 2]) {
      let x = -halfLengthM
      let index = 0
      while (x < halfLengthM - 1e-6) {
        const length = Math.min(segmentLengthM, halfLengthM - x)
        addSegment(x + length / 2, edgeZ, length, 0, index)
        x += length
        index += 1
      }
    }

    // 沿 Z 的两条短边（艏艉两端）
    for (const edgeX of [-halfLengthM + stripeThicknessM / 2, halfLengthM - stripeThicknessM / 2]) {
      let z = -halfWidthM
      let index = 0
      while (z < halfWidthM - 1e-6) {
        const length = Math.min(segmentLengthM, halfWidthM - z)
        addSegment(edgeX, z + length / 2, length, Math.PI / 2, index)
        z += length
        index += 1
      }
    }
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
    const geometry = buildLandPatchGeometry(new THREE.Vector3(0, 0, 0), -targetElevationM, 0)
    const material = new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.05 })

    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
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
  return preciseGeodeticOffsetEnu(targetSite(config), SITES.launchPad, EARTH.equatorialRadius, EARTH.polarRadius)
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
 * 供 PAD 相机机位与发射台支座（buildLaunchMount）使用——PAD 机位需要在发射台
 * 与着陆区两个候选点间按距火箭远近切换（见 cameras.ts selectPadSite），这里只
 * 负责给出前者的真实坐标，后者（着陆区）就是 ENU 原点，调用方直接用
 * `Vector3(0, 0, 0)` 即可，不需要另开函数。
 */
export function launchPadWorldPosition(recoveryMode: RecoveryMode, droneShipSite: GeodeticSite | null = null): THREE.Vector3 {
  const config: WorldSceneryConfig = { recoveryMode, droneShipSite }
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
 * @param center   色块圆心的场景水平坐标（x/z），到 ENU 原点可以任意远（ASDS
 *   下发射场色块的圆心离原点 ~580 km）。
 * @param centerY  圆心的**精确**世界 Y——必须来自 ECEF 精确解（如
 *   `launchPadWorldPosition(...).y` 或着陆区/驳船的 `-targetElevationM`），
 *   不能用 `groundEnuZ(到原点距离, …)` 反推，理由见 `groundEnuZ` 的函数注释
 *   与本次交付报告（缺陷 5：ASDS 下发射台圆盘被这条路径的 34.6 m 误差整个
 *   埋进地里）。
 * @param siteElevationM 圆心处的名义海拔，用于 `simGroundElevation` 的岸线
 *   海拔渐变（圆心→ENU 原点方向上，从 `siteElevationM` 线性过渡到 0）。
 */
function buildLandPatchGeometry(
  center: THREE.Vector3,
  centerY: number,
  siteElevationM: number,
): THREE.BufferGeometry {
  const positions: number[] = []
  const indices: number[] = []

  const launchDistanceM = Math.hypot(center.x, center.z)

  const pushVertex = (worldX: number, worldZ: number): void => {
    // distanceM：到 ENU 原点的距离，只用于 simGroundElevation 的线性海拔
    // 渐变——线性插值不会被距离放大误差，在 ASDS 尺度上依然准确。
    const distanceM = Math.hypot(worldX, worldZ)
    const elevation = simGroundElevation(distanceM, launchDistanceM, siteElevationM)
    // localDistanceM：到色块圆心（不是到 ENU 原点）的距离，色块半径
    // LAND_PATCH_RADIUS=30 km 封顶，这才是 groundEnuZ 的 d²/(2R) 近似真正
    // 成立的尺度。圆心本身（localDistanceM=0）精确落在 centerY；siteElevationM
    // 在这里传两次（等价于只取曲率项），因为圆心本身的海拔差异已经通过
    // centerY 精确给出，不需要 groundEnuZ 再算一遍。
    // localDistanceM：到色块圆心（不是到 ENU 原点）的距离，色块半径
    // LAND_PATCH_RADIUS=30 km 封顶，这才是 groundEnuZ 的 d²/(2R) 近似真正
    // 成立的尺度。圆心本身（localDistanceM=0）精确落在 centerY；siteElevationM
    // 在这里传两次（等价于只取曲率项），因为圆心本身的海拔差异已经通过
    // centerY 精确给出，不需要 groundEnuZ 再算一遍。
    const localDistanceM = Math.hypot(worldX - center.x, worldZ - center.z)
    const y = centerY + groundEnuZ(localDistanceM, elevation, siteElevationM)
    positions.push(worldX, y, worldZ)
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
 * 地球材质用贴图的分辨率。
 *
 * 128×64 实测不够：箭体飞到 130 km 时地球已占满半个视口，一个纹素横跨几百
 * 公里，海陆交界被放大成肉眼可见的锯齿直线段。512×256 后单个纹素约 78 km，
 * 在本项目的最远观察距离下落到像素级以下。构造是一次性的（约 13 万像素 ×
 * 4 倍频噪声，实测个位数毫秒），不进渲染循环，不值得为此牺牲观感。
 */
const EARTH_TEXTURE_WIDTH = 512
const EARTH_TEXTURE_HEIGHT = 256

/** 海陆交界的过渡带宽度，以噪声值为单位（噪声值域 [0,1]，见 landContrast 的实测分布）。 */
const LAND_SHORE_BLEND = 0.06

/**
 * 生成地球的海陆分布贴图（颜色 + 粗糙度）。按纹理 UV（u~经度、v~纬度）采样低频
 * fbm 噪声，超过阈值判为陆地；阈值以下按噪声值在浅海/深海间过渡。粗糙度海面低
 * （更亮、更有光泽）、陆地高（哑光），是"roughness 分层"的来源。
 *
 * 不依赖任何外部图片资源——纯 CPU 生成的 DataTexture，离线可用、无版权问题。
 */
export function buildEarthSurfaceTextures(): {
  colorMap: THREE.DataTexture
  roughnessMap: THREE.DataTexture
} {
  const width = EARTH_TEXTURE_WIDTH
  const height = EARTH_TEXTURE_HEIGHT
  const colorData = new Uint8Array(width * height * 4)
  const roughnessData = new Uint8Array(width * height * 4)
  // 复用同一个对象接收 getRGB 的输出，避免每像素分配（128×64 = 8192 次）
  const srgbComponents = { r: 0, g: 0, b: 0 }

  const landThreshold = 0.6
  const noiseFrequency = 2.2 // 低频：整张贴图上只呈现几处大陆块，不是碎花噪点

  for (let row = 0; row < height; row++) {
    const v = row / (height - 1)
    for (let col = 0; col < width; col++) {
      const u = col / (width - 1)
      const n = fbmNoise2D(u * noiseFrequency, v * noiseFrequency, 4)

      // 海陆不做硬阈值切分：`n > landThreshold` 这样的二值判据会让交界严格
      // 落在纹素边界上，球放大后就是一条条锯齿直线段（实机在 130 km 高度
      // 清晰可见）。改成在阈值两侧留一段过渡带，交界处自然过渡成浅海。
      const landness = smoothstep(
        Math.min(1, Math.max(0, (n - landThreshold + LAND_SHORE_BLEND / 2) / LAND_SHORE_BLEND)),
      )
      const oceanDepth = Math.min(1, Math.max(0, (landThreshold - n) / landThreshold))
      const seaColor = EARTH_OCEAN_SHALLOW_COLOR.clone().lerp(EARTH_OCEAN_DEEP_COLOR, oceanDepth)
      const landElevation = Math.min(1, Math.max(0, (n - landThreshold) / (1 - landThreshold)))
      const landColor = EARTH_LAND_LOW_COLOR.clone().lerp(EARTH_LAND_HIGH_COLOR, landElevation)

      const color = seaColor.lerp(landColor, landness)
      // 海面镜面感强（低粗糙度）、陆地暗哑，按同一个 landness 连续过渡，
      // 免得粗糙度在交界处跳变、又造出一圈新的硬边。
      const roughness = (0.15 + 0.1 * oceanDepth) * (1 - landness) + 0.95 * landness

      const idx = (row * width + col) * 4
      // 必须显式取 sRGB 分量再写字节，不能直接用 color.r/g/b。
      //
      // three r152 起 ColorManagement 默认开启，`new THREE.Color(0x0a2f4a)` 把
      // 十六进制按 sRGB 解释并**转成线性**存进 .r/.g/.b。直接 `color.r * 255`
      // 写出的是线性值的字节；而下面又把这张贴图标成 SRGBColorSpace，采样时
      // GPU 会再线性化一遍——同一段数据被线性化两次。深海色 0x0a2f4a 的 sRGB
      // 字节本应是 (10,47,74)，双重线性化后写成 (1,7,18)，采样得到的 albedo
      // 比正确值暗约 11 倍，整个地球直接黑掉（实机采样 #000105）。
      color.getRGB(srgbComponents, THREE.SRGBColorSpace)
      colorData[idx] = Math.round(srgbComponents.r * 255)
      colorData[idx + 1] = Math.round(srgbComponents.g * 255)
      colorData[idx + 2] = Math.round(srgbComponents.b * 255)
      colorData[idx + 3] = 255

      const roughnessByte = Math.round(roughness * 255)
      roughnessData[idx] = roughnessByte
      roughnessData[idx + 1] = roughnessByte
      roughnessData[idx + 2] = roughnessByte
      roughnessData[idx + 3] = 255
    }
  }

  const colorMap = new THREE.DataTexture(colorData, width, height, THREE.RGBAFormat)
  colorMap.colorSpace = THREE.SRGBColorSpace
  colorMap.wrapS = THREE.RepeatWrapping
  colorMap.wrapT = THREE.ClampToEdgeWrapping
  colorMap.needsUpdate = true

  const roughnessMap = new THREE.DataTexture(roughnessData, width, height, THREE.RGBAFormat)
  roughnessMap.wrapS = THREE.RepeatWrapping
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping
  roughnessMap.needsUpdate = true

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
 * 噪声函数：与 hashNoise2D/valueNoise2D 的公式手工保持一致（GLSL 不能 import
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
uniform float uCoastBoundaryM;
uniform float uCoastNoiseFrequency;
uniform float uCoastNoiseAmplitudeM;
uniform float uFineFrequency;
uniform float uMidFrequency;
uniform float uCoarseFrequency;
uniform vec3 uShallowSeaColor;
uniform vec3 uOceanDeepColor;
uniform vec3 uVegetationColor;
uniform vec3 uWetlandColor;
uniform vec3 uSandColor;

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
  float eastOffsetM = offset.x;

  float coastNoise = landFbm(offset * uCoastNoiseFrequency);
  float coastBoundaryM = uCoastBoundaryM + (coastNoise - 0.5) * 2.0 * uCoastNoiseAmplitudeM;

  vec3 color;
  if (eastOffsetM > coastBoundaryM) {
    float oceanDepthT = clamp((eastOffsetM - coastBoundaryM) / 6000.0, 0.0, 1.0);
    color = mix(uShallowSeaColor, uOceanDeepColor, oceanDepthT);
  } else {
    // 内陆的**色相**必须由地貌尺度的噪声驱动（几十米到几百米），不能只用
    // 岸线那一档低频——低频噪声在跟随相机看到的几百米范围内几乎是常数，
    // 混出来整片都是同一个色，正是「一大片纯绿」这个问题本身。
    float inlandNoise = landFbm(worldXZ * uMidFrequency) * 0.7
                      + landFbm(worldXZ * uFineFrequency) * 0.3;
    float coastalness = clamp((eastOffsetM - coastBoundaryM + 4000.0) / 4000.0, 0.0, 1.0);
    color = mix(uVegetationColor, uWetlandColor, landContrast(inlandNoise));
    // 沙地/裸土斑块由独立的公里级噪声决定，不是只有靠近海岸才有——偏移
    // 常数让它与 inlandNoise 取到噪声场的不同区域，避免两者同相位联动。
    float sandPatch = landContrast(landFbm(worldXZ * uCoarseFrequency + 17.0));
    color = mix(color, uSandColor, max(coastalness * 0.7, sandPatch * 0.45));
  }

  // 三个尺度的明暗扰动。系数看着偏大是因为 landContrast 之前的原始 fbm
  // 只有 ±0.215 的有效摆幅（见 landContrast 注释），乘完才落到 ±15% 左右。
  float fineDetail = landContrast(landFbm(worldXZ * uFineFrequency)) - 0.5;
  float midDetail = landContrast(landFbm(worldXZ * uMidFrequency)) - 0.5;
  float coarseDetail = landContrast(landFbm(worldXZ * uCoarseFrequency)) - 0.5;
  float detail = fineDetail * 0.10 + midDetail * 0.14 + coarseDetail * 0.16;
  color *= (1.0 + detail);

  float edgeFade = clamp(length(offset) / uLandPatchRadius, 0.0, 1.0);
  if (edgeFade > 0.6) {
    float fadeT = clamp((edgeFade - 0.6) / 0.4, 0.0, 1.0);
    color = mix(color, uOceanDeepColor, fadeT);
  }

  return color;
}
`

/**
 * 把上面两段 GLSL 注入 MeshStandardMaterial 的内置着色器模板，替换掉
 * `diffuseColor`，其余 PBR 光照（roughness/normal/direct+indirect lighting）
 * 仍走 three 内置管线不受影响。
 *
 * 导出仅为让单测能独立验证「真的执行了注入」而不是重新实现一遍字符串替换
 * （与 sky.ts 导出 SKY_FRAGMENT_SHADER 供守卫测试同一个目的）。
 */
export function injectLandPatchShaderCode(shader: { vertexShader: string; fragmentShader: string }): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `varying vec3 vLandWorldPosition;\n#include <common>`)
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\nvLandWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
    )

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `varying vec3 vLandWorldPosition;\n${LAND_PATCH_NOISE_GLSL}\n${LAND_PATCH_COLOR_GLSL}\n#include <common>`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>\ndiffuseColor.rgb = landPatchSurfaceColor(vLandWorldPosition.xz);`,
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

vec3 seaPatchSurfaceColor(vec2 worldXZ) {
  float swell = landContrast(landFbm(worldXZ * uSeaSwellFrequency));
  float landContrastRipple = landContrast(landFbm(worldXZ * uSeaRippleFrequency));
  vec3 color = mix(uSeaDeepColor, uSeaShallowColor, swell);

  // 涟漪只调明暗（±12%），不改变色相——真实水面近距离看是同一片水在闪，
  // 不是深浅两种颜色的马赛克。
  color *= 1.0 + (landContrastRipple - 0.5) * 0.24;

  float edgeFade = clamp(length(worldXZ) / uSeaPatchRadius, 0.0, 1.0);
  if (edgeFade > 0.6) {
    float fadeT = clamp((edgeFade - 0.6) / 0.4, 0.0, 1.0);
    color = mix(color, uSeaDeepColor, fadeT);
  }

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
    .replace('#include <common>', `varying vec3 vSeaWorldPosition;\n#include <common>`)
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\nvSeaWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
    )

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `varying vec3 vSeaWorldPosition;\n${LAND_PATCH_NOISE_GLSL}\nfloat landContrast(float noise) { return smoothstep(0.285, 0.715, noise); }\n${SEA_PATCH_COLOR_GLSL}\n#include <common>`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>\ndiffuseColor.rgb = seaPatchSurfaceColor(vSeaWorldPosition.xz);`,
    )
}

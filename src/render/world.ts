/**
 * 地球曲面 / 海面 / 发射场 / 着陆区 LZ-1 / 无人驳船。
 *
 * docs/04 第 6.2 节。场景以当前回收任务的目标着陆点为 ENU 原点
 * （types.ts：DerivedState.enuPosition 相对目标着陆点），因此世界背景元素
 * 均以该原点为基准布置。
 */

import * as THREE from 'three'
import type { RecoveryMode } from '@/types'
import { EARTH, SITES } from '@/core/constants'
import { approxGeodeticOffsetEnu, enuToThreeVector3 } from './adapters'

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

export class WorldScenery {
  readonly object = new THREE.Group()

  private readonly disposables: Array<{
    geometry: THREE.BufferGeometry
    material: THREE.Material
    textures?: THREE.Texture[]
  }> = []

  constructor(recoveryMode: RecoveryMode) {
    this.buildEarth()
    this.buildLandPatch(recoveryMode)
    this.buildLaunchPad(recoveryMode)
    this.buildTargetSite(recoveryMode)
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
  private buildLandPatch(recoveryMode: RecoveryMode): void {
    const offset = launchPadOffset(recoveryMode)
    const targetElevationM = targetSiteElevation(recoveryMode)
    const geometry = buildLandPatchGeometry(offset, SITES.launchPad.elevation, targetElevationM)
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
   */
  private buildLaunchPad(recoveryMode: RecoveryMode): void {
    const offset = launchPadOffset(recoveryMode)
    const targetElevationM = targetSiteElevation(recoveryMode)
    const siteElevationM = SITES.launchPad.elevation

    const group = new THREE.Group()
    group.name = 'launch-pad-complex'

    const groundYAtLocal = (dxM: number, dzM: number): number =>
      groundEnuZ(Math.hypot(offset.x + dxM, offset.z + dzM), siteElevationM, targetElevationM)

    const addBox = (
      dxM: number,
      dzM: number,
      sizeX: number,
      sizeY: number,
      sizeZ: number,
      color: number,
      rotationY = 0,
    ): void => {
      const geometry = new THREE.BoxGeometry(sizeX, sizeY, sizeZ)
      const material = new THREE.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.75 })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.rotation.y = rotationY
      mesh.position.set(offset.x + dxM, groundYAtLocal(dxM, dzM) + sizeY / 2, offset.z + dzM)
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
    pad.rotation.x = -Math.PI / 2
    pad.position.set(offset.x, groundYAtLocal(0, 0) + 0.3, offset.z)
    group.add(pad)
    this.track(padGeometry, padMaterial)

    // 火焰导流道：扁平深色带示意（见函数注释，不建模为凹槽）
    addBox(0, 0, 70, 0.3, 12, 0x1a1a1a)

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

    this.object.add(group)
  }

  private buildTargetSite(recoveryMode: RecoveryMode): void {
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
    const targetElevationM = targetSiteElevation(recoveryMode)
    const groundY = -targetElevationM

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
      const deckGeometry = new THREE.BoxGeometry(90, 4, 50)
      const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.85 })
      const deck = new THREE.Mesh(deckGeometry, deckMaterial)
      deck.position.y = groundY + 2
      group.add(deck)
      this.track(deckGeometry, deckMaterial)

      const houseGeometry = new THREE.BoxGeometry(10, 12, 14)
      const houseMaterial = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 })
      const house = new THREE.Mesh(houseGeometry, houseMaterial)
      house.position.set(-30, groundY + 10, 15)
      group.add(house)
      this.track(houseGeometry, houseMaterial)
    }

    this.object.add(group)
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
 */
export function groundEnuZ(distanceM: number, siteElevationM: number, targetElevationM: number): number {
  return siteElevationM - targetElevationM - (distanceM * distanceM) / (2 * EARTH.equatorialRadius)
}

/** 回收目标点（ENU 原点所在地）的海拔 (m)。 */
function targetSiteElevation(recoveryMode: RecoveryMode): number {
  return recoveryMode === 'RTLS' ? SITES.landingZone.elevation : SITES.droneShip.elevation
}

/**
 * 发射场相对当前回收目标点（ENU 原点）的水平场景坐标偏移（x/z 分量，y 分量
 * 由调用方按 groundEnuZ 另行计算，这里恒为 0）。
 * 采用等距圆柱近似（见 adapters.ts），仅供背景布景使用。
 */
function launchPadOffset(recoveryMode: RecoveryMode): THREE.Vector3 {
  const targetSite = recoveryMode === 'RTLS' ? SITES.landingZone : SITES.droneShip
  const { east, north } = approxGeodeticOffsetEnu(
    targetSite,
    SITES.launchPad,
    EARTH.equatorialRadius,
    EARTH.polarRadius,
  )
  return enuToThreeVector3({ x: east, y: north, z: 0 })
}

/**
 * 发射台在场景坐标系里的世界位置（含 y，已按 groundEnuZ 下沉，与 buildLaunchPad
 * 画出来的台面同一个基准）。供 PAD 相机机位使用——PAD 机位需要在发射台与
 * 着陆区两个候选点间按距火箭远近切换（见 cameras.ts selectPadSite），这里只
 * 负责给出前者的真实坐标，后者（着陆区）就是 ENU 原点，调用方直接用
 * `Vector3(0, 0, 0)` 即可，不需要另开函数。
 */
export function launchPadWorldPosition(recoveryMode: RecoveryMode): THREE.Vector3 {
  const offset = launchPadOffset(recoveryMode)
  const targetElevationM = targetSiteElevation(recoveryMode)
  const distanceM = Math.hypot(offset.x, offset.z)
  const groundY = groundEnuZ(distanceM, SITES.launchPad.elevation, targetElevationM)
  return new THREE.Vector3(offset.x, groundY, offset.z)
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

function buildLandPatchGeometry(
  center: THREE.Vector3,
  siteElevationM: number,
  targetElevationM: number,
): THREE.BufferGeometry {
  const positions: number[] = []
  const indices: number[] = []

  const launchDistanceM = Math.hypot(center.x, center.z)

  const pushVertex = (worldX: number, worldZ: number): void => {
    const distanceM = Math.hypot(worldX, worldZ)
    const elevation = simGroundElevation(distanceM, launchDistanceM, siteElevationM)
    positions.push(worldX, groundEnuZ(distanceM, elevation, targetElevationM), worldZ)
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

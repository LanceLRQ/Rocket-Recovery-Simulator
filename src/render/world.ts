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

export class WorldScenery {
  readonly object = new THREE.Group()

  private readonly disposables: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }> = []

  constructor(recoveryMode: RecoveryMode) {
    this.buildEarth()
    this.buildLandPatch(recoveryMode)
    this.buildLaunchPad(recoveryMode)
    this.buildTargetSite(recoveryMode)
  }

  private track(geometry: THREE.BufferGeometry, material: THREE.Material): void {
    this.disposables.push({ geometry, material })
  }

  private buildEarth(): void {
    const geometry = new THREE.SphereGeometry(EARTH.equatorialRadius, 96, 96)
    const material = new THREE.MeshStandardMaterial({ color: 0x0b3d5c, metalness: 0.1, roughness: 0.85 })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(0, -EARTH.equatorialRadius, 0)
    this.object.add(mesh)
    this.track(geometry, material)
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
   */
  private buildLandPatch(recoveryMode: RecoveryMode): void {
    const offset = launchPadOffset(recoveryMode)
    const targetElevationM = targetSiteElevation(recoveryMode)
    const geometry = buildLandPatchGeometry(offset, SITES.launchPad.elevation, targetElevationM)
    const material = new THREE.MeshStandardMaterial({ color: 0x2c6b3a, roughness: 0.95 })
    const mesh = new THREE.Mesh(geometry, material)
    this.object.add(mesh)
    this.track(geometry, material)
  }

  private buildLaunchPad(recoveryMode: RecoveryMode): void {
    const offset = launchPadOffset(recoveryMode)
    const targetElevationM = targetSiteElevation(recoveryMode)
    const distanceM = Math.hypot(offset.x, offset.z)
    // 塔与台同处一地，必须共用同一个下沉量——分别算会导致两者脱节悬空
    const groundY = groundEnuZ(distanceM, SITES.launchPad.elevation, targetElevationM)

    const towerGeometry = new THREE.BoxGeometry(6, 90, 6)
    const towerMaterial = new THREE.MeshStandardMaterial({ color: 0x555555, metalness: 0.3, roughness: 0.6 })
    const tower = new THREE.Mesh(towerGeometry, towerMaterial)
    tower.position.set(offset.x + 15, groundY + 45, offset.z)
    this.object.add(tower)
    this.track(towerGeometry, towerMaterial)

    const padGeometry = new THREE.CircleGeometry(40, 32)
    const padMaterial = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.9 })
    const pad = new THREE.Mesh(padGeometry, padMaterial)
    pad.rotation.x = -Math.PI / 2
    pad.position.set(offset.x, groundY + 0.3, offset.z)
    this.object.add(pad)
    this.track(padGeometry, padMaterial)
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

    if (recoveryMode === 'RTLS') {
      const padGeometry = new THREE.CircleGeometry(45, 32)
      const padMaterial = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.9 })
      const pad = new THREE.Mesh(padGeometry, padMaterial)
      pad.rotation.x = -Math.PI / 2
      pad.position.y = groundY + 0.15
      this.object.add(pad)
      this.track(padGeometry, padMaterial)
    } else {
      const deckGeometry = new THREE.BoxGeometry(90, 4, 50)
      const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.85 })
      const deck = new THREE.Mesh(deckGeometry, deckMaterial)
      deck.position.y = groundY + 2
      this.object.add(deck)
      this.track(deckGeometry, deckMaterial)

      const houseGeometry = new THREE.BoxGeometry(10, 12, 14)
      const houseMaterial = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 })
      const house = new THREE.Mesh(houseGeometry, houseMaterial)
      house.position.set(-30, groundY + 10, 15)
      this.object.add(house)
      this.track(houseGeometry, houseMaterial)
    }
  }

  dispose(): void {
    for (const { geometry, material } of this.disposables) {
      geometry.dispose()
      material.dispose()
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
  const { east, north } = approxGeodeticOffsetEnu(targetSite, SITES.launchPad, EARTH.equatorialRadius)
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

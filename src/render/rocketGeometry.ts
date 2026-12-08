/**
 * 箭体零件几何（docs/12 §4 S3a）。纯函数，只产出 BufferGeometry，不碰材质与场景树，
 * 便于单测直接量包围盒与顶点。
 *
 * 尺寸里标 [docs/01] 的取自参数文档；其余是渲染层视觉比例（参照猎鹰 9 号 Block 5
 * 公开外形的量级），不作为物理事实使用。
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { TOWER } from '@/core/constants'
import { mergeAll } from './structureGeometry'

/** 两侧捕获凸耳共用一张网格。局部 y=0 为平底承力面，由调用方放到销高。 */
export function catchHardpointGeometry(baseRadius: number, topRadius: number, height: number): THREE.BufferGeometry {
  const inner = TOWER.armClosedGap / 2
  const outer = inner + TOWER.catchRailWidth
  const extrude = (outline: [number, number][], depth: number) => {
    const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)))
    return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2)
  }

  // 斜撑从凸耳背部上收至翼根下方，按上下端的箭体半径收形，内缘嵌入蒙皮。
  const gusset = extrude([
    [baseRadius - 0.18, 0.06],
    [baseRadius + 0.28, 0.06],
    [topRadius + 0.16, height],
    [topRadius - 0.18, height],
  ], 1.35)
  // 外端倒角，底部台阶形成与导轨等宽的平面接触垫。
  const lugTop = Math.min(0.54, height)
  const lug = extrude([
    [baseRadius - 0.14, 0.16],
    [inner, 0.16],
    [inner, 0],
    [outer, 0],
    [outer, lugTop - 0.16],
    [outer - 0.16, lugTop],
    [baseRadius - 0.14, lugTop],
  ], 1)
  return mergeAll([gusset, lug, gusset.clone().rotateY(Math.PI), lug.clone().rotateY(Math.PI)])
}

// ============================================================
// 回转体
// ============================================================

/**
 * 把一条外轮廓（半径, y）加上壁厚做成封闭薄壳。
 *
 * `LatheGeometry` 按轮廓切向 (dx, dy) 取侧面法线 (dy, −dx)，面片绕序也随点序走：
 * **点序决定哪一面朝外**。所以外表面必须自下而上（dy>0 → 法线朝外），内表面
 * 自上而下（法线朝轴线、即朝空腔），最后回到外表面底点，把底端那一圈唇缘
 * （法线朝下）补上。这样单面材质从里外两侧都看得到实体壁面，喷管口不会像纸
 * 一样透明。
 *
 * @param outerBottomToTop 外轮廓，必须按 y 自下而上给出
 */
function latheShell(outerBottomToTop: readonly THREE.Vector2[], wallThickness: number, radialSegments: number): THREE.BufferGeometry {
  const innerTopToBottom = outerBottomToTop
    .map((p) => new THREE.Vector2(Math.max(0.001, p.x - wallThickness), p.y))
    .reverse()
  return new THREE.LatheGeometry([...outerBottomToTop, ...innerTopToBottom, outerBottomToTop[0]!], radialSegments)
}

export interface BellNozzleOptions {
  /** 喷管总高 (m)，几何占 y ∈ [-height, 0] */
  height: number
  throatRadius: number
  exitRadius: number
  /** 上段再生冷却区占总高的比例（材质分区） */
  regenFraction?: number
  wallThickness?: number
  radialSegments?: number
}

function bellRadius(throat: number, exit: number, s: number): number {
  return THREE.MathUtils.lerp(throat, exit, 1 - (1 - s) ** 2.2)
}

/**
 * 钟形喷管：喉部之后先快速扩张、再趋于平直（Rao 型线的定性形状），用
 * `r = rt + (re − rt)·(1 − (1 − s)^k)` 近似，s 自喉部 0 到出口 1。
 *
 * 结果带两个材质组：组 0 = 上段再生冷却区（暗铜色管束），组 1 = 下段辐射冷却
 * 延伸段（热色调金属）。两段各自是封闭薄壳，接缝处半径连续。
 */
export function bellNozzleGeometry(options: BellNozzleOptions): THREE.BufferGeometry {
  const { height, throatRadius, exitRadius } = options
  const regenFraction = options.regenFraction ?? 0.45
  const wall = options.wallThickness ?? 0.02
  const segments = options.radialSegments ?? 32
  // s 从段的下端（大）走到上端（小），即 y 自下而上——latheShell 的点序要求。
  const profile = (sTop: number, sBottom: number, steps: number): THREE.Vector2[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const s = sBottom + ((sTop - sBottom) * i) / steps
      return new THREE.Vector2(bellRadius(throatRadius, exitRadius, s), -s * height)
    })

  const regen = latheShell(profile(0, regenFraction, 10), wall, segments)
  const extension = latheShell(profile(regenFraction, 1, 14), wall, segments)
  const merged = mergeGeometries([regen, extension], true)
  regen.dispose()
  extension.dispose()
  if (!merged) throw new Error('bellNozzleGeometry: mergeGeometries 失败')
  return merged
}

type DetailedNozzleOptions = Pick<BellNozzleOptions, 'height' | 'throatRadius' | 'exitRadius' | 'radialSegments'>

/** 单材质钟罩。环箍直接写入外轮廓，壁面与出口内壁使用同一张轴向 UV 贴图。 */
export function detailedNozzleGeometry(
  { height, throatRadius, exitRadius, radialSegments = 32 }: DetailedNozzleOptions,
  variant: 'merlin' | 'raptor' | 'raptor-vac',
): THREE.BufferGeometry {
  const stations = variant === 'raptor-vac' ? [0.13, 0.32, 0.51, 0.68, 0.82, 0.931, 0.97] : [0.15, 0.41, 0.66, 0.93]
  const bands = stations.map((s, i) => ({ s, half: i === 0 ? 0.029 : 0.012, lift: exitRadius * (i === 0 ? 0.075 : 0.045) }))
  const samples = new Set(Array.from({ length: 15 }, (_, i) => i / 14))
  for (const { s, half } of bands) {
    for (const offset of [-1, -0.58, 0.58, 1]) samples.add(s + offset * half)
  }
  samples.add(0.986)
  const radius = (s: number): number => bellRadius(throatRadius, exitRadius, s)
  const outer = [...samples].sort((a, b) => b - a).map((s) => {
    const band = bands.find(b => Math.abs(b.s - s) <= b.half + 1e-9)
    const raise = band ? band.lift * (1 - THREE.MathUtils.smoothstep(Math.abs(s - band.s) / band.half, 0.58, 1)) : 0
    // 靠近出口处先给环箍留浅槽，外径和最低点仍由喷口边缘决定。
    const setback = exitRadius * 0.027 * THREE.MathUtils.smoothstep(s, 0.72, 0.9) * (1 - THREE.MathUtils.smoothstep(s, 0.98, 1))
    return { point: new THREE.Vector2(Math.min(exitRadius, radius(s) - setback + raise), -s * height), shade: raise > 0 ? 1 : 0.79 }
  })
  const inner = Array.from({ length: 13 }, (_, i) => {
    const s = i / 12
    return { point: new THREE.Vector2(radius(s) - exitRadius * 0.052, -s * height), shade: 0.22 + s * 0.21 }
  })
  const profile = [...outer, ...inner, outer[0]!]
  const bell = new THREE.LatheGeometry(profile.map(({ point }) => point), radialSegments)
  const applyFinish = (geometry: THREE.BufferGeometry, shadeAt: (i: number) => number): void => {
    const p = geometry.getAttribute('position')
    const uv = geometry.getAttribute('uv')
    const colors: number[] = []
    for (let i = 0; i < p.count; i++) {
      uv.setY(i, 1 + p.getY(i) / height)
      const shade = shadeAt(i)
      colors.push(shade, shade, shade)
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  }
  applyFinish(bell, i => profile[i % profile.length]!.shade)
  if (variant !== 'merlin') return bell

  // 排气管末端的钟罩浅凹槽给管壁留位，管口、弯管和喷口都在原有包络内。
  const p = bell.getAttribute('position')
  for (let i = 0; i < p.count; i++) {
    const r = Math.hypot(p.getX(i), p.getZ(i))
    const s = -p.getY(i) / height
    const pocket = exitRadius * 0.1125 * THREE.MathUtils.smoothstep(p.getX(i) / r, 0.955, 1)
      * THREE.MathUtils.smoothstep(s, 0.29, 0.62) * (1 - THREE.MathUtils.smoothstep(s, 0.85, 0.995))
    p.setXYZ(i, p.getX(i) * (1 - pocket / r), p.getY(i), p.getZ(i) * (1 - pocket / r))
  }
  bell.computeVertexNormals()
  const normal = bell.getAttribute('normal')
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  for (let i = 0; i < profile.length; i++) {
    const last = i + radialSegments * profile.length
    a.fromBufferAttribute(normal, i).add(b.fromBufferAttribute(normal, last)).normalize()
    normal.setXYZ(i, a.x, a.y, a.z)
    normal.setXYZ(last, a.x, a.y, a.z)
  }
  const pipeRadius = exitRadius * 0.0725
  const pipeX = exitRadius - pipeRadius - exitRadius * 0.005
  const pipeY = -height * 0.86
  const path = new THREE.CatmullRomCurve3(
    [[0.075, 0.033], [0.44, -0.136], [0.70, -0.282], [0.91, -0.50], [1, -0.75], [1, -0.86]]
      .map(([r, y]) => new THREE.Vector3(THREE.MathUtils.lerp(throatRadius, pipeX, r!), y! * height, 0)),
  )
  const pipe = new THREE.TubeGeometry(path, 20, pipeRadius, 10, false)
  const mouth = annularCollarGeometry(pipeRadius * 0.72, pipeRadius, pipeY - height * 0.014, pipeY + height * 0.04, 10).translate(pipeX, 0, 0)
  applyFinish(pipe, () => 0.94)
  applyFinish(mouth, () => 0.81)
  const merged = mergeGeometries([bell, pipe, mouth])!
  for (const g of [bell, pipe, mouth]) g.dispose()
  return merged
}

/** 带倒角的空心环，法兰、护套与分离环梁共用。 */
export function annularCollarGeometry(inner: number, outer: number, y0: number, y1: number, segments = 24): THREE.BufferGeometry {
  const b = Math.min((outer - inner) * 0.25, (y1 - y0) * 0.2)
  const points = [
    [outer - b, y0], [outer, y0 + b], [outer, y1 - b], [outer - b, y1],
    [inner + b, y1], [inner, y1 - b], [inner, y0 + b], [inner + b, y0], [outer - b, y0],
  ]
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segments)
}

interface AxialFairingOptions {
  angle: number
  y0: number
  y1: number
  width: number
  taperLength: number
  radiusAt: (y: number) => number
  riseAt: (y: number) => number
  /** 局部 +Z 或 −Z 半幅。省略时生成整个罩面。 */
  half?: 1 | -1
}

/** 沿圆柱或鼻锥蒙皮延伸的罩面。两侧及渐缩端埋入蒙皮，避免另建不可见的底面。 */
export function axialFairingGeometry(options: AxialFairingOptions): THREE.BufferGeometry {
  const { angle, y0, y1, width, taperLength, radiusAt, riseAt, half } = options
  const rowCount = 25
  const columns = half ? 5 : 9
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let row = 0; row < rowCount; row++) {
    const t = row / (rowCount - 1)
    const y = THREE.MathUtils.lerp(y0, y1, t)
    const r = radiusAt(y)
    const taper = THREE.MathUtils.smoothstep(Math.min(y - y0, y1 - y), 0, taperLength)
    for (let j = 0; j < columns; j++) {
      const u = (half === 1 ? 0 : -1) + (j / (columns - 1)) * (half ? 1 : 2)
      const z = u * width / 2 * THREE.MathUtils.lerp(0.27, 1, taper)
      const crown = Math.cos(u * Math.PI / 2) ** 1.25
      positions.push(Math.sqrt(r * r - z * z) - 0.035 + riseAt(y) * crown * taper, y, z)
      uvs.push((u + 1) / 2, t)
      if (row === rowCount - 1 || j === columns - 1) continue
      const a = row * columns + j
      indices.push(a, a + columns, a + 1, a + 1, a + columns, a + columns + 1)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.rotateY(angle)
  return geometry
}

export interface FairingOptions {
  /** 二级/一级箭体半径 (m)，船尾锥底端与之对接 */
  bodyRadius: number
  /** 整流罩最大半径 (m) */
  fairingRadius: number
  boattailLength: number
  cylinderLength: number
  noseLength: number
  /** 头锥钝头半径 (m)，真实整流罩顶端是一小段球冠，不是针尖 */
  noseTipRadius?: number
  radialSegments?: number
}

/**
 * 整流罩回转外形：船尾锥（箭体半径 → 罩径）+ 圆柱段 + 正切卵形头锥。
 * 几何自 y=0（船尾锥底）向上延伸到 `boattail + cylinder + nose`。
 *
 * 正切卵形：ρ = (R² + L²)/(2R)，距顶点 x 处半径 r = √(ρ² − (L − x)²) + R − ρ，
 * 在底端与圆柱段切线连续（没有折角），在顶点处收到 0。
 */
export function fairingGeometry(options: FairingOptions): THREE.BufferGeometry {
  const { bodyRadius, fairingRadius: R, boattailLength, cylinderLength, noseLength: L } = options
  const tip = options.noseTipRadius ?? 0.25
  const segments = options.radialSegments ?? 48
  const rho = (R * R + L * L) / (2 * R)
  const ogiveRadius = (fromTip: number): number => Math.sqrt(Math.max(0, rho * rho - (L - fromTip) * (L - fromTip))) + R - rho

  const top = boattailLength + cylinderLength + L
  const points: THREE.Vector2[] = []
  // 自下而上给点，外表面法线朝外（点序约定见 latheShell）。首点在轴线上，
  // 把底面封住——分离后二级从下方可见。
  points.push(new THREE.Vector2(0.001, 0))
  points.push(new THREE.Vector2(bodyRadius, 0))
  points.push(new THREE.Vector2(R, boattailLength))
  points.push(new THREE.Vector2(R, boattailLength + cylinderLength))
  const noseSteps = 24
  for (let i = 1; i <= noseSteps; i++) {
    const fromTip = L * (1 - i / noseSteps)
    const r = ogiveRadius(fromTip)
    if (r <= tip) break
    points.push(new THREE.Vector2(r, top - fromTip))
  }
  // 钝头：用一小段球冠收口
  const capBaseY = points[points.length - 1]!.y
  const capBaseR = points[points.length - 1]!.x
  const capHeight = Math.max(0.05, top - capBaseY)
  for (let i = 1; i <= 4; i++) {
    const a = (i / 4) * (Math.PI / 2)
    points.push(new THREE.Vector2(Math.max(0.001, capBaseR * Math.cos(a)), capBaseY + capHeight * Math.sin(a)))
  }
  return new THREE.LatheGeometry(points, segments)
}

/** 贮箱顶盖（椭球冠）：y ∈ [0, height]，底面半径 radius。分离后从级间段开口看得到。 */
export function tankDomeGeometry(radius: number, height: number, radialSegments = 32): THREE.BufferGeometry {
  const points: THREE.Vector2[] = []
  for (let i = 0; i <= 10; i++) {
    const a = (i / 10) * (Math.PI / 2)
    points.push(new THREE.Vector2(Math.max(0.001, radius * Math.cos(a)), height * Math.sin(a)))
  }
  return new THREE.LatheGeometry(points, radialSegments)
}

// ============================================================
// 底部热防护板
// ============================================================

/**
 * 发动机舱底部热防护板：箭体底面的圆盘，按发动机位置开孔。几何在 y=0 平面、
 * 法线朝 -Y（朝下，从箭底方向看得到）。`enginePositions` 是各发动机中心的
 * (x, z) 局部坐标。
 */
export function heatShieldGeometry(
  radius: number,
  enginePositions: ReadonlyArray<readonly [number, number]>,
  holeRadius: number | readonly number[],
): THREE.BufferGeometry {
  const shape = new THREE.Shape()
  shape.absarc(0, 0, radius, 0, Math.PI * 2, false)
  for (const [i, [x, z]] of enginePositions.entries()) {
    const hole = new THREE.Path()
    hole.absarc(x, z, typeof holeRadius === 'number' ? holeRadius : holeRadius[i]!, 0, Math.PI * 2, true)
    shape.holes.push(hole)
  }
  const geometry = new THREE.ShapeGeometry(shape, 24)
  // ShapeGeometry 在 XY 平面、法线 +Z。绕 X 转 +90°：+Z → -Y（朝下），
  // 形状的 y 坐标落到 +Z 上——调用方给的 (x, z) 正好对应场景的 x/z。
  geometry.rotateX(Math.PI / 2)
  return geometry
}

export function engineFlangesGeometry(
  positions: ReadonlyArray<readonly [number, number]>,
  holeRadii: readonly number[],
  width: number,
): THREE.BufferGeometry {
  return mergeAll(positions.flatMap(([x, z], i) => {
    const inner = holeRadii[i]!
    const parts = [annularCollarGeometry(inner - 0.007, inner + width, -width * 0.72, 0.008, inner > 1 ? 32 : 24).translate(x, 0, z)]
    const boltCount = inner > 1 ? 12 : 8
    const boltCircle = inner + width * 0.59
    for (let j = 0; j < boltCount; j++) {
      const a = j * Math.PI * 2 / boltCount
      const head = new THREE.CylinderGeometry(width * 0.17, width * 0.21, width * 0.27, 6)
      parts.push(head.translate(x + boltCircle * Math.cos(a), -width * 0.79, z + boltCircle * Math.sin(a)))
    }
    return parts
  }))
}

// ============================================================
// 栅格翼
// ============================================================

type GridFinProfile = 'rectangle' | 'falcon9' | 'zhuque3' | 'superHeavy'

export interface GridFinOptions {
  /** 局部 y 为翼展，z 为弦向，x 为气流穿过格子的方向（单位 m）。 */
  span: number
  chord: number
  depth: number
  profile?: GridFinProfile
  /** +x 迎风缘的凹深 / depth，范围 [0, 0.5]。 */
  scallopDepth?: number
  frameWidth?: number
  plateThickness?: number
  /** 相邻平行斜板的法向间距 (m)。 */
  cellPitch?: number
}

// 各站位为 [y / span, 半宽 / chord]。朱雀末端的三个站位勾出浅拱。
const finStations: Record<GridFinProfile, [number, number][]> = {
  rectangle: [[0, 0.5], [1, 0.5]],
  falcon9: [[0.09, 0.21], [0.26, 0.5], [1, 0.5]],
  zhuque3: [[0.105, 0.34], [0.16, 0.5], [0.98, 0.32], [0.995, 0.18], [1, 0]],
  superHeavy: [[0.105, 0.35], [0.21, 0.5], [1, 0.44]],
}

// 二维坐标为 (y,z)，保留 n·p >= offset 的半平面。
function clipFinPolygon(polygon: THREE.Vector2[], n: THREE.Vector2, offset: number): THREE.Vector2[] {
  const result: THREE.Vector2[] = []
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!
    const b = polygon[(i + 1) % polygon.length]!
    const da = n.dot(a) - offset
    const db = n.dot(b) - offset
    if (da >= -1e-9) result.push(a)
    if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) result.push(a.clone().lerp(b, da / (da - db)))
  }
  return result
}

function finEdges(polygon: THREE.Vector2[]) {
  return polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!
    const tangent = b.clone().sub(a).normalize()
    const normal = new THREE.Vector2(-tangent.y, tangent.x)
    return { a, b, tangent, normal, offset: normal.dot(a) }
  })
}

/** 耳孔中心距翼根的距离。安装时将它对准展开轴。 */
export function gridFinHingeY(depth: number): number {
  return depth * 0.28
}

/** 一格一圈带孔壁板。相邻格各占半块斜板，轮廓处独占一整块边框，无重叠端面。 */
export function gridFinGeometry(options: GridFinOptions = { span: 1.5, chord: 1.2, depth: 0.25 }): THREE.BufferGeometry {
  const { span, chord, depth, profile = 'rectangle' } = options
  const frame = options.frameWidth ?? (profile === 'rectangle' ? 0.07 : chord * 0.027)
  const plate = options.plateThickness ?? (profile === 'rectangle' ? 0.014 : chord * 0.012)
  const pitch = options.cellPitch ?? (profile === 'rectangle' ? 0.16 : chord * 0.135)
  const scallop = THREE.MathUtils.clamp(options.scallopDepth ?? (profile === 'rectangle' ? 0 : profile === 'superHeavy' ? 0.42 : 0.28), 0, 0.5)
  const stations = finStations[profile]
  const outline = [
    ...stations.map(([y, w]) => new THREE.Vector2(y * span, -w * chord)),
    ...stations.filter(([, w]) => w > 0).reverse().map(([y, w]) => new THREE.Vector2(y * span, w * chord)),
  ]
  const rim = finEdges(outline)
  const positions: number[] = []
  const indices: number[] = []
  const uv: number[] = []
  const vertex = (p: THREE.Vector3) => {
    const index = positions.length / 3
    positions.push(p.x, p.y, p.z)
    uv.push(p.y / span, p.z / chord + 0.5)
    return index
  }
  // 相邻截面共享顶点，让半月形边唇的高光连续；不同壁面分别建带，保留硬棱。
  const strip = (left: THREE.Vector3[], right: THREE.Vector3[]) => {
    let prevLeft = vertex(left[0]!)
    let prevRight = vertex(right[0]!)
    for (let i = 1; i < left.length; i++) {
      const nextLeft = left[i]!.equals(left[i - 1]!) ? prevLeft : vertex(left[i]!)
      const nextRight = right[i]!.equals(right[i - 1]!) ? prevRight : vertex(right[i]!)
      if (prevLeft !== nextLeft) indices.push(prevLeft, nextLeft, nextRight)
      if (prevRight !== nextRight) indices.push(prevLeft, nextRight, prevRight)
      prevLeft = nextLeft
      prevRight = nextRight
    }
  }
  const at = (p: THREE.Vector2, x: number) => new THREE.Vector3(x, p.x, p.y)
  const front = depth / 2
  const back = -front
  const h = pitch * Math.SQRT1_2
  const columns = Math.ceil(chord / (2 * h)) + 1
  for (let row = 0; row <= Math.ceil(span / h) + 1; row++) {
    for (let col = -columns; col <= columns; col++) {
      if ((row - col) % 2 !== 0) continue
      const y = row * h
      const z = col * h
      let cell = [new THREE.Vector2(y - h, z), new THREE.Vector2(y, z - h), new THREE.Vector2(y + h, z), new THREE.Vector2(y, z + h)]
      for (const edge of rim) cell = clipFinPolygon(cell, edge.normal, edge.offset)
      if (cell.length < 3 || THREE.ShapeUtils.area(cell) < 1e-10) continue

      const edges = finEdges(cell).map(edge => ({
        ...edge,
        onRim: rim.some(r => Math.abs(r.normal.dot(edge.a) - r.offset) < 1e-8 && Math.abs(r.normal.dot(edge.b) - r.offset) < 1e-8),
      }))
      let hole = cell
      for (const edge of edges) hole = clipFinPolygon(hole, edge.normal, edge.offset + (edge.onRim ? frame : plate / 2))
      const open = hole.length >= 3 && THREE.ShapeUtils.area(hole) > 1e-10
      if (!open) hole = [cell.reduce((sum, p) => sum.add(p), new THREE.Vector2()).divideScalar(cell.length)]

      for (const { a, b, normal, tangent, onRim } of edges) {
        // 内缩后短边可能消失；此时该条带在孔壁上收成一个点。
        const nearest = Math.min(...hole.map(p => normal.dot(p)))
        const inner = hole.filter(p => normal.dot(p) <= nearest + 1e-8).sort((u, v) => tangent.dot(u) - tangent.dot(v))
        const ia = inner[0]!
        const ib = inner[inner.length - 1]!
        strip([at(ia, back), at(ib, back)], [at(a, back), at(b, back)])

        const cut = depth * scallop * Math.min(1, a.distanceTo(b) / pitch)
        const segments = cut > 0 ? 8 : 1
        const outer: THREE.Vector3[] = []
        const inside: THREE.Vector3[] = []
        for (let k = 0; k <= segments; k++) {
          // 半椭圆参数采样，在两端齿峰加密，格中恰好采到最深点。
          const angle = Math.PI * k / segments
          const t = (1 - Math.cos(angle)) / 2
          const x = k === segments ? front : front - cut * Math.sin(angle)
          outer.push(at(k === segments ? b : a.clone().lerp(b, t), x))
          inside.push(at(k === segments ? ib : ia.clone().lerp(ib, t), ia === ib ? front : x))
        }
        strip(outer, inside)
        if (onRim) strip(outer.map(p => p.clone().setX(back)), outer)
        if (open && ia !== ib) strip(inside, inside.map(p => p.clone().setX(back)))
      }
    }
  }
  const lattice = new THREE.BufferGeometry()
  lattice.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  lattice.setIndex(indices)
  lattice.computeVertexNormals()
  lattice.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  if (profile === 'rectangle') {
    const hinge = new THREE.BoxGeometry(depth * 1.2, 0.12, chord * 0.35).translate(0, -0.06, 0)
    return mergeAll([lattice, hinge]) // 原接口返回非索引三角形
  }
  const parts: THREE.BufferGeometry[] = []

  // 耳孔轴沿 z；眼孔下缘落在 y=0，孔心高于它一个半径。
  const r = gridFinHingeY(depth)
  const arm = (y0: number, z0: number, y1: number, z1: number, width: number) => {
    const bar = new THREE.BoxGeometry(depth * 0.60, Math.hypot(y1 - y0, z1 - z0), width)
    parts.push(bar.rotateX(Math.atan2(z1 - z0, y1 - y0)).translate(0, (y0 + y1) / 2, (z0 + z1) / 2))
  }
  for (const side of profile === 'zhuque3' ? [-1, 0, 1] : [-1, 1]) {
    const foot = side * chord * (profile === 'zhuque3' ? 0.285 : 0.105)
    const width = chord * (side === 0 ? 0.052 : 0.073)
    const eye = new THREE.Shape()
    eye.absarc(0, r, r, 0, 2 * Math.PI, false)
    const bore = new THREE.Path()
    bore.absarc(0, r, r * 0.50, 0, 2 * Math.PI, true)
    eye.holes.push(bore)
    parts.push(new THREE.ExtrudeGeometry(eye, { depth: width, bevelEnabled: false, curveSegments: 8 }).translate(0, 0, foot - width / 2))
    arm(1.7 * r, foot, stations[0]![0] * span + frame / 2, side * (stations[0]![1] * chord - width / 2), width)
  }
  if (profile === 'zhuque3') {
    // 中耳上方两条斜筋汇入同一块三角加强板。
    for (const side of [-1, 1]) arm(0.08 * span, side * 0.27 * chord, 0.17 * span, 0, 0.037 * chord)
    const gusset = new THREE.Shape([new THREE.Vector2(-0.15 * chord, 0.10 * span), new THREE.Vector2(0.15 * chord, 0.10 * span), new THREE.Vector2(0, 0.18 * span)])
    parts.push(new THREE.ExtrudeGeometry(gusset, { depth: depth * 0.68, bevelEnabled: false }).translate(0, 0, -depth * 0.34).rotateY(Math.PI / 2))
  }
  // 销随叉耳偏转，始终与耳孔同轴。作动器外壳独立固定在箭体上。
  const axleLength = chord * (profile === 'zhuque3' ? 0.68 : 0.31)
  parts.push(new THREE.CylinderGeometry(depth * 0.13, depth * 0.13, axleLength, 16).rotateX(Math.PI / 2).translate(0, r, 0))
  const mount = mergeAll(parts)
  mount.setIndex(Array.from({ length: mount.getAttribute('position').count }, (_, i) => i))
  const geometry = mergeGeometries([lattice, mount], profile === 'superHeavy')!
  lattice.dispose()
  mount.dispose()
  return geometry
}

/** 以箭体表面为原点，+x 向外。圆盘底缘埋入蒙皮，整流罩沿径向延伸至铰链。 */
export function gridFinHousingGeometry(radius: number, standOff: number): THREE.BufferGeometry {
  const flange = new THREE.CylinderGeometry(radius, radius, radius * 0.36, 32).rotateZ(-Math.PI / 2)
  const fairing = new THREE.CylinderGeometry(radius * 0.36, radius * 0.78, standOff, 24)
    .rotateZ(-Math.PI / 2).translate(standOff / 2, 0, 0)
  return mergeAll([flange, fairing])
}

// ============================================================
// 着陆腿
// ============================================================

/** 朱雀三号腿罩沿 -y 延伸，-x 为外蒙皮。每侧罩壳在拱口旁起棱，拱顶上方合拢。 */
export function zhuque3LegFairingGeometry(length: number): THREE.BufferGeometry {
  // [距铰轴, 外半宽, 拱口半宽, 棱脊深度]。近脚踝加密截面，收成圆钝尖帽。
  const stations = [
    [0.045, 1.055, 0.685, 0.43], [0.18, 1.06, 0.68, 0.49],
    [0.61, 1.01, 0.65, 0.51], [0.88, 0.975, 0.59, 0.51],
    [1.08, 0.945, 0.46, 0.5], [1.22, 0.92, 0.27, 0.49], [1.29, 0.905, 0, 0.49],
    [length * 0.55, 0.62, 0, 0.46], [length * 0.81, 0.35, 0, 0.38],
    [length - 0.64, 0.21, 0, 0.3], [length - 0.49, 0.15, 0, 0.22],
    [length - 0.41, 0.09, 0, 0.17], [length - 0.38, 0.04, 0, 0.13],
  ] as const
  const positions: number[] = []
  const indices: number[] = []
  const strip = (a: THREE.Vector3[], b: THREE.Vector3[], reverse: boolean) => {
    const start = positions.length / 3
    for (let i = 0; i < a.length; i++) {
      positions.push(...a[i]!.toArray(), ...b[i]!.toArray())
      if (i === 0) continue
      const k = start + (i - 1) * 2
      if (reverse) indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
      else indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
    }
  }

  const archEnd = stations.findIndex(([, , arch]) => arch === 0) + 1
  for (const side of [-1, 1]) {
    const front = stations.map(([s, edge, arch, depth]) => [
      new THREE.Vector3(-depth * 0.83, -s, side * arch),
      new THREE.Vector3(-depth, -s, side * THREE.MathUtils.lerp(arch, edge, 0.54)),
      new THREE.Vector3(-depth * 0.34, -s, side * edge),
    ])
    const back = front.map(row => row.map(p => p.clone().setX(p.x + 0.055)))
    for (let i = 0; i < 2; i++) {
      strip(front.map(row => row[i]!), front.map(row => row[i + 1]!), side < 0)
      strip(back.map(row => row[i]!), back.map(row => row[i + 1]!), side > 0)
    }
    strip(front.slice(0, archEnd).map(row => row[0]!), back.slice(0, archEnd).map(row => row[0]!), side > 0)
    strip(front.map(row => row[2]!), back.map(row => row[2]!), side < 0)
    strip(front[0]!, back[0]!, side < 0)
    strip(front.at(-1)!, back.at(-1)!, side > 0)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export interface LegPanelOptions {
  /** 沿局部 -y 的长度：几何占 y ∈ [-length, 0]，y=0 是铰链端 */
  length: number
  /** 根部/端部宽度（切向，局部 z） */
  rootWidth: number
  tipWidth: number
  /** 根部/端部厚度（径向，局部 x，关于 x=0 对称） */
  rootThickness: number
  tipThickness: number
  sections?: number
}

/**
 * 着陆腿主腿面板：沿长度方向收窄、收薄的扁平梁（碳纤维蜂窝结构的外形），截面
 * 是倒角矩形。收起时它贴在箭体外壁上像一块整流罩面板；展开后是斜撑地面的主腿。
 *
 * 截面关于 x=0 对称——这让 AABB 下探修正可以沿用 `LEG_STRUT_TILT_OVERHANG_FIX`
 * 的推导：取 rMax = rootThickness/2 代入 Δ = rMax·tanθ（见 rocket.ts）。
 */
export function legPanelGeometry(options: LegPanelOptions): THREE.BufferGeometry {
  const { length, rootWidth, tipWidth, rootThickness, tipThickness } = options
  const sections = options.sections ?? 6
  const ring = 8 // 倒角矩形截面的顶点数
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const sectionPoints = (t: number): Array<[number, number]> => {
    const halfW = (rootWidth + (tipWidth - rootWidth) * t) / 2
    const halfT = (rootThickness + (tipThickness - rootThickness) * t) / 2
    const c = Math.min(halfW, halfT) * 0.45 // 倒角
    // 自 +x 侧起逆时针（从 -y 方向看），x 是厚度、z 是宽度
    return [
      [halfT, -halfW + c],
      [halfT, halfW - c],
      [halfT - c, halfW],
      [-halfT + c, halfW],
      [-halfT, halfW - c],
      [-halfT, -halfW + c],
      [-halfT + c, -halfW],
      [halfT - c, -halfW],
    ]
  }

  for (let s = 0; s <= sections; s++) {
    const t = s / sections
    const y = -length * t
    const points = sectionPoints(t)
    for (let k = 0; k <= ring; k++) {
      const [x, z] = points[k % ring]!
      positions.push(x, y, z)
      uvs.push(k / ring, 1 - t)
    }
  }
  const stride = ring + 1
  for (let s = 0; s < sections; s++) {
    for (let k = 0; k < ring; k++) {
      // a 是本截面第 k 点，b 是下一截面（更靠 -y）同号点。截面点在 (x, z) 平面
      // 逆时针排列，(a, a+1, b) 的绕序给出朝外法线——反过来写整面朝里。
      const a = s * stride + k
      const b = a + stride
      indices.push(a, a + 1, b, a + 1, b + 1, b)
    }
  }

  // 两端封口
  for (const [t, flip] of [
    [0, false],
    [1, true],
  ] as const) {
    const y = -length * t
    const points = sectionPoints(t)
    const center = positions.length / 3
    positions.push(0, y, 0)
    uvs.push(0.5, 0.5)
    for (const [x, z] of points) {
      positions.push(x, y, z)
      uvs.push(0.5 + x, 0.5 + z)
    }
    for (let k = 0; k < ring; k++) {
      const a = center + 1 + k
      const b = center + 1 + ((k + 1) % ring)
      if (flip) indices.push(center, a, b)
      else indices.push(center, b, a)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/** 从铰链到尖端。收起后同一轮廓投影到筒身，作为再入烟炱的遮挡范围。 */
export function falcon9LegShellHalfWidth(t: number): number {
  const nose = Math.max(0, (t - 0.94) / 0.06)
  return (0.18 + 0.80 * (1 - t) ** 1.22) * (0.24 + 0.76 * Math.sqrt(Math.max(0, 1 - nose * nose)))
}

/** 外壳朝局部 -x，沿 -y 收窄。掠射光顺着拱脊过渡到两侧回卷边。 */
export function falcon9LegShellGeometry(length: number, maxDepth: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(2, 1, 20, 48)
  const p = geometry.getAttribute('position')
  const uv = geometry.getAttribute('uv')
  for (let i = 0; i < p.count; i++) {
    const across = p.getX(i)
    const t = 0.5 - p.getY(i)
    const arch = Math.sqrt(1 - across * across)
    const depth = (1 - 0.43 * t) * (1 - 0.72 * THREE.MathUtils.smoothstep(t, 0.90, 1))
    p.setXYZ(i, -maxDepth * (0.14 + 0.86 * depth * arch), -length * t, falcon9LegShellHalfWidth(t) * across)
    uv.setXY(i, uv.getX(i), uv.getY(i) * length / 1.8)
  }
  geometry.computeVertexNormals()
  return geometry
}

/** 倒角脚垫和带六边形凹腔的吸能层。脚垫局部 min.y 为 -height/2。 */
export function falcon9FootpadGeometry(radius: number, height: number): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const sole = new THREE.CylinderGeometry(radius, radius, height, 32, 4)
  const p = sole.getAttribute('position')
  const bands = [0.78, 0.94, 1, 1, 0.90]
  for (let i = 0; i < p.count; i++) {
    const band = Math.round((p.getY(i) / height + 0.5) * 4)
    const scale = bands[band]!
    p.setX(i, p.getX(i) * scale * 1.21)
    p.setZ(i, p.getZ(i) * scale * 0.76)
  }
  sole.computeVertexNormals()

  const core = new THREE.Shape()
  core.absellipse(0, 0, radius * 1.03, radius * 0.62, 0, Math.PI * 2, false)
  for (let row = -1; row <= 1; row++) {
    for (let col = -2; col <= 2 - Math.abs(row); col++) {
      const x = (col + Math.abs(row) * 0.5) * radius * 0.31
      const z = row * radius * 0.27
      const hole = new THREE.Path()
      for (let i = 0; i < 6; i++) {
        const angle = Math.PI * (0.5 - i / 3)
        const px = x + radius * 0.139 * Math.cos(angle)
        const pz = z + radius * 0.139 * Math.sin(angle)
        if (i === 0) hole.moveTo(px, pz)
        else hole.lineTo(px, pz)
      }
      hole.closePath()
      core.holes.push(hole)
    }
  }
  const honeycomb = new THREE.ExtrudeGeometry(core, { depth: height * 0.4, bevelEnabled: false, curveSegments: 12 })
  honeycomb.rotateX(-Math.PI / 2)
  return [sole, honeycomb]
}

/** 沿展向放样封闭翼面。每个站位给出径向位置、后缘、前缘和半厚；前缘分配独立材质。 */
export function sweptWing(stations: readonly (readonly [number, number, number, number])[]): THREE.BufferGeometry {
  const profile = [[0, 0], [0.065, 0.58], [0.28, 1], [0.72, 0.53], [1, 0],
    [0.72, -0.53], [0.28, -1], [0.065, -0.58]] as const
  const positions: number[] = [], uv: number[] = [], skin: number[] = [], edge: number[] = []
  const count = profile.length
  for (const [i, [x, trailing, leading, thick]] of stations.entries()) {
    for (const [j, [chord, thickness]] of profile.entries()) {
      positions.push(x, THREE.MathUtils.lerp(leading, trailing, chord), thickness * thick)
      uv.push(i / (stations.length - 1), 1 - chord)
      if (i === stations.length - 1) continue
      const a = i * count + j, b = i * count + (j + 1) % count
      const indices = j === 0 || j === count - 1 ? edge : skin
      indices.push(a, b, a + count, b, b + count, a + count)
    }
  }
  const tip = (stations.length - 1) * count
  for (let j = 1; j < count - 1; j++) skin.push(tip, tip + j, tip + j + 1, 0, j + 1, j)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex([...skin, ...edge])
  g.addGroup(0, skin.length, 0)
  g.addGroup(skin.length, edge.length, 1)
  g.computeVertexNormals()
  return g
}

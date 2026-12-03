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
  const lug = extrude([
    [baseRadius - 0.14, 0.16],
    [inner, 0.16],
    [inner, 0],
    [outer, 0],
    [outer, 0.38],
    [outer - 0.16, 0.54],
    [baseRadius - 0.14, 0.54],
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
  const exponent = 2.2

  const radiusAt = (s: number): number => throatRadius + (exitRadius - throatRadius) * (1 - Math.pow(1 - s, exponent))
  // s 从段的下端（大）走到上端（小），即 y 自下而上——latheShell 的点序要求。
  const profile = (sTop: number, sBottom: number, steps: number): THREE.Vector2[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const s = sBottom + ((sTop - sBottom) * i) / steps
      return new THREE.Vector2(radiusAt(s), -s * height)
    })

  const regen = latheShell(profile(0, regenFraction, 10), wall, segments)
  const extension = latheShell(profile(regenFraction, 1, 14), wall, segments)
  const merged = mergeGeometries([regen, extension], true)
  regen.dispose()
  extension.dispose()
  if (!merged) throw new Error('bellNozzleGeometry: mergeGeometries 失败')
  return merged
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
  holeRadius: number,
): THREE.BufferGeometry {
  const shape = new THREE.Shape()
  shape.absarc(0, 0, radius, 0, Math.PI * 2, false)
  for (const [x, z] of enginePositions) {
    const hole = new THREE.Path()
    hole.absarc(x, z, holeRadius, 0, Math.PI * 2, true)
    shape.holes.push(hole)
  }
  const geometry = new THREE.ShapeGeometry(shape, 24)
  // ShapeGeometry 在 XY 平面、法线 +Z。绕 X 转 +90°：+Z → -Y（朝下），
  // 形状的 y 坐标落到 +Z 上——调用方给的 (x, z) 正好对应场景的 x/z。
  geometry.rotateX(Math.PI / 2)
  return geometry
}

// ============================================================
// 栅格翼
// ============================================================

export interface GridFinOptions {
  /** 翼展 (m)：局部 y ∈ [0, span]，y=0 是铰链端 */
  span: number
  /** 弦向宽度 (m)：局部 z ∈ [-chord/2, chord/2] */
  chord: number
  /** 格栅深度 (m)：局部 x ∈ [-depth/2, depth/2]，气流穿过格子的方向 */
  depth: number
  frameWidth?: number
  plateThickness?: number
  /** 菱形格子沿对角线的间距 (m) */
  cellPitch?: number
}

/**
 * 栅格翼：外框 + 两组 ±45° 交叉薄板形成的菱形格（钛合金栅格翼的标志外形）。
 *
 * ⚠️ 朝向约定（修正旧实现的错误）：格栅**面**在局部 y-z 平面，法线沿局部 x。
 * 收起时 x 是径向，格栅面贴着箭体；绕切向轴（局部 z）转 90° 展开后，x 转到
 * 箭轴方向——格栅面正对来流，气流穿过格子。旧实现的薄板法线沿切向，展开后
 * 是侧着对气流的。
 */
export function gridFinGeometry(options: GridFinOptions): THREE.BufferGeometry {
  const { span, chord, depth } = options
  const frame = options.frameWidth ?? 0.07
  const plate = options.plateThickness ?? 0.014
  const pitch = options.cellPitch ?? 0.16
  const parts: THREE.BufferGeometry[] = []

  const addBox = (sy: number, sz: number, cy: number, cz: number, rotationX = 0): void => {
    const box = new THREE.BoxGeometry(depth, sy, sz)
    if (rotationX !== 0) box.rotateX(rotationX)
    box.translate(0, cy, cz)
    parts.push(box)
  }

  // 外框四边
  addBox(span, frame, span / 2, -chord / 2 + frame / 2)
  addBox(span, frame, span / 2, chord / 2 - frame / 2)
  addBox(frame, chord, frame / 2, 0)
  addBox(frame, chord, span - frame / 2, 0)

  // 内格：两族斜线 y = ±z + c，在内框矩形内裁剪成线段，每段一块薄板。
  const yMin = frame
  const yMax = span - frame
  const zMin = -chord / 2 + frame
  const zMax = chord / 2 - frame
  const step = pitch * Math.SQRT2
  for (const slope of [1, -1]) {
    // y = slope·z + c；c 的取值范围覆盖整个矩形
    const cMin = yMin - Math.max(slope * zMin, slope * zMax)
    const cMax = yMax - Math.min(slope * zMin, slope * zMax)
    for (let c = cMin + step / 2; c < cMax; c += step) {
      // 与矩形四边求交，取在矩形内的两个端点
      const candidates: Array<[number, number]> = []
      for (const z of [zMin, zMax]) {
        const y = slope * z + c
        if (y >= yMin - 1e-9 && y <= yMax + 1e-9) candidates.push([y, z])
      }
      for (const y of [yMin, yMax]) {
        const z = (y - c) / slope
        if (z >= zMin - 1e-9 && z <= zMax + 1e-9) candidates.push([y, z])
      }
      if (candidates.length < 2) continue
      candidates.sort((a, b) => a[1] - b[1])
      const [y0, z0] = candidates[0]!
      const [y1, z1] = candidates[candidates.length - 1]!
      const length = Math.hypot(y1 - y0, z1 - z0)
      if (length < pitch * 0.25) continue
      // 板沿 y 方向建，再绕 x 转到斜线方向。BoxGeometry 的 y 轴绕 x 转 φ 后
      // 指向 (0, cosφ, sinφ)，要对齐 (Δy, Δz) 方向，φ = atan2(Δz, Δy)。
      addBox(length, plate, (y0 + y1) / 2, (z0 + z1) / 2, Math.atan2(z1 - z0, y1 - y0))
    }
  }

  // 铰链座：翼根处一块实心小块，翼面绕它展开/偏转
  const hinge = new THREE.BoxGeometry(depth * 1.2, 0.12, chord * 0.35)
  hinge.translate(0, -0.06, 0)
  parts.push(hinge)

  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()))
  for (const part of parts) part.dispose()
  if (!merged) throw new Error('gridFinGeometry: mergeGeometries 失败')
  merged.computeVertexNormals()
  return merged
}

// ============================================================
// 着陆腿
// ============================================================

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

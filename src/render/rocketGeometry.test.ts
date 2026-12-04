import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  bellNozzleGeometry,
  fairingGeometry,
  gridFinGeometry,
  heatShieldGeometry,
  legPanelGeometry,
  tankDomeGeometry,
} from './rocketGeometry'

function bbox(geometry: THREE.BufferGeometry): THREE.Box3 {
  geometry.computeBoundingBox()
  return geometry.boundingBox!
}

/** 各顶点到 y 轴的水平距离的最大值。 */
function maxRadius(geometry: THREE.BufferGeometry): number {
  const p = geometry.getAttribute('position')
  let max = 0
  for (let i = 0; i < p.count; i++) max = Math.max(max, Math.hypot(p.getX(i), p.getZ(i)))
  return max
}

/**
 * 在给定 y 带内取"外表面"顶点（半径接近该带最大半径的那些），统计法线径向分量
 * 为正（朝外）的比例。点序写反时 LatheGeometry 整个外表面法线朝里，比例会接近 0。
 */
function outwardNormalRatio(geometry: THREE.BufferGeometry, yMin: number, yMax: number): number {
  const p = geometry.getAttribute('position')
  const n = geometry.getAttribute('normal')
  let bandMax = 0
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i)
    if (y >= yMin && y <= yMax) bandMax = Math.max(bandMax, Math.hypot(p.getX(i), p.getZ(i)))
  }
  let outward = 0
  let total = 0
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i)
    const r = Math.hypot(p.getX(i), p.getZ(i))
    if (y < yMin || y > yMax || r < bandMax - 1e-3) continue
    total++
    const radial = (n.getX(i) * p.getX(i) + n.getZ(i) * p.getZ(i)) / r
    if (radial > 0.2) outward++
  }
  return total === 0 ? 0 : outward / total
}

describe('钟形喷管', () => {
  const geometry = bellNozzleGeometry({ height: 1.1, throatRadius: 0.16, exitRadius: 0.4 })

  it('几何占 y ∈ [-height, 0]，绝不探到出口平面以下（箭体触地净空依赖这一点）', () => {
    const box = bbox(geometry)
    expect(box.max.y).toBeCloseTo(0, 6)
    expect(box.min.y).toBeCloseTo(-1.1, 6)
  })

  it('最大半径就是出口半径，喉部明显更细', () => {
    expect(maxRadius(geometry)).toBeCloseTo(0.4, 3)
    const p = geometry.getAttribute('position')
    let topMax = 0
    for (let i = 0; i < p.count; i++) if (p.getY(i) > -0.01) topMax = Math.max(topMax, Math.hypot(p.getX(i), p.getZ(i)))
    expect(topMax).toBeLessThan(0.2)
  })

  it('外表面法线朝外（点序写反时整壳翻转，单面材质从外面看会消失）', () => {
    expect(outwardNormalRatio(geometry, -1.05, -0.6)).toBeGreaterThan(0.9)
  })

  it('分两个材质组：上段再生冷却区 + 下段延伸段', () => {
    expect(geometry.groups.length).toBe(2)
    expect(geometry.groups.map((g) => g.materialIndex)).toEqual([0, 1])
  })
})

describe('整流罩', () => {
  const options = { bodyRadius: 1.83, fairingRadius: 2.6, boattailLength: 1.5, cylinderLength: 6.9, noseLength: 6.4 }
  const geometry = fairingGeometry(options)

  it('总高 = 船尾锥 + 圆柱段 + 头锥，底端从 y=0 起', () => {
    const box = bbox(geometry)
    expect(box.min.y).toBeCloseTo(0, 6)
    expect(box.max.y).toBeCloseTo(14.8, 2)
  })

  it('最大半径 = 罩径（比箭体粗，猎鹰 9 号整流罩的标志轮廓）', () => {
    expect(maxRadius(geometry)).toBeCloseTo(2.6, 3)
  })

  it('头锥半径自底向顶单调收窄（卵形，没有鼓包）', () => {
    const p = geometry.getAttribute('position')
    const byHeight = new Map<number, number>()
    for (let i = 0; i < p.count; i++) {
      const y = Math.round(p.getY(i) * 1000) / 1000
      if (y < 8.4) continue
      byHeight.set(y, Math.max(byHeight.get(y) ?? 0, Math.hypot(p.getX(i), p.getZ(i))))
    }
    const radii = [...byHeight.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r)
    for (let i = 1; i < radii.length; i++) expect(radii[i]!).toBeLessThanOrEqual(radii[i - 1]! + 1e-9)
  })

  it('圆柱段外表面法线朝外', () => {
    // 圆柱段只有上下两圈顶点（y = 1.5 与 8.4），采样带必须把它们包进来
    expect(outwardNormalRatio(geometry, 1.4, 8.5)).toBeGreaterThan(0.9)
  })
})

describe('贮箱顶盖', () => {
  it('占 y ∈ [0, height]，底面半径 = radius，法线朝外', () => {
    const geometry = tankDomeGeometry(1.8, 0.9)
    const box = bbox(geometry)
    expect(box.min.y).toBeCloseTo(0, 6)
    expect(box.max.y).toBeCloseTo(0.9, 6)
    expect(maxRadius(geometry)).toBeCloseTo(1.8, 3)
    expect(outwardNormalRatio(geometry, 0, 0.3)).toBeGreaterThan(0.9)
  })
})

describe('底部热防护板', () => {
  const engines: Array<[number, number]> = [[0, 0], ...Array.from({ length: 8 }, (_, i): [number, number] => {
    const a = (i / 8) * Math.PI * 2
    return [1.15 * Math.cos(a), 1.15 * Math.sin(a)]
  })]
  const geometry = heatShieldGeometry(1.83, engines, 0.3)

  it('平放在 y=0、法线朝下', () => {
    const box = bbox(geometry)
    expect(box.min.y).toBeCloseTo(0, 6)
    expect(box.max.y).toBeCloseTo(0, 6)
    const n = geometry.getAttribute('normal')
    for (let i = 0; i < n.count; i++) expect(n.getY(i)).toBeCloseTo(-1, 6)
  })

  it('确实开了 9 个孔：面积 ≈ π(R² − 9r²)', () => {
    const p = geometry.getAttribute('position')
    const index = geometry.getIndex()!
    let area = 0
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(p, index.getX(i))
      b.fromBufferAttribute(p, index.getX(i + 1))
      c.fromBufferAttribute(p, index.getX(i + 2))
      area += new THREE.Triangle(a, b, c).getArea()
    }
    const expected = Math.PI * (1.83 * 1.83 - 9 * 0.3 * 0.3)
    expect(Math.abs(area - expected) / expected).toBeLessThan(0.02)
  })
})

describe('栅格翼', () => {
  const options = { span: 1.5, chord: 1.2, depth: 0.25 }
  const geometry = gridFinGeometry(options)

  it('局部包围盒：x 是深度（关于 0 对称）、y 是翼展（铰链端在 0 附近）、z 是弦向', () => {
    const box = bbox(geometry)
    expect(box.max.y).toBeCloseTo(1.5, 6)
    expect(box.min.y).toBeGreaterThan(-0.15)
    expect(box.max.z).toBeCloseTo(0.6, 6)
    expect(box.min.z).toBeCloseTo(-0.6, 6)
    expect(Math.abs(box.max.x + box.min.x)).toBeLessThan(1e-9)
    expect(box.max.x).toBeLessThan(0.2)
  })

  it('有内格（两族斜板），不是只剩外框的空心框', () => {
    // 外框 4 块 + 铰链 1 块 = 5 个盒子 × 36 个非索引顶点；内格至少再多 20 块
    const vertexCount = geometry.getAttribute('position').count
    expect(vertexCount).toBeGreaterThan((5 + 20) * 36)
  })

  it('格栅面法线沿局部 x：除板侧面外，大部分面法线落在 y-z 平面内的只占少数——格子的通道沿 x 贯穿', () => {
    // 格栅板是沿 x 拉伸的薄板：它们的大面法线垂直于 x，端面法线才沿 x。
    // 把"气流穿过格子的方向"写成断言：任何一块板都不应在 x 方向上有大面
    // （否则就是旧实现那种面法线沿某个横向轴的实心板）。具体量法：法线 |nx|≈1 的
    // 三角形总面积，必须远小于格栅迎风面的外廓面积 span × chord。
    const p = geometry.getAttribute('position')
    const n = geometry.getAttribute('normal')
    let facingArea = 0
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    for (let i = 0; i < p.count; i += 3) {
      if (Math.abs(n.getX(i)) < 0.99) continue
      a.fromBufferAttribute(p, i)
      b.fromBufferAttribute(p, i + 1)
      c.fromBufferAttribute(p, i + 2)
      facingArea += new THREE.Triangle(a, b, c).getArea()
    }
    // 两侧端面都计入（×2），开孔率 > 50% 时远小于 2 × 1.5 × 1.2
    expect(facingArea).toBeLessThan(2 * 1.5 * 1.2 * 0.5)
  })
})

it('省略参数时保留默认矩形舵的尺寸和非索引顶点布局', () => {
  const geometry = gridFinGeometry()
  expect(geometry.index).toBeNull()
  expect(bbox(geometry).max.toArray()).toEqual([expect.closeTo(0.15), 1.5, expect.closeTo(0.6)])
})

describe.each([
  { profile: 'falcon9', span: 1.5, chord: 1.2, depth: 0.25, cellPitch: 0.162, scallop: 0.28, shoulder: 0.26, tipWidth: 1 },
  { profile: 'zhuque3', span: 1.8, chord: 1.5, depth: 0.22, cellPitch: 0.21, scallop: 0.28, shoulder: 0.16, tipWidth: 0.64 },
  { profile: 'superHeavy', span: 5.2, chord: 4.6, depth: 0.62, cellPitch: 0.54, scallop: 0.42, shoulder: 0.21, tipWidth: 0.88 },
] as const)('$profile 栅格舵', (spec) => {
  const { span, chord, depth } = spec
  const geometry = gridFinGeometry(spec)
  const p = geometry.getAttribute('position')
  const n = geometry.getAttribute('normal')

  it('轮廓、肩宽、翼尖宽度与设计比例一致', () => {
    const box = bbox(geometry)
    expect(box.min.y).toBeCloseTo(0, 5)
    expect(box.max.y).toBeCloseTo(span, 5)
    expect(box.min.z).toBeCloseTo(-chord / 2, 5)
    expect(box.max.z).toBeCloseTo(chord / 2, 5)
    expect(box.min.x).toBeCloseTo(-depth / 2, 5)
    expect(box.max.x).toBeCloseTo(depth / 2, 5)
    const width = (minY: number, maxY: number) => {
      const slice = new THREE.Box3()
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) >= minY && p.getY(i) <= maxY) slice.expandByPoint(new THREE.Vector3().fromBufferAttribute(p, i))
      }
      return slice.max.z - slice.min.z
    }
    expect(width((spec.shoulder - 0.01) * span, (spec.shoulder + 0.01) * span) / chord).toBeCloseTo(1, 3)
    expect(width(span * 0.98 - 1e-6, span + 1e-6) / chord).toBeCloseTo(spec.tipWidth, 1)
  })

  it('网格有限，菱格沿 x 贯穿，单侧扇贝在交点达到全深', () => {
    expect(p.count).toBeGreaterThan(900)
    expect(geometry.index).not.toBeNull()
    expect(p.count).toBeLessThan(18000)
    expect(p.array.every(Number.isFinite)).toBe(true)
    expect(n.array.every(Number.isFinite)).toBe(true)
    const mesh = new THREE.Mesh(geometry)
    const ray = new THREE.Raycaster()
    const h = spec.cellPitch * Math.SQRT1_2
    const centerY = 2 * h * Math.round(span / (4 * h))
    const probe = (y: number, z: number, side: number) => {
      ray.set(new THREE.Vector3(side * depth, y, z), new THREE.Vector3(-side, 0, 0))
      return ray.intersectObject(mesh)[0]?.point.x
    }
    for (const sign of [-1, 1]) {
      // 在完整菱格中从两侧探测孔口，再沿两族斜板探测弧底和齿峰。
      expect(probe(centerY, sign * h * 0.6, 1)).toBeUndefined()
      expect(probe(centerY, sign * h * 0.6, -1)).toBeUndefined()
      const offset = spec.cellPitch * 0.001
      const midY = centerY + h / 2 + offset
      const midZ = sign * (h / 2 + offset)
      expect(probe(midY, midZ, -1)).toBeCloseTo(-depth / 2, 5)
      expect(probe(midY, midZ, 1)).toBeCloseTo(depth * (0.5 - spec.scallop), 4)
      expect(probe(centerY + h - offset, sign * offset / 4, 1)).toBeCloseTo(depth / 2, 2)
      let diagonal = false
      for (let i = 0; i < n.count; i++) {
        if (Math.abs(n.getX(i)) < 1e-5 && Math.abs(n.getY(i) - Math.SQRT1_2) < 1e-5 &&
          Math.abs(n.getZ(i) - sign * Math.SQRT1_2) < 1e-5) diagonal = true
      }
      expect(diagonal).toBe(true)
    }
  })
})

describe('着陆腿主腿面板', () => {
  const options = { length: 8.5, rootWidth: 1.2, tipWidth: 0.55, rootThickness: 0.34, tipThickness: 0.18 }
  const geometry = legPanelGeometry(options)

  it('占 y ∈ [-length, 0]，厚度关于 x=0 对称（AABB 下探修正的推导前提）', () => {
    const box = bbox(geometry)
    expect(box.max.y).toBeCloseTo(0, 6)
    expect(box.min.y).toBeCloseTo(-8.5, 6)
    expect(box.max.x).toBeCloseTo(0.17, 6)
    expect(box.min.x).toBeCloseTo(-0.17, 6)
    expect(box.max.z).toBeCloseTo(0.6, 6)
  })

  it('向端部收窄', () => {
    const p = geometry.getAttribute('position')
    let tipHalfWidth = 0
    for (let i = 0; i < p.count; i++) if (p.getY(i) < -8.49) tipHalfWidth = Math.max(tipHalfWidth, Math.abs(p.getZ(i)))
    expect(tipHalfWidth).toBeCloseTo(0.275, 3)
  })

  it('侧面法线朝外（绕序正确，单面材质下不会只看得到背面）', () => {
    const p = geometry.getAttribute('position')
    const n = geometry.getAttribute('normal')
    let outward = 0
    let total = 0
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i)
      if (y > -1 || y < -7.5) continue // 只看中段侧面，避开两端封口
      const radial = n.getX(i) * p.getX(i) + n.getZ(i) * p.getZ(i)
      total++
      if (radial > 0) outward++
    }
    expect(outward / total).toBeGreaterThan(0.95)
  })
})

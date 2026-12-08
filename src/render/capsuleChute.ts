import * as THREE from 'three'
import type { CompanionSnapshot } from '@/types'
import { featherScanline } from './blueOriginMark'

const TAU = 2 * Math.PI
const GORES = 24
const smoothstep = THREE.MathUtils.smoothstep

export interface ParachuteClusterOptions {
  canopyCount: number
  canopyRadius: number
  /** 吊点到满开伞裙的名义垂直距离，单位 m。 */
  riserLength: number
  pattern: 'stripes' | 'rings' | 'checker'
  primaryColor: THREE.ColorRepresentation
  secondaryColor: THREE.ColorRepresentation
  tertiaryColor?: THREE.ColorRepresentation
}

function colorMap(pixels: Uint8Array, width: number, height: number) {
  const map = new THREE.DataTexture(pixels, width, height)
  map.colorSpace = THREE.SRGBColorSpace
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.needsUpdate = true
  return map
}

function canopyFabric(options: ParachuteClusterOptions) {
  const width = GORES * 16, height = 128
  const pixels = new Uint8Array(width * height * 4)
  const colors = [options.primaryColor, options.secondaryColor]
  if (options.tertiaryColor !== undefined) colors.push(options.tertiaryColor, options.secondaryColor)
  const palette = colors.map(value => new THREE.Color(value).convertLinearToSRGB())
  for (let y = 0; y < height; y++) {
    const band = Math.floor(6 * y / height)
    for (let x = 0; x < width; x++) {
      const gore = Math.floor(x / 16)
      const stripe = Math.floor(gore / 2)
      const channel = options.pattern === 'rings' ? band : options.pattern === 'checker' ? stripe + band : stripe
      const color = palette[channel % palette.length]!
      // 拼缝压暗，伞裙、泄压孔及横向补强带保留窄织边。
      const edge = x % 16
      const seam = Math.min(edge, 16 - edge) < 1 || y < 2 || y > height - 4 || y % 32 === 0
      const shade = (seam ? 0.78 : 0.97) + 0.024 * Math.sin(edge / 16 * Math.PI)
      const i = 4 * (y * width + x)
      pixels[i] = 255 * color.r * shade
      pixels[i + 1] = 255 * color.g * shade
      pixels[i + 2] = 255 * color.b * shade
      pixels[i + 3] = 255
    }
  }
  const map = colorMap(pixels, width, height)
  map.wrapS = THREE.RepeatWrapping
  return new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, roughness: 0.92 })
}

/** 每副伞共享单位伞衣和单位伞绳。局部原点为吊点，+Y 朝伞冠。 */
export function createParachuteCluster(options: ParachuteClusterOptions) {
  const { canopyCount, canopyRadius, riserLength } = options
  if (!Number.isInteger(canopyCount) || canopyCount < 1 || !(canopyRadius > 0) || !(riserLength > 0)) {
    throw new RangeError('伞数须为正整数，伞半径和吊绳长度须为正数')
  }

  const steps = GORES * 4, rows = 12
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [], cords: number[] = []
  for (let j = 0; j <= rows; j++) {
    const t = j / rows
    // 从顶部小泄压孔走到伞裙。每片伞幅中间鼓起，边绳接在凹下的拼缝上。
    const polar = 0.07 + t * (Math.PI / 2 - 0.07)
    const radial = Math.sin(polar)
    for (let i = 0; i <= steps; i++) {
      const a = TAU * i / steps
      const lobe = (1 - Math.cos(a * GORES)) / 2
      const r = radial * (0.96 + 0.04 * lobe)
      const x = r * Math.sin(a), z = r * Math.cos(a)
      const y = 0.60 * Math.cos(polar) + 0.066 * lobe * radial ** 4
      positions.push(x, y, z)
      uvs.push(i / steps, t)
      if (j === rows && i < steps && i % 8 === 0) cords.push(0, 0, 0, x, 1, z)
      if (j === rows || i === steps) continue
      const a0 = j * (steps + 1) + i, b0 = a0 + steps + 1
      indices.push(a0, b0, a0 + 1, a0 + 1, b0, b0 + 1)
    }
  }
  const dome = new THREE.BufferGeometry()
  dome.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  dome.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  dome.setIndex(indices)
  dome.computeVertexNormals()
  const rigging = new THREE.BufferGeometry()
  rigging.setAttribute('position', new THREE.Float32BufferAttribute(cords, 3))
  const fabric = canopyFabric(options)
  const thread = new THREE.LineBasicMaterial({ color: 0xd3c9b7, transparent: true, opacity: 0.72, depthWrite: false })
  const object = new THREE.Group()
  const wind = new THREE.Group()
  object.add(wind)
  const rigs = Array.from({ length: canopyCount }, (_, i) => {
    const azimuth = i * TAU / canopyCount + Math.PI / 6
    const canopy = new THREE.Mesh(dome, fabric)
    const lines = new THREE.LineSegments(rigging, thread)
    canopy.name = 'canopy-' + i
    lines.name = 'lines-' + i
    lines.matrixAutoUpdate = false
    wind.add(canopy, lines)
    return { canopy, lines, azimuth }
  })
  // 相邻伞中心弦长为 2.16R，任意伞数均留出裙边间隙。
  const spread = canopyCount === 1 ? 0 : 1.08 * canopyRadius / Math.sin(Math.PI / canopyCount)

  function update(inflation: number, timeS: number) {
    const extension = smoothstep(inflation, 0, 0.28)
    const fill = smoothstep(inflation, 0.23, 1)
    const width = canopyRadius * (0.055 * extension + 0.945 * fill)
    // 先抽出细长伞包，拉紧吊绳后才横向鼓满。
    const depth = canopyRadius * (0.42 * extension + 0.58 * fill)
    object.visible = inflation > 0
    wind.rotation.set(0.022 * extension * Math.sin(timeS * 0.64), 0, 0.027 * extension * Math.sin(timeS * 0.47))
    for (const { canopy, lines, azimuth } of rigs) {
      const radius = spread * (0.055 * extension + 0.945 * fill)
      const x = radius * Math.cos(azimuth), z = radius * Math.sin(azimuth)
      const y = riserLength * extension * (1 + 0.012 * fill * Math.sin(0.72 * timeS + azimuth))
      canopy.scale.set(width, depth, width)
      canopy.position.set(x, y, z)
      // 单位绳束的顶端位于 y=1；剪切使伞缘跟随伞衣，绳束底端始终固定在吊点。
      lines.matrix.set(width, x, 0, 0, 0, y, 0, 0, 0, z, width, 0, 0, 0, 0, 1)
      lines.matrixWorldNeedsUpdate = true
    }
  }
  update(0, 0)
  return {
    object, update,
    dispose() {
      dome.dispose()
      rigging.dispose()
      fabric.map!.dispose()
      fabric.dispose()
      thread.dispose()
    },
  }
}

// (高度, 半径)，舱底原点，窗带沿钟形舱壁连续收拢。
const HULL = [
  [0.28, 1.82], [0.35, 1.875], [0.51, 1.883], [0.75, 1.858],
  [1.16, 1.805], [1.62, 1.726], [2.04, 1.63], [2.42, 1.52],
  [2.72, 1.40], [2.97, 1.27], [3.17, 1.12], [3.33, 0.96],
  [3.47, 0.74], [3.54, 0.54], [3.55, 0.38],
] as const

function hullRadius(y: number) {
  for (let i = 1; i < HULL.length; i++) {
    const [y1, r1] = HULL[i]!, [y0, r0] = HULL[i - 1]!
    if (y <= y1) return THREE.MathUtils.lerp(r0, r1, (y - y0) / (y1 - y0))
  }
  return HULL[HULL.length - 1]![1]
}

/** 按舱体经纬线铺圆角面片，窗框、玻璃和门缝贴合同一条母线。 */
function hullPanel(bottom: number, top: number, halfAngle: number, lift: number, corner = 0.13) {
  const nx = 12, ny = 24
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  for (let j = 0; j <= ny; j++) {
    const v = j / ny
    const y = THREE.MathUtils.lerp(bottom, top, v)
    const edge = Math.max(0, 1 - Math.min(v, 1 - v) / corner)
    const extent = halfAngle * (0.71 + 0.29 * Math.sqrt(1 - edge * edge))
    const r = hullRadius(y) + lift
    for (let i = 0; i <= nx; i++) {
      const u = i / nx, angle = (2 * u - 1) * extent
      positions.push(r * Math.sin(angle), y, r * Math.cos(angle))
      uvs.push(u, v)
      if (i === nx || j === ny) continue
      const a = j * (nx + 1) + i, b = a + nx + 1
      indices.push(a, a + 1, b, a + 1, b + 1, b)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function featherDecal() {
  const width = 160, height = 64
  const pixels = new Uint8Array(width * height * 4)
  // 按共享矢量轮廓扫描填充；透明像素也带墨色，缩小时羽片边缘干净。
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height * 0.28 - 0.104
    const crossings = featherScanline(v)
    let edge = 0
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width * 0.78 - 0.42
      while (edge < crossings.length && u >= crossings[edge]!) edge++
      const i = 4 * (width * y + x)
      pixels[i] = 22
      pixels[i + 1] = 77
      pixels[i + 2] = 145
      pixels[i + 3] = edge % 2 ? 255 : 0
    }
  }
  return colorMap(pixels, width, height)
}

export function createCrewCapsule() {
  const object = new THREE.Group()
  object.name = 'ns-capsule'
  const cabin = new THREE.Group()
  object.add(cabin)
  const white = new THREE.MeshStandardMaterial({ color: 0xf1f0e8, roughness: 0.62, metalness: 0.10 })
  const silver = new THREE.MeshStandardMaterial({ color: 0xb4bcc3, roughness: 0.34, metalness: 0.62 })
  const graphite = new THREE.MeshStandardMaterial({ color: 0x31353a, roughness: 0.88 })
  const blue = new THREE.MeshStandardMaterial({ color: 0x225595, roughness: 0.54 })
  const seal = new THREE.MeshStandardMaterial({ color: 0x4c555a, roughness: 0.72 })
  const glass = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.36, roughness: 0.19 })
  const decal = new THREE.MeshStandardMaterial({ map: featherDecal(), alphaTest: 0.38, roughness: 0.63 })

  function panel(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, angle = 0) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.rotation.y = angle
    cabin.add(mesh)
    return mesh
  }
  function lathe(name: string, profile: ReadonlyArray<readonly [number, number]>, material: THREE.Material) {
    return panel(name, new THREE.LatheGeometry(profile.map(([y, r]) => new THREE.Vector2(r, y)), 72), material)
  }

  lathe('ns-capsule-heat-shield', [[0.07, 0], [0.025, 0.52], [0, 1.10], [0.035, 1.55],
    [0.12, 1.79], [0.22, 1.885], [0.29, 1.90], [0.35, 1.87]], graphite)
  lathe('ns-capsule-interface-ring', [[0.265, 1.895], [0.278, 1.90], [0.31, 1.899], [0.325, 1.878]], silver)
  lathe('ns-capsule-hull', HULL, white)
  for (const [i, y] of [0.49, 0.55].entries()) {
    lathe('ns-capsule-pinstripe-' + i, [[y, hullRadius(y) + 0.007], [y + 0.021, hullRadius(y + 0.021) + 0.007]], blue)
  }

  const hatchAngle = Math.PI / 2
  panel('ns-capsule-hatch', hullPanel(0.61, 2.95, 0.476, 0.012), seal, hatchAngle)
  panel('ns-capsule-hatch-skin', hullPanel(0.63, 2.932, 0.466, 0.020), white, hatchAngle)
  panel('ns-capsule-hatch-latch', hullPanel(1.03, 1.13, 0.052, 0.031), silver, hatchAngle + 0.34)
  const frame = hullPanel(1.19, 2.76, 0.394, 0.038)
  const gasket = hullPanel(1.226, 2.72, 0.375, 0.047)
  const pane = hullPanel(1.25, 2.69, 0.360, 0.055)
  const uv = pane.getAttribute('uv'), tint = new THREE.Color(), sky = new THREE.Color(0x607a8c)
  const glassColors: number[] = []
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i), v = uv.getY(i)
    const reflected = 0.40 * v ** 2 + 0.46 * Math.exp(-((v - 0.54 - 0.32 * u) ** 2) / 0.006)
    tint.setHex(0x142b3a).lerp(sky, reflected)
    glassColors.push(tint.r, tint.g, tint.b)
  }
  pane.setAttribute('color', new THREE.Float32BufferAttribute(glassColors, 3))
  const feather = hullPanel(0.69, 1.095, 0.275, 0.030)
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI / 6 + i * TAU / 6
    panel('ns-window-frame-' + i, frame, silver, angle)
    panel('ns-window-gasket-' + i, gasket, graphite, angle)
    panel('ns-window-' + i, pane, glass, angle)
    if (i % 2 === 0) panel('ns-capsule-feather-' + i, feather, decal, angle)
  }

  lathe('ns-escape-cap', [[3.47, 0.70], [3.54, 0.68], [3.62, 0.62], [3.76, 0.49], [3.80, 0.45], [3.80, 0]], white)
  lathe('ns-chute-bay', [[3.797, 0.46], [3.826, 0.45], [3.826, 0]], graphite)
  lathe('ns-chute-anchor', [[3.82, 0.12], [3.92, 0.10], [3.94, 0.075], [3.94, 0]], silver)
  const cover = new THREE.Group()
  cover.name = 'ns-chute-cover'
  cabin.add(cover)
  const coverShape = [[0.465, 3.795], [0.435, 3.864], [0.32, 3.94], [0.19, 3.985], [0, 4]]
  const petal = new THREE.LatheGeometry(coverShape.map(([r, y]) => new THREE.Vector2(r, y)), 24, 0.014, TAU / 3 - 0.028)
  for (let i = 0; i < 3; i++) {
    const lid = new THREE.Mesh(petal, white)
    lid.rotation.y = i * TAU / 3
    cover.add(lid)
  }

  const drogue = createParachuteCluster({ canopyCount: 2, canopyRadius: 1.325, riserLength: 5.8,
    pattern: 'stripes', primaryColor: 0xfff4de, secondaryColor: 0xe67838 })
  const main = createParachuteCluster({ canopyCount: 3, canopyRadius: 5.8, riserLength: 13.5,
    pattern: 'stripes', primaryColor: 0x2862a9, secondaryColor: 0xf8f3e8, tertiaryColor: 0xc33f45 })
  drogue.object.name = 'ns-drogue'
  main.object.name = 'ns-main'
  for (const cluster of [drogue, main]) {
    cluster.object.position.y = 3.94
    object.add(cluster.object)
  }

  return {
    object,
    updateChutes(snapshot: CompanionSnapshot | null) {
      const flying = snapshot && snapshot.phase !== 'ATTACHED' && snapshot.phase !== 'TOUCHDOWN'
      const stages = flying ? snapshot.chuteState : []
      const time = snapshot?.state.t ?? 0
      drogue.update(stages.find(stage => stage.id === 'drogue')?.inflation ?? 0, time)
      main.update(stages.find(stage => stage.id === 'main')?.inflation ?? 0, time)
      cover.visible = !snapshot || snapshot.phase === 'ATTACHED' || snapshot.phase === 'COASTING'
    },
    dispose() {
      drogue.dispose()
      main.dispose()
      const geometries = new Set<THREE.BufferGeometry>()
      cabin.traverse(child => { if (child instanceof THREE.Mesh) geometries.add(child.geometry) })
      for (const geometry of geometries) geometry.dispose()
      decal.map!.dispose()
      for (const material of [white, silver, graphite, blue, seal, glass, decal]) material.dispose()
    },
  }
}

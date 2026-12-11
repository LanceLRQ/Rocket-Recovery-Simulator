import * as THREE from 'three'
import { LUNAR_FOOT_ANGLES, LUNAR_LANDER, LUNAR_LIDAR, LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import type { HazardMapGrid, LidarScanObservation, LunarCandidate, LunarRenderFrame } from '@/core/lunar/types'
import type { TerrainField } from '@/core/terrain'
import type { Vec3 } from '@/types'

export const LUNAR_HDA_LAYER = 1
const scanSegments = 25
const danger = new THREE.Color(0xf94b46)
const safe = new THREE.Color(0x38e6aa)
const caution = new THREE.Color(0xf2ad44)
const unknown = new THREE.Color(0x573974)

function hazardColor(grid: HazardMapGrid, i: number): THREE.Color {
  if (grid.occlusion[i] > 0.15 || !Number.isFinite(grid.elevation[i])) return unknown
  if (!grid.safe[i]) return danger
  if (grid.marginM[i] < 1 || grid.slopeRad[i] > 0.8 * LUNAR_LIMITS.slopeRad
    || grid.roughnessM[i] > 0.8 * LUNAR_LIMITS.roughnessM) return caution
  return safe
}

type GroundXY = [number, number]

function ring(x: number, y: number, radius: number, count: number, dashed = false): GroundXY[] {
  const points: GroundXY[] = []
  for (let i = 0; i < count; i++) {
    for (const end of [i, i + (dashed ? 0.63 : 1)]) {
      const angle = end * Math.PI * 2 / count
      points.push([x + radius * Math.cos(angle), y + radius * Math.sin(angle)])
    }
  }
  return points
}

export class HdaVisualizer {
  readonly object = new THREE.Group()
  private readonly sheet = new THREE.Mesh(new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.53, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    }))
  private readonly gridLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    color: 0xbbecf5, transparent: true, opacity: 0.20, depthWrite: false,
  }))
  private projectedSheet?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly projection = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    uniforms: {
      hazard: { value: null as THREE.DataTexture | null }, origin: { value: new THREE.Vector2() },
      mapSize: { value: new THREE.Vector2() }, spacing: { value: 1 }, lineEvery: { value: 1 },
      gridColor: { value: new THREE.Color(0xbbecf5) }, opacity: { value: 0.53 },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform vec2 origin;
      uniform float spacing;
      varying vec2 cell;
      void main() {
        cell = (vec2(position.x, -position.z) - origin) / spacing;
        gl_Position = projectionMatrix * (modelViewMatrix * vec4(position, 1.0));
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D hazard;
      uniform vec2 mapSize;
      uniform vec3 gridColor;
      uniform float lineEvery, opacity;
      varying vec2 cell;
      void main() {
        vec2 uv = (cell + 0.5) / mapSize;
        vec2 grid = cell / lineEvery;
        vec2 footprint = max(fwidth(grid), vec2(0.0001));
        vec2 distancePx = abs(fract(grid + 0.5) - 0.5) / footprint;
        vec2 gridLine = (1.0 - smoothstep(vec2(0.0), vec2(1.15), distancePx))
                      * (1.0 - smoothstep(vec2(0.15), vec2(0.5), footprint));
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) discard;
        #include <logdepthbuf_fragment>
        #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
          // Explicit fragment depth supersedes the rasterizer's polygon offset.
          gl_FragDepth = max(0.0, gl_FragDepth - 2.0 / 16777216.0);
        #endif
        vec3 color = texture2D(hazard, uv).rgb;
        gl_FragColor = vec4(mix(color, gridColor, 0.39 * max(gridLine.x, gridLine.y)), opacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })
  private readonly origin = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff5047 }))
  private readonly target = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x64ffd5 }))
  private readonly margin = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x87edb3 }))
  private readonly feet = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xf1ffe1 }))
  private readonly oldTarget = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xf0aa53 }))
  private readonly path = new THREE.Group()
  private readonly initialPathMaterial = new THREE.LineDashedMaterial({
    color: 0xffb35b, dashSize: 1.1, gapSize: 0.44,
  })
  private readonly revisedPathMaterial = new THREE.LineBasicMaterial({ color: 0x45e9ff })
  private readonly fanMaterial = new THREE.MeshBasicMaterial({
    color: 0x36c0fc, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  private readonly fanPositions = new THREE.BufferAttribute(new Float32Array((2 * scanSegments + 5) * 3), 3)
    .setUsage(THREE.DynamicDrawUsage)
  private readonly fan = new THREE.Mesh(new THREE.BufferGeometry(), this.fanMaterial)
  private readonly fanEdge = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    color: 0x74ddff, transparent: true, opacity: 0.52, depthWrite: false,
  }))
  private readonly cone = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
    color: 0x44c7da, transparent: true, opacity: 0.045, side: THREE.DoubleSide,
    forceSinglePass: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }))
  private readonly sweepBand = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
    color: 0x80fff1, transparent: true, opacity: 0.82, side: THREE.DoubleSide,
    forceSinglePass: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }))
  private readonly echoes = new THREE.Points(new THREE.BufferGeometry(),
    new THREE.PointsMaterial({ size: 0.23, color: 0xa4edff, transparent: true, opacity: 0.75, depthWrite: false }))
  private readonly scanTip = new THREE.Vector3()
  private readonly scanRay = new THREE.Vector3()
  private readonly attitude = new THREE.Quaternion()
  private terrain?: TerrainField
  private previousMap?: HazardMapGrid
  private previousTarget?: LunarCandidate
  private previousPath?: readonly Vec3[]
  private previousBreaks?: readonly number[]
  private previousScan?: LidarScanObservation

  constructor() {
    this.object.name = 'lunar-hda'
    this.origin.name = 'lunar-nominal-site'
    this.target.name = 'lunar-target'
    this.margin.name = 'lunar-safety-margin'
    this.feet.name = 'lunar-footpad-preview'
    this.oldTarget.name = 'lunar-superseded-target'
    this.cone.name = 'lunar-lidar-cone'
    this.sweepBand.name = 'lunar-lidar-sweep-band'
    this.sheet.name = 'lunar-hazard-overlay'
    this.gridLines.name = 'lunar-hazard-grid'
    this.gridLines.position.y = 0.015
    this.path.name = 'lunar-planned-divert'
    this.fan.name = 'lunar-lidar-fan'
    this.echoes.name = 'lunar-lidar-echoes'
    const triangleIndices: number[] = []
    const edgeIndices: number[] = []
    const bandIndices: number[] = []
    for (let i = 1; i <= scanSegments; i++) {
      if (i < scanSegments) {
        triangleIndices.push(0, i, i + 1)
        bandIndices.push(i, i + scanSegments, i + 1, i + 1, i + scanSegments, i + scanSegments + 1)
        edgeIndices.push(i, i + 1)
      }
      if ((i - 1) % 3 === 0) edgeIndices.push(0, i)
    }
    const coneIndices: number[] = []
    for (let corner = 0; corner < 4; corner++) {
      const a = 2 * scanSegments + 1 + corner, b = 2 * scanSegments + 1 + (corner + 1) % 4
      coneIndices.push(0, a, b)
      edgeIndices.push(0, a)
    }
    for (const [mesh, indices] of [[this.fan, triangleIndices], [this.cone, coneIndices],
      [this.sweepBand, bandIndices], [this.fanEdge, edgeIndices]] as const) {
      mesh.geometry.setAttribute('position', this.fanPositions).setIndex(indices)
      mesh.frustumCulled = false
    }
    this.sheet.renderOrder = 1
    this.gridLines.renderOrder = this.origin.renderOrder = this.target.renderOrder = this.path.renderOrder = 2
    this.sweepBand.renderOrder = this.feet.renderOrder = this.oldTarget.renderOrder = this.margin.renderOrder = 3
    this.object.add(this.sheet, this.gridLines, this.origin, this.target, this.margin, this.feet, this.oldTarget,
      this.path, this.fan, this.fanEdge, this.cone, this.sweepBand, this.echoes)
    for (const item of this.object.children) item.layers.set(LUNAR_HDA_LAYER)
    this.reset()
  }

  /** Borrow the original world-space terrain vertices and index, including all small rock facets. */
  setGroundGeometry(geometry: THREE.BufferGeometry): void {
    if (this.projectedSheet?.geometry === geometry) return
    if (this.projectedSheet) {
      this.projectedSheet.geometry = geometry
    } else {
      this.projectedSheet = new THREE.Mesh(geometry, this.projection)
      this.projectedSheet.name = 'lunar-projected-hazard-grid'
      this.projectedSheet.layers.set(LUNAR_HDA_LAYER)
      // Draw directly over opaque regolith, before transparent dust in front of it.
      this.projectedSheet.renderOrder = -1
      this.projectedSheet.visible = false
      this.object.add(this.projectedSheet)
    }
    this.sheet.visible = this.gridLines.visible = false
    this.previousMap = undefined
  }

  setGroundOpacity(opacity: number): void {
    const value = THREE.MathUtils.clamp(opacity, 0, 1)
    this.projection.uniforms.opacity.value = this.sheet.material.opacity = value
    this.gridLines.material.opacity = value * (0.20 / 0.53)
  }

  update(frame: LunarRenderFrame, terrain: TerrainField): void {
    const changed = terrain !== this.terrain
    if (changed) {
      this.terrain = terrain
      this.setLine(this.origin, [[-1.4, -1.4], [1.4, 1.4], [-1.4, 1.4], [1.4, -1.4]], terrain)
    }
    const { hazardMap, target, plannedPath, plannedPathBreaks, scan, scanStartedAt } = frame
    // On rewind the frame can legitimately display an older map, target, or no scan.
    if (hazardMap !== this.previousMap || changed) {
      this.previousMap = hazardMap
      if (hazardMap) this.drawHeatmap(terrain, hazardMap)
    }
    this.gridLines.visible = this.sheet.visible = Boolean(hazardMap) && !this.projectedSheet
    if (this.projectedSheet) this.projectedSheet.visible = Boolean(hazardMap)
    this.origin.visible = frame.phase !== 'APPROACH_DESCENT' || Boolean(hazardMap)

    if (target && (target !== this.previousTarget || changed)) {
      const points = ring(target.x, target.y, 0.85, 36)
      points.push(
        [target.x - 0.52, target.y], [target.x + 0.52, target.y],
        [target.x, target.y - 0.52], [target.x, target.y + 0.52],
      )
      this.target.material.color.copy(target.safe ? safe : caution)
      this.setLine(this.target, points, terrain)
      if (target.marginM > 0 && Number.isFinite(target.marginM)) {
        this.setLine(this.margin, ring(target.x, target.y, target.marginM, 64, true), terrain)
      }
      if (target.padResidualM !== undefined) {
        const pads: GroundXY[] = [[target.x, target.y],
          [target.x + 2.75 * Math.cos(target.yawRad), target.y + 2.75 * Math.sin(target.yawRad)]]
        for (const angle of LUNAR_FOOT_ANGLES) {
          const x = target.x + LUNAR_LANDER.footpadRadiusM * Math.cos(angle + target.yawRad)
          const y = target.y + LUNAR_LANDER.footpadRadiusM * Math.sin(angle + target.yawRad)
          pads.push(...ring(x, y, 0.23, 16))
        }
        this.setLine(this.feet, pads, terrain)
      }
    }
    this.previousTarget = target
    this.target.visible = Boolean(target)
    this.margin.visible = Boolean(target && target.marginM > 0 && Number.isFinite(target.marginM))
    this.feet.visible = target?.padResidualM !== undefined
    const breakIndex = plannedPathBreaks?.[0]
    const oldSite = breakIndex !== undefined ? plannedPath[breakIndex - 1] : undefined
    this.oldTarget.visible = Boolean(oldSite && target && Math.hypot(oldSite.x - target.x, oldSite.y - target.y) > 0.1)

    if (changed || plannedPath !== this.previousPath || plannedPathBreaks !== this.previousBreaks) {
      if (oldSite) this.setLine(this.oldTarget, ring(oldSite.x, oldSite.y, 1.45, 20, true), terrain)
      this.clearPath()
      const breaks = [0, ...plannedPathBreaks ?? [], plannedPath.length]
      for (let i = 0; i < breaks.length - 1; i++) {
        const points = plannedPath.slice(breaks[i], breaks[i + 1]).map(({ x, y, z }) => new THREE.Vector3(x, z + 0.2, -y))
        if (points.length < 2) continue
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
          i === 0 ? this.initialPathMaterial : this.revisedPathMaterial)
        line.name = 'lunar-divert-' + i
        line.layers.set(LUNAR_HDA_LAYER)
        if (i === 0) line.computeLineDistances()
        this.path.add(line)
      }
    }
    this.previousPath = plannedPath
    this.previousBreaks = plannedPathBreaks
    this.path.visible = plannedPath.length >= 2

    const elapsed = scanStartedAt === undefined ? Infinity : frame.t - scanStartedAt
    this.cone.visible = this.sweepBand.visible = this.fan.visible = this.fanEdge.visible = elapsed >= 0 && elapsed <= LUNAR_LIDAR.durationS
    if (this.fan.visible) {
      const sweep = Math.tan((elapsed / LUNAR_LIDAR.durationS - 0.5) * LUNAR_LIDAR.fovRad)
      const aperture = Math.tan(LUNAR_LIDAR.fovRad / 2)
      const { x, y, z } = frame.position
      this.scanTip.set(x, z, -y)
      this.fanPositions.setXYZ(0, x, z, -y)
      this.attitude.set(frame.attitude.x, frame.attitude.z, -frame.attitude.y, frame.attitude.w)
      // The leading row is the active beam. Its trailing edge and the four FOV corners share the same projection.
      for (let i = 0; i < 2 * scanSegments + 4; i++) {
        const corner = i - 2 * scanSegments
        const u = corner >= 0 ? (corner === 0 || corner === 3 ? -1 : 1)
          : 2 * (i % scanSegments) / (scanSegments - 1) - 1
        const v = corner >= 0 ? (corner < 2 ? -aperture : aperture)
          : i < scanSegments ? sweep : Math.max(-aperture, sweep - aperture * 0.058)
        const ray = this.scanRay.set(u * aperture, -1, -v).applyQuaternion(this.attitude)
        let slant = frame.altitudeM / -ray.y
        // Refine the ground intercept on slopes rather than projecting onto a horizontal plane.
        for (let step = 0; step < 2; step++) {
          const h = terrain.heightAt(x + ray.x * slant, y - ray.z * slant)
          slant = (z - h) / -ray.y
        }
        ray.multiplyScalar(slant).add(this.scanTip)
        this.fanPositions.setXYZ(i + 1, ray.x, terrain.heightAt(ray.x, -ray.z) + 0.16, ray.z)
      }
      this.fanPositions.needsUpdate = true
    }

    if (scan && scan !== this.previousScan) {
      const points: THREE.Vector3[] = []
      for (let i = 0; i < scan.returns.length; i += 3) {
        const sample = scan.returns[i]
        if (sample.flag === 'VALID' && sample.point) {
          const { x, y, z } = sample.point
          points.push(new THREE.Vector3(x, z + 0.12, -y))
        }
      }
      this.echoes.geometry.dispose()
      this.echoes.geometry = new THREE.BufferGeometry().setFromPoints(points)
    }
    this.previousScan = scan
    const echoAge = scan ? frame.t - scan.t - scan.durationS : Infinity
    this.echoes.visible = echoAge >= 0 && echoAge < 1.35
    if (this.echoes.visible) {
      const pulse = 0.5 + 0.5 * Math.cos(echoAge * 19)
      this.echoes.material.size = 0.14 + 0.16 * pulse
      this.echoes.material.opacity = (0.65 + 0.35 * pulse) * (1 - echoAge / 1.35)
    }
  }

  private setLine(line: THREE.LineSegments, points: readonly (readonly [number, number])[], terrain: TerrainField): void {
    const vertices: THREE.Vector3[] = []
    for (let i = 0; i < points.length; i += 2) {
      const [x0, y0] = points[i], [x1, y1] = points[i + 1]
      const segments = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.3))
      for (let j = 0; j < segments; j++) {
        for (const t of [j / segments, (j + 1) / segments]) {
          const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t
          vertices.push(new THREE.Vector3(x, terrain.heightAt(x, y) + 0.21, -y))
        }
      }
    }
    line.geometry.dispose()
    line.geometry = new THREE.BufferGeometry().setFromPoints(vertices)
  }

  private drawHeatmap(terrain: TerrainField, grid: HazardMapGrid): void {
    const { width, height, originX, originY, spacingM } = grid
    const lineEvery = Math.max(1, Math.round(1.8 / spacingM))
    if (this.projectedSheet) {
      // Store linear palette values directly; WebGL performs no sRGB conversion on data textures.
      const rgba = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        const color = hazardColor(grid, i)
        rgba[4 * i] = Math.round(color.r * 255)
        rgba[4 * i + 1] = Math.round(color.g * 255)
        rgba[4 * i + 2] = Math.round(color.b * 255)
        rgba[4 * i + 3] = 255
      }
      const texture = new THREE.DataTexture(rgba, width, height)
      texture.needsUpdate = true
      const uniforms = this.projection.uniforms
      uniforms.hazard.value?.dispose()
      uniforms.hazard.value = texture
      uniforms.origin.value.set(originX, originY)
      uniforms.mapSize.value.set(width, height)
      uniforms.spacing.value = spacingM
      uniforms.lineEvery.value = lineEvery
      return
    }

    const positions = new Float32Array(width * height * 3)
    const colors = new Float32Array(positions.length)
    const triangles: number[] = []
    const lines: number[] = []
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const i = row * width + col
        const x = originX + col * spacingM, y = originY + row * spacingM
        positions.set([x, terrain.heightAt(x, y) + 0.11, -y], i * 3)
        const color = hazardColor(grid, i)
        colors.set([color.r, color.g, color.b], i * 3)
        if (row < height - 1 && col < width - 1) {
          triangles.push(i, i + 1, i + width, i + 1, i + width + 1, i + width)
        }
        if (col < width - 1 && (row % lineEvery === 0 || row === height - 1)) lines.push(i, i + 1)
        if (row < height - 1 && (col % lineEvery === 0 || col === width - 1)) lines.push(i, i + width)
      }
    }
    this.sheet.geometry.dispose()
    this.gridLines.geometry.dispose()
    const vertices = new THREE.BufferAttribute(positions, 3)
    this.sheet.geometry = new THREE.BufferGeometry().setIndex(triangles)
      .setAttribute('position', vertices)
      .setAttribute('color', new THREE.BufferAttribute(colors, 3))
    this.gridLines.geometry = new THREE.BufferGeometry().setIndex(lines).setAttribute('position', vertices)
  }

  private clearPath(): void {
    for (const line of this.path.children) (line as THREE.Line).geometry.dispose()
    this.path.clear()
  }

  reset(): void {
    this.previousMap = this.previousTarget = this.previousPath = this.previousScan = undefined
    this.previousBreaks = undefined
    this.terrain = undefined
    for (const item of this.object.children) item.visible = false
  }

  dispose(): void {
    this.projection.uniforms.hazard.value?.dispose()
    this.projection.dispose()
    this.sheet.geometry.dispose()
    this.sheet.material.dispose()
    this.gridLines.geometry.dispose()
    this.gridLines.material.dispose()
    this.origin.geometry.dispose()
    this.origin.material.dispose()
    this.target.geometry.dispose()
    this.target.material.dispose()
    for (const item of [this.feet, this.margin, this.oldTarget, this.cone, this.sweepBand]) {
      item.geometry.dispose()
      item.material.dispose()
    }
    this.clearPath()
    this.initialPathMaterial.dispose()
    this.revisedPathMaterial.dispose()
    this.fan.geometry.dispose()
    this.fanMaterial.dispose()
    this.fanEdge.geometry.dispose()
    this.fanEdge.material.dispose()
    this.echoes.geometry.dispose()
    this.echoes.material.dispose()
    this.object.clear()
    this.object.removeFromParent()
  }
}

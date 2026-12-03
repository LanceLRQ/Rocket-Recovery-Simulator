import * as THREE from 'three'
import { ENVIRONMENT_INTENSITY } from './scene'
import { paintSurfaceMap, stainlessSteelTextures, type StainlessSteelOptions } from './textures'

const FACES = [0.25, 0.75] as const
const INK = '#101317'
const STEEL_ENV_INTENSITY = 1.38
type Paint = (ctx: CanvasRenderingContext2D, width: number, height: number) => void

function paintCanvas(width: number, height: number, paint: Paint): HTMLCanvasElement | null {
  if (typeof CanvasRenderingContext2D === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  paint(ctx, width, height)
  return canvas
}

function reliefMap(width: number, height: number, sample: (u: number, v: number) => number): THREE.DataTexture {
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data[y * width + x] = Math.round(sample((x + 0.5) / width, (y + 0.5) / height) * 255)
  }
  const map = new THREE.DataTexture(data, width, height, THREE.RedFormat)
  map.wrapS = THREE.RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = 8
  map.needsUpdate = true
  return map
}

function paintBooster(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  for (const u of FACES) {
    // 把立视图的轮廓展开到半圈圆柱 UV。翼尖靠近接缝，尾羽沿同一侧下掠。
    ctx.save()
    ctx.translate((u - 0.25) * width, 0)
    ctx.scale(width / 200, height / 493)
    ctx.fillStyle = '#d80c18'
    ctx.beginPath()
    ctx.moveTo(51.4, 20)
    ctx.bezierCurveTo(57, 22, 64, 29, 70, 48)
    ctx.bezierCurveTo(66, 46, 62.5, 44, 60, 42)
    ctx.bezierCurveTo(64, 51, 64, 61, 69, 68)
    ctx.bezierCurveTo(78, 73, 96, 80, 100, 103)
    ctx.bezierCurveTo(90, 95, 80, 90, 69.5, 86)
    ctx.bezierCurveTo(70, 124, 74, 175, 79, 211)
    ctx.bezierCurveTo(85, 246, 92, 285, 91, 321)
    ctx.bezierCurveTo(87, 296, 80, 262, 75, 226)
    ctx.bezierCurveTo(78, 253, 91, 313, 93, 351)
    ctx.bezierCurveTo(83, 321, 76, 253, 68, 219)
    ctx.bezierCurveTo(74, 253, 87, 337, 91, 378)
    ctx.bezierCurveTo(70, 309, 44, 212, 32, 141)
    ctx.bezierCurveTo(35, 117, 39, 98, 40.5, 85)
    ctx.bezierCurveTo(32, 82, 20, 76, 14, 71)
    ctx.bezierCurveTo(8, 85, 4, 110, 1, 126)
    ctx.bezierCurveTo(2, 99, 2, 63, 1, 39)
    ctx.bezierCurveTo(12, 49, 30, 54, 43.5, 57)
    ctx.bezierCurveTo(48, 45, 54, 32, 51.4, 20)
    ctx.closePath()
    ctx.fill()
    ctx.restore()

    ctx.save()
    ctx.translate(u * width, height * 0.724)
    ctx.rotate(Math.PI / 2)
    ctx.font = 'italic 900 100px Arial, sans-serif'
    const word = 'LANDSPACE'
    ctx.scale(height * 0.29 / ctx.measureText(word).width, width * 0.102 / 73)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = INK
    ctx.fillText(word, 0, 0)
    ctx.restore()
  }
}

function paintUpperStage(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.font = '900 100px "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = INK
  for (const u of FACES) {
    ctx.save()
    ctx.translate(u * width, height * 0.333)
    ctx.scale(width * 0.081 / 100, height * 0.115 / 100)
    ctx.fillText('朱', 0, 0)
    ctx.fillText('雀', 0, 273)
    ctx.restore()
  }
}

export function createZhuque3Livery(fairingDiameter: number, fairingHeight: number, boattailHeight: number, environment?: THREE.Texture) {
  const textures = new Set<THREE.Texture>()
  function canvasMap(canvas: HTMLCanvasElement | null, colorSpace: THREE.ColorSpace = THREE.SRGBColorSpace): THREE.CanvasTexture | null {
    if (!canvas) return null
    const map = new THREE.CanvasTexture(canvas)
    map.colorSpace = colorSpace
    map.anisotropy = 8
    textures.add(map)
    return map
  }

  function brushedSteel(options: StainlessSteelOptions, paint: Paint): THREE.MeshStandardMaterial {
    const brushed = stainlessSteelTextures({ ...options, polished: true })
    const { width, height } = brushed.map.image as { width: number; height: number }
    const decal = paintCanvas(width, height, paint)
    const map = decal ? paintSurfaceMap(brushed.map, ctx => ctx.drawImage(decal, 0, 0)) : brushed.map
    textures.add(brushed.map).add(brushed.roughnessMap).add(map)
    if (brushed.normalMap) textures.add(brushed.normalMap)
    // 油墨压低金属度，太阳高光扫过筒身时仍能辨认红翼与黑字。
    const metalnessMap = decal && canvasMap(paintCanvas(width, height, (ctx, w, h) => {
      ctx.drawImage(decal, 0, 0)
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = '#101010'
      ctx.fillRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, w, h)
    }), THREE.NoColorSpace)
    const material = new THREE.MeshStandardMaterial({
      map, roughnessMap: brushed.roughnessMap, normalMap: brushed.normalMap ?? null, metalnessMap,
      normalScale: new THREE.Vector2(0.32, 0.36), metalness: 0.9, roughness: 0.32,
      envMap: environment ?? null, envMapIntensity: STEEL_ENV_INTENSITY,
    })
    if (environment) {
      // 独立环境贴图仍与场景同步调光，包括夜间模式和分屏。
      material.onBeforeRender = (_renderer, scene) => {
        material.envMapIntensity = STEEL_ENV_INTENSITY * scene.environmentIntensity / ENVIRONMENT_INTENSITY
      }
    }
    return material
  }

  const hull = brushedSteel({ height: 1536, rings: 16, seamColumns: 2, seed: 303 }, paintBooster)
  const upper = brushedSteel({ height: 512, rings: 3, seamColumns: 2, seed: 304 }, paintUpperStage)
  const white = new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.42, metalness: 0.05 })
  const fairing = white.clone()
  const boattailV = boattailHeight / fairingHeight
  const fairingRibs = reliefMap(576, 128, (u, v) => {
    const length = THREE.MathUtils.smoothstep(v, 0, 0.012) * (1 - THREE.MathUtils.smoothstep(v, boattailV - 0.015, boattailV))
    return length * (0.5 + 0.5 * Math.cos(2 * Math.PI * 72 * u)) ** 2
  })
  textures.add(fairingRibs)
  fairing.bumpMap = fairingRibs
  fairing.bumpScale = 0.028
  fairing.map = canvasMap(paintCanvas(1024, 768, (ctx, width, height) => {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    const flagWidth = width * 0.165
    const flagHeight = height * (0.165 * Math.PI * fairingDiameter / 1.5) / fairingHeight
    const stars = [[5, 5, 3], [10, 2, 1], [12, 4, 1], [12, 7, 1], [10, 9, 1]] as const
    const innerRadiusRatio = (3 - Math.sqrt(5)) / 2
    for (const u of FACES) {
      ctx.save()
      ctx.translate(u * width - flagWidth / 2, height * 0.492)
      ctx.scale(flagWidth / 30, flagHeight / 20)
      ctx.fillStyle = '#de2910'
      ctx.fillRect(0, 0, 30, 20)
      ctx.fillStyle = '#ffde00'
      for (const [x, y, r] of stars) {
        const start = r === 3 ? -Math.PI / 2 : Math.atan2(5 - y, 5 - x)
        ctx.beginPath()
        for (let i = 0; i < 10; i++) {
          const angle = start + i * Math.PI / 5
          const radius = i % 2 === 0 ? r : r * innerRadiusRatio
          const px = x + radius * Math.cos(angle)
          const py = y + radius * Math.sin(angle)
          if (i === 0) ctx.moveTo(px, py)
          else ctx.lineTo(px, py)
        }
        ctx.closePath()
        ctx.fill()
      }
      ctx.restore()
    }
  }))

  const interstage = white.clone()
  interstage.map = canvasMap(paintCanvas(512, 384, (ctx, width, height) => {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.font = '900 100px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = INK
    for (const u of FACES) {
      for (const [glyph, v] of [['Z', 0.17], ['Q', 0.35], ['-', 0.515], ['3', 0.665]] as const) {
        ctx.save()
        ctx.translate(u * width, v * height)
        ctx.scale(width * 0.062 / 100, height * 0.175 / 100)
        ctx.fillText(glyph, 0, 0)
        ctx.restore()
      }
    }
  }))

  const strakeRibs = reliefMap(64, 256, (u, v) => {
    const rib = (0.5 + 0.5 * Math.cos(2 * Math.PI * 8 * v)) ** 18
    const spine = (0.5 + 0.5 * Math.cos(2 * Math.PI * (u - 0.14))) ** 42
    return 0.8 * rib + 0.2 * spine
  })
  textures.add(strakeRibs)
  const strake = new THREE.MeshStandardMaterial({ color: 0x555e69, metalness: 0.54, roughness: 0.55, bumpMap: strakeRibs, bumpScale: 0.055 })
  return { hull, upper, white, fairing, interstage, strake, textures }
}

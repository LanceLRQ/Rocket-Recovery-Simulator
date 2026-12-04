import * as THREE from 'three'
import { falcon9LegShellHalfWidth } from './rocketGeometry'
import { paintSurfaceMap } from './textures'

// 正反面朝 ±z。走线槽朝 ±x，在圆柱 UV 的 0.25 与 0.75。
const FACES = [0, 0.5]
const INK = '#073257'

// 字母沿箭身直立排布，以同一宽体字骨绘制。X 的右上笔画继续延伸成飞掠弧线。
const SPACEX_GLYPHS = [
  'M96 0H22C7 0 0 7 0 20v6c0 12 7 18 22 18h54c6 0 8 2 8 6s-2 6-8 6H8L0 68h78c16 0 23-7 23-20v-3c0-11-7-17-23-17H25c-6 0-8-2-8-7s2-7 8-7h63Z',
  'M0 0h75c19 0 26 7 26 22s-7 22-26 22H18v24H0V32h73c7 0 10-3 10-10s-3-9-10-9H0Z',
  'M48 0h12l43 68H82L44 7ZM29 40h36l9 14H20Z',
  'M100 0H25C7 0 0 7 0 23v22c0 16 7 23 25 23h68l7-13H27c-7 0-10-4-10-11V24c0-8 3-11 10-11h65Z',
  'M0 0h101l-8 13H0Zm0 27h85l-8 13H18v15h83l-8 13H0Z',
  'M1 0h22l80 68H80ZM0 68C51 25 109-21 193-28 130-12 71 34 22 68Z',
]

export function falcon9HullMap(base: THREE.DataTexture, radius: number, length: number, skirtHeight: number): THREE.Texture {
  return paintSurfaceMap(base, (ctx, width, height) => {
    const circumference = 2 * Math.PI * radius
    ctx.scale(width / circumference, height / length)

    const skirtTop = length - skirtHeight
    ctx.fillStyle = '#151619'
    ctx.fillRect(0, skirtTop, circumference, skirtHeight)
    ctx.fillStyle = '#26282c'
    ctx.fillRect(0, skirtTop, circumference, 0.044)
    ctx.fillRect(0, length - 0.27, circumference, 0.038)
    for (let i = 0; i < 8; i++) {
      const x = (i + 0.5) * circumference / 8
      ctx.strokeStyle = '#292b2e'
      ctx.lineWidth = 0.023
      ctx.strokeRect(x - 0.28, skirtTop + 0.20, 0.56, 0.57)
      ctx.fillRect(x - 0.34, skirtTop + 0.12, 0.034, 1.26)
    }

    const glyphs = SPACEX_GLYPHS.map(path => new Path2D(path))
    for (const u of FACES) {
      // 跨 UV 接缝的正面重复绘制相邻半圈，保持徽标、旗帜与弧尾完整。
      for (const face of u === 0 ? [0, 1] : [u]) {
        const center = face * circumference
        ctx.save()
        ctx.translate(center - 0.87, 1.22)
        ctx.scale(0.0174, 0.0174)
        ctx.fillStyle = '#b42b38'
        ctx.fill(new Path2D('M0 0C15 17 34 22 58 21c18-1 33 6 42 19-16-8-29-9-45-7C31 35 10 21 0 0Z'))
        ctx.fillStyle = INK
        ctx.fill(new Path2D('M10 11C33 29 47 30 69 29 45 39 26 32 10 11ZM25 44h31l-2 7H34l-2 6h16l-2 7H30l-4 12H15ZM62 44h19c8 0 11 4 9 10l-4 13c-2 6-6 9-13 9H54l2-7h16c3 0 4-1 5-4l1-3H63c-7 0-10-3-8-9l1-3c1-4 3-6 6-6Zm6 7c-2 0-3 1-4 3l-1 2h17l1-3c0-1 0-2-2-2Z'), 'evenodd')
        ctx.restore()

        const flagHeight = 0.84
        const flagWidth = 1.9 * flagHeight
        const stripe = flagHeight / 13
        const unionWidth = flagWidth * 0.4
        const unionHeight = stripe * 7
        ctx.save()
        ctx.translate(center - flagWidth / 2, 4.05)
        for (let i = 0; i < 13; i++) {
          ctx.fillStyle = i % 2 ? '#fff' : '#b31942'
          ctx.fillRect(0, i * stripe, flagWidth, stripe)
        }
        ctx.fillStyle = '#0a3161'
        ctx.fillRect(0, 0, unionWidth, unionHeight)
        ctx.fillStyle = '#fff'
        ctx.beginPath()
        for (let row = 1; row <= 9; row++) {
          for (let col = row % 2 ? 1 : 2; col < 12; col += 2) {
            for (let i = 0; i < 10; i++) {
              const angle = -Math.PI / 2 + i * Math.PI / 5
              const r = flagHeight * 0.0616 / 2 * (i % 2 ? (3 - Math.sqrt(5)) / 2 : 1)
              const x = unionWidth * col / 12 + r * Math.cos(angle)
              const y = unionHeight * row / 10 + r * Math.sin(angle)
              if (i === 0) ctx.moveTo(x, y)
              else ctx.lineTo(x, y)
            }
            ctx.closePath()
          }
        }
        ctx.fill()
        ctx.restore()

        for (const [i, glyph] of glyphs.entries()) {
          ctx.save()
          ctx.translate(center - 0.59, 10.65 + i * 1.48)
          ctx.scale(0.0118, 0.0101)
          ctx.fillStyle = INK
          ctx.fill(glyph)
          ctx.restore()
        }
      }
    }

    // 浅色检修口边缘和紧固点，沿腿间箭体面分布。
    for (const u of [0.045, 0.455, 0.545, 0.955]) {
      const x = u * circumference
      ctx.strokeStyle = '#d9dcdd'
      ctx.lineWidth = 0.018
      ctx.strokeRect(x - 0.13, length - 13.7, 0.26, 0.60)
      ctx.fillStyle = '#a5aab0'
      ctx.fillRect(x - 0.01, length - 13.22, 0.02, 0.048)
    }
  })
}

export function falcon9FairingMap(base: THREE.DataTexture): THREE.Texture {
  return paintSurfaceMap(base, (ctx, width, height) => {
    ctx.fillStyle = '#b8bfc4'
    ctx.fillRect(0, height * 0.982, width, 1.4)
    for (const u of [0.08, 0.58]) {
      const x = u * width
      const y = height * 0.65
      ctx.strokeStyle = '#c0c4c7'
      ctx.lineWidth = 0.7
      ctx.strokeRect(x - 2.2, y - 2.5, 4.4, 7.5)
      ctx.fillStyle = '#495057'
      ctx.fillRect(x - 0.84, y - 1, 1.68, 1.7)
      ctx.fillRect(x - 0.84, y + 2, 1.68, 1.7)
    }
  })
}

/** 把四片收起外壳的切向宽度投影到圆柱 UV，记录其遮住的白漆。 */
export function falcon9LegShadowMap(radius: number, length: number, rootHeight: number, shellLength: number, firstLegU: number): THREE.DataTexture {
  const width = 512
  const height = 256
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const t = ((y + 0.5) / height * length - rootHeight) / shellLength
    if (t < 0 || t > 1) continue
    const halfWidth = Math.atan2(falcon9LegShellHalfWidth(t), radius) / (2 * Math.PI)
    for (let x = 0; x < width; x++) {
      const leg = ((x + 0.5) / width - firstLegU) * 4
      const distance = Math.abs(leg - Math.round(leg)) / 4
      data[y * width + x] = Math.round(255 * (1 - THREE.MathUtils.smoothstep(distance, halfWidth - 0.002, halfWidth + 0.002)))
    }
  }
  const map = new THREE.DataTexture(data, width, height, THREE.RedFormat)
  map.wrapS = THREE.RepeatWrapping
  map.minFilter = THREE.LinearFilter
  map.magFilter = THREE.LinearFilter
  map.needsUpdate = true
  return map
}

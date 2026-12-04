import * as THREE from 'three'
import { canvasColorMap, hash2, tileableNoiseTexture } from './textures'

const WHITE = 0xf4f3ee
const RED = '#d71126'
const BLUE = '#06477e'
const FACES = [0.25, 0.75]
const FONT = 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif'

function paintShell(ctx: CanvasRenderingContext2D, w: number, h: number, seams: readonly number[]): void {
  ctx.fillStyle = '#f4f3ee'
  ctx.fillRect(0, 0, w, h)
  for (let i = 0; i < 1700; i++) {
    const grain = hash2(i, 12, 10)
    ctx.fillStyle = grain < 0.47 ? '#69788b08' : '#ffffff37'
    ctx.fillRect(hash2(i, 52, 10) * w, hash2(i, 92, 10) * h, 1 + grain * 5, 1 + grain * 31)
  }
  for (const seam of seams) {
    ctx.fillStyle = '#afb9bd'
    ctx.fillRect(0, h * seam, w, 1.6)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, h * seam + 2, w, 1.1)
  }
}

function star(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, angle: number): void {
  ctx.beginPath()
  for (let i = 0; i < 10; i++) {
    const a = angle + i * Math.PI / 5
    const r = radius * (i % 2 === 0 ? 1 : 0.382)
    const px = x + r * Math.cos(a)
    const py = y + r * Math.sin(a)
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
  ctx.fill()
}

export function createCZ10BLivery() {
  const hullMap = canvasColorMap(1024, 2048, WHITE, (ctx, w, h) => {
    paintShell(ctx, w, h, [0.11, 0.31, 0.48, 0.65, 0.8, 0.945])
    ctx.fillStyle = '#dfe2df'
    ctx.fillRect(0, h * 0.825, w, h * 0.045)
    ctx.fillStyle = '#c0c6c6'
    ctx.fillRect(0, h * 0.87, w, 2)
    ctx.textAlign = 'center'
    for (const u of FACES) {
      const x = u * w
      ctx.fillStyle = RED
      ctx.font = `italic 900 157px ${FONT}`
      ctx.fillText('10', x - 4, 397)
      ctx.strokeStyle = RED
      ctx.lineWidth = 9
      ctx.beginPath()
      ctx.moveTo(x - 106, 399)
      ctx.bezierCurveTo(x - 42, 438, x + 78, 367, x + 112, 318)
      ctx.stroke()
      ctx.font = `bold 25px ${FONT}`
      ctx.fillText('LONG MARCH', x, 451)

      ctx.strokeStyle = BLUE
      ctx.lineWidth = 5
      ctx.beginPath()
      ctx.arc(x, 622, 60, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = BLUE
      ctx.beginPath()
      ctx.moveTo(x, 575)
      ctx.lineTo(x + 35, 630)
      ctx.lineTo(x, 616)
      ctx.lineTo(x - 35, 630)
      ctx.closePath()
      ctx.fill()
      ctx.font = `bold 23px ${FONT}`
      ctx.fillText('CASC', x, 655)
      ctx.font = `900 90px ${FONT}`
      for (const [i, glyph] of [...'中国航天'].entries()) ctx.fillText(glyph, x, 825 + i * 116)
    }
  })

  const upperMap = canvasColorMap(1024, 1024, WHITE, (ctx, w, h) => {
    paintShell(ctx, w, h, [0.04, 0.48, 0.92])
    for (const u of FACES) {
      ctx.save()
      ctx.translate(u * w - 220, 110)
      ctx.fillStyle = RED
      // 飞龙剪影以分岔角、扬鬃和回扫的尾焰连成一笔。
      ctx.beginPath()
      ctx.moveTo(4, 339)
      ctx.bezierCurveTo(96, 308, 63, 225, 157, 193)
      ctx.bezierCurveTo(225, 167, 285, 224, 335, 153)
      ctx.lineTo(303, 129)
      ctx.lineTo(335, 128)
      ctx.lineTo(320, 84)
      ctx.lineTo(365, 108)
      ctx.lineTo(390, 64)
      ctx.lineTo(388, 113)
      ctx.lineTo(434, 146)
      ctx.lineTo(410, 169)
      ctx.lineTo(378, 158)
      ctx.bezierCurveTo(403, 226, 340, 288, 273, 272)
      ctx.bezierCurveTo(216, 253, 199, 242, 174, 281)
      ctx.bezierCurveTo(136, 334, 118, 360, 4, 339)
      ctx.closePath()
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(20, 397)
      ctx.bezierCurveTo(125, 387, 150, 296, 219, 303)
      ctx.bezierCurveTo(278, 312, 318, 343, 366, 312)
      ctx.bezierCurveTo(277, 398, 247, 332, 190, 352)
      ctx.bezierCurveTo(133, 387, 106, 415, 20, 397)
      ctx.fill()
      ctx.fillStyle = '#fff7e9'
      ctx.beginPath()
      ctx.ellipse(386, 137, 6, 3, -0.29, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = RED
      ctx.textAlign = 'center'
      ctx.font = `900 59px ${FONT}`
      ctx.fillText('中国火箭', 220, 620)
      ctx.font = `bold 33px ${FONT}`
      ctx.fillText('CHINAROCKET', 220, 671)
      ctx.restore()
    }
  })

  const fairingMap = canvasColorMap(1024, 1024, WHITE, (ctx, w, h) => {
    paintShell(ctx, w, h, [0.16, 0.55, 0.88, 0.972])
    for (const seam of [0, 0.5, 1]) {
      ctx.fillStyle = '#a9b2b8'
      ctx.fillRect(w * seam - 1.3, 0, 2.6, h)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(w * seam + 1.3, 0, 1.5, h)
      for (let y = 80; y < h; y += 47) {
        ctx.fillStyle = '#9ba5a7'
        ctx.fillRect(w * seam + 4, y, 2.5, 5)
        ctx.fillRect(w * seam - 6, y, 2.5, 5)
      }
    }
    for (const u of FACES) {
      const x = u * w
      const y = h * 0.59
      ctx.fillStyle = '#de1726'
      ctx.fillRect(x - 91, y, 182, 118)
      ctx.fillStyle = '#ffe256'
      star(ctx, x - 60, y + 33, 18, -Math.PI / 2)
      for (const [dx, dy] of [[50, 14], [63, 24], [63, 42], [50, 53]] as const) {
        star(ctx, x - 91 + dx, y + dy, 6, Math.atan2(33 - dy, 31 - dx))
      }
      ctx.fillStyle = '#181d21'
      ctx.font = `bold 49px ${FONT}`
      ctx.textAlign = 'center'
      ctx.fillText('CHN', x, y + 182)
    }
  })

  const hull = new THREE.MeshStandardMaterial({ map: hullMap, roughness: 0.44, metalness: 0.12 })
  const soot = { value: 0 }
  const noise = tileableNoiseTexture({ size: 128, seed: 107 })
  hull.onBeforeCompile = shader => {
    shader.uniforms.uCZ10BSoot = soot
    shader.uniforms.uCZ10BNoise = { value: noise }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uCZ10BSoot;\nuniform sampler2D uCZ10BNoise;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float streak = texture2D(uCZ10BNoise, vMapUv * vec2(7.0, 0.30)).b;
        float sootBlotch = texture2D(uCZ10BNoise, vMapUv * vec2(1.8, 0.7)).g;
        float sootEdge = 1.0 - smoothstep(0.24, 0.59, vMapUv.y + 0.16 * (sootBlotch - 0.5));
        float sootMask = sootEdge * uCZ10BSoot * (0.36 + 0.57 * streak);
        vec3 stainedPaint = diffuseColor.rgb * vec3(0.29, 0.24, 0.21);
        diffuseColor.rgb = mix(diffuseColor.rgb, stainedPaint, sootMask);
      `)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.88, sootMask);')
  }
  return {
    hull,
    upper: new THREE.MeshStandardMaterial({ map: upperMap, roughness: 0.46, metalness: 0.10 }),
    fairing: new THREE.MeshStandardMaterial({ map: fairingMap, roughness: 0.4, metalness: 0.10 }),
    soot,
    textures: [hullMap, upperMap, fairingMap, noise],
  }
}

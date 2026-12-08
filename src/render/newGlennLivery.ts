import * as THREE from 'three'
import { hash2, tileableNoiseTexture } from './textures'

// 七行五列的字模，按箭身轴向从尾向头排字，正反两面都能正常阅读。
const LETTERS: Record<string, readonly number[]> = {
  B: [30, 17, 17, 30, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], G: [14, 17, 16, 23, 17, 17, 14],
  I: [14, 4, 4, 4, 4, 4, 14], L: [16, 16, 16, 16, 16, 16, 31],
  N: [17, 25, 25, 21, 19, 19, 17], O: [14, 17, 17, 17, 17, 17, 14],
  R: [30, 17, 17, 30, 20, 18, 17], U: [17, 17, 17, 17, 17, 17, 14],
  W: [17, 17, 17, 21, 21, 27, 17],
}

// 羽轴从左下伸出，羽片沿右上方向收尖。轮廓中的缺口在远景仍可辨认。
const FEATHER = [
  [-0.40,-0.092], [-0.31,-0.058], [-0.30,-0.034], [-0.26,-0.015], [-0.27,-0.044],
  [-0.22,0.008], [-0.17,0.026], [-0.19,-0.01], [-0.13,0.044], [-0.07,0.059],
  [-0.10,0.02], [-0.035,0.071], [0.06,0.093], [0.035,0.055], [0.11,0.105],
  [0.215,0.124], [0.29,0.157], [0.335,0.143], [0.337,0.115], [0.306,0.082],
  [0.234,0.047], [0.138,0.009], [0.158,0.034], [0.077,-0.006], [-0.018,-0.033],
  [0.008,-0.012], [-0.09,-0.048], [-0.20,-0.062], [-0.285,-0.063],
] as const

/** CylinderGeometry 的 UV 原点位于 +Z。每半圈重复一次，跨接缝的图案连续。 */
function shellMap(section: 'hull' | 'upper' | 'fairing' | 'interstage' | 'skirt', height: number, rings: number) {
  const tps = section === 'skirt' || section === 'interstage'
  const width = section === 'hull' || tps ? 1024 : 512
  const half = width / 2
  const pixels = new Uint8Array(width * height * 4)
  const row = new Uint32Array(half)
  const columns = tps ? 8 : 2
  const bronze = section === 'skirt'
    ? [0x4b4035, 0x514436, 0x594936, 0x484035, 0x554839]
    : [0x8a7656, 0x867053, 0x958263, 0x807357, 0x907c60]
  const navy = 0x213454
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height
    const tileY = Math.floor(v * rings)
    const ring = Math.abs(v * rings - Math.round(v * rings)) * height / rings
    const featherCuts: number[] = []
    if (section === 'upper') {
      for (let i = 0; i < FEATHER.length; i++) {
        const [x0, y0] = FEATHER[i]!, [x1, y1] = FEATHER[(i + 1) % FEATHER.length]!
        const h = v - 0.49
        if ((y0 > h) !== (y1 > h)) featherCuts.push(x0 + (x1 - x0) * (h - y0) / (y1 - y0))
      }
      featherCuts.sort((a, b) => a - b)
    }
    for (let x = 0; x < half; x++) {
      const u = (x + 0.5) / half
      const face = u < 0.5 ? u : u - 1
      const cell = u * columns + (tps && tileY % 2 ? 0.32 : 0)
      const seam = Math.abs(cell - Math.round(cell)) * half / columns
      let color = 0xf5f4ef
      let shade = 0.995 + hash2(x, y, 736) * 0.01
      if (tps) {
        const tile = Math.floor(cell) % columns
        color = bronze[Math.floor(hash2(tile, tileY, 236) * bronze.length)]!
        // 织物肌理、瓦边压痕与窄缝，尺度小于单块防热瓦。
        shade += 0.012 * Math.sin(x * 1.65) + 0.012 * Math.sin(y * 1.58) + 0.02 * hash2(x >> 2, y >> 2, 37)
        if (seam < 0.64 || ring < 0.60) color = section === 'skirt' ? 0x40362d : 0x635042
        else if (seam < 1.4 || ring < 1.3) shade += 0.045
      } else {
        if (ring < 0.85 || (section === 'fairing' && seam < 0.65)) shade -= section === 'hull' ? 0.035 : 0.1
        if (section === 'fairing' && v < 0.037 && v > 0.028 && x % 12 < 2) color = 0x655f59
        if (section === 'hull' && v < 0.058 && v < 0.032 + 0.026 * Math.cos(Math.PI * face) ** 2) {
          color = 0x203f70
          // 弧带中央的细小银白羽梗。
          const t = (face + 0.073) / 0.128
          if (t > 0 && t < 1 && Math.abs(v - 0.022 - 0.015 * t) < 0.0035 * Math.sin(Math.PI * t)) color = 0xe1e4df
        }
        for (let i = 0; i < featherCuts.length; i += 2) {
          if (face >= featherCuts[i]! && face < featherCuts[i + 1]!) color = 0x373b42
        }
      }
      const r = Math.round((color >>> 16) * shade), g = Math.round(((color >>> 8) & 255) * shade)
      row[x] = (r << 16) | (g << 8) | Math.round((color & 255) * shade)
    }
    for (let x = 0; x < half; x++) {
      const i = (width * y + x) * 4, color = row[x]!
      pixels[i] = color >>> 16
      pixels[i + 1] = color >>> 8
      pixels[i + 2] = color
      pixels[i + 3] = 255
    }
    const start = width * y * 4
    pixels.copyWithin(start + half * 4, start, start + half * 4)
  }
  if (section === 'hull') {
    // 印刷像素以 +Z 面中心为横向原点。相隔半圈复印，筒面接缝正好穿过标识中心。
    const rect = (x: number, y: number, w: number, h: number, color: number) => {
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
        const i = (yy * width + (xx + half) % half) * 4
        pixels[i] = pixels[i + half * 4] = color >>> 16
        pixels[i + 1] = pixels[i + half * 4 + 1] = color >>> 8
        pixels[i + 2] = pixels[i + half * 4 + 2] = color
      }
    }
    const wordmark = (word: string, base: number, across: number, along: number, advance: number, bold: number) => {
      for (const [i, letter] of [...word].entries()) {
        if (letter === ' ') continue
        LETTERS[letter]!.forEach((bits, row) => {
          for (let col = 0; col < 5; col++) if (bits & (16 >> col)) {
            rect(Math.round((row - 3.5) * across), base + i * advance + col * along, across + bold, along + bold, navy)
          }
        })
      }
    }
    wordmark('NEW GLENN', 1305, 3, 4, 66, 0)
    wordmark('BLUE ORIGIN', 365, 7, 8, 51, 2)
    // 13 道红白条与交错的 6/5 星行，蓝色旗角在正视左上方。
    const flagY = 1070
    for (let i = 0; i < 13; i++) rect(-55, flagY + 5 * i, 110, 5, i % 2 ? 0xf7f3e9 : 0xa64b49)
    rect(-55, flagY + 30, 45, 35, 0x354663)
    for (let row = 0; row < 9; row++) for (let col = 0; col < 6 - row % 2; col++) {
      rect(-52 + 7 * col + 4 * (row % 2), flagY + 32 + 3 * row, 2, 2, 0xf7f3e9)
    }
  }
  const map = new THREE.DataTexture(pixels, width, height)
  map.name = `new-glenn-${section}`
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = 8
  map.needsUpdate = true
  return map
}

export function createNewGlennLivery() {
  const textures: THREE.Texture[] = []
  function shell(section: Parameters<typeof shellMap>[0], height: number, rings: number, roughness: number) {
    const map = shellMap(section, height, rings)
    textures.push(map)
    return new THREE.MeshStandardMaterial({ name: map.name, map, roughness, metalness: 0.13 })
  }
  const hull = shell('hull', 2048, 7, 0.78)
  const upper = shell('upper', 512, 3, 0.69)
  const fairing = shell('fairing', 512, 3, 0.42)
  const interstage = shell('interstage', 256, 4, 0.83)
  const skirt = shell('skirt', 256, 5, 0.87)
  const strakeEdge = new THREE.MeshStandardMaterial({ name: 'new-glenn-strake-edge', color: 0x504436, roughness: 0.74, metalness: 0.18 })
  const soot = { value: 0 }
  const noise = tileableNoiseTexture({ size: 128, seed: 736 })
  textures.push(noise)
  for (const material of [hull, skirt, strakeEdge]) {
    material.onBeforeCompile = shader => {
      shader.uniforms.uNewGlennSoot = soot
      shader.uniforms.uNewGlennNoise = { value: noise }
      shader.uniforms.uNewGlennHull = { value: material === hull ? 1 : 0 }
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uNewGlennSoot;
          uniform float uNewGlennHull;
          uniform sampler2D uNewGlennNoise;`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          float deposit = uNewGlennSoot;
          #ifdef USE_MAP
            float streak = texture2D(uNewGlennNoise, vMapUv * vec2(4.0, 0.36)).g;
            float cloud = texture2D(uNewGlennNoise, vMapUv * vec2(1.0, 0.7)).r;
            float tail = 1.0 - smoothstep(0.04, 0.43, vMapUv.y + (cloud - 0.5) * 0.24);
            deposit *= (0.55 + 0.45 * streak) * mix(1.0, tail, uNewGlennHull);
          #endif
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.13, 0.11, 0.095), deposit);`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.94, deposit);')
    }
  }
  return { hull, upper, fairing, interstage, skirt, strakeEdge, soot, textures }
}

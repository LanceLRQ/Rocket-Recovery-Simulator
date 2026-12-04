// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import { FloatingOrigin, WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import {
  SkyAtmosphere,
  SKY_FRAGMENT_SHADER,
  SKY_MAX_LUMINANCE,
  atmosphereDensityFactor,
  glowVisibility,
  skyColorAtAltitude,
  starVisibility,
} from './sky'

describe('atmosphereDensityFactor', () => {
  it('地面处密度因子为 1（未衰减）', () => {
    expect(atmosphereDensityFactor(0)).toBeCloseTo(1, 6)
  })

  it('随高度单调递减', () => {
    const a = atmosphereDensityFactor(1_000)
    const b = atmosphereDensityFactor(10_000)
    const c = atmosphereDensityFactor(50_000)
    expect(a).toBeGreaterThan(b)
    expect(b).toBeGreaterThan(c)
  })

  it('负高度按地面处理，不外推出 >1 的因子', () => {
    expect(atmosphereDensityFactor(-500)).toBeCloseTo(1, 6)
  })
})

describe('skyColorAtAltitude', () => {
  it('地面天顶方向是蓝色调（b 分量 > r 分量）', () => {
    const color = skyColorAtAltitude(0, 1)
    expect(color.b).toBeGreaterThan(color.r)
  })

  it('200 km 高空各分量都接近黑（< 0.05）', () => {
    const color = skyColorAtAltitude(200_000, 1)
    expect(color.r).toBeLessThan(0.05)
    expect(color.g).toBeLessThan(0.05)
    expect(color.b).toBeLessThan(0.05)
  })

  it('中间高度过渡连续，相邻采样点差值有界（无跳变台阶）', () => {
    // 步长 200 m：指数衰减在 h=0 附近斜率最陡，步长必须够细才能把"正常的
    // 陡峭"和"离散跳变"区分开——步长太粗（比如 1 km）时低空单步差值本身
    // 就会撞上阈值，误判成台阶。
    const altitudes: number[] = []
    for (let h = 0; h <= 150_000; h += 200) altitudes.push(h)

    const samples = altitudes.map((h) => skyColorAtAltitude(h, 1))
    // 相邻两次采样的颜色差值上界：若存在离散台阶，某一步会
    // 远超其余步的差值量级，这里用一个宽松但足以抓出台阶的阈值。
    const MAX_STEP_DELTA = 0.05
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]
      const cur = samples[i]
      expect(Math.abs(cur.r - prev.r)).toBeLessThan(MAX_STEP_DELTA)
      expect(Math.abs(cur.g - prev.g)).toBeLessThan(MAX_STEP_DELTA)
      expect(Math.abs(cur.b - prev.b)).toBeLessThan(MAX_STEP_DELTA)
    }
  })

  it('地平线方向比天顶方向亮（地面上）', () => {
    const zenith = skyColorAtAltitude(0, 1)
    const horizon = skyColorAtAltitude(0, 0)
    const luminance = (c: { r: number; g: number; b: number }) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
    expect(luminance(horizon)).toBeGreaterThan(luminance(zenith))
  })

  it('地平线方向比天顶方向亮（中层高度）', () => {
    const zenith = skyColorAtAltitude(30_000, 1)
    const horizon = skyColorAtAltitude(30_000, 0)
    const luminance = (c: { r: number; g: number; b: number }) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
    expect(luminance(horizon)).toBeGreaterThan(luminance(zenith))
  })

  it('视线方向对称：dot=-0.5 与 dot=0.5 结果相同（只看偏离地平线的程度）', () => {
    const a = skyColorAtAltitude(10_000, 0.5)
    const b = skyColorAtAltitude(10_000, -0.5)
    expect(a.r).toBeCloseTo(b.r, 6)
    expect(a.g).toBeCloseTo(b.g, 6)
    expect(a.b).toBeCloseTo(b.b, 6)
  })
})

/**
 * 环境贴图继续使用兼容的天顶与地平线配色。
 */
describe('地平线暖色的角度收敛', () => {
  it('中高仰角（45°）几乎不含地平线暖色，接近纯天顶色', () => {
    const zenithPure = skyColorAtAltitude(0, 1)
    const at45 = skyColorAtAltitude(0, Math.SQRT1_2)
    // 暖橙的 r 分量远高于天顶蓝，若权重没收敛，45° 处 r 会被明显拉高
    expect(at45.r - zenithPure.r).toBeLessThan(0.01)
  })

  it('贴近地平线（5° 仰角）仍保留可辨的暖色', () => {
    const zenithPure = skyColorAtAltitude(0, 1)
    const at5 = skyColorAtAltitude(0, Math.sin((5 * Math.PI) / 180))
    expect(at5.r - zenithPure.r).toBeGreaterThan(0.2)
  })
})

describe('glowVisibility', () => {
  it('地面与低空完全不显现辉光壳（与天空穹的散射重复）', () => {
    expect(glowVisibility(0)).toBe(0)
    expect(glowVisibility(50_000)).toBe(0)
  })

  it('高空完全显现', () => {
    expect(glowVisibility(250_000)).toBeCloseTo(1, 6)
  })

  it('随高度单调不减', () => {
    const samples = [0, 60_000, 100_000, 150_000, 200_000, 300_000].map(glowVisibility)
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1])
    }
  })
})

describe('starVisibility', () => {
  it('地面不可见星点', () => {
    expect(starVisibility(0)).toBe(0)
  })

  it('高空（100 km+）星点完全显现', () => {
    expect(starVisibility(150_000)).toBeCloseTo(1, 6)
  })

  it('随高度单调不减', () => {
    const a = starVisibility(10_000)
    const b = starVisibility(40_000)
    const c = starVisibility(90_000)
    expect(b).toBeGreaterThanOrEqual(a)
    expect(c).toBeGreaterThanOrEqual(b)
  })
})
describe('SkyAtmosphere', () => {
  it('用单个裁剪空间三角形重建世界视线，让地景独立写深度', () => {
    const sky = new SkyAtmosphere()
    expect(sky.object.children).toHaveLength(1)
    const mesh = sky.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    expect(mesh.geometry.getAttribute('position').count).toBe(3)
    expect(mesh.frustumCulled).toBe(false)
    expect(sky.object.renderOrder).toBeGreaterThan(0)
    expect(mesh.material.transparent).toBe(false)
    expect(mesh.material.depthTest).toBe(true)
    expect(mesh.material.depthFunc).toBe(THREE.EqualDepth)
    expect(mesh.material.depthWrite).toBe(false)
    expect(mesh.material.vertexShader).toContain('gl_Position = vec4(position.xy, 1.0, 1.0)')
    expect(mesh.material.vertexShader).toContain('transpose(mat3(viewMatrix))')
    expect(SKY_FRAGMENT_SHADER).toContain('normalize(vViewDir)')
    expect(SKY_FRAGMENT_SHADER).not.toMatch(/normalMatrix|vWorldPosition|gl_FragDepth/)
    sky.dispose()
  })

  it('全局相机位置和投影逐视口更新，平移渲染原点时复用球心相对向量', () => {
    const sky = new SkyAtmosphere()
    const scene = new THREE.Scene()
    scene.add(sky.object)
    const floatingOrigin = new FloatingOrigin(scene)
    const orbital = new THREE.PerspectiveCamera(55, 2)
    const ground = new THREE.PerspectiveCamera(12, 1)
    const { uniforms } = (sky.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
    const earthCenterY = -EARTH.equatorialRadius - 37
    orbital.position.set(5e6, 120e3, 0)
    sky.update(orbital, true, earthCenterY)
    const relative = uniforms.uCameraRelativeToEarth!.value as THREE.Vector3
    const expected = new THREE.Vector3(5e6, 120e3 - earthCenterY, 0)
    expect(relative).toEqual(expected)
    expect(uniforms.uAltitude!.value).toBeCloseTo(expected.length() - EARTH.equatorialRadius, 6)
    expect(uniforms.uProjectionInverse!.value).toBe(orbital.projectionMatrixInverse)

    floatingOrigin.render(orbital, true, () => {
      expect(orbital.position.length()).toBe(0)
      sky.setWorldOffset(WORLD_OFFSET_UNIFORM.value)
      expect(relative).toEqual(expected)
      sky.update(orbital, true, earthCenterY)
      expect(relative).toEqual(expected)
    })

    ground.position.set(100, 12, 50)
    sky.update(ground)
    expect(uniforms.uCameraRelativeToEarth!.value).toBe(relative)
    expect(relative.toArray()).toEqual([100, EARTH.equatorialRadius + 12, 50])
    expect(uniforms.uAltitude!.value).toBe(12)
    expect(uniforms.uProjectionInverse!.value).toBe(ground.projectionMatrixInverse)
    sky.dispose()
  })

  it('限制天空和星点的线性亮度，并保留日月盘 HDR', () => {
    const sky = new SkyAtmosphere()
    const { uniforms } = (sky.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
    expect(uniforms.uMaxLuminance!.value).toBe(SKY_MAX_LUMINANCE)
    const cap = SKY_FRAGMENT_SHADER.indexOf('uMaxLuminance /')
    expect(cap).toBeGreaterThan(0)
    expect(cap).toBeLessThan(SKY_FRAGMENT_SHADER.indexOf('uSunDiskColor * disk'))
    expect((uniforms.uSunDiskColor!.value as THREE.Color).r).toBeGreaterThan(1)
    sky.setNightMode(true)
    expect(uniforms.uNight!.value).toBe(1)
    const moon = (uniforms.uSunDiskColor!.value as THREE.Color).r
    expect(moon).toBeGreaterThan(1)
    sky.setNightMode(false)
    expect(uniforms.uNight!.value).toBe(0)
    expect((uniforms.uSunDiskColor!.value as THREE.Color).r).toBeGreaterThan(moon)
    sky.dispose()
  })
})

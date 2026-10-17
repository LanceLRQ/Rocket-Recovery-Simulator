// @vitest-environment jsdom
//
// 只测颜色计算的纯函数部分（TS 侧与 shader 侧共用同一套常数，见 sky.ts
// 顶部说明）。WebGL 渲染结果不在单测范围内——ShaderMaterial 的正确性靠
// tsc 类型检查 + 手工验收（见交付报告）。
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import {
  SkyAtmosphere,
  SKY_FRAGMENT_SHADER,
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
    // 相邻两次采样（间隔 1 km）的颜色差值上界：若存在离散台阶，某一步会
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
 * 上面那组测试全部只跑 TS 侧纯函数，而画面用的是 GLSL 侧手抄的同一套公式——
 * 只改一边时它们照样全绿，画面却已经错了。这是一条真实存在的盲缝（同类问题
 * 在箭载相机的坐标系上踩过一次：测试夹具复制了生产常数，两边一起错还都是绿的）。
 *
 * 这里逐条对着 shader 源码断言关键表达式，让「改 TS 忘改 GLSL」立刻变红。
 */
describe('GLSL 与 TS 的公式同步守卫', () => {
  const glsl = SKY_FRAGMENT_SHADER.replace(/\s+/g, ' ')

  it('高度钳零与指数衰减与 atmosphereDensityFactor 一致', () => {
    // TS: const h = Math.max(0, altitudeM)
    expect(glsl).toContain('max(uAltitude, 0.0)')
    // TS: Math.exp(-h / ATMOSPHERE_SCALE_HEIGHT_M)
    expect(glsl).toContain('exp(-h / uScaleHeight)')
  })

  it('天顶/地平线两条插值链与 skyColorAtAltitude 一致', () => {
    // TS: lerpColor(SPACE_COLOR, GROUND_ZENITH, density)
    expect(glsl).toContain('mix(uSpaceColor, uGroundZenith, density)')
    // TS: lerpColor(SPACE_COLOR, GROUND_HORIZON, density)
    expect(glsl).toContain('mix(uSpaceColor, uGroundHorizon, density)')
    // TS: Math.pow(1 - clamp01(Math.abs(viewDirDotUp)), HORIZON_FALLOFF_EXPONENT)
    expect(glsl).toContain('pow(1.0 - clamp(abs(vViewDir.y), 0.0, 1.0), uHorizonFalloff)')
    // TS: lerpColor(zenith, horizon, horizonWeight)
    expect(glsl).toContain('mix(zenith, horizon, horizonWeight)')
  })

  it('星点淡入用的是与 starVisibility 同一对边界 uniform', () => {
    expect(glsl).toContain('smoothstep(uStarFadeStart, uStarFadeEnd, h)')
  })
})

/**
 * 回归：这两条锁的是实测抓出来的两个画面缺陷，不是凭空加的断言。
 *   - 暖橙蔓延：线性衰减时整片天空被涂成地平线色（实测起飞画面天空带
 *     75 px 全是 #e8a36c~#f1a566 的橙）
 *   - 辉光过曝：辉光壳在大气层内没有门控，与天空穹的散射重复叠加，把
 *     地平线推到 #ffe4d9（红分量饱和到 255）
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


it('逐视口恢复相机全局高度，辉光视点转换到当前渲染原点', () => {
  const sky = new SkyAtmosphere()
  const camera = new THREE.PerspectiveCamera()
  const dome = sky.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  const glow = sky.object.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  camera.position.set(5e6, 120e3, 0)
  sky.update(camera, true)
  const expectedAltitude = Math.hypot(5e6, EARTH.equatorialRadius + 120e3) - EARTH.equatorialRadius
  expect(dome.material.uniforms.uAltitude!.value).toBeCloseTo(expectedAltitude, 6)
  sky.setWorldOffset(camera.position)
  expect((glow.material.uniforms.uCameraPosition!.value as THREE.Vector3).length()).toBe(0)
  camera.position.set(100, 12, 50)
  sky.update(camera)
  expect(dome.material.uniforms.uAltitude!.value).toBe(12)
  expect(glow.material.uniforms.uCameraPosition!.value).toEqual(camera.position)
  sky.dispose()
})

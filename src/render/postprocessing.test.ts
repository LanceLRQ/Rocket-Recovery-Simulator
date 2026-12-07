// 只测不需要 WebGL 上下文的部分：尺寸换算、pass 链结构、尺寸同步、资源释放、
// 视口/裁剪状态及绘制顺序。用渲染器桩记录实际 pass 提交的目标和材质。
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import {
  BLOOM_RADIUS,
  BLOOM_STRENGTH,
  BLOOM_THRESHOLD,
  MSAA_SAMPLES,
  MultisampleRenderPass,
  PostProcessingPipeline,
  SANITIZE_HDR_GLSL,
  ViewportBloomPass,
  ViewportComposer,
  viewportTargetSize,
} from './postprocessing'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('viewportTargetSize', () => {
  it('CSS 尺寸 × 像素比后向下取整（与 WebGLRenderer.setViewport 同一取整）', () => {
    expect(viewportTargetSize({ x: 0, y: 0, width: 800, height: 600 }, 2)).toEqual({ width: 1600, height: 1200 })
    // 分屏奇数宽度：1001 / 2 = 500.5
    expect(viewportTargetSize({ x: 500.5, y: 0, width: 500.5, height: 600 }, 1)).toEqual({ width: 500, height: 600 })
    expect(viewportTargetSize({ x: 0, y: 0, width: 500.5, height: 333.3 }, 1.5)).toEqual({ width: 750, height: 499 })
  })

  it('退化尺寸至少 1 像素（渲染目标不能为 0）', () => {
    expect(viewportTargetSize({ x: 0, y: 0, width: 0, height: 0.2 }, 1)).toEqual({ width: 1, height: 1 })
  })
})

function stubRenderer(pixelRatio = 1) {
  const calls: string[] = []
  const renderer = {
    getPixelRatio: () => pixelRatio,
    getContext: () => ({ getExtension: () => null }),
    setViewport: (x: number, y: number, w: number, h: number) => calls.push(`viewport ${x},${y},${w},${h}`),
    setScissor: (x: number, y: number, w: number, h: number) => calls.push(`scissor ${x},${y},${w},${h}`),
    setScissorTest: (on: boolean) => calls.push(`scissorTest ${on}`),
  }
  return { renderer: renderer as unknown as THREE.WebGLRenderer, calls }
}

function allTargets(vc: ViewportComposer): THREE.WebGLRenderTarget[] {
  const bloom = vc.composer.passes.find(pass => pass instanceof ViewportBloomPass)!
  return [
    vc.composer.renderTarget1,
    vc.composer.renderTarget2,
    vc.scenePass.target,
    ...bloom.mipTargets,
  ]
}

describe('ViewportComposer', () => {
  it('pass 链：MSAA 场景 → Bloom → OutputPass，Bloom 仅接收更亮的 HDR 像素', () => {
    const { renderer } = stubRenderer()
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 640, 360)
    const passes = vc.composer.passes
    expect(passes).toHaveLength(3)
    expect(passes[0]).toBeInstanceOf(MultisampleRenderPass)
    expect(passes[1]).toBeInstanceOf(ViewportBloomPass)
    expect(passes[2]).toBeInstanceOf(OutputPass)
    const bloom = passes[1] as ViewportBloomPass
    expect(bloom.threshold).toBe(BLOOM_THRESHOLD)
    expect(BLOOM_THRESHOLD).toBe(1.25)
    expect(bloom.strength).toBe(BLOOM_STRENGTH)
    expect(BLOOM_STRENGTH).toBe(0.35)
    expect(bloom.radius).toBe(BLOOM_RADIUS)
    expect(bloom.needsSwap).toBe(false)
    expect(bloom.outputTexture).toBe(bloom.mipTargets[0]!.texture)
    expect(bloom.mipTargets.map(({ width, height }) => [width, height])).toEqual([
      [320, 180], [160, 90], [80, 45], [40, 22],
    ])
    for (const mip of bloom.mipTargets) {
      expect(mip.depthBuffer).toBe(false)
      expect(mip.texture).toMatchObject({
        type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
      })
    }

    expect(vc.scenePass.target.samples).toBe(MSAA_SAMPLES)
    expect(MSAA_SAMPLES).toBe(4)
    expect(vc.scenePass.target.texture.type).toBe(THREE.HalfFloatType)
    expect(vc.composer.readBuffer).toBe(vc.scenePass.target)
    expect(vc.scenePass.target.resolveDepthBuffer).toBe(false)
    expect(vc.composer.renderTarget1.samples).toBe(0)
    expect(vc.composer.renderTarget2.samples).toBe(0)
    expect(vc.composer.renderTarget1.texture.type).toBe(THREE.HalfFloatType)
    expect(vc.composer.renderTarget2.texture.type).toBe(THREE.HalfFloatType)
  })

  it.each([
    { samples: [4, 2], sceneComplete: true, bloomComplete: true, packedScene: true, packedBloom: true },
    { samples: [2], sceneComplete: true, bloomComplete: true, packedScene: false, packedBloom: true },
    { samples: [4], sceneComplete: false, bloomComplete: true, packedScene: false, packedBloom: true },
    { samples: [4], sceneComplete: true, bloomComplete: false, packedScene: true, packedBloom: false },
  ])('按真实采样数和附件完整性选择 32 位 HDR，失败的目标独立回退 %#', ({ samples, sceneComplete, bloomComplete, packedScene, packedBloom }) => {
    const { renderer } = stubRenderer()
    let bound: THREE.WebGLRenderTarget | null = null
    const check = vi.fn(() => (bound?.samples ? sceneComplete : bloomComplete) ? 0x8cd5 : 0x8cd6)
    const gl = {
      getExtension: () => ({}), getInternalformatParameter: vi.fn(() => Int32Array.from(samples)),
      checkFramebufferStatus: check, FRAMEBUFFER_COMPLETE: 0x8cd5,
    }
    Object.assign(renderer, {
      getContext: () => gl, getRenderTarget: () => bound,
      setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { bound = next },
    })
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 320, 180)
    const bloom = vc.composer.passes[1] as ViewportBloomPass
    function expectFormat(target: THREE.WebGLRenderTarget, packed: boolean): void {
      expect(target.texture.format).toBe(packed ? THREE.RGBFormat : THREE.RGBAFormat)
      expect(target.texture.type).toBe(packed ? THREE.UnsignedInt101111Type : THREE.HalfFloatType)
    }
    expectFormat(vc.scenePass.target, packedScene)
    for (const target of bloom.mipTargets) {
      expectFormat(target, packedBloom)
    }
    expect(vc.scenePass.target.samples).toBe(MSAA_SAMPLES)
    expect(bound).toBe(null)
    vc.setSize(640, 360)
    expect(check).toHaveBeenCalledTimes(samples.includes(MSAA_SAMPLES) ? 2 : 1)
    expect(gl.getInternalformatParameter).toHaveBeenCalledOnce()
    vc.dispose()
  })

  it('渲染目标按传入的物理像素尺寸配，不再被 composer 二次乘像素比', () => {
    const { renderer } = stubRenderer(2)
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 1600, 1200)
    expect([vc.composer.renderTarget1.width, vc.composer.renderTarget1.height]).toEqual([1600, 1200])
    expect([vc.scenePass.target.width, vc.scenePass.target.height]).toEqual([1600, 1200])
    expect((vc.composer.passes[1] as ViewportBloomPass).mipTargets[0]!.width).toBe(800)
  })

  it('setSize 同步所有渲染目标（含 MSAA 目标与 Bloom 各级 mip）', () => {
    const { renderer } = stubRenderer()
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 640, 360)
    const bloom = vc.composer.passes[1] as ViewportBloomPass
    const output = bloom.outputTexture
    vc.setSize(1001, 501)
    expect([vc.composer.renderTarget1.width, vc.composer.renderTarget2.height]).toEqual([1001, 501])
    expect([vc.scenePass.target.width, vc.scenePass.target.height]).toEqual([1001, 501])
    expect(bloom.mipTargets.map(({ width, height }) => [width, height])).toEqual([
      [500, 250], [250, 125], [125, 62], [62, 31],
    ])
    vc.setSize(1, 1)
    expect(bloom.mipTargets.map(({ width, height }) => [width, height])).toEqual(Array.from({ length: 4 }, () => [1, 1]))
    expect(bloom.outputTexture).toBe(output)
    vc.dispose()
  })

  it.each(['high', 'balanced'] as const)('%s 档场景颜色直接进入输出，先清理异常 HDR 再色调映射', quality => {
    const { renderer } = stubRenderer()
    let target: THREE.WebGLRenderTarget | null = null
    const draws: (THREE.WebGLRenderTarget | null)[] = []
    const bloomDraws: { mesh: THREE.Mesh; material: THREE.ShaderMaterial; input: THREE.Texture; autoClear: boolean }[] = []
    const resources = new Set<THREE.Material | THREE.BufferGeometry>()
    const disposed = new Set<THREE.Material | THREE.BufferGeometry>()
    Object.assign(renderer, {
      getRenderTarget: () => target,
      setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next },
      render: (object: THREE.Object3D) => {
        draws.push(target)
        if (object instanceof THREE.Mesh && object.material instanceof THREE.ShaderMaterial && object.material.uniforms.tInput) {
          const material = object.material
          bloomDraws.push({ mesh: object, material, input: material.uniforms.tInput!.value, autoClear: renderer.autoClear })
        }
      },
      clear: vi.fn(), autoClear: true, outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.AgXToneMapping,
    })
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 320, 180, quality)
    vc.render(new THREE.Camera())

    expect(draws[0]).toBe(vc.scenePass.target)
    expect(draws.filter(draw => draw === vc.scenePass.target)).toHaveLength(1)
    expect(draws).not.toContain(vc.composer.renderTarget1)
    expect(draws).not.toContain(vc.composer.renderTarget2)
    expect(draws.at(-1)).toBe(null)
    expect(renderer.autoClear).toBe(true)
    expect(vc.outputPass.uniforms.tDiffuse.value).toBe(vc.scenePass.target.texture)
    const output = vc.outputPass.material.fragmentShader
    expect(output).toContain(SANITIZE_HDR_GLSL)
    expect(output).toContain('c >= 0.0 && c <= 65000.0')
    expect(output).toContain('min(c, 16.0)')
    expect(output.indexOf('gl_FragColor.rgb = sanitizeHdr')).toBeLessThan(output.indexOf('gl_FragColor.rgb = AgXToneMapping'))
    expect(vc.outputPass.material.defines).toHaveProperty('AGX_TONE_MAPPING')
    if (quality === 'balanced') {
      expect(draws).toHaveLength(2)
      expect(output).not.toContain('texture2D(tBloom')
    } else {
      const bloom = vc.composer.passes[1] as ViewportBloomPass
      const [mip0, mip1, mip2, mip3] = bloom.mipTargets as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
      expect(draws.slice(1, -1)).toEqual([mip0, mip1, mip2, mip3, mip2, mip1, mip0])
      expect(bloomDraws.map(({ input }) => input)).toEqual([
        vc.scenePass.target.texture, mip0.texture, mip1.texture, mip2.texture, mip3.texture, mip2.texture, mip1.texture,
      ])
      expect(bloomDraws[0]!.material.fragmentShader).toContain(SANITIZE_HDR_GLSL)
      for (const { autoClear, material } of bloomDraws.slice(4)) {
        expect(autoClear).toBe(false)
        expect(material).toMatchObject({ blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false })
      }
      expect(vc.outputPass.uniforms.tBloom.value).toBe(bloom.outputTexture)
      bloom.strength = 0.2
      expect(vc.outputPass.uniforms.uStrength.value).toBe(0.2)
      expect(output).toContain('gl_FragColor.rgb += uStrength * texture2D(tBloom')

      for (const { material } of bloomDraws) resources.add(material)
      resources.add(bloomDraws[0]!.mesh.geometry)
      for (const resource of resources) resource.addEventListener('dispose', () => disposed.add(resource))
    }
    vc.dispose()
    expect(disposed).toEqual(resources)
  })

  it('dispose 释放全部渲染目标', () => {
    const { renderer } = stubRenderer()
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 64, 64)
    const targets = allTargets(vc)
    const disposed = new Set<THREE.WebGLRenderTarget>()
    for (const t of targets) t.addEventListener('dispose', () => disposed.add(t))
    vc.dispose()
    expect(disposed.size).toBe(targets.length)
  })
})

describe('PostProcessingPipeline', () => {
  it('每个视口编号一套 composer，渲染期间 scissor 开启并框住该视口，渲染后关闭', () => {
    const { renderer, calls } = stubRenderer(2)
    const rendered: { vc: ViewportComposer; camera: THREE.Camera; callsSoFar: string[] }[] = []
    vi.spyOn(ViewportComposer.prototype, 'render').mockImplementation(function (this: ViewportComposer, camera) {
      rendered.push({ vc: this, camera, callsSoFar: [...calls] })
    })
    const pipeline = new PostProcessingPipeline(renderer, new THREE.Scene())
    const left = new THREE.PerspectiveCamera()
    const right = new THREE.PerspectiveCamera()

    pipeline.renderViewport(0, left, { x: 0, y: 0, width: 400, height: 300 })
    pipeline.renderViewport(1, right, { x: 400, y: 0, width: 400, height: 300 })

    expect(rendered).toHaveLength(2)
    expect(rendered[0].vc).not.toBe(rendered[1].vc)
    expect(rendered[0].camera).toBe(left)
    expect(rendered[1].camera).toBe(right)
    // 渲染那一刻：视口与裁剪框都是本视口，scissor 已开
    expect(rendered[1].callsSoFar.slice(-3)).toEqual(['viewport 400,0,400,300', 'scissor 400,0,400,300', 'scissorTest true'])
    expect(calls.at(-1)).toBe('scissorTest false')
    // 物理像素尺寸 = CSS × 像素比
    expect(rendered[1].vc.scenePass.target.width).toBe(800)
  })

  it('同一编号复用 composer 并跟随视口尺寸变化；releaseSlotsFrom 释放多余视口', () => {
    const { renderer } = stubRenderer(1)
    const used: ViewportComposer[] = []
    vi.spyOn(ViewportComposer.prototype, 'render').mockImplementation(function (this: ViewportComposer) {
      used.push(this)
    })
    const disposeSpy = vi.spyOn(ViewportComposer.prototype, 'dispose')
    const pipeline = new PostProcessingPipeline(renderer, new THREE.Scene())
    const camera = new THREE.PerspectiveCamera()

    pipeline.renderViewport(0, camera, { x: 0, y: 0, width: 400, height: 300 })
    pipeline.renderViewport(1, camera, { x: 400, y: 0, width: 400, height: 300 })
    // 切回单屏：0 号视口变成整宽
    pipeline.renderViewport(0, camera, { x: 0, y: 0, width: 800, height: 300 })
    pipeline.releaseSlotsFrom(1)

    expect(used[2]).toBe(used[0])
    expect(used[0].scenePass.target.width).toBe(800)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
    expect(disposeSpy.mock.instances[0]).toBe(used[1])

    pipeline.dispose()
    expect(disposeSpy).toHaveBeenCalledTimes(2)
  })

  it('轻量副屏独立使用 2× MSAA 和 OutputPass，标记变化只释放对应槽位', () => {
    const { renderer } = stubRenderer()
    const used: ViewportComposer[] = []
    vi.spyOn(ViewportComposer.prototype, 'render').mockImplementation(function (this: ViewportComposer) {
      used.push(this)
    })
    const dispose = vi.spyOn(ViewportComposer.prototype, 'dispose')
    const pipeline = new PostProcessingPipeline(renderer, new THREE.Scene())
    const camera = new THREE.PerspectiveCamera()
    const viewport = { x: 0, y: 0, width: 300, height: 200 }
    pipeline.renderViewport(0, camera, viewport)
    pipeline.renderViewport(1, camera, viewport, { lightweight: true })
    pipeline.renderViewport(1, camera, viewport, { lightweight: true })
    pipeline.renderViewport(1, camera, viewport)
    pipeline.renderViewport(1, camera, viewport, { lightweight: true })
    const [main, pip, same, full] = used
    expect(main.scenePass.target.samples).toBe(4)
    expect(main.composer.passes[1]).toBeInstanceOf(ViewportBloomPass)
    expect(pip.scenePass.target.samples).toBe(2)
    expect(pip.composer.passes).toEqual([pip.scenePass, pip.outputPass])
    expect(same).toBe(pip)
    expect(full.scenePass.target.samples).toBe(4)
    expect(dispose.mock.instances).toEqual([pip, full])
    pipeline.dispose()
  })

  it('动态切换到流畅档时释放两个视口的旧目标，恢复高画质时重新开启 Bloom', () => {
    const { renderer } = stubRenderer()
    const used: ViewportComposer[] = []
    vi.spyOn(ViewportComposer.prototype, 'render').mockImplementation(function (this: ViewportComposer) {
      used.push(this)
    })
    const pipeline = new PostProcessingPipeline(renderer, new THREE.Scene())
    const camera = new THREE.PerspectiveCamera()
    const viewport = { x: 0, y: 0, width: 400, height: 300 }
    pipeline.renderViewport(0, camera, viewport)
    pipeline.renderViewport(1, camera, viewport)
    const highTargets = used.flatMap(allTargets)
    const onDispose = vi.fn()
    highTargets.forEach(target => target.addEventListener('dispose', onDispose))

    pipeline.setQuality('balanced')
    expect(onDispose).toHaveBeenCalledTimes(highTargets.length)
    pipeline.renderViewport(0, camera, viewport)
    const balanced = used[2]
    expect(balanced.scenePass.target.samples).toBe(2)
    expect(balanced.composer.passes).toEqual([balanced.scenePass, balanced.outputPass])
    const balancedDisposed = vi.fn()
    balanced.scenePass.target.addEventListener('dispose', balancedDisposed)

    pipeline.setQuality('balanced')
    expect(balancedDisposed).not.toHaveBeenCalled()
    pipeline.setQuality('high')
    expect(balancedDisposed).toHaveBeenCalledOnce()
    pipeline.renderViewport(0, camera, viewport)
    expect(used[3].scenePass.target.samples).toBe(4)
    expect(used[3].composer.passes[1]).toBeInstanceOf(ViewportBloomPass)
    pipeline.dispose()
  })
})

it('离屏预编译使用 HDR 目标，并在着色器就绪前恢复当前渲染目标', async () => {
  const { renderer } = stubRenderer()
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const staging = new THREE.Scene()
  const lighting = new THREE.Scene()
  const compileAsync = vi.fn().mockResolvedValue(staging)
  const setRenderTarget = vi.fn()
  Object.assign(renderer, { compileAsync, setRenderTarget, getRenderTarget: () => null })
  const pipeline = new PostProcessingPipeline(renderer, scene)

  const ready = pipeline.compileSceneAsync(staging, camera, lighting)
  const target = setRenderTarget.mock.calls[0]?.[0] as THREE.WebGLRenderTarget
  expect(target.texture.type).toBe(THREE.HalfFloatType)
  expect(setRenderTarget).toHaveBeenLastCalledWith(null)
  expect(compileAsync).toHaveBeenCalledWith(staging, camera, lighting)
  expect(setRenderTarget.mock.invocationCallOrder[0]).toBeLessThan(compileAsync.mock.invocationCallOrder[0]!)
  expect(setRenderTarget.mock.invocationCallOrder[1]).toBeGreaterThan(compileAsync.mock.invocationCallOrder[0]!)
  await expect(ready).resolves.toBe(staging)
  pipeline.dispose()
})

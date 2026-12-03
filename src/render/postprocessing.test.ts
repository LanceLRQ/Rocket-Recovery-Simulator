// 只测不需要 WebGL 上下文的部分：尺寸换算、pass 链结构、尺寸同步、资源释放、
// 视口/裁剪状态的设置顺序。渲染器用最小桩对象代替（EffectComposer 构造时
// 只读 getPixelRatio；真正的 composer.render 被打桩，不触发任何 GL 调用）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import {
  BLOOM_STRENGTH,
  BLOOM_THRESHOLD,
  MSAA_SAMPLES,
  MultisampleRenderPass,
  PostProcessingPipeline,
  SANITIZE_COPY_FRAGMENT_SHADER,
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
    setViewport: (x: number, y: number, w: number, h: number) => calls.push(`viewport ${x},${y},${w},${h}`),
    setScissor: (x: number, y: number, w: number, h: number) => calls.push(`scissor ${x},${y},${w},${h}`),
    setScissorTest: (on: boolean) => calls.push(`scissorTest ${on}`),
  }
  return { renderer: renderer as unknown as THREE.WebGLRenderer, calls }
}

function allTargets(vc: ViewportComposer): THREE.WebGLRenderTarget[] {
  const bloom = vc.composer.passes.find(pass => pass instanceof UnrealBloomPass)!
  return [
    vc.composer.renderTarget1,
    vc.composer.renderTarget2,
    vc.scenePass.target,
    bloom.renderTargetBright,
    ...bloom.renderTargetsHorizontal,
    ...bloom.renderTargetsVertical,
  ]
}

describe('ViewportComposer', () => {
  it('pass 链：MSAA 场景 → Bloom → OutputPass，Bloom 仅接收更亮的 HDR 像素', () => {
    const { renderer } = stubRenderer()
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 640, 360)
    const passes = vc.composer.passes
    expect(passes).toHaveLength(3)
    expect(passes[0]).toBeInstanceOf(MultisampleRenderPass)
    expect(passes[1]).toBeInstanceOf(UnrealBloomPass)
    expect(passes[2]).toBeInstanceOf(OutputPass)
    expect((passes[1] as UnrealBloomPass).threshold).toBe(BLOOM_THRESHOLD)
    expect(BLOOM_THRESHOLD).toBe(1.25)
    expect((passes[1] as UnrealBloomPass).strength).toBe(BLOOM_STRENGTH)
    expect(BLOOM_STRENGTH).toBe(0.35)

    expect(vc.scenePass.target.samples).toBe(MSAA_SAMPLES)
    expect(MSAA_SAMPLES).toBe(4)
    expect(vc.scenePass.target.texture.type).toBe(THREE.HalfFloatType)
    // Bloom 要往 readBuffer 里加色混合，composer 读写缓冲必须是单采样（见 MultisampleRenderPass 注释）
    expect(vc.composer.renderTarget1.samples).toBe(0)
    expect(vc.composer.renderTarget2.samples).toBe(0)
    expect(vc.composer.renderTarget1.texture.type).toBe(THREE.HalfFloatType)
    expect(vc.composer.renderTarget2.texture.type).toBe(THREE.HalfFloatType)
  })

  it('渲染目标按传入的物理像素尺寸配，不再被 composer 二次乘像素比', () => {
    const { renderer } = stubRenderer(2)
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 1600, 1200)
    expect([vc.composer.renderTarget1.width, vc.composer.renderTarget1.height]).toEqual([1600, 1200])
    expect([vc.scenePass.target.width, vc.scenePass.target.height]).toEqual([1600, 1200])
    expect((vc.composer.passes[1] as UnrealBloomPass).renderTargetBright.width).toBe(800)
  })

  it('setSize 同步所有渲染目标（含 MSAA 目标与 Bloom 各级 mip）', () => {
    const { renderer } = stubRenderer()
    const vc = new ViewportComposer(renderer, new THREE.Scene(), 640, 360)
    vc.setSize(1000, 500)
    expect([vc.composer.renderTarget1.width, vc.composer.renderTarget2.height]).toEqual([1000, 500])
    expect([vc.scenePass.target.width, vc.scenePass.target.height]).toEqual([1000, 500])
    const bloom = vc.composer.passes[1] as UnrealBloomPass
    expect(bloom.renderTargetBright.width).toBe(500)
    expect(bloom.renderTargetsVertical[1].width).toBe(250)
  })

  it('MSAA 拷贝着色器对进入 Bloom 的 HDR 通道做 NaN / Inf 归零与峰值钳位', () => {
    expect(SANITIZE_COPY_FRAGMENT_SHADER).toContain('sanitizeChannel')
    expect(SANITIZE_COPY_FRAGMENT_SHADER).toContain('min(c, 16.0)')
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
    expect(used[3].composer.passes[1]).toBeInstanceOf(UnrealBloomPass)
    pipeline.dispose()
  })
})

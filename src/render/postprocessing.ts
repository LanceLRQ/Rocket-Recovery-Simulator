/**
 * 后期管线：场景（MSAA，线性 HDR）→ Bloom → OutputPass（色调映射 + sRGB 编码）。
 *
 * 色调映射与输出色彩空间都在 OutputPass 里做：它读取 `renderer.toneMapping` /
 * `renderer.outputColorSpace`（scene.ts 设定）。场景本身渲染进半浮点渲染目标，
 * three 对非屏幕目标自动跳过材质内的色调映射与编码，所以中间结果全程是线性
 * HDR，Bloom 按色调映射前的亮度筛选（docs/12 §3 HDR 约定）。
 *
 * 分屏（SPLIT）时每个视口独占一套 composer，尺寸按视口自己的宽高配，最后一步
 * 才写回屏幕，并用 viewport + scissor 把输出（以及 three 渲染前的自动清屏）
 * 限定在该视口内，两个视口互不覆盖。
 */

import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js'
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js'
import type { Viewport } from './cameras'
import type { RenderQuality } from './scene'

/** Bloom 亮度阈值（线性 HDR），让辉光集中在尾焰、等离子体、太阳盘和夜间灯头。 */
export const BLOOM_THRESHOLD = 1.25
export const BLOOM_STRENGTH = 0.35
/**
 * 0.5 时最粗几级 mip 的权重太大：海面耀斑这类大面积 HDR 区域会在半个画面上铺一层
 * 白纱（上升段追踪实机截图）。0.3 让辉光收在光源周围，尾焰、灯头的光晕仍在。
 */
export const BLOOM_RADIUS = 0.3
export const MSAA_SAMPLES = 4

/**
 * 视口（CSS 像素）对应的渲染目标物理像素尺寸。
 *
 * 取整方式必须与 `WebGLRenderer.setViewport` 内部一致（逐分量 × 像素比后
 * floor）：渲染目标比屏幕视口大一像素，OutputPass 那张全屏三角形就会被
 * 拉伸/压缩半个像素，画面整体发虚。分屏时宽度是 `width / 2`，奇数宽度下
 * 是小数，正是这里要处理的情形。
 */
export function viewportTargetSize(viewport: Viewport, pixelRatio: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.floor(viewport.width * pixelRatio)),
    height: Math.max(1, Math.floor(viewport.height * pixelRatio)),
  }
}

/**
 * 从 MSAA 半浮点目标拷进单采样读缓冲时做一次有限值消毒与峰值钳位：
 * 1. 非有限值（NaN / ±Inf）一律归 0，防止在 UnrealBloomPass 中扩散成全屏黑闪或白爆；
 * 2. 合法 HDR 峰值钳在 16.0（覆盖太阳盘 10.0、尾焰核与再入辉光），抑制掠射角
 *    法线贴图与 GGX 高光的亚像素 firefly 在 Bloom 中闪烁白光。
 */
export const SANITIZE_COPY_FRAGMENT_SHADER = /* glsl */ `
uniform float opacity;
uniform sampler2D tDiffuse;
varying vec2 vUv;

float sanitizeChannel(float c) {
  return (c >= 0.0 && c <= 65000.0) ? min(c, 16.0) : 0.0;
}

void main() {
  vec4 texel = texture2D(tDiffuse, vUv);
  vec3 safeRgb = vec3(
    sanitizeChannel(texel.r),
    sanitizeChannel(texel.g),
    sanitizeChannel(texel.b)
  );
  gl_FragColor = vec4(safeRgb, texel.a * opacity);
}
`

/**
 * 带 MSAA 的场景渲染：RenderPass 画进自己的多重采样目标，再拷进 composer 的
 * 读缓冲（单采样）。
 *
 * 不能直接给 composer 的读写缓冲开 MSAA：UnrealBloomPass 最后一步是把辉光
 * **加色混合回 readBuffer**。three 在 MSAA 目标每次 resolve 之后会对多重采样
 * 颜色缓冲调用 `invalidateFramebuffer`（WebGLTextures.updateMultisampleRenderTarget），
 * 第二次往同一个 MSAA 目标里画时，底下的场景内容在 tile-based GPU（含 Apple
 * Silicon 上的 ANGLE/Metal）上已是未定义值，resolve 后场景整片丢失、只剩辉光。
 * 多一次全屏拷贝（半浮点，开销很小）换来与驱动无关的正确结果。
 */
export class MultisampleRenderPass extends Pass {
  readonly renderPass: RenderPass
  readonly target: THREE.WebGLRenderTarget
  private readonly copyMaterial: THREE.ShaderMaterial
  private readonly copyQuad: FullScreenQuad

  constructor(scene: THREE.Scene, camera: THREE.Camera, width: number, height: number, samples: number) {
    super()
    this.needsSwap = false
    this.renderPass = new RenderPass(scene, camera)
    this.target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples })
    this.target.texture.name = 'MultisampleRenderPass.msaa'
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
      vertexShader: CopyShader.vertexShader,
      fragmentShader: SANITIZE_COPY_FRAGMENT_SHADER,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    })
    this.copyQuad = new FullScreenQuad(this.copyMaterial)
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(width, height)
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    // RenderPass 画进第三个参数指定的目标（renderToScreen 恒为 false：它不是最后一个 pass）。
    this.renderPass.render(renderer, writeBuffer, this.target, 0, false)
    this.copyMaterial.uniforms.tDiffuse.value = this.target.texture
    renderer.setRenderTarget(readBuffer)
    this.copyQuad.render(renderer)
  }

  override dispose(): void {
    this.target.dispose()
    this.copyMaterial.dispose()
    this.copyQuad.dispose()
  }
}

/** 一个视口独占的整套后期链（渲染目标按该视口的物理像素尺寸配）。 */
export class ViewportComposer {
  readonly composer: EffectComposer
  readonly scenePass: MultisampleRenderPass
  readonly outputPass: OutputPass
  private width: number
  private height: number

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, width: number, height: number, quality: RenderQuality = 'high') {
    this.width = width
    this.height = height
    // composer 自己的读写缓冲不开 MSAA（原因见 MultisampleRenderPass）。
    const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType })
    this.composer = new EffectComposer(renderer, target)
    // 尺寸一律以物理像素传入，composer 内部不再乘像素比。
    this.composer.setPixelRatio(1)

    this.scenePass = new MultisampleRenderPass(scene, new THREE.Camera(), width, height, quality === 'high' ? MSAA_SAMPLES : 2)
    this.outputPass = new OutputPass()
    this.composer.addPass(this.scenePass)
    if (quality === 'high') {
      this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(width, height), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD))
    }
    this.composer.addPass(this.outputPass)
  }

  /** 物理像素尺寸；没变时什么都不做（每帧都会调用）。 */
  setSize(width: number, height: number): void {
    if (width === this.width && height === this.height) return
    this.width = width
    this.height = height
    this.composer.setSize(width, height)
  }

  render(camera: THREE.Camera): void {
    this.scenePass.renderPass.camera = camera
    this.composer.render(0)
  }

  dispose(): void {
    this.composer.dispose()
    for (const pass of this.composer.passes) pass.dispose()
  }
}

/**
 * 按视口渲染的后期管线。每个视口编号（分屏里的第几个视口）对应一套
 * ViewportComposer，按需创建，尺寸每次渲染前与视口同步——窗口缩放与
 * 单屏/分屏切换（视口宽度减半，但画布尺寸不变、不触发 resize）都由这一处兜住。
 */
export class PostProcessingPipeline {
  private readonly slots: ViewportComposer[] = []
  private quality: RenderQuality = 'high'

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
  ) {}

  renderViewport(slot: number, camera: THREE.Camera, viewport: Viewport): void {
    const { width, height } = viewportTargetSize(viewport, this.renderer.getPixelRatio())
    let composer = this.slots[slot]
    if (composer === undefined) {
      composer = new ViewportComposer(this.renderer, this.scene, width, height, this.quality)
      this.slots[slot] = composer
    } else {
      composer.setSize(width, height)
    }

    // 中间各 pass 画进渲染目标时用的是目标自己的 viewport/scissor；只有最后
    // 写屏幕的 OutputPass 吃这里设的值。scissor 必须开：three 渲染前的自动清屏
    // （gl.clear）不受 viewport 约束、只受 scissor 约束，不开的话第二个视口会把
    // 第一个视口整片清掉。
    this.renderer.setViewport(viewport.x, viewport.y, viewport.width, viewport.height)
    this.renderer.setScissor(viewport.x, viewport.y, viewport.width, viewport.height)
    this.renderer.setScissorTest(true)
    composer.render(camera)
    this.renderer.setScissorTest(false)
  }

  setQuality(quality: RenderQuality): void {
    if (quality === this.quality) return
    this.releaseSlotsFrom(0)
    this.quality = quality
  }

  /** 释放编号 ≥ count 的视口资源（从分屏切回单屏后，第二套渲染目标不再占显存）。 */
  releaseSlotsFrom(count: number): void {
    while (this.slots.length > count) this.slots.pop()?.dispose()
  }

  dispose(): void {
    this.releaseSlotsFrom(0)
  }
}

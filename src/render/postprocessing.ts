/**
 * 后期管线：场景（MSAA，线性 HDR）→ Bloom → OutputPass（色调映射 + sRGB 编码）。
 *
 * 色调映射与输出色彩空间都在 OutputPass 里做：它读取 `renderer.toneMapping` /
 * `renderer.outputColorSpace`（scene.ts 设定）。场景本身渲染进浮点 HDR 目标，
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

/** 在 HDR 的两个采样入口共用：非有限值归零，合法高光钳至 16，避免 Bloom 扩散闪点。 */
export const SANITIZE_HDR_GLSL = /* glsl */ `
float sanitizeChannel(float c) {
  return (c >= 0.0 && c <= 65000.0) ? min(c, 16.0) : 0.0;
}

vec3 sanitizeHdr(vec3 rgb) {
  return vec3(sanitizeChannel(rgb.r), sanitizeChannel(rgb.g), sanitizeChannel(rgb.b));
}
`

/** three 在场景绘制结束时 resolve 颜色；后续 pass 仅读取纹理，不回写 MSAA 目标。 */
export class MultisampleRenderPass extends Pass {
  readonly renderPass: RenderPass
  readonly target: THREE.WebGLRenderTarget

  constructor(scene: THREE.Scene, camera: THREE.Camera, width: number, height: number, samples: number) {
    super()
    this.needsSwap = false
    this.renderPass = new RenderPass(scene, camera)
    this.target = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType, samples, resolveDepthBuffer: false,
    })
    this.target.texture.name = 'MultisampleRenderPass.msaa'
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(width, height)
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget): void {
    this.renderPass.render(renderer, writeBuffer, this.target, 0, false)
  }

  override dispose(): void {
    this.target.dispose()
  }
}

/** 保留 UnrealBloom 的高通、五级高斯核和权重，把最后的加色合并到 OutputPass。 */
class ViewportBloomPass extends UnrealBloomPass {
  private readonly quad = new FullScreenQuad()
  private readonly horizontal = new THREE.Vector2(1, 0)
  private readonly vertical = new THREE.Vector2(0, 1)

  constructor(width: number, height: number) {
    super(new THREE.Vector2(width / 2, height / 2), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD)
    for (const target of [this.renderTargetBright, ...this.renderTargetsHorizontal, ...this.renderTargetsVertical]) {
      target.depthBuffer = false
    }
    this.materialHighPassFilter.fragmentShader = this.materialHighPassFilter.fragmentShader
      .replace('void main()', SANITIZE_HDR_GLSL + '\nvoid main()')
      .replace('float v = luminance', 'texel.rgb = sanitizeHdr(texel.rgb);\nfloat v = luminance')
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width / 2))
    const h = Math.max(1, Math.round(height / 2))
    this.resolution.set(w, h)
    super.setSize(w, h)
    // 目标边长减半，仍按原视口的采样间距模糊，以维持灯头与尾焰的光晕半径。
    for (const blur of this.separableBlurMaterials) blur.uniforms.invSize.value.multiplyScalar(0.5)
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, scene: THREE.WebGLRenderTarget): void {
    const highPass = this.materialHighPassFilter
    highPass.uniforms.tDiffuse.value = scene.texture
    highPass.uniforms.luminosityThreshold.value = this.threshold
    this.quad.material = highPass
    renderer.setRenderTarget(this.renderTargetBright)
    this.quad.render(renderer)

    let input = this.renderTargetBright
    for (let i = 0; i < this.nMips; i++) {
      const blur = this.separableBlurMaterials[i]!
      this.quad.material = blur
      blur.uniforms.colorTexture.value = input.texture
      blur.uniforms.direction.value = this.horizontal
      renderer.setRenderTarget(this.renderTargetsHorizontal[i]!)
      this.quad.render(renderer)
      blur.uniforms.colorTexture.value = this.renderTargetsHorizontal[i]!.texture
      blur.uniforms.direction.value = this.vertical
      input = this.renderTargetsVertical[i]!
      renderer.setRenderTarget(input)
      this.quad.render(renderer)
    }

    this.quad.material = this.compositeMaterial
    this.compositeMaterial.uniforms.bloomStrength.value = this.strength
    this.compositeMaterial.uniforms.bloomRadius.value = this.radius
    renderer.setRenderTarget(this.renderTargetsHorizontal[0]!)
    this.quad.render(renderer)
  }

  override dispose(): void {
    super.dispose()
    this.materialHighPassFilter.dispose()
    this.quad.dispose()
  }
}

/**
 * 这组目标使用相同的附件格式和采样数。先验证一个真实 FBO，再给同组应用相同格式。
 * 当前画布输出不透明；场景正常混合和加色均使用源 alpha，Bloom 和 AgX 仅读取 RGB。
 */
function tryPackedHdr(renderer: THREE.WebGLRenderer, gl: WebGL2RenderingContext, targets: THREE.WebGLRenderTarget[]): void {
  const first = targets[0]!
  first.texture.format = THREE.RGBFormat
  first.texture.type = THREE.UnsignedInt101111Type
  const previous = renderer.getRenderTarget()
  renderer.setRenderTarget(first)
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
  renderer.setRenderTarget(previous)
  if (!complete) first.dispose()
  for (const target of targets) {
    target.texture.format = complete ? THREE.RGBFormat : THREE.RGBAFormat
    target.texture.type = complete ? THREE.UnsignedInt101111Type : THREE.HalfFloatType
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
    // Composer 保留通用的目标描述符，下面的链从不绑定它们，Three 不会分配对应的 GPU 存储。
    const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false })
    this.composer = new EffectComposer(renderer, target)
    // 尺寸一律以物理像素传入，composer 内部不再乘像素比。
    this.composer.setPixelRatio(1)

    this.scenePass = new MultisampleRenderPass(scene, new THREE.Camera(), width, height, quality === 'high' ? MSAA_SAMPLES : 2)
    this.composer.readBuffer = this.scenePass.target
    this.composer.addPass(this.scenePass)
    this.outputPass = new OutputPass()
    this.outputPass.needsSwap = false
    this.outputPass.material.depthTest = false
    this.outputPass.material.depthWrite = false
    let sampleHdr = 'gl_FragColor.rgb = sanitizeHdr(gl_FragColor.rgb);'
    if (quality === 'high') {
      const bloom = new ViewportBloomPass(width, height)
      this.composer.addPass(bloom)
      // WebGL2 的浮点颜色附件扩展保证单采样 R11G11B10F，可用的 MSAA 样本数取决于驱动。
      const gl = renderer.getContext() as WebGL2RenderingContext
      if (gl.getExtension('EXT_color_buffer_float')) {
        const sceneTarget = this.scenePass.target
        const counts: Int32Array = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.R11F_G11F_B10F, gl.SAMPLES)
        if (sceneTarget.samples === 0 || counts.includes(sceneTarget.samples)) tryPackedHdr(renderer, gl, [sceneTarget])
        tryPackedHdr(renderer, gl, [bloom.renderTargetBright, ...bloom.renderTargetsHorizontal, ...bloom.renderTargetsVertical])
      }
      this.outputPass.uniforms.tBloom = { value: bloom.renderTargetsHorizontal[0]!.texture }
      sampleHdr += '\ngl_FragColor.rgb += texture2D(tBloom, vUv).rgb;'
    }
    this.outputPass.material.fragmentShader = this.outputPass.material.fragmentShader
      .replace('void main()', `${SANITIZE_HDR_GLSL}\n${quality === 'high' ? 'uniform sampler2D tBloom;' : ''}\nvoid main()`)
      .replace('// tone mapping', sampleHdr)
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
    // RenderPass 自行清场景深度和颜色，其余目标都由不受深度测试的全屏三角形完整覆盖。
    const renderer = this.composer.renderer
    const autoClear = renderer.autoClear
    renderer.autoClear = false
    try {
      this.composer.render(0)
    } finally {
      renderer.autoClear = autoClear
    }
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

  compileSceneAsync(staging: THREE.Scene, camera: THREE.Camera, lighting: THREE.Scene): Promise<THREE.Object3D> {
    const renderer = this.renderer
    const previous = renderer.getRenderTarget()
    const target = this.slots[0]?.scenePass.target
    const compileTarget = target ?? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })
    try {
      // Select the same linear HDR shader variants as renderViewport.
      renderer.setRenderTarget(compileTarget)
      return renderer.compileAsync(staging, camera, lighting)
    } finally {
      // compileAsync starts compilation synchronously. Restore before the live scene can draw.
      renderer.setRenderTarget(previous)
      if (!target) compileTarget.dispose()
    }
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

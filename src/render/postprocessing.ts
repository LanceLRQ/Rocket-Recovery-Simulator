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
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js'
import type { Viewport } from './cameras'
import type { RenderQuality } from './scene'

/** Bloom 亮度阈值（线性 HDR），让辉光集中在尾焰、等离子体、太阳盘和夜间灯头。 */
export const BLOOM_THRESHOLD = 1.25
export const BLOOM_STRENGTH = 0.35
/**
 * 上采样的 tent 核半径为 0.3，配合粗级 mip 的衰减将光晕收在尾焰、太阳和灯头周围。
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

const BLOOM_MIP_COUNT = 4
const BLOOM_UPSAMPLE_WEIGHTS = [0.8, 0.65, 0.5] as const

const BLOOM_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const BLOOM_PREFILTER_SHADER = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uThreshold;
varying vec2 vUv;
${SANITIZE_HDR_GLSL}

const vec3 luma = vec3(0.2126, 0.7152, 0.0722);

vec4 karisTap(vec2 uv) {
  vec3 rgb = sanitizeHdr(texture2D(tInput, uv).rgb);
  float weight = 1.0 / (1.0 + dot(rgb, luma));
  return vec4(rgb * weight, weight);
}

void main() {
  vec2 offset = 0.5 * uTexelSize;
  vec4 weighted = karisTap(vUv - offset) + karisTap(vUv + offset)
    + karisTap(vUv + vec2(offset.x, -offset.y)) + karisTap(vUv + vec2(-offset.x, offset.y));
  vec3 color = weighted.rgb / weighted.a;
  float brightness = dot(color, luma);
  float knee = max(0.5 * uThreshold, 1e-4);
  float soft = clamp(brightness - uThreshold + knee, 0.0, 2.0 * knee);
  float contribution = max(brightness - uThreshold, soft * soft / (4.0 * knee));
  gl_FragColor = vec4(color * (contribution / max(brightness, 1e-4)), 1.0);
}
`

const BLOOM_DOWNSAMPLE_SHADER = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexelSize;
varying vec2 vUv;

void main() {
  vec2 offset = uTexelSize;
  vec3 color = 4.0 * texture2D(tInput, vUv).rgb
    + texture2D(tInput, vUv - offset).rgb + texture2D(tInput, vUv + offset).rgb
    + texture2D(tInput, vUv + vec2(offset.x, -offset.y)).rgb
    + texture2D(tInput, vUv + vec2(-offset.x, offset.y)).rgb;
  gl_FragColor = vec4(color * 0.125, 1.0);
}
`

const BLOOM_UPSAMPLE_SHADER = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uRadius;
uniform float uWeight;
varying vec2 vUv;

void main() {
  vec2 offset = uTexelSize * mix(0.5, 1.5, uRadius);
  vec2 x = vec2(offset.x, 0.0);
  vec2 y = vec2(0.0, offset.y);
  vec3 color = 4.0 * texture2D(tInput, vUv).rgb;
  color += 2.0 * (texture2D(tInput, vUv - x).rgb + texture2D(tInput, vUv + x).rgb
    + texture2D(tInput, vUv - y).rgb + texture2D(tInput, vUv + y).rgb);
  color += texture2D(tInput, vUv - offset).rgb + texture2D(tInput, vUv + offset).rgb
    + texture2D(tInput, vUv + x - y).rgb + texture2D(tInput, vUv - x + y).rgb;
  gl_FragColor = vec4(color * (uWeight / 16.0), 1.0);
}
`

/** 四级 HDR 目标依次降采样，再加色上采样回半分辨率，交由 OutputPass 合成。 */
export class ViewportBloomPass extends Pass {
  readonly mipTargets: THREE.WebGLRenderTarget[]
  readonly outputTexture: THREE.Texture
  threshold = BLOOM_THRESHOLD
  strength = BLOOM_STRENGTH
  radius = BLOOM_RADIUS

  private readonly quad = new FullScreenQuad()
  private readonly input = { value: null as THREE.Texture | null }
  private readonly texelSize = { value: new THREE.Vector2() }
  private readonly prefilter: THREE.ShaderMaterial
  private readonly downsample: THREE.ShaderMaterial
  private readonly upsample: THREE.ShaderMaterial

  constructor(width: number, height: number) {
    super()
    this.needsSwap = false
    this.mipTargets = Array.from({ length: BLOOM_MIP_COUNT }, (_, level) => {
      const target = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
      })
      target.texture.name = `ViewportBloomPass.mip${level}`
      return target
    })
    this.outputTexture = this.mipTargets[0]!.texture
    this.setSize(width, height)

    const shared = { tInput: this.input, uTexelSize: this.texelSize }
    const material = { vertexShader: BLOOM_VERTEX_SHADER, depthTest: false, depthWrite: false, toneMapped: false }
    this.prefilter = new THREE.ShaderMaterial({
      ...material,
      fragmentShader: BLOOM_PREFILTER_SHADER,
      uniforms: { ...shared, uThreshold: { value: this.threshold } },
    })
    this.downsample = new THREE.ShaderMaterial({
      ...material,
      fragmentShader: BLOOM_DOWNSAMPLE_SHADER,
      uniforms: shared,
    })
    this.upsample = new THREE.ShaderMaterial({
      ...material,
      fragmentShader: BLOOM_UPSAMPLE_SHADER,
      uniforms: { ...shared, uRadius: { value: this.radius }, uWeight: { value: 1 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
    })
  }

  override setSize(width: number, height: number): void {
    this.mipTargets.forEach((target, level) => {
      const scale = 2 ** (level + 1)
      target.setSize(Math.max(1, Math.floor(width / scale)), Math.max(1, Math.floor(height / scale)))
    })
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, scene: THREE.WebGLRenderTarget): void {
    const autoClear = renderer.autoClear
    renderer.autoClear = false
    try {
      const mips = this.mipTargets
      this.prefilter.uniforms.uThreshold!.value = this.threshold
      this.quad.material = this.prefilter
      this.renderMip(renderer, scene, mips[0]!)

      this.quad.material = this.downsample
      for (let level = 1; level < mips.length; level++) {
        this.renderMip(renderer, mips[level - 1]!, mips[level]!)
      }

      // 向仍有降采样内容的目标加色。最粗级的贡献逐级衰减，控制光晕宽度。
      this.quad.material = this.upsample
      this.upsample.uniforms.uRadius!.value = this.radius
      for (let level = mips.length - 2; level >= 0; level--) {
        this.upsample.uniforms.uWeight!.value = BLOOM_UPSAMPLE_WEIGHTS[level]!
        this.renderMip(renderer, mips[level + 1]!, mips[level]!)
      }
    } finally {
      renderer.autoClear = autoClear
    }
  }

  private renderMip(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget, target: THREE.WebGLRenderTarget): void {
    this.input.value = source.texture
    this.texelSize.value.set(1 / source.width, 1 / source.height)
    renderer.setRenderTarget(target)
    this.quad.render(renderer)
  }

  override dispose(): void {
    for (const target of this.mipTargets) target.dispose()
    this.prefilter.dispose()
    this.downsample.dispose()
    this.upsample.dispose()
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
        tryPackedHdr(renderer, gl, bloom.mipTargets)
      }
      this.outputPass.uniforms.tBloom = { value: bloom.outputTexture }
      this.outputPass.uniforms.uStrength = { get value() { return bloom.strength } }
      sampleHdr += '\ngl_FragColor.rgb += uStrength * texture2D(tBloom, vUv).rgb;'
    }
    this.outputPass.material.fragmentShader = this.outputPass.material.fragmentShader
      .replace('void main()', `${SANITIZE_HDR_GLSL}\n${quality === 'high' ? 'uniform sampler2D tBloom;\nuniform float uStrength;' : ''}\nvoid main()`)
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
  private readonly slots: { composer: ViewportComposer; lightweight: boolean }[] = []
  private quality: RenderQuality = 'high'

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
  ) {}

  renderViewport(slot: number, camera: THREE.Camera, viewport: Viewport, options?: { lightweight?: boolean }): void {
    const { width, height } = viewportTargetSize(viewport, this.renderer.getPixelRatio())
    const lightweight = options?.lightweight === true
    let entry = this.slots[slot]
    if (!entry || entry.lightweight !== lightweight) {
      entry?.composer.dispose()
      const composer = new ViewportComposer(this.renderer, this.scene, width, height, lightweight ? 'balanced' : this.quality)
      entry = this.slots[slot] = { composer, lightweight }
    } else {
      entry.composer.setSize(width, height)
    }

    // 中间各 pass 画进渲染目标时用的是目标自己的 viewport/scissor；只有最后
    // 写屏幕的 OutputPass 吃这里设的值。scissor 必须开：three 渲染前的自动清屏
    // （gl.clear）不受 viewport 约束、只受 scissor 约束，不开的话第二个视口会把
    // 第一个视口整片清掉。
    this.renderer.setViewport(viewport.x, viewport.y, viewport.width, viewport.height)
    this.renderer.setScissor(viewport.x, viewport.y, viewport.width, viewport.height)
    this.renderer.setScissorTest(true)
    entry.composer.render(camera)
    this.renderer.setScissorTest(false)
  }

  compileSceneAsync(staging: THREE.Scene, camera: THREE.Camera, lighting: THREE.Scene): Promise<THREE.Object3D> {
    const renderer = this.renderer
    const previous = renderer.getRenderTarget()
    const target = this.slots[0]?.composer.scenePass.target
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
    while (this.slots.length > count) this.slots.pop()?.composer.dispose()
  }

  dispose(): void {
    this.releaseSlotsFrom(0)
  }
}

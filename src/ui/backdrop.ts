/**
 * 全屏底衬：极淡网格 + CRT 扫描线 + 确定性伪随机颗粒。
 *
 * 三者都画在同一张 canvas 上，且都与仿真快照无关——它们只在窗口尺寸变化时
 * 需要重绘。这样 UiRoot.update() 完全不用碰这块 canvas，天然满足"逐帧调用
 * 但不产生副作用"的幂等要求：颗粒噪点如果用 Math.random，两次 update 之间
 * 只要重绘一次画面就会变，幂等断言必挂；固定 seed 的线性同余生成器
 * （LCG，公式与 docs/ui-demo/index-v2.html 的 grain() 一致）保证同一尺寸下
 * 输出逐字节相同。
 */

const GRID_STEP = 48
const GRID_ALPHA = 0.03
const SCAN_STEP = 3
const SCAN_ALPHA = 0.17
const GRAIN_ALPHA = 0.05
/** 固定种子——颗粒图案由此确定，重绘不闪。数值本身没有含义，只要求恒定。 */
const GRAIN_SEED = 20260821

export interface Backdrop {
  /** 容器尺寸变化后调用，重绘网格/扫描线/颗粒。 */
  resize(): void
  dispose(): void
}

/**
 * 线性同余生成器：s 是可变种子，纯函数式地推进，不依赖 Math.random。
 * 导出供测试验证"同一种子必然产出同一序列"，这是幂等断言成立的根基。
 */
export function nextSeed(s: number): number {
  return (s * 1103515245 + 12345) & 0x7fffffff
}

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.strokeStyle = `rgba(255,255,255,${GRID_ALPHA})`
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = 0; x <= w; x += GRID_STEP) {
    ctx.moveTo(x + 0.5, 0)
    ctx.lineTo(x + 0.5, h)
  }
  for (let y = 0; y <= h; y += GRID_STEP) {
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(w, y + 0.5)
  }
  ctx.stroke()
}

function drawScanlines(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save()
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = `rgba(0,0,0,${SCAN_ALPHA})`
  for (let y = 0; y < h; y += SCAN_STEP) {
    ctx.fillRect(0, y, w, 1)
  }
  ctx.restore()
}

function drawGrain(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save()
  ctx.globalAlpha = GRAIN_ALPHA
  ctx.fillStyle = '#fff'
  let seed = GRAIN_SEED
  const count = Math.floor((w * h) / 1100)
  for (let i = 0; i < count; i++) {
    seed = nextSeed(seed)
    const x = (seed >> 7) % w
    const y = (seed >> 16) % h
    ctx.fillRect(x, y, 1, 1)
  }
  ctx.restore()
}

/**
 * @param canvas .ui-backdrop，铺满视口、pointer-events:none。
 */
export function createBackdrop(canvas: HTMLCanvasElement): Backdrop {
  const ctx = canvas.getContext('2d')

  function resize(): void {
    if (!ctx) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    // jsdom / 尚未布局时宽高为 0，画布内容留空即可，不必抛错。
    if (!w || !h) return
    canvas.width = w * dpr
    canvas.height = h * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    drawGrid(ctx, w, h)
    drawGrain(ctx, w, h)
    drawScanlines(ctx, w, h)
  }

  function dispose(): void {
    // canvas 本身随容器一起被移除，这里无额外监听器需要解绑。
  }

  resize()

  return { resize, dispose }
}

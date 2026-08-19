/**
 * 入口装配点。
 *
 * 阶段 0 仅验证基建可用；仿真主循环、渲染与 UI 装配在阶段 2 完成，
 * 届时此文件替换为 simulation / renderer / ui 的组装逻辑。
 * 详见 docs/04-architecture.md 第 5 节。
 */
import { FALCON9, minLandingTWR } from '@/vehicle/falcon9'
import { EARTH } from '@/core/constants'

const app = document.querySelector<HTMLDivElement>('#app')
if (app) {
  const twr = minLandingTWR()
  app.innerHTML = `
    <pre style="font: 13px/1.7 ui-monospace, monospace; padding: 24px;">
猎鹰 9 号一级回收模拟 · 阶段 0 基建就绪

一级发动机       ${FALCON9.stage1.engineCount} × Merlin 1D+
海平面单台推力   ${(FALCON9.stage1.thrustSeaLevel / 1000).toFixed(0)} kN
节流下限         ${(FALCON9.stage1.throttleMin * 100).toFixed(0)}%
地球赤道半径     ${(EARTH.equatorialRadius / 1000).toFixed(1)} km

着陆最小推重比   ${twr.toFixed(3)}  ${twr > 1 ? '→ 无法悬停，必须 hoverslam' : ''}
    </pre>`
}

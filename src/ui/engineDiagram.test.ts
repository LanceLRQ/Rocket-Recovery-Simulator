// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { G0 } from '@/core/constants'
import { resetLocaleForTests, toggleLocale } from '@/i18n'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import { CZ10B_SPEC } from '@/vehicle/cz10b'
import { STARSHIP_SPEC } from '@/vehicle/starship'
import { SUPER_HEAVY_SPEC } from '@/vehicle/superHeavy'
import { ZHUQUE3_SPEC } from '@/vehicle/zhuque3'
import { NEW_GLENN_SPEC } from '@/vehicle/newGlenn'
import type { ActuatorState } from '@/types'
import { createEngineDiagramPanel } from './engineDiagram'
import { refreshLocalized } from './localizedDom'

it('朱雀工程机盘把中心机和四台交错外圈机标为可摆动，三机回收全部可摆动', () => {
  const panel = createEngineDiagramPanel()
  panel.update(makeActuatorState({ enginesFiring: 3 }), ZHUQUE3_SPEC)
  const lights = [...panel.element.querySelectorAll('.ui-engine-light')]
  expect(lights.flatMap((light, index) => light.classList.contains('ui-engine-light--gimballed') ? [index] : []))
    .toEqual([0, 1, 3, 5, 7])
  expect(lights.flatMap((light, index) => light.classList.contains('ui-engine-light--on') ? [index] : [])).toEqual([0, 1, 5])
  expect(panel.element.textContent).toContain('TQ-12A')
  expect(panel.element.textContent).toContain('5 台可摆动')
  expect(panel.element.textContent).toContain('9 / 3 / 1 编组')
})

function makeActuatorState(overrides: Partial<ActuatorState> = {}): ActuatorState {
  return {
    throttleActual: 0.42,
    enginesFiring: 3,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 1,
    ...overrides,
  }
}

it('新格伦工程机盘随三机刹车和单机悬停切换实际点亮的 BE-4 喷口', () => {
  const panel = createEngineDiagramPanel()
  panel.update(makeActuatorState({ enginesFiring: 3 }), NEW_GLENN_SPEC)
  const lights = [...panel.element.querySelectorAll('.ui-engine-light')]
  const firing = () => lights.flatMap((light, index) => light.classList.contains('ui-engine-light--on') ? [index] : [])
  expect(lights).toHaveLength(7)
  expect(firing()).toEqual([0, 1, 4])
  expect(panel.element.textContent).toContain('7 / 3 / 1 编组')
  panel.update(makeActuatorState({ enginesFiring: 1 }), NEW_GLENN_SPEC)
  expect(firing()).toEqual([0])
})

it('长征十号乙点阵标出三种型号及每一组实际点火喷口', () => {
  const panel = createEngineDiagramPanel()
  panel.update(makeActuatorState({ enginesFiring: 3 }), CZ10B_SPEC)
  const lights = [...panel.element.querySelectorAll<HTMLElement>('.ui-engine-light')]
  expect(lights).toHaveLength(7)
  expect(lights.map(light => light.textContent)).toEqual(['N', 'N', 'P', 'L', 'N', 'P', 'L'])
  expect(lights.map(light => light.dataset.engineCode)).toEqual(lights.map(light => light.textContent))
  expect(lights[0].classList.contains('ui-engine-light--center')).toBe(true)
  const offsets = lights.map(light => [parseFloat(light.style.left) - 50, parseFloat(light.style.top) - 50])
  expect(offsets[0]).toEqual([0, 0])
  expect(offsets[1]).toEqual([0, -38])
  for (const [index, [x, y]] of offsets.slice(1).entries()) {
    const [oppositeX, oppositeY] = offsets[1 + (index + 3) % 6]
    expect(Math.hypot(x, y)).toBeCloseTo(38)
    expect(x + oppositeX).toBeCloseTo(0)
    expect(y + oppositeY).toBeCloseTo(0)
  }
  expect(lights.flatMap((light, index) => light.classList.contains('ui-engine-light--gimballed') ? [index] : []))
    .toEqual([0, 1, 4])
  for (const [count, expected] of [[7, [0, 1, 2, 3, 4, 5, 6]], [2, [1, 4]], [3, [0, 2, 5]], [1, [0]], [0, []]] as const) {
    panel.update(makeActuatorState({ enginesFiring: count }), CZ10B_SPEC)
    expect(lights.flatMap((light, index) => light.classList.contains('ui-engine-light--on') ? [index] : []))
      .toEqual(expected)
  }
  expect(panel.element.textContent).toContain('7 → 2N → 1N+2P → 1N')
  expect(panel.element.dataset.propellant).toBe('kerosene')
  expect(readEngineRowValue(panel.element, '1 · YF-100N 中心')).toBe('0%')
  expect(readEngineRowValue(panel.element, '4 · YF-100L 外圈')).toBe('0%')
  toggleLocale()
  try {
    refreshLocalized(panel.element)
    expect(readEngineRowValue(panel.element, '1 · YF-100N Center')).toBe('0%')
    expect(readEngineRowValue(panel.element, '3 · YF-100P Outer')).toBe('0%')
  } finally {
    resetLocaleForTests()
  }
})

/** 按台号标签（"M1".."M9"）读取该台节流行的百分比文本。 */
function readEngineRowValue(root: HTMLElement, label: string): string | null | undefined {
  const rows = Array.from(root.querySelectorAll('.ui-enginediagram__list .ui-enginediagram__bar'))
  const match = rows.find((row) => row.querySelector('.ui-enginediagram__bar-label')?.textContent === label)
  return match?.querySelector('.ui-enginediagram__bar-value')?.textContent
}

function readEngineRowFillWidth(root: HTMLElement, label: string): string | undefined {
  const rows = Array.from(root.querySelectorAll('.ui-enginediagram__list .ui-enginediagram__bar'))
  const match = rows.find((row) => row.querySelector('.ui-enginediagram__bar-label')?.textContent === label)
  const fill = match?.querySelector('.ui-enginediagram__bar-fill') as HTMLElement | undefined
  return fill?.style.width
}

describe('发动机工作示意图', () => {
  it('由载具规格切换推进剂配色，同一车型变更推进剂时复用喷口', () => {
    const panel = createEngineDiagramPanel()
    const actuator = makeActuatorState()
    expect(panel.element.dataset.propellant).toBe('kerosene')

    panel.update(actuator, STARSHIP_SPEC)
    expect(panel.element.dataset.propellant).toBe('methane')
    const light = panel.element.querySelector('.ui-engine-light')

    panel.update(actuator, { ...STARSHIP_SPEC, propellant: 'KEROSENE' })
    expect(panel.element.dataset.propellant).toBe('kerosene')
    expect(panel.element.querySelector('.ui-engine-light')).toBe(light)
  })

  it('点火灯不使用裁切伪元素绘制十字', () => {
    const css = readFileSync('src/ui/engineDiagram.css', 'utf8')
    expect(css).not.toMatch(/\.ui-engine-light[^{}]*::(?:before|after)\s*\{[^}]*\bclip-path\s*:/)
  })

  it('发动机型号和点火喷口由载具规格提供', () => {
    const panel = createEngineDiagramPanel()
    panel.update(makeActuatorState({ enginesFiring: 3 }), {
      ...SUPER_HEAVY_SPEC,
      engineDisplay: { name: ['试验发动机', 'Test Engine'], tvc: ['试验 TVC', 'Test TVC'] },
      firingNozzles: () => [0, 3, 12],
    })
    expect(panel.element.querySelector('.ui-enginediagram__type')?.textContent).toBe('试验发动机')
    const lights = [...panel.element.querySelectorAll('.ui-engine-light')]
    expect(lights.flatMap((light, index) => light.classList.contains('ui-engine-light--on') ? [index] : []))
      .toEqual([0, 3, 12])
  })

  it('飞船显示六台：三台海平面可点亮，三台真空始终关闭', () => {
    const panel = createEngineDiagramPanel()
    for (const enginesFiring of [3, 1, 0] as const) {
      panel.update(makeActuatorState({ enginesFiring }), STARSHIP_SPEC)
      const lights = panel.element.querySelectorAll('.ui-engine-light')
      expect(lights.length).toBe(6)
      expect(panel.element.querySelectorAll('.ui-enginediagram__list .ui-enginediagram__bar').length).toBe(6)
      expect(panel.element.textContent).toContain(`点火 ${enginesFiring} / 6 台（可用海平面机 3 台）`)
      expect(lights[0]!.classList.contains('ui-engine-light--on')).toBe(enginesFiring > 0)
      for (let i = 3; i < 6; i++) {
        expect(lights[i]!.classList.contains('ui-engine-light--on')).toBe(false)
        expect(readEngineRowValue(panel.element, `M${i + 1} 真空`)).toBe('0%')
      }
    }
  })

  it('发动机与推进剂余量分组展示', () => {
    const panel = createEngineDiagramPanel()
    expect([...panel.element.querySelectorAll('.ui-panel__title')].map(title => title.textContent))
      .toEqual(['发动机工况', '推进剂余量'])
  })

  it('按 enginesFiring 点亮对应数量的灯，0/1/3/9 台均正确', () => {
    const panel = createEngineDiagramPanel()

    panel.update(makeActuatorState({ enginesFiring: 0 }), FALCON9_SPEC)
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(0)

    panel.update(makeActuatorState({ enginesFiring: 1 }), FALCON9_SPEC)
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(1)

    panel.update(makeActuatorState({ enginesFiring: 3 }), FALCON9_SPEC)
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(3)

    panel.update(makeActuatorState({ enginesFiring: 9 }), FALCON9_SPEC)
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(9)
  })

  it('汇总行文本为「点火 N / 9 台」', () => {
    const panel = createEngineDiagramPanel()
    panel.update(makeActuatorState({ enginesFiring: 3 }), FALCON9_SPEC)
    expect(panel.element.textContent).toContain('点火 3 / 9 台')

    panel.update(makeActuatorState({ enginesFiring: 0 }), FALCON9_SPEC)
    expect(panel.element.textContent).toContain('点火 0 / 9 台')
  })

  it('各台节流列表：点火中的台显示 throttleActual，未点火的台显示 0——全局统一节流，没有每台独立通道', () => {
    const panel = createEngineDiagramPanel()
    // enginesFiring=3 时点亮索引 [0,1,5]，对应 M1/M2/M6；其余台未点火。
    panel.update(makeActuatorState({ enginesFiring: 3, throttleActual: 0.42 }), FALCON9_SPEC)

    expect(readEngineRowValue(panel.element, 'M1')).toBe('42%')
    expect(readEngineRowValue(panel.element, 'M2')).toBe('42%')
    expect(readEngineRowValue(panel.element, 'M6')).toBe('42%')

    expect(readEngineRowValue(panel.element, 'M3')).toBe('0%')
    expect(readEngineRowValue(panel.element, 'M9')).toBe('0%')
    expect(readEngineRowFillWidth(panel.element, 'M3')).toBe('0%')
  })

  it('折叠区默认折叠，点击 summary 后展开，aria-expanded 跟随切换', () => {
    const panel = createEngineDiagramPanel()
    const details = panel.element.querySelector('.ui-enginediagram__details') as HTMLDetailsElement
    const summary = details.querySelector('summary') as HTMLElement

    expect(details.open).toBe(false)
    expect(summary.getAttribute('aria-expanded')).toBe('false')

    summary.click()
    expect(details.open).toBe(true)
    expect(summary.getAttribute('aria-expanded')).toBe('true')

    summary.click()
    expect(details.open).toBe(false)
    expect(summary.getAttribute('aria-expanded')).toBe('false')
  })

  it('折叠区文案说明当前是统一节流', () => {
    const panel = createEngineDiagramPanel()
    const summary = panel.element.querySelector('.ui-enginediagram__details summary') as HTMLElement
    expect(summary.textContent).toContain('统一节流')
  })

  it('throttleActual 为 NaN 时不会把 "NaN" 写进 style.width，数值文本显示占位符', () => {
    const panel = createEngineDiagramPanel()
    panel.update(makeActuatorState({ enginesFiring: 1, throttleActual: NaN }), FALCON9_SPEC)

    const rows = Array.from(panel.element.querySelectorAll('.ui-enginediagram__bar-fill')) as HTMLElement[]
    for (const fill of rows) {
      expect(fill.style.width).not.toContain('NaN')
    }

    expect(readEngineRowValue(panel.element, 'M1')).toBe('—')
    // 未点火台永远是 0，与 throttleActual 是否 NaN 无关。
    expect(readEngineRowValue(panel.element, 'M3')).toBe('0%')
  })

  it('猎鹰盘面使用一台中心机与八台外环发动机', () => {
    const panel = createEngineDiagramPanel()
    expect(panel.element.querySelectorAll('.ui-engine-light').length).toBe(9)
    expect(panel.element.querySelector('.ui-engine-light--center')).not.toBeNull()
  })

  it('圆盘使用 1:1 受限宽度，超重保持三个喷管环和固定外环', () => {
    const css = readFileSync('src/ui/engineDiagram.css', 'utf8')
    const rule = css.match(/\.ui-engine-matrix\s*\{([^}]+)\}/)?.[1]
    expect(rule).toMatch(/aspect-ratio:\s*1\s*\/\s*1/)
    expect(rule).toMatch(/width:\s*min\(100%,\s*128px\)/)
    expect(rule).toMatch(/margin-inline:\s*auto/)

    const panel = createEngineDiagramPanel()
    panel.update(makeActuatorState({ enginesFiring: 33, gimbalPitch: 0.03 }), SUPER_HEAVY_SPEC)
    expect(panel.element.querySelectorAll('.ui-engine-ring')).toHaveLength(3)
    expect(panel.element.querySelectorAll('.ui-engine-light--on')).toHaveLength(33)
    expect(panel.element.querySelectorAll('.ui-engine-light--gimballed')).toHaveLength(13)
    expect(panel.element.querySelector('.ui-engine-matrix')?.getAttribute('style')).toContain('--tvc-pitch:')
  })

  it('报告实推力、TWR、主推进剂吨数与冷气公斤数，并独立标记低液位', () => {
    const panel = createEngineDiagramPanel()
    const readings = {
      thrustN: 500_000,
      massKg: 25_000,
      fuel: { mProp: 1_500, mRcs: 45 },
      initialFuel: { mProp: 20_000, mRcs: 90 },
    }
    panel.update(makeActuatorState(), FALCON9_SPEC, readings)
    const prop = panel.element.querySelector<HTMLElement>('[data-fuel="main"]')!
    const rcs = panel.element.querySelector<HTMLElement>('[data-fuel="rcs"]')!
    expect(panel.element.textContent).toContain('500.0 kN')
    expect(panel.element.textContent).toContain((readings.thrustN / (readings.massKg * G0)).toFixed(2))
    expect(prop.textContent).toContain('1.50 t')
    expect(prop.textContent).toContain('7.5%')
    expect(prop.dataset.low).toBeDefined()
    expect(rcs.textContent).toContain('45.0 kg')
    expect(rcs.textContent).toContain('50.0%')
    expect(rcs.dataset.low).toBeUndefined()
    expect(panel.element.querySelectorAll('.ui-enginediagram__axis-deadband')).toHaveLength(3)
  })

  it('RCS 状态随 rcsFiring 切换文案与高亮', () => {
    const panel = createEngineDiagramPanel()
    const status = panel.element.querySelector('.ui-enginediagram__rcs-status') as HTMLElement

    panel.update(makeActuatorState({ rcsFiring: false }), FALCON9_SPEC)
    expect(status.textContent).toContain('关闭')
    expect(status.classList.contains('ui-enginediagram__rcs-status--on')).toBe(false)

    panel.update(makeActuatorState({ rcsFiring: true }), FALCON9_SPEC)
    expect(status.textContent).toContain('喷气中')
    expect(status.classList.contains('ui-enginediagram__rcs-status--on')).toBe(true)
  })

  it('三轴力矩条：正值从中点向右、负值向左、零收敛为空条加占位符', () => {
    const panel = createEngineDiagramPanel()
    // 量程 ±16000 N·m（RCS_MAX_TORQUE_PER_AXIS = 1000 N × 16 m）。
    // 取半量程 8000：轨道半宽是 50%，故填充应为 25%。
    panel.update(
      makeActuatorState({ rcsFiring: true, rcsTorque: { x: 8000, y: -8000, z: 0 } }), FALCON9_SPEC,)
    const axes = Array.from(panel.element.querySelectorAll('.ui-enginediagram__axis'))
    const [roll, pitch, yaw] = axes.map((a) => ({
      fill: a.querySelector('.ui-enginediagram__axis-fill') as HTMLElement,
      value: a.querySelector('.ui-enginediagram__axis-value')?.textContent,
    }))

    // 正：左边界停在中点，向右伸出 25%
    expect(roll!.fill.style.left).toBe('50%')
    expect(roll!.fill.style.width).toBe('25%')
    expect(roll!.value).toBe('+8.0')

    // 负：右边界停在中点，即左边界回退 25%
    expect(pitch!.fill.style.left).toBe('25%')
    expect(pitch!.fill.style.width).toBe('25%')
    expect(pitch!.value).toBe('-8.0')

    // 零：这一轴没在喷气，不是"喷了但恰好为零"
    expect(yaw!.fill.style.width).toBe('0%')
    expect(yaw!.value).toBe('—')
  })

  it('力矩超出单轴上限时夹到满量程，不会画出轨道之外', () => {
    const panel = createEngineDiagramPanel()
    panel.update(makeActuatorState({ rcsFiring: true, rcsTorque: { x: 99_999, y: -99_999, z: 0 } }), FALCON9_SPEC)
    const fills = Array.from(
      panel.element.querySelectorAll('.ui-enginediagram__axis-fill'),
    ) as HTMLElement[]
    expect(fills[0]!.style.width).toBe('50%')
    expect(fills[0]!.style.left).toBe('50%')
    expect(fills[1]!.style.width).toBe('50%')
    expect(fills[1]!.style.left).toBe('0%')
  })

  it('力矩为 NaN 时不会把 "NaN" 写进 style.left/width', () => {
    const panel = createEngineDiagramPanel()
    panel.update(makeActuatorState({ rcsTorque: { x: NaN, y: NaN, z: NaN } }), FALCON9_SPEC)
    const fills = Array.from(
      panel.element.querySelectorAll('.ui-enginediagram__axis-fill'),
    ) as HTMLElement[]
    for (const fill of fills) {
      expect(fill.style.left).not.toContain('NaN')
      expect(fill.style.width).not.toContain('NaN')
    }
  })

  it('连续调用 update 两次后 DOM 节点总数不变，不重建 DOM', () => {
    const panel = createEngineDiagramPanel()
    const actuator = makeActuatorState()
    panel.update(actuator, FALCON9_SPEC)
    const lights = panel.element.querySelectorAll<HTMLElement>('.ui-engine-light')
    const delays = Array.from(lights, light => light.style.getPropertyValue('--ignite-delay'))
    expect(delays[0]).toBe('0ms')
    expect(delays[1]).toBe('25ms')
    expect(delays.at(-1)).toBe('150ms')
    expect(new Set(delays).size).toBe(lights.length)
    const firstCount = panel.element.querySelectorAll('*').length
    panel.update(actuator, FALCON9_SPEC)
    const secondCount = panel.element.querySelectorAll('*').length
    expect(secondCount).toBe(firstCount)
    const updatedLights = panel.element.querySelectorAll('.ui-engine-light')
    lights.forEach((light, index) => expect(updatedLights[index]).toBe(light))
    // innerHTML 幂等，进一步确认没有重建导致的属性顺序抖动。
    const html = panel.element.innerHTML
    panel.update(actuator, FALCON9_SPEC)
    expect(panel.element.innerHTML).toBe(html)
  })
})

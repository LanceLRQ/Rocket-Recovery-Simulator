// @vitest-environment jsdom
/**
 * 参数面板的行为测试，只覆盖"任务剖面"这一组新控件。
 *
 * 面板本身不持有仿真真值（见 paramEditor.ts 顶部注释），所以这里验的只有两件事：
 * 控件改动是否被翻译成正确量纲的 config 补丁，以及只对某个剖面有意义的控件
 * 是否随剖面显隐。
 */

import { describe, expect, it, vi } from 'vitest'
import type { SimConfig } from '@/types'
import type { UiCallbacks } from './index'
import { starshipCatchConfig } from '@/vehicle/starship'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { solveEntryInterface } from '@/sim/entryInterfacePlacement'
vi.mock('@/sim/entryInterfacePlacement', () => ({ solveEntryInterface: vi.fn() }))
import { createParamEditorPanel } from './paramEditor'

const SOLVED_SITE = { name: 'ASOG', latitude: 28.263, longitude: -73.468, elevation: 0 }

function makeCallbacks(overrides: Partial<UiCallbacks> = {}): UiCallbacks {
  return {
    onConfigChange: vi.fn(),
    onMissionChange: vi.fn(),
    onReset: vi.fn(),
    onTogglePause: vi.fn(),
    onStep: vi.fn(),
    onCameraChange: vi.fn(),
    onNightModeChange: vi.fn(),
    onExportRun: vi.fn(),
    onSolveDroneShipPlacement: vi.fn(() => ({
      site: SOLVED_SITE,
      residual: 33,
      iterations: 3,
      converged: true,
      stalled: false,
    })),
    ...overrides,
  }
}

function mount(config: SimConfig, callbacks: UiCallbacks) {
  const panel = createParamEditorPanel(config, callbacks)
  document.body.appendChild(panel.element)
  return panel
}

/** 按可见文案定位控件所在的 .ui-field，避免依赖 DOM 结构里的下标。 */
function fieldByLabel(root: HTMLElement, label: string): HTMLElement {
  const found = Array.from(root.querySelectorAll('.ui-field')).find(
    (f) => f.querySelector('.ui-field__label')?.textContent === label,
  )
  if (!found) throw new Error(`未找到标签为「${label}」的控件`)
  return found as HTMLElement
}

function setRange(root: HTMLElement, label: string, value: number): void {
  const input = fieldByLabel(root, label).querySelector('input') as HTMLInputElement
  input.value = String(value)
  input.dispatchEvent(new Event('input'))
}

/** 等一帧，让 requestAnimationFrame 里的解算回调跑完。 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

describe('参数面板 · 任务剖面', () => {
  it('画质默认高画质，切换后回传档位且跨任务保留', () => {
    const onRenderQualityChange = vi.fn()
    const panel = mount(defaultSimConfig(), makeCallbacks({ onRenderQualityChange }))
    const select = fieldByLabel(panel.element, '渲染画质').querySelector('select')!
    expect(select.value).toBe('high')
    expect(select.labels?.[0]?.textContent).toBe('渲染画质')
    select.value = 'balanced'
    select.dispatchEvent(new Event('change'))
    expect(onRenderQualityChange).toHaveBeenCalledExactlyOnceWith('balanced')
    panel.selectMission('SHIP_CATCH')
    expect(fieldByLabel(panel.element, '渲染画质').querySelector('select')!.value).toBe('balanced')
  })

  it('优先使用 EI 解算回调，并显示迭代进度', async () => {
    const config = starshipCatchConfig()
    const onSolveEntryInterface = vi.fn<NonNullable<UiCallbacks['onSolveEntryInterface']>>()
    const callbacks = makeCallbacks({ onSolveEntryInterface })
    const panel = mount(config, callbacks)
    const button = [...panel.element.querySelectorAll('button')].find(b => b.textContent === '重新解算 EI')!
    const result = {
      entryInterface: { ...config.entryInterface!, altitude: 125000 },
      residual: 21000, iterations: 1, converged: true, stalled: false, elapsedMs: 12000, evaluationMs: [12000],
    }
    onSolveEntryInterface.mockImplementation(async (_config, onProgress) => {
      onProgress(1, 21000)
      return result
    })
    button.click()
    expect(button.disabled).toBe(true)
    expect(panel.element.textContent).toContain('第 1 次：交接投影残差 21.0 km')
    await Promise.resolve()
    expect(callbacks.onConfigChange).toHaveBeenCalledExactlyOnceWith({ entryInterface: result.entryInterface })
    expect(button.disabled).toBe(false)
  })

  it('异步驳船解算期间保持禁用，返回结果后恢复', async () => {
    const result = { site: SOLVED_SITE, residual: 33, iterations: 3, converged: true, stalled: false }
    let resolve!: (value: typeof result) => void
    const promise = new Promise<typeof result>(done => { resolve = done })
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, makeCallbacks({
      onSolveDroneShipPlacement: () => promise,
    }))
    const row = fieldByLabel(panel.element, '驳船布放')
    const button = row.querySelector('button')!
    button.click()
    await nextFrame()
    expect(button.disabled).toBe(true)
    expect(row.textContent).toContain('解算中')
    resolve(result)
    await promise
    expect(button.disabled).toBe(false)
    expect(row.textContent).toContain('残差 33 m')
  })

  it('飞船分区隐藏上升段并按箭型恢复默认控件与数值', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)
    const changeMission = (value: string) => {
      const select = fieldByLabel(panel.element, '任务').querySelector('select')!
      select.value = value
      select.dispatchEvent(new Event('change'))
    }
    changeMission('SHIP_CATCH')
    expect(fieldByLabel(panel.element, '飞船干质量 (kg)').querySelector('input')!.value).toBe('120000')
    expect(fieldByLabel(panel.element, '着陆推进剂 (t，重跑后生效)').querySelector('input')!.value).toBe('20')
    expect(fieldByLabel(panel.element, '3 → 1 台切换速度')).toBeDefined()
    for (const label of ['发射方位角', '载荷质量 (kg)', 'Pitch Kick 偏置', '引力转弯触发']) {
      expect(panel.element.textContent).not.toContain(label)
    }
    const propellant = fieldByLabel(panel.element, '着陆推进剂 (t，重跑后生效)').querySelector('input')!
    propellant.value = '18'
    propellant.dispatchEvent(new Event('change'))
    expect(callbacks.onConfigChange).toHaveBeenCalledWith({ initialPropellantMass: 18000 })
    vi.mocked(callbacks.onConfigChange).mockClear()
    for (const value of ['-1', '21', '']) {
      propellant.value = value
      propellant.dispatchEvent(new Event('change'))
    }
    expect(callbacks.onConfigChange).not.toHaveBeenCalled()
    changeMission('F9_RTLS')
    expect(fieldByLabel(panel.element, '一级干质量 (kg)').querySelector('input')!.value).toBe('25600')
    expect(fieldByLabel(panel.element, '发射方位角')).toBeDefined()
    expect(fieldByLabel(panel.element, 'Pitch Kick 偏置')).toBeDefined()
    expect(panel.element.textContent).not.toContain('着陆推进剂')
  })

  it('发射方位角以角度显示、以弧度回传——量纲翻译不能漏', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)

    setRange(panel.element, '发射方位角', 135)

    expect(callbacks.onConfigChange).toHaveBeenCalledWith({ launchAzimuth: (135 * Math.PI) / 180 })
  })

  it('方位角读数带方位标注，便于对照', () => {
    const panel = mount({ ...defaultSimConfig(), launchAzimuth: Math.PI / 2 }, makeCallbacks())
    const value = fieldByLabel(panel.element, '发射方位角').querySelector('.ui-field__value')
    expect(value?.textContent).toContain('东')
  })

  it('载荷质量原样回传', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)
    const input = fieldByLabel(panel.element, '载荷质量 (kg)').querySelector('input') as HTMLInputElement

    input.value = '5500'
    input.dispatchEvent(new Event('change'))

    expect(callbacks.onConfigChange).toHaveBeenCalledWith({ payloadMass: 5500 })
  })

  it('RTLS 下隐藏驳船布放（LZ-1 是固定设施，没有布放这回事）', () => {
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'RTLS' }, makeCallbacks())
    expect(fieldByLabel(panel.element, '驳船布放').hidden).toBe(true)
  })

  it('切到 ASDS 任务后驳船布放显现，并把整套任务配置交给装配层', () => {
    const callbacks = makeCallbacks()
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'RTLS' }, callbacks)
    const select = fieldByLabel(panel.element, '任务').querySelector('select') as HTMLSelectElement

    select.value = 'F9_ASDS'
    select.dispatchEvent(new Event('change'))

    expect(fieldByLabel(panel.element, '驳船布放').hidden).toBe(false)
    expect(callbacks.onMissionChange).toHaveBeenCalledWith(expect.objectContaining({ vehicle: 'FALCON9', recoveryMode: 'ASDS' }))
  })

  it('切到超重塔臂捕获：按新箭型重建控件，出现捕获参数与塔顶机位，隐藏猎鹰专有项', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)
    const select = fieldByLabel(panel.element, '任务').querySelector('select') as HTMLSelectElement

    select.value = 'SH_CATCH'
    select.dispatchEvent(new Event('change'))

    expect(callbacks.onMissionChange).toHaveBeenCalledWith(expect.objectContaining({ vehicle: 'SUPER_HEAVY', recoveryMode: 'TOWER_CATCH' }))
    const dryMass = fieldByLabel(panel.element, '助推器干质量 (kg)').querySelector('input') as HTMLInputElement
    expect(Number(dryMass.value)).toBe(250_000)
    expect(fieldByLabel(panel.element, '偏置横移距离')).toBeDefined()
    expect(panel.element.textContent).not.toContain('着陆发动机台数')
    const camera = fieldByLabel(panel.element, '相机视角').querySelector('select') as HTMLSelectElement
    expect([...camera.options].map((o) => o.value)).toContain('TOWER')
    expect([...camera.options].map((o) => o.value)).toContain('ENTRY')
  })

  it('切到飞船任务后使用 EI 默认配置，并能切回猎鹰', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)
    let select = fieldByLabel(panel.element, '任务').querySelector('select') as HTMLSelectElement
    select.value = 'SHIP_CATCH'
    select.dispatchEvent(new Event('change'))
    expect(callbacks.onMissionChange).toHaveBeenCalledWith(expect.objectContaining({ vehicle: 'STARSHIP', entryInterface: expect.objectContaining({ altitude: 120_000 }) }))
    select = fieldByLabel(panel.element, '任务').querySelector('select') as HTMLSelectElement
    select.value = 'F9_RTLS'
    select.dispatchEvent(new Event('change'))
    expect(callbacks.onMissionChange).toHaveBeenLastCalledWith(defaultSimConfig())
  })

  it('飞船 EI 输入以当前配置发出补丁，按钮使用当前参数解算', async () => {
    const callbacks = makeCallbacks()
    const panel = mount(starshipCatchConfig(), callbacks)
    const altitude = fieldByLabel(panel.element, 'EI 高度 (km)').querySelector('input')!
    altitude.value = '125'
    altitude.dispatchEvent(new Event('change'))
    expect(callbacks.onConfigChange).toHaveBeenLastCalledWith(expect.objectContaining({ entryInterface: expect.objectContaining({ altitude: 125000 }) }))
    expect(panel.element.textContent).toContain('重新解算 EI')
    expect(panel.element.textContent).toContain('交接点地面投影')
    vi.mocked(solveEntryInterface).mockResolvedValue({ entryInterface: { ...starshipCatchConfig().entryInterface!, altitude: 125000 }, residual: 10000, iterations: 2, converged: true, stalled: false, elapsedMs: 30000, evaluationMs: [15000, 15000] })
    const button = [...panel.element.querySelectorAll('button')].find(b => b.textContent === '重新解算 EI')!
    button.click()
    await Promise.resolve()
    expect(solveEntryInterface).toHaveBeenLastCalledWith(expect.objectContaining({ entryInterface: expect.objectContaining({ altitude: 125000 }) }), expect.anything())
    expect(panel.element.textContent).toContain('已收敛')
  })

  it('未布放时如实显示"固定默认位置"，不假装已经摆对', () => {
    // defaultSimConfig() 现在自带解算过的 droneShipSite，不再是 null——这里
    // 要测的是「droneShipSite 为 null」这条兜底文案本身还在，显式传 null
    // 复现这个状态，而不是依赖默认配置恰好落在这一分支。
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'ASDS', droneShipSite: null }, makeCallbacks())
    const status = fieldByLabel(panel.element, '驳船布放').querySelector('.ui-field__value')
    expect(status?.textContent).toContain('固定默认位置')
  })

  it('默认配置带的是预置解，面板要标出来，不能冒充本次解算结果', () => {
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, makeCallbacks())
    const status = fieldByLabel(panel.element, '驳船布放').querySelector('.ui-field__value')
    expect(status?.textContent).toContain('预置解')
  })

  it('点击解算：先禁用按钮并给出"解算中"提示，再在下一帧出结果', async () => {
    const callbacks = makeCallbacks()
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, callbacks)
    const row = fieldByLabel(panel.element, '驳船布放')
    const button = row.querySelector('button') as HTMLButtonElement
    const status = row.querySelector('.ui-field__value') as HTMLElement

    button.click()
    // 关键：解算同步阻塞数秒，必须在让出绘制之前就把状态改掉，
    // 否则用户看到的是整页卡死而不是"在算"。
    expect(button.disabled).toBe(true)
    expect(status.textContent).toContain('解算中')
    expect(callbacks.onSolveDroneShipPlacement).not.toHaveBeenCalled()

    await nextFrame()

    expect(callbacks.onSolveDroneShipPlacement).toHaveBeenCalledOnce()
    expect(status.textContent).toContain('28.263')
    expect(status.textContent).toContain('残差 33 m')
    expect(button.disabled).toBe(false)
  })

  it('解算未收敛时显示残差并标明未收敛，不冒充成功', async () => {
    const callbacks = makeCallbacks({
      onSolveDroneShipPlacement: vi.fn(() => ({
        site: SOLVED_SITE,
        residual: 12_345,
        iterations: 6,
        converged: false,
        stalled: false,
      })),
    })
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, callbacks)
    const row = fieldByLabel(panel.element, '驳船布放')
    ;(row.querySelector('button') as HTMLButtonElement).click()
    await nextFrame()

    const status = row.querySelector('.ui-field__value') as HTMLElement
    expect(status.textContent).toContain('未收敛')
    expect(status.textContent).toContain('12.3 km')
  })

  /**
   * 停滞与未收敛都是 `converged: false`，但对用户的含义相反：停滞是"已经到
   * 残差地板了，这个解可用且已是全程最优"（docs/06 E70），未收敛是"迭代次数
   * 用尽，解不可用"。
   *
   * 这条同时守住一个显示 bug：停滞时残差是**米级**，走未收敛那条 km 分支会
   * 显示成"未收敛，残差 0.0 km"——数值被抹平，语义还反了。
   */
  it('解算停滞时按米级显示残差地板，不说成未收敛', async () => {
    const callbacks = makeCallbacks({
      onSolveDroneShipPlacement: vi.fn(() => ({
        site: SOLVED_SITE,
        residual: 2.8,
        iterations: 5,
        converged: false,
        stalled: true,
      })),
    })
    const panel = mount({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, callbacks)
    const row = fieldByLabel(panel.element, '驳船布放')
    ;(row.querySelector('button') as HTMLButtonElement).click()
    await nextFrame()

    const status = row.querySelector('.ui-field__value') as HTMLElement
    expect(status.textContent).toContain('残差地板 2.8 m')
    expect(status.textContent).not.toContain('未收敛')
    expect(status.textContent).not.toContain('km')
  })

  it('setCameraMode 只改下拉显示值，不触发 onCameraChange（防止和按键组回环）', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)
    const select = fieldByLabel(panel.element, '相机视角').querySelector('select') as HTMLSelectElement

    panel.setCameraMode('ORBIT')

    expect(select.value).toBe('ORBIT')
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  })

  it('夜间模式勾选框：默认白天，勾选/取消分别回调 true/false', () => {
    const callbacks = makeCallbacks()
    const panel = mount(defaultSimConfig(), callbacks)
    const checkbox = [...panel.element.querySelectorAll('label')]
      .find((l) => l.textContent === '夜间模式')!
      .querySelector('input') as HTMLInputElement

    expect(checkbox.checked).toBe(false)
    checkbox.click()
    expect(callbacks.onNightModeChange).toHaveBeenLastCalledWith(true)
    checkbox.click()
    expect(callbacks.onNightModeChange).toHaveBeenLastCalledWith(false)
  })
})

it('飞船密度偏差默认 1，只对飞船提供，并回传倍率', () => {
  const callbacks = makeCallbacks()
  const panel = mount(starshipCatchConfig(), callbacks)
  const input = fieldByLabel(panel.element, '大气密度偏差').querySelector('input') as HTMLInputElement
  expect(input.value).toBe('1')
  setRange(panel.element, '大气密度偏差', 1.1)
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ atmosphereDensityScale: 1.1 })
  expect(mount(defaultSimConfig(), makeCallbacks()).element.textContent).not.toContain('大气密度偏差')
})

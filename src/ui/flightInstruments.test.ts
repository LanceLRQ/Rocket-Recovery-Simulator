// @vitest-environment jsdom
import { describe, expect, it, onTestFinished } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createFlightInstruments } from './flightInstruments'
import { refreshLocalized } from './localizedDom'

const attitude = { pitch: Math.PI / 2, yaw: 0, roll: 0 }
const enginesOff = { enginesFiring: 0, throttleActual: 0, gimbalPitch: 0, gimbalYaw: 0 }

describe('广播发动机仪表', () => {
  it('切换载具时更新推进剂配色', () => {
    const instruments = createFlightInstruments()
    for (const [vehicle, propellant] of [
      ['FALCON9', 'kerosene'], ['SUPER_HEAVY', 'methane'], ['CZ10B', 'kerosene'], ['STARSHIP', 'methane'], ['zhuque3', 'methane'],
      ['NEW_GLENN', 'methane'],
    ] as const) {
      instruments.update(vehicle, attitude, enginesOff)
      expect(instruments.element.dataset.propellant).toBe(propellant)
    }
  })

  it.each([['FALCON9', 9, 9], ['SUPER_HEAVY', 33, 33], ['STARSHIP', 6, 3], ['NEW_GLENN', 7, 7]] as const)(
    '%s 显示 %i 个喷口，按仿真上限点亮 %i 台', (vehicle, count, active) => {
      const instruments = createFlightInstruments()
      instruments.update(vehicle, attitude, { ...enginesOff, enginesFiring: count, throttleActual: 1 })
      const engine = instruments.element.querySelector('.ui-broadcast-engine')!
      expect(engine.querySelectorAll('.ui-broadcast-engine__dot')).toHaveLength(count)
      expect(engine.querySelectorAll('.ui-broadcast-engine__dot--lit')).toHaveLength(active)
      expect(engine.querySelector('.ui-broadcast-engine__count')?.textContent).toBe(`${active}/${count}`)

      instruments.update(vehicle, attitude, enginesOff)
      expect(engine.querySelectorAll('.ui-broadcast-engine__dot--lit')).toHaveLength(0)
      expect(engine.querySelector('.ui-broadcast-engine__count')?.textContent).toBe(`0/${count}`)
    },
  )

  it('猎鹰 9 号三机点火只点亮中心机和两台对称外机，节流弧跟随实际节流量', () => {
    const instruments = createFlightInstruments()
    instruments.update('FALCON9', attitude, { ...enginesOff, enginesFiring: 3, throttleActual: 0.4 })
    const dots = [...instruments.element.querySelectorAll<SVGCircleElement>('.ui-broadcast-engine__dot')]
    expect(dots[0].style.getPropertyValue('--ignite-delay')).toBe('0ms')
    expect(dots[1].style.getPropertyValue('--ignite-delay')).toBe('25ms')
    const lit = dots.flatMap((dot, index) => dot.classList.contains('ui-broadcast-engine__dot--lit') ? [index] : [])
    expect(lit).toEqual([0, 1, 5])
    expect(instruments.element.querySelector('.ui-broadcast-engine__throttle')?.getAttribute('stroke-dashoffset')).toBe('60')

    instruments.update('STARSHIP', attitude, { ...enginesOff, enginesFiring: 3 })
    expect(instruments.element.querySelectorAll('.ui-broadcast-engine__dot')).toHaveLength(6)
    expect(instruments.element.querySelector('.ui-broadcast-engine__count')?.textContent).toBe('3/6')
  })

  it('朱雀九机盘显示 TQ-12A、五台可摆动喷口和 9 / 3 / 1 点火组', () => {
    onTestFinished(resetLocaleForTests)
    const instruments = createFlightInstruments()
    const engine = instruments.element.querySelector('.ui-broadcast-engine')!
    const lit = () => [...engine.querySelectorAll('.ui-broadcast-engine__dot')]
      .flatMap((dot, index) => dot.classList.contains('ui-broadcast-engine__dot--lit') ? [index] : [])
    for (const [enginesFiring, indexes] of [[9, [0, 1, 2, 3, 4, 5, 6, 7, 8]], [3, [0, 1, 5]], [1, [0]]] as const) {
      instruments.update('zhuque3', attitude, { ...enginesOff, enginesFiring })
      expect(lit()).toEqual(indexes)
      expect(engine.querySelector('.ui-broadcast-engine__count')?.textContent).toBe(`${enginesFiring}/9`)
    }
    expect(engine.querySelectorAll('.ui-broadcast-engine__dot--gimballed')).toHaveLength(5)
    expect(engine.textContent).toContain('TQ-12A')
    expect(engine.getAttribute('aria-label')).toContain('5 台可摆动')
    setLocale('en')
    refreshLocalized(instruments.element)
    expect(engine.getAttribute('aria-label')).toContain('5 gimballed engines')
    expect(engine.getAttribute('aria-label')).toContain('9 / 3 / 1')
  })
})

describe('广播姿态仪表', () => {
  it.each([[Math.PI / 2, 0, '90.0°'], [0, 90, '0.0°'], [-Math.PI / 2, 180, '-90.0°']] as const)(
    '仰角 %f rad 时箭体旋转 %i°', (pitch, rotation, readout) => {
      const instruments = createFlightInstruments()
      instruments.update('STARSHIP', { ...attitude, pitch }, enginesOff)
      expect(instruments.element.querySelector<SVGGElement>('.ui-broadcast-attitude__rocket')?.style.transform)
        .toBe(`rotate(${rotation}deg)`)
      expect(instruments.element.querySelector('.ui-broadcast-attitude__pitch')?.textContent).toBe(readout)
    },
  )

  it('尾焰仅在有发动机点火时可见', () => {
    const instruments = createFlightInstruments()
    const plume = instruments.element.querySelector('.ui-broadcast-attitude__plume')!
    instruments.update('FALCON9', attitude, enginesOff)
    expect(plume.getAttribute('visibility')).toBe('hidden')
    instruments.update('FALCON9', attitude, { ...enginesOff, enginesFiring: 1, throttleActual: 0.6 })
    expect(plume.getAttribute('visibility')).toBe('visible')
    instruments.update('FALCON9', attitude, enginesOff)
    expect(plume.getAttribute('visibility')).toBe('hidden')
  })

  it('朱雀有独立的箭体剪影和栅格舵开口，俯仰变化即时旋转同一剪影', () => {
    const instruments = createFlightInstruments()
    const rocket = instruments.element.querySelector<SVGGElement>('.ui-broadcast-attitude__rocket')!
    const body = rocket.querySelector('.ui-broadcast-attitude__body')!
    instruments.update('FALCON9', attitude, enginesOff)
    const falcon = body.getAttribute('d')
    instruments.update('zhuque3', attitude, enginesOff)
    const zhuque = body.getAttribute('d')!
    expect(zhuque).not.toBe(falcon)
    expect(zhuque.match(/M/g)).toHaveLength(3)
    expect(rocket.style.transform).toBe('rotate(0deg)')
    instruments.update('zhuque3', { ...attitude, pitch: Math.PI / 4 }, enginesOff)
    expect(body.getAttribute('d')).toBe(zhuque)
    expect(rocket.style.transform).toBe('rotate(45deg)')
  })
})

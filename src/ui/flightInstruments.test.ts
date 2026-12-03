// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createFlightInstruments } from './flightInstruments'

const attitude = { pitch: Math.PI / 2, yaw: 0, roll: 0 }
const enginesOff = { enginesFiring: 0, throttleActual: 0, gimbalPitch: 0, gimbalYaw: 0 }

describe('广播发动机仪表', () => {
  it.each([['FALCON9', 9, 9], ['SUPER_HEAVY', 33, 33], ['STARSHIP', 6, 3]] as const)(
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
    const dots = [...instruments.element.querySelectorAll('.ui-broadcast-engine__dot')]
    const lit = dots.flatMap((dot, index) => dot.classList.contains('ui-broadcast-engine__dot--lit') ? [index] : [])
    expect(lit).toEqual([0, 1, 5])
    expect(instruments.element.querySelector('.ui-broadcast-engine__throttle')?.getAttribute('stroke-dashoffset')).toBe('60')

    instruments.update('STARSHIP', attitude, { ...enginesOff, enginesFiring: 3 })
    expect(instruments.element.querySelectorAll('.ui-broadcast-engine__dot')).toHaveLength(6)
    expect(instruments.element.querySelector('.ui-broadcast-engine__count')?.textContent).toBe('3/6')
  })
})

describe('广播姿态仪表', () => {
  it.each([[Math.PI / 2, 0, '90°'], [0, 90, '0°'], [-Math.PI / 2, 180, '-90°']] as const)(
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
})

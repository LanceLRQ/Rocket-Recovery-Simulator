import { SITES } from '@/core/constants'
import { DEG } from '@/core/math'
import type { CameraMode } from '@/render'
import type { MissionId, SimConfig, VehicleId } from '@/types'
import { missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { PARAM_HELP, type ParameterId } from './paramHelp'

type FieldId = Exclude<ParameterId, 'recoveryMode'>

const ENVIRONMENT = ['thrustScale', 'windEnabled', 'windSpeed', 'windEstimateScale', 'j2Enabled'] as const
const ATTITUDE = ['attitudeKp', 'attitudeKd'] as const
const ASCENT = ['pitchKickAngle', 'gravityTurnTrigger'] as const
const CATCH = ['catchSwitchSpeed', 'catchDivertOffset'] as const

interface MissionProfile {
  id: MissionId
  label: string
  recovery: string
  target: string
  extraFields?: readonly FieldId[]
}

interface MissionModule {
  vehicle: VehicleId
  title: string
  code: string
  site: { name: string; latitude: number; longitude: number; description: string }
  profiles: readonly MissionProfile[]
  specs: readonly { label: string; value: string }[]
  badge: string
  silhouette: string
  parameterGroups: readonly { title: string; fields: readonly FieldId[]; advanced?: boolean }[]
  defaultCamera: Exclude<CameraMode, 'SHOWCASE'>
}

function makeModule(
  metadata: Omit<MissionModule, 'specs' | 'badge'>,
  engines: string,
  propellant: string,
): MissionModule {
  const spec = vehicleSpec(metadata.vehicle)
  const { ascent, landingLow, landingHigh } = spec.engineUsage
  const thrust = (count: number) => (spec.engine.thrustSeaLevel * count / 1e6).toFixed(2)
  return {
    ...metadata,
    badge: `${spec.length} m · ${metadata.vehicle === 'STARSHIP' ? spec.engineLayout.reduce((sum, ring) => sum + ring.count, 0) : ascent} 台`,
    specs: [
      { label: '高度 / 直径', value: `${spec.length} / ${spec.diameter} m${spec.totalLength === spec.length ? '' : ` · 全栈 ${spec.totalLength} m`}` },
      { label: '发动机 / 推进剂', value: `${engines} · ${propellant}` },
      { label: metadata.vehicle === 'STARSHIP' ? '海平面标称推力' : '标称起飞推力', value: `${thrust(ascent)} MN` },
      { label: '标称着陆推力', value: `${thrust(landingLow)}–${thrust(landingHigh)} MN` },
    ],
  }
}

const STARBASE = { ...SITES.starbase, name: 'Starbase', description: '美国得克萨斯州 · OLP-2 发射工位' }

export const MISSION_MODULES = {
  FALCON9: makeModule({
    vehicle: 'FALCON9', title: '猎鹰 9 号', code: 'Falcon 9',
    site: { ...SITES.launchPad, description: '肯尼迪航天中心 · LC-39A 发射工位' },
    profiles: [
      { id: 'F9_RTLS', label: 'RTLS 返场着陆', recovery: '返场着陆', target: '卡纳维拉尔角 LZ-1 着陆区' },
      { id: 'F9_ASDS', label: 'ASDS 海上驳船', recovery: '驳船着陆', target: '大西洋下程 · 海上无人驳船', extraFields: ['solveDroneShipSite'] },
    ],
    silhouette: 'M24 2Q30 7 30 17V27L28 31V65L31 69V77L28 80V94H20V80L17 77V69L20 65V31L18 27V17Q18 7 24 2Z M20 83L14 92H20ZM28 83L34 92H28Z M20 94L19 98H29L28 94Z',
    parameterGroups: [
      { title: '任务与载具', fields: ['landingEngineCount', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: '环境与扰动', fields: ENVIRONMENT },
      { title: '高级制导整定', fields: [...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'PAD',
  }, '9 台 Merlin 1D', '液氧 / RP-1'),
  SUPER_HEAVY: makeModule({
    vehicle: 'SUPER_HEAVY', title: '超重助推器', code: 'Super Heavy', site: STARBASE,
    profiles: [{ id: 'SH_CATCH', label: '塔臂捕获', recovery: '塔臂捕获', target: 'Starbase OLP-2 · 助推器捕获塔' }],
    silhouette: 'M16 4H32V13H38V18H32V80L34 92L37 96V99H11V96L14 92L16 80V18H10V13H16Z M16 24H13V78H16Z M32 24H35V78H32Z',
    parameterGroups: [
      { title: '任务与载具', fields: ['launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: '环境与扰动', fields: ENVIRONMENT },
      { title: '高级制导整定', fields: [...CATCH, ...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, '33 台 Raptor', '液氧 / 液甲烷'),
  STARSHIP: makeModule({
    vehicle: 'STARSHIP', title: '星舰飞船', code: 'Starship', site: STARBASE,
    profiles: [{ id: 'SHIP_CATCH', label: '再入 · 塔臂捕获', recovery: '塔臂捕获', target: '从 EI 接入再入 · Starbase OLP-2 捕获' }],
    silhouette: 'M24 2Q33 10 33 23L39 34L33 40V65L44 87L43 94L33 91V95L35 99H13L15 95V91L5 94L4 87L15 65V40L9 34L15 23Q15 10 24 2Z',
    parameterGroups: [
      { title: '任务与载具', fields: ['dryMass', 'initialPropellantMass', 'throttleMin', 'entryAltitude', 'entrySpeed', 'entryFlightPathAngle', 'entryHeading', 'solveEntryInterface'] },
      { title: '环境与扰动', fields: ['atmosphereDensityScale', ...ENVIRONMENT] },
      { title: '高级制导整定', fields: [...CATCH, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'ENTRY',
  }, '3 台 Raptor + 3 台真空型', '液氧 / 液甲烷'),
} satisfies Record<VehicleId, MissionModule>

type NumberKey = 'throttleMin' | 'thrustScale' | 'windSpeed' | 'windEstimateScale' | 'catchSwitchSpeed' | 'catchDivertOffset' |
  'launchAzimuth' | 'pitchKickAngle' | 'gravityTurnTrigger' | 'dryMass' | 'payloadMass' | 'initialPropellantMass' | 'atmosphereDensityScale'

interface NumberRange {
  min?: number
  max?: number
  step: number
  unit?: string
}

function numberField(
  label: string,
  value: number,
  kind: 'range' | 'number',
  range: NumberRange,
  patch: (value: number) => Partial<SimConfig>,
  format = (value: number) => `${Number(value.toFixed(3))}${range.unit ? ` ${range.unit}` : ''}`,
  disabled = false,
) {
  return { kind, label, value, ...range, patch, format, disabled, display: format(value) }
}

const ANGLE_RANGE = { min: 0, max: 359, step: 1, unit: '°' }
const ASCENT_RANGE = { min: 1, max: 25, step: 0.5, unit: '°' }
const MASS_RANGES = {
  FALCON9: { dryMass: [15_000, 35_000, 100], payloadMass: [0, 23_000, 500] },
  SUPER_HEAVY: { dryMass: [200_000, 300_000, 1000], payloadMass: [0, 100_000, 1000] },
  STARSHIP: { dryMass: [100_000, 150_000, 1000], payloadMass: [0, 0, 1] },
} as const

const RANGES = {
  throttleMin: { min: 0.3, max: 0.7, step: 0.01 },
  thrustScale: { min: 0.8, max: 1.2, step: 0.01 },
  atmosphereDensityScale: { min: 0.9, max: 1.1, step: 0.01 },
  windSpeed: { min: 0, max: 30, step: 0.5, unit: 'm/s' },
  windEstimateScale: { min: 0, max: 2, step: 0.05 },
  catchSwitchSpeed: { min: 40, max: 80, step: 1, unit: 'm/s' },
  catchDivertOffset: { min: 0, max: 40, step: 1, unit: 'm' },
  launchAzimuth: ANGLE_RANGE,
  pitchKickAngle: ASCENT_RANGE,
  gravityTurnTrigger: ASCENT_RANGE,
} satisfies Partial<Record<NumberKey, NumberRange>>

const ENTRY_FIELDS = {
  entryAltitude: { key: 'altitude', scale: 1000, min: 0, unit: 'km' },
  entrySpeed: { key: 'speed', scale: 1, min: 1, unit: 'm/s' },
  entryFlightPathAngle: { key: 'flightPathAngle', scale: DEG, min: -90, max: 90, unit: '°' },
  entryHeading: { key: 'heading', scale: DEG, ...ANGLE_RANGE },
} as const

function describeDroneSite(config: SimConfig): string {
  const site = config.droneShipSite
  if (!site) return '固定默认位置'
  const isDefault = site.latitude === SITES.droneShipSolved.latitude && site.longitude === SITES.droneShipSolved.longitude
  return `${site.latitude.toFixed(3)}°, ${site.longitude.toFixed(3)}°${isDefault ? ' · 预置解' : ''}`
}

function fieldControl(id: FieldId, config: SimConfig) {
  const label = PARAM_HELP[id].title
  switch (id) {
    case 'solveDroneShipSite':
    case 'solveEntryInterface':
      return {
        kind: 'solve' as const, label, action: id,
        button: id === 'solveDroneShipSite' ? '按弹道解算位置' : '重新解算 EI',
        display: id === 'solveDroneShipSite' ? describeDroneSite(config) : '交接点地面投影 · 容差 50 km',
      }
    case 'landingEngineCount':
      return {
        kind: 'select' as const, label, value: config[id], display: `${config[id]} 台`,
        options: [{ value: 1, label: '1 台 · 中心机' }, { value: 3, label: '3 台 · 末段转单台' }],
        patch: (value: number): Partial<SimConfig> => ({ landingEngineCount: value === 3 ? 3 : 1 }),
      }
    case 'windEnabled':
    case 'j2Enabled':
      return {
        kind: 'toggle' as const, label, value: config[id], display: config[id] ? '开启' : '关闭',
        patch: (value: boolean): Partial<SimConfig> => ({ [id]: value }),
      }
    case 'initialPropellantMass': {
      const capacity = vehicleSpec(config.vehicle).propellantMass
      return numberField(label, (config[id] ?? capacity) / 1000, 'number', { min: 0, max: capacity / 1000, step: 0.1, unit: 't' },
        value => ({ initialPropellantMass: value * 1000 }))
    }
    case 'dryMass':
    case 'payloadMass': {
      const [min, max, step] = MASS_RANGES[config.vehicle][id]
      return numberField(label, config[id], 'number', { min, max, step, unit: 'kg' }, value => ({ [id]: value }))
    }
    case 'entryAltitude':
    case 'entrySpeed':
    case 'entryFlightPathAngle':
    case 'entryHeading': {
      const { key, scale, ...range } = ENTRY_FIELDS[id]
      const entry = config.entryInterface!
      return numberField(label, entry[key] / scale, 'number', { step: 0.1, ...range },
        value => ({ entryInterface: { ...entry, [key]: value * scale } }))
    }
    case 'attitudeKp':
    case 'attitudeKd': {
      const gain = config.gains[id]
      return numberField(label, gain.default, 'range', { min: 0, max: id === 'attitudeKp' ? 10 : 15, step: 0.1 },
        value => ({ gains: { ...config.gains, [id]: { ...gain, default: value } } }))
    }
    case 'launchAzimuth':
    case 'pitchKickAngle':
    case 'gravityTurnTrigger':
      return numberField(label, config[id] / DEG, 'range', RANGES[id], value => ({ [id]: value * DEG }),
        id === 'launchAzimuth' ? value => `${Math.round(value)}° ${['北', '东北', '东', '东南', '南', '西南', '西', '西北'][Math.round(value / 45) % 8]}` : undefined)
    case 'catchSwitchSpeed':
      return numberField(config.vehicle === 'STARSHIP' ? '3 → 1 台切换速度' : '13 → 3 台切换速度', config[id], 'range', RANGES[id], value => ({ [id]: value }))
    case 'throttleMin':
    case 'atmosphereDensityScale':
      return numberField(label, config[id] ?? 1, 'range', RANGES[id], value => ({ [id]: value }),
        value => `${Math.round((id === 'atmosphereDensityScale' ? value - 1 : value) * 100)}%`)
    default:
      return numberField(label, config[id], 'range', RANGES[id], value => ({ [id]: value }), undefined,
        (id === 'windSpeed' || id === 'windEstimateScale') && !config.windEnabled)
  }
}

export function missionLobbyModel(config: SimConfig) {
  const module = MISSION_MODULES[config.vehicle]
  const mission = missionOf(config)
  const profile = module.profiles.find(profile => profile.id === mission)!
  return {
    vehicle: config.vehicle, mission, recoveryHelp: PARAM_HELP.recoveryMode,
    groups: module.parameterGroups.map((group, index) => ({
      title: group.title,
      advanced: group.advanced,
      fields: [...group.fields, ...(index === 0 ? profile.extraFields ?? [] : [])].map(id => ({
        id, help: PARAM_HELP[id], ...fieldControl(id, config),
      })),
    })),
  }
}

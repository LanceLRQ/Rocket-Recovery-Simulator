import { SITES } from '@/core/constants'
import { DEG } from '@/core/math'
import { CAPE_LC36, CORN_RANCH_LP, HAINAN_LC2, JACKLYN_SOLVED, JIUQUAN_LC96B, LINGHANGZHE_SOLVED, targetSiteFor } from '@/core/sites'
import { bi, NET_CATCH_MISSION_LABEL, NG_ASDS_MISSION_LABEL, NS_SUBORBITAL_MISSION_LABEL, ZQ3_RECOVERY_LABELS, type BilingualText } from '@/i18n'
import type { CameraMode } from '@/render'
import { defaultCountdownDurationS, formatCountdownClock, parseCountdownInput } from '@/sim/launchCountdown'
import type { CelestialBodyId, HudPreset, MissionDomain, HeavyCoreRecoveryMode, HeavySideRecoveryMode, MissionId, Phase, SimConfig, VehicleId } from '@/types'
import { missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { parameterHelp, type ParameterId } from './paramHelp'

type FieldId = Exclude<ParameterId, 'recoveryMode'>

const ENVIRONMENT = ['thrustScale', 'windEnabled', 'windSpeed', 'windEstimateScale', 'j2Enabled'] as const
const ATTITUDE = ['attitudeKp', 'attitudeKd'] as const
const ASCENT = ['pitchKickAngle', 'gravityTurnTrigger'] as const
const CATCH = ['catchSwitchSpeed', 'catchDivertOffset'] as const
const MISSION_GROUP = ['任务与载具', 'Mission & Vehicle'] as const
const ENVIRONMENT_GROUP = ['环境与扰动', 'Environment & Disturbances'] as const
const GUIDANCE_GROUP = ['高级制导整定', 'Advanced Guidance Tuning'] as const
const DIRECTIONS: readonly BilingualText[] = [
  ['北', 'N'], ['东北', 'NE'], ['东', 'E'], ['东南', 'SE'], ['南', 'S'], ['西南', 'SW'], ['西', 'W'], ['西北', 'NW'],
]

const heavyProfiles = [
  { mission: 'FH_TRIPLE', side: 'RTLS', core: 'ASDS' },
  { mission: 'FH_EXPENDABLE_CORE', side: 'RTLS', core: 'EXPENDABLE' },
  { mission: 'FH_DUAL_ASDS_EXPENDABLE', side: 'ASDS', core: 'EXPENDABLE' },
  { mission: 'FH_TRIPLE_ASDS', side: 'ASDS', core: 'ASDS' },
] as const satisfies readonly { mission: MissionId; side: HeavySideRecoveryMode; core: HeavyCoreRecoveryMode }[]

export function heavyRecoveryForMission(mission: MissionId) {
  return heavyProfiles.find(profile => profile.mission === mission)
}

export function heavyMissionForRecovery(side: HeavySideRecoveryMode, core: HeavyCoreRecoveryMode) {
  return heavyProfiles.find(profile => profile.side === side && profile.core === core)!.mission
}

interface MissionProfile {
  id: MissionId
  label: string
  cardLabel: string
  recovery: string
  recoveryCopy: BilingualText
  target: string
  extraFields?: readonly FieldId[]
}

export type LobbyRecovery = 'land' | 'sea' | 'catch' | 'suborbital'

export interface MissionModule {
  domain: MissionDomain
  bodyId: CelestialBodyId
  hudPreset: HudPreset
  vehicle: VehicleId
  title: string
  titleCopy: BilingualText
  code: string
  hangar: { recovery: readonly LobbyRecovery[]; annotation: BilingualText; summary: BilingualText }
  site: { name: string; nameCopy: BilingualText; latitude: number; longitude: number; description: string }
  profiles: readonly MissionProfile[]
  specs: readonly { label: string; value: string }[]
  thumbnail: string
  manufacturer: { country: 'US' | 'CN'; name: BilingualText }
  parameterGroups: readonly { title: string; fields: readonly FieldId[]; advanced?: boolean }[]
  defaultCamera: Exclude<CameraMode, 'SHOWCASE'>
}

type MissionDefinition = Omit<MissionModule, 'domain' | 'bodyId' | 'hudPreset' | 'titleCopy' | 'specs' | 'site' | 'profiles' | 'parameterGroups'> & {
  site: Omit<MissionModule['site'], 'name' | 'nameCopy' | 'description'> & { name: BilingualText; description: BilingualText }
  profiles: readonly (Omit<MissionProfile, 'label' | 'cardLabel' | 'recovery' | 'recoveryCopy' | 'target'> & {
    label: BilingualText; cardLabel?: BilingualText; recovery: BilingualText; target: BilingualText
  })[]
  parameterGroups: readonly { title: BilingualText; fields: readonly FieldId[]; advanced?: boolean }[]
}

// Published vehicle and mission figures that are distinct from the simulation inputs.
const PUBLISHED_SPECS = {
  CZ10B: { payloadOrbitKm: 200 },
  zhuque3: {
    y2LiftoffMassT: 570, y2LiftoffThrustKN: 7542, y2NozzleAreaRatio: 100, upperStageEngineCount: 1,
    productLengthM: 76.6, payloadOrbitKm: 450, expendableT: 21.3, downrangeT: 18.3, rtlsT: 12.5,
  },
  FALCON9: { fairingDiameterM: 5.2, expendablePayloadT: 22.8, upperStageEngineCount: 1, throttleMinPct: 57 },
  FALCON_HEAVY: { fairingDiameterM: 5.2, expendablePayloadT: 63.8, reusablePayloadT: 26.7, upperStageEngineCount: 1, throttleMinPct: 57 },
  SUPER_HEAVY: { reusablePayloadT: 100 },
  STARSHIP: { flapCount: 4 },
  NEW_GLENN: { upperStageEngineCount: 2 },
  NEW_SHEPARD: {},
} as const

function makeModule<V extends VehicleId>(
  { title, hangar, site, profiles, parameterGroups, ...metadata }: MissionDefinition & { vehicle: V },
  engines: BilingualText,
  propellant: BilingualText,
): MissionModule & { published: (typeof PUBLISHED_SPECS)[V] } {
  const spec = vehicleSpec(metadata.vehicle)
  const { ascent, landingLow, landingHigh } = spec.engineUsage
  const thrust = (count: number) => (spec.engine.thrustSeaLevel * count / 1e6).toFixed(2)
  return {
    ...metadata,
    domain: 'EARTH_ROCKET', bodyId: 'EARTH', hudPreset: 'EARTH_ROCKET',
    published: PUBLISHED_SPECS[metadata.vehicle],
    titleCopy: [title, metadata.code],
    hangar: { ...hangar, summary: [`${spec.length} m · ${hangar.summary[0]}`, `${spec.length} m · ${hangar.summary[1]}`] },
    get title() { return bi(title, metadata.code) },
    get site() { return { ...site, name: bi(...site.name), nameCopy: site.name, description: bi(...site.description) } },
    get profiles() {
      return profiles.map(profile => ({
        ...profile, label: bi(...profile.label), cardLabel: bi(...(profile.cardLabel ?? profile.label)),
        recovery: bi(...profile.recovery), recoveryCopy: profile.recovery, target: bi(...profile.target),
      }))
    },
    get parameterGroups() { return parameterGroups.map(group => ({ ...group, title: bi(...group.title) })) },
    get specs() {
      const newShepard = metadata.vehicle === 'NEW_SHEPARD'
      const noseLabel = newShepard ? bi('载人舱', 'Capsule') : bi('整流罩', 'Fairing')
      return [
        { label: bi('高度 / 直径', 'Height / Diameter'), value: `${spec.length} / ${spec.diameter} m${spec.totalLength === spec.length ? '' : ` · ${bi('全栈', 'Full stack')} ${spec.totalLength} m`}${spec.fairingDiameter === undefined ? '' : ` · ${noseLabel} Ø${spec.fairingDiameter} m`}` },
        { label: bi('发动机 / 推进剂', 'Engines / Propellant'), value: `${bi(...engines)} · ${bi(...propellant)}` },
        { label: metadata.vehicle === 'STARSHIP' ? bi('海平面标称推力', 'Nominal Sea-level Thrust') : bi('标称起飞推力', 'Nominal Liftoff Thrust'), value: `${thrust(ascent)} MN` },
        { label: bi('标称着陆推力', 'Nominal Landing Thrust'), value: `${newShepard ? (spec.engine.throttleMin * spec.engine.thrustSeaLevel / 1e6).toFixed(2) : thrust(landingLow)}–${thrust(landingHigh)} MN` },
      ]
    },
  }
}

const STARBASE = {
  ...SITES.starbase,
  name: ['博卡奇卡 Starbase', 'Boca Chica Starbase'],
  description: ['博卡奇卡 · OLP-2 发射工位', 'Boca Chica · OLP-2 Launch Mount'],
} as const
const TOWER_CATCH = ['塔臂捕获', 'Tower Catch'] as const
const SPACEX = { country: 'US', name: ['SpaceX', 'SpaceX'] } as const

const ASCENT_PHASES = ['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'] as const
const LEG_RECOVERY_PHASES = ['COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN'] as const
const RTLS_SEQUENCE = [...ASCENT_PHASES, 'SEPARATION', 'FLIP', 'BOOSTBACK', ...LEG_RECOVERY_PHASES] as const
const DOWNRANGE_SEQUENCE = [...ASCENT_PHASES, 'SEPARATION', 'FLIP', ...LEG_RECOVERY_PHASES] as const

const HEAVY_ASCENT = ['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'BECO', 'MECO', 'SEPARATION'] as const

export const MISSION_PHASES = {
  F9_RTLS: RTLS_SEQUENCE,
  ZQ3_RTLS: RTLS_SEQUENCE,
  F9_ASDS: DOWNRANGE_SEQUENCE,
  NG_ASDS: DOWNRANGE_SEQUENCE,
  NS_SUBORBITAL: [...ASCENT_PHASES, 'SEPARATION', 'COAST', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN'],
  FH_TRIPLE: [...HEAVY_ASCENT, 'FLIP', ...LEG_RECOVERY_PHASES],
  FH_EXPENDABLE_CORE: [...HEAVY_ASCENT, 'FLIP', 'BOOSTBACK', ...LEG_RECOVERY_PHASES],
  FH_DUAL_ASDS_EXPENDABLE: [...HEAVY_ASCENT, 'FLIP', ...LEG_RECOVERY_PHASES],
  FH_TRIPLE_ASDS: [...HEAVY_ASCENT, 'FLIP', ...LEG_RECOVERY_PHASES],
  ZQ3_DOWNRANGE: DOWNRANGE_SEQUENCE,
  CZ10B_NET_CATCH: [...ASCENT_PHASES, 'SEPARATION', 'FLIP', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH'],
  SH_CATCH: [...ASCENT_PHASES, 'HOT_STAGING', 'FLIP', 'BOOSTBACK', 'COAST', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH'],
  SHIP_CATCH: ['HYPERSONIC_ENTRY', 'BELLY_FLOP', 'LANDING_FLIP', 'LANDING_BURN', 'CATCH'],
} as const satisfies Record<MissionId, readonly Phase[]>

export const ZQ3_Y2_TIMELINE = [
  {
    title: ['发射与上升分离', 'Launch, Ascent & Separation'],
    events: [
      [0, ['起飞', 'Liftoff']],
      [133, ['一级分机依次关机', 'Stage 1 engines sequential cutoff']],
      [137, ['一二级级间分离', 'Stage separation']],
      [142, ['二级点火', 'Stage 2 ignition']],
    ],
  },
  {
    title: ['二级入轨与离轨（任务参考）', 'Stage 2 Orbit Insertion & Deorbit (Mission Reference)'],
    events: [
      [308, ['整流罩分离预令发出', 'Fairing separation pre-command']],
      [540, ['二级一次关机', 'SECO-1']],
      [544, ['末修段开始', 'Vernier / terminal trim start']],
      [604, ['末修段结束', 'Vernier / terminal trim end']],
      [634, ['星箭分离', 'Payload separation (Honghu-03)']],
      [1176, ['二级二次点火离轨', 'Stage 2 deorbit burn']],
    ],
  },
  {
    title: ['一子级回收', 'First-stage Recovery'],
    events: [
      [['分离后', 'After separation'], ['高空调姿', 'High-altitude attitude flip & reorientation']],
      [374, ['一子级再入动力段分机起动', 'Stage 1 entry burn start']],
      [424, ['一子级再入动力段分机关机', 'Stage 1 entry burn cutoff']],
      [484, ['一子级着陆段分机起动', 'Stage 1 landing burn start']],
      [521, ['一子级着陆关机', 'Stage 1 landing burn cutoff / touchdown at Minqin']],
    ],
  },
] as const satisfies readonly { title: BilingualText; events: readonly (readonly [number | BilingualText, BilingualText])[] }[]

export const MISSION_MODULES = {
  CZ10B: makeModule({
    vehicle: 'CZ10B', title: '长征十号乙', code: 'Long March 10B',
    hangar: { recovery: ['sea', 'catch'], annotation: ['网捕', 'Net catch'], summary: ['7×YF-100K/N · 液氧/煤油', '7×YF-100K/N · LOX / Kerosene'] },
    site: {
      ...HAINAN_LC2,
      name: ['海南商业航天发射场 LC-2', 'Hainan Commercial Space Launch Site LC-2'],
      description: ['海南商发 · LC-2 发射工位', 'Hainan · LC-2 Launch Pad'],
    },
    profiles: [{
      id: 'CZ10B_NET_CATCH', label: NET_CATCH_MISSION_LABEL, recovery: NET_CATCH_MISSION_LABEL,
      target: ['南海下程 · “领航者”号网系回收平台', 'South China Sea downrange · Linghangzhe Net-Catch Platform'],
      extraFields: ['solveDroneShipSite'],
    }],
    manufacturer: { country: 'CN', name: ['中国航天科技集团一院', 'CALT / CASC'] },
    thumbnail: new URL('../assets/vehicles/cz10b.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'landingEngineCount', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: ['catchSwitchSpeed', ...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, ['7 台 YF-100K / YF-100N', '7 YF-100K / YF-100N'], ['液氧 / 煤油', 'LOX / Kerosene']),
  zhuque3: makeModule({
    vehicle: 'zhuque3', title: '朱雀三号', code: 'Zhuque-3',
    hangar: { recovery: ['land'], annotation: ['2 剖面', '2 profiles'], summary: ['9×天鹊-12A · 液氧/液甲烷', '9×TQ-12A · LOX / Methane'] },
    site: {
      ...JIUQUAN_LC96B,
      name: ['酒泉 LC-96B', 'Jiuquan LC-96B'],
      description: ['酒泉 · LC-96B 发射工位', 'Jiuquan · LC-96B Launch Pad'],
    },
    profiles: [
      {
        id: 'ZQ3_DOWNRANGE', label: ZQ3_RECOVERY_LABELS.ZQ3_DOWNRANGE, recovery: ZQ3_RECOVERY_LABELS.ZQ3_DOWNRANGE,
        cardLabel: ['民勤下航程', 'Minqin Downrange'], target: ['民勤 60 m × 60 m 方形着陆坪', 'Minqin Square Landing Pad · 60 m × 60 m'],
      },
      {
        id: 'ZQ3_RTLS', label: ZQ3_RECOVERY_LABELS.ZQ3_RTLS, recovery: ZQ3_RECOVERY_LABELS.ZQ3_RTLS,
        cardLabel: ['酒泉返场', 'Jiuquan RTLS'], target: ['酒泉 60 m × 60 m 方形返场坪', 'Jiuquan RTLS Square Pad · 60 m × 60 m'],
      },
    ],
    manufacturer: { country: 'CN', name: ['蓝箭航天', 'LandSpace'] },
    thumbnail: new URL('../assets/vehicles/zhuque3.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'landingEngineCount', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: [...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, ['9 台天鹊-12A（TQ-12A）', '9 Tianque-12A (TQ-12A)'], ['液氧 / 液甲烷', 'LOX / Liquid Methane']),
  FALCON9: makeModule({
    vehicle: 'FALCON9', title: '猎鹰 9 号', code: 'Falcon 9',
    hangar: { recovery: ['land', 'sea'], annotation: ['2 剖面', '2 profiles'], summary: ['9×Merlin 1D · 液氧/RP-1', '9×Merlin 1D · LOX / RP-1'] },
    site: {
      ...SITES.launchPad,
      name: ['卡纳维拉尔角 LC-39A', 'Cape Canaveral LC-39A'],
      description: ['肯尼迪航天中心 · LC-39A 发射工位', 'Kennedy Space Center · LC-39A Launch Pad'],
    },
    profiles: [
      { id: 'F9_RTLS', label: ['RTLS 返场着陆', 'RTLS'], cardLabel: ['RTLS 陆地', 'RTLS Land'], recovery: ['返场着陆', 'Return to Launch Site'], target: ['卡纳维拉尔角 LZ-1 着陆区', 'Landing Zone 1, Cape Canaveral'] },
      { id: 'F9_ASDS', label: ['ASDS 海上驳船', 'ASDS'], cardLabel: ['ASDS 海上', 'ASDS Sea'], recovery: ['驳船着陆', 'Drone Ship Landing'], target: ['大西洋下程 · 海上无人驳船', 'Atlantic downrange · Autonomous drone ship'], extraFields: ['solveDroneShipSite'] },
    ],
    manufacturer: SPACEX,
    thumbnail: new URL('../assets/vehicles/falcon9.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'landingEngineCount', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: [...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, ['9 台 Merlin 1D', '9 Merlin 1D'], ['液氧 / RP-1', 'LOX / RP-1']),
  FALCON_HEAVY: makeModule({
    vehicle: 'FALCON_HEAVY', title: '重型猎鹰', code: 'Falcon Heavy',
    hangar: { recovery: ['land', 'sea'], annotation: ['4 剖面', '4 profiles'], summary: ['27×Merlin 1D · 三芯并联', '27×Merlin 1D · Triple core'] },
    site: {
      ...SITES.launchPad,
      name: ['卡纳维拉尔角 LC-39A', 'Cape Canaveral LC-39A'],
      description: ['肯尼迪航天中心 · LC-39A 三芯发射工位', 'Kennedy Space Center · LC-39A Triple-Core Pad'],
    },
    profiles: [
      {
        id: 'FH_TRIPLE',
        label: ['三箭全回收（双 RTLS + ASDS）', 'Triple Recovery (Dual RTLS + ASDS)'],
        cardLabel: ['双 RTLS + 芯级海收', 'Dual RTLS + Core Sea'],
        recovery: ['双侧返场 + 芯级驳船', 'Dual RTLS + Core ASDS'],
        target: ['卡纳维拉尔角 LZ-1 / LZ-2 + 远海驳船 OCISLY', 'Cape Canaveral LZ-1 / LZ-2 + Offshore Drone Ship OCISLY'],
        extraFields: ['solveDroneShipSite'],
      },
      {
        id: 'FH_EXPENDABLE_CORE', label: ['双侧返场，芯级弃用', 'Dual RTLS, Expendable Core'],
        cardLabel: ['双 RTLS · 芯级弃用', 'Dual RTLS · Core Exp.'],
        recovery: ['双侧返场', 'Dual RTLS'], target: ['卡纳维拉尔角 LZ-1 / LZ-2', 'Cape Canaveral LZ-1 / LZ-2'],
      },
      {
        id: 'FH_DUAL_ASDS_EXPENDABLE', label: ['双侧海上回收，芯级弃用', 'Dual ASDS, Expendable Core'],
        cardLabel: ['双海收 · 芯级弃用', 'Dual Sea · Core Exp.'],
        recovery: ['双侧驳船回收', 'Dual Drone Ship Landings'],
        target: ['大西洋双驳船 ASOG / JRTI（芯级一次性）', 'Atlantic Drone Ships ASOG / JRTI (Expendable Core)'],
        extraFields: ['solveDroneShipSite'],
      },
      {
        id: 'FH_TRIPLE_ASDS', label: ['三箭海上回收', 'Triple ASDS'],
        cardLabel: ['三箭全海收', 'Triple ASDS'],
        recovery: ['三艘驳船回收', 'Three Drone Ship Landings'],
        target: ['双侧 ASOG / JRTI，芯级 OCISLY', 'Sides ASOG / JRTI, core OCISLY'],
        extraFields: ['solveDroneShipSite'],
      },
    ],
    manufacturer: SPACEX,
    thumbnail: new URL('../assets/vehicles/falcon-heavy.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: [...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'DIRECTOR',
  }, ['27 台 Merlin 1D（三芯 × 9）', '27 Merlin 1D (3 × 9)'], ['液氧 / RP-1', 'LOX / RP-1']),
  SUPER_HEAVY: makeModule({
    vehicle: 'SUPER_HEAVY', title: '超重助推器', code: 'Super Heavy', site: STARBASE,
    hangar: { recovery: ['land', 'catch'], annotation: ['塔臂捕获', 'Tower catch'], summary: ['33×Raptor · 液氧/液甲烷', '33×Raptor · LOX / Methane'] },
    profiles: [{ id: 'SH_CATCH', label: TOWER_CATCH, recovery: TOWER_CATCH, target: ['Starbase OLP-2 · 助推器捕获塔', 'Starbase OLP-2 · Booster Catch Tower'] }],
    manufacturer: SPACEX,
    thumbnail: new URL('../assets/vehicles/super-heavy.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: [...CATCH, ...ASCENT, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, ['33 台 Raptor', '33 Raptor'], ['液氧 / 液甲烷', 'LOX / Liquid Methane']),
  STARSHIP: makeModule({
    vehicle: 'STARSHIP', title: '星舰上面级', code: 'Starship', site: STARBASE,
    hangar: { recovery: ['land', 'catch'], annotation: ['再入捕获', 'Entry catch'], summary: ['6×Raptor · 高超升力再入', '6×Raptor · Lifting entry'] },
    profiles: [{ id: 'SHIP_CATCH', label: ['再入 · 塔臂捕获', 'Entry · Tower Catch'], recovery: TOWER_CATCH, target: ['从 EI 接入再入 · Starbase OLP-2 捕获', 'Entry Interface · Starbase OLP-2 Capture'] }],
    manufacturer: SPACEX,
    thumbnail: new URL('../assets/vehicles/starship.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'dryMass', 'initialPropellantMass', 'throttleMin', 'entryAltitude', 'entrySpeed', 'entryFlightPathAngle', 'entryHeading', 'solveEntryInterface'] },
      { title: ENVIRONMENT_GROUP, fields: ['atmosphereDensityScale', ...ENVIRONMENT] },
      { title: GUIDANCE_GROUP, fields: [...CATCH, ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, ['3 台 Raptor + 3 台真空型', '3 Raptor + 3 vacuum Raptor'], ['液氧 / 液甲烷', 'LOX / Liquid Methane']),
  NEW_GLENN: makeModule({
    vehicle: 'NEW_GLENN', title: '新格伦', code: 'New Glenn',
    hangar: { recovery: ['sea'], annotation: ['悬停海收', 'Hover sea'], summary: ['7×BE-4 · 液氧/液甲烷', '7×BE-4 · LOX / Methane'] },
    site: {
      ...CAPE_LC36,
      name: ['卡纳维拉尔角 LC-36', 'Cape Canaveral LC-36'],
      description: ['卡纳维拉尔角 · LC-36 发射工位', 'Cape Canaveral · LC-36 Launch Pad'],
    },
    profiles: [{
      id: 'NG_ASDS', label: NG_ASDS_MISSION_LABEL, recovery: NG_ASDS_MISSION_LABEL,
      cardLabel: ['液氧甲烷 · 悬停海收', 'Methalox · Hover Landing'],
      target: ['大西洋下程 · LPV1 Jacklyn 回收船', 'Atlantic downrange · LPV1 Jacklyn recovery ship'],
      extraFields: ['solveDroneShipSite'],
    }],
    manufacturer: { country: 'US', name: ['美国 · Blue Origin', 'USA · Blue Origin'] },
    thumbnail: new URL('../assets/vehicles/new-glenn.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'launchAzimuth', 'payloadMass', 'dryMass', 'throttleMin'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: ['catchSwitchSpeed', 'pitchKickAngle', ...ATTITUDE], advanced: true },
    ],
    defaultCamera: 'CHASE',
  }, ['7 台 BE-4', '7 BE-4'], ['液氧 / 液甲烷', 'LOX / Liquid Methane']),
  NEW_SHEPARD: makeModule({
    vehicle: 'NEW_SHEPARD', title: '新谢泼德', code: 'New Shepard',
    hangar: { recovery: ['land', 'suborbital'], annotation: ['双体伞降', 'Dual chute'], summary: ['1×BE-3PM · 液氧/液氢', '1×BE-3PM · LOX / LH2'] },
    site: {
      ...CORN_RANCH_LP,
      name: ['西德州 Corn Ranch', 'Corn Ranch, West Texas'],
      description: ['西德州 · 一号发射场', 'West Texas · Launch Site One'],
    },
    profiles: [{
      id: 'NS_SUBORBITAL', label: NS_SUBORBITAL_MISSION_LABEL, recovery: NS_SUBORBITAL_MISSION_LABEL,
      target: ['推进模块落坪 · 载人舱伞降', 'Booster pad landing · Capsule parachute recovery'],
    }],
    manufacturer: { country: 'US', name: ['美国 · 蓝色起源', 'USA · Blue Origin'] },
    thumbnail: new URL('../assets/vehicles/new-shepard.svg', import.meta.url).href,
    parameterGroups: [
      { title: MISSION_GROUP, fields: ['countdownDurationS', 'dryMass'] },
      { title: ENVIRONMENT_GROUP, fields: ENVIRONMENT },
      { title: GUIDANCE_GROUP, fields: ATTITUDE, advanced: true },
    ],
    defaultCamera: 'DIRECTOR',
  }, ['1 台 BE-3PM', '1 BE-3PM'], ['液氧 / 液氢', 'LOX / Liquid Hydrogen']),
} satisfies Record<VehicleId, MissionModule>

export function missionModulesByDomain(domain: MissionDomain): MissionModule[] {
  return Object.values(MISSION_MODULES).filter(module => module.domain === domain)
}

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
  FALCON_HEAVY: { dryMass: [22_000, 36_000, 100], payloadMass: [0, 63_800, 500] },
  SUPER_HEAVY: { dryMass: [200_000, 300_000, 1000], payloadMass: [0, 100_000, 1000] },
  STARSHIP: { dryMass: [100_000, 150_000, 1000], payloadMass: [0, 0, 1] },
  zhuque3: { dryMass: [38_000, 42_000, 100], payloadMass: [0, 10_000, 500] },
  CZ10B: { dryMass: [43_000, 47_000, 100], payloadMass: [0, 16_000, 500] },
  NEW_GLENN: { dryMass: [106_000, 130_000, 1000], payloadMass: [0, 45_000, 500] },
  NEW_SHEPARD: { dryMass: [9100, 13_600, 100], payloadMass: [0, 0, 1] },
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
  const dualAsds = missionOf(config) === 'FH_DUAL_ASDS_EXPENDABLE'
  const newGlenn = config.vehicle === 'NEW_GLENN'
  const preset = newGlenn ? JACKLYN_SOLVED : dualAsds ? SITES.fhDualAsdsSideShipLeftSolved : config.vehicle === 'CZ10B'
    ? LINGHANGZHE_SOLVED
    : config.vehicle === 'FALCON_HEAVY'
      ? (config.heavySideMode === 'ASDS' ? SITES.fhTripleAsdsCoreShipSolved : SITES.fhDroneShipSolved)
      : SITES.droneShipSolved
  const site = newGlenn ? targetSiteFor(config)
    : dualAsds ? config.sideDroneShipLeftSite ?? preset : config.droneShipSite ?? (config.vehicle === 'CZ10B' ? preset : null)
  if (!site) return bi('固定默认位置', 'Fixed Default Position')
  const isDefault = site.latitude === preset.latitude && site.longitude === preset.longitude
  return `${site.latitude.toFixed(3)}°, ${site.longitude.toFixed(3)}°${isDefault ? bi(' · 预置解', ' · Preset solution') : ''}`
}

function fieldControl(id: FieldId, config: SimConfig, label: string) {
  switch (id) {
    case 'countdownDurationS': {
      const clock = formatCountdownClock(config.countdownDurationS ?? defaultCountdownDurationS(config.vehicle)).slice(2)
      const value = clock.length === 5 ? `00:${clock}` : clock
      return {
        kind: 'text' as const, label, value, display: value,
        patch(text: string): Partial<SimConfig> | null {
          const duration = parseCountdownInput(text)
          return duration === null ? null : { countdownDurationS: duration }
        },
      }
    }
    case 'solveDroneShipSite':
    case 'solveEntryInterface':
      return {
        kind: 'solve' as const, label, action: id,
        button: id === 'solveEntryInterface' ? bi('重新解算 EI', 'Recompute EI')
          : config.vehicle === 'NEW_GLENN' ? bi('解算 Jacklyn 船位', 'Compute Jacklyn Position')
            : config.vehicle === 'CZ10B' ? bi('解算平台位置', 'Compute Platform Position')
              : bi('按弹道解算位置', 'Compute Drone Ship Position'),
        display: id === 'solveDroneShipSite' ? describeDroneSite(config) : bi('交接点地面投影 · 容差 50 km', 'Handoff ground projection · 50 km tolerance'),
      }
    case 'landingEngineCount':
      return {
        kind: 'select' as const, label, value: config[id], display: `${config[id]}${bi(' 台', config[id] === 1 ? ' engine' : ' engines')}`,
        options: [{ value: 1, label: bi('1 台 · 中心机', '1 · Center engine') }, { value: 3, label: bi('3 台 · 末段转单台', '3 · Step down to 1') }],
        patch: (value: number): Partial<SimConfig> => ({ landingEngineCount: value === 3 ? 3 : 1 }),
      }
    case 'windEnabled':
    case 'j2Enabled':
      return {
        kind: 'toggle' as const, label, value: config[id], display: config[id] ? bi('开启', 'On') : bi('关闭', 'Off'),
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
        id === 'launchAzimuth' ? value => `${Math.round(value)}° ${bi(...DIRECTIONS[Math.round(value / 45) % 8])}` : undefined)
    case 'catchSwitchSpeed':
      if (config.vehicle === 'NEW_GLENN') {
        return numberField(label, config[id], 'range', { ...RANGES[id], min: 45, max: 65 }, value => ({ [id]: value }))
      }
      return numberField(`${config.vehicle === 'SUPER_HEAVY' ? '13 → 3' : '3 → 1'}${bi(' 台切换速度', ' Engine Step-down Speed')}`,
        config[id], 'range', RANGES[id], value => ({ [id]: value }))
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
    vehicle: config.vehicle, mission, targetSite: targetSiteFor(config),
    get recoveryHelp() { return parameterHelp('recoveryMode', config.vehicle) },
    get groups() {
      return module.parameterGroups.map((group, index) => ({
        title: group.title,
        advanced: group.advanced,
        fields: [...group.fields, ...(index === 0 ? profile.extraFields ?? [] : [])].map(id => {
          const help = parameterHelp(id, config.vehicle)
          return { id, help, ...fieldControl(id, config, help.title) }
        }),
      }))
    },
  }
}

import { MISSION_MODULES, ZQ3_Y2_TIMELINE } from '@/app/missionModules'
import { SITES } from '@/core/constants'
import { DEG } from '@/core/math'
import { CORN_RANCH_LZ, JACKLYN_DECK, JACKLYN_SOLVED, JIUQUAN_RTLS_PAD, LINGHANGZHE_SOLVED, MINQIN_LP } from '@/core/sites'
import type { BilingualText } from '@/i18n'
import type { GeodeticSite, VehicleId } from '@/types'
import { minLandingTWR, vehicleSpec } from '@/vehicle/spec'
import { createCountryFlag } from './countryFlag'
import { createEngineClusterDiagram, createMissionProfileDiagram, createVehicleBlueprintCard } from './docDiagrams'
import { createIcon, FileText } from './icons'
import { createInfoModal } from './infoModal'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'
import './vehicleSpecModal.css'

const TITLE = ['参数说明书', 'Vehicle Specifications'] as const
const EVIDENCE = {
  official: ['官方公开', 'Official'],
  public: ['公开报道', 'Public'],
  estimate: ['公开估算', 'Estimate'],
  sim: ['仿真近似', 'Sim Approx'],
} as const

type Row = readonly [label: BilingualText, value: string | BilingualText, evidence?: keyof typeof EVIDENCE, source?: number]
type Source = readonly [url: string, title: BilingualText]

const GROUPS = [
  ['总体与构型参数', 'Configuration & Dimensions'],
  ['动力系统', 'Propulsion & Engine Layout'],
  ['气动与回收机构', 'Aerodynamics & Recovery Hardware'],
  ['任务飞行时序', 'Mission Flight Timeline'],
] as const
const HEIGHT = ['全栈高度', 'Full Stack Height'] as const
const STAGE = ['回收级高度', 'Recovery Stage Height'] as const
const DIAMETER = ['箭体直径', 'Body Diameter'] as const
const FAIRING = ['整流罩直径', 'Fairing Diameter'] as const
const PROPELLANT = ['推进剂装填量', 'Propellant Load'] as const
const PAYLOAD = ['有效载荷 / 运力', 'Payload / Capacity'] as const
const ENGINE = ['一级发动机与布局', 'First-stage Engines & Layout'] as const
const FUEL = ['推进剂类型', 'Propellant Type'] as const
const FINS = ['栅格舵', 'Grid Fins'] as const
const LEGS = ['着陆腿', 'Landing Legs'] as const
const RECOVERY = ['回收目标', 'Recovery Target'] as const

const falcon = vehicleSpec('FALCON9')
const cz10b = vehicleSpec('CZ10B')
const zhuque = vehicleSpec('zhuque3')
const booster = vehicleSpec('SUPER_HEAVY')
const ship = vehicleSpec('STARSHIP')
const newGlenn = vehicleSpec('NEW_GLENN')
const newShepard = vehicleSpec('NEW_SHEPARD')
const ngReference = MISSION_MODULES.NEW_GLENN.published
const ngHoverTwr = minLandingTWR(newGlenn, { residualPropellant: 5_000 }).toFixed(2)
const czReference = MISSION_MODULES.CZ10B.published
const zqReference = MISSION_MODULES.zhuque3.published
const f9Reference = MISSION_MODULES.FALCON9.published

const tonnes = (kg: number) => `${kg / 1000} t`
const kilonewtons = (newtons: number) => `${newtons / 1000} kN`
const meters = (m: number) => `${m} m`
const coords = ({ latitude, longitude }: Pick<GeodeticSite, 'latitude' | 'longitude'>) =>
  `${Math.abs(latitude).toFixed(4)}° ${latitude < 0 ? 'S' : 'N'} · ${Math.abs(longitude).toFixed(4)}° ${longitude < 0 ? 'W' : 'E'}`

const NO_FAIRING = ['载荷舱集成于星舰上面级', 'Payload bay integrated into the Starship upper stage'] as const
const METHALOX = ['液氧 / 液甲烷', 'LOX / liquid methane'] as const
const TOWER = ['博卡奇卡 Starbase 2 号发射台 · 塔臂捕获', 'Boca Chica Starbase Pad 2 · tower-arm catch'] as const
const STARSHIP_SOURCES: readonly Source[] = [
  ['https://www.spacex.com/vehicles/starship/', ['SpaceX · 星舰系统规格', 'SpaceX · Starship vehicle specifications']],
  ['https://www.faa.gov/media/94346#page=41', ['FAA · 博卡奇卡发射场环境评估（含 2 号工位）', 'FAA · Boca Chica environmental assessment (including Pad 2)']],
  ['https://www.spacex.com/launches/starship-flight-12/', ['SpaceX · 第十二次试飞（V3、Raptor 3 与 2 号工位首飞）', 'SpaceX · Flight 12 (V3, Raptor 3 and Pad 2 debut)']],
]
const STACK_HEIGHT: Row = [HEIGHT, meters(booster.totalLength), 'official', 1]
const stackPayload = MISSION_MODULES.SUPER_HEAVY.published.reusablePayloadT
const STACK_PAYLOAD: Row = [PAYLOAD, [`${stackPayload}+ t · V3 全栈完全复用设计的入轨能力`, `${stackPayload}+ t to orbit · fully reusable V3 stack design`], 'official', 1]

const czTypes = cz10b.engineNozzles!
const czN = czTypes.filter(nozzle => nozzle.gimballed)
const czP = czTypes.filter(nozzle => !nozzle.gimballed && nozzle.restartable)
const czL = czTypes.filter(nozzle => !nozzle.restartable)
const { ascent: czAscent, entry: czEntry, landingHigh: czLandingHigh, landingLow: czLandingLow } = cz10b.engineUsage
const czBurns = [czAscent, czEntry, czLandingHigh, czLandingLow].map(count => {
  const active = cz10b.firingNozzles(count).map(index => czTypes[index])
  return [czN[0], czP[0], czL[0]].map(({ code }) => {
    const engines = active.filter(nozzle => nozzle.code === code).length
    return engines ? `${engines}${code}` : ''
  }).filter(Boolean).join('+')
})
const czBurnSequence = `${czAscent} (${czBurns[0]}) → ${czBurns.slice(1).join(' → ')}`
const czCenterCount = cz10b.engineLayout[0].count
const czOuterNCount = czN.length - czCenterCount
const czLandingPCount = czLandingHigh - czLandingLow
const finAzimuths = booster.gridFin.azimuths!
const finSpacing = finAzimuths.map((angle, i) =>
  `${Math.round((i === 0 ? angle + 2 * Math.PI - finAzimuths.at(-1)! : angle - finAzimuths[i - 1]) / DEG)}°`)
  .sort((a, b) => parseInt(a) - parseInt(b)).join('/')

const SHEETS: Record<VehicleId, {
  configuration: readonly Row[]
  propulsion: readonly Row[]
  recovery: readonly Row[]
  simulationSequence?: BilingualText
  sources: readonly Source[]
}> = {
  CZ10B: {
    configuration: [
      [HEIGHT, [`${meters(cz10b.totalLength)} · 遥一首飞、两级串联、短整流罩`, `${meters(cz10b.totalLength)} · Y1 maiden flight, two stages, short fairing`], 'public', 3],
      [STAGE, meters(cz10b.length), 'estimate', 4],
      [DIAMETER, meters(cz10b.diameter), 'official', 1],
      [FAIRING, `Ø ${meters(cz10b.fairingDiameter!)} × ${meters(cz10b.variants![0].fairingLength!)}`, 'public', 4],
      [PAYLOAD, [`约 ${tonnes(cz10b.payloadMass)} · 一级回收，${czReference.payloadOrbitKm} km 近地轨道`, `About ${tonnes(cz10b.payloadMass)} to ${czReference.payloadOrbitKm} km LEO with first-stage recovery`], 'official', 2],
    ],
    propulsion: [
      [ENGINE, [
        `YF-100K 衍生系列，中心 ${czCenterCount} 台 + 外圈 ${cz10b.engineLayout[1].count} 台`,
        `YF-100K derivatives with ${czCenterCount} center and ${cz10b.engineLayout[1].count} outer engines`,
      ], 'public', 4],
      [['型号 N', 'Type N'], [
        `${czN.length} × ${czN[0].model} · 双向摇摆、多次点火；中心 ${czCenterCount} 台与外圈对位 ${czOuterNCount} 台共线`,
        `${czN.length} × ${czN[0].model} · two-axis gimbal and multiple starts; ${czCenterCount} center engine in line with ${czOuterNCount} opposing outer engines`,
      ], 'public', 6],
      [['型号 P', 'Type P'], [`${czP.length} × ${czP[0].model} · 固定不摆动、多次点火，外圈对位`,
        `${czP.length} × ${czP[0].model} · fixed, multiple starts, opposite each other on the outer ring`], 'public', 6],
      [['型号 L', 'Type L'], [`${czL.length} × ${czL[0].model} · 固定不摆动、单次点火，外圈对位`,
        `${czL.length} × ${czL[0].model} · fixed, single start, opposite each other on the outer ring`], 'public', 6],
      [FUEL, ['一级液氧 / 煤油；二级液氧 / 液甲烷', 'Stage 1: LOX / kerosene; stage 2: LOX / liquid methane'], 'official', 1],
      [['公开点火编组', 'Publicly Reported Burn Groups'], [
        `起飞 ${czAscent} 台 → 再入点火外圈 ${czEntry} 台 ${czN[0].model} → 着陆前期中心 ${czLandingLow} 台 ${czN[0].model} + 外圈 ${czLandingPCount} 台 ${czP[0].model} → 末端捕获中心 ${czLandingLow} 台 ${czN[0].model}。回收段编组参考长十系列低空验证资料。`,
        `All ${czAscent} at liftoff → ${czEntry} outer ${czN[0].model} for entry → ${czLandingLow} center ${czN[0].model} + ${czLandingPCount} outer ${czP[0].model} for early landing → center ${czN[0].model} alone for capture. Recovery groups are based on the Long March 10 low-altitude demonstration.`,
      ], 'public', 5],
    ],
    recovery: [
      [FINS, [`${cz10b.gridFin.count} 片，一级上部两对对称布置`, `${cz10b.gridFin.count} grid fins in symmetric pairs near the top of the first stage`], 'public', 5],
      [['网系抓钩', 'Net-Catch Hooks'], [`${cz10b.hooks!.count} 具可展开抓钩 · 模型展开跨度 ${meters(cz10b.hooks!.span)}`, `${cz10b.hooks!.count} deployable hooks · ${meters(cz10b.hooks!.span)} span in the model`]],
      [RECOVERY, ['一级由“领航者”号的“井”字形缓冲网捕获，采用箭上挂索机构', 'The Linghangzhe recovery ship catches the first stage with a cushioned cross-grid net and vehicle-mounted hooks'], 'official', 2],
      [['平台标称船位', 'Nominal Recovery Ship Position'], `Linghangzhe · ${coords(LINGHANGZHE_SOLVED)}`],
    ],
    simulationSequence: [
      '级间分离 → 翻转 → 滑行 → 再入点火 → 气动下降 → 回收点火 → 网系捕获',
      'Stage separation → flip → coast → entry burn → aerodynamic descent → recovery burn → net catch',
    ],
    sources: [
      ['https://www.spacechina.com/n25/n2014789/n2014804/c4646845/content.html', ['中国航天科技集团 / 一院 · 遥一首飞与构型', 'CASC / CALT · Maiden flight and configuration']],
      ['https://www.cnsa.gov.cn/n6758823/n6758838/c10761540/content.html', ['国家航天局 · 首次海上网系回收', 'CNSA · First offshore net recovery']],
      ['https://xinwen.bjd.com.cn/content/s6a508848e4b03fa51a81379e.html', ['央视新闻 · 首飞箭尺寸与回收机构现场报道', 'CCTV News · Maiden vehicle dimensions and recovery hardware']],
      ['https://zh.wikipedia.org/wiki/长征十号乙运载火箭', ['维基百科 · 级段、整流罩和发动机型号公开资料', 'Wikipedia · Public references on stage, fairing and engine variants']],
      ['https://zh.wikipedia.org/wiki/长征十号低空演示验证与梦舟飞船最大动压逃逸飞行试验', ['维基百科 · 长十系列低空验证飞行时序与回收编组', 'Wikipedia · Long March 10 low-altitude demonstration timeline and burn groups']],
      ['https://sat.huijiwiki.com/wiki/长征十号乙', ['卫星百科 · 遥一发动机配置与飞行时序', 'HuijiWiki · Y1 engine layout and flight timeline']],
    ],
  },
  zhuque3: {
    configuration: [
      [HEIGHT, [`${meters(zhuque.totalLength)} · 遥一首飞构型，不锈钢两级串联`, `${meters(zhuque.totalLength)} · Y1 maiden configuration, two stainless-steel stages`], 'official', 1],
      [STAGE, meters(zhuque.length)],
      [DIAMETER, meters(zhuque.diameter), 'official', 1],
      [FAIRING, meters(zhuque.fairingDiameter!), 'official', 1],
      [['遥二起飞质量', 'Y2 Liftoff Mass'], `${zqReference.y2LiftoffMassT} t`, 'official', 3],
      [PAYLOAD, [`${zqReference.productLengthM} m 产品构型 · ${zqReference.payloadOrbitKm} km 近地轨道：一次性 ${zqReference.expendableT} t、航区回收 ${zqReference.downrangeT} t、返场回收 ${zqReference.rtlsT} t`,
        `${zqReference.productLengthM} m product configuration · ${zqReference.payloadOrbitKm} km LEO: ${zqReference.expendableT} t expendable, ${zqReference.downrangeT} t downrange, ${zqReference.rtlsT} t return to launch site`], 'official', 2],
    ],
    propulsion: [
      [ENGINE, [`${zhuque.engine.count} 台天鹊-12A（TQ-12A），中心 ${zhuque.engineLayout[0].count} 台 + 外圈 ${zhuque.engineLayout[1].count} 台`,
        `${zhuque.engine.count} Tianque-12A (TQ-12A): ${zhuque.engineLayout[0].count} center + ${zhuque.engineLayout[1].count} outer`], 'public', 1],
      [FUEL, METHALOX, 'official', 1],
      [['二级发动机', 'Second-stage Engine'], [`遥一：${zqReference.upperStageEngineCount} 台天鹊-15A 真空型`, `Y1: ${zqReference.upperStageEngineCount} Tianque-15A vacuum engine`], 'official', 1],
      [['遥二二级发动机', 'Y2 Second-stage Engine'], [
        `${zqReference.upperStageEngineCount} 台天鹊-15A（TQ-15A），喷管扩张比 ${zqReference.y2NozzleAreaRatio}`,
        `${zqReference.upperStageEngineCount} Tianque-15A (TQ-15A), nozzle area ratio of ${zqReference.y2NozzleAreaRatio}`,
      ], 'official', 3],
      [['遥二起飞推力', 'Y2 Liftoff Thrust'], `${zqReference.y2LiftoffThrustKN} kN`, 'official', 3],
    ],
    recovery: [
      [FINS, [`${zhuque.gridFin.count} 组；模型采用 P 型后掠舵`, `${zhuque.gridFin.count} sets; the model uses swept P-type fins`]],
      [['遥一回收验证', 'Y1 Recovery Test'], ['遥一成功入轨，一级软着陆未成功', 'Y1 reached orbit; first-stage soft landing was unsuccessful'], 'public', 4],
      [RECOVERY, ['遥二在甘肃民勤着陆坪实现一级垂直软着陆',
        'Y2 landed its first stage vertically at Minqin, Gansu'], 'official', 3],
      [['遥二发射区 / 着陆区', 'Y2 Launch / Landing Site'], [
        '蓝箭航天 2 号工位 / 民勤着陆坪', 'LandSpace Pad 2 / Minqin Landing Pad',
      ], 'official', 3],
      [['民勤着陆坪 / 酒泉返场坪', 'Minqin Downrange / Jiuquan RTLS Pads'], [
        `民勤 ${coords(MINQIN_LP)} · 酒泉 ${coords(JIUQUAN_RTLS_PAD)} · 均为方形场坪（边长分别为 ${MINQIN_LP.padHalfSize * 2} m / ${JIUQUAN_RTLS_PAD.padHalfSize * 2} m）`,
        `Minqin ${coords(MINQIN_LP)} · Jiuquan ${coords(JIUQUAN_RTLS_PAD)} · square pads with sides of ${MINQIN_LP.padHalfSize * 2} m and ${JIUQUAN_RTLS_PAD.padHalfSize * 2} m respectively`,
      ]],
    ],
    sources: [
      ['https://www.landspace.com/news-detail.html?itemid=66', ['蓝箭航天 · 遥一入轨与首飞构型', 'LandSpace · Y1 maiden flight and configuration']],
      ['https://www.landspace.com/product.html?mao=1', ['蓝箭航天 · 朱雀三号产品与运力', 'LandSpace · Zhuque-3 product and payload capacity']],
      ['https://www.landspace.com/news-detail.html?itemid=76', [
        '蓝箭航天 · ZQ-3 Y2 遥二任务卡（关联官方报道）',
        'LandSpace · ZQ-3 Y2 mission card (related official flight report)',
      ]],
      ['https://www.news.cn/tech/20251203/4128c29394394d5a83450c7f4aea4ba6/c.html', ['新华社 · 遥一入轨与一级回收验证', 'Xinhua · Y1 orbital insertion and recovery test']],
    ],
  },
  FALCON9: {
    configuration: [
      [HEIGHT, [`${meters(falcon.totalLength)} · Block 5，标准整流罩构型`, `${meters(falcon.totalLength)} · Block 5, standard fairing`], 'official', 2],
      [STAGE, meters(falcon.length), 'estimate'],
      [DIAMETER, meters(falcon.diameter), 'official', 2],
      [FAIRING, meters(falcon.fairingDiameter ?? f9Reference.fairingDiameterM), 'official', 2],
      [PAYLOAD, [`${f9Reference.expendablePayloadT} t · 近地轨道，一级一次性构型最大值`,
        `${f9Reference.expendablePayloadT} t to LEO · maximum in the expendable configuration`], 'official', 1],
    ],
    propulsion: [
      [ENGINE, [`${falcon.engine.count} 台 Merlin 1D；Octaweb 中心 ${falcon.engineLayout[0].count} 台、外圈 ${falcon.engineLayout[1].count} 台`,
        `${falcon.engine.count} Merlin 1D engines; Octaweb with ${falcon.engineLayout[0].count} center and ${falcon.engineLayout[1].count} outer`], 'official', 2],
      [FUEL, ['液氧 / RP-1 煤油', 'LOX / RP-1 kerosene'], 'official', 2],
      [['二级发动机', 'Second-stage Engine'], [`${f9Reference.upperStageEngineCount} 台 Merlin Vacuum，可重复点火`, `${f9Reference.upperStageEngineCount} restartable Merlin Vacuum`], 'official', 2],
      [['一级公开海平面推力 / 节流', 'Published First-Stage Sea-Level Thrust / Throttle'],
        `${kilonewtons(falcon.engine.thrustSeaLevel)} · ${f9Reference.throttleMinPct}–${falcon.engine.throttleMax * 100}%`, 'official', 2],
    ],
    recovery: [
      [FINS, [`${falcon.gridFin.count} 片钛制可展开栅格舵，一级上端 X 形布置`, `${falcon.gridFin.count} folding titanium grid fins in an X layout near the top of the booster`], 'official', 1],
      [RECOVERY, ['一级伸腿垂直着陆：卡纳维拉尔角 LZ-1 返场，或大西洋下程无人驳船', 'First stage lands vertically on legs at Cape Canaveral LZ-1 or an Atlantic downrange drone ship'], 'official', 2],
      [['返场 / 驳船标称站位', 'Nominal RTLS / Drone Ship Sites'], `LZ-1 · ${coords(SITES.landingZone)} / ASDS · ${coords(SITES.droneShipSolved)}`],
    ],
    simulationSequence: [
      '级间分离 → 翻转 → 返场点火（仅返场）→ 滑行 → 再入点火 → 气动下降 → 着陆点火 → 展腿 → 触地',
      'Stage separation → flip → boostback (RTLS only) → coast → entry burn → aerodynamic descent → landing burn → leg deployment → touchdown',
    ],
    sources: [
      ['https://www.spacex.com/vehicles/falcon-9/fairing', ['SpaceX · 猎鹰 9 号官方介绍', 'SpaceX · Falcon 9 vehicle overview']],
      ['https://www.spacex.com/assets/media/falcon-users-guide-2025-05-09.pdf', ['SpaceX · 猎鹰系列载具用户指南（2025）', "SpaceX · Falcon User's Guide (2025)"]],
      ['https://sma.nasa.gov/LaunchVehicle/assets/spacex-falcon-9-v1.2-data-sheet.pdf', ['NASA · 猎鹰 9 号、LC-39A 与 LZ-1', 'NASA · Falcon 9, LC-39A and LZ-1']],
    ],
  },
  FALCON_HEAVY: {
    configuration: [
      [HEIGHT, [`${meters(falcon.totalLength)} · Block 5 三芯并联构型，翼展 12.2 m`, `${meters(falcon.totalLength)} · Block 5 triple-core configuration, 12.2 m width`], 'official', 1],
      [STAGE, [`3 × ${meters(falcon.length)}（中心芯级 + 双侧助推器，中心距 4.27 m）`, `3 × ${meters(falcon.length)} (center core + two side boosters, 4.27 m spacing)`], 'official', 1],
      [DIAMETER, [`单芯 ${meters(falcon.diameter)} · 三芯总宽 12.2 m`, `${meters(falcon.diameter)} per core · 12.2 m total width`], 'official', 1],
      [FAIRING, meters(falcon.fairingDiameter ?? f9Reference.fairingDiameterM), 'official', 1],
      [PAYLOAD, ['63.8 t · 近地轨道一次性最大值；三箭全回收构型需预留返场与远海再入推进剂', '63.8 t to LEO expendable; triple recovery reserves propellant for dual RTLS and high-energy core ASDS'], 'official', 1],
    ],
    propulsion: [
      [ENGINE, ['27 台 Merlin 1D（三芯 × 9 Octaweb），全推力起飞后中心芯级主动降节流', '27 Merlin 1D engines (3 × 9 Octaweb); center core throttles down during coupled ascent'], 'official', 1],
      [FUEL, ['液氧 / RP-1 煤油（三芯独立推进剂贮箱）', 'LOX / RP-1 kerosene (three independent booster propellant tanks)'], 'official', 1],
      [['二级发动机', 'Second-stage Engine'], ['1 台 Merlin Vacuum，可重复点火', '1 restartable Merlin Vacuum'], 'official', 1],
      [['一级公开海平面推力 / 节流', 'Published First-Stage Sea-Level Thrust / Throttle'],
        [`${kilonewtons(falcon.engine.thrustSeaLevel * 27)}（27 台总量） · ${f9Reference.throttleMinPct}–100%`,
          `${kilonewtons(falcon.engine.thrustSeaLevel * 27)} (27 engines total) · ${f9Reference.throttleMinPct}–100%`], 'official', 1],
    ],
    recovery: [
      [FINS, ['每芯 4 片（共 12 片）钛制可展开栅格舵', '4 titanium grid fins per core (12 total)'], 'official', 1],
      [RECOVERY, ['双侧助推器同步返场着陆 LZ-1 / LZ-2，中心芯级继续加速并远海着陆 OCISLY 驳船', 'Side boosters execute dual RTLS at LZ-1 / LZ-2 while the center core continues downrange to drone ship OCISLY'], 'official', 1],
      [['着陆区 / 远海驳船标称站位', 'Nominal Landing Zones & Drone Ship'], `LZ-1 · ${coords(SITES.landingZone)} / LZ-2 · ${coords(SITES.landingZone2)} / OCISLY · ${coords(SITES.fhDroneShipSolved)}`],
    ],
    simulationSequence: [
      '27 机捆绑起飞 → 芯级降节流 → 侧助推器 BECO 与推杆分离 → 双侧同步返场 LZ-1/LZ-2 → 芯级 MECO 远海再入与驳船着陆',
      '27-engine coupled liftoff → core throttle-down → BECO & pusher separation → dual RTLS at LZ-1/LZ-2 → core MECO, high-energy reentry & ASDS landing',
    ],
    sources: [
      ['https://www.spacex.com/vehicles/falcon-heavy/', ['SpaceX · 重型猎鹰官方介绍', 'SpaceX · Falcon Heavy vehicle overview']],
      ['https://www.spacex.com/assets/media/falcon-users-guide-2025-05-09.pdf', ['SpaceX · 猎鹰系列载具用户指南（2025）', "SpaceX · Falcon User's Guide (2025)"]],
    ],
  },
  SUPER_HEAVY: {
    configuration: [
      STACK_HEIGHT,
      [STAGE, [`${meters(booster.length)} · V3 / Block 3 助推器`, `${meters(booster.length)} · V3 / Block 3 booster`], 'estimate'],
      [DIAMETER, meters(booster.diameter), 'official', 1],
      [FAIRING, NO_FAIRING, 'official', 1],
      STACK_PAYLOAD,
    ],
    propulsion: [
      [ENGINE, [`${booster.engine.count} 台 Raptor 3，${booster.engineLayout.map(ring => ring.count).join(' / ')} 台由内到外排列`,
        `${booster.engine.count} Raptor 3 engines, ${booster.engineLayout.map(ring => ring.count).join(' / ')} from center to outer ring`], 'public', 3],
      [FUEL, METHALOX, 'official', 1],
      [['发动机防热', 'Engine Thermal Protection'], [
        'Raptor 3 取消外置独立防热护套', 'Raptor 3 eliminates individual external heat shields',
      ], 'official', 6],
    ],
    recovery: [
      [FINS, [
        `${booster.gridFin.count} 片 V3 加大栅格舵，下移至热分离桁架下方，采用 ${finSpacing} 非对称 T 形布局`,
        `${booster.gridFin.count} enlarged V3 grid fins, lowered below the hot-staging truss in an asymmetric ${finSpacing} T layout`,
      ], 'official', 4],
      [['塔臂捕获硬点', 'Tower Catch Hardpoints'], [
        '捕获承力硬点集成在对向双舵根部下方',
        'Load-bearing catch hardpoints are integrated beneath the roots of the two opposing fins',
      ], 'official', 4],
      [['模型捕获承力面', 'Modeled Catch Bearing Face'], meters(booster.catchPinHeight!)],
      [RECOVERY, TOWER, 'official', 2],
    ],
    simulationSequence: [
      '热分离 → 翻转 → 返场点火 → 滑行 → 气动下降 → 着陆点火 → 塔臂捕获',
      'Hot staging → flip → boostback → coast → aerodynamic descent → landing burn → tower-arm catch',
    ],
    sources: [
      ...STARSHIP_SOURCES,
      ['https://www.spacex.com/updates/', ['SpaceX · 第三代星舰与超重助推器构型更新', 'SpaceX · Third-generation Starship and Super Heavy updates']],
      ['https://www.spacex.com/launches/starship-flight-5', ['SpaceX · 第五次试飞，助推器首次塔臂捕获', 'SpaceX · Flight 5, first Super Heavy tower catch']],
      ['https://content.spacex.com/cms-assets/FINAL_Documents%20and%20Updates/SpaceX%20-%20EU%20Prospectus%20%28Approved%20by%20Bafin%29%20-%20June%205%2C%202026.pdf#page=111', [
        'SpaceX · 星舰与 Raptor 3 推进系统概述', 'SpaceX · Starship and Raptor 3 propulsion overview',
      ]],
    ],
  },
  STARSHIP: {
    configuration: [
      STACK_HEIGHT,
      [STAGE, [`${meters(ship.length)} · V3 飞船上面级`, `${meters(ship.length)} · V3 ship upper stage`], 'official', 1],
      [DIAMETER, meters(ship.diameter), 'official', 1],
      [FAIRING, NO_FAIRING, 'official', 1],
      [PROPELLANT, [`${tonnes(booster.upperStage.propellantMass)} · 上面级满载容量`, `${tonnes(booster.upperStage.propellantMass)} · full upper-stage capacity`], 'official', 1],
      STACK_PAYLOAD,
    ],
    propulsion: [
      [['上面级发动机与布局', 'Upper-stage Engines & Layout'], [
        `内环 ${ship.engineLayout[0].count} 台海平面型 Raptor 3，外环 ${ship.engineLayout[1].count} 台真空型 Raptor；回收仿真使用海平面机`,
        `Inner ${ship.engineLayout[0].count} sea-level Raptor 3 engines and outer ${ship.engineLayout[1].count} vacuum Raptors; the recovery model uses sea-level engines`,
      ]],
      [FUEL, METHALOX, 'official', 1],
      [['Raptor 真空型推力 / 比冲', 'Vacuum Raptor Thrust / Specific Impulse'],
        `${kilonewtons((booster.upperStage.thrustVacuum - ship.engineLayout[0].count * ship.engine.thrustVacuum) / ship.engineLayout[1].count)} / ${booster.upperStage.ispVacuum} s`, 'estimate'],
    ],
    recovery: [
      [['再入襟翼', 'Entry Flaps'], [
        `${MISSION_MODULES.STARSHIP.published.flapCount} 片可动襟翼，前后各一对，腹部迎风控制升阻力`,
        `${MISSION_MODULES.STARSHIP.published.flapCount} movable flaps in forward and aft pairs control lift and drag during belly-first entry`,
      ], 'official', 3],
      [['塔臂捕获销', 'Tower Catch Pins'], [`船头附近一对捕获销 · 模型承力面距船底 ${meters(ship.catchPinHeight!)}`,
        `Pair near the nose · modeled load-bearing face ${meters(ship.catchPinHeight!)} above the base`]],
      [RECOVERY, ['从再入界面（EI）开始，腹部迎风下降，翻转后瞄准 Starbase 2 号塔臂', 'Starts at entry interface (EI), descends belly-first, then flips for the Starbase Pad 2 tower catch']],
    ],
    simulationSequence: [
      '高超再入 → 腹部下落 → 翻转点火 → 着陆点火 → 塔臂捕获',
      'Hypersonic entry → belly-first descent → flip burn → landing burn → tower-arm catch',
    ],
    sources: [
      ...STARSHIP_SOURCES,
      ['https://www.spacex.com/launches/starship-flight-15', ['SpaceX · 第十五次试飞的飞船返场与塔臂捕获计划', 'SpaceX · Flight 15 ship return and tower-catch plan']],
    ],
  },
  NEW_GLENN: {
    configuration: [
      [HEIGHT, [`${meters(newGlenn.totalLength)} · 两级 7×2 构型`, `${meters(newGlenn.totalLength)} · two-stage 7×2 configuration`], 'official', 1],
      [STAGE, meters(newGlenn.length), 'estimate'],
      [DIAMETER, meters(newGlenn.diameter)],
      [FAIRING, meters(newGlenn.fairingDiameter!), 'official', 1],
    ],
    propulsion: [
      [ENGINE, [`${newGlenn.engine.count} 台 BE-4，中心 1 台、外圈 6 台`, `${newGlenn.engine.count} BE-4 engines: 1 center and 6 outer`], 'official', 1],
      [FUEL, METHALOX, 'official', 1],
      [['二级发动机', 'Second-stage Engines'], [`${ngReference.upperStageEngineCount} 台可复燃 BE-3U`, `${ngReference.upperStageEngineCount} restartable BE-3U engines`], 'official', 1],
      [['BE-4 公开海平面基线推力', 'Published BE-4 Baseline Sea-Level Thrust'], '550,000 lbf', 'official', 3],
      [['着陆单机最小推重比', 'Minimum Single-Engine Landing TWR'],
        [`${ngHoverTwr} · 按干重加 5 t 余料估算`, `${ngHoverTwr} · estimated with 5 t of propellant remaining`]],
    ],
    recovery: [
      [['前部气动舵', 'Forward Aero Fins'], [`${newGlenn.gridFin.count} 片可动实心舵面，常驻外露`, `${newGlenn.gridFin.count} permanently exposed, movable solid fins`], 'official', 1],
      [['尾部边条翼', 'Aft Strakes'], ['下降时提供升力和横程控制', 'Provide lift and cross-range during descent'], 'official', 1],
      [RECOVERY, [`大西洋 LPV1 Jacklyn · ${JACKLYN_DECK.length} × ${JACKLYN_DECK.width} m 甲板`,
        `Atlantic Ocean · LPV1 Jacklyn · ${JACKLYN_DECK.length} × ${JACKLYN_DECK.width} m deck`]],
      [['Jacklyn 标称船位', 'Nominal Jacklyn Position'], coords(JACKLYN_SOLVED)],
    ],
    simulationSequence: [
      '级间分离 → 翻转滑行 → 三机再入点火 → 气动下降 → 三机船旁偏置减速 → 单机悬停横移对中 → 六腿展开缓降触地',
      'Stage separation → flip and coast → three-engine entry burn → aerodynamic descent → three-engine off-barge braking → single-engine hover and translation to deck center → six-leg deployment and touchdown',
    ],
    sources: [
      ['https://www.blueorigin.com/new-glenn', ['Blue Origin · 新格伦载具规格', 'Blue Origin · New Glenn vehicle specifications']],
      ['https://www.blueorigin.com/missions/ng-2', ['Blue Origin · NG-2 任务与 Jacklyn 回收', 'Blue Origin · NG-2 mission and Jacklyn recovery']],
      ['https://www.blueorigin.com/news/new-glenn-upgraded-engines-subcooled-components-drive-enhanced-performance',
        ['Blue Origin · BE-4 基线推力与升级', 'Blue Origin · BE-4 baseline thrust and upgrades']],
    ],
  },
  NEW_SHEPARD: {
    configuration: [
      [HEIGHT, meters(newShepard.totalLength), 'estimate'],
      [STAGE, meters(newShepard.length), 'estimate'],
      [DIAMETER, meters(newShepard.diameter)],
      [['载人舱底径', 'Capsule Base Diameter'], meters(newShepard.fairingDiameter!)],
      [PROPELLANT, tonnes(newShepard.propellantMass), 'estimate'],
    ],
    propulsion: [
      [ENGINE, ['1 台 BE-3PM', '1 BE-3PM'], 'official'],
      [FUEL, ['液氧 / 液氢', 'LOX / liquid hydrogen'], 'official'],
      [['海平面推力', 'Sea-level Thrust'], kilonewtons(newShepard.engine.thrustSeaLevel), 'official'],
      [['最小着陆推重比', 'Minimum Landing TWR'], minLandingTWR(newShepard, { residualPropellant: 600 }).toFixed(2), 'sim'],
    ],
    recovery: [
      [['气动控制面', 'Aerodynamic Surfaces'], ['8 片减速板 · 4 片可动尾翼', '8 drag brakes · 4 movable aft fins']],
      [LEGS, ['4 条液压着陆腿', '4 hydraulic landing legs']],
      [['载人舱回收', 'Capsule Recovery'], ['2 具减速伞 · 3 具主伞 · 反推缓冲', '2 drogues · 3 main parachutes · retro cushion']],
      [RECOVERY, coords(CORN_RANCH_LZ)],
    ],
    simulationSequence: [
      '载人舱分离 → 推进模块开减速板 → 单机着陆 → 载人舱主伞下降与反推缓冲',
      'Capsule separation → booster drag brakes → single-engine landing → capsule descent under main chutes and retro cushion',
    ],
    sources: [
      [new URL('../../docs/17-new-shepard-recovery.md', import.meta.url).href, ['新谢泼德仿真规格', 'New Shepard simulation specification']],
    ],
  },
}

export function createVehicleSpecModal() {
  const { body, ...dialog } = createInfoModal('ui-vehicle-spec-modal', TITLE, ['载具规格与出处', 'Vehicle Specifications and Sources'])
  const tabList = el('div', 'ui-vehicle-spec-modal__tabs')
  tabList.setAttribute('role', 'tablist')
  bindLocale(tabList, ['选择载具', 'Select a Vehicle'], 'aria-label')
  body.before(tabList)

  function evidenceTag(evidence: keyof typeof EVIDENCE, source?: number): HTMLElement {
    const tag = el('span', 'ui-vehicle-spec-modal__tag')
    tag.dataset.evidence = evidence
    tag.append(el('span', undefined, EVIDENCE[evidence]))
    if (source) tag.append(el('sup', undefined, ` [${source}]`))
    return tag
  }

  function section(title: BilingualText, rows: readonly Row[]): HTMLElement {
    const group = el('section', 'ui-doc-card')
    const list = el('dl', 'ui-vehicle-spec-modal__rows')
    for (const [label, value, evidence = 'sim', source] of rows) {
      const row = el('div', 'ui-vehicle-spec-modal__row')
      const detail = el('dd')
      detail.append(el('span', undefined, value), evidenceTag(evidence, source))
      row.append(el('dt', undefined, label), detail)
      list.append(row)
    }
    group.append(el('h3', undefined, title), list)
    return group
  }

  const tabs = Object.values(MISSION_MODULES).map(({ vehicle, titleCopy, site, manufacturer }, index) => {
    const sheet = SHEETS[vehicle]
    const spec = vehicleSpec(vehicle)
    const { engine, engineUsage: usage, rcs, landingLegs } = spec
    const isShip = vehicle === 'STARSHIP'
    const isSuperHeavy = vehicle === 'SUPER_HEAVY'
    const isFalcon = vehicle === 'FALCON9'
    const isNewGlenn = vehicle === 'NEW_GLENN'
    const thrust = `${kilonewtons(engine.thrustSeaLevel)} / ${kilonewtons(engine.thrustVacuum)}`
    const impulse = `${engine.ispSeaLevel} / ${engine.ispVacuum} s`
    const throttle = `${Number((100 * engine.throttleMin).toFixed(4))}–${Number((100 * engine.throttleMax).toFixed(4))}%`
    const angle = `±${Number((engine.gimbalMax / DEG).toFixed(4))}°`
    const burns: BilingualText = vehicle === 'CZ10B'
      ? [`${czBurnSequence}。级间分离后由中心 N 型点火翻转，随后滑行至再入。`,
        `${czBurnSequence}. After separation, the center N fires for the flip before coasting to entry.`]
      : isShip
        ? [`气动再入 → ${usage.flip} 台海平面机点火翻转 → ${usage.landingLow} 台完成捕获`,
          `Aerodynamic entry → ${usage.flip} sea-level engines for landing flip → ${usage.landingLow} for capture`]
        : isSuperHeavy
          ? [`起飞 ${usage.ascent} 台 → 翻转 ${usage.flip} 台 → 返场 ${usage.boostback} 台 → 气动下降 → 着陆 ${usage.landingHigh} → ${usage.landingLow} 台`,
            `Liftoff ${usage.ascent} → flip ${usage.flip} → boostback ${usage.boostback} → aerodynamic descent → landing ${usage.landingHigh} to ${usage.landingLow}`]
          : isNewGlenn
            ? [`起飞 ${usage.ascent} 台 → 翻转 ${usage.flip} 台 → 再入 ${usage.entry} 台 → 船旁减速 ${usage.landingHigh} 台 → 悬停横移 ${usage.landingLow} 台`,
              `Liftoff ${usage.ascent} → flip ${usage.flip} → entry ${usage.entry} → off-barge braking ${usage.landingHigh} → hover and translation ${usage.landingLow}`]
            : [`起飞 ${usage.ascent} 台 → 翻转 ${usage.flip} 台 → 返场/回收转向（按任务）${usage.boostback} 台 → 再入 ${usage.entry} 台 → 着陆 ${usage.landingLow} 台或 ${usage.landingHigh} → ${usage.landingLow} 台`,
              `Liftoff ${usage.ascent} → flip ${usage.flip} → boostback (mission-dependent) ${usage.boostback} → entry ${usage.entry} → landing ${usage.landingLow} or ${usage.landingHigh} to ${usage.landingLow}`]
    const rcsType: BilingualText = isShip ? ['热气推力器', 'Hot-gas thrusters']
      : isSuperHeavy ? ['气枕气体推力器', 'Ullage-gas thrusters']
        : isFalcon ? ['氮气冷气推力器', 'Cold nitrogen thrusters'] : ['冷气推力器', 'Cold-gas thrusters']
    const tab = el('button', 'ui-vehicle-spec-modal__tab')
    const flag = createCountryFlag(manufacturer.country)
    flag.setAttribute('aria-hidden', 'true')
    tab.append(flag, el('span', undefined, titleCopy))
    tab.type = 'button'
    tab.id = `${dialog.element.id}-tab-${vehicle}`
    tab.setAttribute('role', 'tab')
    const panel = el('div', 'ui-vehicle-spec-modal__panel')
    panel.id = `${dialog.element.id}-panel-${vehicle}`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    tab.setAttribute('aria-controls', panel.id)

    const aside = el('div', 'ui-vehicle-spec-modal__aside')
    aside.append(createVehicleBlueprintCard(vehicle), createEngineClusterDiagram(vehicle))
    const content = el('div', 'ui-vehicle-spec-modal__content')
    panel.append(aside, content)
    content.append(
      section(GROUPS[0], [
        ...sheet.configuration,
        [['回收级干质量', 'Recovery Stage Dry Mass'], tonnes(spec.dryMass), isFalcon || isSuperHeavy || isShip ? 'estimate' : 'sim'],
        [isShip ? ['再入初始推进剂', 'Initial Entry Propellant'] : PROPELLANT, tonnes(spec.propellantMass), isFalcon || isSuperHeavy ? 'estimate' : 'sim'],
        [['仿真质量输入 · 载荷与罩', 'Model Mass Input · Payload & Fairing'], tonnes(spec.payloadMass)],
      ]),
      section(GROUPS[1], [
        ...sheet.propulsion,
        [[isShip ? '海平面型单台推力（海平面 / 真空）' : '单台推力（海平面 / 真空）',
          isShip ? 'Sea-level Engine Thrust (Sea Level / Vacuum)' : 'Thrust per Engine (Sea Level / Vacuum)'], thrust],
        [['单台比冲（海平面 / 真空）', 'Specific Impulse (Sea Level / Vacuum)'], impulse, isFalcon || isSuperHeavy || isShip ? 'estimate' : 'sim'],
        [['节流范围', 'Throttle Range'], throttle],
        [['推力矢量（TVC）', 'Thrust Vector Control (TVC)'],
          [`${engine.gimballedCount} 台可摆动 · 最大摆角 ${angle}`, `${engine.gimballedCount} gimballed engines · max deflection ${angle}`]],
        [['仿真点火编组', 'Simulated Burn Groups'], burns],
      ]),
      section(GROUPS[2], [
        ...sheet.recovery,
        [LEGS, isNewGlenn
          ? [`${landingLegs.count} 条液压腿 · 展开 ${landingLegs.deployDuration} s · 跨度 ${meters(landingLegs.span)}`,
            `${landingLegs.count} hydraulic legs · ${landingLegs.deployDuration} s deployment · ${meters(landingLegs.span)} span`]
          : landingLegs.count
            ? [`${landingLegs.count} 条可展开 · 模型展开跨度 ${meters(landingLegs.span)}`, `${landingLegs.count} deployable · ${meters(landingLegs.span)} span in the model`]
            : ['无着陆腿，采用捕获机构', 'None; uses catch hardware']],
        [['姿态控制（RCS）', 'Reaction Control (RCS)'],
          [`${rcsType[0]} · 单组 ${kilonewtons(rcs.thrustPerCluster)}，储量 ${rcs.propellantMass} kg`,
            `${rcsType[1]} · ${kilonewtons(rcs.thrustPerCluster)} per cluster, ${rcs.propellantMass} kg modeled supply`]],
        [isShip ? ['全栈发射 / 捕获工位', 'Stack Launch / Catch Site'] : ['发射工位', 'Launch Site'],
          [`${site.nameCopy[0]} · ${coords(site)}`, `${site.nameCopy[1]} · ${coords(site)}`]],
      ]),
    )

    const timeline = el('section', 'ui-doc-card ui-vehicle-spec-modal__timeline')
    const note = el('p')
    note.append(el('span', undefined, [
      '模拟进度条与任务时钟由物理仿真实时解算，非官方参考时序。',
      'The physics simulation computes the progress bar and mission clock in real time, independently of the official reference timeline.',
    ]), ' ', evidenceTag('sim'))
    timeline.append(el('h3', undefined, GROUPS[3]), createMissionProfileDiagram(vehicle), note)
    if (vehicle === 'zhuque3') {
      timeline.append(el('p', undefined, ['ZQ-3 Y2 · 鸿鹄03星', 'ZQ-3 Y2 · Honghu-03']))
      const tracks = el('div', 'ui-vehicle-spec-modal__tracks')
      for (const { title, events } of ZQ3_Y2_TIMELINE) {
        const track = el('section')
        const heading = el('h4')
        heading.append(el('span', undefined, title), evidenceTag('official', 3))
        const list = el('dl', 'ui-vehicle-spec-modal__rows')
        for (const [time, event] of events) {
          const row = el('div', 'ui-vehicle-spec-modal__row')
          row.append(el('dt', undefined, typeof time === 'number' ? (time === 0 ? 'T0 s' : `T0 + ${time} s`) : time),
            el('dd', undefined, event))
          list.append(row)
        }
        track.append(heading, list)
        tracks.append(track)
      }
      timeline.append(tracks)
    } else {
      timeline.append(el('p', undefined, sheet.simulationSequence), el('p', undefined, [
        '完整官方任务时序待补充，欢迎社区提供一手公开资料协助完善。',
        'Full official mission timeline pending — community contributions with primary public sources are welcome.',
      ]))
    }
    content.append(timeline)

    const sources = el('section', 'ui-doc-card')
    const list = el('ol', 'ui-vehicle-spec-modal__sources')
    for (const [url, title] of sheet.sources) {
      const item = el('li')
      const link = el('a', undefined, title)
      link.href = url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      item.append(link)
      list.append(item)
    }
    sources.append(el('h3', undefined, ['数据来源与出处', 'Verified Public Sources']), list)
    content.append(sources)

    tab.addEventListener('click', () => selectTab(index))
    tab.addEventListener('keydown', event => {
      let next: number
      switch (event.key) {
        case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
        case 'ArrowRight': next = (index + 1) % tabs.length; break
        case 'Home': next = 0; break
        case 'End': next = tabs.length - 1; break
        default: return
      }
      event.preventDefault()
      selectTab(next)
      tabs[next].tab.focus()
    })
    tabList.append(tab)
    body.append(panel)
    return { vehicle, tab, panel }
  })

  function selectTab(index: number): void {
    tabs.forEach(({ tab, panel }, i) => {
      const selected = i === index
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      panel.hidden = !selected
    })
    body.scrollTop = 0
  }

  selectTab(0)

  function open(vehicle: VehicleId, trigger?: HTMLButtonElement): void {
    const index = tabs.findIndex(tab => tab.vehicle === vehicle)
    selectTab(index)
    dialog.open(trigger)
    tabs[index]?.tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  }

  function createTrigger(className: string, getVehicle: () => VehicleId): HTMLButtonElement {
    const trigger = el('button', `${className} ui-button--icon-only`)
    trigger.type = 'button'
    trigger.append(createIcon(FileText, { size: 15 }))
    bindLocale(trigger, ['参数说明书', 'Vehicle Specifications'], 'aria-label')
    attachTooltip(trigger, ['参数说明书', 'Vehicle Specifications'])
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-controls', dialog.element.id)
    trigger.addEventListener('click', () => open(getVehicle(), trigger))
    return trigger
  }

  return { element: dialog.element, open, close: dialog.close, dismiss: dialog.dismiss, createTrigger }
}

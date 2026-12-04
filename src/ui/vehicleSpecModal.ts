import { MISSION_MODULES } from '@/app/missionModules'
import { SITES } from '@/core/constants'
import { DEG } from '@/core/math'
import { JIUQUAN_RTLS_PAD, LINGHANGZHE_SOLVED, MINQIN_LP } from '@/core/sites'
import type { BilingualText } from '@/i18n'
import type { GeodeticSite, VehicleId } from '@/types'
import { vehicleSpec } from '@/vehicle/spec'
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
const STACK_PAYLOAD: Row = [PAYLOAD, ['100+ t · V3 全栈完全复用设计的入轨能力', '100+ t to orbit · fully reusable V3 stack design'], 'official', 1]

const ZQ3_Y2_TIMELINE = [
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
      [PAYLOAD, [`约 ${tonnes(cz10b.payloadMass)} · 一级回收，200 km 近地轨道`, `About ${tonnes(cz10b.payloadMass)} to 200 km LEO with first-stage recovery`], 'official', 2],
    ],
    propulsion: [
      [ENGINE, ['YF-100K 衍生系列，中心 1 台 + 外圈 6 台', 'YF-100K derivatives in a one-center, six-outer layout'], 'public', 4],
      [['型号 N', 'Type N'], ['3 × YF-100N · 双向摇摆、多次点火；中心 1 台与外圈对位 2 台共线', '3 × YF-100N · two-axis gimbal and multiple starts; one center engine in line with two opposing outer engines'], 'public', 6],
      [['型号 P', 'Type P'], ['2 × YF-100P · 固定不摆动、多次点火，外圈对位', '2 × YF-100P · fixed, multiple starts, opposite each other on the outer ring'], 'public', 6],
      [['型号 L', 'Type L'], ['2 × YF-100L · 固定不摆动、单次点火，外圈对位', '2 × YF-100L · fixed, single start, opposite each other on the outer ring'], 'public', 6],
      [FUEL, ['一级液氧 / 煤油；二级液氧 / 液甲烷', 'Stage 1: LOX / kerosene; stage 2: LOX / liquid methane'], 'official', 1],
      [['公开点火编组', 'Publicly Reported Burn Groups'], [
        '起飞 7 台 → 再入点火外圈 2 台 YF-100N → 着陆前期中心 1 台 YF-100N + 外圈 2 台 YF-100P → 末端捕获中心 1 台 YF-100N。回收段编组参考长十系列低空验证资料。',
        'All 7 at liftoff → 2 outer YF-100N for entry → 1 center YF-100N + 2 outer YF-100P for early landing → center YF-100N alone for capture. Recovery groups are based on the Long March 10 low-altitude demonstration.',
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
      [['遥二起飞质量', 'Y2 Liftoff Mass'], '570 t', 'official', 3],
      [PAYLOAD, ['76.6 m 产品构型 · 450 km 近地轨道：一次性 21.3 t、航区回收 18.3 t、返场回收 12.5 t',
        '76.6 m product configuration · 450 km LEO: 21.3 t expendable, 18.3 t downrange, 12.5 t return to launch site'], 'official', 2],
    ],
    propulsion: [
      [ENGINE, [`${zhuque.engine.count} 台天鹊-12A（TQ-12A），中心 ${zhuque.engineLayout[0].count} 台 + 外圈 ${zhuque.engineLayout[1].count} 台`,
        `${zhuque.engine.count} Tianque-12A (TQ-12A): ${zhuque.engineLayout[0].count} center + ${zhuque.engineLayout[1].count} outer`], 'public', 1],
      [FUEL, METHALOX, 'official', 1],
      [['二级发动机', 'Second-stage Engine'], ['遥一：1 台天鹊-15A 真空型', 'Y1: one Tianque-15A vacuum engine'], 'official', 1],
      [['遥二二级发动机', 'Y2 Second-stage Engine'], [
        '1 台天鹊-15A（TQ-15A），喷管扩张比 100', 'One Tianque-15A (TQ-15A), nozzle area ratio of 100',
      ], 'official', 3],
      [['遥二起飞推力', 'Y2 Liftoff Thrust'], '7542 kN', 'official', 3],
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
        `民勤 ${coords(MINQIN_LP)} · 酒泉 ${coords(JIUQUAN_RTLS_PAD)} · 两处均为 ${MINQIN_LP.padHalfSize * 2} m 方形场坪`,
        `Minqin ${coords(MINQIN_LP)} · Jiuquan ${coords(JIUQUAN_RTLS_PAD)} · both pads are ${MINQIN_LP.padHalfSize * 2} m squares`,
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
      [FAIRING, meters(falcon.fairingDiameter ?? 5.2), 'official', 2],
      [PAYLOAD, ['22.8 t · 近地轨道，一级一次性构型最大值', '22.8 t to LEO · maximum in the expendable configuration'], 'official', 1],
    ],
    propulsion: [
      [ENGINE, [`${falcon.engine.count} 台 Merlin 1D；Octaweb 中心 ${falcon.engineLayout[0].count} 台、外圈 ${falcon.engineLayout[1].count} 台`,
        `${falcon.engine.count} Merlin 1D engines; Octaweb with ${falcon.engineLayout[0].count} center and ${falcon.engineLayout[1].count} outer`], 'official', 2],
      [FUEL, ['液氧 / RP-1 煤油', 'LOX / RP-1 kerosene'], 'official', 2],
      [['二级发动机', 'Second-stage Engine'], ['1 台 Merlin Vacuum，可重复点火', 'One restartable Merlin Vacuum'], 'official', 2],
      [['一级公开海平面推力 / 节流', 'Published First-Stage Sea-Level Thrust / Throttle'],
        '845 kN · 57–100%', 'official', 2],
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
        '3 片 V3 加大栅格舵，下移至热分离桁架下方，采用 90°/90°/180° 非对称 T 形布局',
        'Three enlarged V3 grid fins, lowered below the hot-staging truss in an asymmetric 90°/90°/180° T layout',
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
      [['再入襟翼', 'Entry Flaps'], ['4 片可动襟翼，前后各一对，腹部迎风控制升阻力', 'Four movable flaps in forward and aft pairs control lift and drag during belly-first entry'], 'official', 3],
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
    const group = el('section')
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

  const tabs = Object.values(MISSION_MODULES).map(({ vehicle, titleCopy, site }, index) => {
    const sheet = SHEETS[vehicle]
    const spec = vehicleSpec(vehicle)
    const { engine, engineUsage: usage, rcs, landingLegs } = spec
    const isShip = vehicle === 'STARSHIP'
    const isSuperHeavy = vehicle === 'SUPER_HEAVY'
    const isFalcon = vehicle === 'FALCON9'
    const thrust = `${kilonewtons(engine.thrustSeaLevel)} / ${kilonewtons(engine.thrustVacuum)}`
    const impulse = `${engine.ispSeaLevel} / ${engine.ispVacuum} s`
    const throttle = `${Number((100 * engine.throttleMin).toFixed(4))}–${Number((100 * engine.throttleMax).toFixed(4))}%`
    const angle = `±${Number((engine.gimbalMax / DEG).toFixed(4))}°`
    const burns: BilingualText = vehicle === 'CZ10B'
      ? ['7 (3N+2P+2L) → 2N → 1N+2P → 1N。级间分离后由中心 N 型点火翻转，随后滑行至再入。',
        '7 (3N+2P+2L) → 2N → 1N+2P → 1N. After separation, the center N fires for the flip before coasting to entry.']
      : isShip
        ? [`气动再入 → ${usage.flip} 台海平面机点火翻转 → ${usage.landingLow} 台完成捕获`,
          `Aerodynamic entry → ${usage.flip} sea-level engines for landing flip → ${usage.landingLow} for capture`]
        : isSuperHeavy
          ? [`起飞 ${usage.ascent} 台 → 翻转 ${usage.flip} 台 → 返场 ${usage.boostback} 台 → 气动下降 → 着陆 ${usage.landingHigh} → ${usage.landingLow} 台`,
            `Liftoff ${usage.ascent} → flip ${usage.flip} → boostback ${usage.boostback} → aerodynamic descent → landing ${usage.landingHigh} to ${usage.landingLow}`]
          : [`起飞 ${usage.ascent} 台 → 翻转 ${usage.flip} 台 → 返场/回收转向（按任务）${usage.boostback} 台 → 再入 ${usage.entry} 台 → 着陆 ${usage.landingLow} 台或 ${usage.landingHigh} → ${usage.landingLow} 台`,
            `Liftoff ${usage.ascent} → flip ${usage.flip} → boostback (mission-dependent) ${usage.boostback} → entry ${usage.entry} → landing ${usage.landingLow} or ${usage.landingHigh} to ${usage.landingLow}`]
    const rcsType: BilingualText = isShip ? ['热气推力器', 'Hot-gas thrusters']
      : isSuperHeavy ? ['气枕气体推力器', 'Ullage-gas thrusters']
        : isFalcon ? ['氮气冷气推力器', 'Cold nitrogen thrusters'] : ['冷气推力器', 'Cold-gas thrusters']
    const tab = el('button', 'ui-vehicle-spec-modal__tab', titleCopy)
    tab.type = 'button'
    tab.id = `${dialog.element.id}-tab-${vehicle}`
    tab.setAttribute('role', 'tab')
    const panel = el('div', 'ui-vehicle-spec-modal__panel')
    panel.id = `${dialog.element.id}-panel-${vehicle}`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    tab.setAttribute('aria-controls', panel.id)

    panel.append(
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
        [LEGS, landingLegs.count
          ? [`${landingLegs.count} 条可展开 · 模型展开跨度 ${meters(landingLegs.span)}`, `${landingLegs.count} deployable · ${meters(landingLegs.span)} span in the model`]
          : ['无着陆腿，采用捕获机构', 'None; uses catch hardware']],
        [['姿态控制（RCS）', 'Reaction Control (RCS)'],
          [`${rcsType[0]} · 单组 ${kilonewtons(rcs.thrustPerCluster)}，储量 ${rcs.propellantMass} kg`,
            `${rcsType[1]} · ${kilonewtons(rcs.thrustPerCluster)} per cluster, ${rcs.propellantMass} kg modeled supply`]],
        [isShip ? ['全栈发射 / 捕获工位', 'Stack Launch / Catch Site'] : ['发射工位', 'Launch Site'],
          [`${site.nameCopy[0]} · ${coords(site)}`, `${site.nameCopy[1]} · ${coords(site)}`]],
      ]),
    )

    const timeline = el('section', 'ui-vehicle-spec-modal__timeline')
    const note = el('p')
    note.append(el('span', undefined, [
      '模拟进度条与任务时钟由物理仿真实时解算，非官方参考时序。',
      'The physics simulation computes the progress bar and mission clock in real time, independently of the official reference timeline.',
    ]), ' ', evidenceTag('sim'))
    timeline.append(el('h3', undefined, GROUPS[3]), note)
    if (vehicle === 'zhuque3') {
      timeline.append(el('p', undefined, ['ZQ-3 Y2 · 鸿鹄03星', 'ZQ-3 Y2 · Honghu-03']))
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
        timeline.append(track)
      }
    } else {
      timeline.append(el('p', undefined, sheet.simulationSequence), el('p', undefined, [
        '完整官方任务时序待补充，欢迎社区提供一手公开资料协助完善。',
        'Full official mission timeline pending — community contributions with primary public sources are welcome.',
      ]))
    }
    panel.append(timeline)

    const sources = el('section')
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
    panel.append(sources)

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
    selectTab(tabs.findIndex(tab => tab.vehicle === vehicle))
    dialog.open(trigger)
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

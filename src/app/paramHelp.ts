export interface ParameterHelp {
  title: string
  summary: string
  effectUp: string
  effectDown: string
  nominal: string
}

export const PARAM_HELP = {
  recoveryMode: {
    title: '回收方式',
    summary: '决定箭体飞向的回收点和末段制导流程。切换剖面会装载该任务的配置。',
    effectUp: 'ASDS 沿下程飞向海上驳船，省去大幅返场所需的燃烧，布放应随弹道调整。',
    effectDown: 'RTLS 通过返场燃烧飞回 LZ-1。软着陆判据同时检查落点、速度与倾角。',
    nominal: '猎鹰默认 RTLS；超重与星舰均在 Starbase 由塔臂捕获。',
  },
  landingEngineCount: {
    title: '着陆发动机台数',
    summary: '设置猎鹰一级着陆点火使用的发动机组合。三台模式在末段降为中心单台。',
    effectUp: '三台起烧可缩短刹车窗口；切换时机和最小总推力会影响末段控制余量。',
    effectDown: '全程单台的最小推力更低，通常需要从更高处开始减速。',
    nominal: '猎鹰默认中心单台。',
  },
  launchAzimuth: {
    title: '发射方位角',
    summary: '从正北顺时针量取的初始飞行方向。程序转弯把箭体引向这个航向。',
    effectUp: '数值增加会顺时针旋转上升弹道，改变预计分离位置与下程落区。',
    effectDown: '数值减小会逆时针旋转上升弹道，改变返场横向修正量。',
    nominal: '猎鹰 90°（东）；超重 97°（东偏南）。',
  },
  payloadMass: {
    title: '载荷质量',
    summary: '上升时由一级搭载、分离后随上面级移除的质量。',
    effectUp: '上升段推重比减小，同样的推进剂消耗换来的速度更低，可能压缩回收余量。',
    effectDown: '上升段更轻，同等推力下加速更快，分离时刻与下程位置也可能变化。',
    nominal: '按当前任务的载具标称配置填入，恢复默认可重新装载。',
  },
  dryMass: {
    title: '干质量',
    summary: '回收箭体本身的质量，扣除主推进剂。用于计算运动、推重比和姿态惯量。',
    effectUp: '同等推力下减速能力下降，制动可能提早，着陆推进剂消耗可能增加。',
    effectDown: '同等推力下加速度更大；最小节流下的推重比也会上升。',
    nominal: '猎鹰一级 25.6 t；超重 250 t；星舰 120 t。',
  },
  initialPropellantMass: {
    title: '着陆推进剂',
    summary: '星舰在再入起算点携带的着陆推进剂，运行后随发动机工作消耗。',
    effectUp: '为翻转、刹车和末段修偏预留更多余量，同时增大初始质量并改变质心。',
    effectDown: '再入质量降低；末段点火或悬停可能因余量不足而中断。',
    nominal: '再入任务默认 20 t，范围为 0～20 t。',
  },
  entryAltitude: {
    title: 'EI 高度',
    summary: '星舰接入再入仿真时的初始海拔。它与速度、航迹角一起定义再入起点。',
    effectUp: '从更稀薄的大气开始，通常需要经过更长的路径才进入显著减速段。',
    effectDown: '更早承受气动减速与加热，可能缩短制导建立姿态的窗口。',
    nominal: '预置再入高度为 120 km。',
  },
  entrySpeed: {
    title: 'EI 惯性速度',
    summary: '再入起算点相对地心惯性坐标系的速度大小。相对大气速度另计地球自转与风。',
    effectUp: '初始动能增加，通常增加热负担和减速距离。',
    effectDown: '初始动能减少，减速距离可能缩短，交接点可能落在目标上游。',
    nominal: '预置惯性速度为 7,800 m/s。',
  },
  entryFlightPathAngle: {
    title: 'EI 航迹角',
    summary: '初始速度向量与当地水平面的夹角。负值代表下降。',
    effectUp: '朝零度增大时再入更浅，一般延长航程；角度过浅可能离开稠密大气层。',
    effectDown: '越负代表下降越陡，通常缩短航程并增大峰值载荷。',
    nominal: '预置航迹角为 −1°，EI 离线解算可重新匹配交接点。',
  },
  entryHeading: {
    title: 'EI 航向',
    summary: '初始速度水平投影的方位角，从正北顺时针计量。',
    effectUp: '航迹初始方向顺时针旋转，改变交接点相对 Starbase 的横向偏差。',
    effectDown: '航迹初始方向逆时针旋转，改变再入中段的侧向机动需求。',
    nominal: '预置航向为 90°（向东）。',
  },
  atmosphereDensityScale: {
    title: '大气密度偏差',
    summary: '统一缩放大气模型的密度与压强，用于检查再入制导对环境变化的敏感性。',
    effectUp: '大气更密，动压和阻力通常更大，同一速度下气动减速与加热更强。',
    effectDown: '大气更稀，减速通常推迟，交接点可能偏到下游。',
    nominal: '默认 0% 偏差（倍率 1.00），可调范围 −10%～+10%。',
  },
  throttleMin: {
    title: '节流下限',
    summary: '点火后单台发动机保持运转所允许的最低节流比例。',
    effectUp: '最小可用推力抬高，近地低速时更容易出现制导请求低于发动机能力的情况。',
    effectDown: '允许更柔和的末段制动；着陆效果仍取决于点火时机和可用推力。',
    nominal: '各任务默认 40%。',
  },
  thrustScale: {
    title: '推力偏差系数',
    summary: '对发动机标称推力施加的无量纲倍率，用来对比发动机性能偏差。',
    effectUp: '相同节流下推力更大，改变上升分离条件以及着陆制动裕量。',
    effectDown: '相同节流下推力更小，可能需要更长的制动时间并接近满推力限制。',
    nominal: '默认 1.00；例如 0.95 表示低于标称 5%。',
  },
  windSpeed: {
    title: '地面风速',
    summary: '风廓线在地面使用的风速基准。开启风场后随高度变化，并作用于相对气流。',
    effectUp: '侧向漂移与姿态扰动通常增大，末段可能消耗更多修偏余量。',
    effectDown: '风致偏移减弱，接近无风任务的基准弹道。',
    nominal: '默认 0 m/s；风场开启时才生效。',
  },
  windEnabled: {
    title: '启用风场扰动',
    summary: '切换物理真风与制导测风的风廓线，用于比较有风和无风回收。',
    effectUp: '打开后，由地面基准风速生成随高度变化的风扰。',
    effectDown: '关闭后，实际风速及制导装订风速均按零处理。',
    nominal: '标称任务默认关闭。',
  },
  windEstimateScale: {
    title: '制导测风倍率',
    summary: '制导预测采用的风速与物理真风之比，用于模拟发射前测风装订误差。',
    effectUp: '超过 1 时制导高估真风，横向修正可能过度。',
    effectDown: '低于 1 时制导低估真风，降到 0 时制导按无风预测，箭体仍承受真风。',
    nominal: '默认 1.00，制导风廓线与真值一致。',
  },
  j2Enabled: {
    title: '启用 J2 摄动',
    summary: '在重力模型加入地球赤道隆起产生的二阶带谐项。',
    effectUp: '打开后，重力方向和大小随纬度修正，误差会沿长弹道累积。',
    effectDown: '关闭后，采用中心重力模型，便于对照标称弹道。',
    nominal: '标称任务默认关闭。',
  },
  catchSwitchSpeed: {
    title: '捕获低档切换速度',
    summary: '塔臂捕获的着陆点火从多台高档降至少台低档的速度阈值。',
    effectUp: '减速过程中更早进入低档，留给低档平滑制导的时间增加，高推力刹车时间减少。',
    effectDown: '保留高档更久，若切换过晚，可能压缩精细横移和捕获的时间。',
    nominal: '默认 60 m/s；超重 13 → 3 台，星舰 3 → 1 台。',
  },
  catchDivertOffset: {
    title: '偏置横移距离',
    summary: '捕获前先瞄准背离塔面的临时目标，末段再横移至夹臂之间。',
    effectUp: '早期轨迹离塔更远，末段需要完成更长的横移。',
    effectDown: '接近塔面的路径更短；设为 0 m 会关闭该横移程序。',
    nominal: '塔臂任务默认 25 m。',
  },
  pitchKickAngle: {
    title: 'Pitch Kick 偏置',
    summary: '起飞初期主动偏离竖直的姿态指令，决定引力转弯开始前的速度方向。',
    effectUp: '水平速度更快积累，上升弹道更平，分离高度可能下降。',
    effectDown: '箭体更接近竖直，可能达不到引力转弯触发角而等到超时。',
    nominal: '猎鹰 10°；超重 18°。',
  },
  gravityTurnTrigger: {
    title: '引力转弯触发角',
    summary: '对地速度向量偏离当地竖直的阈值；达到后从程序转弯转入引力转弯。',
    effectUp: '延长程序转弯；阈值超过当前偏置能达到的角度时，需等状态机超时。',
    effectDown: '更早交给引力转弯，改变分离时的高度和速度方向。',
    nominal: '猎鹰和超重均为 10°。',
  },
  attitudeKp: {
    title: '姿态比例增益 Kp',
    summary: '姿态控制器对角度误差的默认增益。有专用调度值的飞行阶段继续使用阶段值。',
    effectUp: '同样的误差会请求更大的纠偏力矩，可能更快收敛，也更易超调或饱和。',
    effectDown: '修正更柔和，可能导致跟踪滞后或抗扰能力下降。',
    nominal: '默认增益为 3.0。',
  },
  attitudeKd: {
    title: '姿态微分增益 Kd',
    summary: '姿态控制器根据角速度产生阻尼的默认增益。各阶段另有调度值时优先使用。',
    effectUp: '更强地抑制角速度和振荡，过大时会拖慢转向。',
    effectDown: '减小阻尼，箭体转向更自由，姿态超调和振荡的风险增加。',
    nominal: '默认增益为 4.0。',
  },
  solveDroneShipSite: {
    title: '驳船位置解算',
    summary: '按当前 ASDS 弹道迭代移动驳船，使预计落点尽量接近甲板。返回本轮最佳坐标与残差。',
    effectUp: '增加下程的参数会把最佳布放点推向海上更远处，横向位置也随方位和风扰变化。',
    effectDown: '下程缩短时，重新解算通常会把目标向发射场方向移近。',
    nominal: '默认参数带预置解；修改质量、推力或环境后可重新解算。',
  },
  solveEntryInterface: {
    title: 'EI 离线解算',
    summary: '按当前星舰配置搜索再入初态，使 Mach 3、约 30 km 的交接点地面投影靠近目标。',
    effectUp: '交接残差越大，后续闭环制导越需要修正横向偏差和下程距离。',
    effectDown: '残差越小，交接位置越接近目标，仍需完成后续减速和捕获。',
    nominal: '交接投影容差为 50 km；默认任务使用预计算的 EI。',
  },
} satisfies Record<string, ParameterHelp>

export type ParameterId = keyof typeof PARAM_HELP

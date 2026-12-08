import { bi, getLocale, type BilingualText } from '@/i18n'
import type { VehicleId } from '@/types'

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
  countdownDurationS: {
    title: '发射倒计时提前时间',
    summary: '可输入 HH:MM:SS、MM:SS 或纯秒数，最长 99:99:99。发射任务的点火建压仍在最后 3 秒内执行。',
    effectUp: '延长仿真启动前的等待，进入点火窗口前发动机保持关闭。',
    effectDown: '设为 0 可直接启动仿真。',
    nominal: '星舰再入任务默认 3 秒，其余火箭默认 5 秒。',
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

const PARAM_HELP_EN = {
  recoveryMode: {
    title: 'Recovery Mode',
    summary: 'Sets the recovery target and the terminal guidance sequence. Switching profiles loads the configuration for that mission.',
    effectUp: 'ASDS lands downrange on a drone ship and avoids a long boostback burn. Place the ship along the predicted trajectory.',
    effectDown: 'RTLS uses a boostback burn to return to LZ-1. A soft landing depends on position, speed, and tilt at touchdown.',
    nominal: 'Falcon 9 defaults to RTLS. Super Heavy and Starship use the catch tower at Starbase.',
  },
  countdownDurationS: {
    title: 'Launch Countdown',
    summary: 'Enter HH:MM:SS, MM:SS, or seconds, up to 99:99:99. Ignition and pressure buildup still occur within the final 3 seconds of a launch.',
    effectUp: 'Increases the wait before the simulation begins. The engines stay off until the ignition window.',
    effectDown: 'Enter 0 to start the simulation immediately.',
    nominal: 'The Starship entry mission defaults to 3 seconds. Other vehicles default to 5 seconds.',
  },
  landingEngineCount: {
    title: 'Landing Engine Count',
    summary: 'Selects the engines used for the Falcon 9 landing burn. Three-engine burns switch to the center engine for the final approach.',
    effectUp: 'Three engines can shorten the braking window. Switch timing and minimum total thrust affect terminal control margin.',
    effectDown: 'One engine has a lower thrust floor and typically needs to begin braking higher up.',
    nominal: 'Falcon 9 defaults to the center engine only.',
  },
  launchAzimuth: {
    title: 'Launch Azimuth',
    summary: 'The initial flight heading, measured clockwise from true north. The pitch kick steers the vehicle toward this heading.',
    effectUp: 'Rotates the ascent trajectory clockwise and changes the predicted separation location and downrange recovery area.',
    effectDown: 'Rotates the ascent trajectory counterclockwise and changes the crossrange correction needed to return.',
    nominal: 'Falcon 9 uses 90° (east). Super Heavy uses 97° (slightly south of east).',
  },
  payloadMass: {
    title: 'Payload Mass',
    summary: 'Mass carried by the booster during ascent and released with the upper stage at separation.',
    effectUp: 'Lowers ascent thrust-to-weight ratio and reduces the speed gained for the same propellant, which may tighten recovery margins.',
    effectDown: 'Increases acceleration at the same thrust and can change the time and downrange position at separation.',
    nominal: 'Starts at the nominal value for the mission. Restore Defaults reloads it.',
  },
  dryMass: {
    title: 'Dry Mass',
    summary: 'Mass of the recovered vehicle without main propellant. It determines motion, thrust-to-weight ratio, and rotational inertia.',
    effectUp: 'Reduces braking at the same thrust. The burn may start earlier and use more landing propellant.',
    effectDown: 'Increases acceleration at the same thrust and raises the thrust-to-weight ratio at minimum throttle.',
    nominal: 'Falcon 9 booster 25.6 t, Super Heavy 250 t, Starship 120 t.',
  },
  initialPropellantMass: {
    title: 'Landing Propellant',
    summary: 'Landing propellant carried by Starship at entry interface. Engine operation consumes it during the run.',
    effectUp: 'Leaves more margin for the flip, braking, and terminal corrections while increasing initial mass and shifting the center of mass.',
    effectDown: 'Lowers entry mass. The terminal burn or hover may end early if propellant runs out.',
    nominal: 'Entry missions default to 20 t, with a range of 0–20 t.',
  },
  entryAltitude: {
    title: 'EI Altitude',
    summary: 'Initial altitude above sea level at entry interface. Together with speed and flight path angle, it sets the entry starting point.',
    effectUp: 'Starts higher in thinner air and usually lengthens the path to significant deceleration.',
    effectDown: 'Starts aerodynamic braking and heating earlier and may shorten the time available to establish the entry attitude.',
    nominal: 'Preset entry altitude is 120 km.',
  },
  entrySpeed: {
    title: 'EI Inertial Speed',
    summary: 'Initial speed in the Earth-centered inertial frame. Air-relative speed also accounts for Earth rotation and wind.',
    effectUp: 'Raises initial kinetic energy and usually increases heat load and braking distance.',
    effectDown: 'Lowers kinetic energy and can shorten braking distance. Handoff may occur uprange of the target.',
    nominal: 'Preset inertial speed is 7,800 m/s.',
  },
  entryFlightPathAngle: {
    title: 'EI Flight Path Angle',
    summary: 'Angle between the initial velocity vector and the local horizontal. Negative values indicate descent.',
    effectUp: 'Moving toward zero makes entry shallower and usually extends range. A very shallow entry can exit the dense atmosphere.',
    effectDown: 'More negative angles make descent steeper, usually shortening the range and raising peak loads.',
    nominal: 'The preset is −1°. Recompute EI can realign the handoff point.',
  },
  entryHeading: {
    title: 'EI Heading',
    summary: 'Azimuth of the horizontal component of initial velocity, measured clockwise from true north.',
    effectUp: 'Rotates the initial track clockwise and changes its crossrange offset from Starbase at handoff.',
    effectDown: 'Rotates the initial track counterclockwise and changes the lateral maneuvering required during entry.',
    nominal: 'Preset heading is 90° (east).',
  },
  atmosphereDensityScale: {
    title: 'Atmospheric Density Offset',
    summary: 'Scales atmospheric density and pressure together to test how entry guidance responds to changing conditions.',
    effectUp: 'Denser air generally increases dynamic pressure, drag, deceleration, and heating at the same speed.',
    effectDown: 'Thinner air typically delays braking and can shift the handoff point downrange.',
    nominal: 'The default offset is 0% (scale 1.00). Range is −10% to +10%.',
  },
  throttleMin: {
    title: 'Minimum Throttle',
    summary: 'The lowest throttle setting allowed for each running engine.',
    effectUp: 'Raises minimum thrust, making it more likely that guidance requests less thrust than the engine can provide near the ground.',
    effectDown: 'Allows gentler terminal braking. The outcome also depends on ignition timing and available thrust.',
    nominal: 'All missions default to 40%.',
  },
  thrustScale: {
    title: 'Thrust Scale',
    summary: 'Dimensionless multiplier on nominal engine thrust for comparing variations in engine performance.',
    effectUp: 'Produces more thrust at the same throttle, changing separation conditions and landing burn margin.',
    effectDown: 'Produces less thrust at the same throttle and may require a longer burn near full throttle.',
    nominal: 'The default is 1.00. A value of 0.95 is 5% below nominal.',
  },
  windSpeed: {
    title: 'Surface Wind Speed',
    summary: 'Reference surface speed for the wind profile. When enabled, wind varies with altitude and changes the relative airflow.',
    effectUp: 'Usually increases lateral drift and attitude disturbances, using more of the margin for terminal corrections.',
    effectDown: 'Reduces wind drift and brings the trajectory closer to the no-wind baseline.',
    nominal: 'Defaults to 0 m/s and applies when wind is enabled.',
  },
  windEnabled: {
    title: 'Enable Wind Disturbance',
    summary: 'Toggles the physical wind and the wind profile used by guidance so you can compare wind and no-wind recoveries.',
    effectUp: 'Generates an altitude-dependent wind disturbance from the reference surface wind speed.',
    effectDown: 'Sets both the physical wind and the wind used by guidance to zero.',
    nominal: 'Disabled on nominal missions.',
  },
  windEstimateScale: {
    title: 'Guidance Wind Estimate Scale',
    summary: 'Ratio of the predicted wind speed to the actual wind, used to simulate prelaunch wind-estimate errors.',
    effectUp: 'Above 1, guidance overestimates the wind and may overcorrect crossrange.',
    effectDown: 'Below 1, guidance underestimates the wind. At 0, it predicts still air while the vehicle still experiences the actual wind.',
    nominal: 'At the default of 1.00, the guidance wind profile matches the physical wind.',
  },
  j2Enabled: {
    title: 'Enable J2 Perturbation',
    summary: 'Adds the second zonal gravity term caused by Earth’s equatorial bulge.',
    effectUp: 'Adjusts the direction and magnitude of gravity with latitude. The effect accumulates over long trajectories.',
    effectDown: 'Uses central gravity for comparison against the baseline trajectory.',
    nominal: 'Disabled on nominal missions.',
  },
  catchSwitchSpeed: {
    title: 'Catch Burn Step-down Speed',
    summary: 'Speed at which the catch landing burn steps down from its high engine count to its low engine count.',
    effectUp: 'Steps down earlier during braking, allowing more time for smooth low-thrust guidance and less time at high thrust.',
    effectDown: 'Keeps the higher engine count longer and can leave less time for precise lateral translation and capture.',
    nominal: 'Defaults to 60 m/s. Super Heavy steps down from 13 to 3 engines and Starship from 3 to 1.',
  },
  catchDivertOffset: {
    title: 'Catch Divert Offset',
    summary: 'Initially targets a point away from the tower, then diverts laterally between the arms on final approach.',
    effectUp: 'Keeps the early trajectory farther from the tower and requires a longer terminal divert.',
    effectDown: 'Shortens the approach toward the tower. Setting 0 m disables this divert.',
    nominal: 'Tower catch missions default to 25 m.',
  },
  pitchKickAngle: {
    title: 'Pitch Kick Offset',
    summary: 'Commands an early tilt away from vertical to set the velocity direction before the gravity turn.',
    effectUp: 'Builds horizontal speed faster and flattens ascent, which may lower the separation altitude.',
    effectDown: 'Keeps the vehicle closer to vertical. The gravity turn may begin at the timeout if its trigger angle is never reached.',
    nominal: 'Falcon 9 uses 10° and Super Heavy uses 18°.',
  },
  gravityTurnTrigger: {
    title: 'Gravity Turn Trigger Angle',
    summary: 'Angle from local vertical of the ground-relative velocity at which the pitch kick transitions to the gravity turn.',
    effectUp: 'Extends the pitch kick. If the trigger angle is unreachable, the transition waits for the timeout.',
    effectDown: 'Starts the gravity turn earlier and changes altitude and velocity direction at separation.',
    nominal: 'Falcon 9 and Super Heavy both use 10°.',
  },
  attitudeKp: {
    title: 'Attitude Proportional Gain Kp',
    summary: 'Default attitude control gain on angle error. Phases with specific scheduled gains keep their own values.',
    effectUp: 'Commands more corrective torque for the same error. It can converge faster with more overshoot or saturation.',
    effectDown: 'Softens corrections and can increase tracking lag or reduce disturbance rejection.',
    nominal: 'The default gain is 3.0.',
  },
  attitudeKd: {
    title: 'Attitude Derivative Gain Kd',
    summary: 'Default attitude damping gain on angular velocity. Phase-specific scheduled values take precedence.',
    effectUp: 'Damps angular rates and oscillation more strongly. Too much damping can slow turns.',
    effectDown: 'Reduces damping and frees the vehicle to turn, increasing the risk of overshoot and oscillation.',
    nominal: 'The default gain is 4.0.',
  },
  solveDroneShipSite: {
    title: 'Drone Ship Placement',
    summary: 'Moves the drone ship along the current ASDS trajectory to bring predicted touchdown close to the deck. Returns the best coordinates and residual.',
    effectUp: 'Changes that extend range push the best location farther offshore. Azimuth and wind also affect crossrange.',
    effectDown: 'When range decreases, recomputing usually moves the target closer to the launch site.',
    nominal: 'The default configuration includes a preset solution. Recompute after changing mass, thrust, or the environment.',
  },
  solveEntryInterface: {
    title: 'Offline EI Solver',
    summary: 'Searches Starship entry conditions for a Mach 3 handoff near 30 km whose ground projection is close to the target.',
    effectUp: 'A larger residual leaves more crossrange and downrange correction to the closed-loop guidance after handoff.',
    effectDown: 'A smaller residual brings handoff closer to the target. Braking and capture still follow.',
    nominal: 'The handoff projection tolerance is 50 km. The default mission uses a precomputed EI.',
  },
} satisfies Record<ParameterId, ParameterHelp>

type HelpOverrides = Partial<Record<ParameterId, Partial<Record<keyof ParameterHelp, BilingualText>>>>

const ZQ3_HELP: HelpOverrides = {
  recoveryMode: {
    summary: ['两个剖面均从酒泉 LC-96B 发射。切换剖面会切换回收目标与任务配置。',
      'Both profiles launch from Jiuquan LC-96B. Switching profiles changes the recovery target and mission configuration.'],
    effectUp: ['民勤下航程飞往甘肃民勤固定陆地场坪，跳过返场点火。',
      'Minqin downrange flies to a fixed land pad in Minqin, Gansu, and skips the boostback burn.'],
    effectDown: ['酒泉返场通过返场点火飞回酒泉固定陆地场坪。',
      'Jiuquan RTLS uses a boostback burn to return to a fixed land pad in Jiuquan.'],
    nominal: ['默认选择民勤下航程，两个目标均为 60 m × 60 m 方形场坪。',
      'Minqin downrange is the default. Both targets are 60 m × 60 m square pads.'],
  },
  landingEngineCount: {
    summary: ['设置天鹊-12A（TQ-12A）着陆点火编组。三机组合由中心机与两台对称的可摆动外圈机组成。',
      'Selects the TQ-12A landing burn group. The three-engine group uses the center engine and two opposing gimballed outer engines.'],
    nominal: ['两个剖面均默认三机起烧，末段切换至中心单台。',
      'Both profiles default to a three-engine landing burn and step down to the center engine on final approach.'],
  },
  launchAzimuth: { nominal: ['标称方位角为民勤 137°、酒泉 136.6°。', 'Nominal headings are 137° for Minqin and 136.6° for Jiuquan.'] },
  dryMass: { nominal: ['朱雀三号基型一级为 40 t。', 'The baseline Zhuque-3 booster has a dry mass of 40 t.'] },
  pitchKickAngle: { nominal: ['标称偏置为民勤 7.6°、酒泉 8.75°。', 'Nominal offsets are 7.6° for Minqin and 8.75° for Jiuquan.'] },
  gravityTurnTrigger: { nominal: ['两个剖面均为 10°。', 'Both profiles use 10°.'] },
}

const CZ10B_HELP: HelpOverrides = {
  recoveryMode: {
    summary: ['一级从海南商发 LC-2 起飞，下程飞往南海“领航者”号。四个挂钩锁住收紧的井字拦阻索，缓冲后稳定悬吊。',
      'The booster lifts off from Hainan LC-2 and flies downrange to Linghangzhe. Four hooks latch onto the cinched cables, then the booster settles into suspension.'],
    effectUp: ['入网时横向偏差越大，挂钩越难对准拦阻索。', 'A larger lateral offset makes it harder for the hooks to line up with the cables.'],
    effectDown: ['末段降低下降速度，减小挂钩接触钢索时的冲击。', 'Reduce descent speed on final approach to limit the impact on the hooks and cables.'],
    nominal: ['使用“领航者”号的南海预置位置，可按当前弹道重新解算。', 'Uses the preset Linghangzhe position in the South China Sea. You can recompute it for the current trajectory.'],
  },
  solveDroneShipSite: {
    title: ['“领航者”号位置解算', 'Linghangzhe Platform Placement'],
    summary: ['按当前弹道迭代布放平台，使一级到达捕获面时尽量对准井字框中心。',
      'Repositions the platform along the current trajectory to align the booster with the center of the cable opening at capture height.'],
    effectUp: ['下程增加时，最佳布放点通常离发射场更远。', 'More downrange travel generally moves the best platform position farther from the launch site.'],
    effectDown: ['下程缩短时，最佳布放点通常向发射场移近。', 'Less downrange travel generally moves the best platform position closer to the launch site.'],
    nominal: ['默认使用南海预置解。修改弹道参数或风场后可重算，得到最佳坐标与残差。',
      'The default uses a preset position in the South China Sea. Recompute after changing trajectory parameters or wind to get the best coordinates and residual.'],
  },
  landingEngineCount: {
    summary: ['选择末段回收点火编组。三机编组使用中心机与两台对称的可摆动外环机。',
      'Selects the recovery burn group. The three-engine group uses the center engine and two opposing gimballed outer engines.'],
    nominal: ['默认三机起烧，末段切换至中心单台。', 'The default recovery burn starts with three engines and steps down to the center engine on final approach.'],
  },
  catchSwitchSpeed: {
    summary: ['三机回收点火后，下降速度低于此阈值时可切至中心单台，并校核单机减速余量。',
      'Allows the three-engine recovery burn to step down to the center engine below this descent speed if there is sufficient braking margin.'],
    effectUp: ['允许在更高的下降速度切至单机。', 'Allows the switch to one engine at a higher descent speed.'],
    effectDown: ['将三机减速保持到更低的下降速度。', 'Keeps three engines available down to a lower descent speed.'],
    nominal: ['标称切换阈值为 45 m/s。', 'The nominal threshold is 45 m/s.'],
  },
  launchAzimuth: { nominal: ['标称发射方位角为 138°。', 'The nominal launch heading is 138°.'] },
  pitchKickAngle: { nominal: ['标称俯仰偏置为 4.5°。', 'The nominal pitch kick is 4.5°.'] },
  dryMass: { nominal: ['长征十号乙一级干重为 45 t。', 'The Long March 10B booster dry mass is 45 t.'] },
  throttleMin: { nominal: ['标称节流下限为 45%。', 'The nominal throttle floor is 45%.'] },
}

const NG_HELP: HelpOverrides = {
  recoveryMode: {
    summary: ['一级从 LC-36 起飞，分离后沿大西洋下程飞向 LPV1 Jacklyn。',
      'The booster launches from LC-36 and flies downrange over the Atlantic to LPV1 Jacklyn after separation.'],
    effectUp: ['三台 BE-4 对准船旁水面减速，随后以中心单机悬停并横移至甲板中心。',
      'Three BE-4 engines brake toward an off-barge aimpoint. The center engine then hovers and translates to the deck center.'],
    effectDown: ['对中后展开六条着陆腿，垂直缓降触地。',
      'Once aligned, the booster deploys six landing legs and descends vertically to touchdown.'],
    nominal: ['布放使用 Jacklyn 的标称仿真船位。', 'The reference mission uses the simulated nominal Jacklyn position.'],
  },
  countdownDurationS: {
    summary: ['可输入 HH:MM:SS、MM:SS 或纯秒数，最长 99:99:99。七台 BE-4 在起飞前点火建压。',
      'Accepts HH:MM:SS, MM:SS, or seconds, up to 99:99:99. The seven BE-4 engines build thrust before liftoff.'],
    nominal: ['标称点火时刻为 T−5.6 s。', 'Nominal ignition occurs at T−5.6 s.'],
  },
  launchAzimuth: { nominal: ['采用 LC-36 海上任务的预置方位角。', 'Uses the preset launch heading for the LC-36 recovery mission.'] },
  dryMass: { nominal: ['模型标称一级干重为 118 t。', 'The modeled booster dry mass is 118 t.'] },
  throttleMin: {
    effectUp: ['抬高最小推力，超过单台发动机的悬停油门后将无法维持零垂速。',
      'Raises minimum thrust. Above the single-engine hover throttle, the booster cannot hold zero vertical speed.'],
    nominal: ['BE-4 模型的节流下限为 40%。', 'The modeled BE-4 throttle floor is 40%.'],
  },
  solveDroneShipSite: {
    title: ['Jacklyn 船位解算', 'Jacklyn Ship Placement'],
    summary: ['根据当前弹道迭代布放 Jacklyn，使标称触地点接近甲板靶心。',
      'Repositions Jacklyn along the current trajectory to bring the nominal touchdown closer to the deck center.'],
    nominal: ['默认使用大西洋下程的预置解。修改弹道或风场后可重新解算。',
      'Uses a preset position downrange in the Atlantic. Recompute after changing the trajectory or wind.'],
  },
  catchSwitchSpeed: {
    title: ['单机切换速度', 'Single-Engine Switch Speed'],
    summary: ['船旁减速期间，制导检查下降速度和单机刹车余量，再切换到中心单机。',
      'During off-barge braking, guidance checks descent speed and single-engine braking margin before stepping down.'],
    effectUp: ['允许在较高下降速度切入单机悬停平移。', 'Allows single-engine hover and translation to start at a higher descent speed.'],
    effectDown: ['将三机减速保持到更低的下降速度。', 'Keeps three-engine braking active down to a lower descent speed.'],
    nominal: ['标称阈值为 55 m/s。', 'The nominal threshold is 55 m/s.'],
  },
}

export function parameterHelp(id: ParameterId, vehicle?: VehicleId): ParameterHelp {
  const defaults = (getLocale() === 'en' ? PARAM_HELP_EN : PARAM_HELP)[id]
  const overrides = vehicle === 'zhuque3' ? ZQ3_HELP[id] : vehicle === 'CZ10B' ? CZ10B_HELP[id]
    : vehicle === 'NEW_GLENN' ? NG_HELP[id] : undefined
  if (!overrides) return defaults
  const help: ParameterHelp = { ...defaults }
  for (const key of ['title', 'summary', 'effectUp', 'effectDown', 'nominal'] as const) {
    const text = overrides[key]
    if (text) help[key] = bi(...text)
  }
  return help
}

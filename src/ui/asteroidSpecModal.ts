import { HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid/ho3Constants'
import { TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import type { BilingualText } from '@/i18n'
import { createInfoModal } from './infoModal'
import { el } from './localizedDom'

const EVIDENCE = {
  official: ['官方公开', 'Official'], footage: ['实拍反演', 'Footage reconstruction'],
  paper: ['论文', 'Paper'], sim: ['仿真近似', 'Simulation approximation'],
} as const

type Row = readonly [label: BilingualText, value: BilingualText | string, evidence: keyof typeof EVIDENCE, source?: number]
const SOURCES = [
  ['https://www.cnsa.gov.cn/n6758823/n6758838/c10820602/content.html', ['国家航天局 · 首次采样通报（2026-12-05）', 'CNSA · First sampling report (2026-12-05)']],
  ['https://link.springer.com/article/10.1007/s11214-026-01268-9', ['Zhang 等 · 天问二号任务（2026）', 'Zhang et al. · Tianwen-2 mission (2026)']],
  ['https://github.com/exoplanet5/tianwen-2', ['exoplanet5 · 影像、形状与翻滚重建（MIT）', 'exoplanet5 · Imagery, shape and tumble reconstruction (MIT)']],
] as const

export function createAsteroidSpecModal() {
  const dialog = createInfoModal('ui-vehicle-spec-modal', ['天问二号技术档案', 'Tianwen-2 technical dossier'],
    ['天问二号与 2016 HO3 参数说明书', 'Tianwen-2 and 2016 HO3 specifications'])
  dialog.element.classList.add('tw2-spec-modal')
  const content = el('div', 'ui-vehicle-spec-modal__content')
  const probe = TIANWEN2_SPEC
  const body = HO3_PHYSICAL
  const groups: readonly (readonly [BilingualText, readonly Row[]])[] = [
    [['探测器构型与采样机构', 'Spacecraft & sampling hardware'], [
      [['任务目标', 'Mission targets'], ['2016 HO3 采样返回 · 311P 近距探测', '2016 HO3 sample return · 311P close-proximity exploration'], 'paper', 2],
      [['首次采样', 'First sampling'], ['2026-12-05 · 30 m 高度自主对准、垂降、接触与复飞', '2026-12-05 · Autonomous alignment at 30 m, descent, contact and departure'], 'official', 1],
      [['星体与太阳翼', 'Bus & arrays'], [`八边形星体 · 双圆形柔性太阳翼，展宽约 ${probe.solarArraySpanM} m`,
        `Octagonal bus · twin circular flexible arrays, approx. ${probe.solarArraySpanM} m span`], 'footage', 3],
      [['采样机构', 'Sampling mechanism'], [`四级剪叉采样臂 · 模型长 ${probe.boomLengthM} m，缓冲行程 ${probe.boomStrokeM * 100} cm`,
        `Four-stage scissor boom · ${probe.boomLengthM} m model length, ${probe.boomStrokeM * 100} cm buffer stroke`], 'sim'],
      [['姿轨控推进', 'Attitude & translation RCS'], `${probe.thrusters.length} × ${probe.thrusters[0]!.thrustN} N · 6-DOF · PWPF`, 'sim'],
      [['干质量 / 初始推进剂', 'Dry mass / initial propellant'], `${probe.dryMassKg} kg / ${probe.initialPropellantKg} kg`, 'sim'],
    ]],
    [['2016 HO3 · 非主轴翻滚', '2016 HO3 · Non-principal-axis tumble'], [
      [['重建外形', 'Reconstructed dimensions'], body.extentsM.map(n => n.toFixed(2)).join(' × ') + ' m', 'footage', 3],
      [['进动 / 自旋周期', 'Precession / spin period'], `${body.precessionPeriodMin.toFixed(2)} / ${body.spinPeriodMin.toFixed(2)} min`, 'footage', 3],
      [['章动角范围', 'Nutation range'], body.nutationRangeDeg.map(n => n.toFixed(1) + '°').join('–'), 'footage', 3],
      [['主惯量比', 'Principal inertia ratios'], body.inertiaRatios.join(' : '), 'footage', 3],
      [['模型密度 / 质量', 'Model density / mass'], `${body.densityKgM3} kg/m³ / ${body.massKg.toExponential(2)} kg`, 'sim'],
      [['重建采样点', 'Reconstructed sampling site'], `${HO3_SAMPLING_SITE.latitudeDeg}° N · ${Math.abs(HO3_SAMPLING_SITE.longitudeDeg)}° W`, 'footage', 3],
    ]],
  ]
  for (const [title, rows] of groups) {
    const section = el('section', 'ui-doc-card')
    const list = el('dl', 'ui-vehicle-spec-modal__rows')
    for (const [label, value, evidence, source] of rows) {
      const row = el('div', 'ui-vehicle-spec-modal__row')
      const detail = el('dd')
      const tag = el('span', 'ui-vehicle-spec-modal__tag')
      tag.dataset.evidence = evidence
      tag.append(el('span', undefined, EVIDENCE[evidence]))
      if (source) tag.append(el('sup', undefined, ` [${source}]`))
      detail.append(el('span', undefined, value), tag)
      row.append(el('dt', undefined, label), detail)
      list.append(row)
    }
    section.append(el('h3', undefined, title), list)
    content.append(section)
  }
  const references = el('section', 'ui-doc-card')
  const list = el('ol', 'tw2-spec-sources')
  for (const [url, label] of SOURCES) {
    const entry = el('li')
    const link = el('a', undefined, label)
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    entry.append(link)
    list.append(entry)
  }
  references.append(el('h3', undefined, ['参考资料', 'References']), list)
  content.append(references)
  dialog.body.append(content)
  return dialog
}

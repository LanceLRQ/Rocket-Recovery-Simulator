import { createInfoModal } from './infoModal'
import { el } from './localizedDom'
import './disclaimerModal.css'

const MODEL_NAMES = ['Claude Opus 5.0', 'Claude Opus 5.5', 'GPT 6.2 Astra', 'GPT 6.2 Sol', 'Gemini 4 Neon']

export function createDisclaimerModal() {
  const { body, ...dialog } = createInfoModal('ui-disclaimer-modal', ['声明', 'About'], ['声明内容', 'About This Site'])

  const disclaimer = el('section')
  const limits = el('p')
  limits.append(el('strong', undefined, [
    '请勿将仿真数据视为真实航天飞行环境、实际测控数据或真实火箭工况。',
    'Do not treat the simulation as a representation of real spaceflight environments, actual tracking and telemetry data, or real rocket operating conditions.',
  ]))
  disclaimer.append(
    el('h3', undefined, ['AI 生成与仿真免责声明', 'AI Generation and Simulation Disclaimer']),
    el('p', undefined, [
      '本模拟项目全程由 AI 生成与构建。物理参数、气动模型、飞行时序、制导控制与地理场景均为基于公开资料构建的工程仿真数据。',
      'This simulator was generated and built entirely by AI. Its physics parameters, aerodynamic models, flight timelines, guidance and control, and geographic scenes are engineering simulation data derived from public sources.',
    ]),
    limits,
    el('p', undefined, [
      '本项目仅供航天科普、算法可视化与技术研究交流使用。',
      'This project is intended solely for spaceflight education, algorithm visualization, and technical research and discussion.',
    ]),
  )

  const trademarks = el('section')
  trademarks.append(
    el('h3', undefined, ['外观样式、涂装与商标权属声明', 'Trademarks, Liveries & Intellectual Property Notice']),
    el('p', undefined, [
      '本项目中涉及的所有火箭外观样式、箭体涂装设计、着陆场坪标识、型号名称及企业徽标（包括但不限于 SpaceX、Falcon 9、Super Heavy、Starship、蓝箭航天 / LANDSPACE、朱雀三号 / ZQ-3 等）均归各自原公司及相关权利人所有。本项目为非商业性的航天科普与仿真技术演示作品，与上述机构不存在任何官方隶属、授权或背书关系；如权利方认为存在不当之处，请联系及时移除或调整。',
      'All rocket exterior designs, liveries, landing pad markings, vehicle names, and corporate logos depicted in this simulator (including but not limited to SpaceX, Falcon 9, Super Heavy, Starship, LandSpace, and Zhuque-3 / ZQ-3) are the property of their respective owners. This is a non-commercial educational and technical simulation project with no official affiliation, endorsement, or sponsorship from any of the aforementioned organizations.',
    ]),
  )

  const models = el('section')
  const modelList = el('ul', 'ui-disclaimer-modal__models')
  for (const name of MODEL_NAMES) modelList.append(el('li', undefined, [name, name]))
  models.append(el('h3', undefined, ['参与制作的 AI 模型', 'AI Models Used']), modelList)

  const references = el('section')
  const sources = el('ul', 'ui-disclaimer-modal__sources')
  for (const source of [
    ['SpaceX Falcon 9、Super Heavy 与 Starship 的公开任务播报、用户指南与公开遥测资料。',
      'Public mission broadcasts, user guides, and telemetry for SpaceX Falcon 9, Super Heavy, and Starship.'],
    ['蓝箭航天（LandSpace）朱雀三号（ZQ-3）公开技术资料，以及酒泉东风商业航天创新试验区发射和甘肃民勤回收的公开报道。',
      'Public technical materials on LandSpace Zhuque-3 (ZQ-3) and public reporting on launches from the Jiuquan Dongfeng Commercial Space Innovation Test Zone and recovery in Minqin, Gansu.'],
    ['NASA Visible Earth／Blue Marble Next Generation 全球地表影像。',
      'Global surface imagery from NASA Visible Earth / Blue Marble Next Generation.'],
    ['U.S. Standard Atmosphere 1976 标准大气模型及经典 ZEM/ZEV 最优末段制导文献。',
      'The U.S. Standard Atmosphere 1976 model and foundational literature on ZEM/ZEV optimal terminal guidance.'],
  ] as const) sources.append(el('li', undefined, source))
  references.append(el('h3', undefined, ['参考资料与公开来源', 'References and Public Sources']), sources)

  body.append(disclaimer, trademarks, models, references)

  return {
    ...dialog,
    createTrigger(className: string) { return dialog.createTrigger(['声明', 'About'], className) },
  }
}

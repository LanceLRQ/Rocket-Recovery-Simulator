import { bi, type BilingualText } from '@/i18n'
import { CAMERA_BUTTONS } from './cameraBar'
import { bindLocale, createLanguageToggle, el } from './localizedDom'
import './helpModal.css'

let nextHelpId = 0

export function createHelpModal() {
  const element = document.createElement('dialog')
  element.className = 'ui-help-modal'
  element.id = `ui-help-${++nextHelpId}`
  element.setAttribute('role', 'dialog')
  element.setAttribute('aria-modal', 'true')
  element.setAttribute('aria-labelledby', `${element.id}-title`)
  element.setAttribute('closedby', 'any')
  const header = el('header', 'ui-help-modal__header')
  const title = el('h2', undefined, ['操作指南', 'Guide'])
  title.id = `${element.id}-title`
  title.tabIndex = -1
  title.autofocus = true
  const closeButton = el('button', 'ui-button', ['关闭', 'Close'])
  closeButton.type = 'button'
  const actions = el('div', 'ui-dialog-actions')
  actions.append(closeButton, createLanguageToggle())
  header.append(title, actions)
  const body = el('div', 'ui-help-modal__body')
  body.tabIndex = 0
  body.setAttribute('role', 'region')
  bindLocale(body, ['指南内容', 'Guide Contents'], 'aria-label')
  element.append(header, body)

  function refreshLocale(): void {
    const scrollTop = body.scrollTop
    body.innerHTML = `
      <section>
        <h3>${bi('快速上手', 'Getting Started')}</h3>
        <ol>
          <li><strong>${bi('选载具和任务。', 'Pick a vehicle and mission.')}</strong> ${bi('在大厅选择猎鹰 9、超重助推器或星舰飞船，再选择适用的回收剖面。', 'Choose Falcon 9, Super Heavy, or Starship in the lobby, then select a recovery profile.')}</li>
          <li><strong>${bi('调整参数。', 'Adjust the parameters.')}</strong> ${bi('点参数旁的 <kbd>?</kbd> 查看它的作用、调整方向和标称值。', 'Use <kbd>?</kbd> next to a parameter to learn what it does, how changes affect the run, and its nominal value.')}</li>
          <li><strong>${bi('预解算目标。', 'Compute the target.')}</strong> ${bi('猎鹰 9 的 ASDS 任务可点「按弹道解算位置」布置海上驳船。星舰可点「重新解算 EI」对准再入界面。', 'For Falcon 9 ASDS, select Compute Drone Ship Position. For Starship, select Recompute EI to align entry conditions.')}</li>
          <li><strong>${bi('启动模拟。', 'Launch the simulation.')}</strong> ${bi('猎鹰 9 和超重助推器倒计时点火发射，星舰倒计时后从 EI 接入再入。', 'Falcon 9 and Super Heavy lift off after the countdown. Starship begins at entry interface.')}</li>
          <li><strong>${bi('观演和分析。', 'Watch and analyze.')}</strong> ${bi('切机位观看飞行，在工程抽屉查看实时遥测、制导决策和图表。', 'Switch cameras to follow the flight. Open the engineering drawer for live telemetry, guidance decisions, and charts.')}</li>
          <li><strong>${bi('微调重飞。', 'Tune and rerun.')}</strong> ${bi('用顶栏「返回大厅」调整任务参数，再启动一轮模拟。', 'Use Lobby in the top bar to adjust the mission parameters and launch another run.')}</li>
        </ol>
      </section>
      <section>
        <h3>${bi('快捷键速查', 'Keyboard Shortcuts')}</h3>
        <h4>${bi('飞行控制', 'Flight Controls')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>Space</kbd></dt><dd>${bi('启动倒计时或播放 / 暂停。倒计时中按下可取消。', 'Start or cancel the countdown, or resume or pause the flight.')}</dd>
          <dt><kbd>→</kbd></dt><dd>${bi('暂停时单步推进', 'Step forward while paused')}</dd>
          <dt><kbd>R</kbd></dt><dd>${bi('重置本次飞行', 'Reset the current flight')}</dd>
        </dl>
        <h4>${bi('机位切换', 'Cameras')}</h4>
        <p class="ui-help-modal__camera-keys">
          ${CAMERA_BUTTONS.map(({ label, hint }) => `<span><kbd>${hint}</kbd> ${bi(...label)}</span>`).join('')}
        </p>
        <h4>${bi('HUD 显隐与纯净录屏', 'HUD Visibility & Clean View')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>H</kbd></dt><dd>${bi('进入纯净画面，再按恢复先前布局。顶栏单独关掉时可用 H 找回。', 'Enter Clean View. Press again to restore the previous layout. H also brings back the top bar if it was hidden separately.')}</dd>
          <dt><kbd>G</kbd> / <kbd>B</kbd></dt><dd>${bi('左侧制导浮层 / 底部控制', 'Guidance overlay / Flight controls')}</dd>
          <dt><kbd>S</kbd> / <kbd>E</kbd></dt><dd>${bi('底部转播带 / 右侧工程抽屉', 'Flight instruments / Engineering drawer')}</dd>
          <dt><kbd>T</kbd></dt><dd>${bi('顶栏显隐。网格与扫描线可在 HUD 菜单切换。', 'Toggle the top bar. Use the HUD menu to toggle the grid and scanlines.')}</dd>
        </dl>
        <h4>${bi('帮助', 'Help')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>?</kbd> / <kbd>F1</kbd></dt><dd>${bi('打开或关闭指南。问号可用 Shift + / 输入。', 'Open or close the guide. Use Shift + / to type the question mark.')}</dd>
          <dt><kbd>Esc</kbd></dt><dd>${bi('关闭指南', 'Close the guide')}</dd>
        </dl>
      </section>
      <section>
        <h3>${bi('鼠标与镜头', 'Mouse & Camera Controls')}</h3>
        <dl class="ui-help-modal__details">
          <dt>${bi('大厅', 'Lobby')} <code>SHOWCASE</code></dt><dd>${bi('左键或右键拖拽绕展台，双击复位朝向。大厅取景距离固定。', 'Drag with either mouse button to orbit the display. Double-click to reset the angle. The camera distance is fixed.')}</dd>
          <dt>${bi('跟随', 'Chase')} <code>CHASE</code></dt><dd>${bi('左键或右键拖拽绕箭体，滚轮拉近或拉远。双击复位角度和距离。', 'Drag with either mouse button to orbit the vehicle. Scroll to change distance. Double-click to reset the angle and distance.')}</dd>
          <dt>${bi('箭载', 'Onboard')} <code>ONBOARD</code></dt><dd>${bi('左键或右键拖拽转头，滚轮调整视野。双击复位朝向和视野。', 'Drag with either mouse button to look around. Scroll to adjust the field of view. Double-click to reset both.')}</dd>
          <dt>${bi('地面', 'Pad')} <code>PAD</code></dt><dd>${bi('固定机位自动追踪，滚轮调整视野，双击恢复默认视野。', 'A fixed camera tracks the vehicle automatically. Scroll to adjust the field of view or double-click to reset it.')}</dd>
          <dt>${bi('环绕', 'Orbit')} <code>ORBIT</code></dt><dd>${bi('左键拖拽绕目标旋转，滚轮改变环绕半径，双击复位机位。', 'Drag with the left mouse button to orbit the target. Scroll to change the radius or double-click to reset the camera.')}</dd>
          <dt>${bi('分屏', 'Split')} <code>SPLIT</code></dt><dd>${bi('左侧跟随，右侧地面。拖拽、滚轮和双击作用于跟随镜头。', 'Chase on the left and Pad on the right. Dragging, scrolling, and double-clicking control the Chase camera.')}</dd>
          <dt>${bi('塔顶', 'Tower')} <code>TOWER</code></dt><dd>${bi('固定塔顶机位，滚轮调整视野，双击恢复默认视野。无塔场景使用地面机位。', 'A fixed camera at the top of the tower. Scroll to adjust the field of view or double-click to reset it. Sites without a tower use the Pad camera.')}</dd>
          <dt>${bi('再入', 'Entry')} <code>ENTRY</code></dt><dd>${bi('左键或右键拖拽围绕飞船，滚轮调整跟随距离，双击复位再入取景。', 'Drag with either mouse button to orbit Starship. Scroll to adjust the follow distance. Double-click to reset the entry view.')}</dd>
        </dl>
      </section>
      <section>
        <h3>${bi('进阶功能', 'Advanced Features')}</h3>
        <h4>${bi('倍速与时间线闹钟', 'Playback Speed & Timeline Alarms')}</h4>
        <p>${bi('底部可选 0.25×、0.5×、0.75×、1×、2×、4×、8×、16×。在「时间线与打靶」管理预设或自定义闹钟。以高于 1× 的速度接近已启用的节点时，会自动降回 1×。', 'Choose 0.25×, 0.5×, 0.75×, 1×, 2×, 4×, 8×, or 16× in the flight controls. Manage preset and custom alarms in Timeline & MC. Playback automatically returns to 1× when approaching an active alarm.')}</p>
        <h4>${bi('工程观测抽屉', 'Engineering Drawer')}</h4>
        <dl class="ui-help-modal__details">
          <dt>${bi('动力与燃料', 'Propulsion')}</dt><dd>${bi('各发动机点火、总推力及推进剂和 RCS 余量。', 'Individual engine firing, total thrust, remaining propellant, and RCS reserves.')}</dd>
          <dt>${bi('遥测与算法', 'Telemetry')}</dt><dd>${bi('飞行遥测、姿态、算法读数和决策日志。可按 <kbd>L</kbd> 展开决策日志。', 'Flight telemetry, attitude, guidance readouts, and decisions. Press <kbd>L</kbd> to expand the decision log.')}</dd>
          <dt>${bi('飞行图表', 'Charts')}</dt><dd>${bi('高度剖面、速度–高度、节流、动压等曲线与飞行导出。', 'Altitude, speed versus altitude, throttle, dynamic pressure, and other plots, plus flight data exports.')}</dd>
          <dt>${bi('时间线与打靶', 'Timeline & MC')}</dt><dd>${bi('闹钟、画面设置和蒙特卡洛批次分析。', 'Alarms, view settings, and Monte Carlo batch analysis.')}</dd>
        </dl>
        <p>${bi('运行时任务参数只读，可点顶栏「参数摘要」回看。', 'Use Parameters in the top bar to review the read-only configuration for the current run.')}</p>
        <h4>${bi('蒙特卡洛打靶与数据导出', 'Monte Carlo & Data Export')}</h4>
        <p>${bi('从大厅「蒙特卡洛打靶」或顶栏「打靶」进入。选择样本数、随机种子和扰动幅度后点「开始打靶」。结合落点散点、成功率和误差统计比较结果，也可选中单发后点「载入该发复现」。', 'Open Monte Carlo from the lobby or top bar. Choose a sample count, random seed, and disturbance levels, then select Run Batch. Compare the landing scatter, success rate, and error statistics. Select a run and choose Replay Selected Run to reproduce it.')}</p>
        <p>${bi('打靶结果可导出 CSV 或 JSON。单次飞行通过顶栏「导出」保存全量 JSON、采样 CSV 或决策 CSV。', 'Export batch results as CSV or JSON. The top bar provides full JSON, sampled telemetry CSV, and decision log CSV for individual flights.')}</p>
      </section>`
    body.scrollTop = scrollTop
  }
  refreshLocale()

  const native = typeof element.showModal === 'function'
  let previousFocus: HTMLElement | null = null

  function open(trigger?: HTMLButtonElement): void {
    if (element.open) return
    trigger?.focus({ preventScroll: true })
    if (native) element.showModal()
    else {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      element.open = true
      title.focus({ preventScroll: true })
    }
    body.scrollTop = 0
  }

  function close(): void {
    if (!element.open) return
    if (native) element.close()
    else {
      element.open = false
      previousFocus?.focus({ preventScroll: true })
      previousFocus = null
    }
  }

  closeButton.addEventListener('click', close)
  if (!Reflect.has(element, 'closedBy')) {
    let pressedOutside = false
    function outside(event: PointerEvent): boolean {
      if (event.target !== element) return false
      const { left, right, top, bottom } = element.getBoundingClientRect()
      return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
    }
    element.addEventListener('pointerdown', event => { pressedOutside = outside(event) })
    element.addEventListener('pointerup', event => {
      if (pressedOutside && outside(event)) close()
      pressedOutside = false
    })
  }

  function createTrigger(label: '?' | BilingualText, className: string): HTMLButtonElement {
    const trigger = el('button', className, label)
    trigger.type = 'button'
    if (label === '?') bindLocale(trigger, ['操作指南', 'Guide'], 'aria-label')
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-controls', element.id)
    trigger.setAttribute('aria-keyshortcuts', 'Shift+/ F1')
    trigger.addEventListener('click', () => open(trigger))
    return trigger
  }

  return { element, open, close, createTrigger, refreshLocale }
}

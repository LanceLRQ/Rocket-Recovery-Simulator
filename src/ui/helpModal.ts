import {
  ariaChord, formatChord, KEYBOARD_ACTION_IDS, KEYBOARD_ACTIONS, SHORTCUT_GROUPS, UNBOUND,
  XBOX_ACTION_IDS, XBOX_ACTIONS, XBOX_BUTTON_IDS, XBOX_BUTTONS,
  type KeybindingStore, type KeyboardAction, type XboxButton,
} from '@/app/keybindings'
import { bi, CONFIGURE_MISSION_LABEL, type BilingualText } from '@/i18n'
import { TIME_SCALES } from './controlBar'
import { REWIND_PRESETS } from './controlHud'
import { createHudOverviewDiagram, createKeyboardLayoutDiagram, createXboxControllerDiagram } from './docDiagrams'
import { Activity, CircleHelp, createIcon, Crosshair, Play, Rocket, RotateCcw, SlidersHorizontal } from './icons'
import { createInfoModal } from './infoModal'
import { bindLocale, el, setText } from './localizedDom'
import { attachTooltip } from './tooltip'

export type HelpTabId = 'overview' | 'keyboard' | 'xbox' | 'mouse' | 'advanced'

export function createHelpModal(bindings: KeybindingStore) {
  const { body, ...dialog } = createInfoModal('ui-help-modal', ['操作指南', 'Guide'], ['指南内容', 'Guide Contents'], stopRecording)
  const listeners = new AbortController()
  const { signal } = listeners
  let recording: KeyboardAction | undefined

  const introduction = el('section', 'ui-doc-card ui-help-modal__getting-started')
  const steps = el('ol', 'ui-help-modal__steps')
  steps.setAttribute('role', 'list')
  const gettingStarted = [
    [Rocket, ['选载具和任务。', 'Pick a vehicle and mission.'],
      [`在首页选择天体、载具和任务剖面，再启动模拟或打开「${CONFIGURE_MISSION_LABEL[0]}」调整参数。`,
        `Pick a domain, vehicle, and mission profile in the lobby. Launch the simulation or select ${CONFIGURE_MISSION_LABEL[1]} to adjust parameters.`]],
    [SlidersHorizontal, ['调整参数。', 'Adjust the parameters.'],
      ['点参数旁的「?」查看它的作用、调整方向和标称值。',
        'Use the ? button next to a parameter to learn what it does, how changes affect the run, and its nominal value.']],
    [Crosshair, ['预解算目标。', 'Compute the target.'],
      ['猎鹰 9 的 ASDS 任务可点「按弹道解算位置」，新格伦可点「解算 Jacklyn 船位」，长征十号乙可点「解算平台位置」，星舰可点「重新解算 EI」。',
        'Use Compute Drone Ship Position for Falcon 9 ASDS, Compute Jacklyn Position for New Glenn, Compute Platform Position for Long March 10B, or Recompute EI for Starship.']],
    [Play, ['启动模拟。', 'Launch the simulation.'],
      ['进入模拟后，点「开始」启动倒计时。倒计时结束后，发射任务起飞，星舰从再入接口（EI）接入。',
        'In the simulation, select Start to begin the countdown. After it ends, launch missions lift off and Starship begins at entry interface (EI).']],
    [Activity, ['观演和分析。', 'Watch and analyze.'],
      ['在工程数据面板查看制导观测和飞行图表，在顶栏「工具」打开「决策日志」。网系结果显示挂钩相对井字框中心的偏差。',
        'Use the Engineering Panel for guidance diagnostics and flight charts, and open Decision Log from the Tools menu. Net-catch results show hook offsets from the center of the cable opening.']],
    [RotateCcw, ['微调重飞。', 'Tune and rerun.'],
      ['用顶栏「返回大厅」调整任务参数，再启动一轮模拟。',
        'Use Lobby in the top bar to adjust the mission parameters and launch another run.']],
  ] as const
  for (const [index, [symbol, title, copy]] of gettingStarted.entries()) {
    const step = el('li')
    const heading = el('div', 'ui-help-modal__step-heading')
    const badge = el('span', 'ui-help-modal__step-badge', String(index + 1))
    badge.setAttribute('aria-hidden', 'true')
    const icon = el('span', 'ui-help-modal__step-icon')
    icon.append(createIcon(symbol, { size: 16 }))
    attachTooltip(icon, title)
    heading.append(badge, icon, el('strong', undefined, title))
    step.append(heading, el('span', undefined, copy))
    steps.append(step)
  }
  introduction.append(el('h3', undefined, ['快速上手', 'Getting Started']), steps)
  const keyboard = el('section', 'ui-doc-card ui-help-modal__keyboard')
  const keyboardDiagram = createKeyboardLayoutDiagram()
  const keyboardCopy = el('div', 'ui-help-modal__keyboard-copy')
  const keyRows = new Map<KeyboardAction, { record: HTMLButtonElement; cap: HTMLElement; clear: HTMLButtonElement }>()
  const recordingStatus = el('div', 'ui-help-modal__recording-status')
  recordingStatus.setAttribute('role', 'status')
  const keyGroups = new Map(Object.entries(SHORTCUT_GROUPS).map(([tone, label]) => {
    const group = el('div', 'ui-help-modal__key-group')
    group.append(el('h4', undefined, label))
    for (const action of KEYBOARD_ACTION_IDS) {
      const [, actionTone, name] = KEYBOARD_ACTIONS[action]
      if (actionTone !== tone) continue
      const row = el('div', 'ui-help-modal__binding')
      const controls = el('div', 'ui-help-modal__binding-controls')
      const record = el('button', 'ui-button ui-help-modal__keycap')
      record.type = 'button'
      record.dataset.bindKey = action
      const cap = el('kbd')
      record.append(cap)
      record.addEventListener('click', () => {
        recording = recording === action ? undefined : action
        record.focus({ preventScroll: true })
        updateKeyboard()
      }, { signal })
      const clear = el('button', 'ui-button ui-help-modal__unbind', '×')
      clear.type = 'button'
      bindLocale(clear, [`解绑 ${name[0]}`, `Unbind ${name[1]}`], 'aria-label')
      clear.addEventListener('click', () => {
        record.focus({ preventScroll: true })
        recording = undefined
        if (bindings.current.keyboard[action] === null) updateKeyboard()
        else bindings.setKeyboard(action, null)
      }, { signal })
      keyRows.set(action, { record, cap, clear })
      controls.append(record, clear)
      row.append(el('span', undefined, name), controls)
      group.append(row)
    }
    return [tone, group] as const
  }))
  const keyboardNotes = el('dl', 'ui-help-modal__keys ui-help-modal__keyboard-notes')
  for (const [key, copy] of [
    ['Shift', ['按住使视角旋转与缩放速度翻倍。', 'Hold to double rotation and zoom speed.']],
    ['← / →', ['在大厅切换火箭。缩放兼容小键盘 + / -。', 'Select a rocket in the lobby. Zoom supports numpad + / -.']],
    ['Esc', ['取消录制，关闭指南、菜单或飞行控制，或从大厅整备返回选箭。', 'Cancel recording, close the guide, menu or Flight Controls, or exit lobby setup.']],
  ] as const) {
    const term = el('dt')
    term.append(el('kbd', undefined, key))
    keyboardNotes.append(term, el('dd', undefined, copy))
  }
  const leftColumn = el('div', 'ui-help-modal__key-column')
  leftColumn.append(keyGroups.get('hot')!, keyGroups.get('steel')!, keyGroups.get('violet')!)
  const rightColumn = el('div', 'ui-help-modal__key-column')
  rightColumn.append(keyGroups.get('cyan')!, keyboardNotes)
  keyboardCopy.append(leftColumn, rightColumn)
  const recordHint = el('p', 'ui-help-modal__binding-note',
    ['点击键帽录制。Esc 取消，Backspace / Delete 清除。', 'Select a keycap to record. Esc cancels. Backspace / Delete clears.'])
  keyboard.append(el('h3', undefined, ['快捷键速查', 'Keyboard Shortcuts']), resetButton('keyboard'),
    keyboardDiagram.element, recordHint, recordingStatus, keyboardCopy)

  const mouse = el('section', 'ui-doc-card')
  const xbox = el('section', 'ui-doc-card ui-help-modal__xbox')
  const xboxDiagram = createXboxControllerDiagram()
  const xboxCopy = el('div', 'ui-help-modal__xbox-bindings')
  const xboxRows = new Map<XboxButton, HTMLSelectElement>()
  for (const button of XBOX_BUTTON_IDS) {
    const [, name] = XBOX_BUTTONS[button]
    const row = el('label', 'ui-help-modal__binding')
    const select = el('select')
    select.dataset.bindXbox = button
    for (const action of XBOX_ACTION_IDS) {
      const option = el('option', undefined, XBOX_ACTIONS[action][1])
      option.value = action
      select.append(option)
    }
    select.addEventListener('change', () => bindings.setXbox(button, select.value), { signal })
    xboxRows.set(button, select)
    row.append(el('kbd', undefined, name), select)
    xboxCopy.append(row)
  }
  const xboxNotes = el('p', 'ui-help-modal__binding-note', [
    '右摇杆控制旋转与俯仰，静止时可用左摇杆。LT / RT 拉远 / 拉近。大厅保留 A 确认、B 返回、十字键左右选箭。',
    'Rotate and tilt with the right stick, or use the left stick when the right stick is idle. LT / RT zoom out / in. In the lobby, A confirms, B goes back and D-Pad Left / Right selects a rocket.',
  ])
  xbox.append(el('h3', undefined, ['Xbox 手柄操控', 'Xbox Controller']), resetButton('xbox'),
    xboxDiagram.element, xboxNotes, xboxCopy)
  const advanced = el('section', 'ui-doc-card ui-help-modal__advanced')

  const tabList = el('div', 'ui-help-modal__tabs')
  tabList.setAttribute('role', 'tablist')
  bindLocale(tabList, ['指南分区', 'Guide Sections'], 'aria-label')
  const tabDefs: readonly (readonly [id: HelpTabId, label: BilingualText, nodes: readonly HTMLElement[]])[] = [
    ['overview', ['快速上手', 'Overview'], [createHudOverviewDiagram(), introduction]],
    ['keyboard', ['键盘快捷键', 'Keyboard'], [keyboard]],
    ['xbox', ['Xbox 手柄', 'Xbox'], [xbox]],
    ['mouse', ['鼠标与镜头', 'Cameras'], [mouse]],
    ['advanced', ['进阶功能', 'Advanced'], [advanced]],
  ]
  const tabs: HTMLButtonElement[] = []
  const panels: HTMLElement[] = []

  function selectTab(index: number): void {
    stopRecording()
    tabs.forEach((tab, i) => {
      const selected = i === index
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      panels[i]!.hidden = !selected
    })
    body.scrollTop = 0
  }

  for (const [index, [id, label, nodes]] of tabDefs.entries()) {
    const tab = el('button', 'ui-help-modal__tab', label)
    tab.type = 'button'
    tab.id = `${dialog.element.id}-tab-${id}`
    tab.dataset.helpTab = id
    tab.setAttribute('role', 'tab')
    const panel = el('div', 'ui-help-modal__panel')
    panel.id = `${dialog.element.id}-panel-${id}`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    tab.setAttribute('aria-controls', panel.id)
    panel.append(...nodes)
    tab.addEventListener('click', () => selectTab(index), { signal })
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
      tabs[next]!.focus()
    }, { signal })
    tabs.push(tab)
    panels.push(panel)
    tabList.append(tab)
    body.append(panel)
  }
  dialog.element.insertBefore(tabList, body)
  selectTab(0)

  function resetButton(device: 'keyboard' | 'xbox'): HTMLButtonElement {
    const button = el('button', 'ui-button ui-help-modal__reset-defaults', ['恢复默认键位', 'Reset defaults'])
    button.type = 'button'
    button.dataset.resetBindings = device
    button.addEventListener('click', () => {
      recording = undefined
      bindings.reset(device)
    }, { signal })
    return button
  }

  function updateKeyboard(): void {
    const keyboard = bindings.current.keyboard
    for (const [action, { record, cap, clear }] of keyRows) {
      const active = action === recording
      const chord = keyboard[action]
      const value = active ? bi('请按键…', 'Press keys…') : chord ?? bi(...UNBOUND)
      const [zh, en] = KEYBOARD_ACTIONS[action][2]
      setText(cap, value)
      record.setAttribute('aria-label', `${bi(zh, en)} · ${value}`)
      record.setAttribute('aria-pressed', String(active))
      clear.disabled = chord === null
    }
    const name: BilingualText | undefined = recording === undefined ? undefined : KEYBOARD_ACTIONS[recording][2]
    setText(recordingStatus, name ? `${bi(...name)} · ${bi('请按键…', 'Press keys…')}` : '')
  }

  function stopRecording(): void {
    if (recording === undefined) return
    recording = undefined
    updateKeyboard()
  }

  function captureKey(event: KeyboardEvent): boolean {
    if (recording === undefined || !dialog.element.open) return false
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.repeat || event.isComposing) return true
    const action = recording
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
    if (event.key === 'Escape') stopRecording()
    else if (plain && (event.key === 'Backspace' || event.key === 'Delete')) {
      stopRecording()
      bindings.setKeyboard(action, null)
    } else {
      const chord = formatChord(event)
      if (chord) {
        recording = undefined
        if (!bindings.setKeyboard(action, chord)) recording = action
        updateKeyboard()
      }
    }
    return true
  }

  const guideTriggers: HTMLButtonElement[] = []

  function updateBindings(): void {
    const current = bindings.current
    updateKeyboard()
    for (const [button, select] of xboxRows) select.value = current.xbox[button]
    keyboardDiagram.update(current.keyboard)
    xboxDiagram.update(current.xbox)
    const keys = [current.keyboard.toggleHelpAlt, current.keyboard.toggleHelp].filter(chord => chord !== null)
    for (const trigger of guideTriggers) {
      if (keys.length) trigger.setAttribute('aria-keyshortcuts', keys.map(ariaChord).join(' '))
      else trigger.removeAttribute('aria-keyshortcuts')
      attachTooltip(trigger, ['操作指南', 'Guide'], { shortcut: keys.join(' / ') || undefined })
    }
  }

  const unsubscribe = bindings.subscribe(updateBindings)
  dialog.element.addEventListener('close', stopRecording, { signal })

  function refreshLocale(): void {
    const scrollTop = body.scrollTop
    const scales = TIME_SCALES.map(scale => scale + '×')
    updateKeyboard()
    mouse.innerHTML = `
        <h3>${bi('鼠标与镜头', 'Mouse & Camera Controls')}</h3>
        <dl class="ui-help-modal__details ui-help-modal__mouse">
          <dt>${bi('大厅', 'Lobby')} <code>SHOWCASE</code></dt><dd>${bi('展台镜头自动环绕火箭，连续切换高低角度。鼠标移动不影响构图。', 'The showcase camera orbits the rocket automatically and varies its elevation. Pointer movement leaves the framing steady.')}</dd>
          <dt>${bi('跟随', 'Chase')} <code>CHASE</code></dt><dd>${bi('左键或右键拖拽绕箭体，滚轮拉近或拉远。双击复位角度和距离。', 'Drag with either mouse button to orbit the vehicle. Scroll to change distance. Double-click to reset the angle and distance.')}</dd>
          <dt>${bi('箭载', 'Onboard')} <code>ONBOARD</code></dt><dd>${bi('左键或右键拖拽转头，滚轮调整视野。双击复位朝向和视野。', 'Drag with either mouse button to look around. Scroll to adjust the field of view. Double-click to reset both.')}</dd>
          <dt>${bi('地面', 'Pad')} <code>PAD</code></dt><dd>${bi('固定机位自动追踪，滚轮调整视野，双击恢复默认视野。', 'A fixed camera tracks the vehicle automatically. Scroll to adjust the field of view or double-click to reset it.')}</dd>
          <dt>${bi('环绕', 'Orbit')} <code>ORBIT</code></dt><dd>${bi('左键拖拽绕目标旋转，滚轮改变环绕半径，双击复位机位。', 'Drag with the left mouse button to orbit the target. Scroll to change the radius or double-click to reset the camera.')}</dd>
          <dt>${bi('分屏', 'Split')} <code>SPLIT</code></dt><dd>${bi('左侧跟随，右侧地面。拖拽、滚轮和双击作用于跟随镜头。', 'Chase on the left and Pad on the right. Dragging, scrolling, and double-clicking control the Chase camera.')}</dd>
          <dt>${bi('塔顶 / 回收平台', 'Tower / Recovery Platform')} <code>TOWER</code></dt><dd>${bi('6 号固定机位，滚轮调整视野，双击复位。长征十号乙任务从“领航者”号船桥上方看龙门架与钢索。无塔场景使用地面机位。', 'Fixed camera 6. Scroll to adjust the field of view and double-click to reset it. On Long March 10B, it shows the gantry and cables from above the Linghangzhe bridge. Sites without a tower use the Pad camera.')}</dd>
          <dt>${bi('再入', 'Entry')} <code>ENTRY</code></dt><dd>${bi('左键或右键拖拽围绕飞船，滚轮调整跟随距离，双击复位再入取景。', 'Drag with either mouse button to orbit Starship. Scroll to adjust the follow distance. Double-click to reset the entry view.')}</dd>
        </dl>`
    advanced.innerHTML = `
        <h3>${bi('进阶功能', 'Advanced Features')}</h3>
        <h4>${bi('进度回退', 'Rewind')}</h4>
        <p>${bi('点击底部任务事件弧上任意已飞位置，在气泡中确认回退。也可从「图层」打开「飞行控制」（默认快捷键 F），使用预设、输入回退秒数，或指定时刻（秒数或 mm:ss）。', 'Click any flown position on the bottom Event Arc and confirm in the popover. You can also open Flight Controls from Layers (default shortcut F) and use a preset, enter a number of seconds to rewind, or specify a target time in seconds or mm:ss.')}</p>
        <p class="ui-help-modal__rewind-presets">${REWIND_PRESETS.map(seconds => `<kbd>-${seconds}s</kbd>`).join('')}</p>
        <p>${bi('回退只能到更早的时刻，操作后自动暂停。继续播放时，后续轨迹将实时重新演算。', 'Rewind moves strictly to an earlier time and automatically pauses the flight. Resuming recalculates the remaining trajectory in real time.')}</p>
        <h4>${bi('倍速与时间线闹钟', 'Playback Speed & Timeline Alarms')}</h4>
        <p>${bi(`底部可选 ${scales.join('、')}。在「运行设置」管理预设或自定义闹钟。以高于 1× 的速度接近已启用的节点时，会自动降回 1×。`, `Choose ${scales.slice(0, -1).join(', ')}, or ${scales.at(-1)} in the flight controls. Manage preset and custom alarms in Settings. Playback automatically returns to 1× when approaching an active alarm.`)}</p>
        <h4>${bi('工程数据面板', 'Engineering Panel')}</h4>
        <dl class="ui-help-modal__details">
          <dt>${bi('动力燃料', 'Propulsion')}</dt><dd>${bi('各发动机点火、总推力及推进剂和 RCS 余量。', 'Individual engine firing, total thrust, remaining propellant, and RCS reserves.')}</dd>
          <dt>${bi('制导算法', 'Guidance')}</dt><dd>${bi('查看制导观测、姿态与气动面。可从顶栏「工具」打开「决策日志」，也可点击「制导观测」标题栏的日志图标。', 'View guidance diagnostics, attitude, and control surfaces. Open Decision Log from Tools in the top bar, or click the log icon in the Guidance Diagnostics header.')}</dd>
          <dt>${bi('飞行图表', 'Charts')}</dt><dd>${bi('高度剖面、速度–高度、节流、动压等曲线与飞行导出。', 'Altitude, speed versus altitude, throttle, dynamic pressure, and other plots, plus flight data exports.')}</dd>
          <dt>${bi('运行设置', 'Settings')}</dt><dd>${bi('管理时间线闹钟，调整画面与声音。', 'Manage timeline alarms and adjust view and audio settings.')}</dd>
        </dl>
        <p>${bi('运行时任务参数可在顶栏「工具」中的「参数摘要」查看。', 'Open Tools, then Parameters, to review the configuration for the current run.')}</p>
        <h4>${bi('蒙特卡洛打靶与数据导出', 'Monte Carlo & Data Export')}</h4>
        <p>${bi('从大厅「蒙特卡洛打靶」或顶栏「工具」中的「打靶」进入。选择样本数、随机种子和扰动幅度后点「开始打靶」。结合落点散点、成功率和误差统计比较结果，也可选中单发后点「载入该发复现」。', 'Open Monte Carlo from the lobby or the Tools menu. Choose a sample count, random seed, and disturbance levels, then select Run Batch. Compare the landing scatter, success rate, and error statistics. Select a run and choose Replay Selected Run to reproduce it.')}</p>
        <p>${bi('打靶结果可导出 CSV 或 JSON。单次飞行可通过「工具」保存全量 JSON、采样 CSV 或决策 CSV。', 'Export batch results as CSV or JSON. The Tools menu provides full JSON, sampled telemetry CSV, and decision log CSV for individual flights.')}</p>`
    const gestures: readonly BilingualText[] = [['拖拽', 'Drag'], ['滚轮', 'Scroll'], ['双击', 'Double-click']]
    mouse.querySelectorAll('dd').forEach(detail => {
      const mode = detail.previousElementSibling?.querySelector('code')?.textContent
      if (mode === 'SHOWCASE') return
      const badges = el('span', 'ui-help-modal__gestures')
      badges.setAttribute('aria-hidden', 'true')
      const supported = mode === 'PAD' || mode === 'TOWER' ? gestures.slice(1) : gestures
      for (const gesture of supported) badges.append(el('span', undefined, gesture))
      detail.prepend(badges)
    })
    body.scrollTop = scrollTop
  }
  refreshLocale()

  function createTrigger(className: string): HTMLButtonElement {
    const trigger = dialog.createTrigger('', `${className} ui-button--icon-only`)
    trigger.append(createIcon(CircleHelp, { size: 16 }))
    bindLocale(trigger, ['操作指南', 'Guide'], 'aria-label')
    guideTriggers.push(trigger)
    updateBindings()
    return trigger
  }

  function openTab(id: HelpTabId, trigger?: HTMLElement): void {
    const index = tabDefs.findIndex(([tabId]) => tabId === id)
    if (index >= 0) selectTab(index)
    dialog.open(trigger)
  }

  updateBindings()
  return {
    ...dialog, createTrigger, refreshLocale, captureKey, openTab,
    close() { stopRecording(); dialog.close() },
    dispose() { listeners.abort(); unsubscribe(); dialog.dispose() },
  }
}

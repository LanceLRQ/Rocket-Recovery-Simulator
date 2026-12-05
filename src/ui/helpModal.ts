import { bi, SELECT_ROCKET_LABEL, type BilingualText } from '@/i18n'
import { CAMERA_BUTTONS } from './cameraBar'
import { STEP_SECONDS, TIME_SCALES } from './controlBar'
import { REWIND_PRESETS } from './controlHud'
import { createHudOverviewDiagram } from './docDiagrams'
import { Activity, CircleHelp, createIcon, Crosshair, Play, Rocket, RotateCcw, SlidersHorizontal } from './icons'
import { createInfoModal } from './infoModal'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'

export function createHelpModal() {
  const { body, ...dialog } = createInfoModal('ui-help-modal', ['操作指南', 'Guide'], ['指南内容', 'Guide Contents'])

  const content = el('div', 'ui-help-modal__content')
  const introduction = el('section', 'ui-doc-card ui-help-modal__getting-started')
  const steps = el('ol', 'ui-help-modal__steps')
  steps.setAttribute('role', 'list')
  const gettingStarted = [
    [Rocket, ['选载具和任务。', 'Pick a vehicle and mission.'],
      [`在首页循环灯箱中浏览，点击「${SELECT_ROCKET_LABEL[0]}」，再在居中整备面板切换回收剖面和参数。`,
        `Browse the lobby carousel, click ${SELECT_ROCKET_LABEL[1]}, then choose a recovery profile and adjust parameters in the centered setup panel.`]],
    [SlidersHorizontal, ['调整参数。', 'Adjust the parameters.'],
      ['点参数旁的「?」查看它的作用、调整方向和标称值。',
        'Use the ? button next to a parameter to learn what it does, how changes affect the run, and its nominal value.']],
    [Crosshair, ['预解算目标。', 'Compute the target.'],
      ['猎鹰 9 的 ASDS 任务可点「按弹道解算位置」，长征十号乙可点「解算平台位置」，星舰可点「重新解算 EI」。',
        'Use Compute Drone Ship Position for Falcon 9 ASDS, Compute Platform Position for Long March 10B, or Recompute EI for Starship.']],
    [Play, ['启动模拟。', 'Launch the simulation.'],
      ['进入模拟后，按 Space 或点「开始」启动倒计时。倒计时结束后，发射任务起飞，星舰从再入接口（EI）接入。',
        'In the simulation, press Space or select Start to begin the countdown. After it ends, launch missions lift off and Starship begins at entry interface (EI).']],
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
  body.append(createHudOverviewDiagram(), introduction, content)

  function refreshLocale(): void {
    const scrollTop = body.scrollTop
    const scales = TIME_SCALES.map(scale => scale + '×')
    content.innerHTML = `
      <section class="ui-doc-card">
        <h3>${bi('快捷键速查', 'Keyboard Shortcuts')}</h3>
        <h4>${bi('飞行控制', 'Flight Controls')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>Space</kbd></dt><dd>${bi('启动模拟，或暂停与继续倒计时、飞行。', 'Start the simulation, or pause and resume the countdown or flight.')}</dd>
          <dt><kbd>.</kbd></dt><dd>${bi(`待机或飞行暂停时推进 ${STEP_SECONDS} 秒`, `Step forward ${STEP_SECONDS} s before launch or while the flight is paused`)}</dd>
          <dt><kbd>R</kbd></dt><dd>${bi('重置本次飞行', 'Reset the current flight')}</dd>
        </dl>
        <h4>${bi('机位切换', 'Cameras')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>C</kbd></dt><dd>${bi('循环切到下一个机位，倒计时和纯净画面中可用', 'Cycle to the next camera, including during the countdown and in Clean View')}</dd>
          <dt><kbd>Shift+C</kbd></dt><dd>${bi('循环切到上一个机位', 'Cycle to the previous camera')}</dd>
          <dt><kbd>↑ ↓ ← →</kbd></dt><dd>${bi('按住旋转或俯仰。在大厅选箭时，左右键切换火箭，上下键调整预览。', 'Hold to rotate or tilt the view. In the lobby carousel, Left and Right select a rocket and Up and Down tilt the preview.')}</dd>
          <dt><kbd>+</kbd> / <kbd>-</kbd></dt><dd>${bi('按住拉近或拉远，也可用数字小键盘。', 'Hold to zoom in or out. The numeric keypad also works.')}</dd>
          <dt><kbd>0</kbd> / <kbd>Home</kbd></dt><dd>${bi('复位当前视角', 'Reset the current view')}</dd>
          <dt><kbd>Shift</kbd></dt><dd>${bi('按住使视角旋转与缩放速度翻倍', 'Hold to double the rotation and zoom speed')}</dd>
        </dl>
        <p class="ui-help-modal__camera-keys">
          ${CAMERA_BUTTONS.map(({ label, hint }) => `<span><kbd>${bi(...label)}(${hint})</kbd></span>`).join('')}
        </p>
        <h4>${bi('HUD 显隐与纯净录屏', 'HUD Visibility & Clean View')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>H</kbd></dt><dd>${bi('进入纯净画面，再按恢复先前布局。顶栏单独关掉时可用 H 找回。', 'Enter Clean View. Press again to restore the previous layout. H also brings back the top bar if it was hidden separately.')}</dd>
          <dt><kbd>G</kbd> / <kbd>B</kbd></dt><dd>${bi('制导监测 / 播放与机位栏', 'Guidance Monitor / Playback & Cameras')}</dd>
          <dt><kbd>S</kbd> / <kbd>E</kbd></dt><dd>${bi('飞行进度与仪表 / 工程数据面板', 'Mission Arc & Gauges / Engineering Panel')}</dd>
          <dt><kbd>T</kbd></dt><dd>${bi('顶部状态栏显隐。画面网格装饰可在 HUD 菜单切换。', 'Toggle the Top Status Bar. Use the HUD menu to toggle the Grid Overlay.')}</dd>
        </dl>
        <h4>${bi('帮助', 'Help')}</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>?</kbd> / <kbd>F1</kbd></dt><dd>${bi('打开或关闭指南。问号可用 Shift + / 输入。', 'Open or close the guide. Use Shift + / to type the question mark.')}</dd>
          <dt><kbd>Esc</kbd></dt><dd>${bi('关闭指南', 'Close the guide')}</dd>
        </dl>
      </section>
      <section class="ui-doc-card">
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
        </dl>
      </section>
      <section class="ui-doc-card">
        <h3>${bi('Xbox 手柄操控', 'Xbox Controller')}</h3>
        <dl class="ui-help-modal__keys">
          <dt>${bi('摇杆', 'Sticks')}</dt><dd>${bi('右摇杆旋转和俯仰，右摇杆静止时可用左摇杆。', 'Use the right stick to rotate and tilt the view. The left stick also works when the right stick is idle.')}</dd>
          <dt><kbd>RT</kbd> / <kbd>LT</kbd></dt><dd>${bi('拉近 / 拉远', 'Zoom in / out')}</dd>
          <dt><kbd>R3</kbd></dt><dd>${bi('按下右摇杆复位视角', 'Press the right stick to reset the view')}</dd>
          <dt><kbd>LB</kbd> / <kbd>RB</kbd></dt><dd>${bi('仿真中切到上一个 / 下一个机位', 'Switch to the previous / next camera in the simulation')}</dd>
          <dt><kbd>A</kbd> / <kbd>Menu/Start</kbd></dt><dd>${bi('仿真中开始或暂停。在大厅按 A 确认火箭或启动模拟。', 'Start or pause the simulation. In the lobby, press A to confirm the rocket or launch the simulation.')}</dd>
          <dt><kbd>X</kbd></dt><dd>${bi('仿真中切换纯净画面', 'Toggle Clean View in the simulation')}</dd>
          <dt><kbd>B</kbd></dt><dd>${bi('关闭弹层，或在整备时返回选箭', 'Close the open overlay or return from setup to the rocket carousel')}</dd>
          <dt>${bi('十字键', 'D-Pad')} <kbd>←</kbd> / <kbd>→</kbd></dt><dd>${bi('仿真中降低 / 提高倍速，在大厅切换上一款 / 下一款火箭。', 'Decrease / increase playback speed in the simulation or select the previous / next rocket in the lobby.')}</dd>
        </dl>
      </section>
      <section class="ui-doc-card">
        <h3>${bi('进阶功能', 'Advanced Features')}</h3>
        <h4>${bi('进度回退', 'Rewind')}</h4>
        <p>${bi('点击底部任务事件弧上任意已飞位置，在气泡中确认回退。也可打开右上角「飞行控制 HUD」，使用预设键、输入回退秒数，或指定时刻（秒数或 mm:ss）。', 'Click any flown position on the bottom Event Arc and confirm in the popover. You can also open the Flight Controls HUD in the upper right and use a preset, enter a number of seconds to rewind, or specify a target time in seconds or mm:ss.')}</p>
        <p class="ui-help-modal__rewind-presets">${REWIND_PRESETS.map(seconds => `<kbd>-${seconds}s</kbd>`).join('')}</p>
        <p>${bi('回退只能到更早的时刻，操作后自动暂停。继续播放时，后续轨迹将实时重新演算。', 'Rewind moves strictly to an earlier time and automatically pauses the flight. Resuming recalculates the remaining trajectory in real time.')}</p>
        <h4>${bi('倍速与时间线闹钟', 'Playback Speed & Timeline Alarms')}</h4>
        <p>${bi(`底部可选 ${scales.join('、')}。在「运行设置」管理预设或自定义闹钟。以高于 1× 的速度接近已启用的节点时，会自动降回 1×。`, `Choose ${scales.slice(0, -1).join(', ')}, or ${scales.at(-1)} in the flight controls. Manage preset and custom alarms in Settings. Playback automatically returns to 1× when approaching an active alarm.`)}</p>
        <h4>${bi('工程数据面板', 'Engineering Panel')}</h4>
        <dl class="ui-help-modal__details">
          <dt>${bi('动力燃料', 'Propulsion')}</dt><dd>${bi('各发动机点火、总推力及推进剂和 RCS 余量。', 'Individual engine firing, total thrust, remaining propellant, and RCS reserves.')}</dd>
          <dt>${bi('制导算法', 'Guidance')}</dt><dd>${bi('查看制导观测、姿态与气动面。可从顶栏「工具」打开「决策日志」，也可点击「制导观测」标题栏的日志图标或按 <kbd>L</kbd>。', 'View guidance diagnostics, attitude, and control surfaces. Open Decision Log from Tools in the top bar, click the log icon in the Guidance Diagnostics header, or press <kbd>L</kbd>.')}</dd>
          <dt>${bi('飞行图表', 'Charts')}</dt><dd>${bi('高度剖面、速度–高度、节流、动压等曲线与飞行导出。', 'Altitude, speed versus altitude, throttle, dynamic pressure, and other plots, plus flight data exports.')}</dd>
          <dt>${bi('运行设置', 'Settings')}</dt><dd>${bi('管理时间线闹钟，调整画面与声音。', 'Manage timeline alarms and adjust view and audio settings.')}</dd>
        </dl>
        <p>${bi('运行时任务参数可在顶栏「工具」中的「参数摘要」查看。', 'Open Tools, then Parameters, to review the configuration for the current run.')}</p>
        <h4>${bi('蒙特卡洛打靶与数据导出', 'Monte Carlo & Data Export')}</h4>
        <p>${bi('从大厅「蒙特卡洛打靶」或顶栏「工具」中的「打靶」进入。选择样本数、随机种子和扰动幅度后点「开始打靶」。结合落点散点、成功率和误差统计比较结果，也可选中单发后点「载入该发复现」。', 'Open Monte Carlo from the lobby or the Tools menu. Choose a sample count, random seed, and disturbance levels, then select Run Batch. Compare the landing scatter, success rate, and error statistics. Select a run and choose Replay Selected Run to reproduce it.')}</p>
        <p>${bi('打靶结果可导出 CSV 或 JSON。单次飞行可通过「工具」保存全量 JSON、采样 CSV 或决策 CSV。', 'Export batch results as CSV or JSON. The Tools menu provides full JSON, sampled telemetry CSV, and decision log CSV for individual flights.')}</p>
      </section>`
    const gestures: readonly BilingualText[] = [['拖拽', 'Drag'], ['滚轮', 'Scroll'], ['双击', 'Double-click']]
    content.querySelectorAll('.ui-help-modal__mouse dd').forEach(detail => {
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

  function createTrigger(label: '?' | BilingualText, className: string): HTMLButtonElement {
    const trigger = dialog.createTrigger('', `${className} ui-button--icon-only`)
    trigger.append(createIcon(CircleHelp, { size: 16 }))
    bindLocale(trigger, ['操作指南', 'Guide'], 'aria-label')
    attachTooltip(trigger, label === '?' ? ['操作指南', 'Guide'] : ['操作指南', 'Guide'], { shortcut: '?' })
    trigger.setAttribute('aria-keyshortcuts', 'Shift+/ F1')
    return trigger
  }

  return { ...dialog, createTrigger, refreshLocale }
}

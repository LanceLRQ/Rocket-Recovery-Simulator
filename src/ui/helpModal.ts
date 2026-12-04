import { bi, type BilingualText } from '@/i18n'
import { CAMERA_BUTTONS } from './cameraBar'
import { CircleHelp, createIcon } from './icons'
import { createInfoModal } from './infoModal'
import { bindLocale } from './localizedDom'
import { attachTooltip } from './tooltip'

export function createHelpModal() {
  const { body, ...dialog } = createInfoModal('ui-help-modal', ['操作指南', 'Guide'], ['指南内容', 'Guide Contents'])

  function refreshLocale(): void {
    const scrollTop = body.scrollTop
    body.innerHTML = `
      <section>
        <h3>${bi('快速上手', 'Getting Started')}</h3>
        <ol>
          <li><strong>${bi('选载具和任务。', 'Pick a vehicle and mission.')}</strong> ${bi('在大厅的载具卡片上直接选择回收剖面。长征十号乙从海南商发 LC-2 起飞，飞往南海“领航者”号。', 'Select a recovery profile on a vehicle card. Long March 10B launches from Hainan LC-2 and flies to the Linghangzhe platform in the South China Sea.')}</li>
          <li><strong>${bi('调整参数。', 'Adjust the parameters.')}</strong> ${bi('点参数旁的 <kbd>?</kbd> 查看它的作用、调整方向和标称值。', 'Use <kbd>?</kbd> next to a parameter to learn what it does, how changes affect the run, and its nominal value.')}</li>
          <li><strong>${bi('预解算目标。', 'Compute the target.')}</strong> ${bi('猎鹰 9 的 ASDS 任务可点「按弹道解算位置」，长征十号乙可点「解算平台位置」，星舰可点「重新解算 EI」。', 'Use Compute Drone Ship Position for Falcon 9 ASDS, Compute Platform Position for Long March 10B, or Recompute EI for Starship.')}</li>
          <li><strong>${bi('启动模拟。', 'Launch the simulation.')}</strong> ${bi('倒计时结束后，发射任务点火起飞，星舰从再入接口（EI）接入。', 'After the countdown, launch missions lift off and Starship begins at entry interface (EI).')}</li>
          <li><strong>${bi('观演和分析。', 'Watch and analyze.')}</strong> ${bi('在工程抽屉查看实时遥测、制导决策和图表。网系结果显示挂钩相对井字框中心的偏差。', 'Open the engineering drawer for live telemetry, guidance decisions, and charts. Net-catch results show hook offsets from the center of the cable opening.')}</li>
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
        <dl class="ui-help-modal__keys">
          <dt><kbd>C</kbd></dt><dd>${bi('循环切到下一个机位，倒计时和纯净画面中可用', 'Cycle to the next camera, including during the countdown and in Clean View')}</dd>
          <dt><kbd>Shift+C</kbd></dt><dd>${bi('循环切到上一个机位', 'Cycle to the previous camera')}</dd>
        </dl>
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
          <dt>${bi('塔顶 / 回收平台', 'Tower / Recovery Platform')} <code>TOWER</code></dt><dd>${bi('6 号固定机位，滚轮调整视野，双击复位。长征十号乙任务从“领航者”号船桥上方看龙门架与钢索。无塔场景使用地面机位。', 'Fixed camera 6. Scroll to adjust the field of view and double-click to reset it. On Long March 10B, it shows the gantry and cables from above the Linghangzhe bridge. Sites without a tower use the Pad camera.')}</dd>
          <dt>${bi('再入', 'Entry')} <code>ENTRY</code></dt><dd>${bi('左键或右键拖拽围绕飞船，滚轮调整跟随距离，双击复位再入取景。', 'Drag with either mouse button to orbit Starship. Scroll to adjust the follow distance. Double-click to reset the entry view.')}</dd>
        </dl>
      </section>
      <section>
        <h3>${bi('进阶功能', 'Advanced Features')}</h3>
        <h4>${bi('倍速与时间线闹钟', 'Playback Speed & Timeline Alarms')}</h4>
        <p>${bi('底部可选 0.25×、0.5×、0.75×、1×、2×、4×、8×、16×。在「时间线」管理预设或自定义闹钟。以高于 1× 的速度接近已启用的节点时，会自动降回 1×。', 'Choose 0.25×, 0.5×, 0.75×, 1×, 2×, 4×, 8×, or 16× in the flight controls. Manage preset and custom alarms in Timeline. Playback automatically returns to 1× when approaching an active alarm.')}</p>
        <h4>${bi('工程观测抽屉', 'Engineering Drawer')}</h4>
        <dl class="ui-help-modal__details">
          <dt>${bi('动力燃料', 'Propulsion')}</dt><dd>${bi('各发动机点火、总推力及推进剂和 RCS 余量。', 'Individual engine firing, total thrust, remaining propellant, and RCS reserves.')}</dd>
          <dt>${bi('制导算法', 'Guidance')}</dt><dd>${bi('飞行遥测、姿态、算法读数和决策日志。可按 <kbd>L</kbd> 展开决策日志。', 'Flight telemetry, attitude, guidance readouts, and decisions. Press <kbd>L</kbd> to expand the decision log.')}</dd>
          <dt>${bi('飞行图表', 'Charts')}</dt><dd>${bi('高度剖面、速度–高度、节流、动压等曲线与飞行导出。', 'Altitude, speed versus altitude, throttle, dynamic pressure, and other plots, plus flight data exports.')}</dd>
          <dt>${bi('时间线', 'Timeline')}</dt><dd>${bi('闹钟、画面设置和蒙特卡洛批次分析。', 'Alarms, view settings, and Monte Carlo batch analysis.')}</dd>
        </dl>
        <p>${bi('运行时任务参数可在顶栏「工具」中的「参数摘要」查看。', 'Open Tools, then Parameters, to review the configuration for the current run.')}</p>
        <h4>${bi('蒙特卡洛打靶与数据导出', 'Monte Carlo & Data Export')}</h4>
        <p>${bi('从大厅「蒙特卡洛打靶」或顶栏「工具」中的「打靶」进入。选择样本数、随机种子和扰动幅度后点「开始打靶」。结合落点散点、成功率和误差统计比较结果，也可选中单发后点「载入该发复现」。', 'Open Monte Carlo from the lobby or the Tools menu. Choose a sample count, random seed, and disturbance levels, then select Run Batch. Compare the landing scatter, success rate, and error statistics. Select a run and choose Replay Selected Run to reproduce it.')}</p>
        <p>${bi('打靶结果可导出 CSV 或 JSON。单次飞行可通过「工具」保存全量 JSON、采样 CSV 或决策 CSV。', 'Export batch results as CSV or JSON. The Tools menu provides full JSON, sampled telemetry CSV, and decision log CSV for individual flights.')}</p>
      </section>`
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

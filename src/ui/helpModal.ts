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
  element.innerHTML = `
    <header class="ui-help-modal__header">
      <h2 id="${element.id}-title" tabindex="-1" autofocus>操作指南</h2>
      <button type="button" class="ui-button">关闭</button>
    </header>
    <div class="ui-help-modal__body" tabindex="0" role="region" aria-label="指南内容">
      <section>
        <h3>快速上手</h3>
        <ol>
          <li><strong>选载具和任务。</strong> 在大厅选择猎鹰 9、超重助推器或星舰飞船，再选择适用的回收剖面。</li>
          <li><strong>调整参数。</strong> 点参数旁的 <kbd>?</kbd> 查看它的作用、调整方向和标称值。</li>
          <li><strong>预解算目标。</strong> 猎鹰 9 的 ASDS 任务可点「按弹道解算位置」布置海上驳船。星舰可点「重新解算 EI」对准再入界面。</li>
          <li><strong>启动模拟。</strong> 猎鹰 9 和超重助推器倒计时点火发射，星舰倒计时后从 EI 接入再入。</li>
          <li><strong>观演和分析。</strong> 切机位观看飞行，在工程抽屉查看实时遥测、制导决策和图表。</li>
          <li><strong>微调重飞。</strong> 用顶栏「返回大厅」调整任务参数，再启动一轮模拟。</li>
        </ol>
      </section>
      <section>
        <h3>快捷键速查</h3>
        <h4>飞行控制</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>Space</kbd></dt><dd>启动倒计时或播放 / 暂停。倒计时中按下可取消。</dd>
          <dt><kbd>→</kbd></dt><dd>暂停时单步推进</dd>
          <dt><kbd>R</kbd></dt><dd>重置本次飞行</dd>
        </dl>
        <h4>机位切换</h4>
        <p class="ui-help-modal__camera-keys">
          <span><kbd>1</kbd> 跟随</span><span><kbd>2</kbd> 箭载</span><span><kbd>3</kbd> 地面</span>
          <span><kbd>4</kbd> 环绕</span><span><kbd>5</kbd> 分屏</span><span><kbd>6</kbd> 塔顶</span><span><kbd>7</kbd> 再入</span>
        </p>
        <h4>HUD 显隐与纯净录屏</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>H</kbd></dt><dd>进入纯净画面，再按恢复先前布局。顶栏单独关掉时可用 H 找回。</dd>
          <dt><kbd>G</kbd> / <kbd>B</kbd></dt><dd>左侧制导浮层 / 底部控制与读数</dd>
          <dt><kbd>S</kbd> / <kbd>E</kbd></dt><dd>底部事件弧 / 右侧工程抽屉</dd>
          <dt><kbd>T</kbd></dt><dd>顶栏显隐。网格与扫描线可在 HUD 菜单切换。</dd>
        </dl>
        <h4>帮助</h4>
        <dl class="ui-help-modal__keys">
          <dt><kbd>?</kbd> / <kbd>F1</kbd></dt><dd>打开或关闭指南。问号可用 Shift + / 输入。</dd>
          <dt><kbd>Esc</kbd></dt><dd>关闭指南</dd>
        </dl>
      </section>
      <section>
        <h3>鼠标与镜头</h3>
        <dl class="ui-help-modal__details">
          <dt>大厅 <code>SHOWCASE</code></dt><dd>左键或右键拖拽绕展台，双击复位朝向。大厅取景距离固定。</dd>
          <dt>跟随 <code>CHASE</code></dt><dd>左键或右键拖拽绕箭体，滚轮拉近或拉远。双击复位角度和距离。</dd>
          <dt>箭载 <code>ONBOARD</code></dt><dd>左键或右键拖拽转头，滚轮调整视野。双击复位朝向和视野。</dd>
          <dt>地面 <code>PAD</code></dt><dd>固定机位自动追踪，滚轮调整视野，双击恢复默认视野。</dd>
          <dt>环绕 <code>ORBIT</code></dt><dd>左键拖拽绕目标旋转，滚轮改变环绕半径，双击复位机位。</dd>
          <dt>分屏 <code>SPLIT</code></dt><dd>左侧跟随，右侧地面。拖拽、滚轮和双击作用于跟随镜头。</dd>
          <dt>塔顶 <code>TOWER</code></dt><dd>固定塔顶机位，滚轮调整视野，双击恢复默认视野。无塔场景使用地面机位。</dd>
          <dt>再入 <code>ENTRY</code></dt><dd>左键或右键拖拽围绕飞船，滚轮调整跟随距离，双击复位再入取景。</dd>
        </dl>
      </section>
      <section>
        <h3>进阶功能</h3>
        <h4>倍速与时间线闹钟</h4>
        <p>底部可选 0.25×、0.5×、0.75×、1×、2×、4×、8×、16×。在「时间线与打靶」管理预设或自定义闹钟。以高于 1× 的速度接近已启用的节点时，会自动降回 1×。</p>
        <h4>工程观测抽屉</h4>
        <dl class="ui-help-modal__details">
          <dt>动力与燃料</dt><dd>各发动机点火、总推力及推进剂和 RCS 余量。</dd>
          <dt>遥测与算法</dt><dd>飞行遥测、姿态、算法读数和决策日志。可按 <kbd>L</kbd> 展开决策日志。</dd>
          <dt>飞行图表</dt><dd>高度剖面、速度–高度、节流、动压等曲线与飞行导出。</dd>
          <dt>时间线与打靶</dt><dd>闹钟、画面设置和蒙特卡洛批次分析。</dd>
        </dl>
        <p>运行时任务参数只读，可点顶栏「参数摘要」回看。</p>
        <h4>蒙特卡洛打靶与数据导出</h4>
        <p>从大厅「蒙特卡洛打靶」或顶栏「打靶」进入。选择样本数、随机种子和扰动幅度后点「开始打靶」。结合落点散点、成功率和误差统计比较结果，也可选中单发后点「载入该发复现」。</p>
        <p>打靶结果可导出 CSV 或 JSON。单次飞行通过顶栏「导出」保存全量 JSON、采样 CSV 或决策 CSV。</p>
      </section>
    </div>`

  const title = element.querySelector('h2')!
  const body = element.querySelector<HTMLElement>('.ui-help-modal__body')!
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

  element.querySelector('button')!.addEventListener('click', close)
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

  function createTrigger(label: string, className: string): HTMLButtonElement {
    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = className
    trigger.textContent = label
    if (label === '?') trigger.setAttribute('aria-label', '操作指南')
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-controls', element.id)
    trigger.setAttribute('aria-keyshortcuts', 'Shift+/ F1')
    trigger.addEventListener('click', () => open(trigger))
    return trigger
  }

  return { element, open, close, createTrigger }
}

/**
 * @morgan9668/dsh-task-notify — 浏览器半身。
 *
 * 参考 dsh-our-free-model 的可用实现，三件事必须完全对齐：
 *
 *   1. slot 名是 `settings.section`，用 `id`（不是 key），配 `order` 与 `label`；
 *   2. `inject = ['slots', 'locale']`，数组形式；
 *   3. 模块导出走 `module.exports`，文件末尾 `return module.exports`。
 *
 * 数据读写走插件自己的同源路由 `/api/task-notify/*`，与 our-free-model 的
 * `/api/our-free-model/*` 是同一个套路：这些路由由同一个 host 进程提供，
 * 不依赖 configForms 那套 scope 绑定。
 */

window.__ModuleLoader__.load({
  id: '@morgan9668/dsh-task-notify',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    /** 与 Host 的 patch row id 一致。 */
    const NS = 'task-notify'
    /** 同源 API 前缀，必须与 index.js 的路由一致。 */
    const API = '/api/task-notify'

    const DICT = {
      zh: { nav: '任务完成通知' },
      en: { nav: 'Task completion notifier' },
    }

    /**
     * 闪动的透明度峰值。
     *
     * 不做到 1：整块盖死会让通知期间完全读不了字，用户点开设置页时
     * 反而不知道刚发生了什么。这个值足够一眼看见，又不至于把正文吃掉。
     *
     * 它同时被 CSS 的 keyframes 与「减少动态效果」的静态罩子使用——
     * 改这里就够了，别在两处各写一个 0.72。
     */
    const FLASH_PEAK = 0.72

    /** 闪动事件里允许的取值边界，与 Host 的 Config 保持一致。 */
    const LIMITS = {
      flashes: { min: 1, max: 60, fallback: 18 },
      seconds: { min: 1, max: 80, fallback: 6 },
    }
    const DEFAULT_COLOR = '#22c55e'

    /**
     * 与 Host 侧 normalizeColor 同构的颜色收敛。
     *
     * 客户端也要有一份，因为「输入框里正在打的值」还没经过服务端，
     * 而色块得立刻跟着变。两份规则不一致时表现是：色块亮着、保存后却不生效。
     */
    const COLOR_SHAPES = [
      /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i,
      /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/+-]+\)$/i,
    ]

    function normalizeColor(raw, fallback = DEFAULT_COLOR) {
      const value = typeof raw === 'string' ? raw.trim() : ''
      if (value === '') return fallback
      return COLOR_SHAPES.some(shape => shape.test(value)) ? value.toLowerCase() : fallback
    }

    /** 把 rgb()/hsl() 折算成一个六位十六进制，仅用于给 <input type="color"> 定位。 */
    function toHexForPicker(value, fallback = DEFAULT_COLOR) {
      const text = normalizeColor(value, fallback)
      if (/^#[0-9a-f]{3}$/i.test(text)) {
        return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`.toLowerCase()
      }
      if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase()
      // 四位 / 八位十六进制：色板不认 alpha，取前三组。
      if (/^#[0-9a-f]{4}$/i.test(text)) {
        return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`.toLowerCase()
      }
      if (/^#[0-9a-f]{8}$/i.test(text)) return `#${text.slice(1, 7)}`.toLowerCase()
      return fallback
    }

    const clampInt = (value, min, max, fallback) => {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return fallback
      return Math.min(max, Math.max(min, Math.round(numeric)))
    }

    /* --------------------------- 闪动控制器 --------------------------- */

    /**
     * 一条闪动事件 → 主线程上一段动画。
     *
     * 单独抽出来是为了让「自动闪动」和设置页的「预览」走完全相同的代码，
     * 免得预览好看、真到回合结束却是另一回事。
     *
     * 用一个变化的 key 强制重挂 overlay：动画播放到一半时又来了新事件，
     * 只改 style 不会重启动画，表现是第二次闪动被吞掉。
     */
    function flashSpec(payload) {
      const flashes = clampInt(payload?.flashes, LIMITS.flashes.min, LIMITS.flashes.max, LIMITS.flashes.fallback)
      const seconds = clampInt(payload?.durationSeconds, LIMITS.seconds.min, LIMITS.seconds.max, LIMITS.seconds.fallback)
      return {
        key: String(payload?.id ?? `${Date.now()}`),
        flashes,
        seconds,
        color: normalizeColor(payload?.color),
        // 总时长均分给每一次闪动：6 秒 18 次 = 每 333ms 一个完整明暗周期。
        periodMs: Math.max(16, Math.round((seconds * 1000) / flashes)),
        badge: typeof payload?.badge === 'string' ? payload.badge : '',
      }
    }

    /**
     * 订阅 Host 的闪动事件流，把事件交给当前挂着的 overlay。
     *
     * 这里刻意什么都不渲染：控制器只持有「最近一次闪动」，
     * 渲染由 overlay 组件负责。控制器活得比任何一次设置页开关都久，
     * 所以即使用户没打开设置页，回合结束也照样会闪。
     */
    function createFlashStore() {
      let current = null
      const listeners = new Set()

      const publish = () => {
        for (const listener of [...listeners]) {
          try {
            listener(current)
          } catch {
            /* 一个订阅者坏了不该拖垮其它订阅者 */
          }
        }
      }

      return {
        get() {
          return current
        },
        fire(payload) {
          const next = flashSpec(payload)
          // 同一个 id 只闪一次：EventSource 断线重连会重发最后一段帧。
          if (current !== null && current.key === next.key) return
          current = next
          publish()
        },
        clear() {
          current = null
          publish()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    /**
     * 把闪动事件流接上。
     *
     * 断线处理照抄 dsh-our-free-model 的做法并保留同样的理由：EventSource
     * 默认无限重连会一直占着连接池，所以连续失败到上限先关掉，再按退避
     * （30s 起、翻倍、封顶 5 分钟）重开——永久关闭会让闪屏在宿主重启或
     * 休眠之后整体静默失效，而只有刷新页面才能救回来。
     */
    function subscribeFlashStream(store) {
      if (typeof EventSource !== 'function') return () => {}
      let disposed = false
      let source
      let retryTimer
      let retries = 0

      const open = () => {
        if (disposed) return
        source = new EventSource(`${API}/events`)
        let errors = 0
        source.onopen = () => {
          errors = 0
          retries = 0
        }
        source.onerror = () => {
          errors += 1
          if (errors < 5) return
          try {
            source.close()
          } catch {
            /* 已关闭 */
          }
          if (disposed || retryTimer !== undefined) return
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            open()
          }, Math.min(30_000 * 2 ** retries, 300_000))
          retries += 1
        }
        source.addEventListener('flash', event => {
          errors = 0
          try {
            store.fire(JSON.parse(event.data))
          } catch {
            /* 坏帧丢掉即可，闪屏不是关键路径 */
          }
        })
      }

      open()
      return () => {
        disposed = true
        if (retryTimer !== undefined) {
          clearTimeout(retryTimer)
          retryTimer = undefined
        }
        try {
          source?.close()
        } catch {
          /* 已关闭 */
        }
      }
    }

    /* ----------------------------- 样式 ----------------------------- */

    const CSS = `
.tn-card { font-family: inherit; color: var(--dsh-text, inherit); }
.tn-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.tn-label { font-size: 13px; opacity: .8; }
.tn-input { width: 100%; box-sizing: border-box; padding: 8px 10px; font-size: 13px;
  font-family: inherit; color: inherit; border-radius: 6px; outline: none;
  background: var(--dsh-input-bg, rgba(128,128,128,.1));
  border: 1px solid var(--dsh-border, rgba(128,128,128,.3)); }
.tn-input:disabled { opacity: .5; }
.tn-block { border: 1px solid var(--dsh-border, rgba(128,128,128,.22));
  border-radius: 8px; padding: 14px 16px; margin: 12px 0; }
.tn-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
.tn-name { font-size: 14px; font-weight: 600; }
.tn-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px;
  border: 1px solid currentColor; opacity: .8; }
.tn-badge.on { color: #1a9d55; }
.tn-hint { font-size: 12px; opacity: .62; line-height: 1.65; margin: 4px 0 10px; }
.tn-field { margin-bottom: 10px; }
.tn-field > .tn-label { display: block; margin-bottom: 4px; font-size: 12px; opacity: .72; }
.tn-btn { padding: 8px 16px; font-size: 13px; font-family: inherit; color: #fff;
  background: var(--dsh-accent, #2b7fff); border: none; border-radius: 6px; cursor: pointer;
  /* 「发送测试」四个字永不折行，也不被 flex 压缩成窄条。 */
  white-space: nowrap; flex: none; }
.tn-btn:disabled { opacity: .6; cursor: default; }
.tn-status { font-size: 12.5px; margin-top: 10px; line-height: 1.6; }
.tn-ok { color: #1a9d55; } .tn-bad { color: #d64545; } .tn-warn { color: #c9821a; }
.tn-title { font-size: 16px; font-weight: 600; margin: 0 0 4px; }
.tn-sub { font-size: 12.5px; opacity: .65; margin: 0; line-height: 1.6; }
/* 标题区独占一行，不参与水平挤压，副标题可以自然折行。 */
.tn-header { display: block; margin-bottom: 14px; }
/* 左开关 + 右按钮：两端对齐、垂直居中。
   里面的 Toggle 是 <label>，默认带 margin-bottom，这里要抹掉，
   否则整行会偏向一侧。 */
.tn-row-split { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 10px; }
.tn-row-split > .tn-row { margin-bottom: 0; flex: 1 1 auto; min-width: 0; }

/* ── DSH 内部通知 ──────────────────────────────────────────────── */

/* 数值与颜色挤在一行里各占一半，窄侧栏下会自动折成两行。 */
.tn-grid { display: flex; flex-wrap: wrap; gap: 10px; }
.tn-grid > .tn-field { flex: 1 1 130px; min-width: 120px; margin-bottom: 0; }
.tn-unit { display: flex; align-items: center; gap: 6px; }
.tn-unit > .tn-input { flex: 1 1 auto; min-width: 0; }
.tn-unit-text { font-size: 12px; opacity: .6; flex: none; }

/* 颜色行：色板 + 文本框 + 色块，三者始终在同一行。 */
.tn-color-row { display: flex; align-items: center; gap: 8px; }
.tn-swatch {
  width: 30px; height: 30px; flex: none; padding: 0; cursor: pointer;
  border-radius: 6px; overflow: hidden; background: none;
  border: 1px solid var(--dsh-border, rgba(128,128,128,.3));
}
/* 原生取色器在 Safari/Chromium 里有内边距与圆角，抹平它才能和文本框等高。 */
.tn-swatch input {
  width: 150%; height: 150%; margin: -25%; padding: 0; border: none;
  cursor: pointer; background: none;
}
.tn-color-code { flex: 1 1 auto; min-width: 0; }
.tn-color-dot {
  width: 10px; height: 10px; flex: none; border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, .18);
}

/* 预览按钮用次级样式，避免和「发送测试」抢注意力。 */
.tn-btn-ghost {
  padding: 7px 14px; font-size: 12.5px; font-family: inherit; color: inherit;
  background: transparent; border-radius: 6px; cursor: pointer; flex: none;
  white-space: nowrap; border: 1px solid var(--dsh-border, rgba(128,128,128,.35));
}
.tn-btn-ghost:hover { background: rgba(128, 128, 128, .1); }
.tn-btn-ghost:disabled { opacity: .55; cursor: default; }

/* ── 闪动覆层 ──────────────────────────────────────────────────── */

/* 铺满整个框架、盖在所有面板之上，但不吃任何鼠标事件：
   闪 18 次的过程中用户照样能点按钮、能打字。 */
.tn-flash-veil {
  position: absolute; inset: 0; z-index: 60;
  pointer-events: none; display: none;
  /* 颜色由内联样式给出，这里是兜底 */
  background-color: #22c55e;
}

/* 一次「闪动」= 白 → 指定色 → 淡出 的一个完整周期。
   次数 × 周期时长 = 总时长，两个数字都由 Host 的配置算好后内联下发。 */
@keyframes tn-flash-cycle {
  0%   { opacity: 0; }
  22%  { opacity: ${FLASH_PEAK}; }
  50%  { opacity: ${FLASH_PEAK}; }
  88%  { opacity: ${FLASH_PEAK}; }
  100% { opacity: 0; }
}

.tn-flash-veil.on {
  display: block;
  animation-name: tn-flash-cycle;
  animation-timing-function: ease-in-out;
  animation-fill-mode: both;
}

/* 系统开启了「减少动态效果」就不闪，只留一层短暂的静态罩子。
   硬闪对前庭敏感人群不友好，这个让步比「照配置闪」更重要。 */
@media (prefers-reduced-motion: reduce) {
  .tn-flash-veil.on {
    animation: none;
    opacity: ${FLASH_PEAK * 0.49};
  }
}
`

    /* ---------------------------- 小工具 ---------------------------- */

    function useStyles() {
      useEffect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', 'dsh-task-notify')
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, [])
    }

    async function callApi(path, init) {
      const response = await fetch(API + path, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        ...init,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    /* ---------------------------- 控件 ---------------------------- */

    /**
     * 闪动覆层。
     *
     * 只渲染一层 absolute + inset:0 的罩子，不碰 document.body、不改主题
     * 变量、不替换任何宿主节点——这是 UI 插件里唯一安全的全屏画法：
     * 宿主自己切主题、切字号时不会有东西和它打架。
     *
     * 播放结束后把状态清掉，罩子回到 display:none，而不是留一个透明的
     * 全屏节点在页面上（那会白白拦下一次布局计算，也让调试时到处是
     * 没有内容的 div）。
     */
    function FlashVeil({ store }) {
      const [spec, setSpec] = useState(null)

      useEffect(() => {
        let timer
        const unsubscribe = store.subscribe(next => {
          if (next === null) {
            setSpec(null)
            return
          }
          if (timer !== undefined) clearTimeout(timer)
          setSpec(next)
          // 用 element 的动画结束事件更准，但 overlay 可能被快捷切换面板
          // 暂时移出文档（动画不推进、也就不会触发），定时器才有兜底。
          timer = setTimeout(() => setSpec(null), next.periodMs * next.flashes + 120)
        })
        return () => {
          unsubscribe()
          if (timer !== undefined) clearTimeout(timer)
        }
      }, [store])

      return h('div', {
        // key 里带上每次都不同的标记：同一次闪动不重挂，新的闪动强制重挂，
        // 否则正在播放的动画不会重启，第二次闪动会被静默吞掉。
        key: spec === null ? 'idle' : spec.key,
        className: spec === null ? 'tn-flash-veil' : 'tn-flash-veil on',
        'aria-hidden': 'true',
        style:
          spec === null
            ? undefined
            : {
                backgroundColor: spec.color,
                animationDuration: `${spec.periodMs}ms`,
                animationIterationCount: String(spec.flashes),
              },
      })
    }

    function Toggle({ label, checked, onChange, disabled }) {
      return h(
        'label',
        { className: 'tn-row', style: { cursor: disabled ? 'default' : 'pointer' } },
        h('input', {
          type: 'checkbox',
          checked: checked === true,
          disabled,
          onChange: event => onChange(event.target.checked),
        }),
        h('span', { className: 'tn-label' }, label),
      )
    }

    function Field({ label, value, placeholder, onCommit, disabled }) {
      const [draft, setDraft] = useState(value ?? '')
      useEffect(() => {
        setDraft(value ?? '')
      }, [value])
      return h(
        'div',
        { className: 'tn-field' },
        h('span', { className: 'tn-label' }, label),
        h('input', {
          className: 'tn-input',
          value: draft,
          placeholder: placeholder ?? '',
          disabled,
          spellCheck: false,
          onChange: event => setDraft(event.target.value),
          onBlur: () => {
            if (draft !== (value ?? '')) onCommit(draft.trim())
          },
          onKeyDown: event => {
            if (event.key === 'Enter') event.currentTarget.blur()
          },
        }),
      )
    }

    /**
     * 数字输入：失焦或回车才提交，与文本框行为一致。
     *
     * 不在每个按键上提交——用户从 18 改到 40 会路过 1、4，中间那些值
     * 每一个都触发一次写盘 + 插件 reconcile，等于让整台机器跟着手抖。
     */
    function NumberField({ label, value, min, max, suffix, unitText, onCommit, disabled }) {
      const [draft, setDraft] = useState(String(value ?? ''))
      useEffect(() => {
        setDraft(String(value ?? ''))
      }, [value])

      const commit = () => {
        const parsed = Number(draft)
        if (!Number.isFinite(parsed)) {
          // 输入的不是数字：退回已保存的值，而不是把 NaN 写进配置。
          setDraft(String(value ?? ''))
          return
        }
        const next = Math.min(max, Math.max(min, Math.round(parsed)))
        setDraft(String(next))
        if (next !== value) onCommit(next)
      }

      return h(
        'div',
        { className: 'tn-field' },
        h('span', { className: 'tn-label' }, label),
        h(
          'div',
          { className: 'tn-unit' },
          h('input', {
            className: 'tn-input',
            type: 'number',
            inputMode: 'numeric',
            min,
            max,
            value: draft,
            disabled,
            onChange: event => setDraft(event.target.value),
            onBlur: commit,
            onKeyDown: event => {
              if (event.key === 'Enter') event.currentTarget.blur()
            },
          }),
          h('span', { className: 'tn-unit-text' }, unitText ?? `${min}–${max}${suffix ?? ''}`),
        ),
      )
    }

    /**
     * 颜色：原生色板 + 手填色值，两条路都要能走通。
     *
     * 色板只认取色器自己的格式，所以 `rgb(...)` 这类手填值会先折算成
     * 十六进制再喂给它；而文本框保留用户原样输入，存下去的是校验过的原文。
     */
    function ColorField({ value, onCommit, disabled }) {
      const [draft, setDraft] = useState(value ?? DEFAULT_COLOR)
      useEffect(() => {
        setDraft(value ?? DEFAULT_COLOR)
      }, [value])

      const valid = COLOR_SHAPES.some(shape => shape.test(draft.trim()))
      const shown = valid ? draft.trim() : DEFAULT_COLOR

      const commit = text => {
        const next = normalizeColor(text)
        setDraft(next)
        if (next !== value) onCommit(next)
      }

      return h(
        'div',
        { className: 'tn-field' },
        h('span', { className: 'tn-label' }, '闪动颜色'),
        h(
          'div',
          { className: 'tn-color-row' },
          h(
            'label',
            { className: 'tn-swatch', title: '点开取色器' },
            h('input', {
              type: 'color',
              value: toHexForPicker(shown),
              disabled,
              'aria-label': '闪动颜色',
              onChange: event => commit(event.target.value),
            }),
          ),
          h('input', {
            className: 'tn-input tn-color-code',
            value: draft,
            disabled,
            spellCheck: false,
            placeholder: '#22c55e 或 rgb(34,197,94)',
            'aria-invalid': valid ? undefined : 'true',
            onChange: event => setDraft(event.target.value),
            onBlur: () => commit(draft),
            onKeyDown: event => {
              if (event.key === 'Enter') event.currentTarget.blur()
            },
          }),
          h('span', {
            className: 'tn-color-dot',
            style: { background: valid ? shown : 'transparent' },
            'aria-hidden': 'true',
          }),
        ),
        valid
          ? null
          : h('p', { className: 'tn-hint', style: { marginBottom: 0 } },
              '认不出的颜色，保存时会回落到 #22c55e。支持 #rgb / #rrggbb / rgb() / hsl()。'),
      )
    }

    /* -------------------------- 设置页面 -------------------------- */

    function SettingsPage(props) {
      useStyles()
      const flashStore = props?.flashStore
      const [settings, setSettings] = useState(null)
      const [error, setError] = useState('')
      const [saving, setSaving] = useState(false)
      const [saveMsg, setSaveMsg] = useState('')
      const [testing, setTesting] = useState(false)
      const [testMsg, setTestMsg] = useState('')
      const [previewing, setPreviewing] = useState(false)
      const [previewMsg, setPreviewMsg] = useState('')

      const load = useCallback(async () => {
        try {
          const data = await callApi('/settings')
          setSettings(data.settings ?? {})
          setError('')
        } catch (e) {
          setError(`读取配置失败：${e.message}`)
        }
      }, [])

      useEffect(() => {
        void load()
      }, [load])

      /** 按 path 写一个字段，服务端返回新配置。 */
      const setPath = useCallback(
        async (path, value) => {
          setSaving(true)
          setSaveMsg('保存中…')
          try {
            const data = await callApi('/settings', {
              method: 'POST',
              body: JSON.stringify({ path, value }),
            })
            setSettings(data.settings ?? settings)
            setSaveMsg('已保存，立即生效')
          } catch (e) {
            setSaveMsg(`保存失败：${e.message}`)
          } finally {
            setSaving(false)
          }
        },
        [settings],
      )

      const runTest = useCallback(async () => {
        setTesting(true)
        setTestMsg('')
        try {
          const data = await callApi('/test', { method: 'POST' })
          const list = Array.isArray(data.results) ? data.results : []
          if (list.length === 0) {
            setTestMsg('没有已启用的渠道')
          } else {
            const failed = list.filter(entry => !entry.ok)
            setTestMsg(
              failed.length === 0
                ? `${list.length} 个渠道均发送成功`
                : failed.map(entry => `${entry.channel}：${entry.detail ?? '失败'}`).join('；'),
            )
          }
        } catch (e) {
          setTestMsg(`测试失败：${e.message}`)
        } finally {
          setTesting(false)
        }
      }, [])

      /**
       * 「闪一下试试」：把当前编辑中的次数 / 时长 / 颜色交给 Host 广播。
       *
       * 带上未保存的值是有意的——用户调完想先看一眼效果再决定要不要留，
       * 逼他先保存会让这个按钮只对已经点过保存的人有用。
       */
      const runPreview = useCallback(async () => {
        setPreviewing(true)
        setPreviewMsg('')
        try {
          const data = await callApi('/flash', {
            method: 'POST',
            body: JSON.stringify({ inApp: settings?.inApp ?? {} }),
          })
          setPreviewMsg(
            data?.viewers > 0 ? '已发送，看屏幕' : '没有页面连着通知流（刷新页面后再试）',
          )
        } catch (e) {
          setPreviewMsg(`预览失败：${e.message}`)
        } finally {
          setPreviewing(false)
        }
      }, [settings])

      if (error !== '') {
        return h(
          'div',
          { className: 'tn-card' },
          h('p', { className: 'tn-title' }, '任务完成通知'),
          h('p', { className: 'tn-status tn-bad' }, error),
        )
      }

      if (settings === null) {
        return h(
          'div',
          { className: 'tn-card' },
          h('p', { className: 'tn-title' }, '任务完成通知'),
          h('p', { className: 'tn-sub' }, '读取配置中…'),
        )
      }

      const channels = settings.channels ?? {}
      const wecom = channels.wecom ?? {}
      const feishu = channels.feishu ?? {}
      const dingtalk = channels.dingtalk ?? {}
      const wechat = channels.wechat ?? {}

      const readyCount = [
        wecom.enabled && wecom.webhook,
        feishu.enabled && feishu.webhook,
        dingtalk.enabled && dingtalk.webhook,
        wechat.enabled && (wechat.serverchanSendKey || wechat.wxpusherAppToken),
      ].filter(Boolean).length

      const inApp = settings.inApp ?? {}
      const inAppEnabled = inApp.enabled === true
      const inAppFlashes = inApp.flashes ?? LIMITS.flashes.fallback
      const inAppSeconds = inApp.durationSeconds ?? LIMITS.seconds.fallback
      const inAppPeriod = Math.max(16, Math.round((inAppSeconds * 1000) / inAppFlashes))

      /**
       * DSH 内部通知那块卡片。
       *
       * 「子代理」开关放在这里也有理由：闪屏是整台机器的，子代理回合结束时
       * 闪一下比发一条群消息更合适，两者用同一个「要不要理会子代理」的开关，
       * 而不是再给闪屏单独发明一个。
       */
      const inAppBlock = h(
        'div',
        { className: 'tn-block' },
        h(
          'div',
          { className: 'tn-head' },
          h('span', { className: 'tn-name' }, 'DSH 内部通知'),
          h(
            'span',
            { className: `tn-badge${inAppEnabled ? ' on' : ''}` },
            inAppEnabled ? '已开启' : '未开启',
          ),
        ),
        h(
          'p',
          { className: 'tn-hint' },
          '回合结束时不看手机也能知道：整个程序背景在白色与所选颜色之间闪动。'
            + '与上面的群机器人完全独立，不需要填任何 Webhook。',
        ),
        h(Toggle, {
          label: '启用 DSH 内部通知（背景闪动）',
          checked: inAppEnabled,
          disabled: saving,
          onChange: value => setPath(['inApp', 'enabled'], value),
        }),
        h(
          'div',
          { className: 'tn-grid' },
          h(NumberField, {
            label: '闪动次数',
            value: inAppFlashes,
            min: LIMITS.flashes.min,
            max: LIMITS.flashes.max,
            unitText: `次（${LIMITS.flashes.min}–${LIMITS.flashes.max}）`,
            disabled: saving,
            onCommit: value => setPath(['inApp', 'flashes'], value),
          }),
          h(NumberField, {
            label: '闪动时长',
            value: inAppSeconds,
            min: LIMITS.seconds.min,
            max: LIMITS.seconds.max,
            unitText: `秒（${LIMITS.seconds.min}–${LIMITS.seconds.max}）`,
            disabled: saving,
            onCommit: value => setPath(['inApp', 'durationSeconds'], value),
          }),
        ),
        h(ColorField, {
          value: normalizeColor(inApp.color),
          disabled: saving,
          onCommit: value => setPath(['inApp', 'color'], value),
        }),
        // 把「次数 × 时长」换算成人能验证的一句话：不然用户永远不知道
        // 「6 秒 18 次」合到一起是快还是慢。
        h(
          'p',
          { className: 'tn-hint' },
          `合计 ${inAppSeconds} 秒内闪 ${inAppFlashes} 次，每 ${inAppPeriod} 毫秒一个明暗周期`
            + `（彩色约 ${Math.max(1, Math.round(inAppPeriod / 2))} 毫秒、白色约 ${Math.max(1, Math.round(inAppPeriod / 2))} 毫秒）。`
            + '次数越多、时长越短，看起来越快。',
        ),
        h(
          'div',
          { className: 'tn-row-split' },
          h(
            'button',
            { className: 'tn-btn-ghost', onClick: runPreview, disabled: previewing },
            previewing ? '闪动中…' : '闪一下试试',
          ),
          previewMsg !== '' &&
            h(
              'span',
              {
                className: `tn-status${previewMsg.startsWith('已发送') ? ' tn-ok' : ' tn-warn'}`,
                style: { marginTop: 0 },
              },
              previewMsg,
            ),
        ),
      )

      const channelBlock = (name, kind, cfg, ready, hint, fields) =>
        h(
          'div',
          { className: 'tn-block' },
          h(
            'div',
            { className: 'tn-head' },
            h('span', { className: 'tn-name' }, name),
            h(
              'span',
              { className: `tn-badge${ready ? ' on' : ''}` },
              ready ? '已就绪' : '未启用',
            ),
          ),
          h('p', { className: 'tn-hint' }, hint),
          h(Toggle, {
            label: `启用${name}`,
            checked: cfg.enabled === true,
            disabled: saving,
            onChange: value => setPath(['channels', kind, 'enabled'], value),
          }),
          ...fields.map(([key, label, placeholder]) =>
            h(Field, {
              key,
              label,
              value: cfg[key] ?? '',
              placeholder,
              disabled: saving,
              onCommit: value => setPath(['channels', kind, key], value),
            }),
          ),
        )

      return h(
        'div',
        { className: 'tn-card' },
        // 标题与副标题独占一行，不参与任何水平挤压。
        h(
          'div',
          { className: 'tn-header' },
          h('p', { className: 'tn-title' }, '任务完成通知'),
          h(
            'p',
            { className: 'tn-sub' },
            '每个回合结束后，把任务概要、耗时与 token 消耗推送到群机器人。',
            readyCount > 0 ? ` 当前 ${readyCount} 个渠道就绪。` : ' 当前没有可用渠道。',
          ),
        ),

        h(Toggle, {
          label: '启用通知',
          checked: settings.enabled !== false,
          disabled: saving,
          onChange: value => setPath(['enabled'], value),
        }),

        // ── DSH 内部通知 ────────────────────────────────────────────
        // 位置就是红框那一块：紧接「启用通知」，在「子代理」行之前。
        // 它和上面的群机器人开关是两条独立的腿：本机闪动不需要任何 Webhook。
        inAppBlock,

        // 「子代理」这一行左侧是开关、右侧是发送测试按钮。
        // 按钮 white-space: nowrap + flex: none，四个字不折行、不被压窄。
        h(
          'div',
          { className: 'tn-row-split' },
          h(Toggle, {
            label: '子代理会话也通知（默认关，避免刷屏）',
            checked: settings.notifySubagents === true,
            disabled: saving,
            onChange: value => setPath(['notifySubagents'], value),
          }),
          h(
            'button',
            { className: 'tn-btn', onClick: runTest, disabled: testing },
            testing ? '发送中…' : '发送测试',
          ),
        ),

        // 顺序按实际使用频率排：飞书、钉钉在前，企业微信与微信在后。
        channelBlock(
          '飞书',
          'feishu',
          feishu,
          Boolean(feishu.enabled && feishu.webhook),
          '群 → 设置 → 群机器人 → 添加 → 自定义机器人 → 复制 Webhook；开了签名校验就把密钥填上。',
          [
            ['webhook', 'Webhook 地址', 'https://open.feishu.cn/open-apis/bot/v2/hook/...'],
            ['secret', '签名密钥（可选）', '未开启签名校验则留空'],
          ],
        ),
        channelBlock(
          '钉钉',
          'dingtalk',
          dingtalk,
          Boolean(dingtalk.enabled && dingtalk.webhook),
          '群 → 智能群助手 → 添加机器人 → 自定义 → 复制 Webhook。'
            + '若安全设置选了「加签」，把密钥一并填上；选了「自定义关键词」则不用。',
          [
            ['webhook', 'Webhook 地址', 'https://oapi.dingtalk.com/robot/send?access_token=...'],
            ['secret', '加签密钥（选了加签才填）', 'SEC...'],
          ],
        ),
        channelBlock(
          '企业微信',
          'wecom',
          wecom,
          Boolean(wecom.enabled && wecom.webhook),
          '群 → 群机器人 → 添加机器人 → 创建 → 复制 Webhook 地址。',
          [['webhook', 'Webhook 地址', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...']],
        ),
        channelBlock(
          '微信',
          'wechat',
          wechat,
          Boolean(wechat.enabled && (wechat.serverchanSendKey || wechat.wxpusherAppToken)),
          '微信不开放第三方直接推送到个人号，需经服务号中转。个人主体无法自建服务号，所以用服务商通道：Server酱或 WxPusher。',
          [
            ['serverchanSendKey', 'Server酱 SendKey', 'SCT... 或 sctp...'],
            ['wxpusherAppToken', '或 WxPusher appToken', 'AT_...'],
          ],
        ),

        saveMsg !== '' &&
          h(
            'div',
            {
              className: `tn-status ${saveMsg.startsWith('已保存') ? 'tn-ok' : saveMsg === '保存中…' ? 'tn-warn' : 'tn-bad'}`,
            },
            saveMsg,
          ),
        testMsg !== '' &&
          h(
            'div',
            { className: `tn-status ${testMsg.includes('成功') ? 'tn-ok' : 'tn-bad'}` },
            testMsg,
          ),
      )
    }

    /* ---------------------------- 插件体 ---------------------------- */

    const inject = ['slots', 'locale']

    /**
     * 闪动状态存在工厂作用域里，而不是某个组件的 state。
     *
     * 原因很直接：闪动必须能在用户**没打开设置页**的时候发生。订阅一旦绑在
     * 设置页组件上，关掉设置面板就等于关掉了通知——而「人不在看设置页」
     * 恰恰是这个功能最常见的使用场景。
     */
    const flashStore = createFlashStore()

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'task-notify: dictionaries')

      // 事件流只开一条，跟着插件的生命周期开合。
      ctx.effect(() => subscribeFlashStream(flashStore), 'task-notify: flash stream')

      // settings.section 是设置页里的一个分区；id 决定它的命名空间，
      // order 决定排序（our-free-model 用 35）。
      //
      // 设置页与闪动覆层共享同一个 store，所以「设置页里点预览」和
      // 「回合结束时自动闪」走的是同一条链路，效果不会分叉。
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'task-notify',
            order: 36,
            label: () => t('nav'),
            locale: NS,
          },
          props => h(SettingsPage, { ...props, flashStore }),
        ),
      )

      // shell.overlay 是框架级的浮层：盖在所有列之上、在它们的滚动容器之外，
      // 而且这一层默认不吃鼠标事件。这正是「全屏闪一下但不挡操作」需要的座位。
      // 用自家 id，不与宿主已有的 file-drag.feedback / workspace.toast 争格。
      ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register(
          { name: 'shell.overlay', id: 'task-notify.flash', order: 90 },
          () => h(FlashVeil, { store: flashStore }),
        ),
      )
    }

    exports.inject = inject
    exports.apply = apply
    exports.name = 'task-notify'
    return module.exports
  },
})

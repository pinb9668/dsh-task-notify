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

    /* -------------------------- 设置页面 -------------------------- */

    function SettingsPage() {
      useStyles()
      const [settings, setSettings] = useState(null)
      const [error, setError] = useState('')
      const [saving, setSaving] = useState(false)
      const [saveMsg, setSaveMsg] = useState('')
      const [testing, setTesting] = useState(false)
      const [testMsg, setTestMsg] = useState('')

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

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'task-notify: dictionaries')

      // settings.section 是设置页里的一个分区；id 决定它的命名空间，
      // order 决定排序（our-free-model 用 35）。
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'task-notify',
            order: 36,
            label: () => t('nav'),
            locale: NS,
          },
          SettingsPage,
        ),
      )
    }

    exports.inject = inject
    exports.apply = apply
    exports.name = 'task-notify'
    return module.exports
  },
})

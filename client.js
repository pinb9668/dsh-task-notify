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

    /**
     * 设置侧栏的插件图标（128×128 PNG，内联成 data URL）。
     *
     * DSH 的图标元数据（`meta.icon`）只由**插件管理器**读取渲染；设置页侧栏
     * 走另一个 slot —— `settings.section.icon`，它不读 Host 的 meta，需要
     * 插件自己注册一个组件。客户端也拿不到 Host 侧的 base64（那是另一个
     * 进程算的），所以这里自己带一份。约 4 KB 换侧栏里能一眼认出，值得。
     */
    const NAV_ICON = 'data:image/png;base64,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'

    /** 同源 API 前缀，必须与 index.js 的路由一致。 */
    const API = '/api/task-notify'

    const DICT = {
      // 导航名必须同时覆盖「网关」和「通知」：侧栏里紧挨着还有
      // dsh-task-notify 的「任务完成通知」，只写「DSH 大模型网关」的话，
      // 用户想「不再收到通知」时只会点那一页，在这里永远找不到开关。
      zh: {
        nav: 'TaskNotify',
        title: 'TaskNotify',
        loading: '读取配置中…',
        retry: '重试',
        loadFailed: '读取配置失败：{message}',

        // 网关状态条

        // 副标题
        
        subtitle: '每个回合结束后，把任务概要、耗时与 token 消耗推送到群机器人。',
        globalOffHint: ' 总开关已关：以下设置暂不生效。',
        noChannelHint: ' 当前没有可用渠道。',
        readyCountHint: ' 当前 {count} 个渠道就绪。',
        readyCountHint: ' 当前 {count} 个渠道就绪。',

        // 顶栏
        enableNotify: '启用通知',
        enableSound: '开启声音通知',
        enableSoundTip: '任务结束时响一声提示音。默认关——声音比视觉打扰强得多，需要时再开',
        showSkills: '显示技能',
        showSkillsTip: '取自 skill 工具自己声明的名称，准确；没用技能时不显示',
        showPlugins: '显示插件',
        showPluginsTip: '默认关。DSH 的工具注册不记录归属插件，这里按工具名约定反推，插件改版换了工具名可能漏报或报错',
        sending: '发送中…',
        sendTest: '发送测试',

        // Star 按钮
        star: '★ 点个 star 吧',
        starring: '★ 处理中…',
        starTip: '用本机 GitHub 凭据给这个仓库点星，然后打开仓库页',
        starAlready: '这个仓库你之前已经点过了，谢谢！',
        starDone: '已用「{source}」点星，谢谢！',
        starSourceLocal: '本机凭据',
        starFailed: '点星失败',

        // 触发源
        sessionTurn: 'DSH 会话回合结束',
        sessionTurnHint: '本机 agent 的回合结束时触发（含界面闪动）。',
        reasons: '通知这些结局',
        reasonsBadge: '{selected} / {total} 已选',
        reasonsHint: '默认只报完成、失败、被阻塞。至少保留一项，否则永远不会通知。',
        reasonsKeepOne: '至少要保留一个结局，否则永远不会通知。',

        // 结局名
        reasonCompleted: '完成',
        reasonError: '失败',
        reasonBlocked: '被阻塞',
        reasonMaxTokens: '超长截断',
        reasonAborted: '被中止',
        unitSeconds: '秒',
        unitTimes: '次',

        // 内部通知
        inAppName: 'DSH 内部通知',
        inAppOn: '已开启',
        inAppOff: '未开启',
        inAppConfiguredOff: '已配置，但总开关关闭',
        inAppHint: '回合结束时整个程序背景闪动，与群机器人独立、无需 Webhook。',
        inAppEnable: '启用 DSH 内部通知',
        flashing: '闪动中…',
        tryFlash: '闪一下试试',
        playing: '播放中…',
        trySound: '试听声音',
        flashesLabel: '次数',
        secondsLabel: '时长',
        colorLabel: '颜色',
        colorPicker: '点开取色器',
        colorAria: '闪动颜色',
        colorCodeAria: '闪动颜色色值',
        flashSummary: '{seconds} 秒内 {flashes} 次，每次约 {period} 毫秒',
        soundTestFailed: '试听失败：{message}',
        unknownReason: '未知原因',
        soundSent: '已发送提示音；没听到的话先点一下页面（浏览器要一次交互才能出声）',
        noViewer: '没有页面连着通知流（刷新页面后再试）',

        // 通道卡片
        ready: '已就绪',
        missingWebhook: '缺少 Webhook',
        notEnabled: '未启用',
        enableChannel: '启用{name}',
        needWechatCred: '还差凭据：Server酱 SendKey 或 WxPusher appToken 填一个才会发送。',
        needWebhook: '还差 Webhook 地址：填好后才会发送。',
        testing: '发送中…',
        noChannelToSend: '没有已启用的渠道',
        testAllOk: '{count} 个渠道均发送成功',
        testFailedItem: '{channel}：{detail}',
        testFailed: '测试失败：{message}',

        saving: '保存中…',
        saveOk: '已保存，立即生效',
        savePartial: '已生效，但写入文件失败：{error}（重开 DSH 后会丢失）',
        saveFailed: '保存失败：{message}',

        // 实验标签
        expSuffix: '（实验功能）',

        // 渠道名
        chFeishu: '飞书',
        chDingtalk: '钉钉',
        chWecom: '企业微信',
        chWechat: '微信',
        chTelegram: 'Telegram',
        chSlack: 'Slack',
        chDiscord: 'Discord',
        chQq: 'QQ 机器人',
        chEmail: '邮件（SMTP）',

        // 渠道说明
        hintFeishu: '群 → 设置 → 群机器人 → 添加 → 自定义机器人 → 复制 Webhook；开了签名校验就把密钥填上。',
        hintDingtalk: '群 → 智能群助手 → 添加机器人 → 自定义 → 复制 Webhook。若安全设置选了「加签」，把密钥一并填上；选了「自定义关键词」则不用。',
        hintWecom: '群 → 群机器人 → 添加机器人 → 创建 → 复制 Webhook 地址。',
        hintWechat: '微信不开放第三方直接推送到个人号，需经服务号中转。个人主体无法自建服务号，所以用服务商通道：Server酱或 WxPusher。',
        hintTelegram: '找 @BotFather 建机器人拿 token；chatId 可以是你的用户 id 或群 id（负数）。',
        hintSlack: '两种方式二选一：Incoming Webhook 最简单；或填 Bot Token + Channel（如 C0123456789）。',
        hintDiscord: '频道设置 → 整合 → Webhook → 新建 → 复制 URL。通知不会触发 @ 提醒。',
        hintQq: '需在 QQ 开放平台注册机器人。目标二选一：单聊填 openid，群聊填 groupOpenid。',
        hintEmail: '发件服务器 + 应用专用密码（多数邮箱需先在设置里开「SMTP 服务」并生成授权码，不要用登录密码）。',

        // 字段标签
        fWebhook: 'Webhook 地址',
        fSecret: '签名密钥（可选）',
        fSecretEmpty: '未开启签名校验则留空',
        fSignSecret: '加签密钥（选了加签才填）',
        fServerchan: 'Server酱 SendKey',
        fWxpusher: '或 WxPusher appToken',
        fBotToken: 'Bot Token',
        fChatId: 'Chat ID',
        fSlackWebhook: 'Incoming Webhook（方式一）',
        fSlackToken: 'Bot Token（方式二）',
        fChannelId: 'Channel id（配方式二）',
        fAppId: 'AppID',
        fAppSecret: 'AppSecret',
        fOpenid: 'openid（单聊）',
        fGroupOpenid: 'groupOpenid（群聊）',
        fSmtpHost: 'SMTP 服务器',
        fSmtpUser: '发件账号',
        fSmtpPass: '授权码 / 密码',
        fSmtpTo: '收件地址',

        // 占位符
        phWebhookFeishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
        phWebhookDingtalk: 'https://oapi.dingtalk.com/robot/send?access_token=...',
        phWebhookWecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
        phServerchan: 'SCT... 或 sctp...',
        phWxpusher: 'AT_...',
        phBotToken: '123456:ABC-DEF...',
        phChatId: '你的用户 id 或 -1001234567890',
        phSlackWebhook: 'https://hooks.slack.com/services/...',
        phSlackToken: 'xoxb-...',
        phChannelId: 'C0123456789',
        phAppId: '102xxxxxx',
        phAppSecret: '机器人密钥',
        phOpenid: '留空则用群聊',
        phGroupOpenid: '群会话 id',
        phSmtpHost: 'smtp.qq.com',
        phEmail: 'you@example.com',
        phSmtpPass: '应用专用密码',
      },
      en: {
        nav: 'TaskNotify',
        title: 'Task completion notifier',
        loading: 'Loading configuration…',
        retry: 'Retry',
        loadFailed: 'Could not read configuration: {message}',

        
        subtitle: 'After each turn ends, pushes a task summary, elapsed time and token usage to a group bot.',
        globalOffHint: ' Master switch is off: the settings below are inactive.',
        noChannelHint: ' No channel is ready.',
        readyCountHint: ' {count} channels ready.',
        readyCountHint: ' {count} channels ready.',

        enableNotify: 'Enable notifications',
        enableSound: 'Play a sound',
        enableSoundTip: 'Plays a chime when a task ends. Off by default — sound is far more intrusive than a visual cue.',
        showSkills: 'Show skills',
        showSkillsTip: 'Taken from the name each skill call declares, so it is accurate; hidden when no skill was used',
        showPlugins: 'Show plugins',
        showPluginsTip: 'Off by default. DSH does not record which plugin registered a tool, so this is inferred from tool names; a plugin rename can miss or misreport',
        sending: 'Sending…',
        sendTest: 'Send test',

        star: '★ Star this repo',
        starring: '★ Working…',
        starTip: 'Star this repository using this machine’s GitHub credentials, then open the repo page',
        starAlready: 'You already starred this repository — thank you!',
        starDone: 'Starred using “{source}” — thank you!',
        starSourceLocal: 'local credentials',
        starFailed: 'Could not star',
        sessionTurn: 'DSH session turn ended',
        sessionTurnHint: 'Fires when a local agent turn ends (including the on-screen flash).',
        reasons: 'Notify for these outcomes',
        reasonsBadge: '{selected} / {total} selected',
        reasonsHint: 'Completed, failed and blocked are on by default. Keep at least one, or nothing is ever sent.',
        reasonsKeepOne: 'Keep at least one outcome, or nothing will ever be sent.',

        reasonCompleted: 'Completed',
        reasonError: 'Failed',
        reasonBlocked: 'Blocked',
        reasonMaxTokens: 'Truncated',
        reasonAborted: 'Aborted',
        unitSeconds: 's',
        unitTimes: '×',

        inAppName: 'DSH in-app notification',
        inAppOn: 'On',
        inAppOff: 'Off',
        inAppConfiguredOff: 'Configured, master switch off',
        inAppHint: 'Flashes the whole window when a turn ends; independent of group bots and needs no webhook.',
        inAppEnable: 'Enable in-app notification',
        flashing: 'Flashing…',
        tryFlash: 'Preview flash',
        playing: 'Playing…',
        trySound: 'Preview sound',
        flashesLabel: 'Flashes',
        secondsLabel: 'Duration',
        colorLabel: 'Colour',
        colorPicker: 'Open the colour picker',
        colorAria: 'Flash colour',
        colorCodeAria: 'Flash colour value',
        flashSummary: '{flashes} flashes in {seconds}s, about {period} ms each',
        soundTestFailed: 'Preview failed: {message}',
        unknownReason: 'unknown reason',
        soundSent: 'Chime sent. If you did not hear it, click the page once — browsers need one interaction before audio plays.',
        noViewer: 'No page is connected to the notification stream (refresh and retry)',

        ready: 'Ready',
        missingWebhook: 'Webhook missing',
        notEnabled: 'Not enabled',
        enableChannel: 'Enable {name}',
        needWechatCred: 'Missing credentials: fill in either the ServerChan SendKey or the WxPusher appToken.',
        needWebhook: 'Missing webhook URL: fill it in to start sending.',
        testing: 'Sending…',
        noChannelToSend: 'No channel is enabled',
        testAllOk: 'All {count} channels sent successfully',
        testFailedItem: '{channel}: {detail}',
        testFailed: 'Test failed: {message}',

        saving: 'Saving…',
        saveOk: 'Saved and applied immediately',
        savePartial: 'Applied, but writing the file failed: {error} (it will be lost after restarting DSH)',
        saveFailed: 'Save failed: {message}',

        expSuffix: ' (experimental)',

        chFeishu: 'Feishu',
        chDingtalk: 'DingTalk',
        chWecom: 'WeCom',
        chWechat: 'WeChat',
        chTelegram: 'Telegram',
        chSlack: 'Slack',
        chDiscord: 'Discord',
        chQq: 'QQ bot',
        chEmail: 'Email (SMTP)',

        hintFeishu: 'Group → Settings → Group bots → Add → Custom bot → copy the webhook. Fill in the secret if signature verification is on.',
        hintDingtalk: 'Group assistant → Add bot → Custom → copy the webhook. Add the secret if signing is enabled; not needed for keyword security.',
        hintWecom: 'Group settings → Group bots → Add bot → Create → copy the webhook URL.',
        hintWechat: 'WeChat does not allow third parties to push to personal accounts; a service account relay is required. Individuals cannot register one, so this uses a provider: ServerChan or WxPusher.',
        hintTelegram: 'Create a bot with @BotFather to get a token; chatId is your user id or a group id (negative).',
        hintSlack: 'Pick one: an Incoming Webhook is simplest, or fill in a Bot Token plus Channel (e.g. C0123456789).',
        hintDiscord: 'Channel settings → Integrations → Webhooks → New → copy the URL. Notifications never trigger @ mentions.',
        hintQq: 'Register a bot on the QQ open platform. Pick one target: openid for direct messages, groupOpenid for groups.',
        hintEmail: 'Sender server plus an app-specific password (most providers require enabling SMTP and generating an auth code; do not use your login password).',

        fWebhook: 'Webhook URL',
        fSecret: 'Signing secret (optional)',
        fSecretEmpty: 'Leave empty if signature verification is off',
        fSignSecret: 'Signing secret (only with signing enabled)',
        fServerchan: 'ServerChan SendKey',
        fWxpusher: 'or WxPusher appToken',
        fBotToken: 'Bot Token',
        fChatId: 'Chat ID',
        fSlackWebhook: 'Incoming Webhook (option 1)',
        fSlackToken: 'Bot Token (option 2)',
        fChannelId: 'Channel id (with option 2)',
        fAppId: 'AppID',
        fAppSecret: 'AppSecret',
        fOpenid: 'openid (direct message)',
        fGroupOpenid: 'groupOpenid (group)',
        fSmtpHost: 'SMTP server',
        fSmtpUser: 'Sender account',
        fSmtpPass: 'Auth code / password',
        fSmtpTo: 'Recipient',

        phWebhookFeishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
        phWebhookDingtalk: 'https://oapi.dingtalk.com/robot/send?access_token=...',
        phWebhookWecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
        phServerchan: 'SCT... or sctp...',
        phWxpusher: 'AT_...',
        phBotToken: '123456:ABC-DEF...',
        phChatId: 'your user id or -1001234567890',
        phSlackWebhook: 'https://hooks.slack.com/services/...',
        phSlackToken: 'xoxb-...',
        phChannelId: 'C0123456789',
        phAppId: '102xxxxxx',
        phAppSecret: 'bot secret',
        phOpenid: 'leave empty to use the group',
        phGroupOpenid: 'group session id',
        phSmtpHost: 'smtp.qq.com',
        phEmail: 'you@example.com',
        phSmtpPass: 'app-specific password',
      },
    }

    /**
     * 当前的翻译函数，由 `apply()` 在语言变化时重绑。
     *
     * 挂成模块级而不是组件参数：Toggle/Field 等是从 SettingsPage 里调用的
     * 纯展示组件，一层层传 `t` 只会让签名噪声变大，漏传一处就是一处硬编码。
     */
    let t = (key, vars) => {
      const template = DICT.zh[key] ?? key
      return String(template).replace(/\{(\w+)\}/g, (whole, name) =>
        vars?.[name] === undefined ? whole : String(vars[name]))
    }

    /** 按当前 locale 重绑翻译函数。 */
    function bindTranslator(active) {
      const dict = DICT[normalizeLang(active)] ?? DICT.en
      t = (key, vars) => {
        const template = dict[key] ?? key
        return String(template).replace(/\{(\w+)\}/g, (whole, name) =>
          vars?.[name] === undefined ? whole : String(vars[name]))
      }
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
     * 与 Host 侧 src/i18n.js 的 normalizeLang 同构。
     *
     * 客户端与 Host 是两个隔离的模块环境（client.js 走浏览器模块表，
     * 不能 import Host 的文件）。两份实现必须一致，否则会出现「界面中文、
     * 通知英文」这种对不上的情况。
     */
    const SUPPORTED_LANGS = ['zh', 'en']
    function normalizeLang(raw) {
      const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
      if (value === '') return 'zh'
      const primary = value.split(/[-_]/)[0]
      return SUPPORTED_LANGS.includes(primary) ? primary : 'en'
    }

    /**
     * 结局的取值与中文名。
     *
     * key 必须与 Host 侧 index.js 的 REASON_CHOICES / DEFAULT_REASONS 一致——
     * 那边只有 key，这里补上给人看的字。
     */
    /**
     * 结局列表：key 固定，**文案在渲染时才算**。
     *
     * 写成模块级常量数组、元素里直接调 `t(...)` 是不行的——那在插件加载时
     * 求值一次，而翻译函数要 `apply()` 之后才绑定语言。结果切英文时这几个
     * 勾选框仍是中文，而其它文案都变了，看起来像漏翻。
     *
     * 与 @morgan9668/dsh-llm-gateway 同一处修复。
     */
    const reasonLabels = () => [
      ['completed', t('reasonCompleted')],
      ['error', t('reasonError')],
      ['blocked', t('reasonBlocked')],
      ['max-tokens', t('reasonMaxTokens')],
      ['aborted', t('reasonAborted')],
    ]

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

    /* ---------------------------- 声音 ---------------------------- */

    /**
     * 用 Web Audio 合成一声提示音，而不是内置一个 mp3。
     *
     * 三个理由：插件包里多一个音频文件就要考虑许可与加载路径；合成音不需要
     * 网络请求，不会因为资源没取到而静默失败；音色写在代码里，改起来是改数字。
     *
     * 与 @morgan9668/dsh-llm-gateway 的 client.js 保持同一套实现。
     *
     * 浏览器要求音频由用户手势解锁：没解锁前 play 返回 false，由调用方如实
     * 提示，不假装响了。
     */
    const AUDIO = { context: null }

    function ensureAudioContext() {
      if (AUDIO.context !== null) return AUDIO.context
      const Ctor = globalThis.AudioContext ?? globalThis.webkitAudioContext
      if (typeof Ctor !== 'function') return null
      try {
        AUDIO.context = new Ctor()
      } catch {
        return null
      }
      return AUDIO.context
    }

    /** 在用户第一次交互时解锁音频。返回清理函数。 */
    function unlockAudioOnGesture() {
      const types = ['pointerdown', 'keydown']
      const unlock = () => {
        const ctx = ensureAudioContext()
        if (ctx !== null) void ctx.resume?.().catch(() => {})
        for (const type of types) document.removeEventListener(type, unlock, true)
      }
      for (const type of types) document.addEventListener(type, unlock, true)
      return () => {
        for (const type of types) document.removeEventListener(type, unlock, true)
      }
    }

    /** 播一声提示音；返回是否真的响了。 */
    function playChime(volume) {
      const ctx = ensureAudioContext()
      if (ctx === null) return false
      if (ctx.state !== 'running') {
        void ctx.resume?.().catch(() => {})
        return false
      }
      const gainValue = Math.min(1, Math.max(0.05, Number(volume) || 0.5))
      const now = ctx.currentTime
      // 两个音：先高后低，短暂重叠出「叮咚」。
      const notes = [
        { freq: 880, start: 0, duration: 0.16 },
        { freq: 660, start: 0.14, duration: 0.22 },
      ]
      try {
        for (const note of notes) {
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          osc.type = 'sine'
          osc.frequency.value = note.freq
          gain.gain.setValueAtTime(0.0001, now + note.start)
          gain.gain.exponentialRampToValueAtTime(gainValue, now + note.start + 0.02)
          gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration)
          osc.connect(gain).connect(ctx.destination)
          osc.start(now + note.start)
          osc.stop(now + note.start + note.duration + 0.02)
        }
        return true
      } catch {
        return false
      }
    }

    /**
     * 把提示事件流接上：闪动与声音共用一条 SSE，走不同的事件名。
     *
     * 断线处理照抄 dsh-our-free-model 的做法并保留同样的理由：EventSource
     * 默认无限重连会一直占着连接池，所以连续失败到上限先关掉，再按退避
     * （30s 起、翻倍、封顶 5 分钟）重开——永久关闭会让闪屏在宿主重启或
     * 休眠之后整体静默失效，而只有刷新页面才能救回来。
     */
    function subscribeFlashStream(store, onSound) {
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
        source.addEventListener('sound', event => {
          errors = 0
          try {
            onSound?.(JSON.parse(event.data))
          } catch {
            /* 坏帧丢掉，不出声不影响主流程 */
          }
        })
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

/* 顶栏：总开关 + 子代理 + 发送测试 三个轻量控件同一行。
   勾选贴左、按钮贴右，中间的勾选跟着一起靠左排；
   窄到放不下时 wrap，按钮仍留在最后一行不至被压扁。 */
.tn-toolbar {
  display: flex; align-items: center; flex-wrap: wrap;
  gap: 10px 22px; margin: 0 0 10px;
}
.tn-toolbar > .tn-row { margin-bottom: 0; flex: none; }
/* 按钮推到最右：auto 外边距比 space-between 稳——横排时它吃掉所有余量，
   折行后也仍然是右对齐，不会忽然跑到中间去。 */
.tn-toolbar > .tn-btn { margin-left: auto; }

/* 结局勾选：一行排开，窄侧栏自动折行。 */
.tn-sources { display: flex; flex-wrap: wrap; gap: 4px 18px; }

/* ── DSH 内部通知 ──────────────────────────────────────────────── */

/* 三项配置并排一行：次数 / 时长 / 颜色。
   每段自带标签与单位，靠 gap 分隔而不是各自的 margin——
   否则三列之间会是一段一段的空白，凑不齐一条直线。
   允许 wrap 只是窄侧栏下的兜底，正常宽度下它们始终在一行。 */
.tn-controls {
  display: flex; align-items: center; flex-wrap: wrap;
  gap: 8px 18px; margin: 0 0 2px;
}
.tn-seg { display: flex; align-items: center; gap: 6px; flex: none; }
.tn-seg > .tn-label {
  display: inline-block; margin: 0; font-size: 12px; opacity: .72;
  white-space: nowrap; flex: none;
}
/* 数字框只要放得下两位数的宽度，再宽就只是在挤颜色那一列。 */
.tn-num { width: 56px; flex: none; text-align: center; padding: 6px 8px; }
.tn-seg-text { font-size: 12px; opacity: .6; flex: none; }

/* 颜色一格：色板 + 手填值，宽度固定，保证和左边两段一条基线。 */
.tn-swatch {
  width: 26px; height: 26px; flex: none; padding: 0; cursor: pointer;
  border-radius: 5px; overflow: hidden; background: none;
  border: 1px solid var(--dsh-border, rgba(128,128,128,.3));
}
/* 原生取色器在 Safari/Chromium 里有内边距与圆角，抹平它才能和文本框等高。 */
.tn-swatch input {
  width: 150%; height: 150%; margin: -25%; padding: 0; border: none;
  cursor: pointer; background: none;
}
.tn-color-code { width: 104px; flex: none; padding: 6px 8px; }

/* 预览按钮用次级样式，避免和「发送测试」抢注意力。 */
.tn-btn-ghost {
  padding: 5px 12px; font-size: 12.5px; font-family: inherit; color: inherit;
  background: transparent; border-radius: 6px; cursor: pointer; flex: none;
  white-space: nowrap; border: 1px solid var(--dsh-border, rgba(128,128,128,.35));
}
.tn-btn-ghost:hover { background: rgba(128, 128, 128, .1); }
.tn-btn-ghost:disabled { opacity: .55; cursor: default; }

/* 「点个 star 吧」：唯一需要主动吸引注意的按钮，所以用渐变而不是幽灵样式。
   渐变的选色有两条约束：
     · 浅色与深色主题下都要成立——纯蓝白在浅色背景上会糊掉，所以从偏亮的
       蓝过渡到偏深的紫，两端都有足够对比，白字始终读得清；
     · 不能和主按钮的品牌蓝撞色，所以避开单一品牌色，用双色渐变。
   悬停时推一下渐变位置，比换颜色更省事，也不会在深色主题下突然变亮。
   与 @morgan9668/dsh-llm-gateway 的 .lg-btn-star 保持同一套取值。 */
.tn-btn-star {
  padding: 6px 14px; font-size: 12.5px; font-family: inherit; font-weight: 600;
  color: #fff; cursor: pointer; flex: none; white-space: nowrap;
  border: none; border-radius: 8px;
  /* 三个停靠点都实测过：白字对比度 5.17 / 6.29 / 5.70，全部达 WCAG AA(4.5)。
     更浅的蓝紫（#4f8cff → #a855f7）只有 3.2–4.4，白字会读不清。 */
  background-image: linear-gradient(135deg, #2563eb 0%, #4f46e5 55%, #7c3aed 100%);
  background-size: 160% 160%;
  background-position: 0% 50%;
  box-shadow: 0 1px 6px rgba(37, 99, 235, .35);
  transition: background-position .25s ease, box-shadow .25s ease, transform .12s ease;
}
.tn-btn-star:hover {
  background-position: 100% 50%;
  box-shadow: 0 2px 10px rgba(79, 70, 229, .45);
}
.tn-btn-star:active { transform: translateY(1px); }
.tn-btn-star:disabled { opacity: .6; cursor: default; transform: none; }
@media (prefers-reduced-motion: reduce) {
  .tn-btn-star { transition: box-shadow .2s ease; }
  .tn-btn-star:active { transform: none; }
}

/* 开关行右侧的小状态字：跟按钮同高，不额外占一行。 */
.tn-inline-status { font-size: 12px; white-space: nowrap; flex: none; margin: 0; }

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

    /**
     * 勾选行。
     *
     * `title` 是给「说明太长、一行放不下」的场合用的：文案留在原地但收短，
     * 完整解释挂在悬停上。挤进 toolbar 的开关都走这条路。
     */
    function Toggle({ label, checked, onChange, disabled, title }) {
      return h(
        'label',
        {
          className: 'tn-row',
          title: title ?? undefined,
          style: { cursor: disabled ? 'default' : 'pointer' },
        },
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
     * 数字输入：标签在左、框在右，整段并排塞进一行。
     *
     * 失焦或回车才提交，与文本框行为一致。不在每个按键上提交——用户从
     * 18 改到 40 会路过 1、4，中间每个值都触发一次写盘 + 插件 reconcile，
     * 等于让整台机器跟着手抖。
     */
    function NumberField({ label, value, min, max, unitText, onCommit, disabled }) {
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
        { className: 'tn-seg' },
        h('span', { className: 'tn-label' }, label),
        h('input', {
          className: 'tn-input tn-num',
          type: 'number',
          inputMode: 'numeric',
          min,
          max,
          value: draft,
          disabled,
          'aria-label': label,
          onChange: event => setDraft(event.target.value),
          onBlur: commit,
          onKeyDown: event => {
            if (event.key === 'Enter') event.currentTarget.blur()
          },
        }),
        // 单位写死在这里、范围收进 title：一行里放不下「次（1–60）」这种长后缀，
        // 但悬停能看到完整边界，范围信息不算丢。
        h('span', { className: 'tn-seg-text', title: `${min}–${max}` }, unitText),
      )
    }

    /**
     * 颜色：原生色板 + 手填色值，并排一行。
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
        { className: 'tn-seg' },
        h('span', { className: 'tn-label' }, t('colorLabel')),
        h(
          'label',
          { className: 'tn-swatch', title: t('colorPicker') },
          h('input', {
            type: 'color',
            value: toHexForPicker(shown),
            disabled,
            'aria-label': t('colorAria'),
            onChange: event => commit(event.target.value),
          }),
        ),
        h('input', {
          className: 'tn-input tn-color-code',
          value: draft,
          disabled,
          spellCheck: false,
          placeholder: '#22c55e',
          'aria-label': t('colorCodeAria'),
          'aria-invalid': valid ? undefined : 'true',
          // 认不出时描红边框：一行里没地方放一行错误文案，边框是最省的提示。
          style: valid ? undefined : { borderColor: 'var(--dsw-alias-state-error-primary, #d64545)' },
          onChange: event => setDraft(event.target.value),
          onBlur: () => commit(draft),
          onKeyDown: event => {
            if (event.key === 'Enter') event.currentTarget.blur()
          },
        }),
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
      const [soundTesting, setSoundTesting] = useState(false)
      const [soundMsg, setSoundMsg] = useState('')
      const [starring, setStarring] = useState(false)
      const [starMsg, setStarMsg] = useState('')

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
          setSaveMsg(t('saving'))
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
            setTestMsg(t('noChannelToSend'))
          } else {
            const failed = list.filter(entry => !entry.ok)
            setTestMsg(
              failed.length === 0
                ? `${list.length} 个渠道均发送成功`
                : failed.map(entry => `${entry.channel}：${entry.detail ?? t('reasonError')}`).join('；'),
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
            data?.viewers > 0 ? t('flashSent') : t('noViewer'),
          )
        } catch (e) {
          setPreviewMsg(`预览失败：${e.message}`)
        } finally {
          setPreviewing(false)
        }
      }, [settings])

      /**
       * 「试听声音」：让页面响一声。
       *
       * 和闪动预览同理——用户站在设置页上，需要先听到才知道该不该开。
       * 它不看开关状态，也不落盘。
       */
      /**
       * 「点个 star」：让 Host 用本机 GitHub 凭据点星，然后打开仓库页。
       *
       * 顺序：先点星、再开页面。反过来的话新标签页会抢走焦点，用户看不到
       * 「已点过 / 已点上 / 失败」这些回执。无论成功与否都打开页面——用户
       * 至少还能自己点那个 Star 按钮。
       */
      const runStar = useCallback(async () => {
        setStarring(true)
        setStarMsg('')
        try {
          const data = await callApi('/star', { method: 'POST' })
          if (data?.already) setStarMsg(t('starAlready'))
          else if (data?.ok) setStarMsg(`已用「${data.source ?? t('starSourceLocal')}」点星，谢谢！`)
          else setStarMsg(data?.detail ?? t('starFailed'))
        } catch (e) {
          setStarMsg(`点星失败：${e.message}`)
        } finally {
          setStarring(false)
          try {
            window.open('https://github.com/pinb9668/dsh-task-notify', '_blank', 'noopener')
          } catch {
            /* 弹窗被拦截就算了，回执里已经有结论 */
          }
        }
      }, [])

      const runSoundTest = useCallback(async () => {
        setSoundTesting(true)
        setSoundMsg('')
        try {
          const data = await callApi('/sound', {
            method: 'POST',
            body: JSON.stringify({ sound: { volume: settings?.sound?.volume ?? 0.5 } }),
          })
          setSoundMsg(
            data?.viewers
                // 真正是否出声由页面决定，这里如实说「已发送」并提示解锁条件。
              ? t('soundSent')
              : t('noViewer'),
          )
        } catch (e) {
          setSoundMsg(`试听失败：${e.message}`)
        } finally {
          setSoundTesting(false)
        }
      }, [settings])

      if (error !== '') {
        return h(
          'div',
          { className: 'tn-card' },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
            h('p', { className: 'tn-title', style: { flex: '1 1 auto', minWidth: 0, margin: 0 } }, t('title')),
            h(
              'button',
              {
                className: 'tn-btn-star',
                onClick: runStar,
                disabled: starring,
                title: t('starTip'),
              },
              starring ? t('starring') : t('star'),
            ),
          ),
          h('p', { className: 'tn-status tn-bad' }, error),
        )
      }

      if (settings === null) {
        return h(
          'div',
          { className: 'tn-card' },
          h('p', { className: 'tn-title' }, t('title')),
          h('p', { className: 'tn-sub' }, t('loading')),
        )
      }

      const channels = settings.channels ?? {}
      const wecom = channels.wecom ?? {}
      const feishu = channels.feishu ?? {}
      const dingtalk = channels.dingtalk ?? {}
      const wechat = channels.wechat ?? {}
      const telegram = channels.telegram ?? {}
      const slack = channels.slack ?? {}
      const discord = channels.discord ?? {}
      const qq = channels.qq ?? {}
      const email = channels.email ?? {}

      const readyCount = [
        wecom.enabled && wecom.webhook,
        feishu.enabled && feishu.webhook,
        dingtalk.enabled && dingtalk.webhook,
        wechat.enabled && (wechat.serverchanSendKey || wechat.wxpusherAppToken),
        telegram.enabled && telegram.botToken && telegram.chatId,
        slack.enabled && (slack.webhook || (slack.botToken && slack.channel)),
        discord.enabled && discord.webhook,
        qq.enabled && qq.appId && qq.appSecret && (qq.openid || qq.groupOpenid),
        email.enabled && email.host && email.user && email.pass && email.to,
      ].filter(Boolean).length

      const inApp = settings.inApp ?? {}
      const inAppEnabled = inApp.enabled === true
      const inAppFlashes = inApp.flashes ?? LIMITS.flashes.fallback
      const inAppSeconds = inApp.durationSeconds ?? LIMITS.seconds.fallback
      const inAppPeriod = Math.max(16, Math.round((inAppSeconds * 1000) / inAppFlashes))

      /**
       * DSH 内部通知那块卡片，压到最小高度。
       *
       * 结构从上到下只有三行：
       *   1. 标题 + 已开启徽标
       *   2. 一句话说明（压缩成一行）
       *   3. 勾选 + 右侧「闪一下试试」+ 右侧状态字
       *   4. 次数 / 时长 / 颜色 三项并排一行
       * 换算说明只留最短的一句，放在最底下，不占额外段落。
       */
      const inAppBlock = h(
        'div',
        { className: 'tn-block' },
        h(
          'div',
          { className: 'tn-head', style: { marginBottom: 0 } },
          h('span', { className: 'tn-name' }, t('inAppName')),
          h(
            'span',
            { className: `tn-badge${inAppEnabled ? ' on' : ''}` },
            inAppEnabled ? t('inAppOn') : '未开启',
          ),
        ),
        // 说明与控件之间几乎不留白：这段文字是解释，不是内容。
        h(
          'p',
          { className: 'tn-hint', style: { margin: '2px 0 8px' } },
          t('inAppHint'),
        ),
        // 勾选在左，预览按钮贴右——省掉单独一行。
        h(
          'div',
          { className: 'tn-row-split', style: { marginBottom: 10 } },
          h(Toggle, {
            label: t('inAppEnable'),
            checked: inAppEnabled,
            disabled: saving,
            onChange: value => setPath(['inApp', 'enabled'], value),
          }),
          h(
            'button',
            { className: 'tn-btn-ghost', onClick: runPreview, disabled: previewing },
            previewing ? t('flashing') : t('tryFlash'),
          ),
          h(
            'button',
            { className: 'tn-btn-ghost', onClick: runSoundTest, disabled: soundTesting },
            soundTesting ? t('playing') : t('trySound'),
          ),
        ),
        soundMsg !== '' && h('p', { className: 'tn-hint', style: { margin: '0 0 8px' } }, soundMsg),
        // 三项并排一行。
        h(
          'div',
          { className: 'tn-controls' },
          h(NumberField, {
            label: t('flashesLabel'),
            value: inAppFlashes,
            min: LIMITS.flashes.min,
            max: LIMITS.flashes.max,
            unitText: t('unitTimes'),
            disabled: saving,
            onCommit: value => setPath(['inApp', 'flashes'], value),
          }),
          h(NumberField, {
            label: t('secondsLabel'),
            value: inAppSeconds,
            min: LIMITS.seconds.min,
            max: LIMITS.seconds.max,
            unitText: t('unitSeconds'),
            disabled: saving,
            onCommit: value => setPath(['inApp', 'durationSeconds'], value),
          }),
          h(ColorField, {
            value: normalizeColor(inApp.color),
            disabled: saving,
            onCommit: value => setPath(['inApp', 'color'], value),
          }),
        ),
        // 预览结果与换算说明共用最后一行：有结果就先说结果。
        h(
          'p',
          { className: 'tn-hint', style: { margin: '6px 0 0' } },
          previewMsg !== ''
            ? previewMsg
            : t('flashSummary', { seconds: inAppSeconds, flashes: inAppFlashes, period: inAppPeriod }),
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
              ready ? t('ready') : t('notEnabled'),
            ),
          ),
          h('p', { className: 'tn-hint' }, hint),
          h(Toggle, {
            label: t('enableChannel', { name }),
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
          // 标题行：左边标题，右边「点个 star 吧」。
          // 注意：这个按钮必须在**正常渲染**这条分支里。上一版只加进了
          // `if (error !== '')` 的错误分支，于是配置读得到时按钮根本不出现
          // ——那正是「设置页看不到按钮」的原因。
          h(
            'div',
            { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
            h('p', { className: 'tn-title', style: { flex: '1 1 auto', minWidth: 0, margin: 0 } }, t('title')),
            h(
              'button',
              {
                className: 'tn-btn-star',
                onClick: runStar,
                disabled: starring,
                title: t('starTip'),
              },
              starring ? t('starring') : t('star'),
            ),
          ),
          h(
            'p',
            { className: 'tn-sub' },
            t('subtitle'),
            readyCount > 0 ? t('readyCountHint', { count: readyCount }) : t('noChannelHint'),
          ),
        ),

        // ── 顶栏：总开关 + 子代理 + 发送测试 ──────────────────────
        // 三个轻量控件并在一行：总开关在左，子代理勾选居中，测试按钮贴右。
        // 它们原本各占一行、中间还夹着整块 DSH 内部通知，读起来像「子代理」
        // 属于下面那个块；合并到一行之后，层级关系才和实际一致——
        // 这三个都是「全局」开关，不属于任何一个渠道卡片。
        //
        // 按钮 white-space: nowrap + flex: none，四个字不折行、不被压窄。
        h(
          'div',
          { className: 'tn-toolbar' },
          h(Toggle, {
            label: t('enableNotify'),
            checked: settings.enabled !== false,
            disabled: saving,
            onChange: value => setPath(['enabled'], value),
          }),
          // 「子代理会话也通知」换成「开启声音通知」：前者默认关、几乎没人开，
          // 而「任务结束了给我响一声」是更常见的诉求。
          h(Toggle, {
            label: t('enableSound'),
            title: t('enableSoundTip'),
            checked: settings.sound?.enabled === true,
            disabled: saving,
            onChange: value => setPath(['sound', 'enabled'], value),
          }),
          // 与 @morgan9668/dsh-llm-gateway 的设置页保持同样的两个开关、同样的
          // 默认值：两个插件可能装在同一个 profile 里，同一个「显示技能」在
          // 两边一个开一个关，用户会以为是 bug。
          h(Toggle, {
            label: t('showSkills'),
            title: t('showSkillsTip'),
            checked: settings.showSkills !== false,
            disabled: saving,
            onChange: value => setPath(['showSkills'], value),
          }),
          h(Toggle, {
            label: t('showPlugins'),
            // 这是全插件唯一靠推断的字段，必须讲清楚，不能让人以为它是
            // DSH 报出来的事实。
            title: t('showPluginsTip'),
            checked: settings.showPlugins === true,
            disabled: saving,
            onChange: value => setPath(['showPlugins'], value),
          }),
          h(
            'button',
            { className: 'tn-btn', onClick: runTest, disabled: testing },
            testing ? t('sending') : t('sendTest'),
          ),
        ),

        // ── 通知哪些结局 ────────────────────────────────────────────
        // Host 侧一直有这个字段、也一直按它过滤，但页面里没有控件。于是
        // 「我明明开着，被打断的那个任务却没收到通知」完全无从下手——
        // 用户不会想到去翻 YAML 才知道 aborted 默认不在名单里。
        h(
          'div',
          { className: 'tn-block' },
          h(
            'div',
            { className: 'tn-head' },
            h('span', { className: 'tn-name' }, t('reasons')),
            h(
              'span',
              { className: 'tn-badge' },
              t('reasonsBadge', { selected: (Array.isArray(settings.reasons) ? settings.reasons : []).length, total: reasonLabels().length }),
            ),
          ),
          h('p', { className: 'tn-hint' }, t('reasonsHint')),
          h(
            'div',
            { className: 'tn-sources' },
            ...reasonLabels().map(([key, label]) =>
              h(Toggle, {
                key,
                label,
                checked: Array.isArray(settings.reasons) && settings.reasons.includes(key),
                disabled: saving,
                onChange: value => {
                  const current = Array.isArray(settings.reasons) ? settings.reasons : []
                  const next = value
                    ? [...current.filter(k => k !== key), key]
                    : current.filter(k => k !== key)
                  // 一个都不留会让插件永远不通知、又不报错——比报错更难查。
                  // Host 侧空数组会回落成默认值，这里也挡住并给出提示。
                  if (next.length === 0) {
                    setSaveMsg(t('reasonsKeepOne'))
                    return
                  }
                  setPath(['reasons'], next)
                },
              }),
            ),
          ),
        ),

        // ── DSH 内部通知 ────────────────────────────────────────────
        // 紧接顶栏，在渠道列表之前。它和上面的群机器人开关是两条独立的腿：
        // 本机闪动不需要任何 Webhook。
        inAppBlock,

        // 顺序按实际使用频率排：飞书、钉钉在前，企业微信与微信在后。
        channelBlock(
          t('chFeishu'),
          'feishu',
          feishu,
          Boolean(feishu.enabled && feishu.webhook),
          t('hintFeishu'),
          [
            ['webhook', t('fWebhook'), 'https://open.feishu.cn/open-apis/bot/v2/hook/...'],
            ['secret', t('fSecret'), t('fSecretEmpty')],
          ],
        ),
        channelBlock(
          t('chDingtalk'),
          'dingtalk',
          dingtalk,
          Boolean(dingtalk.enabled && dingtalk.webhook),
          t('hintDingtalk'),
          [
            ['webhook', t('fWebhook'), 'https://oapi.dingtalk.com/robot/send?access_token=...'],
            ['secret', t('fSignSecret'), 'SEC...'],
          ],
        ),
        channelBlock(
          t('chWecom') + t('expSuffix'),
          'wecom',
          wecom,
          Boolean(wecom.enabled && wecom.webhook),
          t('hintWecom'),
          [['webhook', t('fWebhook'), 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...']],
        ),
        channelBlock(
          t('chWechat') + t('expSuffix'),
          'wechat',
          wechat,
          Boolean(wechat.enabled && (wechat.serverchanSendKey || wechat.wxpusherAppToken)),
          t('hintWechat'),
          [
            ['serverchanSendKey', t('fServerchan'), t('phServerchan')],
            ['wxpusherAppToken', t('fWxpusher'), t('phWxpusher')],
          ],
        ),

        channelBlock(
          t('chTelegram') + t('expSuffix'),
          'telegram',
          telegram,
          Boolean(telegram.enabled && telegram.botToken && telegram.chatId),
          t('hintTelegram'),
          [
            ['botToken', t('fBotToken'), t('phBotToken')],
            ['chatId', t('fChatId'), t('phChatId')],
          ],
        ),
        channelBlock(
          t('chSlack') + t('expSuffix'),
          'slack',
          slack,
          Boolean(slack.enabled && (slack.webhook || (slack.botToken && slack.channel))),
          t('hintSlack'),
          [
            ['webhook', t('fSlackWebhook'), 'https://hooks.slack.com/services/...'],
            ['botToken', t('fSlackToken'), 'xoxb-...'],
            ['channel', t('fChannelId'), 'C0123456789'],
          ],
        ),
        channelBlock(
          t('chDiscord') + t('expSuffix'),
          'discord',
          discord,
          Boolean(discord.enabled && discord.webhook),
          t('hintDiscord'),
          [['webhook', t('fWebhook'), 'https://discord.com/api/webhooks/...']],
        ),
        channelBlock(
          t('chQq') + t('expSuffix'),
          'qq',
          qq,
          Boolean(qq.enabled && qq.appId && qq.appSecret && (qq.openid || qq.groupOpenid)),
          t('hintQq'),
          [
            ['appId', 'AppID', '102xxxxxx'],
            ['appSecret', 'AppSecret', t('phAppSecret')],
            ['openid', t('fOpenid'), t('phOpenid')],
            ['groupOpenid', t('fGroupOpenid'), t('phGroupOpenid')],
          ],
        ),
        channelBlock(
          t('chEmail') + t('expSuffix'),
          'email',
          email,
          Boolean(email.enabled && email.host && email.user && email.pass && email.to),
          t('hintEmail'),
          [
            ['host', t('fSmtpHost'), 'smtp.qq.com'],
            ['user', t('fSmtpUser'), 'you@example.com'],
            ['pass', t('fSmtpPass'), t('phSmtpPass')],
            ['to', t('fSmtpTo'), 'you@example.com'],
          ],
        ),

        starMsg !== '' && h(
          'p',
          { className: 'tn-hint', role: 'status', style: { margin: '0 0 8px' } },
          starMsg,
        ),
        saveMsg !== '' &&
          h(
            'div',
            {
              className: `tn-status ${saveMsg.startsWith(t('saveOk')) ? 'tn-ok' : saveMsg === t('saving') ? 'tn-warn' : 'tn-bad'}`,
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

    /** 上一次同步给 Host 的语言，避免重复写盘。 */
    let lastSyncedLang = null

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      /**
       * 注册词表 + 绑定翻译。
       *
       * 注意不能写 `const t = ctx.locale.bind(NS)`：那会遮蔽模块级的 `t`，
       * 而设置页正是在模块级作用域里调用它的——之前这个遮蔽让「界面文案
       * 跟随语言」静默失效，设置页用的仍是硬编码中文。
       */
      ctx.effect(() => {
        const dispose = ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en })
        const refresh = () => {
          try {
            bindTranslator(ctx.locale.getLocale()?.active)
          } catch {
            /* 拿不到就保持当前绑定 */
          }
        }
        refresh()
        const unsubscribe = ctx.locale.subscribe?.(refresh)
        return () => {
          try { unsubscribe?.() } catch { /* 已注销 */ }
          try { dispose?.() } catch { /* 已注销 */ }
        }
      }, 'task-notify: dictionaries')

      /**
       * 把当前界面语言同步给 Host。
       *
       * 通知正文由 Host 渲染，而语言偏好只存在浏览器侧——Host 的
       * `settings` 服务里没有这一项。所以只能由这里写进配置。
       *
       * 只在值真的变了时才写：语言切换低频，但订阅会在每次 dictionary
       * 注册时也触发，不加判断会反复写盘。
       */
      ctx.effect(() => {
        const sync = (locale) => {
          const active = typeof locale === 'string' ? locale : locale?.active
          const lang = normalizeLang(active)
          if (lastSyncedLang === lang) return
          lastSyncedLang = lang
          void callApi('/settings', {
            method: 'POST',
            body: JSON.stringify({ path: ['lang'], value: lang }),
          }).catch(() => {})
        }
        try {
          sync(ctx.locale.getLocale())
        } catch {
          /* 拿不到就等下一次变化 */
        }
        const unsubscribe = ctx.locale.subscribe?.(() => {
          try {
            sync(ctx.locale.getLocale())
          } catch {
            /* 忽略 */
          }
        })
        return () => {
          try { unsubscribe?.() } catch { /* 已注销 */ }
        }
      }, 'task-notify: locale sync')

      // 事件流只开一条，跟着插件的生命周期开合。
      ctx.effect(
        () => subscribeFlashStream(flashStore, payload => {
          // 音量随事件下发；关掉开关后服务端不再发这个事件，页面自然安静。
          playChime(payload?.volume)
        }),
        'task-notify: flash stream',
      )

      // 浏览器要求音频由用户手势解锁：挂在第一次点击或按键上。
      ctx.effect(() => unlockAudioOnGesture(), 'task-notify: audio unlock')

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

      /**
       * 侧栏图标：`settings.section.icon` 用 `{ only: row.id }` 定位，
       * 所以 id 必须与上面那个 section **完全一致**。
       */
      ctx.slots.inject('settings.section.icon', () =>
        ctx.slots.register(
          { name: 'settings.section.icon', id: 'task-notify', locale: NS },
          props => h('img', {
            src: NAV_ICON,
            width: typeof props?.size === 'number' ? props.size : 16,
            height: typeof props?.size === 'number' ? props.size : 16,
            alt: '',
            style: { display: 'block', borderRadius: 4 },
          }),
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

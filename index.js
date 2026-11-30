/**
 * @morgan9668/dsh-task-notify —— 任务结束通知。
 *
 * 监听 DSH 的会话事件流，在每个回合结束时把「概要 + 耗时 + token 消耗」
 * 推送到用户配置的群机器人（企业微信 / 飞书 / 钉钉），微信通道预留。
 *
 * 三条硬约束：
 *   1. fire-and-forget —— 任何发送失败只写日志，绝不向上抛，绝不阻塞 agent。
 *   2. 不猜数据 —— token 用量只认 DSH 已提交的 `assistant/message.data.usage`；
 *      上游没给就写「未提供」，不伪造 0。
 *   3. 不给未实现的东西留假象 —— 微信通道没有凭据时如实回报「未配置」。
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import z from '@deepseek-ai/schemastery';

import { isChannelReady, sendToChannel } from './src/channels.js';
import { renderNotification, statusBadge } from './src/render.js';
import { createNoticeHub } from './src/notice-hub.js';
import { starRepository } from './src/star.js';
import { createConfigStore } from './src/config-store.js';
import { normalizeLang } from './src/i18n.js';

/**
 * 不声明 inject。
 *
 * 插件唯一的挂载点是 `ctx.on('session/event')`，模型名只是锦上添花，
 * 从 `session.requestHeader()` 读，读不到就留空。声明成必需服务会让
 * 插件在缺少该服务的 profile 里停在 pending，那是自找的故障面。
 */

/**
 * 默认在这些结局下通知。
 *
 * `max-tokens`（输出被截断）默认开启：被截断的任务「看起来完成了」，但答案
 * 是半截的——这正是最需要有人看一眼的情况。用户看到通知才知道该接着让它
 * 说完，而不是以为任务已经结束。
 *
 * 与 @morgan9668/dsh-llm-gateway 的 DEFAULT_REASONS 保持一致。
 */
const DEFAULT_REASONS = ['completed', 'error', 'blocked', 'max-tokens'];

/**
 * 「点个 star」按钮调的仓库。
 *
 * 写死成常量、不接受请求参数：这个端点会拿到用户的 GitHub token，
 * 若仓库地址可由请求方指定，它就变成「用你的账号给任意仓库点星」。
 * 与 package.json 的 `repository` 保持一致（有测试守着）。
 */
const STAR_REPO = 'pinb9668/dsh-task-notify';

/**
 * DSH 内部通知（界面闪动）的取值边界。
 *
 * 这几个数字同时被三处读：Config 的校验范围、normalizeConfig 的收敛、
 * 设置页输入框的 min/max 与提示文案。放在一处导出，避免哪天改了
 * 校验却忘了改提示，出现「输入 61 次被拒绝但界面写着 60」这种事。
 */
export const IN_APP_MIN_FLASHES = 1;
export const IN_APP_MAX_FLASHES = 60;
export const IN_APP_MIN_SECONDS = 1;
export const IN_APP_MAX_SECONDS = 80;
export const DEFAULT_FLASH_FLASHES = 18;
export const DEFAULT_FLASH_SECONDS = 6;
export const DEFAULT_FLASH_COLOR = '#22c55e';

/**
 * 允许写进 CSS 的颜色形状。
 *
 * 只认十六进制和 rgb()/hsl() 函数式：这个值最终会作为
 * `background-color` 落到浏览器里，正则里的字符集刻意排除了
 * `;`、`{`、`}`、`url(`，所以拼不出第二段声明。
 * 裸的单词（`green`、`transparent`）不做白名单——写错了不会报错，
 * 只会静默不着色，那比直接回落到默认绿更难看懂。
 */
const COLOR_SHAPES = [
  /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i,
  /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/+-]+\)$/i,
];

/** 把用户填的颜色收敛成可以安全交给 CSS 的字符串。 */
export function normalizeColor(raw, fallback = DEFAULT_FLASH_COLOR) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value === '') return fallback;
  return COLOR_SHAPES.some((shape) => shape.test(value)) ? value.toLowerCase() : fallback;
}

/** 数值收敛：非数字用默认值，越界夹到边界，而不是整块退回默认。 */
const clampNumber = (value, min, max, fallback) => {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
};

/**
 * 一次闪动（彩色相位 + 白色相位）占多少毫秒。
 *
 * 语义写死在这里：**闪动次数 = 明暗切换的完整周期数**，总时长按次数均分，
 * 所以 6 秒 18 次 ≈ 每 333 毫秒一次（彩色约 167ms、白色约 167ms）。
 * 设置页把这句话原样显示出来，用户不必猜。
 */
export function flashPeriodMs(durationSeconds, flashes) {
  const seconds = clampNumber(durationSeconds, IN_APP_MIN_SECONDS, IN_APP_MAX_SECONDS, DEFAULT_FLASH_SECONDS);
  const count = Math.round(clampNumber(flashes, IN_APP_MIN_FLASHES, IN_APP_MAX_FLASHES, DEFAULT_FLASH_FLASHES));
  return Math.round((seconds * 1000) / count);
}

/**
 * 声音通知的配置收敛。
 *
 * 音量下限钳在 0.05：调到 0 却显示「已开启」会让人以为坏了——静音应该用
 * 开关而不是音量。
 */
export function normalizeSound(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const numeric = typeof source.volume === 'number' ? source.volume : Number(source.volume);
  const volume = Number.isFinite(numeric) ? Math.min(1, Math.max(0.05, numeric)) : 0.5;
  return { enabled: source.enabled === true, volume };
}

/** DSH 内部通知的配置收敛。 */
export function normalizeInApp(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: source.enabled === true,
    flashes: Math.round(
      clampNumber(source.flashes, IN_APP_MIN_FLASHES, IN_APP_MAX_FLASHES, DEFAULT_FLASH_FLASHES),
    ),
    durationSeconds: Math.round(
      clampNumber(source.durationSeconds, IN_APP_MIN_SECONDS, IN_APP_MAX_SECONDS, DEFAULT_FLASH_SECONDS),
    ),
    color: normalizeColor(source.color),
  };
}

/**
 * 从事件里取它自己的时间戳。
 *
 * DSH 提交的每条会话事件都带 `time`（毫秒）。这个值有两条硬性好处：
 *   · 不受插件重启影响 —— 插件每次 reconcile 都会重新 apply，
 *     内存里记住的「回合开始时刻」随之清零；
 *   · 与日志里其它事件同一个时钟，算出来的差值和 DSH 自己显示的一致。
 *
 * 只在 `time` 缺失或不是有限数时退回调用方给的兜底值（通常是 Date.now()）。
 */
export function eventTime(event, fallback) {
  const time = event?.time;
  return typeof time === 'number' && Number.isFinite(time) && time > 0 ? time : fallback;
}

/**
 * 从会话事件日志里算某一回合的耗时。
 *
 * 取**同一 turn 号**的 turn/start 与 turn/end 两条事件的时间差。这是跨
 * 插件重启唯一可靠的算法：内存里的 Map 一重新 apply 就空了，而日志还在。
 *
 * 找不到配对、或时间戳缺失、或差值为负时返回 undefined——交给调用方决定
 * 怎么降级，而不是在这里编一个数字出来。
 */
export function turnDurationFromEvents(events, turn) {
  if (!Array.isArray(events) || events.length === 0) return undefined;
  if (!Number.isInteger(turn) || turn < 0) return undefined;

  let startTime;
  let endTime;
  // 反向扫：同一个 turn 号在日志里只应出现一次起止，从新往旧找能最快命中。
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.data?.turn !== turn) continue;
    if (event.type === 'turn/end' && endTime === undefined) {
      const time = event?.time;
      if (typeof time === 'number' && Number.isFinite(time)) endTime = time;
    } else if (event.type === 'turn/start' && startTime === undefined) {
      const time = event?.time;
      if (typeof time === 'number' && Number.isFinite(time)) startTime = time;
    }
    if (startTime !== undefined && endTime !== undefined) break;
  }

  if (startTime === undefined || endTime === undefined) return undefined;
  const duration = endTime - startTime;
  // 负值说明日志里的时钟不一致（导入的旧会话、时钟回拨），宁可不报也不报错数。
  return duration >= 0 ? duration : undefined;
}

/**
 * 读会话的完整事件日志（按发生顺序，旧 → 新）。
 *
 * DSH 的 `Session` 类上真正的读法是 `snapshotEvents(fromSeq?, toSeqExclusive?)`；
 * 更早的版本（0.1.0 / 0.1.1）只有 `events` getter。两条都要试，否则在新版
 * harness 上会静默拿到 undefined——表现就是通知里概要为空、token 未提供。
 *
 * 任何读取失败都退化成空数组：内容降级可以接受，把异常抛给 harness 不行。
 */
export function sessionEvents(session) {
  try {
    if (typeof session?.snapshotEvents === 'function') {
      const snapshot = session.snapshotEvents();
      if (Array.isArray(snapshot)) return snapshot;
    }
    if (Array.isArray(session?.events)) return session.events;
  } catch {
    /* 落到空日志 */
  }
  return [];
}

/**
 * Config 字段**故意不用** `.volatile()`。
 *
 * 这不是偷懒，是被 DSH 的实现逼出来的选择：`configEditor.edit()` 的第一件事是
 *
 *     const current = structuredClone(entry.options.config ?? {})
 *
 * 而 `.volatile()` 产出的是带 `get()` 函数的活引用对象，函数不可结构化克隆，
 * 所以配置里只要有一个 volatile 字段，`structuredClone` 就抛
 * `DataCloneError: () => v could not be cloned.`——**设置页任何写入都会失败**，
 * 表现就是「勾选框点不动、保存没反应」。
 *
 * 代价：非 volatile 字段改完要重启 DSH 才生效。这个代价可以接受，
 * 因为一个存不进去的即时生效毫无意义。
 */
export const Config = z.object({
  enabled: z.boolean().default(true),
  reasons: z.array(z.string()).default(DEFAULT_REASONS),
  notifySubagents: z.boolean().default(false),
  /**
   * 通知里是否显示「技能 / 插件」。与 @morgan9668/dsh-llm-gateway 同名同语义，
   * 两个插件的设置页因此可以一模一样。
   *
   * 技能默认开：名字取自 `skill` 工具自己的参数，准确。
   * 插件默认关：DSH 的工具注册不记录归属插件，只能靠工具名约定反推，
   * 猜错会被当成事实——让用户自己决定要不要承担这个不确定。
   */
  showSkills: z.boolean().default(true),
  showPlugins: z.boolean().default(false),
  /**
   * 声音通知：任务结束时有声提示，与界面闪动、群机器人都独立。
   * 默认关——声音比视觉打扰性强得多，由用户主动打开。
   */
  sound: z.object({
    enabled: z.boolean().default(false),
    volume: z.number().min(0.05).max(1).default(0.5),
  }),
  maxExcerptChars: z.number().min(50).max(2000).default(400),
  timeoutMs: z.number().min(1000).max(30000).default(8000),
  /**
   * DSH 内部通知：回合结束时让整个界面闪一下，不必看手机。
   * 与渠道开关完全独立——一条通知可以只闪屏、也可以只发群，还可以两边都有。
   */
  inApp: z.object({
    enabled: z.boolean().default(false),
    flashes: z.number().min(IN_APP_MIN_FLASHES).max(IN_APP_MAX_FLASHES).default(DEFAULT_FLASH_FLASHES),
    durationSeconds: z.number().min(IN_APP_MIN_SECONDS).max(IN_APP_MAX_SECONDS).default(DEFAULT_FLASH_SECONDS),
    // 这里不做正则校验：schemastery 的 pattern 会把用户正在输入的半截颜色
    // 卡在保存那一步，而 normalizeColor 已经在读取时收敛过一次了。
    color: z.string().default(DEFAULT_FLASH_COLOR),
  }),
  channels: z.object({
    wechat: z.object({
      enabled: z.boolean().default(false),
      serverchanSendKey: z.string().default(''),
      wxpusherAppToken: z.string().default(''),
    }),
    wecom: z.object({
      enabled: z.boolean().default(false),
      webhook: z.string().default(''),
    }),
    feishu: z.object({
      enabled: z.boolean().default(false),
      webhook: z.string().default(''),
      secret: z.string().default(''),
    }),
    dingtalk: z.object({
      enabled: z.boolean().default(false),
      webhook: z.string().default(''),
      secret: z.string().default(''),
    }),
  }),
}).description('任务完成通知');

/**
 * 兼容旧的调用点：字段已不再是活引用，这里直接原样返回。
 *
 * 保留这个函数而不是删掉它，是因为测试与路由都按名字调用它；
 * 删掉会让"解引用"这件事在代码里失去唯一的落点，将来有人再加
 * volatile 字段时不知道要在这里处理。
 */
export function resolveConfig(raw) {
  return raw;
}

/** 归一化配置：把 patch 里可能缺省/写错的字段收敛成可用形状。 */
export function normalizeConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const channels = config.channels && typeof config.channels === 'object' ? config.channels : {};

  const pickString = (value) => (typeof value === 'string' ? value.trim() : '');

  return {
    enabled: config.enabled !== false,
    reasons: Array.isArray(config.reasons) && config.reasons.length > 0
      ? config.reasons.filter((entry) => typeof entry === 'string')
      : DEFAULT_REASONS,
    notifySubagents: config.notifySubagents === true,
    showSkills: config.showSkills !== false,
    showPlugins: config.showPlugins === true,
    /**
     * 通知正文的语言。Host 侧拿不到浏览器的语言偏好（它存在客户端），
     * 所以由设置页在语言变化时写进配置；缺省 zh。
     */
    lang: normalizeLang(config.lang),
    sound: normalizeSound(config.sound),
    maxExcerptChars: Number.isSafeInteger(config.maxExcerptChars) && config.maxExcerptChars > 0
      ? config.maxExcerptChars
      : 400,
    timeoutMs: Number.isSafeInteger(config.timeoutMs) && config.timeoutMs > 0
      ? config.timeoutMs
      : 8000,
    inApp: normalizeInApp(config.inApp),
    channels: {
      wechat: {
        enabled: channels.wechat?.enabled === true,
        serverchanSendKey: pickString(channels.wechat?.serverchanSendKey),
        wxpusherAppToken: pickString(channels.wechat?.wxpusherAppToken),
      },
      wecom: {
        enabled: channels.wecom?.enabled === true,
        webhook: pickString(channels.wecom?.webhook),
      },
      feishu: {
        enabled: channels.feishu?.enabled === true,
        webhook: pickString(channels.feishu?.webhook),
        secret: pickString(channels.feishu?.secret),
      },
      dingtalk: {
        enabled: channels.dingtalk?.enabled === true,
        webhook: pickString(channels.dingtalk?.webhook),
        secret: pickString(channels.dingtalk?.secret),
      },
      // 以下五个与 @morgan9668/dsh-llm-gateway 同名同结构：
      // 两个插件往同一批群发消息，渠道能力不一致会让用户以为其中一个坏了。
      telegram: {
        enabled: channels.telegram?.enabled === true,
        botToken: pickString(channels.telegram?.botToken),
        chatId: pickString(channels.telegram?.chatId),
      },
      slack: {
        enabled: channels.slack?.enabled === true,
        webhook: pickString(channels.slack?.webhook),
        botToken: pickString(channels.slack?.botToken),
        channel: pickString(channels.slack?.channel),
      },
      discord: {
        enabled: channels.discord?.enabled === true,
        webhook: pickString(channels.discord?.webhook),
      },
      qq: {
        enabled: channels.qq?.enabled === true,
        appId: pickString(channels.qq?.appId),
        appSecret: pickString(channels.qq?.appSecret),
        openid: pickString(channels.qq?.openid),
        groupOpenid: pickString(channels.qq?.groupOpenid),
      },
      email: {
        enabled: channels.email?.enabled === true,
        host: pickString(channels.email?.host),
        port: Number.isInteger(channels.email?.port) ? channels.email.port : 465,
        secure: typeof channels.email?.secure === 'boolean' ? channels.email.secure : undefined,
        user: pickString(channels.email?.user),
        pass: pickString(channels.email?.pass),
        from: pickString(channels.email?.from),
        to: pickString(channels.email?.to),
      },
    },
  };
}

/** 当前真正可发送的渠道列表。 */
export function readyChannels(config) {
  const kinds = ['wecom', 'feishu', 'dingtalk', 'wechat'];
  return kinds.filter((kind) => isChannelReady(config.channels[kind], kind));
}

export function apply(ctx, rawConfig) {
  const log = (message) => {
    // 桌面端把 stderr 收进自己的日志；不依赖 ctx.logger 这个未承诺的字段。
    try {
      ctx.logger?.info?.(message);
    } catch {
      /* logger 不可用就退回 stderr */
    }
    process.stderr.write(`[task-notify] ${message}\n`);
  };

  /**
   * 每次都重新读配置，而不是在 apply 时快照成常量。
   *
   * 字段不是 volatile，所以设置页写入后不会原地改变已加载的配置对象；
   * 但每次读 `rawConfig` 仍然有意义：DSH 在 reconcile 时会更新这一层，
   * 而「读的那一刻取值」总比「加载时取一次」更接近用户刚保存的内容。
   *
   * 真正让改动生效的是 DSH 的 reconcile：普通字段会重启插件，`apply`
   * 拿到新的 config 重新挂载。这一层不需要自己缓存。
   */
  /**
   * 配置存储：独立的 JSON 文件，不写回插件 config。
   *
   * **这是本插件最严重的一个 bug 的修复**：之前设置页写的是 profile patch
   * 里本插件那一行的 config。卸载插件时那一行被删掉、重装时又从 bundle 自带
   * 的 cordis.patch.yml 重新插入默认值——用户每升级一次，所有渠道配置就
   * 丢一次。
   *
   * 落成 `~/.dsh/dsh-task-notify.json` 之后，插件怎么装卸都不碰它。
   * 文件不存在时回落到 patch 里的 config，所以老用户的既有配置照样生效，
   * 第一次在设置页保存后才迁到文件里。
   */
  const configStore = createConfigStore({
    filePath: join(homedir(), '.dsh', 'dsh-task-notify.json'),
    readPatchConfig: () => rawConfig ?? {},
    // 注入归一化函数：它就在本文件里，从 config-store.js import 会循环引用。
    normalize: normalizeConfig,
    log,
  });

  const currentConfig = () => normalizeConfig(resolveConfig(configStore.read()));

  {
    const config = currentConfig();
    if (!config.enabled) {
      log('已禁用（enabled: false），不发送任何通知，界面也不闪动');
    } else {
      const ready = readyChannels(config);
      if (ready.length === 0) {
        log('未配置任何可用渠道；插件已激活但不发送通知。请在设置里填写企业微信 / 飞书 / 钉钉的 Webhook。');
      } else {
        log(`已启用，可用渠道：${ready.join('、')}`);
      }
      if (config.inApp.enabled) {
        log(`DSH 内部通知：开，${config.inApp.flashes} 次 / ${config.inApp.durationSeconds} 秒，颜色 ${config.inApp.color}`);
      }
    }
  }

  /** 每个会话的回合开始时刻与 turn 号，用于算耗时。 */
  const turnStarts = new Map();
  /** 已发送过的事件指纹，避免同一回合重复推送。 */
  const delivered = new Set();

  /**
   * 应用内通知的推送通道。
   *
   * 它和 webServer 的关系是单向的：hub 自己不需要服务器，只有路由把它接上；
   * 没有 web 服务的 profile 里 hub 只是一个永远 size 为 0 的空对象，
   * 广播变成空转，插件照常工作。
   */
  const hub = createNoticeHub({ log });
  // 先挂 dispose 再挂路由：热重载时 cordis 按注册顺序回收，这条无论如何都会跑。
  ctx.effect?.(() => () => hub.dispose());

  const modelLabelOf = (session) => {
    try {
      const selection = session?.requestHeader?.()?.config;
      if (selection?.provider && selection?.model) return `${selection.provider}/${selection.model}`;
    } catch {
      /* 调用方折叠失败就退回空串 */
    }
    return '';
  };

  /** 把一条已渲染的消息发到当前所有可用渠道。 */
  const deliver = async (rendered) => {
    const config = currentConfig();
    if (!config.enabled) return [];
    const ready = readyChannels(config);
    if (ready.length === 0) return [];

    const results = await Promise.all(
      ready.map((kind) =>
        sendToChannel(config.channels[kind], kind, rendered, {
          timeoutMs: config.timeoutMs,
          log,
        }),
      ),
    );

    for (const result of results) {
      if (result.ok) log(`${result.channel} 通知已送达`);
      else log(`${result.channel} 通知未送达：${result.detail ?? '未知原因'}`);
    }
    return results;
  };

  const dispatch = async ({ session, events, reasonKind, durationMs, turn }) => {
    const config = currentConfig();
    const rendered = renderNotification({
      reasonKind,
      durationMs,
      events,
      // turn 由调用方显式传入。之前这里从 turnStarts 里再取一次，
      // 而调用方在 dispatch 之前已经把它删了，于是恒为 undefined，
      // 回合过滤失效 → 统计了整场会话的累计 token。
      turn,
      maxExcerptChars: config.maxExcerptChars,
      modelLabel: modelLabelOf(session),
      showSkills: config.showSkills,
      showPlugins: config.showPlugins,
      lang: config.lang,
    });

    // 先闪屏再发群：闪屏是本机的，不该等网络。deliver 里最长要等
    // timeoutMs（默认 8 秒），排在它后面会让界面延迟到那时才闪，
    // 而那时用户早就切走看别的了。
    // 闪动与声音互相独立：任意一个关掉都不影响另一个。
    emitFlash({ reasonKind, title: rendered.title });
    emitSound({ reasonKind });

    await deliver(rendered);
  };

  /**
   * 声音通知：与闪动用**两个独立事件**。
   *
   * 不并进 flash 事件里，是因为两者是独立的开关：用户可以只要声音、只要
   * 视觉，或都要。并成一个事件就得在客户端再拆，而那意味着客户端要维护
   * 一份服务端配置的副本——设置一改，已打开的页面就用旧规则继续响。
   *
   * 开关状态不随事件下发开关本身：关掉之后服务端根本不发这个事件。
   * 音量随事件下发，客户端不必自己读配置。
   */
  const emitSound = ({ reasonKind } = {}) => {
    const config = currentConfig();
    if (!config.enabled || config.sound.enabled !== true) return 0;
    return hub.emit('sound', {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      volume: config.sound.volume,
      reasonKind: reasonKind ?? '',
      badge: statusBadge(reasonKind),
      at: Date.now(),
    });
  };

  /**
   * 把一条闪动事件推给所有打开的页面。
   *
   * 返回送达的页面数：设置页的「预览到 N 个页面」直接用它，
   * 一个页面都没连着时用户看到的是 0，而不是一个假装成功的提示。
   */
  const emitFlash = ({ reasonKind, title } = {}) => {
    const config = currentConfig();
    if (!config.enabled || !config.inApp.enabled) return 0;
    const { flashes, durationSeconds, color } = config.inApp;
    return hub.emit('flash', {
      // 每个事件带自己的 id：页面据此去重，EventSource 断线重连可能重发
      // 最后一段帧，没有 id 就会把同一次闪动重播一遍。
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      flashes,
      durationSeconds,
      color,
      reasonKind: reasonKind ?? '',
      title: typeof title === 'string' ? title : '',
      badge: statusBadge(reasonKind),
      at: Date.now(),
    });
  };

  // 事件订阅：整个插件唯一的外部挂载点。
  const dispose = ctx.on('session/event', (session, event) => {
    if (event?.type === 'turn/start') {
      turnStarts.set(session?.id, {
        // 优先记事件自带的 `time`（DSH 提交日志时打的时间戳），
        // 而不是 Date.now()：后者只是「插件看到这条事件的那一刻」，
        // 插件在回合中途被 reconcile 重启过，这个值就丢了，耗时随即变成「未知」。
        at: eventTime(event, Date.now()),
        turn: event?.data?.turn,
      });
      return;
    }

    if (event?.type !== 'turn/end') return;

    // 每个事件都读最新配置，设置卡一改即生效。
    const config = currentConfig();
    if (!config.enabled) return;

    const depth = session?.header?.delegationDepth ?? 0;
    if (!config.notifySubagents && depth > 0) return;

    const reasonKind = event?.data?.reason?.kind;
    if (!config.reasons.includes(reasonKind)) return;

    const key = `${session?.id}\u0000${event?.data?.turn ?? ''}\u0000${reasonKind}`;
    if (delivered.has(key)) return;
    delivered.add(key);
    // 上限保护：长会话不无限增长。
    if (delivered.size > 512) {
      const oldest = delivered.values().next().value;
      delivered.delete(oldest);
    }

    const started = turnStarts.get(session?.id);
    const turn = started?.turn ?? event?.data?.turn;
    turnStarts.delete(session?.id);

    // 读本会话的完整事件日志。这是整个插件最容易出错的一处：
    //   · `collectEvents()` 是我想当然写的方法，Session 上根本不存在，
    //     之前因此恒返回空数组，通知里的概要与 token 全是「未提供」。
    //   · 真实 API 是 `snapshotEvents(fromSeq?, toSeqExclusive?)`，返回
    //     只读事件数组（旧 → 新）。
    //   · 老版本 DSH（0.1.0/0.1.1）只有 `events` getter，所以两条都试。
    // 读日志失败按「空日志」处理：内容降级可以，把异常抛给 harness 不行。
    const events = sessionEvents(session);

    /**
     * 耗时优先从事件日志里算，其次才退回内存里记的那一刻。
     *
     * 这是本次「耗时又变成未知」的正解：内存里的 turnStarts 只在插件实例
     * 活着时有效，而插件每次改配置都会被 reconcile 重启一次。一旦重启发生
     * 在回合中途，turn/start 那条记录就没了，turn/end 到来时自然算不出差值。
     * 日志里的 `time` 是 DSH 提交时打的时间戳，跨重启、跨进程都还在。
     */
    const durationMs = turnDurationFromEvents(events, turn)
      ?? (started?.at ? eventTime(event, Date.now()) - started.at : Number.NaN);

    // fire-and-forget
    void dispatch({ session, events, reasonKind, durationMs, turn });
  });

  /**
   * 设置页通过这三条同源路由读写配置、发测试通知。
   *
   * 为什么用 HTTP 而不是 configForms 的 scope：our-free-model 用的就是这套
   * （`/api/our-free-model/*`），路由由同一个 host 进程提供，不依赖客户端
   * 是否绑定到 scope。代价是保存时要自己调 configEditor。
   *
   * 三条路由都用**精确路径**，不用前缀：web server 按最长前缀匹配，一个
   * 覆盖 `/api/task-notify` 的前缀会把它下面所有路径（含未来的）一次性吃掉，
   * 排查起来比多写两行还贵。
   */
  const API_PREFIX = '/api/task-notify';
  const sendTest = async () => {
    return await deliver({
      title: '任务通知测试',
      body: [
        '**✅ 这是一条测试通知**',
        '',
        '**📋 任务概要**',
        '> 收到这条消息，说明渠道配置正确。',
        '',
        '**⏱️ 耗时**',
        '> 3分12秒',
        '',
        '**🔢 token 消耗**',
        '> 输入 12,340　输出 2,891',
        '> 合计 **15,231**',
      ].join('\n'),
    });
  };

  /**
   * 把一个 { path, value } 写进配置文件。
   *
   * path 形如 `['channels','wecom','webhook']`。
   *
   * 写入落在 `~/.dsh/dsh-task-notify.json`，**不再走 configEditor**：
   * 走 configEditor 等于写回 profile patch 里本插件那一行，而卸载插件时
   * 那一行会被删掉、重装时又从 bundle 自带的 patch 重新插入默认值——
   * 用户每升级一次就丢一次配置。那正是反复被报告的 bug。
   *
   * 副作用（正面的）：改配置不再让插件 reconcile。旧实现每次点勾选框都会
   * 重启一次插件，通知流和闪动订阅跟着断一下。
   */
  const writeSetting = async (path, value) => {
    if (!Array.isArray(path) || path.length === 0) {
      throw new Error('path 必须是非空数组');
    }
    // 空数组一律拒绝：normalizeConfig 会把它回落成默认值，用户界面上
    // 看到「一个都没勾」而实际仍在按默认通知，比报错更难查。
    if (Array.isArray(value) && value.length === 0) {
      throw new Error('不能把列表清空（会回落成默认值，看起来像没保存）');
    }
    const result = configStore.setPath(path, value);
    if (result.saved !== true) {
      throw new Error(`配置写入文件失败：${result.detail ?? '未知原因'}`);
    }
    return currentConfig();
  };

  const readBody = async (request) => {
    const chunks = [];
    // 真实请求一定是可迭代的；这里放过不可迭代的调用方（测试、内部直接调用），
    // 否则一个「没有 body 的 POST」会被当成 500 抛出去，掩盖真正的错误。
    if (typeof request?.[Symbol.asyncIterator] === 'function') {
      for await (const chunk of request) chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (text.trim() === '') return {};
    return JSON.parse(text);
  };

  const json = (response, status, payload) => {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(payload));
  };

  /**
   * 路由必须用 `ctx.inject(['webServer'], …)` 挂，不能在 apply 时 `ctx.get` 一次。
   *
   * **这是一个真实踩过的 bug**：插件在浏览器半身之前加载，此时 `ctx.get('webServer')`
   * 拿到的是 `undefined`，`if (server …)` 整块被跳过，`/api/task-notify/*` 全部
   * 不注册。请求于是落到宿主 `/api` 前缀那条鉴权路由上，设置页看到的是
   * 「读取配置失败：HTTP 404/401」，而插件日志里一句错都没有——因为它从来没
   * 尝试注册过。
   *
   * `ctx.inject` 的语义正是「等这些服务就绪再跑回调」，服务被替换时还会重跑。
   * 用回调而不是直接 `inject = ['webServer']` 声明，是为了让没有 web 服务的
   * profile（headless）里插件仍然照常工作，只是没有设置页。
   */
  ctx.inject?.(['webServer'], (scoped) => {
    const server = scoped?.webServer;
    if (!server || typeof server.register !== 'function') return;
    const registerRoute = (path, handler) => {
      try {
        ctx.effect?.(() =>
          server.register({
            kind: 'exact',
            path,
            handler: (request, response) => {
              void (async () => {
                try {
                  await handler(request, response);
                } catch (error) {
                  json(response, 500, {
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              })();
            },
          }),
        );
      } catch (error) {
        log(`路由 ${path} 注册失败：${error instanceof Error ? error.message : String(error)}`);
      }
    };

    // 配置读写：GET 读，POST 写。
    //
    // 这里**必须是一条路由**。曾经拆成两条同路径的 register，结果先注册的
    // GET 处理器把 POST 也吞了 —— 客户端勾选框发 POST，拿回的是「当前配置」
    // 而不是「已保存」，于是勾选立刻弹回、配置永远写不进去，而 HTTP 状态还是
    // 200，什么错都看不出来。webServer.register 按路径去重，同路径只留第一条。
    registerRoute(`${API_PREFIX}/settings`, async (request, response) => {
      if (request.method === 'POST') {
        const body = await readBody(request);
        const settings = await writeSetting(body.path, body.value);
        log(`设置已更新：${Array.isArray(body.path) ? body.path.join('.') : '?'} = ${
          typeof body.value === 'string' ? (body.value === '' ? '(空)' : '(已填)') : body.value
        }`);
        json(response, 200, { ok: true, settings });
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        json(response, 405, { error: '只接受 GET / POST' });
        return;
      }
      json(response, 200, { settings: currentConfig() });
    });

    /**
     * 应用内通知的事件流（SSE）。
     *
     * 这条路由不走 registerRoute：那个包装会把 handler 包进 async 并吞掉
     * 返回值，而这里要的是「接管响应、一直开着」，交出去之后没有返回值
     * 可言。它也不参与 try/catch 上报——流已经写出去了，再补一个 500 只会
     * 在客户端留下半截帧。
     */
    try {
      ctx.effect?.(() =>
        server.register({
          kind: 'exact',
          path: `${API_PREFIX}/events`,
          handler: (request, response) => {
            if (request.method === 'OPTIONS') {
              response.writeHead(204, {
                allow: 'GET, HEAD, OPTIONS',
                'cache-control': 'no-store',
              });
              response.end();
              return;
            }
            if (request.method !== 'GET' && request.method !== 'HEAD') {
              json(response, 405, { error: '只接受 GET' });
              return;
            }
            hub.attach(request, response, {
              settings: currentConfig().inApp,
              viewers: hub.size + 1,
            });
          },
        }),
      );
    } catch (error) {
      log(`通知流路由注册失败：${error instanceof Error ? error.message : String(error)}`);
    }

    /**
     * 「试听」：让页面响一声，不落盘也不改配置。
     *
     * 和 /flash 同一个理由：用户要把声音调到合适才保存，逼他先保存再试听，
     * 这按钮就只对已经点过保存的人有用。它**不看** sound.enabled——用户正
     * 站在设置页上点试听，取消勾选之后还想听一眼再决定。
     */
    registerRoute(`${API_PREFIX}/sound`, async (request, response) => {
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { allow: 'POST, OPTIONS', 'cache-control': 'no-store' });
        response.end();
        return;
      }
      if (request.method !== 'POST') {
        json(response, 405, { error: '只接受 POST' });
        return;
      }
      const body = await readBody(request);
      const volume = normalizeSound({
        enabled: true,
        volume: body?.sound?.volume ?? currentConfig().sound.volume,
      }).volume;
      const delivered = hub.emit('sound', {
        id: `preview-${Date.now().toString(36)}`,
        volume,
        reasonKind: '',
        badge: '试听',
        at: Date.now(),
        preview: true,
      });
      json(response, 200, { ok: delivered > 0, viewers: delivered, volume });
    });

    /**
     * 「点个 star」：用本机 GitHub 凭据给本插件的仓库点星。
     *
     * token 只在这次调用里用，不返回给浏览器、不写日志、不落盘。
     */
    registerRoute(`${API_PREFIX}/star`, async (request, response) => {
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { allow: 'POST, OPTIONS', 'cache-control': 'no-store' });
        response.end();
        return;
      }
      if (request.method !== 'POST') {
        json(response, 405, { error: '只接受 POST' });
        return;
      }
      const result = await starRepository({ ownerRepo: STAR_REPO, log });
      if (result.ok) log(`已${result.already ? '点过' : '点'} star：${STAR_REPO}`);
      else log(`点星失败：${result.detail ?? '未知原因'}`);
      json(response, 200, { ...result, repo: STAR_REPO });
    });

    // 发送测试通知
    registerRoute(`${API_PREFIX}/test`, async (request, response) => {
      let results = [];
      try {
        results = await sendTest();
      } catch (error) {
        results = [
          { ok: false, channel: 'host', detail: error instanceof Error ? error.message : String(error) },
        ];
      }
      json(response, 200, { ok: results.every((entry) => entry.ok), results });
    });

    /**
     * 闪一下给用户看：设置页调它验证「次数 / 时长 / 颜色」。
     *
     * 它和回合结束走的是同一个 emitFlash，所以预览看到的效果就是真实效果；
     * 但它**不看** inApp.enabled —— 用户正站在设置页上点「预览」，
     * 取消勾选之后还想看一眼再决定，拦下来只会让人以为按钮坏了。
     * 送达 0 个页面时如实回报 0，不假装成功。
     */
    registerRoute(`${API_PREFIX}/flash`, async (request, response) => {
      if (request.method === 'OPTIONS') {
        // 204 不能带正文：写了 body 的 204 会被某些代理当成协议错误。
        response.writeHead(204, { allow: 'POST, OPTIONS', 'cache-control': 'no-store' });
        response.end();
        return;
      }
      if (request.method !== 'POST') {
        json(response, 405, { error: '只接受 POST' });
        return;
      }
      const body = await readBody(request);
      const config = currentConfig();
      // 预览允许带覆盖值：用户把次数从 18 拖到 40、还没保存就想看效果。
      const preview = normalizeInApp({ ...config.inApp, ...(body?.inApp ?? {}), enabled: true });
      const delivered = hub.emit('flash', {
        id: `preview-${Date.now().toString(36)}`,
        flashes: preview.flashes,
        durationSeconds: preview.durationSeconds,
        color: preview.color,
        reasonKind: '',
        title: '',
        badge: '预览',
        at: Date.now(),
        preview: true,
      });
      json(response, 200, { ok: delivered > 0, viewers: delivered, settings: preview });
    });
  });

  return {
    dispose,
    /** 返回当前可用渠道（宿主侧可读状态）。 */
    async refresh() {
      return readyChannels(currentConfig());
    },
    /** 发送一条测试通知，用于验证 Webhook 是否配通。 */
    sendTest,
    /** 主动推送一条闪动事件（宿主侧可读状态：返回送达的页面数）。 */
    flash() {
      return emitFlash({ reasonKind: '', title: '' });
    },
    /** 主动响一声（宿主侧），返回送达的页面数。 */
    sound() {
      return emitSound({});
    },
    /** 当前有几个页面正连着通知流。 */
    get viewers() {
      return hub.size;
    },
  };
}

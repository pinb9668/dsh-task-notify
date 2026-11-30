/**
 * 通知内容渲染：把事件流里的原始数据整理成一条给人看的中文通知。
 *
 * 数据来源（均为 DSH 已提交的会话事件，不猜、不补）：
 *   assistant/message  带 data.usage（本轮 token）与 data.message（回复正文）
 *   tool/call          带 data.name（用于统计「调用了几次工具」）
 *   turn/start         带 data.turn，用来配对并计算耗时
 *   turn/end           带 data.reason.kind（回合结局）
 *   session/title      对话标题
 */

/** 回合结局的中文说法；未收录的原样返回英文，不硬翻。 */
const REASON_LABELS = {
  completed: '已完成',
  error: '出错',
  blocked: '被阻塞',
  'max-tokens': '超出输出上限',
  aborted: '已中止',
  interrupted: '已中断',
};

export function reasonLabel(kind) {
  return REASON_LABELS[kind] ?? String(kind ?? '未知');
}

/** 里程碑文案：不同结局给出不同的首要提示，避免「出错」也显示 ✅。 */
export function statusBadge(kind) {
  if (kind === 'completed') return '✅ 任务完成';
  if (kind === 'error') return '❌ 任务出错';
  if (kind === 'blocked') return '⏸️ 任务待处理';
  if (kind === 'max-tokens') return '⚠️ 输出被截断';
  if (kind === 'aborted' || kind === 'interrupted') return '⏹️ 任务已中止';
  return 'ℹ️ 回合结束';
}

/** 毫秒 → 「3分12秒」/「1小时02分」/「840毫秒」。 */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '未知';
  if (ms < 1000) return `${Math.round(ms)}毫秒`;
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}小时${String(minutes).padStart(2, '0')}分`;
  if (minutes > 0) return `${minutes}分${String(seconds).padStart(2, '0')}秒`;
  return `${seconds}秒`;
}

/** 数字加千分位，中文习惯用半角逗号。 */
export function formatNumber(value) {
  if (!Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

/**
 * 从事件流里汇总本轮的 token 用量。
 *
 * DSH 的 usage 挂在 assistant/message 上，一次回合可能有多条（多步推理），
 * 所以要累加而不是取最后一条；字段缺失时按 0 计，并在返回值里标出缺项，
 * 让渲染层能显示「未提供」而不是伪造一个 0。
 */
export function sumUsage(events, turn) {
  const totals = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedReadTokens: 0,
    seen: false,
    missing: [],
  };

  for (const event of events) {
    if (event?.type !== 'assistant/message') continue;
    if (turn !== undefined && event?.data?.turn !== undefined && event.data.turn !== turn) continue;
    const usage = event?.data?.usage;
    if (!usage || typeof usage !== 'object') continue;
    totals.seen = true;

    const input = Number(usage.inputTokens);
    const output = Number(usage.outputTokens);
    const total = Number(usage.totalTokens);
    const cached = Number(usage.cachedReadTokens);

    if (Number.isFinite(input)) totals.inputTokens += input;
    else if (!totals.missing.includes('输入')) totals.missing.push('输入');
    if (Number.isFinite(output)) totals.outputTokens += output;
    else if (!totals.missing.includes('输出')) totals.missing.push('输出');
    if (Number.isFinite(total)) totals.totalTokens += total;
    if (Number.isFinite(cached)) totals.cachedReadTokens += cached;
  }

  if (!totals.seen) return { ...totals, available: false };
  if (totals.totalTokens === 0) {
    totals.totalTokens = totals.inputTokens + totals.outputTokens;
  }
  return { ...totals, available: true };
}

/**
 * 从事件流里取出最后一条 assistant 回复的纯文本，并裁到 maxChars。
 * 只取 text 块；reasoning 不入通知正文。
 */
export function lastReplyText(events, maxChars = 400) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type !== 'assistant/message') continue;
    const content = event?.data?.message?.content;
    if (!Array.isArray(content)) continue;
    const text = content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (text === '') continue;
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars).trimEnd()}…`;
  }
  return '';
}

/** 统计本轮工具调用次数与名称分布。 */
export function toolSummary(events, turn) {
  const counts = new Map();
  for (const event of events) {
    if (event?.type !== 'tool/call') continue;
    if (turn !== undefined && event?.data?.turn !== undefined && event.data.turn !== turn) continue;
    const name = event?.data?.name;
    if (typeof name !== 'string' || name === '') continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([name, count]) => `${name}×${count}`)
    .join('、');
  return { total, top };
}

/**
 * 本轮用到的技能。
 *
 * **只认一条来源**：`skill` 工具调用自己在 `arguments` 里写的 `name`。
 * 那是模型显式加载某个技能时才产生的记录，能审计、能在日志里复查。
 *
 * 刻意不猜「这个工具大概属于哪个技能」：通知里写一句错的技能名，比不写更糟。
 *
 * 与 @morgan9668/dsh-llm-gateway 的 src/notify/render.js 逐字一致。
 */
export function skillNames(events, turn) {
  const seen = new Set();
  for (const event of events) {
    if (event?.type !== 'tool/call') continue;
    if (turn !== undefined && event?.data?.turn !== undefined && event.data.turn !== turn) continue;
    if (event?.data?.name !== 'skill') continue;
    const raw = event?.data?.arguments;
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    try {
      const parsed = JSON.parse(raw);
      const name = parsed?.name;
      if (typeof name === 'string' && name.trim() !== '') seen.add(name.trim());
    } catch {
      /* 参数写坏或截断：跳过这一条，不猜名字 */
    }
  }
  return [...seen];
}

/** 从事件流里找最近的会话标题。 */
export function sessionTitle(events, fallback = 'DeepSeek Harness 任务') {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type !== 'session/title') continue;
    const title = event?.data?.title;
    if (typeof title === 'string' && title.trim() !== '') return title.trim();
  }
  return fallback;
}

/**
 * 渲染完整通知。
 *
 * 你要求的内容只有三块：概要、耗时、token 消耗。这里就只渲染这三块，
 * 外加一行的标题与结局，不夹带会话 ID / git 分支这类噪音。
 */
export function renderNotification(input) {
  const {
    reasonKind,
    durationMs,
    events = [],
    turn,
    maxExcerptChars = 400,
    modelLabel = '',
    showSkills = true,
    showPlugins = false,
  } = input;

  const usage = sumUsage(events, turn);
  const reply = lastReplyText(events, maxExcerptChars);
  const tools = toolSummary(events, turn);
  // 开关在这里判一次，取不到自然就不渲染——与 llm-gateway 同一套判断。
  const skills = showSkills ? skillNames(events, turn) : [];
  const plugins = showPlugins ? pluginNamesOf(toolNamesUsed(events, turn)) : [];
  const title = sessionTitle(events);

  /**
   * 排版规则（三处刻意为之，改之前先读这里）：
   *
   * 1. **不留空行。** 群消息的阅读成本主要在滚动，空行只是一种「高级感」，
   *    却让一条三屏的消息变成五屏。区块之间靠加粗标题和引用块区分就够了。
   * 2. **耗时贴在 token 标题行右侧。** 单独占一行（`**⏱️ 耗时**` + `> 3分12秒`）
   *    要花两行去说一个词，而它和 token 一样属于「这次跑了多久 / 花了多少」
   *    的计量信息，合在同一个标题行最自然。
   * 3. **工具调用带 🔧 图标**，放在概要下面一行；它原本是裸文本，在一堆
   *    标题里容易被当成正文漏看。
   *
   * 与 @morgan9668/dsh-llm-gateway 的 src/notify/render.js 保持逐字一致：
   * 两个插件可能同时装在同一个 profile 里、往同一个群发消息，版式不一致
   * 只会让人以为它们是两个不同的功能。
   */
  const lines = [`**${statusBadge(reasonKind)}**　${reasonLabel(reasonKind)}`];

  // 概要
  lines.push('**📋 任务概要**');
  if (reply !== '') {
    for (const line of reply.split('\n').slice(0, 6)) {
      const trimmed = line.trim();
      if (trimmed !== '') lines.push(`> ${trimmed}`);
    }
  } else {
    lines.push('> 本轮没有文字回复');
  }
  if (tools.total > 0) {
    lines.push(`🔧 **工具调用** ${tools.total} 次${tools.top ? `（${tools.top}）` : ''}`);
  }
  /**
   * 技能/插件这两行**只要功能开着就始终出现**，没用就写「无」。
   *
   * 之前是「没有就整行省略」，理由是少占地方。但省略会带来真实的困惑：
   * 收到一条没有技能行的通知时，读者无法区分「这一轮确实没用技能」和
   * 「这个插件根本不报技能」——两种情况的界面完全一样。写「无」是一次性的
   * 一个词，却把这件事说清楚了。
   *
   * 开关关掉时仍然整行不出现：那是用户明确选择不要这个信息，不是「没有」。
   */
  if (showSkills === true) {
    lines.push(`🧩 **技能** ${skills.length > 0 ? skills.join('、') : '无'}`);
  }
  // 插件默认不显示：工具名到插件包的映射只能靠约定，猜错会被当真。
  if (showPlugins === true) {
    lines.push(`📦 **插件** ${plugins.length > 0 ? plugins.join('、') : '无'}`);
  }

  // 耗时不再单独占行：贴在 token 标题行右侧。
  lines.push(`**⏱️ 耗时** ${formatDuration(durationMs)}　**🔢 token 消耗**`);
  if (!usage.available) {
    lines.push('> 本轮未提供用量数据');
  } else {
    lines.push(
      `> 输入 ${formatNumber(usage.inputTokens)}　输出 ${formatNumber(usage.outputTokens)}`,
      `> 合计 **${formatNumber(usage.totalTokens)}**${usage.cachedReadTokens > 0 ? `（含缓存命中 ${formatNumber(usage.cachedReadTokens)}）` : ''}`,
    );
    if (usage.missing.length > 0) {
      lines.push(`> 注：上游未提供 ${usage.missing.join('、')} token 数`);
    }
  }

  const titleLine = modelLabel ? `${title} · ${modelLabel}` : title;
  return { title: titleLine, body: lines.join('\n') };
}


/* ------------------------------------------------------------------ *
 * 插件（可选，默认关）
 * ------------------------------------------------------------------ */

/**
 * 工具名 → 插件包的保守映射。
 *
 * **这是全文件唯一一处「猜」**，所以默认关闭（见 index.js 的 showPlugins）。
 *
 * 为什么只能猜：DSH 的 `tools.register()` 不记录注册者，会话事件里也没有
 * 插件字段。要精确回答「用了哪个插件」只能改 DSH 核心，那不是插件该做的事。
 *
 * 所以这里只收录**工具名与插件一一对应、且改名会在上游立刻暴露**的几项：
 *   · 只认明确的前缀/全名，不做模糊匹配；
 *   · 内置工具（bash/read/edit/…）一律不在此表，绝不会被错认成插件；
 *   · 匹配不上就返回空，宁可不显示，也不写一个错的包名。
 *
 * 与 @morgan9668/dsh-llm-gateway 的 src/notify/render.js 逐字一致。
 */
const TOOL_PLUGIN_HINTS = [
  { prefix: 'web_', pkg: 'dsh-web-search-pro' },
  { prefix: 'browser_', pkg: '@anweat/dsh-browser' },
  { prefix: 'gh_', pkg: '@perrylink/dsh-github' },
  { names: ['pr_create', 'pr_merge', 'pr_update', 'issue_open', 'issue_comment', 'issue_close', 'review_post'], pkg: '@perrylink/dsh-github' },
  { names: ['workflow'], pkg: '@deepseek-ai/dsh-workflow-ptc' },
];

/** 从一堆工具名里反推插件包名（保守，匹配不上就不返回）。 */
export function pluginNamesOf(toolNames) {
  const found = new Set();
  for (const name of Array.isArray(toolNames) ? toolNames : []) {
    if (typeof name !== 'string' || name === '') continue;
    for (const hint of TOOL_PLUGIN_HINTS) {
      if (hint.names !== undefined && hint.names.includes(name)) { found.add(hint.pkg); continue }
      if (hint.prefix !== undefined && name.startsWith(hint.prefix)) found.add(hint.pkg);
    }
  }
  return [...found];
}

/** 本轮调用过的所有工具名（去重）。插件映射的输入。 */
export function toolNamesUsed(events, turn) {
  const names = new Set();
  for (const event of events) {
    if (event?.type !== 'tool/call') continue;
    if (turn !== undefined && event?.data?.turn !== undefined && event.data.turn !== turn) continue;
    const name = event?.data?.name;
    if (typeof name === 'string' && name !== '') names.add(name);
  }
  return [...names];
}

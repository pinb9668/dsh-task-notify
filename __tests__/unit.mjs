#!/usr/bin/env node
/**
 * 纯逻辑自测：不联外网、不发真实通知。
 *
 *   node __tests__/unit.mjs
 */

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import {
  clampBody,
  dingtalkSignature,
  feishuSignature,
  isChannelReady,
  sendToChannel,
  signedDingtalkUrl,
  BODY_LIMITS,
} from '../src/channels.js';
import {
  formatDuration,
  formatNumber,
  lastReplyText,
  renderNotification,
  reasonLabel,
  sessionTitle,
  statusBadge,
  sumUsage,
  skillNames,
  pluginNamesOf,
  toolNamesUsed,
  toolSummary,
} from '../src/render.js';
import { normalizeConfig, readyChannels } from '../index.js';

let failures = 0;
const queue = [];
const test = (name, fn) => queue.push({ name, fn });

async function run() {
  for (const { name, fn } of queue) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`✗ ${name}`);
      console.log(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
}

/* ---------------- 签名 ---------------- */

test('钉钉签名与官方算法一致（独立复算）', () => {
  const secret = 'SECtest123456789';
  const timestamp = '1700000000000';
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}\n${secret}`, 'utf8')
    .digest('base64');
  assert.equal(dingtalkSignature(timestamp, secret), expected);
});

test('飞书签名把 timestamp\\nsecret 当作 key', () => {
  const secret = 'feishu-secret';
  const timestamp = '1700000000';
  const expected = createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
  assert.equal(feishuSignature(timestamp, secret), expected);
});

test('钉钉地址带 timestamp 与 sign，且保留原 query', () => {
  const url = signedDingtalkUrl(
    'https://oapi.dingtalk.com/robot/send?access_token=abc',
    'mysecret',
    1700000000000,
  );
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('access_token'), 'abc');
  assert.equal(parsed.searchParams.get('timestamp'), '1700000000000');
  assert.equal(parsed.searchParams.get('sign'), dingtalkSignature('1700000000000', 'mysecret'));
});

test('未配 secret 时钉钉地址不加签名', () => {
  const raw = 'https://oapi.dingtalk.com/robot/send?access_token=abc';
  assert.equal(signedDingtalkUrl(raw, ''), raw);
});

/* ---------------- 正文裁剪 ---------------- */

test('超长正文按渠道上限裁剪并附说明', () => {
  const long = '啊'.repeat(5000);
  const out = clampBody(long, 100);
  assert.ok(out.length <= 100, `实际长度 ${out.length}`);
  assert.ok(out.includes('已截断'));
});

test('未超长时原样返回', () => {
  assert.equal(clampBody('短文本', 100), '短文本');
});

test('各渠道上限都是正数且微信最小', () => {
  for (const [kind, limit] of Object.entries(BODY_LIMITS)) {
    assert.ok(limit > 0, `${kind} 上限应为正`);
  }
  assert.ok(BODY_LIMITS.wechat <= BODY_LIMITS.dingtalk);
});

/* ---------------- 数据提取 ---------------- */

function makeEvents() {
  return [
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'session/title', data: { title: '重构通知插件' } },
    { type: 'tool/call', data: { turn: 3, name: 'bash' } },
    { type: 'tool/call', data: { turn: 3, name: 'bash' } },
    { type: 'tool/call', data: { turn: 3, name: 'read' } },
    {
      type: 'assistant/message',
      data: {
        turn: 3,
        usage: { inputTokens: 12340, outputTokens: 2891, totalTokens: 15231, cachedReadTokens: 800 },
        message: {
          content: [
            { type: 'reasoning', text: '不该出现在正文里的思考' },
            { type: 'text', text: '已完成后端接入。' },
            { type: 'text', text: '并补齐了三个渠道的签名。' },
          ],
        },
      },
    },
    { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  ];
}

test('token 用量按回合累加 assistant/message 的 usage', () => {
  const usage = sumUsage(makeEvents(), 3);
  assert.equal(usage.available, true);
  assert.equal(usage.inputTokens, 12340);
  assert.equal(usage.outputTokens, 2891);
  assert.equal(usage.totalTokens, 15231);
  assert.equal(usage.cachedReadTokens, 800);
});

test('多步推理的 token 要累加而不是取最后一条', () => {
  const events = [
    { type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } } },
    { type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 200, outputTokens: 20, totalTokens: 220 } } },
  ];
  const usage = sumUsage(events, 1);
  assert.equal(usage.inputTokens, 300);
  assert.equal(usage.outputTokens, 30);
  assert.equal(usage.totalTokens, 330);
});

test('没有 usage 时如实标记未提供，不伪造 0', () => {
  const usage = sumUsage([{ type: 'assistant/message', data: { message: { content: [] } } }], 1);
  assert.equal(usage.available, false);
});

test('totalTokens 缺失时用输入+输出兜底', () => {
  const usage = sumUsage(
    [{ type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 50, outputTokens: 5 } } }],
    1,
  );
  assert.equal(usage.totalTokens, 55);
});

test('只取 text 块，reasoning 不进正文', () => {
  const text = lastReplyText(makeEvents(), 400);
  assert.ok(text.includes('已完成后端接入。'));
  assert.ok(!text.includes('不该出现在正文里的思考'));
});

test('长回复按上限截断并带省略号', () => {
  const events = [
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'x'.repeat(100) }] } } },
  ];
  const text = lastReplyText(events, 10);
  assert.ok(text.length <= 11, `实际 ${text.length}`);
  assert.ok(text.endsWith('…'));
});

test('工具统计只算本回合并给出前几名', () => {
  const tools = toolSummary(makeEvents(), 3);
  assert.equal(tools.total, 3);
  assert.ok(tools.top.includes('bash×2'));
});

test('会话标题取最近一条', () => {
  const events = [
    { type: 'session/title', data: { title: '旧标题' } },
    { type: 'session/title', data: { title: '新标题' } },
  ];
  assert.equal(sessionTitle(events), '新标题');
});

test('无标题时给出默认可读文案', () => {
  assert.equal(sessionTitle([]), 'DeepSeek Harness 任务');
});

/* ---------------- 呈现 ---------------- */

test('耗时按中文习惯格式化', () => {
  assert.equal(formatDuration(840), '840毫秒');
  assert.equal(formatDuration(5000), '5秒');
  assert.equal(formatDuration(192000), '3分12秒');
  assert.equal(formatDuration(3720000), '1小时02分');
  assert.equal(formatDuration(Number.NaN), '未知');
});

test('数字带千分位', () => {
  assert.equal(formatNumber(15231), '15,231');
  assert.equal(formatNumber(0), '0');
  assert.equal(formatNumber(Number.NaN), '—');
});

test('不同结局给不同的状态徽记（出错不能显示成功）', () => {
  assert.ok(statusBadge('completed').includes('完成'));
  assert.ok(statusBadge('error').includes('出错'));
  assert.notEqual(statusBadge('error'), statusBadge('completed'));
  assert.equal(reasonLabel('completed'), '已完成');
  assert.equal(reasonLabel('max-tokens'), '超出输出上限');
});

test('未收录的结局原样返回，不硬翻', () => {
  assert.equal(reasonLabel('weird-reason'), 'weird-reason');
});

test('技能名只从 skill 工具的参数里取，参数坏了就跳过', () => {
  const events = [
    { type: 'tool/call', data: { turn: 1, name: 'skill', arguments: JSON.stringify({ name: 'dsh-doc' }) } },
    { type: 'tool/call', data: { turn: 1, name: 'skill', arguments: JSON.stringify({ name: 'dsh-web-search-pro' }) } },
    // 同一个技能加载两次：只算一次。
    { type: 'tool/call', data: { turn: 1, name: 'skill', arguments: JSON.stringify({ name: 'dsh-doc' }) } },
    // 参数被截断/写坏：跳过，不猜名字。
    { type: 'tool/call', data: { turn: 1, name: 'skill', arguments: '{"name":"dsh-' } },
    // 别的工具带 name 参数：不算技能。
    { type: 'tool/call', data: { turn: 1, name: 'bash', arguments: JSON.stringify({ name: 'dsh-fake' }) } },
  ];
  assert.deepEqual(skillNames(events, 1), ['dsh-doc', 'dsh-web-search-pro']);
});

test('技能行始终出现，没用技能时写「无」', () => {
  const withSkill = renderNotification({
    reasonKind: 'completed', durationMs: 1000, turn: 1,
    events: [
      { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'x' }] } } },
      { type: 'tool/call', data: { turn: 1, name: 'skill', arguments: JSON.stringify({ name: 'dsh-doc' }) } },
    ],
  });
  assert.match(withSkill.body, /🧩 \*\*技能\*\* dsh-doc/);

  const without = renderNotification({
    reasonKind: 'completed', durationMs: 1000, turn: 1,
    events: [{ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'x' }] } } }],
  });
  // 始终出现，没用就写「无」：否则读者分不清「这轮没用技能」和
  // 「这个插件根本不报技能」——两种情况的界面完全一样。
  assert.match(without.body, /🧩 \*\*技能\*\* 无/, '没用技能时应当显示「无」');
});

test('showSkills 关掉后技能行消失', () => {
  const rendered = renderNotification({
    reasonKind: 'completed', durationMs: 1000, turn: 1, showSkills: false,
    events: [
      { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'x' }] } } },
      { type: 'tool/call', data: { turn: 1, name: 'skill', arguments: JSON.stringify({ name: 'dsh-doc' }) } },
    ],
  });
  assert.ok(!rendered.body.includes('dsh-doc'), '关掉后不该出现技能名');
});

test('插件映射默认不渲染，且绝不把内置工具错认成插件', () => {
  const events = [
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'x' }] } } },
    { type: 'tool/call', data: { turn: 1, name: 'web_call' } },
    { type: 'tool/call', data: { turn: 1, name: 'bash' } },
    { type: 'tool/call', data: { turn: 1, name: 'read' } },
  ];
  // 内置工具永远不映射。
  assert.deepEqual(pluginNamesOf(['bash', 'read', 'edit', 'write', 'grep']), []);
  // 默认关：正文里没有插件行。
  const off = renderNotification({ reasonKind: 'completed', durationMs: 1000, turn: 1, events });
  assert.ok(!off.body.includes('📦'), '默认不该出现插件行');
  // 打开后出现，且只报真正的插件。
  const on = renderNotification({ reasonKind: 'completed', durationMs: 1000, turn: 1, events, showPlugins: true });
  assert.match(on.body, /📦 \*\*插件\*\* dsh-web-search-pro/);
  assert.ok(!on.body.includes('bash、'), '内置工具不该进插件行');

  // 打开开关但一个都没匹配上：写「无」，而不是整行消失。
  const none = renderNotification({
    reasonKind: 'completed', durationMs: 1000, turn: 1, showPlugins: true,
    events: [
      { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'x' }] } } },
      { type: 'tool/call', data: { turn: 1, name: 'bash' } },
    ],
  });
  assert.match(none.body, /📦 \*\*插件\*\* 无/, '开关开着但没匹配上时应当显示「无」');
});

test('通知正文不留空行、耗时与 token 同行', () => {
  const rendered = renderNotification({
    reasonKind: 'completed', durationMs: 192000, turn: 1,
    events: [
      { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '完成' }] }, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } } },
      { type: 'tool/call', data: { turn: 1, name: 'bash' } },
    ],
  });
  assert.ok(!/\n\s*\n/.test(rendered.body), `不该有空行：${JSON.stringify(rendered.body)}`);
  assert.match(rendered.body, /\*\*⏱️ 耗时\*\* 3分12秒[^\n]*token/, '耗时应与 token 标题同行');
  assert.match(rendered.body, /🔧 \*\*工具调用\*\* 1 次/, '工具调用要带图标');
});

test('渲染结果包含三块必需内容：概要、耗时、token', () => {
  const rendered = renderNotification({
    reasonKind: 'completed',
    durationMs: 192000,
    events: makeEvents(),
    turn: 3,
    maxExcerptChars: 400,
    modelLabel: 'workbuddy/glm-5.3',
  });
  assert.ok(rendered.title.includes('重构通知插件'), rendered.title);
  assert.ok(rendered.title.includes('workbuddy/glm-5.3'), rendered.title);
  assert.ok(rendered.body.includes('任务概要'), '缺概要块');
  assert.ok(rendered.body.includes('耗时'), '缺耗时块');
  assert.ok(rendered.body.includes('token 消耗'), '缺 token 块');
  assert.ok(rendered.body.includes('3分12秒'), '耗时未渲染');
  assert.ok(rendered.body.includes('15,231'), 'token 合计未渲染');
  assert.ok(rendered.body.includes('12,340'), '输入 token 未渲染');
});

test('没有用量数据时通知如实说明', () => {
  const rendered = renderNotification({
    reasonKind: 'completed',
    durationMs: 1000,
    events: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ok' }] } } }],
  });
  assert.ok(rendered.body.includes('未提供用量'), rendered.body);
});

/* ---------------- 配置 ---------------- */

test('空配置下没有任何可用渠道', () => {
  const config = normalizeConfig({});
  assert.deepEqual(readyChannels(config), []);
});

test('填了 webhook 但没开 enabled 仍不可用', () => {
  const config = normalizeConfig({
    channels: { wecom: { enabled: false, webhook: 'https://example.com/hook' } },
  });
  assert.deepEqual(readyChannels(config), []);
});

test('开启并填 webhook 的渠道被识别为可用', () => {
  const config = normalizeConfig({
    channels: {
      wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/x' },
      dingtalk: { enabled: true, webhook: 'https://oapi.dingtalk.com/y', secret: 's' },
    },
  });
  assert.deepEqual(readyChannels(config).sort(), ['dingtalk', 'wecom']);
});

test('微信通道没有任何凭据时不算可用', () => {
  const config = normalizeConfig({ channels: { wechat: { enabled: true } } });
  assert.equal(isChannelReady(config.channels.wechat, 'wechat'), false);
});

test('微信通道填了 Server酱 key 即可用', () => {
  const config = normalizeConfig({
    channels: { wechat: { enabled: true, serverchanSendKey: 'sctp123tabc' } },
  });
  assert.equal(isChannelReady(config.channels.wechat, 'wechat'), true);
  assert.ok(readyChannels(config).includes('wechat'));
});

test('非法数值回落到默认值', () => {
  const config = normalizeConfig({ maxExcerptChars: -5, timeoutMs: 0, reasons: [] });
  assert.equal(config.maxExcerptChars, 400);
  assert.equal(config.timeoutMs, 8000);
  // max-tokens 现在也在默认名单里：被截断的任务「看起来完成了」，但答案
  // 是半截的，正是最需要有人看一眼的情况。
  assert.deepEqual(config.reasons, ['completed', 'error', 'blocked', 'max-tokens']);
});

test('max-tokens 在默认通知名单里', () => {
  assert.ok(normalizeConfig({}).reasons.includes('max-tokens'), '输出被截断必须默认通知');
});

test('声音通知默认关闭，音量越界钳到边界', () => {
  assert.deepEqual(normalizeConfig({}).sound, { enabled: false, volume: 0.5 });
  assert.equal(normalizeConfig({ sound: { volume: 9 } }).sound.volume, 1);
  assert.equal(normalizeConfig({ sound: { volume: 0 } }).sound.volume, 0.05, '音量下限不为 0：静音该用开关');
  assert.equal(normalizeConfig({ sound: { enabled: true } }).sound.enabled, true);
});

test('webhook 前后空白被裁掉', () => {
  const config = normalizeConfig({
    channels: { wecom: { enabled: true, webhook: '  https://example.com/h  ' } },
  });
  assert.equal(config.channels.wecom.webhook, 'https://example.com/h');
});

/* ---------------- 发送行为（假 fetch） ---------------- */

function fakeFetch(response, capture = {}) {
  return async (url, init) => {
    capture.url = url;
    capture.init = init;
    capture.body = init?.body;
    return response;
  };
}

const okJson = (obj) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(obj),
});

test('企业微信：errcode=0 才算成功', async () => {
  const capture = {};
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' },
    'wecom',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch(okJson({ errcode: 0, errmsg: 'ok' }), capture) },
  );
  assert.equal(result.ok, true);
  const payload = JSON.parse(capture.body);
  assert.equal(payload.msgtype, 'markdown');
  assert.ok(payload.markdown.content.includes('T'));
});

test('企业微信：200 但 errcode≠0 判为失败（不能当成功）', async () => {
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' },
    'wecom',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch(okJson({ errcode: 93000, errmsg: 'invalid webhook url' })) },
  );
  assert.equal(result.ok, false);
  assert.ok(result.detail.includes('93000'), result.detail);
});

test('钉钉：发往带签名的地址，且带 markdown 结构', async () => {
  const capture = {};
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://oapi.dingtalk.com/robot/send?access_token=x', secret: 'sec' },
    'dingtalk',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch(okJson({ errcode: 0 }), capture) },
  );
  assert.equal(result.ok, true);
  assert.ok(capture.url.includes('sign='), '缺少签名参数');
  const payload = JSON.parse(capture.body);
  assert.equal(payload.msgtype, 'markdown');
  assert.ok(payload.markdown.title === 'T');
});

test('飞书：配了 secret 时带上 timestamp 与 sign', async () => {
  const capture = {};
  await sendToChannel(
    { enabled: true, webhook: 'https://open.feishu.cn/hook', secret: 'fs' },
    'feishu',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch(okJson({ code: 0 }), capture) },
  );
  const payload = JSON.parse(capture.body);
  assert.ok(payload.timestamp, '缺 timestamp');
  assert.ok(payload.sign, '缺 sign');
  assert.equal(payload.msg_type, 'interactive');
});

test('飞书：code≠0 判为失败', async () => {
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://open.feishu.cn/hook' },
    'feishu',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch(okJson({ code: 19021, msg: 'sign match fail' })) },
  );
  assert.equal(result.ok, false);
});

test('HTTP 非 2xx 判为失败并保留状态码', async () => {
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://example.com/h' },
    'wecom',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch({ ok: false, status: 404, text: async () => 'not found' }) },
  );
  assert.equal(result.ok, false);
  assert.ok(result.detail.includes('404'));
});

test('网络异常不会抛出，只回报失败', async () => {
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://example.com/h' },
    'wecom',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } },
  );
  assert.equal(result.ok, false);
  assert.ok(result.detail.includes('ECONNREFUSED'));
});

test('200 但正文不是 JSON 记为已送出不可确认，不冒充成功也不谎报失败', async () => {
  const result = await sendToChannel(
    { enabled: true, webhook: 'https://example.com/h' },
    'wecom',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: fakeFetch({ ok: true, status: 200, text: async () => '<html>ok</html>' }) },
  );
  assert.equal(result.ok, true);
  assert.ok(result.detail.includes('不可确认'));
});

test('微信通道无凭据时如实回报未配置', async () => {
  const result = await sendToChannel(
    { enabled: true },
    'wechat',
    { title: 'T', body: 'B' },
    { timeoutMs: 1000, log: () => {}, fetchImpl: async () => { throw new Error('不该被调用'); } },
  );
  assert.equal(result.ok, false);
  assert.ok(result.detail.includes('未配置'));
});

await run();

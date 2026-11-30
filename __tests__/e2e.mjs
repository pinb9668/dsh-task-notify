#!/usr/bin/env node
/**
 * 端到端验证：用真实的 apply() 跑一遍事件流，确认通知真的发得出去、内容对不对。
 *
 * 起一个本地 HTTP 服务当「群机器人」，把请求体记下来再回报 errcode:0，
 * 然后用假 ctx 派发 turn/start → assistant/message → turn/end，
 * 断言收到的内容里有概要、耗时、token 三块。
 *
 *   node __tests__/e2e.mjs
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from '../index.js';

/**
 * 配置落在 ~/.dsh/dsh-task-notify.json。整个 e2e 文件用一个一次性 HOME，
 * 免得读到本机真实配置、也免得写坏它。
 */
process.env.HOME = mkdtempSync(join(tmpdir(), 'tn-e2e-'));

const received = [];

const server = createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    received.push({
      url: request.url,
      body: Buffer.concat(chunks).toString('utf8'),
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const webhook = `http://127.0.0.1:${port}/robot/send?access_token=test`;

console.log(`假群机器人已启动：${webhook}`);

// 假 ctx：只实现插件用到的那几样。
const handlers = [];
const logs = [];
const ctx = {
  on: (event, handler) => {
    if (event === 'session/event') handlers.push(handler);
    return () => {};
  },
  logger: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
};

const plugin = apply(ctx, {
  enabled: true,
  reasons: ['completed'],
  timeoutMs: 5000,
  channels: {
    wecom: { enabled: true, webhook },
  },
});

assert.equal(handlers.length, 1, '应订阅一个 session/event');

// 造一个会话事件流。
const events = [
  { type: 'turn/start', data: { turn: 7 } },
  { type: 'session/title', data: { title: '端到端验证' } },
  { type: 'tool/call', data: { turn: 7, name: 'bash' } },
  { type: 'tool/call', data: { turn: 7, name: 'read' } },
  {
    type: 'assistant/message',
    data: {
      turn: 7,
      usage: { inputTokens: 12340, outputTokens: 2891, totalTokens: 15231, cachedReadTokens: 800 },
      message: {
        content: [
          { type: 'reasoning', text: '思考过程不该外泄' },
          { type: 'text', text: '三个渠道的签名都已补齐。' },
        ],
      },
    },
  },
];

const session = {
  id: 'sess-e2e',
  header: { cwd: '/tmp', delegationDepth: 0 },
  requestHeader: () => ({ config: { provider: 'workbuddy', model: 'glm-5.3' } }),
  snapshotEvents: () => events,
};

// 依次派发：先是 turn/start，再是其余事件。
handlers[0](session, events[0]);
await new Promise((resolve) => setTimeout(resolve, 60));

handlers[0](session, events[1]);
handlers[0](session, events[2]);
handlers[0](session, events[3]);
handlers[0](session, events[4]);

// 让耗时至少 1 秒，验证格式化走的是真实差值。
await new Promise((resolve) => setTimeout(resolve, 1100));
handlers[0](session, { type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } });

// 等火并发的发送落地。
await new Promise((resolve) => setTimeout(resolve, 600));
server.close();

console.log(`\n收到 ${received.length} 条通知请求`);

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`✗ ${name}`);
    console.log(`  ${error instanceof Error ? error.message : String(error)}`);
  }
};

check('确实发出了 1 条通知', () => {
  assert.equal(received.length, 1);
});

if (received.length > 0) {
  const payload = JSON.parse(received[0].body);
  const content = payload.markdown.content;

  console.log('\n─── 实际通知正文 ───');
  console.log(content);
  console.log('───────────────────\n');

  check('是企业微信 markdown 形状', () => {
    assert.equal(payload.msgtype, 'markdown');
  });

  check('标题带对话名与模型', () => {
    assert.ok(content.includes('端到端验证'), content);
    assert.ok(content.includes('workbuddy/glm-5.3'), content);
  });

  check('含任务概要块', () => assert.ok(content.includes('任务概要')));
  check('概要取到真实回复', () => assert.ok(content.includes('三个渠道的签名都已补齐')));
  check('思考过程未外泄', () => assert.ok(!content.includes('思考过程不该外泄')));

  check('工具调用次数正确', () => {
    // 带 🔧 图标的一行：明显区分于标题，又不抢占概要的位置。
    assert.ok(content.includes('🔧 **工具调用** 2 次'), content);
  });

  check('耗时是真实差值（>=1 秒）', () => {
    assert.ok(/耗时[\s\S]*?[0-9]+分?[0-9]*秒/.test(content), content);
    assert.ok(!content.includes('未知'), content);
  });

  check('token 三行齐全', () => {
    assert.ok(content.includes('12,340'), content);
    assert.ok(content.includes('2,891'), content);
    assert.ok(content.includes('15,231'), content);
  });

  check('缓存命中被标注', () => assert.ok(content.includes('800'), content));
}

// 再验证一次失败路径：webhook 指向一个不存在的端口，插件不能抛。
console.log('\n─── 验证失败路径不会抛出 ───');
const ctx2 = {
  on: (event, handler) => {
    if (event === 'session/event') ctx2.handler = handler;
    return () => {};
  },
  logger: { info: () => {}, warn: () => {} },
};
apply(ctx2, {
  enabled: true,
  reasons: ['error'],
  timeoutMs: 800,
  channels: { wecom: { enabled: true, webhook: 'http://127.0.0.1:1/dead' } },
});

let threw = false;
try {
  ctx2.handler(
    { id: 's', header: { delegationDepth: 0 }, snapshotEvents: () => [] },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } },
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
} catch {
  threw = true;
}

check('发送失败时 turn/end 处理不抛出异常', () => assert.equal(threw, false));

console.log(failures === 0 ? '\n端到端验证全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);

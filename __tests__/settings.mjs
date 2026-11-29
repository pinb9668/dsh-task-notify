#!/usr/bin/env node
/**
 * 设置页机制测试：验证「声明了 Config」「配置改了立刻生效」这两件事。
 *
 * 这两点是设置卡能出现、并且不会出现「保存了但没生效」的前提。
 *
 *   node __tests__/settings.mjs
 */

import assert from 'node:assert/strict';

import { Config, resolveConfig, normalizeConfig, readyChannels, apply } from '../index.js';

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

/* ------------------------- Config 声明 ------------------------- */

test('导出了 Config（设置卡存在的前提）', () => {
  assert.ok(Config, '必须导出 Config');
});

test('Config 能被 schemastery 校验并给出默认值', () => {
  // 字段是 volatile 活引用，所以先解引用再断言默认值。
  const parsed = resolveConfig(Config({}));
  assert.equal(parsed.enabled, true);
  assert.deepEqual(parsed.reasons, ['completed', 'error', 'blocked']);
  assert.equal(parsed.notifySubagents, false);
  assert.equal(parsed.maxExcerptChars, 400);
  assert.equal(parsed.timeoutMs, 8000);
  assert.ok(parsed.channels, 'channels 必须有默认值');
  assert.equal(parsed.channels.wecom.enabled, false);
  assert.equal(parsed.channels.wecom.webhook, '');
});

test('Config 覆盖四个渠道，微信也占位', () => {
  const parsed = resolveConfig(Config({}));
  for (const kind of ['wechat', 'wecom', 'feishu', 'dingtalk']) {
    assert.ok(parsed.channels[kind], `缺渠道 ${kind}`);
    assert.equal(typeof parsed.channels[kind].enabled, 'boolean');
  }
  assert.equal(typeof parsed.channels.wechat.serverchanSendKey, 'string');
  assert.equal(typeof parsed.channels.wechat.wxpusherAppToken, 'string');
});

test('Config 会拒绝超范围的数值', () => {
  assert.throws(() => Config({ maxExcerptChars: 5 }), '过小的摘要上限应被拒绝');
  assert.throws(() => Config({ timeoutMs: 100 }), '过小的超时应被拒绝');
});

/* ----------------------- 活引用解引用 ----------------------- */

/** 造一个假的 volatile 活引用，行为与 cosmokit 一致。 */
function makeLiveRef(initial) {
  const key = Symbol.for('cosmokit.volatile.write');
  const holder = { [key]: { path: ['x'] }, __value: initial };
  holder.get = () => holder.__value;
  holder.set = (next) => {
    holder.__value = next;
  };
  return holder;
}

test('Config 产物必须是可 structuredClone 的纯对象（这是设置页能存的前提）', () => {
  // configEditor.edit 第一件事就是 structuredClone(entry.options.config)。
  // 只要 Config 里有 volatile 活引用（含 get 函数），这一步就抛
  // DataCloneError，表现是「勾选框点不动」。这条测试守住那个回归。
  const raw = Config({});
  assert.doesNotThrow(() => structuredClone(raw), 'Config 产物必须可克隆');
  assert.doesNotThrow(() => structuredClone({ ...raw, channels: { ...raw.channels } }), '嵌套也要可克隆');
});

test('Config 里不出现带函数的活引用', () => {
  const raw = Config({});
  const walk = (value, path) => {
    if (value === null || typeof value !== 'object') return;
    assert.notEqual(
      typeof value.get,
      'function',
      `${path} 看起来是 volatile 活引用，会让设置写入抛 DataCloneError`,
    );
    for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
  };
  walk(raw, 'config');
});

test('resolveConfig 对普通对象原样返回', () => {
  const raw = { enabled: true, channels: { wecom: { enabled: true, webhook: 'https://h' } } };
  assert.deepEqual(resolveConfig(raw), raw);
});

/* ------------------- 配置改完不重启也生效 ------------------- */

test('关总开关后 turn/end 不再发送', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: init?.body });
    return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) };
  };
  try {
    const handlers = [];
    const ctx = {
      on: (event, handler) => {
        if (event === 'session/event') handlers.push(handler);
        return () => {};
      },
      logger: { info: () => {}, warn: () => {} },
      get: () => undefined,
    };

    const session = {
      id: 's1',
      header: { delegationDepth: 0 },
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
      collectEvents: () => [],
    };

    // 启用的配置：应当发送
    apply(ctx, {
      enabled: true,
      reasons: ['completed'],
      channels: { wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' } },
    });
    handlers[0](session, { type: 'turn/start', data: { turn: 1 } });
    handlers[0](session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(calls.length, 1, '启用时应发送');

    // 关掉总开关：不发送
    handlers.length = 0;
    apply(ctx, {
      enabled: false,
      reasons: ['completed'],
      channels: { wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' } },
    });
    handlers[0](session, { type: 'turn/start', data: { turn: 2 } });
    handlers[0](session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(calls.length, 1, '关闭后不应再发');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('渠道未启用时即使有 webhook 也不发', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls.push(1);
    return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) };
  };
  try {
    const handlers = [];
    const ctx = {
      on: (event, handler) => {
        if (event === 'session/event') handlers.push(handler);
        return () => {};
      },
      logger: { info: () => {}, warn: () => {} },
      get: () => undefined,
    };
    apply(ctx, {
      enabled: true,
      reasons: ['completed'],
      channels: { wecom: { enabled: false, webhook: 'https://qyapi.weixin.qq.com/hook' } },
    });
    const session = {
      id: 's2',
      header: { delegationDepth: 0 },
      collectEvents: () => [],
    };
    handlers[0](session, { type: 'turn/start', data: { turn: 1 } });
    handlers[0](session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(calls.length, 0, '渠道未启用时不应发送');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('设置卡调用 sendTest 能真的发出测试通知', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: init?.body });
    return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) };
  };
  try {
    const ctx = {
      on: () => () => {},
      logger: { info: () => {}, warn: () => {} },
    };
    const handle = apply(ctx, {
      channels: { wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' } },
    });

    const results = await handle.sendTest();
    assert.equal(calls.length, 1, '应发出 1 条测试通知');
    assert.equal(results[0].ok, true);

    const payload = JSON.parse(calls[0].body);
    assert.ok(payload.markdown.content.includes('测试通知'), '测试通知应标明是测试');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('没有可用渠道时 sendTest 返回空数组而不是抛错', async () => {
  const ctx = { on: () => () => {}, logger: { info: () => {}, warn: () => {} } };
  const handle = apply(ctx, { channels: {} });
  const results = await handle.sendTest();
  assert.deepEqual(results, []);
});

/* ------------------- 设置卡与 Host 的路由接线 ------------------- */

test('Host 注册两条精确的 API 路由（settings + test），且 settings 不重复注册', async () => {
  const registrations = [];
  const ctx = {
    on: () => () => {},
    logger: { info: () => {}, warn: () => {} },
    get: (name) => {
      if (name !== 'webServer') return undefined;
      return {
        register: (options) => {
          registrations.push(options);
          return () => {};
        },
      };
    },
    effect: (fn) => fn(),
  };
  apply(ctx, { channels: {} });

  const paths = registrations.map((r) => r.path);
  for (const route of registrations) {
    assert.equal(route.kind, 'exact', `路由 ${route.path} 必须是精确匹配`);
    assert.ok(route.path.startsWith('/api/task-notify'), `路由前缀不对：${route.path}`);
    assert.equal(typeof route.handler, 'function');
  }
  assert.ok(paths.includes('/api/task-notify/settings'), '缺 settings 路由');
  assert.ok(paths.includes('/api/task-notify/test'), '缺 test 路由');

  // 回归：settings 曾经注册了两次（读一次、写一次）。webServer 按路径去重，
  // 先注册的读处理器会把 POST 一起吞掉 —— 客户端勾选框发出 POST，拿回的是
  // 「当前配置」而不是「已保存」，勾选立刻弹回、配置永远写不进去，HTTP 还是 200。
  assert.equal(
    paths.filter((p) => p === '/api/task-notify/settings').length,
    1,
    `settings 只能注册一次，实际 ${paths.filter((p) => p === '/api/task-notify/settings').length} 次`,
  );
});

test('GET /api/task-notify/settings 返回当前配置', async () => {
  const registrations = [];
  const ctx = {
    on: () => () => {},
    logger: { info: () => {}, warn: () => {} },
    get: (name) =>
      name === 'webServer'
        ? { register: (o) => { registrations.push(o); return () => {}; } }
        : undefined,
    effect: (fn) => fn(),
  };
  apply(ctx, { channels: { wecom: { enabled: true, webhook: 'https://x' } } });

  const route = registrations.find((r) => r.path === '/api/task-notify/settings');
  let body = '';
  const res = { writeHead: () => {}, end: (t) => { body = t; } };
  await route.handler({ method: 'GET' }, res);
  await new Promise((r) => setTimeout(r, 100));

  const payload = JSON.parse(body);
  assert.ok(payload.settings, '应返回 settings');
  assert.equal(payload.settings.channels.wecom.webhook, 'https://x');
});

test('POST /api/task-notify/test 真的发通知并回报', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) };
  };
  try {
    const registrations = [];
    const ctx = {
      on: () => () => {},
      logger: { info: () => {}, warn: () => {} },
      get: (name) =>
        name === 'webServer'
          ? { register: (o) => { registrations.push(o); return () => {}; } }
          : undefined,
      effect: (fn) => fn(),
    };
    apply(ctx, { channels: { wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' } } });

    const route = registrations.find((r) => r.path === '/api/task-notify/test');
    let body = '';
    const res = { writeHead: () => {}, end: (t) => { body = t; } };
    await route.handler({ method: 'POST' }, res);
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(calls.length, 1, '应发出 1 条测试通知');
    const payload = JSON.parse(body);
    assert.equal(payload.ok, true, body);
    assert.equal(payload.results[0].channel, 'wecom');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('没有 webServer 时插件照常工作，只是少了测试路由', () => {
  const ctx = { on: () => () => {}, logger: { info: () => {}, warn: () => {} } };
  const handle = apply(ctx, { channels: {} });
  assert.equal(typeof handle.sendTest, 'function');
});

/* ------------------- 真实 Session API：读日志 ------------------- */

test('sessionEvents 用 snapshotEvents 读日志（不是 collectEvents）', async () => {
  const { sessionEvents } = await import('../index.js');

  const events = [{ type: 'turn/start', data: { turn: 1 } }];
  const session = { snapshotEvents: () => events };
  assert.deepEqual(sessionEvents(session), events);

  // 老版本 DSH 只有 events getter
  assert.deepEqual(sessionEvents({ events }), events);

  // 什么都没有时给空数组，不抛
  assert.deepEqual(sessionEvents({}), []);
  assert.deepEqual(sessionEvents(undefined), []);
  // snapshotEvents 抛错也不外泄
  assert.deepEqual(sessionEvents({ snapshotEvents: () => { throw new Error('boom') } }), []);
});

test('通知的概要与 token 只算本轮，不掺历史轮次', async () => {
  const received = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    received.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) };
  };
  try {
    const events = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'session/title', data: { title: '测试会话' } },
      { type: 'assistant/message', data: {
        turn: 1,
        usage: { inputTokens: 50000, outputTokens: 9000, totalTokens: 59000 },
        message: { content: [{ type: 'text', text: '历史回复不应出现' }] },
      } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', data: { turn: 2 } },
      { type: 'assistant/message', data: {
        turn: 2,
        usage: { inputTokens: 1234, outputTokens: 567, totalTokens: 1801 },
        message: { content: [{ type: 'text', text: '本轮的真实回复' }] },
      } },
    ];

    const handlers = [];
    const ctx = {
      on: (ev, h) => { if (ev === 'session/event') handlers.push(h); return () => {}; },
      logger: { info: () => {}, warn: () => {} },
      get: () => undefined,
    };
    apply(ctx, {
      enabled: true,
      reasons: ['completed'],
      channels: { wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' } },
    });

    const session = {
      id: 'sess-filter',
      header: { delegationDepth: 0 },
      snapshotEvents: () => events,
    };

    // 第 1 轮走完（不发通知：reasons 只配了本轮将触发的 completed，
    // 但 delivered 去重会挡住重复，所以这里只推进到第 2 轮）
    handlers[0](session, events[0]);
    handlers[0](session, events[2]);
    handlers[0](session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 150));

    // 第 2 轮
    handlers[0](session, events[4]);
    handlers[0](session, events[5]);
    handlers[0](session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 250));

    const last = received[received.length - 1];
    const content = last?.markdown?.content ?? '';
    assert.ok(content.includes('本轮的真实回复'), `缺本轮概要：${content}`);
    assert.ok(!content.includes('历史回复不应出现'), '不应包含历史轮次的回复');
    assert.ok(content.includes('1,801'), `token 应是本轮的 1,801：${content}`);
    assert.ok(!content.includes('59,000'), '不应把历史 token 算进来');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('turn 号缺失时退回 turn/end 自带的值，过滤不会失效', async () => {
  const received = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    received.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) };
  };
  try {
    const events = [
      { type: 'assistant/message', data: {
        turn: 7,
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        message: { content: [{ type: 'text', text: '只有 turn/end 没有 turn/start 的场景' }] },
      } },
    ];
    const handlers = [];
    const ctx = {
      on: (ev, h) => { if (ev === 'session/event') handlers.push(h); return () => {}; },
      logger: { info: () => {}, warn: () => {} },
      get: () => undefined,
    };
    apply(ctx, {
      enabled: true,
      reasons: ['completed'],
      channels: { wecom: { enabled: true, webhook: 'https://qyapi.weixin.qq.com/hook' } },
    });

    const session = { id: 'sess-nostart', header: { delegationDepth: 0 }, snapshotEvents: () => events };
    // 故意不发 turn/start
    handlers[0](session, { type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 250));

    const content = received[received.length - 1]?.markdown?.content ?? '';
    assert.ok(content.includes('只有 turn/end'), `缺概要：${content}`);
    assert.ok(content.includes('120'), `token 应取到本轮的 120：${content}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


await run();

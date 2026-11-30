#!/usr/bin/env node
/**
 * DSH 内部通知（背景闪动）的测试。
 *
 * 覆盖四件事，每一条都对应一个真实会出错的点：
 *
 *   1. Config 声明与默认值 —— 6 秒 / 18 次 / 绿色，且能被 schemastery 校验；
 *   2. 取值范围收敛 —— 0 次、61 次、81 秒不该把整块配置顶掉；
 *   3. 颜色只放行安全形状 —— 这是唯一会拼进 CSS 的字符串；
 *   4. 广播链路 —— 只有开启了才广播，且 SSE 帧能被真正写出去。
 *
 *   node __tests__/in-app.mjs
 */

import assert from 'node:assert/strict';

import {
  Config,
  resolveConfig,
  normalizeConfig,
  normalizeColor,
  normalizeInApp,
  flashPeriodMs,
  apply,
  IN_APP_MAX_FLASHES,
  IN_APP_MAX_SECONDS,
  DEFAULT_FLASH_COLOR,
  DEFAULT_FLASH_FLASHES,
  DEFAULT_FLASH_SECONDS,
} from '../index.js';
import { createNoticeHub } from '../src/notice-hub.js';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 配置落在 ~/.dsh/dsh-task-notify.json，与插件安装位置无关。
 * 用例之间必须各自有干净的 HOME，否则前一个用例写下的配置会串到后一个。
 */
let sandboxHome;
function isolateHome() {
  sandboxHome = mkdtempSync(join(tmpdir(), 'tn-inapp-'));
  process.env.HOME = sandboxHome;
}
function cleanupHome() {
  if (sandboxHome !== undefined) {
    try { rmSync(sandboxHome, { recursive: true, force: true }) } catch { /* 忽略 */ }
    sandboxHome = undefined;
  }
}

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
    } finally {
      cleanupHome();
    }
  }
  console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
}

/* ---------------------------- 默认值 ---------------------------- */

test('默认就是「开箱即用」的那组数字：6 秒 / 18 次 / 绿', () => {
  const parsed = resolveConfig(Config({}));
  assert.ok(parsed.inApp, 'inApp 必须有默认值');
  assert.equal(parsed.inApp.enabled, false, '默认不闪：没勾选前不该打扰用户');
  assert.equal(parsed.inApp.flashes, DEFAULT_FLASH_FLASHES);
  assert.equal(parsed.inApp.flashes, 18);
  assert.equal(parsed.inApp.durationSeconds, DEFAULT_FLASH_SECONDS);
  assert.equal(parsed.inApp.durationSeconds, 6);
  assert.equal(parsed.inApp.color, DEFAULT_FLASH_COLOR);
  assert.equal(parsed.inApp.color, '#22c55e');
});

test('inApp 的 Config 产物仍可 structuredClone（设置页能存的前提）', () => {
  const raw = Config({});
  assert.doesNotThrow(() => structuredClone(raw), '加了 inApp 之后不能变成不可克隆');
  assert.doesNotThrow(() => structuredClone(raw.inApp));
});

test('Config 拒绝越界的次数与时长', () => {
  assert.throws(() => Config({ inApp: { flashes: 0 } }), '0 次应被拒绝');
  assert.throws(() => Config({ inApp: { flashes: IN_APP_MAX_FLASHES + 1 } }), '61 次应被拒绝');
  assert.throws(() => Config({ inApp: { durationSeconds: 0 } }), '0 秒应被拒绝');
  assert.throws(() => Config({ inApp: { durationSeconds: IN_APP_MAX_SECONDS + 1 } }), '81 秒应被拒绝');
});

test('Config 接受边界值 1 和 60 / 1 和 80', () => {
  const low = resolveConfig(Config({ inApp: { flashes: 1, durationSeconds: 1 } }));
  assert.equal(low.inApp.flashes, 1);
  assert.equal(low.inApp.durationSeconds, 1);

  const high = resolveConfig(
    Config({ inApp: { flashes: IN_APP_MAX_FLASHES, durationSeconds: IN_APP_MAX_SECONDS } }),
  );
  assert.equal(high.inApp.flashes, 60);
  assert.equal(high.inApp.durationSeconds, 80);
});

/* --------------------------- 收敛逻辑 --------------------------- */

test('normalizeInApp 把越界值夹到边界，而不是整块退回默认', () => {
  // 夹边界而不是丢默认：用户写了 100 次，他想要「更快」，给他 60 次比给 18 次更贴近意图。
  assert.equal(normalizeInApp({ flashes: 100 }).flashes, 60);
  assert.equal(normalizeInApp({ flashes: 0 }).flashes, 1);
  assert.equal(normalizeInApp({ durationSeconds: 1000 }).durationSeconds, 80);
  assert.equal(normalizeInApp({ durationSeconds: -5 }).durationSeconds, 1);
});

test('normalizeInApp 对缺失 / 垃圾输入给默认值，不抛错', () => {
  for (const input of [undefined, null, 'x', 42, []]) {
    const result = normalizeInApp(input);
    assert.equal(result.enabled, false);
    assert.equal(result.flashes, 18);
    assert.equal(result.durationSeconds, 6);
    assert.equal(result.color, '#22c55e');
  }
  // 非数字的次数字段
  assert.equal(normalizeInApp({ flashes: 'abc' }).flashes, 18);
  assert.equal(normalizeInApp({ flashes: NaN }).flashes, 18);
  // 小数被取整：动画里没有「半个闪动」
  assert.equal(normalizeInApp({ flashes: 7.6 }).flashes, 8);
});

test('normalizeInApp 只认 true 为启用（字符串 "true" 不算）', () => {
  assert.equal(normalizeInApp({ enabled: true }).enabled, true);
  assert.equal(normalizeInApp({ enabled: 'true' }).enabled, false);
  assert.equal(normalizeInApp({ enabled: 1 }).enabled, false);
});

test('normalizeConfig 会带上 inApp，旧配置不写这一块也不炸', () => {
  const old = normalizeConfig({ enabled: true, channels: {} });
  assert.ok(old.inApp, '旧配置也应补出 inApp 默认值');
  assert.equal(old.inApp.enabled, false);
  assert.equal(old.inApp.flashes, 18);

  const configured = normalizeConfig({ inApp: { enabled: true, flashes: 30, durationSeconds: 9, color: '#ff0000' } });
  assert.equal(configured.inApp.enabled, true);
  assert.equal(configured.inApp.flashes, 30);
  assert.equal(configured.inApp.durationSeconds, 9);
  assert.equal(configured.inApp.color, '#ff0000');
});

/* ---------------------------- 颜色 ---------------------------- */

test('颜色只放行十六进制与 rgb/hsl 函数式', () => {
  for (const good of [
    '#fff', '#FFF', '#a1b2c3', '#a1b2c3d4',
    'rgb(1,2,3)', 'rgba(1, 2, 3, 0.5)', 'hsl(120, 50%, 50%)', 'hsla(120 50% 50% / .5)',
  ]) {
    assert.equal(normalizeColor(good), good.trim().toLowerCase(), `应接受 ${good}`);
  }
});

test('颜色里的非法形状一律回落到默认绿', () => {
  for (const bad of [
    '', '   ', 'green', 'transparent',
    // 这些是注入尝试：拼出第二段声明、或者塞进 url()
    'red;background:url(evil)', 'url(http://x)', '#fff}', 'rgb(1,2,3)}body{display:none',
    '#12345', 'rgb(1,2,3', 'expression(alert(1))',
  ]) {
    assert.equal(normalizeColor(bad), DEFAULT_FLASH_COLOR, `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test('normalizeColor 对非字符串输入不抛', () => {
  for (const input of [undefined, null, 0, {}, []]) {
    assert.equal(normalizeColor(input), DEFAULT_FLASH_COLOR);
  }
});

/* -------------------------- 时长语义 -------------------------- */

test('flashPeriodMs：总时长均分给每一次闪动', () => {
  // 6 秒 18 次 → 每 333ms 一个完整明暗周期
  assert.equal(flashPeriodMs(6, 18), 333);
  // 1 秒 1 次 → 一整个周期就是 1 秒
  assert.equal(flashPeriodMs(1, 1), 1000);
  // 80 秒 1 次 → 不会除以零，也不会溢出
  assert.equal(flashPeriodMs(80, 1), 80_000);
  // 1 秒 60 次 → 极快但仍是正数
  assert.ok(flashPeriodMs(1, 60) > 0);
});

test('flashPeriodMs 对越界输入先收敛再算，不产生 NaN / Infinity', () => {
  for (const [seconds, flashes] of [[0, 0], [999, 999], [NaN, NaN], ['x', 'y']]) {
    const period = flashPeriodMs(seconds, flashes);
    assert.ok(Number.isFinite(period) && period > 0, `(${seconds},${flashes}) → ${period}`);
  }
});

/* ---------------------------- 推送通道 ---------------------------- */

/** 造一个能记录写入的假响应。 */
function fakeResponse() {
  const writes = [];
  return {
    writes,
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      writes.push(String(chunk));
      return true;
    },
    end() {
      this.writableEnded = true;
    },
  };
}

test('hub：attach 后写出 SSE 头与 hello 帧', () => {
  const hub = createNoticeHub({ heartbeatMs: 1_000_000 });
  const res = fakeResponse();
  hub.attach({ on: () => {} }, res, { settings: { enabled: true } });

  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  assert.match(res.headers['cache-control'], /no-cache/);
  assert.equal(res.headers['x-accel-buffering'], 'no', '必须显式关掉代理缓冲，否则帧会攒着不发');
  const frames = res.writes.join('');
  assert.ok(frames.includes(': connected'), '要有注释帧把连接打通');
  assert.ok(frames.includes('event: hello'), '要发 hello');

  hub.dispose();
  assert.equal(res.writableEnded, true, 'dispose 必须关掉响应');
  assert.equal(hub.size, 0);
});

test('hub：emit 写出能被 EventSource 解析的 flash 帧', () => {
  const hub = createNoticeHub({ heartbeatMs: 1_000_000 });
  const res = fakeResponse();
  hub.attach({ on: () => {} }, res, undefined);
  res.writes.length = 0;

  const delivered = hub.emit('flash', { id: 'abc', flashes: 18, durationSeconds: 6, color: '#22c55e', badge: '任务完成' });
  assert.equal(delivered, 1);

  const frame = res.writes.join('');
  assert.ok(frame.startsWith('event: flash\n'), `首行必须是 event 名：${frame}`);
  assert.ok(frame.endsWith('\n\n'), '帧必须以空行结束，否则浏览器不会派发');

  // 逐行还原 JSON：data 只能占一行，换行会把一条事件劈成两条。
  const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
  assert.ok(dataLine, '缺 data 行');
  const payload = JSON.parse(dataLine.slice('data: '.length));
  assert.equal(payload.flashes, 18);
  assert.equal(payload.color, '#22c55e');

  hub.dispose();
});

test('hub：没有页面连着时 emit 返回 0 而不是抛错', () => {
  const hub = createNoticeHub({ heartbeatMs: 1_000_000 });
  assert.equal(hub.size, 0);
  assert.equal(hub.emit('flash', { id: 'x' }), 0);
  hub.dispose();
});

test('hub：已断开的响应会被摘掉，不会一直留着报错', () => {
  const hub = createNoticeHub({ heartbeatMs: 1_000_000, log: () => {} });
  const res = fakeResponse();
  hub.attach({ on: () => {} }, res, undefined);
  assert.equal(hub.size, 1);

  res.destroyed = true;
  assert.equal(hub.emit('flash', {}), 0, '断开的连接不该算送达');
  assert.equal(hub.size, 0, '断开的响应应被摘除');
  hub.dispose();
});

test('hub：写入抛错时不向外抛，只摘掉那一个客户端', () => {
  const hub = createNoticeHub({ heartbeatMs: 1_000_000, log: () => {} });
  const bad = fakeResponse();
  bad.write = () => {
    throw new Error('EPIPE');
  };
  hub.attach({ on: () => {} }, bad, undefined);
  assert.doesNotThrow(() => hub.emit('flash', {}));
  assert.equal(hub.size, 0);
  hub.dispose();
});

/* --------------------- 广播链路（真实 apply） --------------------- */

/** 造一个假 ctx，同时抓路由注册表与事件处理器。 */
function fakeCtx() {
  const handlers = [];
  const routes = [];
  return {
    handlers,
    routes,
    ctx: {
      on: (event, handler) => {
        if (event === 'session/event') handlers.push(handler);
        return () => {};
      },
      logger: { info: () => {}, warn: () => {} },
      // 路由现在通过 ctx.inject(['webServer'], …) 挂：插件加载时 webServer
      // 还没发布，一次性 ctx.get 会拿到 undefined，整块路由被跳过。
      // 这里同时提供 get（模拟旧行为下的 undefined）和 inject。
      get: () => undefined,
      inject: (deps, callback) => {
        if (!deps.includes('webServer')) return;
        callback({
          webServer: {
            register: (options) => {
              routes.push(options);
              return () => {};
            },
          },
          effect: (fn) => {
            try { fn() } catch { /* 测试环境不需要 */ }
          },
        });
      },
      effect: (fn) => {
        const cleanup = fn();
        return typeof cleanup === 'function' ? cleanup : () => {};
      },
    },
  };
}

/** 直接把一个 turn/end 推进插件，并等 fire-and-forget 的那一跳跑完。 */
async function driveTurnEnd(handler, session, turn = 1) {
  handler(session, { type: 'turn/start', data: { turn } });
  handler(session, {
    type: 'turn/end',
    data: { turn, reason: { kind: 'completed' } },
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
}

const quietSession = {
  id: 'sess-flash',
  header: { delegationDepth: 0 },
  requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  snapshotEvents: () => [],
};

test('注册了 /events 事件流与 /flash 预览两条精确路由', () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx, { channels: {} });

  const events = routes.find((route) => route.path === '/api/task-notify/events');
  assert.ok(events, '缺 /events 路由');
  assert.equal(events.kind, 'exact');
  assert.equal(typeof events.handler, 'function');

  const flash = routes.find((route) => route.path === '/api/task-notify/flash');
  assert.ok(flash, '缺 /flash 预览路由');
  assert.equal(flash.kind, 'exact');
});

test('没开启 inApp 时回合结束不广播', async () => {
  isolateHome();
  const { ctx, handlers, routes } = fakeCtx();
  apply(ctx, { enabled: true, channels: {}, inApp: { enabled: false } });

  // 先挂一个浏览器端，确认它收不到东西
  const res = fakeResponse();
  const events = routes.find((route) => route.path === '/api/task-notify/events');
  events.handler({ method: 'GET', on: () => {} }, res);
  res.writes.length = 0;

  await driveTurnEnd(handlers[0], quietSession);
  assert.ok(
    !res.writes.join('').includes('event: flash'),
    '没勾选内部的 DSH 通知时不该闪',
  );
});

test('开启 inApp 后回合结束真的广播一条 flash 帧，参数取自配置', async () => {
  isolateHome();
  const { ctx, handlers, routes } = fakeCtx();
  apply(ctx, {
    enabled: true,
    channels: {},
    inApp: { enabled: true, flashes: 25, durationSeconds: 11, color: '#3366ff' },
  });

  const res = fakeResponse();
  routes.find((route) => route.path === '/api/task-notify/events')
    .handler({ method: 'GET', on: () => {} }, res);
  res.writes.length = 0;

  await driveTurnEnd(handlers[0], quietSession, 3);

  const frame = res.writes.join('');
  assert.ok(frame.includes('event: flash'), `应广播 flash：${frame}`);
  const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
  const payload = JSON.parse(dataLine.slice(6));
  assert.equal(payload.flashes, 25, '次数应来自配置');
  assert.equal(payload.durationSeconds, 11, '时长应来自配置');
  assert.equal(payload.color, '#3366ff', '颜色应来自配置');
  assert.ok(payload.id, '每个事件必须带 id，供页面去重');
  assert.equal(payload.reasonKind, 'completed');
  assert.ok(payload.badge.includes('完成'), `徽标要说人话：${payload.badge}`);
});

test('总开关关掉时，即使 inApp 开着也不广播', async () => {
  isolateHome();
  const { ctx, handlers, routes } = fakeCtx();
  apply(ctx, {
    enabled: false,
    channels: {},
    inApp: { enabled: true, flashes: 10, durationSeconds: 5, color: '#22c55e' },
  });

  const res = fakeResponse();
  routes.find((route) => route.path === '/api/task-notify/events')
    .handler({ method: 'GET', on: () => {} }, res);
  res.writes.length = 0;

  await driveTurnEnd(handlers[0], quietSession);
  assert.ok(!res.writes.join('').includes('event: flash'), '总开关优先');
});

test('POST /flash 能预览，并在没人连着时如实回报 0 个页面', async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx, { channels: {}, inApp: { enabled: false } });
  const route = routes.find((entry) => entry.path === '/api/task-notify/flash');

  let body = '';
  const res = {
    writeHead: () => {},
    end: (text) => {
      body = text;
    },
  };
  await route.handler({ method: 'POST' }, res);
  await new Promise((resolve) => setTimeout(resolve, 50));

  const payload = JSON.parse(body);
  assert.equal(payload.viewers, 0, '一个页面都没连着时必须回报 0');
  assert.equal(payload.ok, false, '没人看见就不算 ok');
});

test('POST /flash 带上未保存的值也能预览（并回显收敛后的结果）', async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx, { channels: {}, inApp: { enabled: false } });
  const route = routes.find((entry) => entry.path === '/api/task-notify/flash');

  // 挂一个浏览器，确认它收到了这一次预览
  const stream = fakeResponse();
  routes.find((entry) => entry.path === '/api/task-notify/events')
    .handler({ method: 'GET', on: () => {} }, stream);
  stream.writes.length = 0;

  let body = '';
  const res = { writeHead: () => {}, end: (text) => { body = text; } };
  const request = {
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify({ inApp: { flashes: 999, durationSeconds: 999, color: 'not-a-color' } }));
    },
  };
  await route.handler(request, res);
  await new Promise((resolve) => setTimeout(resolve, 50));

  const payload = JSON.parse(body);
  assert.equal(payload.viewers, 1, '连着的页面应收到预览');
  assert.equal(payload.settings.flashes, 60, '越界值被夹到 60');
  assert.equal(payload.settings.durationSeconds, 80, '越界值被夹到 80');
  assert.equal(payload.settings.color, '#22c55e', '非法颜色回落默认绿');
  assert.ok(stream.writes.join('').includes('event: flash'), '预览必须真的发到页面');
});

/* ------------------- Host 侧的兜底与边界 ------------------- */

test('没有 webServer 时插件照常返回，只是没有路由', () => {
  const ctx = {
    on: () => () => {},
    logger: { info: () => {}, warn: () => {} },
    effect: (fn) => fn(),
  };
  const handle = apply(ctx, { channels: {}, inApp: { enabled: true } });
  assert.equal(typeof handle.sendTest, 'function');
  // 没有页面连着，宿主主动闪一下应当是 0，而不是抛错
  assert.equal(handle.flash(), 0);
  assert.equal(handle.viewers, 0);
});

test('宿主主动 flash() 在开启时能把事件送到已连接的页面', () => {
  isolateHome();
  const { ctx, routes } = fakeCtx();
  const handle = apply(ctx, {
    channels: {},
    inApp: { enabled: true, flashes: 12, durationSeconds: 4, color: '#ff8800' },
  });

  const res = fakeResponse();
  routes.find((route) => route.path === '/api/task-notify/events')
    .handler({ method: 'GET', on: () => {} }, res);
  res.writes.length = 0;

  assert.equal(handle.viewers, 1);
  assert.equal(handle.flash(), 1);
  const frame = res.writes.join('');
  assert.ok(frame.includes('event: flash'));
  assert.ok(frame.includes('#ff8800'));
});

test('/events 拒绝非 GET', async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx, { channels: {} });
  const route = routes.find((entry) => entry.path === '/api/task-notify/events');

  let status = 0;
  let body = '';
  const res = {
    writeHead: (code) => {
      status = code;
    },
    end: (text) => {
      body = text;
    },
  };
  await route.handler({ method: 'POST' }, res);
  assert.equal(status, 405);
  assert.match(body, /GET/);
});

test('/events 接受 OPTIONS 预检并返回 204', async () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx, { channels: {} });
  const route = routes.find((entry) => entry.path === '/api/task-notify/events');

  let status = 0;
  const res = { writeHead: (code) => { status = code; }, end: () => {} };
  await route.handler({ method: 'OPTIONS' }, res);
  assert.equal(status, 204);
});

await run();

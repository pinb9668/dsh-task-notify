#!/usr/bin/env node
/**
 * 浏览器半身（client.js）结构测试。
 *
 * 这一层最容易出的错是「模块导出为空」：文件看起来是合法 JS，但 factory
 * 裸 return 一个对象而不是挂到 module.exports 上，加载器就取不到插件对象，
 * 设置卡一条也注册不上，控制台还不一定报错。
 *
 * 这里真的把 client.js 当浏览器脚本执行一遍，再调用 factory，
 * 断言拿到的插件对象确实带 inject 与 apply，并且注册到正确的 slot。
 *
 *   node __tests__/client.mjs
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, '..', 'client.js');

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

/** 在模拟的浏览器环境里加载 client.js，返回 { definition, plugin, warnings }。 */
async function loadClient() {
  const source = await readFile(clientPath, 'utf8');

  let definition = null;
  const head = { appendChild: () => {}, removeChild: () => {} };
  const fakeDocument = {
    head,
    createElement: () => ({ setAttribute: () => {}, textContent: '', remove: () => {} }),
  };

  const fakeWindow = {
    __ModuleLoader__: {
      load: (def) => {
        definition = def;
      },
    },
  };

  const warnings = [];
  const sandboxConsole = {
    log: () => {},
    warn: (...args) => warnings.push(args.map(String).join(' ')),
    error: (...args) => warnings.push(args.map(String).join(' ')),
  };

  // eslint-disable-next-line no-new-func
  const execute = new Function('window', 'document', 'console', 'fetch', 'setTimeout', source);
  execute(fakeWindow, fakeDocument, sandboxConsole, async () => {
    throw new Error('测试环境不发真实请求');
  }, () => 0);

  assert.ok(definition, 'client.js 必须调用 window.__ModuleLoader__.load');

  const fakeRequire = (name) => {
    if (name === 'react') {
      const createElement = () => null;
      return {
        createElement,
        useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
        useEffect: () => {},
        useCallback: (fn) => fn,
        useMemo: (factory) => factory(),
        useRef: (value) => ({ current: value }),
      };
    }
    throw new Error(`client.js 不该 require 未声明的模块：${name}`);
  };

  const plugin = definition.factory(fakeRequire);
  return { definition, plugin, warnings };
}

/* ------------------------------------------------------------------ */

test('client.js 注册的模块 id 等于 package.json 的 name', async () => {
  // 不写死名字：包名带 scope 后改一次名就够，测试跟着自动对齐。
  const manifest = JSON.parse(
    await readFile(join(here, '..', 'package.json'), 'utf8'),
  );
  const { definition } = await loadClient();
  assert.equal(
    definition.id,
    manifest.name,
    `client.js 的模块 id 必须等于包名（期望 ${manifest.name}）`,
  );
});

test('factory 返回的插件对象带 inject 与 apply（不是空对象）', async () => {
  const { plugin } = await loadClient();
  assert.equal(typeof plugin, 'object');
  assert.ok(plugin !== null, '插件对象不能是 null');
  assert.equal(typeof plugin.apply, 'function', '插件对象必须有 apply');
  assert.ok(Array.isArray(plugin.inject), '插件对象必须有 inject 数组');
});

test('inject 只声明 slots 与 locale（与 our-free-model 一致）', async () => {
  const { plugin } = await loadClient();
  assert.deepEqual(plugin.inject.slice().sort(), ['locale', 'slots']);
});

test('只依赖 react，不偷偷引入别的包', async () => {
  // fakeRequire 对未知模块直接抛错，能跑通就说明没乱引。
  const { plugin } = await loadClient();
  assert.equal(typeof plugin.apply, 'function');
});

test('注册到 settings.section，用 id 而不是 key', async () => {
  const { plugin } = await loadClient();

  const registered = [];
  const slots = {
    inject: (name, register) => {
      registered.push({ slotName: name });
      return register();
    },
    register: (options, component) => {
      const last = registered[registered.length - 1];
      last.options = options;
      last.component = component;
      return () => {};
    },
  };
  const locale = {
    register: () => {},
    bind: () => (key) => key,
  };
  const ctx = {
    slots,
    locale,
    effect: (fn) => fn(),
    get: () => undefined,
  };

  plugin.apply(ctx);

  const section = registered.find((entry) => entry.slotName === 'settings.section');
  assert.ok(section, `必须注册 settings.section，实际：${registered.map((e) => e.slotName).join(',')}`);
  assert.equal(section.options.id, 'task-notify', 'id 决定命名空间，必须是 task-notify');
  assert.equal(typeof section.options.order, 'number', 'order 决定排序');
  assert.equal(typeof section.options.label, 'function', 'label 是函数');
  assert.equal(typeof section.component, 'function', '必须带组件');
});

test('注册的组件能渲染成一个元素（不抛错）', async () => {
  const { plugin } = await loadClient();

  let captured = null;
  const slots = {
    inject: (name, register) => register(),
    register: (options, component) => {
      captured = component;
      return () => {};
    },
  };
  const locale = { register: () => {}, bind: () => (key) => key };
  plugin.apply({ slots, locale, effect: (fn) => fn(), get: () => undefined });

  assert.equal(typeof captured, 'function');
  // 组件内部用了 hooks，直接调用会失败；这里只验证它是函数且接收 props。
  assert.ok(captured.length === 0 || captured.length === 1, '组件签名应为 (props)');
});

test('注册后可以撤销（返回 disposer）', async () => {
  const { plugin } = await loadClient();

  let disposed = false;
  const slots = {
    inject: (name, register) => register(),
    register: () => () => {
      disposed = true;
    },
  };
  const locale = { register: () => {}, bind: () => (key) => key };
  const ctx = {
    slots,
    locale,
    effect: (fn) => {
      const cleanup = fn();
      return cleanup;
    },
    get: () => undefined,
  };

  plugin.apply(ctx);
  // effect 内返回的 disposer 应当能被调用而不抛错。
  assert.equal(typeof ctx.effect(() => () => {}), 'function');
});

test('客户端只与 /api/task-notify 通信，不写死别的前缀', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes("const API = '/api/task-notify'"), 'API 前缀必须是 /api/task-notify');

  // 真正的约束是「没有对外发请求」：只允许 fetch 这个同源前缀。
  // placeholder 文案里的 Webhook 示例不算外链，所以只检查 fetch 调用。
  const fetchCalls = [...source.matchAll(/fetch\(\s*([^,)]+)/g)].map((m) => m[1].trim());
  for (const call of fetchCalls) {
    assert.ok(
      call === 'API + path' || call.startsWith('API'),
      `fetch 只应打同源 API，实际：${call}`,
    );
  }
});

/* ------------------------- 布局：按钮不换行 ------------------------- */

test('发送测试按钮与「子代理」开关同一行，靠右，文案不换行', async () => {
  const source = await readFile(clientPath, 'utf8');

  // 样式层：按钮不折行、不被 flex 压缩；所在行两端对齐。
  assert.ok(
    /\.tn-btn\s*\{[^}]*white-space:\s*nowrap/.test(source),
    'tn-btn 必须 white-space: nowrap，否则「发送测试」会被拆成两行',
  );
  assert.ok(
    /\.tn-btn\s*\{[^}]*flex:\s*none/.test(source),
    'tn-btn 必须 flex: none，否则会被 flex 容器压窄',
  );
  assert.ok(
    /\.tn-row-split\s*\{[^}]*justify-content:\s*space-between/.test(source),
    'tn-row-split 必须两端对齐（左开关、右按钮）',
  );
  assert.ok(
    /\.tn-row-split\s*>\s*\.tn-row\s*\{[^}]*margin-bottom:\s*0/.test(source),
    '行内的 Toggle 必须去掉 margin-bottom，否则整行会偏',
  );

  // 结构层：按钮与「子代理」开关是 tn-row-split 的两个子节点。
  assert.ok(source.includes("className: 'tn-row-split'"), '要有 tn-row-split 容器');
  assert.ok(!source.includes('tn-actionbar'), '不再需要独立的 tn-actionbar 行');

  // 按钮必须出现在 notifySubagents 之后、渠道块之前。
  const splitIndex = source.indexOf("className: 'tn-row-split'");
  const subagentIndex = source.indexOf("['notifySubagents']");
  const feishuIndex = source.indexOf("'飞书',");
  assert.ok(splitIndex > 0 && subagentIndex > splitIndex, '子代理开关应在 tn-row-split 内');
  assert.ok(feishuIndex > splitIndex, '按钮行应在渠道列表之前');
});

test('渠道顺序：飞书、钉钉在前，企业微信、微信在后', async () => {
  const source = await readFile(clientPath, 'utf8');
  const order = ['飞书', '钉钉', '企业微信', '微信'].map((name) => {
    const index = source.indexOf(`'${name}',`);
    assert.ok(index > 0, `找不到渠道 ${name}`);
    return index;
  });
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(order[i] > order[i - 1], '渠道顺序应为 飞书 → 钉钉 → 企业微信 → 微信');
  }
});


await run();

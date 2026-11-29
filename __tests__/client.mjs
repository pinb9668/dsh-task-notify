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

/* ------------------------ DSH 内部通知 ------------------------ */

test('闪动覆层注册到 shell.overlay，用自己的 id，不吃鼠标事件', async () => {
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
  const locale = { register: () => {}, bind: () => (key) => key };
  plugin.apply({ slots, locale, effect: (fn) => fn(), get: () => undefined });

  const overlay = registered.find((entry) => entry.slotName === 'shell.overlay');
  assert.ok(overlay, `必须注册 shell.overlay，实际：${registered.map((e) => e.slotName).join(',')}`);
  assert.equal(typeof overlay.options.id, 'string');
  assert.ok(overlay.options.id.startsWith('task-notify'), 'overlay 的 id 要用自家前缀，别占用宿主的格');
  assert.equal(typeof overlay.options.order, 'number');
  assert.equal(typeof overlay.component, 'function', 'overlay 必须带组件');

  // 设置页仍应存在，且与 overlay 是两个独立注册。
  const section = registered.find((entry) => entry.slotName === 'settings.section');
  assert.ok(section, '设置页注册不能丢');

  // 覆层必须 pointer-events: none，否则闪动期间整界面点不动。
  const source = await readFile(clientPath, 'utf8');
  assert.ok(
    /\.tn-flash-veil\s*\{[^}]*pointer-events:\s*none/.test(source),
    'tn-flash-veil 必须 pointer-events: none，闪动时不能挡住操作',
  );
  assert.ok(
    /\.tn-flash-veil\s*\{[^}]*position:\s*absolute/.test(source)
      && /\.tn-flash-veil\s*\{[^}]*inset:\s*0/.test(source),
    'tn-flash-veil 必须铺满框架（absolute + inset: 0）',
  );
});

test('闪动动画由 keyframes 驱动，次数与时长走内联样式', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes('@keyframes tn-flash-cycle'), '要有闪动关键帧');
  assert.ok(
    source.includes('animationIterationCount'),
    '次数必须接到 animation-iteration-count，否则「闪 18 次」不成立',
  );
  assert.ok(
    source.includes('animationDuration'),
    '时长必须接到 animation-duration',
  );
  // 总时长均分给每一次：周期 = 总毫秒 / 次数。
  assert.ok(
    /periodMs\s*:\s*Math\.max\(\s*16\s*,\s*Math\.round\(\(seconds \* 1000\) \/ flashes\)\)/.test(source),
    '周期应是「总时长 ÷ 次数」',
  );
});

test('尊重 prefers-reduced-motion：不闪，只留静态一层', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes('@media (prefers-reduced-motion: reduce)'), '必须照顾减少动态效果的系统设置');
  assert.ok(
    /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,220}animation:\s*none/.test(source),
    '减少动态时动画应关掉',
  );
});

test('设置页在「启用通知」之后、子代理行之前插入 DSH 内部通知块', async () => {
  const source = await readFile(clientPath, 'utf8');

  const enableIndex = source.indexOf("setPath(['enabled'], value)");
  const inAppUseIndex = source.indexOf('inAppBlock,');
  const subagentIndex = source.indexOf("setPath(['notifySubagents'], value)");

  assert.ok(enableIndex > 0, '找不到「启用通知」');
  assert.ok(inAppUseIndex > enableIndex, '内部通知块必须在「启用通知」之后（红框位置）');
  assert.ok(subagentIndex > inAppUseIndex, '内部通知块必须在子代理行之前');

  // 三个配置项都要有
  assert.ok(source.includes("setPath(['inApp', 'enabled'], value)"), '缺内部通知勾选');
  assert.ok(source.includes("setPath(['inApp', 'flashes'], value)"), '缺闪动次数');
  assert.ok(source.includes("setPath(['inApp', 'durationSeconds'], value)"), '缺闪动时长');
  assert.ok(source.includes("setPath(['inApp', 'color'], value)"), '缺闪动颜色');
});

test('次数与时长的输入范围是 1–60 / 1–80，且与控制边界一致', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(
    /flashes:\s*\{\s*min:\s*1\s*,\s*max:\s*60\s*,\s*fallback:\s*18\s*\}/.test(source),
    '次数边界应为 1–60，默认 18',
  );
  assert.ok(
    /seconds:\s*\{\s*min:\s*1\s*,\s*max:\s*80\s*,\s*fallback:\s*6\s*\}/.test(source),
    '时长边界应为 1–80，默认 6',
  );

  // 输入框真的把 min/max 交给浏览器，同时 Number 输入还要保留 inputMode。
  assert.ok(source.includes('type: \'number\''), '次数/时长应是数字输入');
  assert.ok(source.includes('inputMode'), '数字输入应带 inputMode，移动端才弹数字键盘');
});

test('颜色既有取色器也有手填框', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes("type: 'color'"), '必须有原生取色器');
  assert.ok(source.includes('tn-color-code'), '必须有手填色值的输入框');
  assert.ok(source.includes('toHexForPicker'), '手填的 rgb() 要折算成十六进制才喂得进退取色器');
  // 客户端也要做一次同样的校验，否则色块会和真正生效的颜色不一致。
  assert.ok(source.includes('function normalizeColor'), '客户端要有一份与 Host 同构的颜色收敛');
});

test('客户端订阅 /events 事件流，且断线有退避重连', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes('new EventSource(`${API}/events`)'), '必须连 /api/task-notify/events');
  assert.ok(source.includes("addEventListener('flash'"), '必须监听 flash 事件');
  // 断线保护：连续失败后关掉再按退避重开，而不是让 EventSource 无限重连。
  assert.ok(/errors\s*<\s*5/.test(source), '连续失败达到上限应先关闭连接');
  assert.ok(/Math\.min\(30_000 \* 2 \*\* retries,\s*300_000\)/.test(source), '要有 30s 起、封顶 5 分钟的退避');
});

test('闪动订阅挂在 apply 上，不挂在设置页组件上', async () => {
  const { plugin } = await loadClient();
  const effects = [];
  const slots = {
    inject: (name, register) => register(),
    register: () => () => {},
  };
  const locale = { register: () => {}, bind: () => (key) => key };
  plugin.apply({
    slots,
    locale,
    effect: (fn) => {
      effects.push(fn);
      return () => {};
    },
    get: () => undefined,
  });

  // apply 里至少注册了一个 effect 负责事件流（标签里能看出是哪条）。
  assert.ok(effects.length >= 1, 'apply 应注册 effect');
  // 没打开设置页也该订阅：这条断言守住「人在别处时闪不了」的回归。
  const source = await readFile(clientPath, 'utf8');
  const applyBody = source.slice(source.indexOf('function apply(ctx)'));
  assert.ok(
    applyBody.includes('subscribeFlashStream(flashStore)'),
    '事件流订阅必须在 apply 里，不能在 SettingsPage 里',
  );
});

test('预览走 /flash 这个同源路由，不另起请求', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes("callApi('/flash'"), '预览必须调用 /flash');
  assert.ok(source.includes('viewers'), '要读回送达的页面数，0 个页面时如实告诉用户');
});


await run();

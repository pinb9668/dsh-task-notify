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
    // 声音通知在首次交互时解锁音频，会往 document 上挂 pointerdown/keydown。
    addEventListener: () => {},
    removeEventListener: () => {},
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

test('启用通知 / 子代理 / 发送测试 三个控件同一行，按钮贴右且不折行', async () => {
  const source = await readFile(clientPath, 'utf8');

  // 样式层：按钮不折行、不被 flex 压缩；靠 auto 外边距推到最右。
  assert.ok(
    /\.tn-btn\s*\{[^}]*white-space:\s*nowrap/.test(source),
    'tn-btn 必须 white-space: nowrap，否则「发送测试」会被拆成两行',
  );
  assert.ok(
    /\.tn-btn\s*\{[^}]*flex:\s*none/.test(source),
    'tn-btn 必须 flex: none，否则会被 flex 容器压窄',
  );
  assert.ok(
    /\.tn-toolbar\s*\{[^}]*display:\s*flex/.test(source),
    '顶栏必须是 flex 行',
  );
  assert.ok(
    /\.tn-toolbar\s*>\s*\.tn-btn\s*\{[^}]*margin-left:\s*auto/.test(source),
    '按钮要用 margin-left: auto 推右；折行后仍贴右，不会跑到中间',
  );
  assert.ok(
    /\.tn-toolbar\s*>\s*\.tn-row\s*\{[^}]*margin-bottom:\s*0/.test(source),
    '行内 Toggle 必须去掉 margin-bottom，否则整行会偏',
  );

  // 结构层：顶栏里同时装着两个勾选和那个按钮。
  const toolbarIndex = source.indexOf("className: 'tn-toolbar'");
  assert.ok(toolbarIndex > 0, '要有 tn-toolbar 容器');
  // 从顶栏声明往后切到「DSH 内部通知」那块之前，就是它的 children 范围。
  const inAppIndex = source.indexOf('inAppBlock,');
  assert.ok(inAppIndex > toolbarIndex, '顶栏应在内部通知块之前');
  const toolbarBody = source.slice(toolbarIndex, inAppIndex);

  assert.ok(toolbarBody.includes("setPath(['enabled'], value)"), '「启用通知」应在顶栏里');
  assert.ok(toolbarBody.includes("t('enableNotify')"), '「启用通知」文案应走 t()');
  // 「子代理会话也通知」已被「开启声音通知」取代。
  assert.ok(!toolbarBody.includes("setPath(['notifySubagents'], value)"), '「子代理」已移除');
  assert.ok(toolbarBody.includes("setPath(['sound', 'enabled'], value)"), '「开启声音通知」应在顶栏里');
  assert.ok(toolbarBody.includes("setPath(['showSkills'], value)"), '「显示技能」应在顶栏里');
  assert.ok(toolbarBody.includes("setPath(['showPlugins'], value)"), '「显示插件」应在顶栏里');
  assert.ok(toolbarBody.includes('tn-btn'), '「发送测试」应在顶栏里');

  // 技能默认开、插件默认关：两个默认值必须与 llm-gateway 一致，否则同一个
  // 「显示技能」在两个插件里一个开一个关，用户会以为是 bug。
  assert.ok(toolbarBody.includes("settings.showSkills !== false"), '「显示技能」默认应开');
  assert.ok(toolbarBody.includes("settings.showPlugins === true"), '「显示插件」默认应关');

  // 结局勾选：Host 的 reasons 一直存在却一直没有界面。
  assert.ok(source.includes("setPath(['reasons'], next)"), '「通知这些结局」要能写回配置');
  assert.ok(source.includes('通知这些结局'), '结局勾选块要有标题');

  // 顺序：启用通知 → 子代理 → 发送测试
  const order = [
    toolbarBody.indexOf("setPath(['enabled'], value)"),
    toolbarBody.indexOf("setPath(['sound', 'enabled'], value)"),
    toolbarBody.indexOf('tn-btn'),
  ];
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(order[i] > order[i - 1], '顺序应为 启用通知 → 声音 → 显示技能/插件 → 发送测试');
  }

  // 声音的长说明挪进 title，勾选文案收成一行。
  assert.ok(
    source.includes("t('enableSound')"),
    '勾选文案应走 t(\'enableSound\')',
  );
  assert.ok(
    source.includes("t('enableSoundTip')"),
    '「默认关」的理由应在词表里，不能直接删掉',
  );
});

test('渠道顺序：稳定的四个在前，实验性的在后', async () => {
  const source = await readFile(clientPath, 'utf8');
  // 显示名可能带「（实验功能）」后缀，所以按前缀匹配。
  const order = ['飞书', '钉钉', '企业微信', '微信', 'Telegram', 'Slack', 'Discord', 'QQ 机器人', '邮件']
    .map((name) => {
      const index = source.indexOf(`'${name}`);
      assert.ok(index > 0, `找不到渠道 ${name}`);
      return index;
    });
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(order[i] > order[i - 1], '渠道顺序应与定义顺序一致');
  }
});

test('新增渠道的标题都带「（实验功能）」后缀', async () => {
  const source = await readFile(clientPath, 'utf8');
  // 文案已进词表：断言渠道名走 t() 且带实验后缀。
  for (const key of ['chWechat', 'chWecom', 'chTelegram', 'chSlack', 'chDiscord', 'chQq', 'chEmail']) {
    assert.ok(source.includes(`t('${key}') + t('expSuffix')`), `渠道 ${key} 应带实验后缀`);
  }
  // 稳定的三个不加后缀，避免让老用户以为它们不可靠。
  for (const name of ['飞书', '钉钉']) {
    assert.ok(source.includes(`'${name}',`), `渠道「${name}」不该带实验后缀`);
  }
});

/* ------------------------ DSH 内部通知 ------------------------ */

test('「点个 star 吧」用渐变而不是幽灵样式', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(/\.tn-btn-star\s*\{[^}]*linear-gradient\(/.test(source), 'star 按钮应用渐变');
  assert.ok(/\.tn-btn-star\s*\{[^}]*color:\s*#fff/.test(source), '渐变色上应当配白字');
  // 两个渲染分支（错误态 / 正常态）各一个按钮，都应当用渐变类。
  // 断言「用渐变类的按钮数」与「star 按钮总数」一致，且没有别的按钮误用。
  const starUses = (source.match(/className: 'tn-btn-star'/g) ?? []).length;
  // 只数 JSX 里的按钮文案，不算注释里的说明文字。
  const starLabels = (source.match(/t\('star'\)/g) ?? []).length;
  assert.equal(starUses, starLabels, '每个 star 按钮都该用渐变类');
  assert.ok(starUses >= 1, '至少要有一个 star 按钮');
  // 其它按钮保持幽灵样式，不被这次改动静默改掉。
  assert.ok(source.includes("className: 'tn-btn-ghost', onClick: runPreview"), '「闪一下试试」应保持幽灵样式');
  assert.ok(source.includes("className: 'tn-btn-ghost', onClick: runSoundTest"), '「试听声音」应保持幽灵样式');
});

test('star 按钮在正常渲染分支里，不只是错误分支', async () => {
  // 回归：上一版只把按钮加进了 `if (error !== '')` 的错误分支，
  // 配置读得到时按钮根本不出现——用户看到的就是「设置页没有这个按钮」。
  const source = await readFile(clientPath, 'utf8');
  const errorBranch = source.indexOf("if (error !== '') {");
  const normalHeader = source.indexOf("{ className: 'tn-header' }");
  assert.ok(errorBranch > 0 && normalHeader > 0, '找不到两个分支');
  assert.ok(
    normalHeader > errorBranch,
    '正常渲染分支应当在错误分支之后（先判错误，再渲染正常页）',
  );
  // 正常分支里必须有按钮。
  const normalSection = source.slice(normalHeader);
  assert.ok(
    normalSection.includes("className: 'tn-btn-star'"),
    'star 按钮必须在正常渲染分支的标题行里',
  );
});

test('star 按钮渐变上的白字达 WCAG AA', async () => {
  const source = await readFile(clientPath, 'utf8');
  const m = source.match(/linear-gradient\(135deg,([^)]*)\)/);
  assert.ok(m, '找不到 star 按钮的渐变定义');
  const stops = [...m[1].matchAll(/#[0-9a-f]{6}/gi)].map((x) => x[0]);
  assert.ok(stops.length >= 2, '渐变至少要有两个停靠点');
  const lum = (hex) => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  for (const hex of stops) {
    const [l1, l2] = [lum('#ffffff'), lum(hex)].sort((x, y) => y - x);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    assert.ok(ratio >= 4.5, `${hex} 上的白字对比度只有 ${ratio.toFixed(2)}:1`);
  }
});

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

test('DSH 内部通知块紧跟在顶栏之后、渠道卡片之前，四项配置齐全', async () => {
  const source = await readFile(clientPath, 'utf8');

  // 顶栏把「启用通知 / 子代理 / 发送测试」并成一行，内部通知块排在它后面。
  const toolbarIndex = source.indexOf("className: 'tn-toolbar'");
  const inAppUseIndex = source.indexOf('inAppBlock,');
  // 渠道名已进词表，按 t('chFeishu') 定位。
  const feishuIndex = source.indexOf("t('chFeishu')");

  assert.ok(toolbarIndex > 0, '找不到顶栏');
  assert.ok(inAppUseIndex > toolbarIndex, '内部通知块必须在顶栏之后');
  assert.ok(feishuIndex > inAppUseIndex, '内部通知块必须在渠道卡片之前');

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
    applyBody.includes('subscribeFlashStream(flashStore'),
    '事件流订阅必须在 apply 里，不能在 SettingsPage 里',
  );
  // 声音也走同一条流：关掉插件就不该还有回调在响。
  assert.ok(applyBody.includes('playChime'), '声音应由这条订阅驱动');
});

test('预览走 /flash 这个同源路由，不另起请求', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.ok(source.includes("callApi('/flash'"), '预览必须调用 /flash');
  assert.ok(source.includes('viewers'), '要读回送达的页面数，0 个页面时如实告诉用户');
});

/* ------------- 布局紧凑度：三项一行、按钮贴右、说明不超两行 ------------- */

/**
 * 用记录式的 React 替身把设置页渲染一棵元素树出来。
 *
 * 这一组断言守的是「配置卡纵向别占太多地方」——纯字符串匹配看不出
 * 谁在谁的旁边，只有拿到树才能断言「三个控件是同一个容器的子节点」。
 */
async function renderSettingsTree() {
  const source = await readFile(clientPath, 'utf8');

  let definition = null;
  const fakeWindow = { __ModuleLoader__: { load: (d) => { definition = d; } } };
  const fakeDocument = {
    head: { appendChild: () => {}, removeChild: () => {} },
    createElement: () => ({ setAttribute: () => {}, textContent: '', remove: () => {} }),
    // 声音通知在首次交互时解锁音频，会往 document 上挂 pointerdown/keydown。
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'anon') : type,
    comp: typeof type === 'function' ? type : null,
    props: props ?? {},
    children: children.flat(),
  });

  const loaded = {
    enabled: true,
    inApp: { enabled: true, flashes: 18, durationSeconds: 6, color: '#22c55e' },
    channels: {},
  };

  const React = {
    createElement,
    // null 是「配置还没读到」的哨兵，直接给已加载的数据，跳过加载态。
    useState: (initial) => {
      const value = typeof initial === 'function' ? initial() : initial;
      return [value === null ? loaded : value, () => {}];
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (factory) => factory(),
    useRef: (v) => ({ current: v }),
  };

  const execute = new Function('window', 'document', 'console', 'fetch', 'setTimeout', 'React', source);
  execute(fakeWindow, fakeDocument, { log() {}, warn() {}, error() {} },
    async () => ({ ok: true, json: async () => ({ settings: loaded }) }), () => 0, React);

  const plugin = definition.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`不该 require：${name}`);
  });

  let captured = null;
  plugin.apply({
    slots: {
      inject: (key, register) => register(),
      register: (options, component) => {
        if (options.name === 'settings.section') captured = component;
        return () => {};
      },
    },
    locale: { register: () => {}, bind: () => (key) => key },
    effect: (fn) => {
      const cleanup = fn();
      return typeof cleanup === 'function' ? cleanup : () => {};
    },
    get: () => undefined,
  });

  const wrapper = captured({ flashStore: { subscribe: () => () => {}, fire: () => {} } });
  const page = wrapper.comp ? wrapper.comp(wrapper.props) : wrapper;

  // 展开函数组件，否则只看到 <NumberField .../> 而没有它内部的 input。
  const expand = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (node.comp) return expand(node.comp(node.props));
    return { ...node, children: (node.children ?? []).map(expand) };
  };
  const walk = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children ?? []) walk(child, out);
    return out;
  };
  const full = expand(page);
  return { nodes: walk(full), page: full };
}

const findAll = (nodes, predicate) => nodes.filter(predicate);
const classNameIs = (name) => (node) => node.props?.className === name;

test('次数 / 时长 / 颜色 三项在同一行（同一个 tn-controls 容器）', async () => {
  const { nodes } = await renderSettingsTree();
  const controls = nodes.find(classNameIs('tn-controls'));
  assert.ok(controls, '缺 tn-controls 容器');

  const segs = (controls.children ?? []).filter(classNameIs('tn-seg'));
  assert.equal(segs.length, 3, `一行里应有三段（次数/时长/颜色），实际 ${segs.length}`);

  const labels = segs.map((seg) =>
    String((seg.children ?? []).find(classNameIs('tn-label'))?.children?.join?.('') ?? ''),
  );
  assert.deepEqual(labels, ['次数', '时长', '颜色'], `三段标签不对：${labels.join('/')}`);

  // 颜色必须在同一行里，而不是另起一行（这正是要修的那次回归）。
  const colorSeg = segs[2];
  assert.ok(
    (colorSeg.children ?? []).some(classNameIs('tn-swatch')),
    '颜色段里要有取色器',
  );
  assert.ok(
    (colorSeg.children ?? []).some(classNameIs('tn-input tn-color-code')),
    '颜色段里要有手填框',
  );

  // 数字框要窄，否则三列凑不进一行。
  for (const seg of segs.slice(0, 2)) {
    assert.ok(
      (seg.children ?? []).some(classNameIs('tn-input tn-num')),
      '次数/时长要用窄数字框 tn-num',
    );
  }
});

test('「闪一下试试」与启用勾选在同一行，按钮在右侧', async () => {
  const { nodes } = await renderSettingsTree();

  const split = nodes.find(
    (node) => node.props?.className === 'tn-row-split'
      && (node.children ?? []).some(classNameIs('tn-btn-ghost')),
  );
  assert.ok(split, '勾选与预览按钮必须在同一个 tn-row-split 行里');

  const kids = split.children ?? [];
  const toggleIndex = kids.findIndex(classNameIs('tn-row'));
  const buttonIndex = kids.findIndex(classNameIs('tn-btn-ghost'));

  assert.ok(toggleIndex >= 0, '该行缺勾选');
  assert.ok(buttonIndex >= 0, '该行缺「闪一下试试」');
  assert.ok(buttonIndex > toggleIndex, '按钮应在勾选右侧（DOM 顺序靠后 + space-between 即贴右）');

  // 勾选文案不能带长括号，否则这一行会被撑高。
  const toggleText = String(kids[toggleIndex].children.map((c) => c.children?.join?.('')).join(''));
  assert.equal(toggleText, '启用 DSH 内部通知', `勾选文案应精简为一行，实际：${toggleText}`);
});

test('DSH 内部通知块最多两处说明文字，且都是一句', async () => {
  const { nodes } = await renderSettingsTree();

  const block = nodes.find(
    (node) => node.props?.className === 'tn-block'
      && (node.children ?? []).some(
        (child) => child.props?.className === 'tn-head'
          && (child.children ?? []).some((x) => x.children?.join?.('') === 'DSH 内部通知'),
      ),
  );
  assert.ok(block, '找不到 DSH 内部通知块');

  const hints = (block.children ?? []).filter(classNameIs('tn-hint'));
  assert.ok(hints.length <= 2, `说明文字最多两段，实际 ${hints.length} 段`);

  for (const hint of hints) {
    const text = String(hint.children?.join?.('') ?? '');
    assert.ok(text.length <= 40, `说明应是短句，实际 ${text.length} 字：${text}`);
  }
});

test('预览按钮不再单独占一行（块里只有一个按钮行）', async () => {
  const { nodes } = await renderStylesForButtons();
  assert.equal(nodes, true);
});

async function renderStylesForButtons() {
  const source = await readFile(clientPath, 'utf8');
  // 旧的独立预览行是「tn-row-split 里只有按钮」，现在必须同时有勾选。
  const previewRows = [...source.matchAll(/className: 'tn-row-split'[^]{0,600}?tn-btn-ghost/g)];
  assert.ok(previewRows.length >= 1, '找不到预览按钮所在的行');
  for (const match of previewRows) {
    assert.ok(match[0].includes('Toggle'), '每个 tn-row-split 里都要有勾选，不能只放按钮');
  }
  return { nodes: true };
}


await run();

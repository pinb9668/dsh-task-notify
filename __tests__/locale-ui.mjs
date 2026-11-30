#!/usr/bin/env node
/**
 * 设置页的本地化回归测试。
 *
 * 用户实际报告：DSH 切成英文后，设置页仍有中文。
 *
 * 守两个具体的坑：
 *   1. 词表里有词条，但代码里传的仍是中文字面量（漏改）；
 *   2. 模块级常量在翻译函数绑定语言之前就求值了——结局勾选框
 *      `REASON_LABELS` 就是这样，切英文时那五个框不变。
 *
 * 做法：用 `active: 'en-US'` 渲染整页，断言**输出（含组件 props）里不出现
 * 任何中日韩字符**。只查渲染文本不够：Toggle / Field 的 label 是 props，
 * 文本提取器不会展开它们，而勾选框文案正是 props。
 */

import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

let hookIndex = 0;
let states = [];
let effects = [];
const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.length ? children : undefined } }),
  useState(initial) {
    const i = hookIndex++;
    if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
    return [states[i], (n) => { states[i] = typeof n === 'function' ? n(states[i]) : n }];
  },
  useEffect(fn) { effects.push(fn) },
  useCallback(fn) { return fn },
};

globalThis.window = { __ModuleLoader__: { load({ factory }) { globalThis.__p = factory((n) => n === 'react' ? React : {}); } } };
globalThis.document = {
  head: { appendChild() {}, removeChild() {} },
  createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
  addEventListener() {}, removeEventListener() {},
};
globalThis.EventSource = function () { this.addEventListener = () => {}; this.close = () => {}; };

new Function(source)();

const registered = [];
const ctx = {
  locale: {
    bind: () => (k) => k,
    register: () => () => {},
    getLocale: () => ({ active: 'en-US' }),
    subscribe: () => () => {},
  },
  effect: (fn) => { try { fn() } catch { /* 测试环境 */ } },
  slots: { inject: (o, fn) => fn(), register: (o, c) => { registered.push({ o, c }); return () => {} } },
  get: () => undefined,
};
__p.apply(ctx);

const SAMPLE = {
  ok: true,
  settings: {
    enabled: true,
    reasons: ['completed', 'error', 'blocked', 'max-tokens'],
    notifySubagents: false,
    showSkills: true,
    showPlugins: false,
    lang: 'en',
    maxExcerptChars: 400,
    timeoutMs: 8000,
    inApp: { enabled: true, flashes: 18, durationSeconds: 6, color: '#22c55e' },
    sound: { enabled: false, volume: 0.5 },
    channels: {
      feishu: { enabled: false, webhook: '', secret: '' },
      dingtalk: { enabled: false, webhook: '', secret: '' },
      wecom: { enabled: false, webhook: '' },
      wechat: { enabled: false, serverchanSendKey: '', wxpusherAppToken: '' },
      telegram: { enabled: false, botToken: '', chatId: '' },
      slack: { enabled: false, webhook: '', botToken: '', channel: '' },
      discord: { enabled: false, webhook: '' },
      qq: { enabled: false, appId: '', appSecret: '', openid: '', groupOpenid: '' },
      email: { enabled: false, host: '', port: 465, user: '', pass: '', to: '' },
    },
  },
};
globalThis.fetch = async () => ({ ok: true, json: async () => SAMPLE });

const page = registered.find((r) => r.o.id === 'task-notify');
if (page === undefined) {
  console.error('未注册 settings.section#task-notify');
  process.exit(1);
}

const el = page.c(undefined);
const Settings = el.type;
Settings(el.props);
for (const fn of effects.splice(0)) fn();
await new Promise((r) => setTimeout(r, 20));
hookIndex = 0;
const tree = Settings(el.props);

const textOf = (node) => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node !== 'object') return '';
  return textOf(node.props?.children);
};

// 收集渲染文本 + 所有字符串型 props（Toggle/Field 的 label 在这里）。
const propStrings = [];
(function walk(node) {
  if (node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(walk); return }
  for (const value of Object.values(node.props ?? {})) {
    if (typeof value === 'string') propStrings.push(value);
    else if (typeof value === 'object') walk(value);
  }
  walk(node.props?.children);
})(tree);
const all = `${propStrings.join(' ')} ${textOf(tree)}`;

const cjk = [...new Set((all.match(/[\u4e00-\u9fff]+/g) ?? []))];
if (cjk.length > 0) {
  console.error('英文界面里仍有中文：', cjk.join(' | '));
  process.exit(1);
}
for (const en of ['Enable notifications', 'Notify for these outcomes', 'in-app notification']) {
  if (!all.includes(en)) {
    console.error(`英文界面缺少「${en}」`);
    process.exit(1);
  }
}
console.log(`✓ 英文环境下整页无中文残留（${all.length} 字符）`);

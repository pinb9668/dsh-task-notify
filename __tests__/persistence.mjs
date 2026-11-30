#!/usr/bin/env node
/**
 * 配置持久化的回归测试。
 *
 * 守的是用户反复报告的那个 bug：**升级/重装插件后配置全丢**。
 *
 * 根因是配置活错了地方——旧实现写回 profile patch 里插件行的 config，
 * 卸载时那一行被删、重装时又从 bundle 自带的 patch 重新插入默认值。
 * 现在落在独立的 ~/.dsh/dsh-task-notify.json，与插件安装位置无关。
 *
 * 这一组用假 HOME 跑，不碰真实配置。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createConfigStore } from '../src/config-store.js';
import { normalizeConfig } from '../index.js';

let failures = 0;
let passed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const newStore = (filePath, patchConfig = {}) => createConfigStore({
  filePath,
  readPatchConfig: () => patchConfig,
  normalize: normalizeConfig,
  log: () => {},
});

test('文件不存在时回落到 patch 里的老配置（老用户升级不丢）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tn-persist-'));
  try {
    const store = newStore(join(dir, 'cfg.json'), {
      channels: { dingtalk: { enabled: true, webhook: 'https://old-hook' } },
      reasons: ['completed', 'max-tokens'],
    });
    const raw = store.read();
    assert.equal(raw.channels.dingtalk.enabled, true, '老配置里的渠道应当读得到');
    assert.equal(raw.channels.dingtalk.webhook, 'https://old-hook');
    assert.deepEqual(raw.reasons, ['completed', 'max-tokens']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('保存后写进独立文件，且内容完整', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tn-persist-'));
  try {
    const filePath = join(dir, 'cfg.json');
    const store = newStore(filePath, { enabled: true });
    const { saved } = store.setPath(['channels', 'telegram', 'botToken'], 'BOT-1');
    assert.equal(saved, true);
    assert.ok(existsSync(filePath), '应当生成配置文件');
    const written = JSON.parse(readFileSync(filePath, 'utf8'));
    assert.equal(written.channels.telegram.botToken, 'BOT-1');
    // 写出去的是归一化后的完整快照，下次读不用再猜缺了什么。
    assert.ok(Array.isArray(written.reasons), '应当带完整的 reasons');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('文件优先于 patch：文件存在时 patch 的旧值不再生效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tn-persist-'));
  try {
    const filePath = join(dir, 'cfg.json');
    const store = newStore(filePath, { maxExcerptChars: 111 });
    store.setPath(['maxExcerptChars'], 555);
    // 模拟「卸载重装」：patch 回到 bundle 默认值，文件不受影响。
    const afterReinstall = newStore(filePath, { maxExcerptChars: 400 });
    assert.equal(afterReinstall.read().maxExcerptChars, 555, '重装后应当沿用文件里的值');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('配置文件损坏时回落到 patch，而不是让插件崩掉', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tn-persist-'));
  try {
    const filePath = join(dir, 'cfg.json');
    writeFileSync(filePath, '{ 这不是 JSON', 'utf8');
    const store = newStore(filePath, { maxExcerptChars: 320 });
    assert.equal(store.read().maxExcerptChars, 320);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('拒绝写空列表（会回落成默认值，看起来像没保存）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tn-persist-'));
  try {
    const store = newStore(join(dir, 'cfg.json'));
    assert.throws(() => store.setPath(['reasons'], []), /不能把列表清空/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('写入是原子的：中途失败不会留下半截文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tn-persist-'));
  try {
    const filePath = join(dir, 'cfg.json');
    const store = newStore(filePath);
    store.setPath(['enabled'], true);
    const good = readFileSync(filePath, 'utf8');
    // 再写一次，文件始终能完整解析（临时文件 + rename 的语义）。
    store.setPath(['enabled'], false);
    assert.doesNotThrow(() => JSON.parse(readFileSync(filePath, 'utf8')));
    assert.notEqual(good, readFileSync(filePath, 'utf8'), '第二次写入应当生效');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const { name, fn } of tests) {
  try {
    await fn();
    passed += 1;
    console.log(`✓ ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`✗ ${name}`);
    console.error(`  ${error?.message ?? error}`);
  }
}

console.log(`\n${failures === 0 ? '全部通过' : '有失败'}（通过 ${passed}/${tests.length}）`);
process.exit(failures === 0 ? 0 : 1);

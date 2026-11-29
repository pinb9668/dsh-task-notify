#!/usr/bin/env node
/**
 * 渠道配置与真机验证脚本。
 *
 * 用法：
 *   node tools/configure-channel.mjs feishu   <Webhook> [签名密钥]
 *   node tools/configure-channel.mjs dingtalk <Webhook> [加签密钥]
 *   node tools/configure-channel.mjs wecom    <Webhook>
 *
 * 它做三件事：
 *   1. 用给定凭据发一条真实测试消息，确认对方真的收到；
 *   2. 只有第 1 步成功，才把配置写进 profile 的补丁层；
 *   3. 写完从文件读回，再发一条，确认落盘的凭据也能通。
 *
 * 第 1 步失败就什么都不写——不留一个配好了却发不出去的通道。
 * 已存在的其它渠道配置会被保留，只改目标渠道。
 */

import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { sendToChannel } from '../src/channels.js';

const PATCH = join(homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
const LABEL = { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信', wechat: '微信' };

const [kind, webhook, secret = ''] = process.argv.slice(2);

if (!kind || !LABEL[kind]) {
  console.error('用法：node tools/configure-channel.mjs <feishu|dingtalk|wecom> <Webhook> [密钥]');
  process.exit(2);
}
if (!webhook || !/^https?:\/\//.test(webhook)) {
  console.error('Webhook 必须是一个 http(s) 地址');
  process.exit(2);
}

const log = (message) => console.log(message);

const TEST_MESSAGE = {
  title: `任务完成通知 · ${LABEL[kind]}连接测试`,
  body: [
    `**✅ ${LABEL[kind]}通道已接通**`,
    '',
    '**📋 任务概要**',
    '> 这条消息由 dsh-task-notify 发出。看到它就说明 Webhook 配置正确，',
    '> 此后每个回合结束都会收到同格式的通知。',
    '',
    '**⏱️ 耗时**',
    '> 3分12秒',
    '',
    '**🔢 token 消耗**',
    '> 输入 12,340　输出 2,891',
    '> 合计 **15,231**',
  ].join('\n'),
};

/* ---------------- 第 1 步：用给定凭据发真实消息 ---------------- */

log(`① 用给定凭据向${LABEL[kind]}发送测试消息…`);
const probe = await sendToChannel(
  { enabled: true, webhook, secret },
  kind,
  TEST_MESSAGE,
  { timeoutMs: 15000, log },
);

if (!probe.ok) {
  console.error(`\n✗ 测试失败：${probe.detail ?? '未知原因'}`);
  console.error('未写入任何配置。请检查 Webhook 地址与密钥后重试。');
  process.exit(1);
}
log(`✓ 发送成功${probe.detail ? `（${probe.detail}）` : ''}`);

/* ---------------- 第 2 步：写入 profile 补丁层 ---------------- */

log('\n② 写入配置…');

const original = await readFile(PATCH, 'utf8');
const backup = `${PATCH}.bak-${kind}-${Date.now()}`;
await copyFile(PATCH, backup);
log(`   备份：${backup}`);

const yaml = (await import(join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'js-yaml', 'index.js'))).default;

/** 读出已有配置，只改目标渠道，其余保持原样。 */
const parsed = yaml.load(original) ?? [];
const existing = Array.isArray(parsed) ? parsed.find((row) => row && row.id === 'task-notify') : null;
const baseConfig = existing?.config ?? {};
const baseChannels = baseConfig.channels ?? {};

const channels = {
  feishu: { enabled: false, webhook: '', secret: '', ...(baseChannels.feishu ?? {}) },
  dingtalk: { enabled: false, webhook: '', secret: '', ...(baseChannels.dingtalk ?? {}) },
  wecom: { enabled: false, webhook: '', ...(baseChannels.wecom ?? {}) },
  wechat: {
    enabled: false,
    serverchanSendKey: '',
    wxpusherAppToken: '',
    ...(baseChannels.wechat ?? {}),
  },
};

// 只改目标渠道
channels[kind].enabled = true;
channels[kind].webhook = webhook;
if (secret !== '' && 'secret' in channels[kind]) channels[kind].secret = secret;

const config = {
  enabled: baseConfig.enabled !== false,
  reasons: Array.isArray(baseConfig.reasons) && baseConfig.reasons.length > 0
    ? baseConfig.reasons
    : ['completed', 'error', 'blocked'],
  notifySubagents: baseConfig.notifySubagents === true,
  maxExcerptChars: Number.isSafeInteger(baseConfig.maxExcerptChars) ? baseConfig.maxExcerptChars : 400,
  timeoutMs: Number.isSafeInteger(baseConfig.timeoutMs) ? baseConfig.timeoutMs : 8000,
  channels,
};

const q = (value) => `'${String(value).replace(/'/g, "''")}'`;

const block = [
  `# >>> task-notify config (由 configure-channel.mjs 生成，可手改) >>>`,
  `- id: task-notify`,
  `  name: 'dsh-task-notify'`,
  `  config:`,
  `    enabled: ${config.enabled}`,
  `    reasons:`,
  ...config.reasons.map((r) => `      - ${r}`),
  `    notifySubagents: ${config.notifySubagents}`,
  `    maxExcerptChars: ${config.maxExcerptChars}`,
  `    timeoutMs: ${config.timeoutMs}`,
  `    channels:`,
  `      feishu:`,
  `        enabled: ${channels.feishu.enabled}`,
  `        webhook: ${q(channels.feishu.webhook)}`,
  `        secret: ${q(channels.feishu.secret)}`,
  `      dingtalk:`,
  `        enabled: ${channels.dingtalk.enabled}`,
  `        webhook: ${q(channels.dingtalk.webhook)}`,
  `        secret: ${q(channels.dingtalk.secret)}`,
  `      wecom:`,
  `        enabled: ${channels.wecom.enabled}`,
  `        webhook: ${q(channels.wecom.webhook)}`,
  `      wechat:`,
  `        enabled: ${channels.wechat.enabled}`,
  `        serverchanSendKey: ${q(channels.wechat.serverchanSendKey)}`,
  `        wxpusherAppToken: ${q(channels.wechat.wxpusherAppToken)}`,
  `# <<< task-notify config <<<`,
].join('\n');

// 先删掉所有旧的 task-notify 相关块（含早期只写飞书的格式），再追加新块。
const cleaned = original
  .replace(/# >>> task-notify config[^\n]*>>>[\s\S]*?# <<< task-notify config <<<\n?/g, '')
  .replace(/# >>> task-notify feishu[^\n]*>>>[\s\S]*?# <<< task-notify feishu <<<\n?/g, '');

const base = cleaned.endsWith('\n') ? cleaned : `${cleaned}\n`;
await writeFile(PATCH, `${base}\n${block}\n`, 'utf8');
log(`   ✓ 已写入（${LABEL[kind]} 已启用，其余渠道保持原状）`);

/* ---------------- 第 3 步：从文件读回再发一条 ---------------- */

log('\n③ 从写好的配置读回，再发一条确认…');

const reread = yaml.load(await readFile(PATCH, 'utf8'));
const row = Array.isArray(reread) ? reread.find((r) => r && r.id === 'task-notify') : null;
if (!row) {
  console.error('   ✗ 写进去的条目读不出来，请检查文件');
  process.exit(1);
}
// 确认没有残留的旧块
const stillOld = (await readFile(PATCH, 'utf8')).includes('# >>> task-notify feishu');
if (stillOld) console.error('   ! 仍有旧的 feishu 配置块残留，建议手工清理');

const target = row.config.channels[kind];
log(`   读回：enabled=${target.enabled} webhook=${String(target.webhook).slice(0, 52)}…`);

const verify = await sendToChannel(
  { enabled: target.enabled === true, webhook: target.webhook, secret: target.secret },
  kind,
  {
    title: `任务完成通知 · ${LABEL[kind]}配置已生效`,
    body: `**✅ 配置已写入并读回成功**\n\n此后每个回合结束都会推送到这里。`,
  },
  { timeoutMs: 15000, log },
);

if (!verify.ok) {
  console.error(`\n✗ 读回后发送失败：${verify.detail ?? '未知原因'}`);
  console.error(`配置已写入，但请检查。备份在 ${backup}`);
  process.exit(1);
}
log('   ✓ 读回后发送成功');

console.log(`\n完成。${LABEL[kind]}通道已配置并验证。`);
console.log('重启 DSH 后生效（设置页勾选状态也会一起刷新）。');

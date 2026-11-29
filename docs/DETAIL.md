# 任务完成通知

每个回合结束后，把 **任务概要 + 耗时 + token 消耗** 推送到你配置的群机器人；
勾选 **DSH 内部通知** 还能让整个程序背景按指定次数、时长与颜色闪动。

支持的渠道：**企业微信、飞书、钉钉**（个人都能免费开通），**微信**通道预留
Server酱 / WxPusher 凭据位。

## DSH 内部通知

设置页「启用通知」下面就是这一块，四项配置：

| 项 | 默认 | 范围 |
|---|---|---|
| 启用 DSH 内部通知 | 关 | — |
| 闪动次数 | 18 | 1–60 |
| 闪动时长 | 6 秒 | 1–80 |
| 闪动颜色 | `#22c55e` | 取色器，或 `#rgb` / `#rrggbb` / `rgb()` / `hsl()` |

**次数与时长是两个独立的数字**，总时长均分给每一次：6 秒 18 次 =
每 333 毫秒一个明暗周期（彩色、白色各约 167 毫秒）。想要更慢就加时长，
想要更急就加次数。

实现上分两头：

- Host 半身在 `turn/end` 时通过一条 SSE 路由 `/api/task-notify/events`
  广播一条 `flash` 事件（带次数、时长、颜色、结局徽标）；
- Client 半身把事件流接在 `apply` 上（所以**不打开设置页也会闪**），
  收到事件后在 `shell.overlay` 里渲染一层 `pointer-events: none` 的覆层，
  用 CSS keyframes 播完指定次数就自动卸载。

覆层不改主题变量、不碰 `document.body`、不替换任何宿主节点——宿主切主题、
切字号时不会有东西和它打架。系统开了「减少动态效果」时动画关闭，只留一层
静态罩子。

## 通知内容

只报三块，不含会话 ID、git 分支这类噪音：

1. **任务概要** —— 本轮最后一段回复（不含思考过程）+ 工具调用次数
2. **耗时** —— `turn/start` 到 `turn/end` 的真实时间差，中文格式化（`3分12秒`）
3. **token 消耗** —— 输入 / 输出 / 合计，有缓存命中会额外标注

## 接入引导

### 企业微信

群 → 群机器人 → 添加机器人 → 创建 → 复制 Webhook。

### 飞书

群 → 设置 → 群机器人 → 添加 → 自定义机器人 → 复制 Webhook。
开启签名校验的话，密钥一并填入。

### 钉钉

群 → 智能群助手 → 添加机器人 → 自定义 → 安全设置勾选**加签** → 复制 Webhook 与密钥。
钉钉的加签是强制的，插件会自动补 `timestamp` 与 `sign`。

### 微信

微信不开放第三方推送到个人号，合规路径是经服务号中转：

- **Server酱**（`sct.ftqq.com`）：微信扫码登录领 SendKey
- **WxPusher**（`wxpusher.zjiecode.com`）：注册拿 appToken

个人身份无法自建服务号——微信公众平台官方规则里，服务号主体只能是
政府 / 媒体 / 企业 / 其他组织，个人不提供该选项。所以插件默认走服务商通道。

## 诚实边界

| 情况 | 表现 |
|---|---|
| 上游没给 usage | 显示「本轮未提供用量数据」，**不填 0** |
| webhook 失效（HTTP 200 + 业务错误码） | 判为失败，带服务端原文 |
| 200 但正文不是 JSON | 记为「已送出不可确认」，不冒充成功 |
| 网络异常 / 超时 | 记日志，**绝不抛出，绝不阻塞 agent** |

## 配置示例

```yaml
- insert:
    - id: task-notify
      name: '@morgan9668/dsh-task-notify'
      config:
        enabled: true
        reasons: [completed, error, blocked]
        inApp:
          enabled: true
          flashes: 18
          durationSeconds: 6
          color: '#22c55e'
        channels:
          wecom:
            enabled: true
            webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
          feishu:
            enabled: true
            webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
            secret: ''
          dingtalk:
            enabled: true
            webhook: 'https://oapi.dingtalk.com/robot/send?access_token=...'
            secret: 'SEC...'
          wechat:
            enabled: false
            serverchanSendKey: ''
            wxpusherAppToken: ''
```

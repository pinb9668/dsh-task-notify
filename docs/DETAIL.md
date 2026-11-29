# 任务完成通知

每个回合结束后，把 **任务概要 + 耗时 + token 消耗** 推送到你配置的群机器人。

支持的渠道：**企业微信、飞书、钉钉**（个人都能免费开通），**微信**通道预留
Server酱 / WxPusher 凭据位。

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

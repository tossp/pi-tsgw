# pi-tsgw

自用的 Pi 扩展，为喜鹊（Magpie）提供模型目录、请求适配、联网搜索、语音生成与转写、图片生成与编辑、视频生成、分类模型及配套工作流，并提供可选的 IMAP／SMTP 邮件与 DAV 日历、联系人组件。以 MIT 许可证公开。

## 安装

需要 Pi 1.10.0 或以上稳定版。

```bash
pi install npm:pi-tsgw
```

也可使用 `pi install git:github.com/tossp/pi-tsgw`，安装后执行 `/reload`。

## 最小配置

在 Pi 用户目录的 `settings.json` 中设置网关地址（默认目录为 `~/.pi/agent`）：

```json
{
  "tsgw": {
    "baseUrl": "https://magpie.example.com"
  }
}
```

将占位地址替换为实际网关地址，通过 `/login` 选择 `tsgw` 配置密钥，然后执行 `/reload`。
使用 `/tsgw` 打开目录与额度菜单，`/tsgw-refresh` 强制刷新。点击 Pi Web v0.21.0 或更新版本的底部 TSGW 状态或运行 `/tsgw status`，可在右侧查看目录状态和已有额度读数。Pi CLI 中 `/tsgw status` 打开可翻页的终端视图。
网关目录含 `magpie_label` 时自动识别为 Magpie，识别结果随目录缓存并在当前宿主进程内共享。识别后可在 `/tsgw` 查看状态与按厂商／来源展开的额度、重新读取卡片或明确确认刷新上游；普通查看只读网关缓存，刷新按 provider／账户匹配范围执行，同名卡片可能共同刷新。

使用该网关的正常用户任务完成后，异步读取一次全局额度卡片，同一网关和凭据在当前宿主进程内共享读数与 60 秒复用窗口；切换会话或模型保留已有读数，空闲不轮询，不自动刷新供应商。底部仅显示 OpenAI 的最高已知剩余比例：先取每个账户共同限制窗口中的最低值，再取可用 OpenAI 账户的最高值；无有效读数时隐藏额度项，有效旧读数标记为旧。其他厂商及余额在详情中查看，不跨账户相加。完整窗口、读数时间和会话状态仍可在 `/tsgw` 查看；状态报告的模型名可能是请求别名，不代表实际路由成员。

插件默认在指向已配置网关的 `tsgw` 聊天请求中用 `X-Magpie-Session` 传递宿主会话 ID，保留调用方已有同名头。可在 `settings.json` 的 `tsgw` 中设置 `"traceHeaders": false` 关闭插件补头，但不禁用宿主原生会话头或网关侧记录；网关已开启对话记录时，会话标识可能使其归集并保存对话。

在持久主会话输入 `/goal` 打开面板，`/goal 目标正文` 开启，`/goal off` 关闭。自动续跑需要支持 `tsgw/v1/session-activity` 和 `tsgw/v1/session-stop` 的 tsgw-agent 及可用的 `gemini-decision-2`。主运行正常停止且无后台工作时，目标和近期会话材料会发送给分类模型，产生额外调用。判断停止后先关闭再请求总结。重载默认关闭。`goal_set` 改用 `enabled` 与可选的 `objective`，不再接受预算、进度或证据参数。详见[目标技能](skills/tsgw-goal/SKILL.md)。

`/insagent` 显式安装标准子代理：覆盖当前定义，删除已退出清单的 `tsgw-*.md`，在代理目录的 `settings.json` 中启用 Agent 并停用 Pi Web 内置代理，最后自动重载当前会话；其他自定义代理和无关设置保留。

## 工具入口

图片、音频、视频、上传、代理搜索、邮件及 DAV 工具均为 `deferred` 注册，通过 codemode 按需发现和调用，不默认声明完整工具 schema。可在 codemode 脚本中用 `return await api("tsgw_dav")` 查看命名空间，或用 `return await api("tsgw_dav_accounts")` 查看具体工具。用法见[图片技能](skills/tsgw-image-generation/SKILL.md)、[音频技能](skills/tsgw-audio/SKILL.md)、[视频技能](skills/tsgw-video-generation/SKILL.md)、[上传技能](skills/tsgw-upload/SKILL.md)、[搜索技能](skills/tsgw-search/SKILL.md)、[邮件技能](skills/tsgw-email/SKILL.md)及[DAV 技能](skills/tsgw-dav/SKILL.md)。

图片生成和编辑默认使用 `gpt-image-2`，可传 `model` 指定网关支持的图片模型 ID。图片调用复用宿主认证，失败不自动重试或换模型。

`tsgw_generate_audio` 默认保存到本地临时文件，传 `output: "inline"` 可直接取得音频块。转写的 `audio` 和声音克隆的 `reference` 均支持 `{ path }`。

视频生成须指定完整渠道和模型 ID。用 `tsgw_generate_video` 提交，凭返回的任务 ID 调用 `tsgw_video_status` 查询，完成后用 `tsgw_download_video` 保存到本地临时目录。

本地上传工具名为 `tsgw_upload_local_file`，不再提供旧名 `upload_local_file`；已有调用需更新。`tsgw_search({ query })` 仅使用可用目录内的 GPT 实时搜索，支持原生搜索的 TSGW 主模型也可调用。旧调用需移除 `mode` 参数。旧全局 `tsgw.tsSearch` 和 `/tsgw-search` 设置入口已移除，底部仅保留 TSGW 入口。

## 可选邮件配置

邮件工具通过 codemode 按需发现；调用缺配置时会提示所需字段。在宿主用户目录配置统一的 `tsgw.json`（权限 `0600`），顶层按 `imap`、`smtp` 等协议类型分组，每组为 ID 到配置的映射；不同类型可使用同名 ID，IMAP 与 SMTP 可独立配置。以下地址与密码均为占位内容：

```json
{
  "imap": {
    "inbound": {
      "host": "imap.example.invalid",
      "port": 993,
      "tls": "implicit",
      "user": "<登录账号>",
      "password": "<应用密码>",
      "trashMailbox": "<回收站完整路径>",
      "junkMailbox": "<垃圾邮件箱完整路径>"
    }
  },
  "smtp": {
    "outbound": {
      "host": "smtp.example.invalid",
      "port": 587,
      "tls": "starttls",
      "user": "<登录账号>",
      "password": "<应用密码>",
      "fromAddress": "sender@example.invalid",
      "allowSenderOverride": false
    }
  }
}
```

发信未指定 SMTP 时默认使用 `smtp` 组按对象枚举顺序注册的首项，显式指定账户优先，失败不切换；文件中不再配置 `defaultSmtp`。旧 `tsgw-email.json` 不再读取，不会自动迁移或删除；迁移时保留原账户字段，并通过账户工具返回的 `defaultSmtp` 核对默认身份；纯数字 ID 按对象枚举规则排序，必要时显式指定 SMTP。首次配置可在提示后重试；已加载账户的修改通过 `/reload` 生效，不在启动时连接服务。密码仅在本地填写，不要贴进聊天。

`implicit` 表示连接即 TLS；`starttls` 必须成功升级 TLS，均校验证书。SMTP 可选 `fromName` 和 `envelopeFrom`；未配置后者时信封发件人跟随最终 From。`allowSenderOverride: true` 允许自定义发件地址和名称；可配非空 `allowedFromDomains` 数组限定最终 From 的域（含默认地址），忽略大小写，兼容 Unicode／Punycode，子域须单列；省略则不额外限制域，不影响已有配置。该字段不限制独立的 `envelopeFrom`，也不验证 SPF／DKIM／DMARC 或保证投递成功。邮件工具统一使用 `tsgw_email_` 前缀，通过 codemode 的 `tsgw_email` 命名空间按需发现。无后台同步、磁盘缓存、自动重发、出口切换或发送后存档；读取不自动标已读。附件仅允许当前工作目录或系统临时目录，不允许访问宿主配置目录，符号链接按真实路径校验。超出读取预算、原始头部不是合法 UTF-8，或 inline 文本附件会被库转换字符集／flowed 格式时，会明确报告，不把截断或改写内容当作完整原文。

## 可选 DAV 配置

在同一 `tsgw.json` 的 `dav` 组按 ID 添加配置，不创建独立文件：

```json
{
  "dav": {
    "work": {
      "url": "https://dav.example.invalid/",
      "user": "<登录账号>",
      "password": "<应用密码>",
      "timeZone": "Asia/Shanghai"
    }
  }
}
```

`timeZone` 可省略，但事件展开必须在调用时明确时区；不用主机时区推断。密码为本地填写的普通字符串，不支持命令或环境变量占位符。根 URL 的服务发现使用标准 `/.well-known/caldav`／`carddav` 入口，最多跟随三次同源跳转；配置具体服务路径时按原路径发现，不探测其他端口或厂商私有路径。资源读取不跟随跳转，始终校验证书。

通过 codemode 发现 `tsgw_dav`，先 `accounts`，再以明确账户和类型调用 `collections`；列表须传实际集合，详情使用返回的资源 URL。提供账户、集合，日程／待办／日记／联系人的 list/get/create/update/delete，以及多字段 contact_search；创建、修改、删除均须明确授权。更新或删除先读取并核对调用方确认的强 ETag，冲突不重试；日历删除针对整资源，不是某次展开实例。日程读取所选日历全部事件资源，再由库按明确时区与窗口展开过滤，避免服务端时区不同导致漏项；代价是大日历读取量较大。待办与日记只返回已存储组件；正常摘要不包含原文，正常详情用 `raw: true` 取得源文本；解释失败的资源保留原文与诊断，并分别标明资源获取和业务结果的完整性，不当作无匹配或已知空闲。日历可仅凭实际资源 URL 与 `raw: true` 取整资源。读取和搜索超过结果预算会明确失败，不截断原文或列表。创建、更新和无变化候选均检查最终整份资源；源异常修订信息不能借自动刷新掩盖，无法修正或验证则停写。写工具只返回身份、版本与结果，不在内部回读；REMOTE_RESULT_UNKNOWN 表示可能已生效，应先核对目标，不能自动重发。

DAV 业务调用需要 Node.js 24+ 及可选依赖 `davkit`；Node.js 22 或省略 optional 依赖仍可加载插件并发现工具，调用 DAV 时返回环境指导，不影响其他能力，也不会自动安装依赖或改用旧 MCP。注册阶段不读配置或联网；DAV 配置按次调用加载，不自动迁移旧 DAV 凭据、切换账号或重试。

开发维护约定见 [AGENTS.md](https://github.com/tossp/pi-tsgw/blob/main/AGENTS.md)。

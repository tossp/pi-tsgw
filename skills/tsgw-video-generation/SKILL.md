---
name: tsgw-video-generation
description: 使用 TSGW 生成视频、将图片作为首尾帧或主体参考、查询视频进度或下载已完成的成片时使用。
license: MIT
---

# 视频生成

通过 codemode 用 `await api("tsgw_video")` 查看工具签名。生成可能计费。仅提交用户授权的提示词和图片，确认所选渠道符合用户的额度与费用要求。没有默认模型，不自动切换渠道。

## 选择渠道和输入

- `minimax-code/` 或 `xcm/minimax-code/` 后接 `MiniMax-H3`（4–15 秒，768P 或 2K）、`MiniMax-H3-Max`（5–15 秒，480P 或 768P）或 `MiniMax-Hailuo-2.3`（6 或 10 秒，768P 或 1080P）。`xcm/` 按同名模型映射请求，实际可用组合取决于远端。
- `workbuddy/kling-video-v3` 与 `workbuddy/minimax-video-h3` 采用渠道动态规格。Kling 使用尾帧时需要首帧。WorkBuddy 不接受 `reference_images`。
- `seconds` 表示整数秒，`resolution` 为分辨率，`aspect_ratio` 为宽高比。省略的参数由渠道决定。用户明确要求的规格无法满足时先说明，避免擅自改动。
- 图生视频使用 `input_reference` 首帧、`last_frame` 尾帧，宽高比由图片决定。主体参考使用 `reference_images`，与首尾帧互斥。最多提交 9 张，是否支持以具体型号为准。
- 图片只填 Pi 主机的本地 PNG、JPEG 或 WebP 路径，相对路径基于当前工作目录。工具会读取原始文件并发送至网关，单张小于 50 MB，合计不超过 100 MB。

## 创建、查询和下载

按阶段单独调用。只创建一次，立即保留返回的完整 `id`。以下示例中 `model` 和 `prompt` 为已选的完整路由与提示词，后续的 `id` 来自创建结果。

```js
const task = await tools.tsgw_generate_video({ model, prompt });
text(task);
```

```js
const task = await tools.tsgw_video_status({ id });
text(task);
```

- `queued` 和 `in_progress` 表示任务仍在进行。每次查询只发一个 GET，间隔至少 5 秒。遇到限流时遵守 `retryAfterSeconds`，不得密集轮询。中断后凭原 ID 继续查询。
- `failed` 表示任务失败。提交出错且 `requestStarted` 为真时可能已经计费。取消或超时只结束本地等待，不能撤销远端任务。禁止自动重新提交。
- `completed` 后再下载。使用已有任务 ID 时直接查状态或下载，绝不重新生成。

```js
const file = await tools.tsgw_download_video({ id });
text(file);
```

下载结果为 Pi 主机的私有临时文件，返回 `path`、`mimeType` 和 `bytes`。支持 512 MiB 以内的 MP4、MOV。保存成功后按用户要求交付，不自动发布。下载失败时保留原任务 ID。

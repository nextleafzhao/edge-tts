# Edge TTS 在线语音合成

浏览器里把文字转成语音，直接调用 Microsoft Edge 大声朗读（Read Aloud）的 WebSocket 接口，不需要 API Key、不需要后端服务。

## 使用

必须用 **Microsoft Edge** 打开。服务端按 `User-Agent` 里的 `Edg/` 标识做白名单校验，Chrome、Firefox、Safari 一律 403，页面会显示连接失败。

操作流程：在文本框输入内容 → 选音色 → 拖语速 → 点「🔊 合成语音」。合成期间输入被锁定，按钮变成「取消合成」；再次点击可中断，已生成的音频会保留。成功后可以试听、下载 MP3。

输入上限 5000 个字符。超出单次请求的文本会按 UTF-8 字节自动切段，逐段合成后拼接成一个 MP3。

## 环境要求

- Node.js `^20.19.0 || >=22.12.0`
- 浏览器：Microsoft Edge

## 命令

```bash
npm install
npm run dev        # 开发服务器
npm run typecheck  # tsc -b
npm run build      # tsc -b && vite build，产物在 dist/
npm run preview    # 预览构建产物
```

## 目录结构

```
index.html            页面骨架
src/
  main.ts             入口：装配 DOM 与控制器
  app.ts              交互控制器：状态、取消、试听、下载
  dom.ts              DOM 元素查询
  format.ts           语速与体积格式化
  styles.css          页面样式
  edge-tts/
    index.ts          对外导出的公共接口
    client.ts         切分、帧解析、WebSocket 合成、时限与额度控制
    auth.ts           Sec-MS-GEC 令牌与连接标识生成
    ssml.ts           SSML 与 speech.config 消息组装、XML 转义
    constants.ts      接口地址、令牌版本、各类上限与超时
```

## 公共接口

`src/edge-tts` 对外暴露四个名字，页面本身也只通过它们工作：

| 导出 | 说明 |
| --- | --- |
| `synthesize(options)` | 合成语音，返回 `audio/mpeg` 的 `Blob`；失败抛 `EdgeTtsError` |
| `prepareText(raw)` | 校验并切分文本，返回待请求的分段数组 |
| `splitTextByBytes(text, maxBytes)` | 按转义后 UTF-8 字节数切分，保证能拼回原文 |
| `EdgeTtsError` | 面向用户的错误类型，`message` 可直接展示 |

`synthesize()` 接受 `text`、`voice`、`rate`，以及可选的 `signal`（`AbortSignal`）。参数在调用入口处取快照，之后不再读取调用方对象。

## 实现要点

- **切分**：优先落在换行、空白和词边界上；小数点、千分位逗号、撇号夹在同类字符之间时不会被拆开；单个超长令牌才退化为按码点硬切。转义后的字节预算是 4096，拼接回原文是可验证的不变量。
- **纯空白分段**：服务端对纯空白请求只回 `turn.end` 而不产生音频，会让整次合成以「空音频」失败，因此这类分段在预处理阶段就被过滤。
- **时限与额度**：整次合成共用 120 秒时限（`performance.now()` 单调时钟，不受系统时间调整影响）和 32 MiB 音频总额度；额度用尽时不再发起新连接。
- **协议校验**：二进制帧必须声明 `audio/mpeg`（允许参数与大小写变体）；无 `Content-Type` 只在负载为空时放行，对应服务端结尾的空音频帧；头部长度与帧长矛盾、缺 `Path` 却带负载、以及显式错误对象都会中止合成，不会返回「看起来成功」的残缺音频。

## 隐私

输入的文本会经 WSS 加密发送到微软的语音服务完成合成，本页面不做本地合成，也不保存内容。请勿提交密码、身份证号等敏感信息。

## 已知限制

- 只接受含 `Edg/` 的浏览器标识，其他浏览器会被服务端拒绝。
- 浏览器事件循环被挂起时，无法保证精确的实时时限。
- 长空白在语音里不表现为停顿；需要长停顿应使用 SSML 的显式停顿表示。
- 仓库未包含自动化测试，回归验证靠一次性脚本完成。


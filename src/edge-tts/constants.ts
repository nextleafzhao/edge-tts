/** 微软 Edge 大声朗读接口的固定客户端令牌。 */
export const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";

/** Edge 大声朗读 WebSocket 端点。 */
export const WSS_URL =
  "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";

const CHROMIUM_FULL_VERSION = "143.0.3650.75";

/** Sec-MS-GEC-Version 参数取值，v2 令牌需以 `2-` 开头。 */
export const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;

/** 输出格式：24kHz 48kbps 单声道 MP3。 */
export const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";

/** 单次输入的文本长度上限（字符）。 */
export const MAX_TEXT_LENGTH = 5000;

/** 单个合成请求的文本上限（UTF-8 字节），超出需切分。 */
export const MAX_TEXT_BYTES = 4096;

/** 建立连接的超时时间（毫秒）。 */
export const CONNECT_TIMEOUT_MS = 15000;

/** 等待服务端响应的空闲超时（毫秒）。 */
export const RECEIVE_TIMEOUT_MS = 60000;

/** 整次合成的整体时限（毫秒），所有分段共用，持续收到消息也不会延长。 */
export const SYNTHESIS_DEADLINE_MS = 120000;

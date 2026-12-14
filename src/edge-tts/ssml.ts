import { OUTPUT_FORMAT } from "./constants";

const SSML_ESCAPES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&/g, "&amp;"],
  [/</g, "&lt;"],
  [/>/g, "&gt;"],
  [/"/g, "&quot;"],
  [/'/g, "&apos;"],
];

/**
 * XML 1.0 字符范围之外的字符：控制字符、落单的代理项、U+FFFE 与 U+FFFF。
 * 这类字符即使转义也无法构成合法 XML。
 */
const INVALID_XML_CHARS =
  /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

/** 转义 SSML 特殊字符，防止文本破坏 XML 结构。 */
export function escapeSsml(text: string): string {
  return SSML_ESCAPES.reduce(
    (acc, [pattern, entity]) => acc.replace(pattern, entity),
    text,
  );
}

/** 移除 XML 1.0 不允许出现的字符，避免构造出必然被拒的 SSML。 */
export function stripInvalidXmlChars(text: string): string {
  return text.replace(INVALID_XML_CHARS, "");
}

export interface SsmlPayload {
  text: string;
  voice: string;
  rate: string;
}

/** 组装 speech.config 消息体。 */
export function buildConfigMessage(): string {
  const payload = {
    context: {
      synthesis: {
        audio: {
          metadataoptions: {
            sentenceBoundaryEnabled: false,
            wordBoundaryEnabled: false,
          },
          outputFormat: OUTPUT_FORMAT,
        },
      },
    },
  };

  return (
    `X-Timestamp:${new Date().toISOString()}\r\n` +
    "Content-Type:application/json; charset=utf-8\r\n" +
    "Path:speech.config\r\n\r\n" +
    JSON.stringify(payload)
  );
}

/** 组装 ssml 消息体。 */
export function buildSsmlMessage(
  requestId: string,
  payload: SsmlPayload,
): string {
  const ssml =
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='${escapeSsml(payload.voice)}'>` +
    `<prosody rate='${escapeSsml(payload.rate)}' pitch='+0Hz' volume='+0%'>` +
    escapeSsml(payload.text) +
    `</prosody>` +
    `</voice>` +
    `</speak>`;

  return (
    `X-RequestId:${requestId}\r\n` +
    "Content-Type:application/ssml+xml\r\n" +
    `X-Timestamp:${new Date().toISOString()}\r\n` +
    "Path:ssml\r\n\r\n" +
    ssml
  );
}

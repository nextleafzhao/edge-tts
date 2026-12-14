import { generateConnectionId, generateSecMsGec } from "./auth";
import {
  CONNECT_TIMEOUT_MS,
  MAX_TEXT_BYTES,
  MAX_TEXT_LENGTH,
  RECEIVE_TIMEOUT_MS,
  SEC_MS_GEC_VERSION,
  SYNTHESIS_DEADLINE_MS,
  TRUSTED_CLIENT_TOKEN,
  WSS_URL,
} from "./constants";
import {
  buildConfigMessage,
  buildSsmlMessage,
  escapeSsml,
  stripInvalidXmlChars,
} from "./ssml";

export interface SynthesisOptions {
  readonly text: string;
  readonly voice: string;
  /** 语速，形如 `+10%` / `-20%`。 */
  readonly rate: string;
  /** 放弃本次合成；可中断进行中的请求。 */
  readonly signal?: AbortSignal;
}

/** 发往服务端的参数，取自调用入口处的快照，之后不再读取调用方的对象。 */
interface SynthesisSettings {
  readonly voice: string;
  readonly rate: string;
}

/** 合成失败时抛出的错误，message 直接面向用户展示。 */
export class EdgeTtsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EdgeTtsError";
  }
}

const textEncoder = new TextEncoder();

/** 音色标识的合法形态：若干段以连字符分隔的字母数字，如 zh-CN-XiaoxiaoNeural。 */
const VOICE_PATTERN = /^[A-Za-z0-9]{1,32}(?:-[A-Za-z0-9]{1,32}){1,7}$/;

const RATE_PATTERN = /^[+-]\d{1,3}%$/;

const RATE_LIMIT_PERCENT = 100;

/** 单段文本切分所用的块单位。 */
interface TextUnit {
  text: string;
  /** 转义后的 UTF-8 字节数，即实际发往服务端的开销。 */
  bytes: number;
  /** 数字、字母或组合附加符号：切分时尽量不拆开由它们组成的单词或数字串。 */
  token: boolean;
}

/** 切分槽位：一个码点，连同紧随其后的空白和组合附加符号。 */
interface Slot {
  units: TextUnit[];
  bytes: number;
}

function toUnits(text: string): TextUnit[] {
  return Array.from(text, (char) => ({
    text: char,
    bytes: textEncoder.encode(escapeSsml(char)).byteLength,
    token: /[\p{L}\p{N}\p{M}]/u.test(char),
  }));
}

function isWhitespaceUnit(unit: TextUnit): boolean {
  return /\s/.test(unit.text);
}

/** 组合附加符号必须紧跟基字符，单独切走会让重音脱离所在的字母。 */
function isCombiningUnit(unit: TextUnit): boolean {
  return /\p{M}/u.test(unit.text);
}

/** 夹在单词或数字中间的标点：小数点、千分位、撇号。 */
const INNER_PUNCTUATION = new Set([".", ",", "'", "\u2018", "\u2019"]);

/** 两个单元是否属于同一类令牌字符（同为数字或同为非数字）。 */
function sameTokenClass(left: TextUnit, right: TextUnit): boolean {
  if (!left.token || !right.token) return false;
  return /\p{Nd}/u.test(left.text) === /\p{Nd}/u.test(right.text);
}

/**
 * 标点是否夹在同一个单词或数字内部：`123.45`、`1,000`、`don't`。
 * 这类标点本身不是令牌字符，但两侧字符同类时拆开会让单词或数字被读成两截。
 */
function isInnerPunctuation(units: readonly TextUnit[], index: number): boolean {
  if (!INNER_PUNCTUATION.has(units[index].text)) return false;
  const before = units[index - 1];
  const after = units[index + 1];
  if (before === undefined || after === undefined) return false;
  return sameTokenClass(before, after);
}

/** 槽位末尾是否附着空白：这是词与词、句与句之间最自然的断点。 */
function endsWithWhitespace(slot: Slot): boolean {
  return isWhitespaceUnit(slot.units[slot.units.length - 1]);
}

/**
 * 把单元合并为槽位：空白、组合附加符号和词内标点都附着到前一个码点上，
 * 只有开头的这类单元才自成一个槽位。
 * 槽位是切分时不可再拆的最小单位（除非它自己就超预算）。
 */
function toSlots(units: TextUnit[]): Slot[] {
  const slots: Slot[] = [];
  let previous: Slot | null = null;

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    const attaches =
      isWhitespaceUnit(unit) ||
      isCombiningUnit(unit) ||
      isInnerPunctuation(units, index);

    if (attaches && previous !== null) {
      previous.units.push(unit);
      previous.bytes += unit.bytes;
      continue;
    }

    previous = { units: [unit], bytes: unit.bytes };
    slots.push(previous);
  }

  return slots;
}

function joinUnits(units: readonly TextUnit[]): string {
  let text = "";
  for (const unit of units) text += unit.text;
  return text;
}

/**
 * 按 UTF-8 字节数切分文本，返回的每一段转义后都不超过 `maxBytes`。
 * 切分优先落在换行、标点、空白和数字/字母边界上，避免拆开英文单词或句子；
 * 单个超长令牌才退化为按码点切分。
 */
export function splitTextByBytes(text: string, maxBytes: number): string[] {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new EdgeTtsError("切分预算必须是正整数（单位：字节）。");
  }

  const slots = toSlots(toUnits(text));
  const chunks: string[] = [];
  let current: Slot[] = [];
  let currentBytes = 0;

  const flush = (): void => {
    chunks.push(joinUnits(current.flatMap((slot) => slot.units)));
    current = [];
    currentBytes = 0;
  };

  /**
   * 当前块已放不下下一个槽位时，尽量回退到自然断点：词尾空白之后，或"数字/字母"与
   * "非数字/字母"的交界处，避免把英文单词或数字串拆到两段里。空白附着在前一个槽位上，
   * 所以词尾空白就是该槽位的末尾。没有可用断点时返回当前长度，表示在此整块断句。
   */
  const preferredBreak = (): number => {
    for (let index = current.length - 1; index > 0; index -= 1) {
      if (
        endsWithWhitespace(current[index - 1]) ||
        current[index - 1].units[0].token !== current[index].units[0].token
      ) {
        return index;
      }
    }
    return current.length;
  };

  /** 在 index 处落刀：前段成块，后段留给下一块。 */
  const splitAt = (index: number): void => {
    chunks.push(joinUnits(current.slice(0, index).flatMap((slot) => slot.units)));
    current = current.slice(index);
    currentBytes = current.reduce((sum, slot) => sum + slot.bytes, 0);
  };

  for (const slot of slots) {
    // 放不下时先在自然边界切块，切完重新判断，直到当前块能容纳该槽位或已清空。
    while (current.length > 0 && currentBytes + slot.bytes > maxBytes) {
      const index = preferredBreak();
      if (index > 0 && index < current.length) {
        splitAt(index);
      } else {
        flush();
      }
    }

    if (currentBytes + slot.bytes <= maxBytes) {
      current.push(slot);
      currentBytes += slot.bytes;
      continue;
    }

    // 单个槽位本身就超出预算，按码点降级切分。
    for (const unit of slot.units) {
      if (unit.bytes > maxBytes) {
        throw new EdgeTtsError(
          `单个字符「${unit.text}」转义后为 ${unit.bytes} 字节，超出 ${maxBytes} 字节的单段上限。`,
        );
      }
      if (currentBytes + unit.bytes > maxBytes && current.length > 0) {
        flush();
      }
      current.push({ units: [unit], bytes: unit.bytes });
      currentBytes += unit.bytes;
    }
  }

  if (current.length > 0) flush();
  return chunks;
}

/**
 * 校验原始输入并切分为待合成的分段，页面进度与实际请求共用同一结果。
 * 长度上限按去除无效 XML 字符后的 UTF-16 码元计算；文本域的 `maxlength` 统计的是清洗前的
 * 原始码元，清洗只会让它更短，因此这里的上限不会比文本域更严格。
 * 纯空白的分段不送去合成：服务端对这类请求只回 turn.end 而不产生音频，
 * 逐段合成时会因此让整次合成失败。切分本身仍保证拼回原文。
 */
export function prepareText(raw: string): string[] {
  const text = stripInvalidXmlChars(raw);
  if (text.trim() === "") {
    throw new EdgeTtsError("请输入要合成的文本。");
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new EdgeTtsError("文本过长，请控制在 " + MAX_TEXT_LENGTH + " 字符以内。");
  }
  return splitTextByBytes(text, MAX_TEXT_BYTES).filter(
    (chunk) => chunk.trim() !== "",
  );
}

function buildRequestUrl(secMsGec: string, connectionId: string): string {
  const url = new URL(WSS_URL);
  url.searchParams.set("TrustedClientToken", TRUSTED_CLIENT_TOKEN);
  url.searchParams.set("Sec-MS-GEC", secMsGec);
  url.searchParams.set("Sec-MS-GEC-Version", SEC_MS_GEC_VERSION);
  url.searchParams.set("ConnectionId", connectionId);
  return url.toString();
}

/** 请求的输出格式是 MP3，服务端实际声明的媒体类型也是它。 */
const AUDIO_MEDIA_TYPE = "audio/mpeg";

/**
 * 二进制帧的解析结果：可取的音频区间、不兼容的媒体类型、损坏的帧结构，
 * 以及无需处理的合法消息（如结尾的空音频帧）。
 */
type FrameResult =
  | { kind: "audio"; start: number; length: number }
  | { kind: "invalidMediaType"; declared: string }
  | { kind: "malformed"; reason: string }
  | null;

/**
 * 解析二进制帧：2 字节头部长度 + 头部 + 音频负载。
 * 只回报负载在帧内的位置，由调用方确认额度后再复制，避免为超限帧白白分配内存。
 * 头部长度与帧长矛盾、缺少 Path 却带负载、或声明了非 MP3 媒体类型的帧都视为协议异常。
 * 唯一允许的无类型帧是服务端结尾用的空音频帧：没有 Content-Type，也没有负载。
 */
function parseAudioFrame(buffer: ArrayBuffer): FrameResult {
  if (buffer.byteLength < 2) {
    return { kind: "malformed", reason: "帧长度不足 2 字节，读不出头部长度" };
  }

  const headerLength = new DataView(buffer).getUint16(0, false);
  const payloadStart = 2 + headerLength;
  if (buffer.byteLength < payloadStart) {
    return {
      kind: "malformed",
      reason:
        "头部声明 " + headerLength + " 字节，超出帧内的 " +
        (buffer.byteLength - 2) + " 字节",
    };
  }

  const length = buffer.byteLength - payloadStart;
  const headers = new TextDecoder().decode(
    new Uint8Array(buffer, 2, headerLength),
  );
  const path = /^Path:(.+)$/im.exec(headers);
  if (path === null) {
    // 没有 Path 却带负载：结构上无从判断这是什么，不能当作音频接受。
    return length > 0
      ? {
          kind: "malformed",
          reason: "缺少 Path 头，却带有 " + length + " 字节负载",
        }
      : null;
  }
  if (path[1].trim() !== "audio") return null;

  const mediaType = /^Content-Type:(.+)$/im.exec(headers);
  const declared = mediaType === null ? "" : mediaType[1].trim().toLowerCase();
  // 允许带参数（如 `; charset=binary`），但媒体类型本身必须是请求的 MP3；
  // 没有类型只在负载为空时放行，非空的无类型负载无法确认是音频。
  const essence = declared.split(";")[0].trim();
  if (essence !== AUDIO_MEDIA_TYPE && (length > 0 || essence !== "")) {
    return {
      kind: "invalidMediaType",
      declared: declared === "" ? "（缺少 Content-Type）" : declared,
    };
  }

  return length > 0 ? { kind: "audio", start: payloadStart, length } : null;
}

/** 拆出文本消息的 Path 头与消息体。 */
function parseTextMessage(raw: string): { path: string; body: string } {
  const separator = raw.indexOf("\r\n\r\n");
  if (separator < 0) return { path: "", body: raw };

  const headers = raw.slice(0, separator);
  const body = raw.slice(separator + 4);
  const match = /^Path:(.+)$/im.exec(headers);
  return { path: match === null ? "" : match[1].trim(), body };
}

/** 从服务端响应体中提取错误描述，没有错误时返回 null。 */
function describeServerError(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return null;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return null;

    const record = parsed as Record<string, unknown>;
    const error = record["error"];
    if (typeof error === "string" && error.trim() !== "") return error;
    if (typeof error !== "object" || error === null) return null;

    // 显式错误对象即使没有 message 也必须中断，不能当成成功。
    const detail = error as Record<string, unknown>;
    const message = detail["message"];
    if (typeof message === "string" && message.trim() !== "") return message;

    const code = detail["code"];
    if (typeof code === "string" && code.trim() !== "") {
      return `服务端返回错误（${code}），已中止本次合成，请稍后重试。`;
    }
    return "服务端返回了错误响应，已中止本次合成，请稍后重试。";
  } catch {
    return null;
  }
}

/** 校验音色与语速，不符合接口约定时抛出 {@link EdgeTtsError}。 */
function assertSettings(voice: string, rate: string): void {
  if (!VOICE_PATTERN.test(voice)) {
    throw new EdgeTtsError(`音色标识无效：${voice}`);
  }
  if (!RATE_PATTERN.test(rate)) {
    throw new EdgeTtsError(`语速格式无效：${rate}，应形如 +10% 或 -20%。`);
  }

  const value = Number.parseInt(rate.slice(1, -1), 10);
  if (Math.abs(value) > RATE_LIMIT_PERCENT) {
    throw new EdgeTtsError(
      `语速超出范围：${rate}，应为 -${RATE_LIMIT_PERCENT}% 到 +${RATE_LIMIT_PERCENT}% 之间。`,
    );
  }
}

/** 单次合成的音频总字节上限；所有分段共用，超过后直接失败，避免无限累积。 */
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;

/**
 * 建立连接并合成单段文本，返回该段的音频分片。
 * `remainingBytes` 是整次合成剩余可用的音频额度，`deadline` 是整次合成截止的单调时刻
 * （毫秒，取自 `performance.now()`）。
 */
function synthesizeChunk(
  settings: SynthesisSettings,
  text: string,
  remainingBytes: number,
  deadline: number,
  registerAbort: (abort: () => void) => () => void,
): Promise<ArrayBuffer[]> {
  const remainingMs = deadline - performance.now();
  if (remainingMs <= 0) {
    return Promise.reject(
      new EdgeTtsError(
        "本次合成超过 " +
          SYNTHESIS_DEADLINE_MS / 1000 +
          " 秒仍未完成，已中止。请缩短文本后重试。",
      ),
    );
  }

  const secMsGec = generateSecMsGec();
  const connectionId = generateConnectionId();
  const requestUrl = buildRequestUrl(secMsGec, connectionId);

  return new Promise<ArrayBuffer[]>((resolve, reject) => {
    const audioChunks: ArrayBuffer[] = [];
    let audioByteCount = 0;
    let settled = false;
    let socket: WebSocket | null = null;
    let connectTimeout: ReturnType<typeof setTimeout> | null = null;
    let receiveTimeout: ReturnType<typeof setTimeout> | null = null;
    let deadlineTimeout: ReturnType<typeof setTimeout> | null = null;
    let unregisterAbort: () => void = () => {};

    const clearTimers = (): void => {
      if (connectTimeout !== null) {
        clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (receiveTimeout !== null) {
        clearTimeout(receiveTimeout);
        receiveTimeout = null;
      }
      if (deadlineTimeout !== null) {
        clearTimeout(deadlineTimeout);
        deadlineTimeout = null;
      }
    };

    const armReceiveTimeout = (): void => {
      if (receiveTimeout !== null) clearTimeout(receiveTimeout);
      receiveTimeout = setTimeout(() => {
        fail(
          "等待服务端响应超时（" +
            RECEIVE_TIMEOUT_MS / 1000 +
            " 秒）。请缩短文本后重试，或检查网络。",
        );
      }, RECEIVE_TIMEOUT_MS);
    };

    const cleanup = (): void => {
      clearTimers();
      unregisterAbort();
      if (socket === null) return;

      const current = socket;
      socket = null;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;

      try {
        if (
          current.readyState === WebSocket.OPEN ||
          current.readyState === WebSocket.CONNECTING
        ) {
          current.close();
        }
      } catch {
        // 关闭失败不影响结果，忽略。
      }
    };

    const fail = (reason: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new EdgeTtsError(reason));
    };

    const succeed = (): void => {
      if (settled) return;
      settled = true;
      cleanup();

      if (audioByteCount === 0) {
        reject(
          new EdgeTtsError("服务器返回了空音频，请检查文本内容或稍后重试。"),
        );
        return;
      }
      resolve(audioChunks);
    };

    try {
      socket = new WebSocket(requestUrl);
    } catch (error) {
      fail("无法创建 WebSocket 连接：" + (error as Error).message);
      return;
    }

    socket.binaryType = "arraybuffer";
    unregisterAbort = registerAbort(() => {
      fail("合成已取消。");
    });

    connectTimeout = setTimeout(() => {
      if (socket !== null && socket.readyState !== WebSocket.OPEN) {
        fail(
          "连接超时（" +
            CONNECT_TIMEOUT_MS / 1000 +
            " 秒），请检查网络或浏览器限制。",
        );
      }
    }, CONNECT_TIMEOUT_MS);

    deadlineTimeout = setTimeout(() => {
      fail(
        "本次合成超过 " +
          SYNTHESIS_DEADLINE_MS / 1000 +
          " 秒仍未完成，已中止。请缩短文本后重试。",
      );
    }, remainingMs);

    socket.onopen = (): void => {
      if (connectTimeout !== null) {
        clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (socket === null) return;

      armReceiveTimeout();
      try {
        socket.send(buildConfigMessage());
        socket.send(
          buildSsmlMessage(connectionId, {
            text,
            voice: settings.voice,
            rate: settings.rate,
          }),
        );
      } catch (error) {
        fail("发送合成请求失败：" + (error as Error).message);
      }
    };

    socket.onmessage = (event: MessageEvent<unknown>): void => {
      if (settled) return;
      armReceiveTimeout();
      const { data } = event;

      if (typeof data === "string") {
        const { path, body } = parseTextMessage(data);

        if (path === "turn.end") {
          succeed();
          return;
        }
        if (path === "response") {
          const message = describeServerError(body);
          if (message !== null) fail(message);
        }
        return;
      }

      if (data instanceof ArrayBuffer) {
        const frame = parseAudioFrame(data);
        if (frame === null) return;

        if (frame.kind === "malformed") {
          fail("服务端返回了无法解析的音频帧（" + frame.reason + "），已中止本次合成，请重试。");
          return;
        }

        if (frame.kind === "invalidMediaType") {
          fail(
            "服务端返回了非音频数据（Content-Type: " +
              frame.declared +
              "），已中止本次合成，请重试。",
          );
          return;
        }

        if (audioByteCount + frame.length > remainingBytes) {
          fail("音频数据超过上限，已中止本次合成。请缩短文本后重试。");
          return;
        }
        // 确认额度够用之后才复制负载，超限帧不再多占一份内存。
        audioChunks.push(data.slice(frame.start, frame.start + frame.length));
        audioByteCount += frame.length;
      }
    };

    socket.onerror = (): void => {
      fail(
        "WebSocket 连接失败。可能原因：\n" +
          "• 接口拒绝了本次请求（令牌或浏览器标识不被接受）；\n" +
          "• 网络问题或接口临时不可用。",
      );
    };

    socket.onclose = (event: CloseEvent): void => {
      if (settled) return;

      if (event.code === 1007) {
        fail("服务端拒绝了该音色或文本内容（连接代码 1007），请更换音色后重试。");
        return;
      }

      if (audioByteCount > 0) {
        fail(
          "服务端在音频发送完成前关闭了连接（代码 " +
            event.code +
            "），合成结果不完整，请重试。",
        );
        return;
      }

      fail("连接已关闭（代码 " + event.code + "），未收到任何音频，请重试。");
    };
  });
}

/**
 * 通过 Edge 大声朗读 WebSocket 接口合成语音。
 * 文本超出单次请求上限时按 UTF-8 字节切分，逐段合成后拼接音频。
 * 成功时返回 `audio/mpeg` 的 Blob，失败时抛出 {@link EdgeTtsError}。
 */
export async function synthesize(options: SynthesisOptions): Promise<Blob> {
  // 入口处一次性取出参数，之后只用快照，避免调用方在异步过程中改写对象。
  const signal = options.signal;
  const settings: SynthesisSettings = {
    voice: options.voice,
    rate: options.rate,
  };

  if (signal?.aborted) {
    throw new EdgeTtsError("合成已取消。");
  }

  assertSettings(settings.voice, settings.rate);

  const chunks = prepareText(options.text);

  let abortCurrent: (() => void) | null = null;
  const onAbort = (): void => {
    if (abortCurrent !== null) abortCurrent();
  };
  signal?.addEventListener("abort", onAbort);

  const registerAbort = (abort: () => void): (() => void) => {
    abortCurrent = abort;
    return () => {
      if (abortCurrent === abort) abortCurrent = null;
    };
  };

  try {
    // 时限与音频额度按整次合成计算，所有分段共用。
    // 截止时刻用单调时钟推算：墙钟被校准或调整时，时限不应跟着变长或提前。
    const deadline = performance.now() + SYNTHESIS_DEADLINE_MS;
    const audioParts: ArrayBuffer[] = [];
    let audioByteCount = 0;

    for (const chunk of chunks) {
      if (signal?.aborted) {
        throw new EdgeTtsError("合成已取消。");
      }

      // 额度刚好用尽时不再发起新连接，避免注定失败的多余请求。
      if (audioByteCount >= MAX_AUDIO_BYTES) {
        throw new EdgeTtsError(
          "音频数据超过上限，已中止本次合成。请缩短文本后重试。",
        );
      }

      const parts = await synthesizeChunk(
        settings,
        chunk,
        MAX_AUDIO_BYTES - audioByteCount,
        deadline,
        registerAbort,
      );
      for (const part of parts) {
        audioParts.push(part);
        audioByteCount += part.byteLength;
      }
    }

    // 浏览器定时器可能被推迟，结算前再核对一次实际耗时。
    if (performance.now() > deadline) {
      throw new EdgeTtsError(
        "本次合成超过 " +
          SYNTHESIS_DEADLINE_MS / 1000 +
          " 秒仍未完成，已中止。请缩短文本后重试。",
      );
    }

    return new Blob(audioParts, { type: "audio/mpeg" });
  } finally {
    abortCurrent = null;
    signal?.removeEventListener("abort", onAbort);
  }
}

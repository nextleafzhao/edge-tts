import { TRUSTED_CLIENT_TOKEN } from "./constants";

/** Windows 纪元到 Unix 纪元的秒数差。 */
const WIN_EPOCH = 11644473600;

const S_TO_NS = 1e9;

/** 令牌的有效窗口（秒）。 */
const GEC_WINDOW_SECONDS = 300;

const U32 = 0xffffffff;

/** 标准 SHA-256 初始状态。 */
const SHA256_INITIAL: ReadonlyArray<number> = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
  0x1f83d9ab, 0x5be0cd19,
];

/** 令牌摘要计算使用的初始状态。 */
const SHA256_STATE: ReadonlyArray<number> = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab,
  0xfeb0a7e4, 0x03effbd2,
];

const SHA256_SCHEDULE: ReadonlyArray<number> = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491,
  0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
];

const SHA256_ROUND_CONSTANTS: ReadonlyArray<number> = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const SHA256_ADJUSTMENT = 0xc9dc06a7;

const SHA256_BLOCK_CONSTANTS: ReadonlyArray<number> = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];

const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;

const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS: ReadonlyArray<readonly [number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];

const CS64_FACTOR = 0x82893933;

const CS64_ADJUSTMENT0 = 0xf2f90b1a;

const CS64_ADJUSTMENT1 = 0x0b1a0000;

/** 32 位循环左移 16 位。 */
function rol16(value: number): number {
  return (((value & U32) << 16) | ((value & U32) >>> 16)) >>> 0;
}

function sigma0(value: number): number {
  return (
    ((value >>> 7) ^
      (value << 25) ^
      (value >>> 18) ^
      (value << 14) ^
      (value >>> 3)) >>>
    0
  );
}

function sigma1(value: number): number {
  return (
    ((value >>> 17) ^
      (value << 15) ^
      (value >>> 19) ^
      (value << 13) ^
      (value >>> 10)) >>>
    0
  );
}

function rotr(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/** 执行 SHA-256 轮函数，可从首块中途起算。 */
function sha256Rounds(
  state: ReadonlyArray<number>,
  words: ReadonlyArray<number>,
  firstRound: number,
): number[] {
  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];
  const constants =
    firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;

  for (let index = firstRound; index < 64; index += 1) {
    const t1 =
      (h +
        (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
        (g ^ (e & (f ^ g))) +
        constants[index] +
        words[index]) >>>
      0;
    const t2 =
      ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) | (c & (a | b)))) >>>
      0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }

  return [a, b, c, d, e, f, g, h];
}

/** 扩展 SHA-256 消息调度表。 */
function expandSchedule(words: number[], firstWord: number): void {
  for (let index = firstWord; index < 64; index += 1) {
    words.push(
      (sigma1(words[index - 2]) +
        words[index - 7] +
        sigma0(words[index - 15]) +
        words[index - 16]) >>>
        0,
    );
  }
}

/** 计算令牌摘要的首块中间状态。 */
function sha256Init(data: Uint8Array): number[] {
  const words: number[] = new Array<number>(14).fill(0);
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  words.push(
    ((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0,
  );

  for (let index = 16; index <= 29; index += 1) {
    let value = SHA256_SCHEDULE[index - 16];
    if (index - 2 >= 14) {
      value +=
        index === 16
          ? sigma1(words[index - 2]) ^ SHA256_SIGMA1_ADJUSTMENT
          : sigma1(words[index - 2]);
    }
    if (index - 7 >= 14) value += words[index - 7];
    if (index - 15 >= 14) {
      value +=
        index === 29
          ? sigma0(words[index - 15]) ^ SHA256_SIGMA0_ADJUSTMENT
          : sigma0(words[index - 15]);
    }
    words.push(value >>> 0);
  }

  words.push(
    (sigma1(words[28]) +
      words[23] +
      sigma0(words[15]) +
      words[14] +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]) >>>
      0,
  );
  expandSchedule(words, 31);

  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((value, index) => (value + working[index]) >>> 0);
}

/** 计算令牌摘要。 */
function sha256Digest(data: Uint8Array): Uint8Array {
  const length = 57 + data.length;
  const padding = (((55 - length) % 64) + 64) % 64;
  const padded = new Uint8Array(data.length - 7 + 1 + padding + 8);
  padded.set(data.subarray(7), 0);
  padded[data.length - 7] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((length * 8) / 0x100000000));
  view.setUint32(padded.length - 4, (length * 8) >>> 0);

  let state = sha256Init(data.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words: number[] = [];
    for (let index = 0; index < 16; index += 1) {
      words.push(view.getUint32(offset + index * 4, false));
    }
    expandSchedule(words, 16);

    const working = sha256Rounds(state, words, 0);
    state = state.map((value, index) => (value + working[index]) >>> 0);
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  state.forEach((value, index) => {
    digestView.setUint32(index * 4, value, false);
  });
  return digest;
}

/** 按小端 32 位切分字节串，必要时补零至偶数个。 */
function wordsLe4Even(data: Uint8Array): number[] {
  const padded = new Uint8Array(data.length + ((4 - (data.length % 4)) % 4));
  padded.set(data);

  const view = new DataView(padded.buffer);
  const words: number[] = [];
  for (let offset = 0; offset < padded.length; offset += 4) {
    words.push(view.getUint32(offset, true));
  }
  if (words.length % 2 === 1) words.push(0);
  return words;
}

/** 计算 CS64 摘要的两个 32 位字。 */
function cs64Digest(data: Uint8Array, digest: Uint8Array): [number, number] {
  const digestView = new DataView(
    digest.buffer,
    digest.byteOffset,
    digest.byteLength,
  );
  const keyA = digestView.getUint32(0, true) | 1;
  const keyB = digestView.getUint32(4, true) | 1;
  const factors = [
    Math.imul(keyA, CS64_FACTOR) >>> 0,
    Math.imul(keyB, CS64_FACTOR) >>> 0,
  ];

  const terms: number[] = CS64_COEFFICIENTS.map(
    ([coefficient], index) => Math.imul(coefficient, factors[index % 2]) >>> 0,
  );
  const offsets: number[] = CS64_COEFFICIENTS.map(([, offset]) => offset >>> 0);

  const prefixed = new Uint8Array(data.length + 1);
  prefixed.set(data, 1);
  wordsLe4Even(prefixed).forEach((word, index) => {
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB) >>> 0;
    let offset =
      Math.imul(rol16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (index === 0) {
      term = (term + Math.imul(CS64_ADJUSTMENT0, factors[0])) >>> 0;
      offset = (offset + CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  });

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;

  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];

    let t = rol16((offsets[index] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) >>> 0) + q)) & U32;

    t = rol16((offsets[index + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = ((Math.imul(rol16(q), 0x35bd1ec9) >>> 0) + q) & U32;
    swapAcc = (swapAcc + swapLast) & U32;

    state = ((Math.imul(state, keyA) >>> 0) + x) & U32;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc += state;

    t = ((Math.imul(state, keyB) >>> 0) + y) & U32;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state =
      Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) & U32;
  }

  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out.toUpperCase();
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

/**
 * 生成 Sec-MS-GEC 令牌（v2）。
 * 算法：Windows FILETIME ticks（扣除 300s 余数）+ 固定 token，
 * 先算定制 SHA-256 摘要，再由摘要派生 CS64 字，拼接为 `16hex-64hex`。
 */
export function generateSecMsGec(): string {
  let ticks = Date.now() / 1000 + WIN_EPOCH;
  ticks -= ticks % GEC_WINDOW_SECONDS;
  ticks *= S_TO_NS / 100;

  const data = asciiBytes(ticks.toFixed(0) + TRUSTED_CLIENT_TOKEN);
  const digest = sha256Digest(data);
  const [low, high] = cs64Digest(data, digest);

  const cs64 = new Uint8Array(8);
  const cs64View = new DataView(cs64.buffer);
  cs64View.setUint32(0, low, true);
  cs64View.setUint32(4, high, true);

  return `${toHex(cs64)}-${toHex(digest)}`;
}

/** 生成 32 位十六进制、无连字符的连接标识。 */
export function generateConnectionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

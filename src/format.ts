/** 将滑块的数值格式化为 `+10%` / `-20%` 形式。 */
export function formatRate(value: number | string): string {
  const numeric = Number(value);
  return (numeric >= 0 ? "+" : "") + numeric + "%";
}

/** 将字节数格式化为以 KB 为单位的字符串。 */
export function formatKilobytes(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

import { prepareText, synthesize } from "./edge-tts";
import type { AppElements } from "./dom";
import { formatKilobytes, formatRate } from "./format";

type StatusType = "error" | "success" | undefined;

/** 进入忙碌态后的这段时间内的点击视为提交时的连带点击，不当作取消。 */
const CANCEL_GUARD_MS = 300;

/** 页面交互控制器：串联表单状态与 Edge TTS 合成能力。 */
export class EdgeTtsApp {
  readonly #elements: AppElements;
  #audioBlob: Blob | null = null;
  #audioUrl: string | null = null;
  #synthesizing = false;
  #busySince = 0;
  #abortController: AbortController | null = null;

  constructor(elements: AppElements) {
    this.#elements = elements;
    this.#bindEvents();
    this.#syncRateLabel();
    this.#setStatus("就绪。");
  }

  #bindEvents(): void {
    const { rateSlider, synthesizeButton, downloadButton, textInput } =
      this.#elements;

    rateSlider.addEventListener("input", () => {
      this.#syncRateLabel();
    });

    synthesizeButton.addEventListener("click", () => {
      if (this.#synthesizing) {
        // 提交时的连击会落在"取消合成"上，忙碌刚开始的一小段时间内忽略点击。
        if (performance.now() - this.#busySince < CANCEL_GUARD_MS) return;
        this.#abortController?.abort();
        return;
      }
      void this.#handleSynthesize();
    });

    downloadButton.addEventListener("click", () => {
      this.#handleDownload();
    });

    textInput.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        // 合成中重复按快捷键应被忽略，而不是变成取消。
        if (this.#synthesizing) return;
        synthesizeButton.click();
      }
    });
  }

  #syncRateLabel(): void {
    this.#elements.rateLabel.textContent = this.#currentRate();
  }

  #currentRate(): string {
    return formatRate(this.#elements.rateSlider.value);
  }

  #setStatus(message: string, type?: StatusType): void {
    this.#elements.status.textContent = message;
    this.#elements.status.className = "status" + (type ? " " + type : "");
  }

  #setBusy(busy: boolean): void {
    const { textInput, voiceSelect, rateSlider, synthesizeButton, downloadButton } =
      this.#elements;

    this.#synthesizing = busy;
    if (busy) this.#busySince = performance.now();

    // 合成期间锁定输入，避免页面显示与生成音频时所用的参数不一致。
    textInput.readOnly = busy;
    voiceSelect.disabled = busy;
    rateSlider.disabled = busy;

    synthesizeButton.classList.toggle("busy", busy);
    synthesizeButton.innerHTML = busy
      ? '<span class="spinner"></span> 取消合成'
      : "🔊 合成语音";

    downloadButton.disabled = busy || this.#audioBlob === null;
  }

  #releaseAudioUrl(): void {
    if (this.#audioUrl === null) return;
    URL.revokeObjectURL(this.#audioUrl);
    this.#audioUrl = null;
  }

  async #handleSynthesize(): Promise<void> {
    if (this.#synthesizing) return;

    const text = this.#elements.textInput.value.trim();
    if (!text) {
      this.#setStatus("请输入要合成的文本。", "error");
      return;
    }

    const voice = this.#elements.voiceSelect.value;
    const rate = this.#currentRate();

    // 与实际请求共用同一套预处理规则，进度里的段数就是真正要发的请求数。
    let chunkCount = 0;
    try {
      chunkCount = prepareText(text).length;
    } catch (error) {
      this.#setStatus(
        "❌ " + (error instanceof Error ? error.message : String(error)),
        "error",
      );
      return;
    }

    this.#abortController = new AbortController();
    this.#setBusy(true);
    this.#setStatus(
      chunkCount > 1
        ? `正在合成（共 ${chunkCount} 段）…`
        : "正在连接 Edge TTS 服务…",
    );

    try {
      const blob = await synthesize({
        text,
        voice,
        rate,
        signal: this.#abortController.signal,
      });

      // 旧音频保留到新结果生成成功，失败时仍可回听上一次的结果。
      this.#audioBlob = blob;
      this.#releaseAudioUrl();
      const url = URL.createObjectURL(blob);
      this.#audioUrl = url;
      const { audioPlayer, downloadButton } = this.#elements;
      audioPlayer.src = url;
      audioPlayer.classList.add("visible");
      audioPlayer.play().catch(() => {
        // 自动播放被浏览器阻止，用户可手动点击播放。
      });

      downloadButton.disabled = false;
      this.#setStatus(
        `✅ 合成完成（${formatKilobytes(blob.size)} KB）`,
        "success",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cancelled = this.#abortController?.signal.aborted === true;
      if (cancelled) {
        // 主动取消不是故障，用普通状态提示，并保留已生成的音频。
        this.#setStatus(
          this.#audioBlob === null
            ? "已取消合成。"
            : "已取消合成。上一条合成结果仍可播放和下载。",
        );
        return;
      }
      this.#setStatus(
        this.#audioBlob === null
          ? "❌ " + message
          : "❌ " + message + "\n上一条合成结果仍可播放和下载。",
        "error",
      );
      console.error("[Edge TTS]", error);
    } finally {
      this.#abortController = null;
      this.#setBusy(false);
    }
  }

  #handleDownload(): void {
    if (this.#audioBlob === null) return;

    const url = URL.createObjectURL(this.#audioBlob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `edge-tts-${Date.now()}.mp3`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

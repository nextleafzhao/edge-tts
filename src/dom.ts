/** 页面中参与交互的 DOM 元素集合。 */
export interface AppElements {
  textInput: HTMLTextAreaElement;
  voiceSelect: HTMLSelectElement;
  rateSlider: HTMLInputElement;
  rateLabel: HTMLElement;
  synthesizeButton: HTMLButtonElement;
  downloadButton: HTMLButtonElement;
  status: HTMLElement;
  audioPlayer: HTMLAudioElement;
}

function query<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error(`缺少必需的 DOM 元素：${selector}`);
  }
  return element;
}

/** 从页面中收集所需元素，缺失时直接抛错。 */
export function getAppElements(): AppElements {
  return {
    textInput: query<HTMLTextAreaElement>("#text-input"),
    voiceSelect: query<HTMLSelectElement>("#voice-select"),
    rateSlider: query<HTMLInputElement>("#rate-slider"),
    rateLabel: query<HTMLElement>("#rate-label"),
    synthesizeButton: query<HTMLButtonElement>("#synthesize-button"),
    downloadButton: query<HTMLButtonElement>("#download-button"),
    status: query<HTMLElement>("#status"),
    audioPlayer: query<HTMLAudioElement>("#audio-player"),
  };
}

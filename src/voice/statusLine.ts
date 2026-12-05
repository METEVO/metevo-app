export const MIN_ANSWER_DISPLAY_MS = 4_000;
export const MAX_ANSWER_DISPLAY_MS = 12_000;

/** How long an answer stays under the microphone: long enough to read it,
 * bounded so a long error never parks the line for half a minute. */
export function answerDisplayMs(text: string): number {
  return Math.min(MAX_ANSWER_DISPLAY_MS, Math.max(MIN_ANSWER_DISPLAY_MS, text.length * 80));
}

export interface VoiceStatusInput {
  /** A turn is transcribing, understanding or acting. */
  busy: boolean;
  /** The progress text for the current turn or model loading. */
  progress: string | null;
  /** The spoken answer of the last turn. */
  reply: string | null;
  /** The failure of the last turn. */
  turnError: string | null;
  /** Speech-to-text could not start: voice cannot be used at all.
   * (A missing language model is intentionally excluded: fixed phrases still
   * work, so it never shows up as a standing error.) */
  sttError: string | null;
}

export interface VoiceStatusLine {
  message: string | null;
  isError: boolean;
}

/**
 * The line under the microphone shows only what is happening now: the
 * running turn, or its answer for a few seconds. It is red only when that
 * text is itself a failure; a missing language model never paints an answer
 * red and never shows up as a standing message.
 */
export function voiceStatusLine(input: VoiceStatusInput): VoiceStatusLine {
  if (input.busy) return { message: input.progress, isError: false };
  if (input.reply !== null) return { message: input.reply, isError: false };
  if (input.turnError !== null) return { message: input.turnError, isError: true };
  if (input.sttError !== null) return { message: input.sttError, isError: true };
  return { message: input.progress, isError: false };
}

/** Stateful timer window for the temporary answer under the microphone. */
export function createAnswerVisibilityWindow(onChange: (visible: boolean) => void) {
  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  return {
    update(answer: string | null): void {
      clear();
      if (answer === null) {
        onChange(false);
        return;
      }
      onChange(true);
      hideTimer = setTimeout(() => {
        hideTimer = null;
        onChange(false);
      }, answerDisplayMs(answer));
    },
    dispose(): void {
      clear();
    },
  };
}

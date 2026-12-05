import {
  MAX_ANSWER_DISPLAY_MS,
  VoiceStatusInput,
  answerDisplayMs,
  createAnswerVisibilityWindow,
  voiceStatusLine,
} from '../../src/voice/statusLine';

const quiet: VoiceStatusInput = {
  busy: false,
  progress: null,
  reply: null,
  turnError: null,
  sttError: null,
};

describe('voiceStatusLine', () => {
  it('shows a successful answer without error styling', () => {
    const line = voiceStatusLine({ ...quiet, reply: 'You have 0 dollars and 0 sats.' });

    expect(line).toEqual({ message: 'You have 0 dollars and 0 sats.', isError: false });
  });

  it('stays quiet when nothing is active', () => {
    expect(voiceStatusLine(quiet)).toEqual({ message: null, isError: false });
  });

  it('shows a failed turn as an error', () => {
    const line = voiceStatusLine({ ...quiet, turnError: 'I did not catch that.' });

    expect(line).toEqual({ message: 'I did not catch that.', isError: true });
  });

  it('shows a speech-to-text failure as an error: voice cannot work at all', () => {
    const line = voiceStatusLine({ ...quiet, sttError: 'The stt model is not on this phone yet.' });

    expect(line.isError).toBe(true);
  });

  it('shows progress while a turn is running, even after a failure', () => {
    const line = voiceStatusLine({ ...quiet, busy: true, progress: 'Transcribing…', turnError: 'old failure' });

    expect(line).toEqual({ message: 'Transcribing…', isError: false });
  });
});

describe('answerDisplayMs', () => {
  it('keeps a short answer readable for four seconds', () => {
    expect(answerDisplayMs('You have 0 dollars and 0 sats.')).toBe(4_000);
  });

  it('gives a long answer more time up to the cap', () => {
    expect(answerDisplayMs('x'.repeat(100))).toBe(8_000);
    expect(answerDisplayMs('x'.repeat(500))).toBe(MAX_ANSWER_DISPLAY_MS);
  });
});

describe('createAnswerVisibilityWindow', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('arms for 4 s, clears on a new turn, re-arms for the next answer, and cleans up on dispose', () => {
    let visible = false;
    const onChange = jest.fn((next: boolean) => {
      visible = next;
    });
    const window = createAnswerVisibilityWindow(onChange);

    // First answer arms a 4 s timer.
    window.update('You have 20 dollars.');
    expect(visible).toBe(true);
    jest.advanceTimersByTime(3_999);
    expect(visible).toBe(true);
    jest.advanceTimersByTime(1);
    expect(visible).toBe(false);

    // Second answer starts, then a new turn clears it before expiry.
    window.update('First reply.');
    expect(visible).toBe(true);
    jest.advanceTimersByTime(2_000);
    window.update(null);
    expect(visible).toBe(false);

    // New answer arrives and stays visible for its full 4 s (old timer cancelled).
    window.update('Second reply.');
    expect(visible).toBe(true);
    jest.advanceTimersByTime(2_500);
    expect(visible).toBe(true);
    jest.advanceTimersByTime(1_500);
    expect(visible).toBe(false);

    // Disposing cancels any pending hide timer (unmount safety).
    window.update('Before unmount.');
    onChange.mockClear();
    window.dispose();
    jest.advanceTimersByTime(10_000);
    expect(onChange).not.toHaveBeenCalled();
  });
});

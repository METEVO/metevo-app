const mockStop = jest.fn();
const mockSpeak = jest.fn();
const mockGetAvailableVoicesAsync = jest.fn();
let audioEnabled = true;

jest.mock('expo-speech', () => ({
  stop: (...args: unknown[]) => mockStop(...args),
  speak: (...args: unknown[]) => mockSpeak(...args),
  getAvailableVoicesAsync: (...args: unknown[]) => mockGetAvailableVoicesAsync(...args),
}));

jest.mock('../../src/services/audioPreference', () => ({
  isAudioEnabled: () => audioEnabled,
}));

import { speakEnglish, stopSpeaking } from '../../src/utils/speaker';

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('speakEnglish', () => {
  beforeEach(() => {
    audioEnabled = true;
    mockStop.mockReset();
    mockSpeak.mockReset();
    mockGetAvailableVoicesAsync.mockReset();
  });

  it('falls back to en-US when the system returns an empty voice list', async () => {
    mockGetAvailableVoicesAsync.mockResolvedValueOnce([]);

    speakEnglish('You have 20 dollars.');
    await flushPromises();

    expect(mockSpeak).toHaveBeenCalledWith(
      'You have 20 dollars.',
      expect.objectContaining({ language: 'en-US' }),
    );
  });

  it('falls back to en-US when listing voices rejects during engine bind', async () => {
    mockGetAvailableVoicesAsync.mockRejectedValueOnce(new Error('not bound'));

    speakEnglish('Payment sent.');
    await flushPromises();

    expect(mockSpeak).toHaveBeenCalledWith(
      'Payment sent.',
      expect.objectContaining({ language: 'en-US' }),
    );
  });

  it('uses an installed English voice when available', async () => {
    mockGetAvailableVoicesAsync.mockResolvedValueOnce([
      { identifier: 'it-voice', language: 'it-IT' },
      { identifier: 'en-gb-voice', language: 'en-GB' },
    ]);

    speakEnglish('Hello.');
    await flushPromises();

    expect(mockSpeak).toHaveBeenCalledWith(
      'Hello.',
      expect.objectContaining({ language: 'en-GB', voice: 'en-gb-voice' }),
    );
  });

  it('cancels an in-flight speak call when stopSpeaking runs first', async () => {
    let resolveVoices!: (voices: unknown[]) => void;
    mockGetAvailableVoicesAsync.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveVoices = resolve;
      }),
    );

    speakEnglish('Stale reply.');
    await Promise.resolve();
    stopSpeaking();
    resolveVoices([{ identifier: 'en-us', language: 'en-US' }]);
    await flushPromises();

    expect(mockSpeak).not.toHaveBeenCalled();
  });

  it('skips speaking when muted or text is blank', async () => {
    speakEnglish('   ');
    audioEnabled = false;
    speakEnglish('Muted.');
    await flushPromises();

    expect(mockSpeak).not.toHaveBeenCalled();
  });
});

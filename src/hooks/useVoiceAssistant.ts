import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { RuntimeSnapshot, voiceRuntime } from '../ai/qvacRuntime';
import { transcribeAudio } from '../ai/whisper';
import { parseWalletInstruction } from '../ai/qwen';
import { createClipHandoff } from '../voice/clipHandoff';
import { cleanTranscript } from '../voice/stt';
import { understandTranscript } from '../voice/intents';
import { createAnswerVisibilityWindow, voiceStatusLine } from '../voice/statusLine';
import {
  OrchestratorPorts,
  VoiceOrchestrator,
  VoicePhase,
  VoiceSnapshot,
} from '../voice/orchestrator';
import { VoiceIntentAction } from '../utils/voiceIntentMapping';
import { speakEnglish, stopSpeaking } from '../utils/speaker';
import { useAudioRecorder } from './useAudioRecorder';

/**
 * The React seam for the voice orchestrator (design phase 7). It owns the
 * recorder hook and the runtime subscription and exposes exactly what the
 * screen renders: the phase, the transcript, the reply and the error, plus
 * the hold-button handlers. Screens render from this hook and never call
 * the SDK.
 */
export function useVoiceAssistant(
  onAction: (action: VoiceIntentAction) => void,
  /** Debug seam: called for every finished clip (the SAF archive copy). */
  onRecordingFinished?: (uri: string | null) => void,
  options?: {
    /** Live wallet balances, read at reply time for balance answers. */
    getBalances?: () => { usdm: number | null; sats: number | null } | null;
  },
): {
  phase: VoicePhase;
  transcript: string | null;
  reply: string | null;
  error: string | null;
  message: string | null;
  messageIsError: boolean;
  /** A turn is being processed: the shell shows the loading cue. */
  busy: boolean;
  recording: boolean;
  lastClipUri: string | null;
  runtime: RuntimeSnapshot;
  onPressIn: () => void;
  onPressOut: () => void;
} {
  const [snapshot, setSnapshot] = useState<VoiceSnapshot>({
    phase: 'idle',
    transcript: null,
    reply: null,
    error: null,
  });
  const [runtimeState, setRuntimeState] = useState<RuntimeSnapshot>(
    voiceRuntime.snapshot(),
  );

  // The recorder reports the finished clip here; the orchestrator's stop
  // port takes it through the handoff, also when the silence auto-stop
  // finished it before the button was released.
  const clipHandoff = useRef(createClipHandoff()).current;
  const [lastClipUri, setLastClipUri] = useState<string | null>(null);
  const onRecordingFinishedRef = useRef(onRecordingFinished);
  onRecordingFinishedRef.current = onRecordingFinished;
  const getBalancesRef = useRef(options?.getBalances);
  getBalancesRef.current = options?.getBalances;
  const onClip = useCallback(
    (uri: string | null) => {
      setLastClipUri(uri);
      clipHandoff.deliver(uri);
      onRecordingFinishedRef.current?.(uri);
    },
    [clipHandoff],
  );

  const recorder = useAudioRecorder(onClip);

  const portsRef = useRef<OrchestratorPorts | null>(null);
  const orchestratorRef = useRef<VoiceOrchestrator | null>(null);
  if (orchestratorRef.current === null) {
    orchestratorRef.current = new VoiceOrchestrator({
      startRecording: async () => {
        await portsRef.current?.startRecording();
      },
      stopRecording: async () => {
        return (await portsRef.current?.stopRecording()) ?? null;
      },
      cancelRecording: () => {
        void portsRef.current?.cancelRecording();
      },
      prepareStt: () => voiceRuntime.ensure('stt'),
      prepareLlm: () => voiceRuntime.ensure('llm'),
      transcribe: async (uri) => cleanTranscript(await transcribeAudio(uri)),
      understand: (transcript) =>
        understandTranscript(transcript, { llmParse: parseWalletInstruction }),
      execute: (action) => onAction(action),
      describeBalances: () => portsRef.current?.describeBalances?.() ?? null,
      speak: (text) => speakEnglish(text),
      stopSpeaking: () => stopSpeaking(),
      isRecording: () => recorder.isRecording(),
    });
  }

  // The ports close over per-render values (recorder state, the latest
  // onAction); rebinding them on every render keeps the orchestrator's
  // view fresh without effect churn.
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const ports: OrchestratorPorts = {
    startRecording: async () => {
      clipHandoff.reset();
      await recorder.start();
    },
    stopRecording: () => clipHandoff.take(recorder.stop),
    cancelRecording: () => {
      clipHandoff.reset();
      void recorder.stop();
    },
    prepareStt: () => voiceRuntime.ensure('stt'),
    prepareLlm: () => voiceRuntime.ensure('llm'),
    transcribe: async (uri) => cleanTranscript(await transcribeAudio(uri)),
    understand: (transcript) =>
      understandTranscript(transcript, { llmParse: parseWalletInstruction }),
    execute: (action) => onActionRef.current(action),
    describeBalances: () => getBalancesRef.current?.() ?? null,
    speak: (text) => speakEnglish(text),
    stopSpeaking: () => stopSpeaking(),
    isRecording: () => recorder.isRecording(),
  };
  portsRef.current = ports;
  orchestratorRef.current.attachPorts(ports);

  // The voice models take up to 2 GB; holding them in the background makes
  // Android kill the whole app, wallet node included.
  const phaseRef = useRef(snapshot.phase);
  phaseRef.current = snapshot.phase;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' && phaseRef.current === 'idle') {
        void voiceRuntime.unloadIfIdle();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const offVoice = orchestratorRef.current?.subscribe(setSnapshot);
    const offRuntime = voiceRuntime.subscribe(setRuntimeState);
    return () => {
      offVoice?.();
      offRuntime();
    };
  }, []);

  const press = useCallback(() => {
    void orchestratorRef.current?.press();
  }, []);
  const release = useCallback(() => {
    orchestratorRef.current?.release();
  }, []);

  // An answer is shown only for a short while after it lands: left on the
  // line, it reads as the state of whatever screen comes next.
  const answer = snapshot.reply ?? snapshot.error;
  const [answerVisible, setAnswerVisible] = useState(false);
  const visibilityWindowRef = useRef<ReturnType<typeof createAnswerVisibilityWindow> | null>(null);
  if (visibilityWindowRef.current === null) {
    visibilityWindowRef.current = createAnswerVisibilityWindow(setAnswerVisible);
  }
  useEffect(() => {
    visibilityWindowRef.current?.update(answer);
  }, [answer]);
  useEffect(() => () => visibilityWindowRef.current?.dispose(), []);

  /** The voice line the home shell renders: replies, failures, and the
   * runtime's provisioning progress, whichever is most current. */
  const runtimeBusy =
    runtimeState.statuses.stt === 'downloading' ||
    runtimeState.statuses.stt === 'loading' ||
    runtimeState.statuses.llm === 'downloading' ||
    runtimeState.statuses.llm === 'loading';
  const turnBusy =
    snapshot.phase === 'transcribing' ||
    snapshot.phase === 'understanding' ||
    snapshot.phase === 'acting';
  const busy = turnBusy && snapshot.error === null;
  const progress =
    (runtimeBusy ? runtimeState.statusMessage ?? 'Loading the voice models…' : null) ??
    (snapshot.phase === 'transcribing' ? 'Transcribing…' : null) ??
    (snapshot.phase === 'understanding' ? 'Understanding…' : null) ??
    (snapshot.phase === 'acting' ? 'Working on it…' : null);
  const statusLine = voiceStatusLine({
    busy,
    progress,
    reply: answerVisible ? snapshot.reply : null,
    turnError: answerVisible ? snapshot.error : null,
    sttError: runtimeState.errors.stt,
  });
  const message = statusLine.message;
  const messageIsError = statusLine.isError;

  return {
    phase: snapshot.phase,
    transcript: snapshot.transcript,
    reply: snapshot.reply,
    error: snapshot.error,
    message,
    messageIsError,
    busy,
    recording: recorder.phase === 'recording',
    lastClipUri,
    runtime: runtimeState,
    onPressIn: press,
    onPressOut: release,
  };
}

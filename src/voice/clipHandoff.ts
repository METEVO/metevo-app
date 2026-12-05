/**
 * Hands the recorder's finished clip to the voice turn that asks for it.
 *
 * The silence auto-stop can finish a clip while the user is still holding
 * the button. Nobody is waiting for it yet, so the clip is kept here and the
 * release takes it instead of stopping a recorder that is already idle (that
 * stop never reports back, and the turn would wait forever).
 */
export interface ClipHandoff {
  /** A new recording starts: anything kept from an older one is dropped. */
  reset(): void;
  /** The recorder finished a clip (null when the recording failed). */
  deliver(uri: string | null): void;
  /**
   * The turn wants the clip. `stop` asks the recorder to stop and resolves
   * true when a clip will be delivered (recording or already stopping),
   * false when the recorder was idle and nothing will arrive.
   */
  take(stop: () => Promise<boolean>): Promise<string | null>;
}

export function createClipHandoff(): ClipHandoff {
  let waiting: ((uri: string | null) => void) | null = null;
  let finished: { uri: string | null } | null = null;

  return {
    reset() {
      waiting = null;
      finished = null;
    },
    deliver(uri) {
      const resolve = waiting;
      waiting = null;
      if (resolve !== null) {
        resolve(uri);
      } else {
        finished = { uri };
      }
    },
    take(stop) {
      if (finished !== null) {
        const { uri } = finished;
        finished = null;
        return Promise.resolve(uri);
      }
      return new Promise((resolve) => {
        waiting = resolve;
        void stop().then(
          (willDeliver) => {
            if (!willDeliver && waiting === resolve) {
              waiting = null;
              resolve(null);
            }
          },
          () => {
            if (waiting === resolve) {
              waiting = null;
              resolve(null);
            }
          },
        );
      });
    },
  };
}

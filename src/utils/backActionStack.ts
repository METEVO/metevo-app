/** What the Android Back key does on the active card. */
export type BackAction = () => void;

/** Swallows the Back key: used while money is moving. */
export const IGNORE_BACK: BackAction = () => undefined;

/**
 * Back actions registered by the visible card, newest last.
 *
 * The newest registration wins; when none is registered the caller's
 * fallback runs (closing the card). Registrations are tracked by id so an
 * unmounting card removes only its own entry, whatever the mount order.
 */
export class BackActionStack {
  private entries: { id: number; action: BackAction }[] = [];
  private nextId = 0;

  push(action: BackAction): number {
    const id = this.nextId;
    this.nextId += 1;
    this.entries.push({ id, action });
    return id;
  }

  remove(id: number): void {
    this.entries = this.entries.filter((entry) => entry.id !== id);
  }

  get size(): number {
    return this.entries.length;
  }

  handle(fallback: BackAction): void {
    const newest = this.entries[this.entries.length - 1];
    (newest?.action ?? fallback)();
  }
}

/** Payment stages where authorization or settlement is in flight and Back /
 * cancel must not unmount the card. */
export function canCancelPaymentStage(stage: string): boolean {
  return stage !== 'authorizing' && stage !== 'submitting' && stage !== 'watching';
}

/** Pure inbox dismiss: when a requestId is given, marks only that id handled
 * and clears pending only if it is still that same request. */
export function dismissInboxRequest<T extends { requestId: string }>(
  pending: T | null,
  handled: Set<string>,
  requestId?: string,
): T | null {
  if (requestId !== undefined) {
    handled.add(requestId);
    return pending?.requestId === requestId ? null : pending;
  }
  if (pending !== null) {
    handled.add(pending.requestId);
  }
  return null;
}

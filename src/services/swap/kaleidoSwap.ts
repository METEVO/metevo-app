import type { KaleidoQuote, KaleidoSwapInit } from './kaleidoMaker';
import { isValidSwapString } from './kaleidoMaker';
import type { KaleidoSwapRecord, KaleidoSwapStage, KaleidoSwapStore } from './kaleidoSwapStore';

export interface KaleidoSwapPorts {
  quote(sats: number): Promise<KaleidoQuote>;
  init(quote: KaleidoQuote): Promise<KaleidoSwapInit>;
  whitelist(swapstring: string): Promise<void>;
  execute(init: KaleidoSwapInit): Promise<void>;
  status(paymentHash: string): Promise<string>;
  authorize(reason: string): Promise<void>;
  announce(text: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Human-readable asset amount with label (e.g. "1.00 USDm") for voice and auth prompts. */
  formatAsset?(rawAmount: number): string;
  /** Pinned asset id configured for this build; restores for a different asset are dropped. */
  expectedAssetId?(): string | null;
  /** Called once when a swap settles (e.g. journal recording and balance refresh). */
  onCompleted?(quote: KaleidoQuote, init: KaleidoSwapInit): Promise<void> | void;
}

export interface KaleidoSwapState {
  stage: KaleidoSwapStage;
  amountSats: string;
  quote: KaleidoQuote | null;
  init: KaleidoSwapInit | null;
  note: string | null;
  canAbandon: boolean;
}

const POLL_INTERVAL_MS = 4_000;
const POLL_TIMEOUT_MS = 120_000;
const FINAL_OK = new Set(['succeeded', 'success', 'settled', 'completed']);
const FINAL_FAILED = new Set(['failed', 'expired', 'refunded', 'cancelled', 'canceled']);

function emptyState(): KaleidoSwapState {
  return { stage: 'entry', amountSats: '', quote: null, init: null, note: null, canAbandon: false };
}

export class KaleidoSwapFlow {
  private state: KaleidoSwapState = emptyState();
  private readonly listeners = new Set<() => void>();
  private generation = 0;

  constructor(
    private readonly ports: KaleidoSwapPorts,
    private readonly store: KaleidoSwapStore,
  ) {}

  getState = (): KaleidoSwapState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private formatAsset(rawAmount: number): string {
    return this.ports.formatAsset ? this.ports.formatAsset(rawAmount) : `${rawAmount} units`;
  }

  private update(patch: Partial<KaleidoSwapState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private buildRecord(
    stage: KaleidoSwapStage = this.state.stage,
    quote: KaleidoQuote | null = this.state.quote,
    init: KaleidoSwapInit | null = this.state.init,
    note: string | null = this.state.note,
  ): KaleidoSwapRecord {
    return {
      version: 1,
      stage,
      quote,
      init,
      note,
      updatedAt: this.ports.now(),
    };
  }

  private async persistBestEffort(
    stage: KaleidoSwapStage = this.state.stage,
    quote: KaleidoQuote | null = this.state.quote,
    init: KaleidoSwapInit | null = this.state.init,
    note: string | null = this.state.note,
  ): Promise<void> {
    await this.store.save(this.buildRecord(stage, quote, init, note)).catch(() => undefined);
  }

  async restore(): Promise<void> {
    const run = this.generation;
    let record: KaleidoSwapRecord | null;
    try {
      record = await this.store.load();
    } catch {
      if (run === this.generation) {
        this.update({
          stage: 'pending',
          quote: null,
          init: null,
          canAbandon: true,
          note: 'The saved swap could not be read. Check your balance or abandon it before starting a new swap.',
        });
      }
      return;
    }
    if (run !== this.generation) return;
    if (record === null || record.stage === 'entry' || record.stage === 'completed') return;

    const expectedAsset = this.ports.expectedAssetId?.() ?? null;
    if (record.stage === 'quoting' || record.stage === 'review' || record.stage === 'authorizing') {
      if (
        record.quote === null ||
        record.quote.expiresAt <= this.ports.now() ||
        (expectedAsset !== null && record.quote.assetId !== expectedAsset)
      ) {
        await this.persistBestEffort('entry', null, null, null);
        return;
      }
      this.update({
        stage: 'review',
        amountSats: String(record.quote.sats),
        quote: record.quote,
        init: null,
        note: record.note,
        canAbandon: false,
      });
      return;
    }

    if (record.stage === 'executing' || record.stage === 'pending') {
      if (record.init === null) {
        this.update({
          stage: 'failed',
          amountSats: record.quote === null ? '' : String(record.quote.sats),
          quote: record.quote,
          init: null,
          note: 'The previous swap stopped before starting. Nothing was sent.',
          canAbandon: false,
        });
        await this.persistBestEffort('entry', null, null, null);
        return;
      }
      this.update({
        stage: 'pending',
        amountSats: record.quote === null ? '' : String(record.quote.sats),
        quote: record.quote,
        init: record.init,
        note: record.note ?? 'Checking the previous swap…',
        canAbandon: false,
      });
      await this.poll();
      return;
    }

    if (record.stage === 'failed') {
      this.update({
        stage: 'failed',
        amountSats: record.quote === null ? '' : String(record.quote.sats),
        quote: record.quote,
        init: record.init,
        note: record.note,
        canAbandon: false,
      });
    }
  }

  setAmount(amountSats: string): void {
    if (this.state.stage !== 'entry' && this.state.stage !== 'failed') return;
    this.update({ amountSats: amountSats.replace(/[^0-9]/g, ''), note: null });
  }

  edit(): void {
    if (['review', 'failed', 'completed'].includes(this.state.stage)) {
      this.generation += 1;
      const amountSats = this.state.amountSats;
      this.update({ ...emptyState(), amountSats });
      void this.persistBestEffort('entry', null, null, null);
    }
  }

  async abandon(): Promise<void> {
    if (this.state.stage !== 'pending' || !this.state.canAbandon) return;
    const run = ++this.generation;
    const note = 'Previous swap dismissed. Check your balance before starting another.';
    try {
      await this.store.save(this.buildRecord('entry', null, null, null));
    } catch {
      if (run === this.generation) {
        this.update({ note: 'Could not clear the saved swap record. Try again.' });
      }
      return;
    }
    if (run !== this.generation) return;
    this.update({
      stage: 'failed',
      quote: null,
      init: null,
      note,
      canAbandon: false,
    });
    this.ports.announce(note);
  }

  dispose(): void {
    this.generation += 1;
    this.listeners.clear();
  }

  async review(): Promise<void> {
    if (this.state.stage !== 'entry' && this.state.stage !== 'failed') return;
    const sats = Number(this.state.amountSats);
    if (!Number.isSafeInteger(sats) || sats <= 0) {
      this.update({ note: 'Enter a whole number of sats.' });
      return;
    }
    const run = ++this.generation;
    this.update({ stage: 'quoting', note: null, canAbandon: false });
    try {
      const quote = await this.ports.quote(sats);
      if (run !== this.generation) return;
      this.update({ stage: 'review', quote, init: null, canAbandon: false });
      this.ports.announce(`You pay ${quote.paySats} sats and receive ${this.formatAsset(quote.assetAmount)}.`);
      await this.persistBestEffort();
    } catch {
      if (run === this.generation) {
        this.update({ stage: 'entry', note: 'A swap quote is unavailable. Check the maker and try again.', canAbandon: false });
      }
    }
  }

  async confirm(): Promise<void> {
    const quote = this.state.quote;
    if (this.state.stage !== 'review' || quote === null) return;
    if (quote.expiresAt <= this.ports.now()) {
      this.update({ stage: 'failed', note: 'The quote expired. Review a new one.', canAbandon: false });
      await this.persistBestEffort('entry', null, null, null);
      return;
    }
    const run = ++this.generation;
    this.update({ stage: 'authorizing', note: null, canAbandon: false });
    try {
      await this.ports.authorize(`Swap ${quote.paySats} sats for ${this.formatAsset(quote.assetAmount)}`);
    } catch {
      if (run === this.generation) this.update({ stage: 'review', note: 'Not confirmed. Nothing was submitted.' });
      return;
    }
    if (run !== this.generation) return;
    await this.execute(run, quote);
  }

  async resume(): Promise<void> {
    if (this.state.stage !== 'pending' || this.state.init === null) return;
    this.update({ canAbandon: false, note: 'Checking swap status…' });
    await this.poll();
  }

  private async execute(run: number, quote: KaleidoQuote): Promise<void> {
    this.update({ stage: 'executing', note: 'Preparing the swap…', canAbandon: false });
    let init: KaleidoSwapInit;
    try {
      init = await this.ports.init(quote);
    } catch {
      if (run === this.generation) {
        this.update({ stage: 'failed', note: 'The maker did not create the swap. Nothing was paid.', canAbandon: false });
        await this.persistBestEffort('entry', null, null, null);
      }
      return;
    }
    if (run !== this.generation) return;
    if (
      !isValidSwapString(
        init.swapstring,
        quote.sats * 1000,
        quote.assetAmount,
        quote.assetId,
        init.paymentHash,
      )
    ) {
      this.update({ stage: 'failed', note: 'The maker terms did not match the quote. Nothing was sent.', canAbandon: false });
      await this.persistBestEffort('entry', null, null, null);
      return;
    }
    this.update({ init });
    // Fail closed: never authorize or submit a swap unless its payment hash is durable on disk.
    try {
      await this.store.save(this.buildRecord('executing', quote, init, 'Authorizing the swap…'));
    } catch {
      if (run === this.generation) {
        this.update({ stage: 'failed', init: null, note: 'Could not save the swap record. Nothing was sent.', canAbandon: false });
      }
      return;
    }
    if (run !== this.generation) return;
    try {
      await this.ports.whitelist(init.swapstring);
    } catch {
      if (run === this.generation) {
        this.update({ stage: 'failed', note: 'The node did not authorize the swap. Nothing was sent.', canAbandon: false });
        await this.persistBestEffort('entry', null, null, null);
      }
      return;
    }
    try {
      await this.ports.execute(init);
    } catch {
      if (run === this.generation) {
        this.update({
          stage: 'pending',
          note: 'The swap may be executing. Check it before trying again.',
          canAbandon: true,
        });
        await this.persistBestEffort();
      }
      return;
    }
    if (run !== this.generation) return;
    this.update({ stage: 'pending', note: 'Waiting for the swap to settle…', canAbandon: false });
    await this.persistBestEffort();
    await this.poll();
  }

  private async poll(): Promise<void> {
    const init = this.state.init;
    if (init === null) return;
    const run = this.generation;
    const deadline = this.ports.now() + POLL_TIMEOUT_MS;
    while (this.ports.now() < deadline && run === this.generation) {
      try {
        const status = await this.ports.status(init.paymentHash);
        if (run !== this.generation) return;
        if (FINAL_OK.has(status)) {
          const quote = this.state.quote;
          this.update({ stage: 'completed', note: 'Swap complete.', canAbandon: false });
          this.ports.announce('Swap complete.');
          await this.persistBestEffort();
          if (quote !== null) {
            await Promise.resolve(this.ports.onCompleted?.(quote, init)).catch(() => undefined);
          }
          return;
        }
        if (FINAL_FAILED.has(status)) {
          this.update({ stage: 'failed', note: `The swap ${status}.`, canAbandon: false });
          await this.persistBestEffort('entry', null, null, null);
          return;
        }
      } catch {
        // Keep polling: an unknown status is not a failure.
      }
      await this.ports.sleep(POLL_INTERVAL_MS);
    }
    if (run === this.generation) {
      this.update({
        stage: 'pending',
        note: 'The swap is still pending. Check it before trying again.',
        canAbandon: true,
      });
      await this.persistBestEffort();
    }
  }
}

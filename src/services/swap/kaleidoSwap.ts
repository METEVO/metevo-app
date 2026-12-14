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
}

export interface KaleidoSwapState {
  stage: KaleidoSwapStage;
  amountSats: string;
  quote: KaleidoQuote | null;
  init: KaleidoSwapInit | null;
  note: string | null;
}

const POLL_INTERVAL_MS = 4_000;
const POLL_TIMEOUT_MS = 120_000;
const FINAL_OK = new Set(['succeeded', 'success', 'settled', 'completed']);
const FINAL_FAILED = new Set(['failed', 'expired', 'refunded', 'cancelled', 'canceled']);

function emptyState(): KaleidoSwapState {
  return { stage: 'entry', amountSats: '', quote: null, init: null, note: null };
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

  private update(patch: Partial<KaleidoSwapState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private async persist(note: string | null = this.state.note): Promise<void> {
    const record: KaleidoSwapRecord = {
      version: 1,
      stage: this.state.stage,
      quote: this.state.quote,
      init: this.state.init,
      note,
      updatedAt: this.ports.now(),
    };
    await this.store.save(record).catch(() => undefined);
  }

  async restore(): Promise<void> {
    const record = await this.store.load().catch(() => null);
    if (record === null || record.stage === 'entry' || record.stage === 'completed') return;
    this.update({
      stage: record.stage === 'quoting' || record.stage === 'authorizing' ? 'review' : record.stage,
      amountSats: record.quote === null ? '' : String(record.quote.sats),
      quote: record.quote,
      init: record.init,
      note: record.note,
    });
    if (record.stage === 'executing' || record.stage === 'pending') {
      await this.poll();
    }
  }

  setAmount(amountSats: string): void {
    if (this.state.stage !== 'entry' && this.state.stage !== 'failed') return;
    this.update({ amountSats: amountSats.replace(/[^0-9]/g, ''), note: null });
  }

  edit(): void {
    if (['review', 'failed', 'completed'].includes(this.state.stage)) {
      this.generation += 1;
      this.update({ ...emptyState(), amountSats: this.state.amountSats });
    }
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
    this.update({ stage: 'quoting', note: null });
    try {
      const quote = await this.ports.quote(sats);
      if (run !== this.generation) return;
      this.update({ stage: 'review', quote });
      this.ports.announce(`You pay ${quote.paySats} sats and receive ${quote.assetAmount} units.`);
      await this.persist();
    } catch {
      if (run === this.generation) {
        this.update({ stage: 'entry', note: 'A swap quote is unavailable. Check the maker and try again.' });
      }
    }
  }

  async confirm(): Promise<void> {
    const quote = this.state.quote;
    if (this.state.stage !== 'review' || quote === null) return;
    if (quote.expiresAt <= this.ports.now()) {
      this.update({ stage: 'failed', note: 'The quote expired. Review a new one.' });
      return;
    }
    const run = ++this.generation;
    this.update({ stage: 'authorizing', note: null });
    try {
      await this.ports.authorize(`Swap ${quote.paySats} sats for ${quote.assetAmount} ${quote.assetId}`);
    } catch {
      if (run === this.generation) this.update({ stage: 'review', note: 'Not confirmed. Nothing was submitted.' });
      return;
    }
    if (run !== this.generation) return;
    await this.execute(run, quote);
  }

  async resume(): Promise<void> {
    if (this.state.stage !== 'pending' || this.state.init === null) return;
    await this.poll();
  }

  private async execute(run: number, quote: KaleidoQuote): Promise<void> {
    this.update({ stage: 'executing', note: 'Preparing the swap…' });
    let init: KaleidoSwapInit;
    try {
      init = await this.ports.init(quote);
    } catch {
      if (run === this.generation) this.update({ stage: 'failed', note: 'The maker did not create the swap. Nothing was paid.' });
      return;
    }
    if (run !== this.generation) return;
    this.update({ init });
    await this.persist();
    if (
      !isValidSwapString(
        init.swapstring,
        quote.sats * 1000,
        quote.assetAmount,
        quote.assetId,
        init.paymentHash,
      )
    ) {
      this.update({ stage: 'failed', note: 'The maker terms did not match the quote. Nothing was sent.' });
      await this.persist();
      return;
    }
    try {
      await this.ports.whitelist(init.swapstring);
    } catch {
      if (run === this.generation) {
        this.update({ stage: 'failed', note: 'The node did not authorize the swap. Nothing was sent.' });
        await this.persist();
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
        });
        await this.persist();
      }
      return;
    }
    if (run !== this.generation) return;
    this.update({ stage: 'pending', note: 'Waiting for the swap to settle…' });
    await this.persist();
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
        if (FINAL_OK.has(status)) {
          this.update({ stage: 'completed', note: 'Swap complete.' });
          this.ports.announce('Swap complete.');
          await this.persist();
          return;
        }
        if (FINAL_FAILED.has(status)) {
          this.update({ stage: 'failed', note: `The swap ${status}.` });
          await this.persist();
          return;
        }
      } catch {
        // Keep polling: an unknown status is not a failure.
      }
      await this.ports.sleep(POLL_INTERVAL_MS);
    }
    if (run === this.generation) {
      this.update({ stage: 'pending', note: 'The swap is still pending. Check it before trying again.' });
      await this.persist();
    }
  }
}

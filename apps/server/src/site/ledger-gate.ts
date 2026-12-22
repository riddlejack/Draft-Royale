import { existsSync } from "node:fs";
import path from "node:path";
import { Ledger } from "@draft-royale/ledger";

const RETRY_MS = 30_000;
const fromDatabase = (error: unknown) => /^ERR_(SQLITE|INVALID_STATE)/.test((error as { code?: string } | null)?.code ?? "");
const busy = (error: unknown) => /locked|busy/i.test(error instanceof Error ? error.message : "");

/** Opens the ledger when it is first needed and carries on without it when it is locked, missing or its disk is gone. */
export class LedgerGate {
  private ledger: Ledger | null = null;
  private closedUntil = 0;
  private stopped = false;
  constructor(private readonly path: string | Ledger | null, private readonly now: () => number = Date.now) {
    if (path instanceof Ledger) this.ledger = path;
  }
  private open(): Ledger | null {
    if (this.stopped) return null;
    if (this.ledger) return this.ledger;
    if (typeof this.path !== "string" || this.now() < this.closedUntil) return null;
    try {
      if (this.path !== ":memory:" && !existsSync(path.dirname(this.path))) throw new Error("The ledger's folder is not there.");
      // A short wait: every page can be served without the ledger, so nobody should wait for its lock.
      this.ledger = new Ledger(this.path, { busyMs: 40 });
      return this.ledger;
    } catch (error) { this.fail(error); return null; }
  }
  private fail(error: unknown) {
    if (busy(error)) return;
    if (this.closedUntil < this.now()) console.error("Ledger unavailable:", error instanceof Error ? error.message : error);
    this.closedUntil = this.now() + RETRY_MS;
    const broken = this.ledger; this.ledger = null;
    try { broken?.close(); } catch { /* already closed */ }
  }
  get available() { return this.open() !== null; }
  use<T, F>(work: (ledger: Ledger) => T, fallback: F): T | F {
    const ledger = this.open();
    if (!ledger) return fallback;
    try { return work(ledger); } catch (error) { if (!fromDatabase(error)) throw error; this.fail(error); return fallback; }
  }
  /** Runs a write, trying again shortly when another process holds the lock. */
  async write(work: (ledger: Ledger) => void, attempts = 6): Promise<boolean> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const ledger = this.open();
      if (!ledger) return false;
      try { work(ledger); return true; } catch (error) {
        if (!fromDatabase(error)) throw error;
        if (!busy(error)) { this.fail(error); return false; }
        await new Promise((resolve) => setTimeout(resolve, 60 * 2 ** attempt).unref());
      }
    }
    return false;
  }
  close() { this.stopped = true; const open = this.ledger; this.ledger = null; try { open?.close(); } catch { /* already closed */ } }
}

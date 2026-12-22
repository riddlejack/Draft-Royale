/**
 * A polite client for the official API: one shared rate limit, the most urgent requests first, short timeouts,
 * and a slower pace whenever the game asks for one.
 */
export class ClashApiError extends Error {
  /** `busy` means the request never got its turn, which says nothing about the game's own servers. */
  constructor(readonly status: number, message: string, readonly busy = false) { super(message); }
}

export interface ClashApiOptions {
  token: string; baseUrl?: string; perSecond?: number; maxQueue?: number; timeoutMs?: number; fetcher?: typeof fetch;
  /** Called with a time while requests wait or the game asks for a slower pace. Others using the same key should hold back until then. */
  onBusy?: (until: number) => void;
}
/** `priority` 0 goes first. `withinMs` is the longest anyone waits for an answer; without it a request waits for its turn however long that takes. */
export interface AskOptions { priority?: 0 | 1 | 2; withinMs?: number }

/** Where the website notes in the ledger that visitors are waiting, as a time to hold back until. */
export const WEB_BUSY = "web:busy";

const HOLD_MS = 4000;
/** A request that has got its turn gets at least this long, even when most of its time went on waiting. */
const LEAST_MS = 1000;
/** The pace never drops below this share of the limit. It climbs back quickly to a little under where it was refused, then slowly. */
const SLOWEST = 0.1;
const STEP = 0.1;
const QUICK_MS = 1000;
const SLOW_MS = 30_000;

interface Job { path: string; priority: 0 | 1 | 2; until: number; tries: number; startedAt: number; resolve: (value: unknown) => void; reject: (error: ClashApiError) => void; expiry: NodeJS.Timeout | null }

export class ClashApi {
  private readonly queues: [Job[], Job[], Job[]] = [[], [], []];
  private running = 0;
  private timer: NodeJS.Timeout | null = null;
  private nextSlot = 0;
  private pausedUntil = 0;
  /** Share of the limit in use: halved by every "too many requests", then raised again step by step. */
  private pace = 1;
  private pacedAt = 0;
  private knee = 1;
  private refusals = 0;
  /** Failures in a row that say the whole API is down. From the first on, one request at a time finds out whether it is back. */
  private strikes = 0;
  private struckAt = 0;
  private answeredAt = 0;
  private readonly baseUrl: string;
  /** The limit, which may change at any time. */
  perSecond: number;
  constructor(private readonly options: ClashApiOptions) {
    this.baseUrl = (options.baseUrl ?? "https://proxy.royaleapi.dev/v1").replace(/\/$/, "");
    this.perSecond = options.perSecond ?? 3;
  }
  private get rate() { return Math.max(0.2, this.perSecond * this.pace); }
  private get waiting() { return this.queues[0].length + this.queues[1].length + this.queues[2].length; }

  get<T>(path: string, { priority = 0, withinMs }: AskOptions = {}): Promise<T> {
    const now = Date.now(); const until = withinMs === undefined ? Infinity : now + withinMs;
    if (this.waiting >= (this.options.maxQueue ?? 40)) return Promise.reject(tooBusy());
    if (withinMs !== undefined) {
      if (this.strikes > 1 && (this.running > 0 || this.pausedUntil > now)) return Promise.reject(new ClashApiError(503, "Clash Royale is not answering."));
      const ahead = this.queues.slice(0, priority + 1).reduce((sum, queue) => sum + queue.length, 0);
      if (Math.max(now, this.pausedUntil) + ahead * 1000 / this.rate > until) { this.hold(); return Promise.reject(tooBusy()); }
    }
    return new Promise<T>((resolve, reject) => {
      this.enqueue({ path, priority, until, tries: 0, startedAt: 0, resolve: resolve as (value: unknown) => void, reject, expiry: null });
      this.advance();
      if (this.waiting / this.rate > 0.4) this.hold();
    });
  }

  private enqueue(job: Job, first = false) {
    const queue = this.queues[job.priority];
    if (first) queue.unshift(job); else queue.push(job);
    if (job.until < Infinity) job.expiry = setTimeout(() => {
      const at = queue.indexOf(job);
      if (at >= 0) { queue.splice(at, 1); job.reject(tooBusy()); }
    }, Math.max(0, job.until - Date.now()));
  }
  private hold() { this.options.onBusy?.(Math.max(Date.now(), this.pausedUntil) + HOLD_MS); }
  private advance() {
    while (!this.timer) {
      const queue = this.queues.find((jobs) => jobs.length);
      if (!queue || this.running >= Math.max(5, this.perSecond * 3) || (this.strikes && this.running)) return;
      const now = Date.now(); const at = Math.max(this.nextSlot, this.pausedUntil);
      if (at > now) { this.timer = setTimeout(() => { this.timer = null; this.advance(); }, at - now); return; }
      // Timers run late, so a little lost time may be caught up.
      this.nextSlot = Math.max(this.nextSlot, now - 250) + 1000 / this.rate;
      const job = queue.shift()!;
      if (job.expiry) clearTimeout(job.expiry);
      void this.run(job);
    }
  }
  private async run(job: Job) {
    this.running += 1; job.startedAt = Date.now(); job.tries += 1;
    const patience = Math.min(this.options.timeoutMs ?? 12_000, Math.max(LEAST_MS, job.until - job.startedAt));
    try {
      const response = await (this.options.fetcher ?? fetch)(`${this.baseUrl}${job.path}`, {
        headers: { Authorization: `Bearer ${this.options.token}`, Accept: "application/json" }, signal: AbortSignal.timeout(patience),
      });
      if (response.ok) { const value: unknown = await response.json(); this.answered(); job.resolve(value); return; }
      await response.body?.cancel();
      if (response.status === 429) {
        const resumes = this.refused(job, Number(response.headers.get("retry-after")));
        if (job.tries < 3 && resumes + LEAST_MS < job.until) { this.enqueue(job, true); return; }
        job.reject(new ClashApiError(429, "Clash Royale API returned 429.", true)); return;
      }
      if ([403, 502, 503, 504].includes(response.status)) this.failed(job); else this.answered();
      job.reject(new ClashApiError(response.status, response.status === 404 ? "Player not found." : `Clash Royale API returned ${response.status}.`));
    } catch {
      // One slow answer among good ones is no outage, and neither is one that was hardly given any time, unless there was doubt already.
      if (this.answeredAt < job.startedAt && (this.strikes || patience > LEAST_MS * 2)) this.failed(job);
      job.reject(new ClashApiError(504, "Clash Royale did not answer in time."));
    } finally { this.running -= 1; this.advance(); }
  }
  private answered() {
    const now = Date.now(); this.answeredAt = now; this.strikes = 0; this.refusals = 0;
    if (this.pace < 1 && now - this.pacedAt >= (this.pace + STEP <= this.knee ? QUICK_MS : SLOW_MS)) { this.pace = Math.min(1, this.pace + STEP); this.pacedAt = now; }
  }
  /** Requests already on their way when the pace dropped are refused too, and count once. Returns when requests start again. */
  private refused(job: Job, retryAfter: number): number {
    const now = Date.now(); this.answeredAt = now;
    if (job.startedAt >= this.pacedAt) {
      this.knee = this.pace * 0.8; this.pace = Math.max(SLOWEST, this.pace / 2); this.pacedAt = now; this.refusals += 1;
      this.pausedUntil = Math.max(this.pausedUntil, now + (retryAfter > 0 ? Math.min(120, retryAfter) : Math.min(16, 2 ** (this.refusals - 1))) * 1000);
    }
    this.hold();
    return this.pausedUntil;
  }
  private failed(job: Job) {
    const now = Date.now();
    if (job.startedAt < this.struckAt) return;
    this.strikes += 1; this.struckAt = now;
    this.pausedUntil = Math.max(this.pausedUntil, now + Math.min(30, 2 ** this.strikes) * 1000);
  }
}
const tooBusy = () => new ClashApiError(503, "Too many lookups right now. Try again in a moment.", true);
export const tagPath = (tag: string) => encodeURIComponent(tag);

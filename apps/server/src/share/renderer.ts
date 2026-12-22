import path from "node:path";
import { Worker } from "node:worker_threads";
import { repoRoot } from "../config.js";
import { fontFiles } from "./text.js";

interface Job { id: number; svg: string; resolve: (image: Buffer) => void; reject: (error: Error) => void }
export interface RendererOptions { cards?: string; /** Card pictures downloaded since the release, used where `cards` has none. */ cardArt?: string; maxQueue?: number; timeoutMs?: number; /** Images drawn at the same time. */ threads?: number; /** JPEG is far smaller but has no transparency. PNG when not given. */ format?: "png" | "jpeg" }
interface Lane { worker: Worker | null; job: Job | null; timer: NodeJS.Timeout | null }

/** Draws images on worker threads, one at a time on each. A thread starts when it is first needed and is replaced if it dies or hangs. */
export class Renderer {
  private readonly lanes: Lane[]; private readonly queue: Job[] = []; private nextId = 1; private closed = false;
  constructor(private readonly options: RendererOptions = {}) { this.lanes = Array.from({ length: options.threads ?? 2 }, () => ({ worker: null, job: null, timer: null })); }
  /** `first` goes ahead of the queue, even a full one. */
  render(svg: string, first = false): Promise<Buffer> {
    if (this.closed || (!first && this.queue.length >= (this.options.maxQueue ?? 40))) return Promise.reject(new Error("The image queue is full"));
    return new Promise((resolve, reject) => { const job = { id: this.nextId++, svg, resolve, reject }; if (first) this.queue.unshift(job); else this.queue.push(job); this.advance(); });
  }
  private advance() {
    // A thread that is already running has its fonts and pictures loaded.
    for (const lane of [...this.lanes].sort((a, b) => Number(b.worker !== null) - Number(a.worker !== null))) {
      if (this.closed || !this.queue.length) return;
      if (lane.job) continue;
      const job = lane.job = this.queue.shift()!;
      lane.timer = setTimeout(() => this.drop(lane, new Error("Drawing took too long")), this.options.timeoutMs ?? 10_000);
      this.start(lane).postMessage({ id: job.id, svg: job.svg });
    }
  }
  private start(lane: Lane): Worker {
    if (lane.worker) return lane.worker;
    const worker = new Worker(new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 16 }, workerData: { format: this.options.format ?? "png", cards: this.options.cards ?? path.join(repoRoot, "public/assets/royale"), cardArt: this.options.cardArt, fontFiles } });
    worker.unref();
    worker.on("message", ({ id, image, error }: { id: number; image?: Uint8Array; error?: string }) => {
      if (lane.job?.id !== id) return;
      const job = this.finish(lane);
      if (image) job?.resolve(Buffer.from(image.buffer, image.byteOffset, image.byteLength)); else job?.reject(new Error(error ?? "Drawing failed"));
      this.advance();
    });
    worker.on("error", (error) => { if (lane.worker === worker) this.drop(lane, error instanceof Error ? error : new Error("The image worker stopped")); });
    worker.on("exit", () => { if (lane.worker === worker) this.drop(lane, new Error("The image worker stopped")); });
    return lane.worker = worker;
  }
  private finish(lane: Lane): Job | null { if (lane.timer) clearTimeout(lane.timer); lane.timer = null; const job = lane.job; lane.job = null; return job; }
  private drop(lane: Lane, error: Error) {
    const worker = lane.worker; lane.worker = null; void worker?.terminate();
    this.finish(lane)?.reject(error); this.advance();
  }
  close() { this.closed = true; for (const job of this.queue.splice(0)) job.reject(new Error("Closed")); for (const lane of this.lanes) this.drop(lane, new Error("Closed")); }
}

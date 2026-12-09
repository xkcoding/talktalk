// Transcript store with per-message subscriptions. Tokens are buffered and
// flushed once per animation frame, so React renders at most once per frame.
import { useSyncExternalStore } from "react";
import { BOTS, type Msg, makeAssistant, makeTools, rand, streamingDocument, tokenize } from "./data";

type Listener = () => void;

export class Store {
  private msgs: Msg[];
  private index = new Map<string, number>();
  private ids: string[];
  private perId = new Map<string, Set<Listener>>();
  private listListeners = new Set<Listener>();
  private tickListeners = new Set<Listener>();
  private pending = new Map<string, string>();
  private flushScheduled = false;
  private open = new Map<string, boolean>();
  tokensFlushed = 0;
  flushes = 0;

  constructor(initial: Msg[]) {
    this.msgs = initial;
    this.ids = initial.map((m) => m.id);
    initial.forEach((m, i) => this.index.set(m.id, i));
  }

  get = (id: string): Msg => this.msgs[this.index.get(id)!]!;
  getIds = (): string[] => this.ids;
  isOpen = (id: string): boolean => this.open.get(id) ?? false;

  subscribe(id: string, l: Listener): () => void {
    let s = this.perId.get(id);
    if (!s) this.perId.set(id, (s = new Set()));
    s.add(l);
    return () => s!.delete(l);
  }
  subscribeList = (l: Listener) => (this.listListeners.add(l), () => void this.listListeners.delete(l));
  subscribeTick = (l: Listener) => (this.tickListeners.add(l), () => void this.tickListeners.delete(l));

  private notify(id: string) {
    this.perId.get(id)?.forEach((l) => l());
  }

  toggle(id: string) {
    this.open.set(id, !this.isOpen(id));
    this.notify(id);
  }

  append(msg: Msg) {
    this.index.set(msg.id, this.msgs.length);
    this.msgs = [...this.msgs, msg];
    this.ids = [...this.ids, msg.id];
    this.listListeners.forEach((l) => l());
  }

  update(id: string, fn: (m: Msg) => Msg) {
    const i = this.index.get(id)!;
    const next = this.msgs.slice();
    next[i] = fn(next[i]!);
    this.msgs = next;
    this.notify(id);
  }

  pushToken(id: string, tok: string) {
    this.pending.set(id, (this.pending.get(id) ?? "") + tok);
    this.tokensFlushed++;
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      requestAnimationFrame(this.flush);
    }
  }

  private flush = () => {
    this.flushScheduled = false;
    this.flushes++;
    const batch = this.pending;
    this.pending = new Map();
    for (const [id, text] of batch) {
      this.update(id, (m) => (m.kind === "assistant" ? { ...m, md: m.md + text } : m));
    }
    this.tickListeners.forEach((l) => l());
  };
}

export function useMsg(store: Store, id: string): Msg {
  return useSyncExternalStore((l) => store.subscribe(id, l), () => store.get(id));
}
export function useOpen(store: Store, id: string): boolean {
  return useSyncExternalStore((l) => store.subscribe(id, l), () => store.isOpen(id));
}
export function useIds(store: Store): string[] {
  return useSyncExternalStore(store.subscribeList, store.getIds);
}

/** Three concurrent "bot" streams appending tokens at 35 / 45 / 58 tokens per second. */
export class StreamDriver {
  private timers: number[] = [];
  readonly current: string[] = ["", "", ""];
  readonly rates = [35, 45, 58];
  tokens = 0;

  constructor(private store: Store) {}

  start() {
    BOTS.forEach((bot, i) => this.runStream(i, bot));
  }

  stop() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
  }

  private runStream(i: number, bot: string) {
    const msg = makeAssistant(bot, "", true);
    this.store.append(msg);
    this.current[i] = msg.id;
    const toks = tokenize(streamingDocument()).slice(0, 400 + Math.floor(rand() * 500));
    let k = 0;
    const period = 1000 / this.rates[i]!;
    let next = performance.now();
    const step = () => {
      if (k >= toks.length) {
        this.store.update(msg.id, (m) => (m.kind === "assistant" ? { ...m, streaming: false } : m));
        this.store.append(makeTools(bot));
        this.runStream(i, bot);
        return;
      }
      this.store.pushToken(msg.id, toks[k++]!);
      this.tokens++;
      next += period * (0.6 + rand() * 0.8); // jittered arrival like a real token stream
      this.timers[i] = window.setTimeout(step, Math.max(0, next - performance.now()));
    };
    this.timers[i] = window.setTimeout(step, period);
  }
}

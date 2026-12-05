// Typed event bus with a replay ring. SSE clients catch up with Last-Event-ID after a reconnect.
import type { RunEvent } from "../shared/types.ts";

export type SeqEvent = RunEvent & { seq: number };

type Handler = (ev: SeqEvent) => void;
const handlers = new Set<Handler>();
const ring: SeqEvent[] = [];
const RING_SIZE = 2000;
let seq = 0;

export function emit(ev: RunEvent, opts: { ephemeral?: boolean } = {}): void {
  const e: SeqEvent = { ...ev, seq: ++seq } as SeqEvent;
  // high-frequency events (deltas, typing, snapshots) are delivered live but never replayed:
  // a reconnecting client refetches state instead of chasing a stream it missed
  if (!opts.ephemeral) {
    ring.push(e);
    if (ring.length > RING_SIZE) ring.shift();
  }
  for (const h of handlers) {
    try { h(e); } catch (err) { console.error("[bus] handler failed", err); }
  }
}

export function onEvent(h: Handler): () => void {
  handlers.add(h);
  return () => handlers.delete(h);
}

const RESYNC: RunEvent = { type: "resync" };

/** Events with seq > after (oldest first), or a single `resync` marker when the gap is older than the ring. */
export function eventsAfter(after: number): SeqEvent[] {
  if (after >= seq) return [];
  const oldest = ring[0]?.seq ?? seq + 1;
  if (after < oldest - 1) return [{ ...RESYNC, seq: after } as SeqEvent];
  return ring.filter((e) => e.seq > after);
}

export function currentSeq(): number {
  return seq;
}

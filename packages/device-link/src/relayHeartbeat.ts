const MAX_PENDING_PING_TIMESTAMPS = 8;

/** One socket's ordered relay ping/pong samples. */
export class RelayHeartbeatMeasurements {
  lastRelayRttMs: number | null = null;
  private readonly sentAt: number[] = [];
  // The server replies in order. Each evicted timestamp still has a pong on the wire.
  private untrackedPongs = 0;
  private latestEvictedPingAt = 0;
  private readonly recentRttMs: number[] = [];

  get oldestPendingPingAt(): number | undefined {
    // If the bounded FIFO overflowed, the most recently evicted ping is a
    // conservative lower bound on the age of the oldest unanswered ping.
    return this.untrackedPongs > 0 ? this.latestEvictedPingAt : this.sentAt[0];
  }

  get recentRelayRttMs(): readonly number[] {
    return this.recentRttMs;
  }

  sentPing(now: number): void {
    if (this.sentAt.length === MAX_PENDING_PING_TIMESTAMPS) {
      this.latestEvictedPingAt = this.sentAt.shift()!;
      this.untrackedPongs++;
    }
    this.sentAt.push(now);
  }

  /** Withdraw a registration whose ping was never written. An evicted older
   * ping was already on the wire, so its untracked pong stays expected. */
  cancelPing(sentAt: number): void {
    if (this.sentAt[this.sentAt.length - 1] === sentAt) this.sentAt.pop();
  }

  receivedPong(now: number): void {
    if (this.untrackedPongs > 0) {
      this.untrackedPongs--;
      return;
    }
    const oldest = this.sentAt.shift();
    if (oldest === undefined) return;
    const rttMs = Math.max(0, Math.round(now - oldest));
    this.lastRelayRttMs = rttMs;
    this.recentRttMs.push(rttMs);
    if (this.recentRttMs.length > 5) this.recentRttMs.shift();
  }
}

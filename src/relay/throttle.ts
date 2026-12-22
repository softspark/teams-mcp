// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

const MINUTE_MS = 60_000;
/** Beyond this many keys the oldest are forgotten, so that strangers cannot fill the memory. */
const MAX_KEYS = 10_000;

/** Counts events per key and minute. */
export class Throttle {
  private readonly windows = new Map<string, { readonly startedAt: number; count: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number,
  ) {}

  /** Counts one event. False when the key has used up its minute. */
  take(key: string): boolean {
    const now = this.now();
    let window = this.windows.get(key);
    if (!window || now - window.startedAt >= MINUTE_MS) {
      this.windows.delete(key);
      window = { startedAt: now, count: 0 };
      this.windows.set(key, window);
      const oldest = this.windows.keys().next();
      if (this.windows.size > MAX_KEYS && !oldest.done) this.windows.delete(oldest.value);
    }
    window.count += 1;
    return window.count <= this.perMinute;
  }

  isSpent(key: string): boolean {
    const window = this.windows.get(key);
    return window !== undefined && this.now() - window.startedAt < MINUTE_MS && window.count >= this.perMinute;
  }
}

/** An IPv6 network of one customer counts as one address. */
export function throttleKey(address: string): string {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!plain.includes(':')) return plain.slice(0, 64);
  const [front = '', back] = plain.split('::');
  const groups = front.split(':').filter(Boolean);
  const isShortened = back !== undefined;
  while (isShortened && groups.length < 4) groups.push('0');
  return groups.slice(0, 4).join(':').slice(0, 64);
}

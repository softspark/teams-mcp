// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { GraphError, isTeamsMcpError, TeamsMcpError } from '../errors/index.js';
import type { Subscription } from '../graph/subscriptions-api.js';
import type { EncryptionKey } from '../live/certificate.js';
import type { LifecyclePage } from '../live/relay-client.js';
import { notificationUrls } from '../live/relay-client.js';
import type { WatchState } from '../live/watch-state.js';
import type { LiveLink, Session } from './session.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** At most three days are possible. One is enough for a watcher that renews twice an hour, and tidies up sooner. */
const LIFETIME_MS = DAY_MS;
/** Microsoft delivers while the access token lasts, "generally" one hour. */
const AUTHORIZED_MS = 60 * MINUTE_MS;
const RENEW_MS = 30 * MINUTE_MS;
/** Requests to renew that come sooner after the last time wait, so that nobody can make us flood Microsoft. */
const MIN_RENEW_MS = 5 * MINUTE_MS;
const NEW_KEY_MS = 180 * DAY_MS;
const RESOURCE = /chats\/getAllMessages/i;

export interface WatchOptions {
  /** Also removes a subscription that belongs to another relay or computer. */
  readonly replace: boolean;
}

/**
 * Keeps one subscription alive. Each `tick` looks at the lifecycle
 * notifications, creates or renews when needed, and writes down since when
 * messages arrive without a gap. It can be interrupted at any point: the next
 * tick finds out what is there.
 */
export class Watcher {
  constructor(
    private readonly session: Session,
    private readonly live: LiveLink,
    private readonly options: WatchOptions = { replace: false },
  ) {}

  /** Failures are written down for `doctor` and `list_profiles`, and then thrown. */
  async tick(): Promise<WatchState> {
    await this.live.watch.lock(this.session.clock.now());
    try {
      return await this.run();
    } catch (error) {
      const problem = isTeamsMcpError(error) ? `${error.code}: ${error.message}` : 'Unexpected failure.';
      await this.live.watch.save({ ...(await this.live.watch.load()), problem });
      throw error;
    }
  }

  /** Ends the delivery. What already waits at the relay stays there. */
  async stop(): Promise<void> {
    const { subscription } = await this.live.watch.load();
    try {
      if (subscription) await this.delete(subscription.id);
    } finally {
      await this.live.watch.remove();
    }
  }

  private async run(): Promise<WatchState> {
    // First the relay: without it a subscription could not even be created.
    const events = await this.live.relay.readLifecycle();
    const { problem: _problem, ...before } = await this.live.watch.load();
    let state = await this.keepSubscription(before, events);
    if (state.registered_epoch !== events.epoch) {
      const ids = [state.subscription?.id, state.previous_id].filter((id) => id !== undefined);
      await this.live.relay.expectSubscriptions(ids);
      state = { ...state, registered_epoch: events.epoch };
    }
    await this.live.watch.save(state);
    const last = events.items.at(-1);
    if (last && !this.isTooSoon(state, events)) await this.live.relay.acknowledge('lifecycle', { epoch: events.epoch, seq: last.seq });
    return state;
  }

  private async keepSubscription(state: WatchState, events: LifecyclePage): Promise<WatchState> {
    const { subscription } = state;
    const now = this.session.clock.now();
    if (!subscription || Date.parse(subscription.expires_at) <= now) return this.create(state);
    const news = this.newEvents(state, events);
    // Not sent for chat messages today, but it would mean exactly this.
    const checked = news.includes('missed') ? { ...state, covered_since: new Date(now).toISOString() } : state;
    const isDue = now - Date.parse(state.renewed_at ?? '') >= RENEW_MS;
    const isAsked = news.some((event) => event !== 'missed') && !this.isTooSoon(state, events);
    if (!isDue && !isAsked) return checked;
    return this.renew(checked, subscription);
  }

  /** Events for the present subscription that arrived after it was last renewed. */
  private newEvents(state: WatchState, events: LifecyclePage): string[] {
    const sinceRenewal = this.session.clock.now() - Date.parse(state.renewed_at ?? '');
    return events.items
      // Both ages are measured with one clock each, so a wrong clock on one side does no harm.
      .filter((item) => Date.parse(events.now) - Date.parse(item.received_at) < sinceRenewal)
      .filter((item) => item.notification.subscriptionId.toLowerCase() === state.subscription?.id)
      .map((item) => item.notification.lifecycleEvent);
  }

  private isTooSoon(state: WatchState, events: LifecyclePage): boolean {
    const sinceRenewal = this.session.clock.now() - Date.parse(state.renewed_at ?? '');
    return sinceRenewal < MIN_RENEW_MS && this.newEvents(state, events).some((event) => event !== 'missed');
  }

  private async create(state: WatchState): Promise<WatchState> {
    const key = await this.currentKey();
    const { client_state: clientState } = await this.live.secrets.load();
    const urls = notificationUrls(this.live.url, this.live.mailbox);
    const request = {
      userId: this.session.identity.userId,
      notificationUrl: urls.messages,
      lifecycleNotificationUrl: urls.lifecycle,
      clientState,
      encryption: key,
    };
    const post = () => this.live.subscriptions.create({ ...request, expiresAt: this.expiry() });
    const { data, serverTime } = await post().catch(async (error: unknown) => {
      if (error instanceof GraphError && error.status === 409) {
        await this.clearTheWay(urls.messages);
        return post();
      }
      throw error instanceof GraphError && error.status === 400 ? unreachableRelay(error) : error;
    });
    const created = {
      ...this.covered(data, serverTime, key.id),
      covered_since: serverTime.toISOString(),
      ...(state.subscription ? { previous_id: state.subscription.id } : {}),
    };
    // Saved before the relay hears of it: a crash in between must not lose the id.
    await this.live.watch.save(created);
    return created;
  }

  private async renew(state: WatchState, subscription: NonNullable<WatchState['subscription']>): Promise<WatchState> {
    const key = await this.currentKey();
    const isNewKey = key.id !== subscription.certificate_id;
    try {
      const { data, serverTime } = await this.live.subscriptions.renew(subscription.id, this.expiry(), isNewKey ? key : undefined);
      if (isNewKey && data.encryptionCertificateId !== key.id) return await this.recreate(state, subscription.id);
      // After the authorization ended Microsoft may have dropped something.
      const wasInterrupted = serverTime.getTime() > Date.parse(state.authorized_until ?? '');
      return {
        ...state,
        ...this.covered(data, serverTime, key.id),
        ...(wasInterrupted ? { covered_since: serverTime.toISOString() } : {}),
      };
    } catch (error) {
      if (error instanceof GraphError && error.code === 'NOT_FOUND') return this.create(state);
      // Microsoft's pages disagree on whether a certificate can be changed; if not, a new subscription takes it.
      if (isNewKey && error instanceof GraphError && error.status === 400) return this.recreate(state, subscription.id);
      throw error;
    }
  }

  private async recreate(state: WatchState, id: string): Promise<WatchState> {
    await this.delete(id);
    return this.create(state);
  }

  private covered(data: Subscription, serverTime: Date, certificateId: string): WatchState {
    return {
      subscription: { id: data.id, expires_at: data.expirationDateTime, certificate_id: certificateId },
      authorized_until: new Date(serverTime.getTime() + AUTHORIZED_MS).toISOString(),
      renewed_at: new Date(this.session.clock.now()).toISOString(),
    };
  }

  /** Microsoft allows one subscription per resource and application. A lost one of ours may go; others are not ours to remove. */
  private async clearTheWay(ownUrl: string): Promise<void> {
    const present = (await this.live.subscriptions.list()).filter((item) => RESOURCE.test(item.resource));
    const foreign = present.filter((item) => item.notificationUrl !== ownUrl);
    if (foreign.length > 0 && !this.options.replace) {
      throw new TeamsMcpError(
        'SUBSCRIPTION_CONFLICT',
        'Messages of this account already go to another relay or mailbox, perhaps from another computer. ' +
          'Stop that one, or take over with: teams-mcp watch --replace',
      );
    }
    for (const item of present) await this.delete(item.id);
  }

  private async delete(id: string): Promise<void> {
    await this.live.subscriptions.delete(id).catch((error: unknown) => {
      if (!(error instanceof GraphError && error.code === 'NOT_FOUND')) throw error;
    });
  }

  private async currentKey(): Promise<EncryptionKey> {
    const now = this.session.clock.now();
    const [newest] = (await this.live.secrets.load()).keys;
    if (newest && now - Date.parse(newest.created_at) < NEW_KEY_MS) return newest;
    return this.live.secrets.addKey(now);
  }

  private expiry(): string {
    return new Date(this.session.clock.now() + LIFETIME_MS).toISOString();
  }
}

function unreachableRelay(error: GraphError): GraphError {
  return new GraphError(
    'GRAPH_REJECTED',
    'Microsoft refused the subscription. The usual reason: it could not reach the relay at its public https address within 10 seconds, ' +
      'or the relay does not list this mailbox.',
    { status: error.status, details: error.details },
  );
}

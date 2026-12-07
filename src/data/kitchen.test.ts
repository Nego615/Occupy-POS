import { describe, expect, it } from 'vitest';
import { TICKET_TTL_MS, expireStaleTickets, type KitchenTicket } from './kitchen';

const ticket = (id: number, over: Partial<KitchenTicket> = {}): KitchenTicket => ({
  id,
  orderId: 1000 + id,
  tabName: `Table ${id}`,
  sentAt: 0,
  fire: 1,
  kind: 'order',
  lines: [{ itemId: 'x', name: 'Dish', qty: 1, done: false }],
  bumpedAt: null,
  ...over,
});

describe('expireStaleTickets', () => {
  const now = 100 * TICKET_TTL_MS;

  it('bumps an unbumped ticket older than the TTL, at the moment it expired', () => {
    const sentAt = now - TICKET_TTL_MS - 60_000;
    const [out] = expireStaleTickets([ticket(1, { sentAt })], now);
    expect(out.bumpedAt).toBe(sentAt + TICKET_TTL_MS);
  });

  it('leaves a ticket that is not yet a day old', () => {
    const fresh = [ticket(1, { sentAt: now - 60_000 })];
    expect(expireStaleTickets(fresh, now)).toBe(fresh);
  });

  it('leaves an already-bumped ticket alone', () => {
    const bumped = [ticket(1, { sentAt: now - 2 * TICKET_TTL_MS, bumpedAt: now - TICKET_TTL_MS })];
    expect(expireStaleTickets(bumped, now)).toBe(bumped);
  });

  it('returns the same array reference when nothing has expired', () => {
    const tickets = [ticket(1, { sentAt: now }), ticket(2, { sentAt: now - 1000, bumpedAt: now })];
    expect(expireStaleTickets(tickets, now)).toBe(tickets);
  });

  it('is deterministic — the bump time does not depend on "now"', () => {
    const sentAt = now - 3 * TICKET_TTL_MS;
    const early = expireStaleTickets([ticket(1, { sentAt })], now)[0].bumpedAt;
    const later = expireStaleTickets([ticket(1, { sentAt })], now + 9 * TICKET_TTL_MS)[0].bumpedAt;
    expect(early).toBe(later);
  });

  it('clears a stale void too', () => {
    const [out] = expireStaleTickets([ticket(1, { kind: 'void', sentAt: now - 2 * TICKET_TTL_MS })], now);
    expect(out.bumpedAt).not.toBeNull();
  });
});

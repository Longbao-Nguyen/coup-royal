import { describe, expect, it } from 'vitest';
import type { ServerMsg } from '@coup-royal/engine';
import { Hub, type Conn } from '../src/rooms';

function client(hub: Hub) {
  const inbox: ServerMsg[] = [];
  const conn: Conn = { send: (m) => inbox.push(m) };
  const api = {
    inbox, conn,
    send: (m: any) => hub.handle(conn, m),
    last: <T extends ServerMsg['t']>(t: T) => [...inbox].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined,
    get id() { return api.last('hello')!.id; },
    get room() { return api.last('room')!.room; },
    err: () => api.last('error')?.msg,
  };
  return api;
}

function setup(n: number) {
  let now = 1000;
  const hub = new Hub(() => now);
  const host = client(hub);
  host.send({ t: 'create' });
  const code = host.room.code;
  const guests = Array.from({ length: n - 1 }, () => { const c = client(hub); c.send({ t: 'join', code }); return c; });
  return { hub, host, guests, all: [host, ...guests], code, advance: (ms: number) => { now += ms; hub.tick(); } };
}

describe('lobby', () => {
  it('create + join; host is first; unique colors; max 5', () => {
    const { host, guests, all, code } = setup(5);
    expect(host.room.players.map((p) => p.host)).toEqual([true, false, false, false, false]);
    expect(new Set(host.room.players.map((p) => p.color)).size).toBe(5);
    const extra = client((guests[0] as any).hub ?? undefined as any);
    expect(code).toHaveLength(5);
    expect(all.every((c) => c.room.players.length === 5)).toBe(true);
  });
  it('rejects full room, unknown room, duplicate color', () => {
    const { hub, host, guests, code } = setup(5);
    const c = client(hub); c.send({ t: 'join', code }); expect(c.err()).toBe('Room is full');
    c.send({ t: 'join', code: 'ZZZZZ' }); expect(c.err()).toBe('Room not found');
    host.send({ t: 'profile', color: guests[0].room.players[1].color });
    expect(host.err()).toBe('Color already taken');
  });
  it('name is trimmed to 12 chars; cannot edit while ready', () => {
    const { host } = setup(3);
    host.send({ t: 'profile', name: '  Averyveryverylongname ' });
    expect(host.room.players[0].name).toBe('Averyveryver');
    host.send({ t: 'ready', ready: true });
    host.send({ t: 'profile', name: 'x' });
    expect(host.err()).toBe('Cancel ready first');
  });
  it('only host edits settings (clamped) and starts', () => {
    const { host, guests } = setup(3);
    guests[0].send({ t: 'settings', settings: { slowStart: true } });
    expect(guests[0].err()).toMatch(/host/);
    host.send({ t: 'settings', settings: { turnTimerSec: 999, reactionTimerSec: 1, slowStart: true } });
    expect(host.room.settings).toMatchObject({ turnTimerSec: 60, reactionTimerSec: 5, slowStart: true });
    guests[0].send({ t: 'start' });
    expect(guests[0].err()).toMatch(/host/);
  });
  it('start needs ≥3 players and everyone ready', () => {
    const two = setup(2);
    two.all.forEach((c) => c.send({ t: 'ready', ready: true }));
    two.host.send({ t: 'start' });
    expect(two.host.err()).toBe('Need at least 3 players');

    const { host, guests, all } = setup(3);
    host.send({ t: 'ready', ready: true }); guests[0].send({ t: 'ready', ready: true });
    host.send({ t: 'start' });
    expect(host.err()).toBe('Everyone must be ready');
    guests[1].send({ t: 'ready', ready: true });
    host.send({ t: 'start' });
    expect(all.every((c) => c.room.phase === 'playing')).toBe(true);
    expect(all.every((c) => c.last('game'))).toBe(true);
  });
  it('host leaves in lobby → next player becomes host; empty room is deleted', () => {
    const { hub, host, guests, code } = setup(3);
    host.send({ t: 'leave' });
    expect(guests[0].room.players[0].host).toBe(true);
    guests[0].send({ t: 'leave' }); guests[1].send({ t: 'leave' });
    expect(hub.rooms.has(code)).toBe(false);
  });
  it('late joiners are refused once the game started', () => {
    const { hub, host, all, code } = setup(3);
    all.forEach((c) => c.send({ t: 'ready', ready: true })); host.send({ t: 'start' });
    const late = client(hub); late.send({ t: 'join', code });
    expect(late.err()).toBe('Game already in progress');
  });
});

describe('in game', () => {
  function started(n = 3) {
    const s = setup(n);
    s.all.forEach((c) => c.send({ t: 'ready', ready: true })); s.host.send({ t: 'start' });
    return s;
  }
  it('each player only sees own hidden cards', () => {
    const { all } = started(3);
    const v = all[0].last('game')!.view;
    expect(v.players.find((p) => p.id === all[0].id)!.influence.every((i) => i.card)).toBe(true);
    expect(v.players.find((p) => p.id !== all[0].id)!.influence.every((i) => i.card === null)).toBe(true);
  });
  it('commands go through the engine and are validated by seat', () => {
    const { all } = started(3);
    const turn = all[0].last('game')!.view.turnPlayer!;
    const cur = all.find((c) => c.id === turn)!, other = all.find((c) => c.id !== turn)!;
    other.send({ t: 'cmd', cmd: { type: 'action', action: { type: 'income' } } });
    expect(other.err()).toBe('not your turn');
    cur.send({ t: 'cmd', cmd: { type: 'action', action: { type: 'income' } } });
    expect(cur.err()).toBeUndefined();
    expect(all[0].last('game')!.view.floorCoins).toHaveLength(1);
  });
  it('disconnect keeps the seat, rejoin with token restores the game; AFK timers keep running', () => {
    const { hub, all, code, advance } = started(3);
    const gone = all[1], token = gone.last('hello')!.token, id = gone.id;
    hub.disconnect(gone.conn);
    expect(all[0].room.players.find((p) => p.id === id)!.connected).toBe(false);
    advance(16_000);                                    // turn timer fires an auto action
    const back = client(hub); back.send({ t: 'rejoin', code, token });
    expect(back.id).toBe(id);
    expect(back.last('game')).toBeTruthy();
  });
  it('after game over the room returns to the lobby after 5s with ready reset', () => {
    const { hub, all, code, advance } = started(3);
    const room = hub.rooms.get(code)!;
    const g = room.game!;
    const [a, b, c] = g.players;
    c.alive = false; c.influence.forEach((i) => (i.revealed = true)); b.influence[0].revealed = true;
    // finish the game: make the current player Coup B
    g.turn = g.players.indexOf(a) - 1 < 0 ? g.players.length - 1 : g.players.indexOf(a) - 1;
    (g as any).phase = { kind: 'action', player: a.id, deadline: 1e12 };
    a.coins = 7;
    const owner = all.find((x) => x.id === a.id)!;
    owner.send({ t: 'cmd', cmd: { type: 'action', action: { type: 'coup', target: b.id } } });
    expect(owner.err()).toBeUndefined();
    expect(room.game!.phase.kind).toBe('gameover');
    advance(5_100);
    expect(room.phase).toBe('lobby');
    expect(owner.room.players.every((p) => !p.ready)).toBe(true);
  });
  it('dead players can move (spectate) but cannot chat or emote', () => {
    const { hub, all, code } = started(3);
    const room = hub.rooms.get(code)!;
    const dead = all[2];
    room.game!.players[2].alive = false;
    dead.send({ t: 'chat', text: 'hi' }); dead.send({ t: 'emote', kind: 1 }); dead.send({ t: 'pos', x: 10, y: 10 });
    expect(all[0].inbox.some((m) => m.t === 'chat' || m.t === 'emote')).toBe(false);
    expect(all[0].inbox.some((m) => m.t === 'pos')).toBe(true);
    all[1].send({ t: 'chat', text: 'a'.repeat(40) });
    expect((all[0].last('chat') as any).text).toHaveLength(16);
  });
  it('Ambassador reaction timeout broadcasts exchange phase to all players', () => {
    const { all, advance } = started(3);
    const turn = all[0].last('game')!.view.turnPlayer!;
    const cur = all.find((c) => c.id === turn)!;
    cur.send({ t: 'cmd', cmd: { type: 'action', action: { type: 'exchange' } } });
    expect(cur.last('game')!.view.phase.kind).toBe('react');
    advance(11_000);
    expect(all.every((c) => c.last('game')!.view.phase.kind === 'exchange')).toBe(true);
  });
});

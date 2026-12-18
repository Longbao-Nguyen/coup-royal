import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { legalCommands, type ServerMsg } from '@coup-royal/engine';
import { getNeuralPolicy } from '../src/bot/neural';
import { Hub, type Conn } from '../src/rooms';

const HERE = dirname(fileURLToPath(import.meta.url));

function makeClient(hub: Hub) {
  const inbox: ServerMsg[] = [];
  const conn: Conn = { send: (m) => inbox.push(m) };
  const api = {
    inbox,
    conn,
    send: (m: any) => hub.handle(conn, m),
    last: <T extends ServerMsg['t']>(t: T) =>
      [...inbox].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined,
    get id() { return api.last('hello')!.id; },
    get room() { return api.last('room')!.room; },
    err: () => api.last('error')?.msg,
  };
  return api;
}

describe('neural policy parity with PyTorch', () => {
  it('matches golden PyTorch logits within 1e-4 for IQL, IQL-PPO, and H-KL-PPO', () => {
    const golden: Array<{
      model: string;
      obs: number[];
      history: number[];
      mask: number[];
      logits: number[];
    }> = JSON.parse(readFileSync(resolve(HERE, 'golden_logits.json'), 'utf8'));
    expect(golden).toHaveLength(3);

    for (const g of golden) {
      const kind = g.model.includes('h_kl_ppo') ? 'h-kl-ppo' : g.model.includes('iql_ppo') ? 'iql-ppo' : 'iql';
      const policy = getNeuralPolicy(kind);
      const out = policy.forwardLogits(
        Float32Array.from(g.obs),
        Float32Array.from(g.history),
        Uint8Array.from(g.mask),
      );
      expect(out.length).toBe(g.logits.length);
      let maxDiff = 0;
      for (let i = 0; i < out.length; i++) {
        if (g.mask[i] === 0) {
          expect(out[i]).toBeLessThan(-1e8);
        } else {
          maxDiff = Math.max(maxDiff, Math.abs(out[i] - g.logits[i]));
        }
      }
      expect(maxDiff).toBeLessThan(1e-4);
    }
  });
});

describe('lobby bot management', () => {
  it('host can add/remove bots with unique colors, auto-ready, and hidden styles', () => {
    let now = 1000;
    const hub = new Hub(() => now);
    const host = makeClient(hub);
    host.send({ t: 'create' });
    const guest = makeClient(hub);
    guest.send({ t: 'join', code: host.room.code });

    // Non-host cannot add bot
    guest.send({ t: 'addBot' });
    expect(guest.err()).toMatch(/host/);

    // Host adds 3 bots -> 5 players total
    host.send({ t: 'addBot' });
    host.send({ t: 'addBot' });
    host.send({ t: 'addBot' });
    expect(host.room.players).toHaveLength(5);

    const bots = host.room.players.filter((p) => p.bot);
    expect(bots).toHaveLength(3);
    expect(bots.every((b) => b.ready && b.connected)).toBe(true);
    expect(new Set(host.room.players.map((p) => p.color)).size).toBe(5);
    // Names never leak agent style
    for (const b of bots) {
      expect(b.name).toMatch(/^Bot \d+$/);
      expect(JSON.stringify(b)).not.toMatch(/iql|ppo|optimal/i);
    }

    // 6th player rejected
    host.send({ t: 'addBot' });
    expect(host.err()).toBe('Room is full');

    // Host can remove a bot
    host.send({ t: 'removeBot', id: bots[0].id });
    expect(host.room.players).toHaveLength(4);
  });

  it('deletes room when last human leaves even if bots remain', () => {
    const hub = new Hub(() => 1000);
    const host = makeClient(hub);
    host.send({ t: 'create' });
    const code = host.room.code;
    host.send({ t: 'addBot' });
    host.send({ t: 'addBot' });
    host.send({ t: 'leave' });
    expect(hub.rooms.has(code)).toBe(false);
  });
});

describe('bot gameplay integration', () => {
  for (const numBots of [2, 3, 4]) {
    it(`plays a full ${1 + numBots}-player game (1 human + ${numBots} bots) to completion with emotes and no chat`, () => {
      let now = 1000;
      const hub = new Hub(() => now);
      const host = makeClient(hub);
      host.send({ t: 'create' });
      for (let i = 0; i < numBots; i++) host.send({ t: 'addBot' });
      host.send({ t: 'ready', ready: true });
      host.send({ t: 'start' });
      expect(host.room.phase).toBe('playing');

      const room = hub.rooms.get(host.room.code)!;
      let sawGameOver = false;
      let returnedToLobby = false;

      // Simulate up to 2400s of game time in 200ms ticks (bots think 5-15s per main turn)
      for (let step = 0; step < 12000; step++) {
        now += 200;
        hub.tick();

        if (room.phase === 'lobby') {
          returnedToLobby = true;
          break;
        }
        const g = room.game;
        if (!g) break;
        if (g.phase.kind === 'gameover') {
          sawGameOver = true;
          continue;
        }

        // If human has a legal non-collect command, play the first one
        const cmds = legalCommands(g, host.id).filter((c) => c.type !== 'collect');
        if (cmds.length > 0 && step % 5 === 0) {
          const { player: _p, ...rest } = cmds[0] as any;
          host.send({ t: 'cmd', cmd: rest });
          expect(host.err()).toBeUndefined();
        }
      }

      expect(sawGameOver).toBe(true);
      expect(returnedToLobby).toBe(true);
      // Bots never send chat messages
      const botChats = host.inbox.filter((m) => m.t === 'chat');
      expect(botChats).toHaveLength(0);
      // Bots stay in room and stay ready after returning to lobby
      const botsAfter = host.room.players.filter((p) => p.bot);
      expect(botsAfter).toHaveLength(numBots);
      expect(botsAfter.every((b) => b.ready)).toBe(true);
    });
  }

  it('botReplace takes over disconnected human player', () => {
    let now = 1000;
    const hub = new Hub(() => now);
    const host = makeClient(hub);
    host.send({ t: 'create' });
    const guest = makeClient(hub);
    guest.send({ t: 'join', code: host.room.code });
    host.send({ t: 'addBot' });
    host.send({ t: 'settings', settings: { botReplace: true } });
    host.send({ t: 'ready', ready: true });
    guest.send({ t: 'ready', ready: true });
    host.send({ t: 'start' });

    const room = hub.rooms.get(host.room.code)!;
    hub.disconnect(guest.conn);

    // Advance enough ticks that guest's seat gets acted on by bot without AFK timeout
    let guestActed = false;
    for (let step = 0; step < 1200; step++) {
      now += 200;
      hub.tick();
      const g = room.game;
      if (!g || g.phase.kind === 'gameover') break;
      const cmds = legalCommands(g, host.id).filter((c) => c.type !== 'collect');
      if (cmds.length > 0 && step % 4 === 0) {
        const { player: _p, ...rest } = cmds[0] as any;
        host.send({ t: 'cmd', cmd: rest });
      }
      if (host.inbox.some((m) => m.t === 'game' && m.events.some((e) => e.type === 'declare' && e.action.actor === guest.id))) {
        guestActed = true;
        break;
      }
    }
    expect(guestActed).toBe(true);
  });
});

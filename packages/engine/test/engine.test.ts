import { describe, expect, it } from 'vitest';
import {
  applyCommand, createGame, legalCommands, tick, viewFor,
  type Command, type CoupCard, type GameEvent, type GameState, type RoyalCard, type Settings,
} from '../src/index';

const IDS = ['A', 'B', 'C', 'D', 'E'];
const mk = (n = 3, st: Partial<Settings> = {}, seed = 7): GameState =>
  createGame(IDS.slice(0, n).map((id) => ({ id, name: id })), st, seed, 0).state;
const pl = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const hand = (s: GameState, id: string, a: CoupCard, b: CoupCard) => {
  pl(s, id).influence[0].card = a; pl(s, id).influence[1].card = b;
};
const hidden = (s: GameState, id: string) => pl(s, id).influence.filter((i) => !i.revealed).length;

let lastEv: GameEvent[] = [];
function send(s: GameState, cmd: Command, now = 0): GameState {
  const r = applyCommand(s, cmd, now);
  if (r.error) throw new Error(`${cmd.type} rejected: ${r.error}`);
  lastEv = r.events;
  return r.state;
}
const act = (s: GameState, player: string, action: any, now = 0) => send(s, { type: 'action', player, action }, now);
const pass = (s: GameState, player: string) => send(s, { type: 'pass', player });
const rejected = (s: GameState, cmd: Command) => !!applyCommand(s, cmd, 0).error;

describe('setup', () => {
  it('deals 2 cards + 2 coins; slow start gives 0', () => {
    const s = mk(4);
    expect(s.courtDeck.length).toBe(13 - 8);
    expect(s.royalDeck.length).toBe(5);
    s.players.forEach((p) => { expect(p.coins).toBe(2); expect(p.influence.length).toBe(2); });
    expect(mk(3, { slowStart: true }).players.every((p) => p.coins === 0)).toBe(true);
    expect(s.phase.kind).toBe('action');
  });
});

describe('deck composition', () => {
  it('3 players: 2 copies (4 spare) · 5 players: 3 copies (5 spare) · 4 players: 2 copies + 3 random characters get a 3rd (5 spare)', () => {
    const s3 = mk(3), s5 = mk(5), s4 = mk(4);
    expect(Object.values(s3.copies)).toEqual([2, 2, 2, 2, 2]); expect(s3.courtDeck.length).toBe(4);
    expect(Object.values(s5.copies)).toEqual([3, 3, 3, 3, 3]); expect(s5.courtDeck.length).toBe(5);
    expect(Object.values(s4.copies).filter((n) => n === 3)).toHaveLength(3);
    expect(Object.values(s4.copies).filter((n) => n === 2)).toHaveLength(2);
    expect(s4.courtDeck.length).toBe(5);
  });
  it('the 3-copy characters vary between games', () => {
    const sets = new Set(Array.from({ length: 12 }, (_, i) => JSON.stringify(mk(4, {}, i + 1).copies)));
    expect(sets.size).toBeGreaterThan(1);
  });
});

describe('economy & coins on the floor', () => {
  it('income drops a coin; balance only changes on pickup; coins auto-collect after 10s', () => {
    let s = act(mk(), 'A', { type: 'income' });
    expect(pl(s, 'A').coins).toBe(2);
    expect(s.floorCoins).toHaveLength(1);
    s = tick(s, 9_000).state;
    expect(pl(s, 'A').coins).toBe(2);
    s = tick(s, 10_000).state;
    expect(pl(s, 'A').coins).toBe(3);
  });
  it('manual pickup only by the owner', () => {
    let s = act(mk(), 'A', { type: 'income' });
    const id = s.floorCoins[0].id;
    expect(rejected(s, { type: 'collect', player: 'B', coinId: id })).toBe(true);
    s = send(s, { type: 'collect', player: 'A', coinId: id });
    expect(pl(s, 'A').coins).toBe(3);
  });
  it('coins left on the floor are collected when the owner’s turn comes round', () => {
    let s = act(mk(), 'A', { type: 'income' });
    s = act(s, 'B', { type: 'income' });
    s = act(s, 'C', { type: 'income' });
    expect(pl(s, 'A').coins).toBe(3);
  });
  it('cap 7: money actions forbidden at 7; surplus is returned', () => {
    let s = mk(); pl(s, 'A').coins = 7;
    expect(rejected(s, { type: 'income' } as any)).toBe(true);
    for (const type of ['income', 'foreignAid', 'tax']) expect(rejected(s, { type: 'action', player: 'A', action: { type: type as any } })).toBe(true);
    s = mk(); pl(s, 'A').coins = 5;
    hand(s, 'A', 'Duke', 'Duke');
    s = act(s, 'A', { type: 'tax' });
    s = pass(pass(s, 'B'), 'C');
    expect(s.floorCoins).toHaveLength(2);
    expect(s.floorCoins.reduce((a, c) => a + c.amount, 0)).toBe(2);
  });
  it('7 coins: Coup is optional (other actions allowed)', () => {
    const s = mk(); pl(s, 'A').coins = 7;
    const types = legalCommands(s, 'A').filter((c) => c.type === 'action').map((c: any) => c.action.type);
    expect(types).toContain('coup'); expect(types).toContain('exchange'); expect(types).toContain('assassinate');
    expect(types).not.toContain('income');
  });
});

describe('challenge', () => {
  it('truthful Duke: challenger loses a card, actor swaps the proven card, tax proceeds', () => {
    let s = mk(); hand(s, 'A', 'Duke', 'Captain');
    const deck = s.courtDeck.length;
    s = act(s, 'A', { type: 'tax' });
    s = send(s, { type: 'challenge', player: 'B' });
    expect(s.phase).toMatchObject({ kind: 'lose', player: 'B' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    expect(hidden(s, 'B')).toBe(1);
    expect(s.courtDeck.length).toBe(deck);
    expect(s.floorCoins).toHaveLength(3);
    expect(s.floorCoins.every((c) => c.owner === 'A' && c.amount === 1)).toBe(true);
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
  });
  it('bluffing Duke: actor loses a card, no coins', () => {
    let s = mk(); hand(s, 'A', 'Captain', 'Captain');
    s = act(s, 'A', { type: 'tax' });
    s = send(s, { type: 'challenge', player: 'C' });
    expect(s.phase).toMatchObject({ kind: 'lose', player: 'A' });
    s = send(s, { type: 'lose', player: 'A', index: 1 });
    expect(s.floorCoins).toHaveLength(0);
    expect(hidden(s, 'A')).toBe(1);
  });
  it('first click wins: second challenger is rejected', () => {
    let s = mk(4); hand(s, 'A', 'Captain', 'Captain');
    s = act(s, 'A', { type: 'tax' });
    s = send(s, { type: 'challenge', player: 'B' });
    expect(rejected(s, { type: 'challenge', player: 'C' })).toBe(true);
  });
  it('targeted action: only the target may challenge', () => {
    let s = mk(4); hand(s, 'A', 'Captain', 'Captain');
    s = act(s, 'A', { type: 'steal', target: 'B' });
    expect(rejected(s, { type: 'challenge', player: 'C' })).toBe(true);
    expect(legalCommands(s, 'B').some((c) => c.type === 'challenge')).toBe(true);
  });
  it('bluffed Assassin: coins are NOT refunded when caught', () => {
    let s = mk(); pl(s, 'A').coins = 3; hand(s, 'A', 'Duke', 'Duke');
    s = act(s, 'A', { type: 'assassinate', target: 'B' });
    expect(pl(s, 'A').coins).toBe(0);
    s = send(s, { type: 'challenge', player: 'B' });
    s = send(s, { type: 'lose', player: 'A', index: 0 });
    expect(pl(s, 'A').coins).toBe(0);
    expect(hidden(s, 'B')).toBe(2);
  });
  it('failed challenge vs true Assassin kills a challenger with 2 cards immediately (no block allowed after challenge)', () => {
    let s = mk(); pl(s, 'A').coins = 3; hand(s, 'A', 'Assassin', 'Duke');
    s = act(s, 'A', { type: 'assassinate', target: 'B' });
    s = send(s, { type: 'challenge', player: 'B' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    expect(pl(s, 'B').alive).toBe(false);
  });
  it('fake Contessa block vs Assassin caught kills the blocker with 2 cards immediately', () => {
    let s = mk(); pl(s, 'A').coins = 3; hand(s, 'A', 'Assassin', 'Duke'); hand(s, 'B', 'Duke', 'Captain');
    s = act(s, 'A', { type: 'assassinate', target: 'B' });
    s = send(s, { type: 'block', player: 'B', as: 'Contessa' });
    s = send(s, { type: 'challenge', player: 'A' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    expect(pl(s, 'B').alive).toBe(false);
  });
  it('single reaction choice: failed challenge vs Steal resolves steal immediately with direct coin transfer', () => {
    let s = mk(); hand(s, 'A', 'Captain', 'Duke'); pl(s, 'B').coins = 4;
    s = act(s, 'A', { type: 'steal', target: 'B' });
    s = send(s, { type: 'challenge', player: 'B' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    expect(pl(s, 'B').coins).toBe(2);
    expect(pl(s, 'A').coins).toBe(4);
    expect(s.floorCoins).toHaveLength(0);
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
  });
});

describe('block', () => {
  it('Foreign Aid blocked by Duke, unchallenged: no coins', () => {
    let s = mk();
    s = act(s, 'A', { type: 'foreignAid' });
    s = send(s, { type: 'block', player: 'B', as: 'Duke' });
    s = pass(s, 'A');
    expect(s.floorCoins).toHaveLength(0);
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
  });
  it('Foreign Aid: false Duke block caught → blocker loses card and aid goes through', () => {
    let s = mk(); hand(s, 'B', 'Captain', 'Captain');
    s = act(s, 'A', { type: 'foreignAid' });
    s = send(s, { type: 'block', player: 'B', as: 'Duke' });
    s = send(s, { type: 'challenge', player: 'A' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    expect(s.floorCoins).toHaveLength(2);
    expect(s.floorCoins.every((c) => c.owner === 'A' && c.amount === 1)).toBe(true);
  });
  it('true block challenged by actor: actor loses a card, action cancelled', () => {
    let s = mk(); hand(s, 'B', 'Duke', 'Captain');
    s = act(s, 'A', { type: 'foreignAid' });
    s = send(s, { type: 'block', player: 'B', as: 'Duke' });
    s = send(s, { type: 'challenge', player: 'A' });
    s = send(s, { type: 'lose', player: 'A', index: 0 });
    expect(s.floorCoins).toHaveLength(0);
    expect(hidden(s, 'A')).toBe(1);
  });
  it('Contessa blocks assassination: cost is lost (single reaction window)', () => {
    let s = mk(); pl(s, 'A').coins = 3; hand(s, 'A', 'Assassin', 'Duke');
    s = act(s, 'A', { type: 'assassinate', target: 'B' });
    s = send(s, { type: 'block', player: 'B', as: 'Contessa' });
    s = pass(s, 'A');
    expect(pl(s, 'A').coins).toBe(0);
    expect(hidden(s, 'B')).toBe(2);
  });
  it('steal: Ambassador / Captain blocks only; limited by the target’s coins and room', () => {
    let s = mk(); hand(s, 'A', 'Captain', 'Duke');
    expect(rejected(s, { type: 'action', player: 'A', action: { type: 'steal', target: 'B' } } as any) ).toBe(false);
    pl(s, 'B').coins = 1;
    expect(rejected(s, { type: 'action', player: 'A', action: { type: 'steal', target: 'B' } })).toBe(true);
    s = mk(); hand(s, 'A', 'Captain', 'Duke'); pl(s, 'A').coins = 6; pl(s, 'B').coins = 5;
    s = act(s, 'A', { type: 'steal', target: 'B' });
    expect(rejected(s, { type: 'block', player: 'B', as: 'Duke' })).toBe(true);
    s = pass(s, 'B');
    expect(pl(s, 'B').coins).toBe(4);              // only 1 coin fits
    expect(pl(s, 'A').coins).toBe(7);              // transferred directly
    expect(s.floorCoins).toHaveLength(0);
  });
});

describe('influence, elimination and end of game', () => {
  it('Coup: target chooses a card; 1 card left reveals automatically; royal cards are trashed face-down', () => {
    let s = mk(); pl(s, 'A').coins = 7; pl(s, 'B').royal = ['Guard', 'King'];
    s = act(s, 'A', { type: 'coup', target: 'B' });
    expect(s.phase).toMatchObject({ kind: 'lose', player: 'B' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    s = act(s, 'B', { type: 'income' });
    s = act(s, 'C', { type: 'income' });
    s.players[0].coins = 7;
    s = act(s, 'A', { type: 'coup', target: 'B' });
    expect(pl(s, 'B').alive).toBe(false);
    expect(s.trash).toBe(2);
    expect(pl(s, 'B').royal).toHaveLength(0);
    expect(lastEv.some((e) => e.type === 'trash')).toBe(true);
  });
  it('game over → return to lobby after 5s', () => {
    let s = mk(); pl(s, 'A').coins = 7;
    pl(s, 'C').alive = false; pl(s, 'C').influence.forEach((i) => (i.revealed = true));
    pl(s, 'B').influence[0].revealed = true;
    s = act(s, 'A', { type: 'coup', target: 'B' }, 100);
    expect(s.phase).toMatchObject({ kind: 'gameover', winner: 'A' });
    expect(tick(s, 3_000).events).toHaveLength(0);
    const r = tick(s, 5_100);
    expect(r.events.some((e) => e.type === 'returnToLobby')).toBe(true);
  });
  it('dead players can no longer act', () => {
    const s = mk(); pl(s, 'B').alive = false;
    expect(legalCommands(s, 'B')).toHaveLength(0);
  });
});

describe('Handmaid', () => {
  it('targeting a Handmaid pays the cost, fizzles, passes the turn; shield ends at owner’s next turn', () => {
    let s = mk(); pl(s, 'A').coins = 3; pl(s, 'B').handmaid = true;
    s = act(s, 'A', { type: 'assassinate', target: 'B' });
    expect(pl(s, 'A').coins).toBe(0);
    expect(hidden(s, 'B')).toBe(2);
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
    expect(pl(s, 'B').handmaid).toBe(false);
  });
  it('Handmaid holder CAN still challenge/pass untargeted actions and lose a life if wrong', () => {
    let s = mk(); hand(s, 'A', 'Duke', 'Captain'); pl(s, 'B').handmaid = true;
    s = act(s, 'A', { type: 'tax' });
    expect(rejected(s, { type: 'challenge', player: 'B' })).toBe(false);
    s = send(s, { type: 'challenge', player: 'B' });
    expect(s.phase).toMatchObject({ kind: 'lose', player: 'B' });
    s = send(s, { type: 'lose', player: 'B', index: 0 });
    expect(hidden(s, 'B')).toBe(1);
    expect(lastEv.some((e) => e.type === 'lifeLost' && e.killer === 'A' && e.victim === 'B')).toBe(true);
  });
  it('using the card shields until the next own turn', () => {
    let s = mk(); pl(s, 'A').royal = ['Handmaid'];
    s = act(s, 'A', { type: 'useRoyal', royal: 'Handmaid' });
    expect(pl(s, 'A').handmaid).toBe(true);
    expect(pl(s, 'A').royalUsed).toEqual(['Handmaid']);
    s = act(s, 'B', { type: 'income' }); s = act(s, 'C', { type: 'income' });
    expect(pl(s, 'A').handmaid).toBe(false);
  });
});

describe('Royal cards', () => {
  it('buying costs 3 coins and the turn; any card of the spread can be picked', () => {
    let s = mk(); pl(s, 'A').coins = 3;
    const expected = s.royalDeck[2];
    s = act(s, 'A', { type: 'buyRoyal', pick: 2 });
    expect(pl(s, 'A').royal).toEqual([expected]);
    expect(s.royalDeck).toHaveLength(4);
    expect(pl(s, 'A').coins).toBe(0);
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
  });
  it('cannot buy when the deck is empty', () => {
    const s = mk(); pl(s, 'A').coins = 3; s.royalDeck = [];
    expect(rejected(s, { type: 'action', player: 'A', action: { type: 'buyRoyal' } })).toBe(true);
  });
  it('Guard: right guess removes exactly that card; wrong guess does nothing; cannot be challenged', () => {
    let s = mk(); pl(s, 'A').royal = ['Guard', 'Guard' as RoyalCard]; hand(s, 'B', 'Duke', 'Contessa');
    s = act(s, 'A', { type: 'useRoyal', royal: 'Guard', target: 'B', guess: 'Contessa' });
    expect(pl(s, 'B').influence[1].revealed).toBe(true);
    expect(pl(s, 'B').influence[0].revealed).toBe(false);
    expect(s.phase.kind).toBe('action');
    s = mk(); pl(s, 'A').royal = ['Guard']; hand(s, 'B', 'Duke', 'Contessa');
    s = act(s, 'A', { type: 'useRoyal', royal: 'Guard', target: 'B', guess: 'Captain' });
    expect(hidden(s, 'B')).toBe(2);
  });
  it('Priest: popup private to the Priest user', () => {
    let s = mk(); pl(s, 'A').royal = ['Priest']; hand(s, 'B', 'Duke', 'Contessa');
    s = act(s, 'A', { type: 'useRoyal', royal: 'Priest', target: 'B' });
    expect((viewFor(s, 'A').phase as any).seen).toEqual(['Duke', 'Contessa']);
    expect((viewFor(s, 'C').phase as any).seen).toEqual([null, null]);
    s = send(s, { type: 'closePriest', player: 'A' });
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
  });
  it('Prince: trashes one hidden card and draws a replacement (self allowed)', () => {
    let s = mk(); pl(s, 'A').royal = ['Prince'];
    const deck = s.courtDeck.length;
    s = act(s, 'A', { type: 'useRoyal', royal: 'Prince', target: 'A' });
    expect(hidden(s, 'A')).toBe(2);
    expect(s.courtDeck.length).toBe(deck - 1);
    expect(s.trash).toBe(1);
  });
  it('King swaps all hidden cards; with unequal lives swaps one', () => {
    let s = mk(); pl(s, 'A').royal = ['King'];
    hand(s, 'A', 'Duke', 'Duke'); hand(s, 'B', 'Captain', 'Contessa');
    s = act(s, 'A', { type: 'useRoyal', royal: 'King', target: 'B' });
    expect(pl(s, 'A').influence.map((i) => i.card)).toEqual(['Captain', 'Contessa']);
    expect(pl(s, 'B').influence.map((i) => i.card)).toEqual(['Duke', 'Duke']);
    s = mk(); pl(s, 'A').royal = ['King'];
    hand(s, 'A', 'Duke', 'Duke'); hand(s, 'B', 'Captain', 'Contessa'); pl(s, 'B').influence[0].revealed = true;
    s = act(s, 'A', { type: 'useRoyal', royal: 'King', target: 'B' });
    expect(pl(s, 'B').influence[1].card).toBe('Duke');
    expect(s.players[0].influence.filter((i) => i.card === 'Contessa')).toHaveLength(1);
  });
  it('only held cards are legal', () => {
    const s = mk(); pl(s, 'A').royal = ['Handmaid'];
    const royals = legalCommands(s, 'A').filter((c: any) => c.type === 'action' && c.action.type === 'useRoyal');
    expect(royals.every((c: any) => c.action.royal === 'Handmaid')).toBe(true);
    expect(royals).toHaveLength(1);
  });
});

describe('Exchange', () => {
  it('draw 2, keep as many as lives, return the rest', () => {
    let s = mk(); hand(s, 'A', 'Ambassador', 'Duke');
    const deck = s.courtDeck.length;
    s = act(s, 'A', { type: 'exchange' });
    s = pass(pass(s, 'B'), 'C');
    expect(s.phase).toMatchObject({ kind: 'exchange', keepCount: 2 });
    const off = (s.phase as any).offered[0];
    expect(rejected(s, { type: 'exchange', player: 'A', keep: [0] })).toBe(true);
    s = send(s, { type: 'exchange', player: 'A', keep: [0, 2] });
    expect(pl(s, 'A').influence[0].card).toBe('Ambassador');
    expect(pl(s, 'A').influence[1].card).toBe(off);
    expect(s.courtDeck.length).toBe(deck);
  });
});

describe('timers & AFK', () => {
  it('turn timeout → Income; at 7 coins → Coup', () => {
    let s = tick(mk(), 15_001).state;
    expect(s.floorCoins[0]).toMatchObject({ owner: 'A', amount: 1 });
    s = mk(); pl(s, 'A').coins = 7;
    s = tick(s, 15_001).state;
    expect(pl(s, 'A').coins).toBe(0);
    expect(s.phase.kind).toBe('lose');
  });
  it('reaction window timeout lets the action through', () => {
    let s = act(mk(), 'A', { type: 'tax' });
    s = tick(s, 10_001).state;
    expect(s.floorCoins).toHaveLength(3);
  });
  it('pass voting off: all passing does not end the window early', () => {
    let s = act(mk(3, { passVoting: false }), 'A', { type: 'tax' });
    s = pass(pass(s, 'B'), 'C');
    expect(s.phase.kind).toBe('react');
    s = tick(s, 10_001).state;
    expect(s.floorCoins).toHaveLength(3);
  });
  it('lose-influence timeout reveals a random card', () => {
    let s = mk(); pl(s, 'A').coins = 7;
    s = act(s, 'A', { type: 'coup', target: 'B' });
    s = tick(s, 15_001).state;
    expect(hidden(s, 'B')).toBe(1);
  });
  it('more than 3 consecutive AFK timeouts → eliminated', () => {
    let s = mk(); pl(s, 'A').afkStreak = 3;
    s = tick(s, 15_001).state;
    expect(pl(s, 'A').alive).toBe(false);
    expect(s.phase).toMatchObject({ kind: 'action', player: 'B' });
  });
});

describe('fuzz: random legal play never breaks invariants', () => {
  it('300 games', () => {
    for (let seed = 1; seed <= 300; seed++) {
      let s = mk(3 + (seed % 3), { passVoting: seed % 2 === 0 }, seed);
      let now = 0, r = seed * 9973;
      const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      let steps = 0;
      while (s.phase.kind !== 'gameover' && steps++ < 4000) {
        const all = s.players.flatMap((p) => legalCommands(s, p.id)).filter((c) => c.type !== 'collect');
        if (all.length && rnd() < 0.9) {
          const res = applyCommand(s, all[Math.floor(rnd() * all.length)], now);
          expect(res.error).toBeUndefined();
          s = res.state;
        } else { now += 4_000; s = tick(s, now).state; }
        // invariants
        const per: Record<string, number> = {};
        const count = (c: string) => (per[c] = (per[c] ?? 0) + 1);
        s.courtDeck.forEach(count);
        s.players.forEach((p) => p.influence.forEach((i) => count(i.card)));
        if (s.phase.kind === 'exchange') s.phase.offered.forEach(count);
        Object.entries(per).forEach(([c, n]) => expect(n).toBeLessThanOrEqual((s.copies as any)[c]));
        s.players.forEach((p) => {
          expect(p.coins).toBeGreaterThanOrEqual(0);
          expect(p.coins + s.floorCoins.filter((c) => c.owner === p.id).reduce((a, c) => a + c.amount, 0)).toBeLessThanOrEqual(7);
          if (p.alive) expect(p.influence.some((i) => !i.revealed)).toBe(true);
          else expect(p.royal).toHaveLength(0);
        });
        expect(s.royalDeck.length + s.players.reduce((a, p) => a + p.royal.length + p.royalUsed.length, 0) + 0)
          .toBeLessThanOrEqual(5);
      }
      expect(s.phase.kind).toBe('gameover');
    }
  });
});


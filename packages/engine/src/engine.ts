import {
  ASSASSINATE_COST, COIN_CAP, COIN_PICKUP_MS, COUP_CARDS, COUP_COST, DEFAULT_SETTINGS,
  GAME_OVER_RETURN_MS, MAX_AFK_TURNS, ROYAL_CARDS, ROYAL_COST,
  type ActionDecl, type Command, type CoupCard, type Ctx, type GameEvent, type GameState,
  type Player, type Result, type RoyalCard, type Settings,
} from './types';
import { randInt, shuffle } from './rng';

/* ------------------------------------------------------------------ helpers */

interface H { s: GameState; ev: GameEvent[]; now: number }

const P = (s: GameState, id: string): Player => {
  const p = s.players.find((x) => x.id === id);
  if (!p) throw new Error('unknown player ' + id);
  return p;
};
const hiddenIdx = (p: Player) => p.influence.map((c, i) => (c.revealed ? -1 : i)).filter((i) => i >= 0);
const alive = (s: GameState) => s.players.filter((p) => p.alive);
const turnMs = (s: GameState) => s.settings.turnTimerSec * 1000;
const reactMs = (s: GameState) => s.settings.reactionTimerSec * 1000;
const pending = (s: GameState, id: string) =>
  s.floorCoins.filter((c) => c.owner === id).reduce((a, c) => a + c.amount, 0);

export const CLAIM: Partial<Record<ActionDecl['type'], CoupCard>> = {
  tax: 'Duke', assassinate: 'Assassin', steal: 'Captain', exchange: 'Ambassador',
};
export const BLOCKERS: Partial<Record<ActionDecl['type'], CoupCard[]>> = {
  foreignAid: ['Duke'], assassinate: ['Contessa'], steal: ['Captain', 'Ambassador'],
};
const ROYAL_TARGETED: RoyalCard[] = ['Guard', 'Priest', 'Prince', 'King'];

const fail = (prev: GameState, error: string): Result => ({ state: prev, events: [], error });

/* ------------------------------------------------------------------ setup */

export function createGame(
  players: { id: string; name: string }[],
  settings: Partial<Settings> = {},
  seed = 1,
  now = 0,
): Result {
  if (players.length < 3 || players.length > 5) throw new Error('3-5 players required');
  const st: Settings = { ...DEFAULT_SETTINGS, ...settings };
  const s: GameState = {
    settings: st, rng: seed | 0, players: [], turn: -1,
    copies: { Duke: 2, Assassin: 2, Captain: 2, Ambassador: 2, Contessa: 2 },
    courtDeck: [], royalDeck: [...ROYAL_CARDS], trash: 0, floorCoins: [], nextCoinId: 1,
    phase: { kind: 'gameover', winner: null, returnAt: 0, returned: false },
    ctx: null, lossQueue: [], round: 0,
  };
  // 3 players: 2 copies each · 5 players: 3 copies each · 4 players: 2 copies + 3 random characters get a 3rd
  const base = players.length === 5 ? 3 : 2;
  for (const c of COUP_CARDS) s.copies[c] = base;
  if (players.length === 4) {
    const pick = [...COUP_CARDS]; shuffle(s, pick);
    pick.slice(0, 3).forEach((c) => s.copies[c]++);
  }
  for (const c of COUP_CARDS) for (let i = 0; i < s.copies[c]; i++) s.courtDeck.push(c);
  shuffle(s, s.courtDeck);
  shuffle(s, s.royalDeck);
  s.players = players.map((p) => ({
    id: p.id, name: p.name, coins: st.slowStart ? 0 : 2,
    influence: [
      { card: s.courtDeck.pop()!, revealed: false },
      { card: s.courtDeck.pop()!, revealed: false },
    ],
    royal: [], royalUsed: [], alive: true, handmaid: false, afkStreak: 0,
  }));
  const h: H = { s, ev: [], now };
  s.turn = -1;
  startNextTurn(h);
  return { state: s, events: h.ev };
}

/* ------------------------------------------------------------------ turn flow */

function startNextTurn(h: H) {
  const { s } = h;
  if (checkWin(h)) return;
  do { s.turn = (s.turn + 1) % s.players.length; } while (!s.players[s.turn].alive);
  const p = s.players[s.turn];
  s.round++;
  if (p.handmaid) { p.handmaid = false; h.ev.push({ type: 'handmaidOff', player: p.id }); }
  for (const c of s.floorCoins.filter((c) => c.owner === p.id)) collectCoin(h, c.id);
  s.phase = { kind: 'action', player: p.id, deadline: h.now + turnMs(s) };
  h.ev.push({ type: 'turnStart', player: p.id });
}

function checkWin(h: H): boolean {
  const { s } = h;
  const a = alive(s);
  if (a.length > 1) return false;
  if (s.phase.kind === 'gameover') return true;
  s.ctx = null; s.lossQueue = [];
  s.phase = { kind: 'gameover', winner: a[0]?.id ?? null, returnAt: h.now + GAME_OVER_RETURN_MS, returned: false };
  h.ev.push({ type: 'gameOver', winner: a[0]?.id ?? null });
  return true;
}

function reveal(h: H, p: Player, idx: number, killer?: string) {
  p.influence[idx].revealed = true;
  h.ev.push({ type: 'reveal', player: p.id, card: p.influence[idx].card });
  if (killer && killer !== p.id) h.ev.push({ type: 'lifeLost', killer, victim: p.id });
  if (hiddenIdx(p).length === 0) eliminate(h, p);
}

function eliminate(h: H, p: Player) {
  if (!p.alive) return;
  p.alive = false; p.handmaid = false;
  h.ev.push({ type: 'eliminated', player: p.id });
  for (let i = 0; i < p.royal.length; i++) h.ev.push({ type: 'trash', owner: p.id, kind: 'royal' });
  h.s.trash += p.royal.length;
  p.royal = [];
  h.s.floorCoins = h.s.floorCoins.filter((c) => c.owner !== p.id);
}

function forfeit(h: H, p: Player) {
  for (const i of hiddenIdx(p)) reveal(h, p, i);
}

function dropCoins(h: H, owner: string, want: number, from: string) {
  const p = P(h.s, owner);
  const room = COIN_CAP - p.coins - pending(h.s, owner);
  const total = Math.min(want, room);
  for (let k = 0; k < total; k++) {
    const id = h.s.nextCoinId++;
    h.s.floorCoins.push({ id, owner, amount: 1, expiresAt: h.now + COIN_PICKUP_MS });
    h.ev.push({ type: 'coinDrop', owner, amount: 1, coinId: id, from });
  }
}

function collectCoin(h: H, coinId: number) {
  const i = h.s.floorCoins.findIndex((c) => c.id === coinId);
  if (i < 0) return;
  const c = h.s.floorCoins.splice(i, 1)[0];
  const p = P(h.s, c.owner);
  p.coins = Math.min(COIN_CAP, p.coins + c.amount);
  h.ev.push({ type: 'coinCollect', owner: c.owner, amount: c.amount, coinId });
}

/** Drives the game forward until it needs input from somebody. */
function proceed(h: H) {
  const { s } = h;
  for (;;) {
    // 1. players that must reveal a card
    while (s.lossQueue.length) {
      const entry = s.lossQueue[0];
      const p = P(s, entry.player);
      const hid = hiddenIdx(p);
      if (!p.alive || hid.length === 0) { s.lossQueue.shift(); continue; }
      if (hid.length === 1) { reveal(h, p, hid[0], entry.by); s.lossQueue.shift(); continue; }
      s.phase = { kind: 'lose', player: p.id, deadline: h.now + turnMs(s) };
      return;
    }
    if (checkWin(h)) return;
    const c = s.ctx;
    if (!c) { startNextTurn(h); return; }
    if (c.cancelled) c.stage = 'done';
    if (!P(s, c.action.actor).alive && c.stage !== 'done') c.stage = 'done'; // actor gone

    switch (c.stage) {
      case 'react': {
        const canChallenge = !!CLAIM[c.action.type];
        const blockOptions = BLOCKERS[c.action.type] ?? [];
        const el = reactors(s, c.action);
        if ((canChallenge || blockOptions.length) && el.length) {
          s.phase = { kind: 'react', canChallenge, blockOptions, eligible: el, passed: [], deadline: h.now + reactMs(s) };
          return;
        }
        c.stage = 'resolve';
        break;
      }
      case 'resolve': {
        c.stage = 'done';
        if (resolveAction(h, c)) return;   // opened a phase (exchange / priest)
        break;
      }
      case 'done':
        s.ctx = null;
        startNextTurn(h);
        return;
    }
  }
}

// Handmaid players cannot be targeted, but CAN still react (challenge/block/pass) to untargeted actions
const others = (s: GameState, actor: string) => alive(s).filter((p) => p.id !== actor).map((p) => p.id);
function reactors(s: GameState, a: ActionDecl): string[] {
  if (a.type === 'tax' || a.type === 'exchange' || a.type === 'foreignAid') return others(s, a.actor);
  const t = a.target && P(s, a.target);
  return t && t.alive && !t.handmaid ? [t.id] : [];
}

/* ------------------------------------------------------------------ declaring actions */

function validate(s: GameState, a: ActionDecl): string | null {
  const p = P(s, a.actor);
  const t = a.target ? s.players.find((x) => x.id === a.target) : undefined;
  const needTarget = () => (!t || !t.alive ? 'invalid target' : null);
  const notSelf = () => (t && t.id === a.actor ? 'cannot target yourself' : null);
  const money = () => (p.coins >= COIN_CAP ? 'coins are full' : null);
  switch (a.type) {
    case 'income': case 'foreignAid': case 'tax': return money();
    case 'exchange': return null;
    case 'coup': return p.coins < COUP_COST ? 'need 7 coins' : needTarget() || notSelf();
    case 'assassinate': return p.coins < ASSASSINATE_COST ? 'need 3 coins' : needTarget() || notSelf();
    case 'steal': return money() || needTarget() || notSelf() || (t!.coins < 2 ? 'target has fewer than 2 coins' : null);
    case 'buyRoyal': {
      if (p.coins < ROYAL_COST) return 'need 3 coins';
      if (!s.royalDeck.length) return 'royal deck is empty';
      const k = a.pick ?? 0;
      return k < 0 || k >= s.royalDeck.length ? 'invalid pick' : null;
    }
    case 'useRoyal': {
      if (!a.royal || !p.royal.includes(a.royal)) return 'you do not hold that card';
      if (!ROYAL_TARGETED.includes(a.royal)) return null;
      const e = needTarget(); if (e) return e;
      if (a.royal !== 'Prince') { const e2 = notSelf(); if (e2) return e2; }
      if (a.royal === 'Guard' && (!a.guess || !COUP_CARDS.includes(a.guess))) return 'Guard needs a guess';
      return null;
    }
  }
}

function declare(h: H, a: ActionDecl) {
  const { s } = h;
  const p = P(s, a.actor);
  p.afkStreak = 0;
  let cost = 0;
  if (a.type === 'coup') cost = COUP_COST;
  if (a.type === 'assassinate') cost = ASSASSINATE_COST;
  if (a.type === 'buyRoyal') cost = ROYAL_COST;
  if (cost) { p.coins -= cost; h.ev.push({ type: 'coinPaid', player: p.id, amount: cost }); }
  h.ev.push({ type: 'declare', action: a });

  const ctx: Ctx = { action: a, cost, stage: 'react', cancelled: false };
  s.ctx = ctx;

  if (a.type === 'useRoyal') {
    p.royal.splice(p.royal.indexOf(a.royal!), 1);
    p.royalUsed.push(a.royal!);
    h.ev.push({ type: 'royalUsed', player: p.id, card: a.royal!, target: a.target, guess: a.guess });
    ctx.stage = 'resolve';                 // royal cards: no challenge, no block
  } else if (a.type === 'buyRoyal' || a.type === 'income' || a.type === 'coup') {
    ctx.stage = 'resolve';
  }
  // Intentionally targeting a Handmaid: pay, fizzle, turn ends. No challenge / block phase.
  if (a.target && a.target !== a.actor && P(s, a.target).handmaid) {
    h.ev.push({ type: 'fizzle', action: a, reason: 'handmaid' });
    ctx.stage = 'done';
  }
  proceed(h);
}

/** Returns true when it opened a phase that needs input (exchange / priest). */
function resolveAction(h: H, c: Ctx): boolean {
  const { s } = h;
  const a = c.action;
  const actor = P(s, a.actor);
  const target = a.target ? P(s, a.target) : undefined;
  if (target && !target.alive) { h.ev.push({ type: 'fizzle', action: a, reason: 'targetDead' }); return false; }

  switch (a.type) {
    case 'income': dropCoins(h, actor.id, 1, 'bank'); return false;
    case 'foreignAid': dropCoins(h, actor.id, 2, 'bank'); return false;
    case 'tax': dropCoins(h, actor.id, 3, 'bank'); return false;
    case 'steal': {
      const room = COIN_CAP - actor.coins - pending(s, actor.id);
      const amt = Math.min(2, target!.coins, room);
      if (amt > 0) {
        target!.coins -= amt;
        actor.coins += amt;
        h.ev.push({ type: 'coinTransfer', from: target!.id, to: actor.id, amount: amt });
      }
      return false;
    }
    case 'coup': case 'assassinate': s.lossQueue.push({ player: target!.id, by: actor.id }); return false;
    case 'exchange': {
      const keepCount = hiddenIdx(actor).length;
      const offered: CoupCard[] = [];
      for (let i = 0; i < 2 && s.courtDeck.length; i++) offered.push(s.courtDeck.pop()!);
      if (offered.length) h.ev.push({ type: 'cardMove', from: 'court', to: actor.id, kind: 'coup', count: offered.length });
      s.phase = { kind: 'exchange', player: actor.id, offered, keepCount, deadline: h.now + turnMs(s) };
      return true;
    }
    case 'buyRoyal': {
      const card = s.royalDeck.splice(a.pick ?? 0, 1)[0];
      actor.royal.push(card);
      h.ev.push({ type: 'royalBought', player: actor.id });
      h.ev.push({ type: 'cardMove', from: 'royal', to: actor.id, kind: 'royal', count: 1 });
      return false;
    }
    case 'useRoyal': return resolveRoyal(h, a, actor, target);
  }
}

function resolveRoyal(h: H, a: ActionDecl, actor: Player, target?: Player): boolean {
  const { s } = h;
  switch (a.royal!) {
    case 'Handmaid':
      actor.handmaid = true; h.ev.push({ type: 'handmaidOn', player: actor.id }); return false;
    case 'Guard': {
      const idx = hiddenIdx(target!).find((i) => target!.influence[i].card === a.guess);
      if (idx !== undefined) reveal(h, target!, idx, actor.id);
      return false;
    }
    case 'Priest': {
      const seen = hiddenIdx(target!).map((i) => target!.influence[i].card);
      s.phase = { kind: 'priest', actor: actor.id, target: target!.id, seen, deadline: h.now + reactMs(s) };
      return true;
    }
    case 'Prince': {
      const hid = hiddenIdx(target!);
      const i = hid[randInt(s, hid.length)];
      h.ev.push({ type: 'trash', owner: target!.id, kind: 'coup' });
      s.trash++;
      if (s.courtDeck.length) {
        target!.influence[i].card = s.courtDeck.pop()!;
        h.ev.push({ type: 'cardMove', from: 'court', to: target!.id, kind: 'coup', count: 1 });
      } else reveal(h, target!, i, actor.id);
      return false;
    }
    case 'King': {
      const ah = hiddenIdx(actor), bh = hiddenIdx(target!);
      const swap = (ai: number, bi: number) => {
        const t = actor.influence[ai].card;
        actor.influence[ai].card = target!.influence[bi].card;
        target!.influence[bi].card = t;
      };
      const swapped = Math.min(ah.length, bh.length);
      if (ah.length === bh.length) ah.forEach((ai, k) => swap(ai, bh[k]));
      else if (ah.length === 1) swap(ah[0], bh[randInt(s, bh.length)]);
      else swap(ah[randInt(s, ah.length)], bh[0]);
      h.ev.push(
        { type: 'swapCard', player: actor.id },
        { type: 'swapCard', player: target!.id },
        { type: 'cardMove', from: actor.id, to: target!.id, kind: 'coup', count: swapped },
        { type: 'cardMove', from: target!.id, to: actor.id, kind: 'coup', count: swapped },
      );
      return false;
    }
  }
}

/* ------------------------------------------------------------------ reactions */

function challengeAction(h: H, challenger: string) {
  const { s } = h;
  const c = s.ctx!;
  const claim = CLAIM[c.action.type]!;
  const actor = P(s, c.action.actor);
  const idx = hiddenIdx(actor).find((i) => actor.influence[i].card === claim);
  if (idx !== undefined) {
    h.ev.push({ type: 'challenge', challenger, challenged: actor.id, claim, success: false });
    h.ev.push({ type: 'reveal', player: actor.id, card: claim });   // shown, then swapped
    replaceProven(h, actor, idx);
    s.lossQueue.push({ player: challenger, by: actor.id });
    c.stage = 'resolve';             // single-choice rule: no block after a failed challenge
  } else {
    h.ev.push({ type: 'challenge', challenger, challenged: actor.id, claim, success: true });
    s.lossQueue.push({ player: actor.id, by: challenger });
    c.cancelled = true;
  }
  proceed(h);
}

function replaceProven(h: H, p: Player, idx: number) {
  const s = h.s;
  s.courtDeck.push(p.influence[idx].card);
  shuffle(s, s.courtDeck);
  p.influence[idx].card = s.courtDeck.pop()!;
  h.ev.push(
    { type: 'swapCard', player: p.id },
    { type: 'cardMove', from: p.id, to: 'court', kind: 'coup', count: 1 },
    { type: 'cardMove', from: 'court', to: p.id, kind: 'coup', count: 1 },
  );
}

function challengeBlock(h: H) {
  const { s } = h;
  const c = s.ctx!;
  const blocker = P(s, c.blocker!);
  const claim = c.blockClaim!;
  const idx = hiddenIdx(blocker).find((i) => blocker.influence[i].card === claim);
  if (idx !== undefined) {
    h.ev.push({ type: 'challenge', challenger: c.action.actor, challenged: blocker.id, claim, success: false });
    replaceProven(h, blocker, idx);
    s.lossQueue.push({ player: c.action.actor, by: blocker.id });
    h.ev.push({ type: 'blockStands', blocker: blocker.id });
    c.cancelled = true;
  } else {
    h.ev.push({ type: 'challenge', challenger: c.action.actor, challenged: blocker.id, claim, success: true });
    s.lossQueue.push({ player: blocker.id, by: c.action.actor });
    c.stage = 'resolve';           // the block was a lie: the action goes ahead
  }
  proceed(h);
}

/** Reaction window ended (timeout, or everybody passed). */
function closeWindow(h: H) {
  const { s } = h;
  const c = s.ctx!;
  switch (s.phase.kind) {
    case 'react': c.stage = 'resolve'; break;
    case 'challengeBlock':
      h.ev.push({ type: 'blockStands', blocker: c.blocker! });
      c.cancelled = true; break;
    default: return;
  }
  proceed(h);
}

/* ------------------------------------------------------------------ public API */

function run(prev: GameState, now: number, fn: (h: H) => string | void): Result {
  const s = structuredClone(prev);
  const h: H = { s, ev: [], now };
  const err = fn(h);
  if (err) return fail(prev, err);
  return { state: s, events: h.ev };
}

export function applyCommand(prev: GameState, cmd: Command, now: number): Result {
  return run(prev, now, (h) => {
    const { s } = h;
    const ph = s.phase;
    const me = s.players.find((p) => p.id === cmd.player);
    if (!me) return 'unknown player';
    if (ph.kind === 'gameover') return 'game is over';

    switch (cmd.type) {
      case 'collect': {
        const c = s.floorCoins.find((x) => x.id === cmd.coinId);
        if (!c || c.owner !== me.id || !me.alive) return 'cannot collect';
        collectCoin(h, c.id);
        return;
      }
      case 'action': {
        if (ph.kind !== 'action' || ph.player !== me.id) return 'not your turn';
        const a: ActionDecl = { ...cmd.action, actor: me.id };
        const e = validate(s, a);
        if (e) return e;
        return void declare(h, a);
      }
      case 'pass': case 'challenge': case 'block': {
        if (ph.kind !== 'react' && ph.kind !== 'challengeBlock') return 'no reaction window';
        if (!me.alive || !ph.eligible.includes(me.id)) return 'not eligible';
        if (ph.passed.includes(me.id)) return 'already passed';
        const c = s.ctx!;
        if (cmd.type === 'pass') {
          ph.passed.push(me.id);
          if (s.settings.passVoting && ph.eligible.every((id) => ph.passed.includes(id))) closeWindow(h);
          return;
        }
        if (cmd.type === 'challenge') {
          if (ph.kind === 'react' && ph.canChallenge) return void challengeAction(h, me.id);
          if (ph.kind === 'challengeBlock') return void challengeBlock(h);
          return 'cannot challenge now';
        }
        // block
        if (ph.kind !== 'react' || !ph.blockOptions.length) return 'cannot block now';
        if (!ph.blockOptions.includes(cmd.as)) return 'invalid block claim';
        c.blocker = me.id; c.blockClaim = cmd.as;
        h.ev.push({ type: 'block', blocker: me.id, claim: cmd.as });
        s.phase = { kind: 'challengeBlock', eligible: [c.action.actor], passed: [], deadline: h.now + reactMs(s) };
        return;
      }
      case 'lose': {
        if (ph.kind !== 'lose' || ph.player !== me.id) return 'not your choice';
        if (!hiddenIdx(me).includes(cmd.index)) return 'invalid card';
        me.afkStreak = 0;
        const killer = s.lossQueue[0]?.by;
        reveal(h, me, cmd.index, killer);
        s.lossQueue.shift();
        return void proceed(h);
      }
      case 'exchange': {
        if (ph.kind !== 'exchange' || ph.player !== me.id) return 'not your choice';
        const e = finishExchange(h, me, ph.offered, cmd.keep);
        if (e) return e;
        me.afkStreak = 0;
        return void proceed(h);
      }
      case 'closePriest': {
        if (ph.kind !== 'priest' || ph.actor !== me.id) return 'not your popup';
        return void proceed(h);
      }
    }
  });
}

function finishExchange(h: H, p: Player, offered: CoupCard[], keep: number[]): string | null {
  const hid = hiddenIdx(p);
  const pool = [...hid.map((i) => p.influence[i].card), ...offered];
  if (keep.length !== hid.length || new Set(keep).size !== keep.length || keep.some((k) => k < 0 || k >= pool.length))
    return 'invalid selection';
  hid.forEach((slot, k) => { p.influence[slot].card = pool[keep[k]]; });
  let returned = 0;
  pool.forEach((card, i) => { if (!keep.includes(i)) { h.s.courtDeck.push(card); returned++; } });
  shuffle(h.s, h.s.courtDeck);
  if (returned) h.ev.push({ type: 'cardMove', from: p.id, to: 'court', kind: 'coup', count: returned });
  return null;
}

/** Advance time: coin auto-collect, phase timeouts, AFK handling, return-to-lobby. */
export function tick(prev: GameState, now: number): Result {
  return run(prev, now, (h) => {
    const { s } = h;
    for (const c of [...s.floorCoins]) if (c.expiresAt <= now) collectCoin(h, c.id);
    const ph = s.phase;
    switch (ph.kind) {
      case 'gameover':
        if (!ph.returned && now >= ph.returnAt) { ph.returned = true; h.ev.push({ type: 'returnToLobby' }); }
        return;
      case 'react': case 'challengeBlock':
        if (now >= ph.deadline) closeWindow(h);
        return;
      case 'priest':
        if (now >= ph.deadline) proceed(h);
        return;
      case 'action': {
        if (now < ph.deadline) return;
        const p = P(s, ph.player);
        if (afk(h, p)) { forfeit(h, p); return void startNextTurnOrWin(h); }
        if (p.coins >= COIN_CAP) {
          const t = alive(s).filter((x) => x.id !== p.id);
          return void declare(h, { type: 'coup', actor: p.id, target: t[randInt(s, t.length)].id });
        }
        return void declare(h, { type: 'income', actor: p.id });
      }
      case 'lose': {
        if (now < ph.deadline) return;
        const p = P(s, ph.player);
        const killer = s.lossQueue[0]?.by;
        if (afk(h, p)) forfeit(h, p);
        else { const hid = hiddenIdx(p); reveal(h, p, hid[randInt(s, hid.length)], killer); }
        s.lossQueue.shift();
        return void proceed(h);
      }
      case 'exchange': {
        if (now < ph.deadline) return;
        const p = P(s, ph.player);
        if (afk(h, p)) { s.courtDeck.push(...ph.offered); shuffle(s, s.courtDeck); forfeit(h, p); }
        else finishExchange(h, p, ph.offered, hiddenIdx(p).map((_, k) => k));
        return void proceed(h);
      }
    }
  });
}

/** Counts a timeout; returns true when the player went over the AFK limit. */
function afk(h: H, p: Player): boolean {
  p.afkStreak++;
  h.ev.push({ type: 'afkTimeout', player: p.id });
  return p.afkStreak > MAX_AFK_TURNS;
}
function startNextTurnOrWin(h: H) { h.s.ctx = null; proceed(h); }

/* ------------------------------------------------------------------ views & legal moves */

export interface PlayerView {
  id: string; name: string; coins: number; alive: boolean; handmaid: boolean;
  influence: { revealed: boolean; card: CoupCard | null }[];
  royalCount: number; royalUsed: RoyalCard[]; royal?: RoyalCard[];
}
export interface GameView {
  me: string; settings: Settings; players: PlayerView[]; turnPlayer: string | null;
  copies: Record<CoupCard, number>; courtDeckCount: number; royalDeckCount: number; trash: number;
  floorCoins: { id: number; owner: string; amount: number }[];
  phase: GameState['phase'] extends infer T ? T : never;
  action: ActionDecl | null; blocker: string | null; blockClaim: CoupCard | null;
}

/** State as seen by one player: other players' hidden cards, decks and private popups are stripped. */
export function viewFor(s: GameState, id: string): GameView {
  const phase: any = structuredClone(s.phase);
  if (phase.kind === 'exchange' && phase.player !== id) phase.offered = phase.offered.map(() => null);
  if (phase.kind === 'priest' && phase.actor !== id) phase.seen = phase.seen.map(() => null);
  return {
    me: id, settings: s.settings,
    players: s.players.map((p) => ({
      id: p.id, name: p.name, coins: p.coins, alive: p.alive, handmaid: p.handmaid,
      influence: p.influence.map((i) => ({ revealed: i.revealed, card: i.revealed || p.id === id ? i.card : null })),
      royalCount: p.royal.length, royalUsed: [...p.royalUsed], ...(p.id === id ? { royal: [...p.royal] } : {}),
    })),
    turnPlayer: s.phase.kind === 'action' ? s.phase.player : null,
    copies: s.copies, courtDeckCount: s.courtDeck.length, royalDeckCount: s.royalDeck.length, trash: s.trash,
    floorCoins: s.floorCoins.map(({ id, owner, amount }) => ({ id, owner, amount })),
    phase, action: s.ctx?.action ?? null, blocker: s.ctx?.blocker ?? null, blockClaim: s.ctx?.blockClaim ?? null,
  };
}

/** Every command the player may legally send right now (used by the UI, tests and RL bots). */
export function legalCommands(s: GameState, id: string): Command[] {
  const me = s.players.find((p) => p.id === id);
  if (!me || !me.alive) return [];
  const out: Command[] = [];
  const ph = s.phase;
  for (const c of s.floorCoins) if (c.owner === id) out.push({ type: 'collect', player: id, coinId: c.id });
  switch (ph.kind) {
    case 'action': {
      if (ph.player !== id) break;
      const add = (action: Omit<ActionDecl, 'actor'>) => {
        if (!validate(s, { ...action, actor: id })) out.push({ type: 'action', player: id, action });
      };
      const foes = alive(s).filter((p) => p.id !== id);
      add({ type: 'income' }); add({ type: 'foreignAid' }); add({ type: 'tax' }); add({ type: 'exchange' });
      for (const t of foes) for (const type of ['coup', 'assassinate', 'steal'] as const) add({ type, target: t.id });
      for (let k = 0; k < s.royalDeck.length; k++) add({ type: 'buyRoyal', pick: k });
      for (const r of new Set(me.royal)) {
        if (r === 'Handmaid') add({ type: 'useRoyal', royal: r });
        else if (r === 'Guard') for (const t of foes) for (const g of COUP_CARDS) add({ type: 'useRoyal', royal: r, target: t.id, guess: g });
        else {
          for (const t of foes) add({ type: 'useRoyal', royal: r, target: t.id });
          if (r === 'Prince') add({ type: 'useRoyal', royal: r, target: id });
        }
      }
      break;
    }
    case 'react':
      if (!ph.eligible.includes(id) || ph.passed.includes(id)) break;
      out.push({ type: 'pass', player: id });
      if (ph.canChallenge) out.push({ type: 'challenge', player: id });
      for (const as of ph.blockOptions) out.push({ type: 'block', player: id, as });
      break;
    case 'challengeBlock':
      if (!ph.eligible.includes(id) || ph.passed.includes(id)) break;
      out.push({ type: 'pass', player: id });
      out.push({ type: 'challenge', player: id });
      break;
    case 'lose':
      if (ph.player === id) for (const i of hiddenIdx(me)) out.push({ type: 'lose', player: id, index: i });
      break;
    case 'exchange': {
      if (ph.player !== id) break;
      const n = hiddenIdx(me).length + ph.offered.length;
      const combos = (k: number, from: number): number[][] =>
        k === 0 ? [[]] : Array.from({ length: n - from }, (_, j) => j + from)
          .flatMap((i) => combos(k - 1, i + 1).map((r) => [i, ...r]));
      for (const keep of combos(ph.keepCount, 0)) out.push({ type: 'exchange', player: id, keep });
      break;
    }
    case 'priest':
      if (ph.actor === id) out.push({ type: 'closePriest', player: id });
      break;
  }
  return out;
}



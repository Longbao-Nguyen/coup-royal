/** Shared types for the Coup Royal rules engine. Pure data, JSON-serialisable. */

export type CoupCard = 'Duke' | 'Assassin' | 'Captain' | 'Ambassador' | 'Contessa';
export type RoyalCard = 'Guard' | 'Priest' | 'Handmaid' | 'Prince' | 'King';

export const COUP_CARDS: CoupCard[] = ['Duke', 'Assassin', 'Captain', 'Ambassador', 'Contessa'];
export const ROYAL_CARDS: RoyalCard[] = ['Guard', 'Priest', 'Handmaid', 'Prince', 'King'];

export const COIN_CAP = 7;
export const COUP_COST = 7;
export const ASSASSINATE_COST = 3;
export const ROYAL_COST = 3;
export const COIN_PICKUP_MS = 10_000;
export const GAME_OVER_RETURN_MS = 5_000;
export const MAX_AFK_TURNS = 3;

export interface Settings {
  slowStart: boolean;      // true: start with 0 coins (default 2)
  turnTimerSec: number;    // 15..60 : turn action, exchange, lose influence
  reactionTimerSec: number;// 5..60  : reaction windows, priest popup
  passVoting: boolean;     // reaction window ends early once everyone passes
  botReplace: boolean;     // reserved for the bot milestone
}

export const DEFAULT_SETTINGS: Settings = {
  slowStart: false,
  turnTimerSec: 15,
  reactionTimerSec: 10,
  passVoting: true,
  botReplace: false,
};

export interface Influence { card: CoupCard; revealed: boolean }

export interface Player {
  id: string;
  name: string;
  coins: number;             // picked-up balance (what the HUD shows)
  influence: Influence[];    // always 2 entries at start
  royal: RoyalCard[];        // held, unused
  royalUsed: RoyalCard[];    // used (public, face up)
  alive: boolean;
  handmaid: boolean;
  afkStreak: number;
}

export interface FloorCoin { id: number; owner: string; amount: number; expiresAt: number }

export type ActionType =
  | 'income' | 'foreignAid' | 'coup' | 'tax' | 'assassinate' | 'steal' | 'exchange'
  | 'buyRoyal' | 'useRoyal';

export interface ActionDecl {
  type: ActionType;
  actor: string;
  target?: string;
  royal?: RoyalCard;     // for useRoyal
  guess?: CoupCard;      // for Guard (public)
  pick?: number;         // for buyRoyal: index into the face-down spread
}

export type Claim = CoupCard;

export type Phase =
  | { kind: 'action'; player: string; deadline: number }
  | { kind: 'react'; canChallenge: boolean; blockOptions: CoupCard[]; eligible: string[]; passed: string[]; deadline: number }
  | { kind: 'challengeBlock'; eligible: string[]; passed: string[]; deadline: number }
  | { kind: 'lose'; player: string; deadline: number }
  | { kind: 'exchange'; player: string; offered: CoupCard[]; keepCount: number; deadline: number }
  | { kind: 'priest'; actor: string; target: string; seen: CoupCard[]; deadline: number }
  | { kind: 'gameover'; winner: string | null; returnAt: number; returned: boolean };

/** Resolution context of the action currently on the table. */
export interface Ctx {
  action: ActionDecl;
  cost: number;                  // coins already paid (refunded if actor is caught bluffing)
  stage: 'react' | 'resolve' | 'done';
  blocker?: string;
  blockClaim?: CoupCard;
  cancelled: boolean;
}

export interface GameState {
  settings: Settings;
  rng: number;                   // mulberry32 state
  players: Player[];
  turn: number;                  // index into players
  copies: Record<CoupCard, number>; // copies of each character in this game (2 or 3)
  courtDeck: CoupCard[];
  royalDeck: RoyalCard[];        // face-down spread; buyer picks one position
  trash: number;                 // count of face-down cards trashed (identity hidden)
  floorCoins: FloorCoin[];
  nextCoinId: number;
  phase: Phase;
  ctx: Ctx | null;
  lossQueue: { player: string; by?: string }[]; // players who must reveal a card (with optional killer)
  round: number;
}

export type Command =
  | { type: 'action'; player: string; action: Omit<ActionDecl, 'actor'> }
  | { type: 'challenge'; player: string }
  | { type: 'pass'; player: string }
  | { type: 'block'; player: string; as: CoupCard }
  | { type: 'lose'; player: string; index: number }
  | { type: 'exchange'; player: string; keep: number[] }   // indices into hidden-cards + offered
  | { type: 'collect'; player: string; coinId: number }
  | { type: 'closePriest'; player: string };

export type GameEvent =
  | { type: 'turnStart'; player: string }
  | { type: 'declare'; action: ActionDecl }
  | { type: 'fizzle'; action: ActionDecl; reason: 'handmaid' | 'targetDead' }
  | { type: 'challenge'; challenger: string; challenged: string; claim: CoupCard; success: boolean }
  | { type: 'block'; blocker: string; claim: CoupCard }
  | { type: 'blockStands'; blocker: string }
  | { type: 'reveal'; player: string; card: CoupCard }
  | { type: 'swapCard'; player: string }            // proven card replaced (hidden info)
  | { type: 'coinDrop'; owner: string; amount: number; coinId: number; from: string }   // from: 'bank' or victim id
  | { type: 'coinTransfer'; from: string; to: string; amount: number }
  | { type: 'coinCollect'; owner: string; amount: number; coinId: number }
  | { type: 'coinPaid'; player: string; amount: number }   // coins went to the bank
  | { type: 'cardMove'; from: string; to: string; kind: 'coup' | 'royal'; count: number }
  | { type: 'lifeLost'; killer: string; victim: string }
  | { type: 'royalBought'; player: string }
  | { type: 'royalUsed'; player: string; card: RoyalCard; target?: string; guess?: CoupCard }
  | { type: 'trash'; owner: string; kind: 'royal' | 'coup' }
  | { type: 'handmaidOn'; player: string }
  | { type: 'handmaidOff'; player: string }
  | { type: 'eliminated'; player: string }
  | { type: 'afkTimeout'; player: string }
  | { type: 'gameOver'; winner: string | null }
  | { type: 'returnToLobby' };

export interface Result {
  state: GameState;
  events: GameEvent[];
  error?: string;
}



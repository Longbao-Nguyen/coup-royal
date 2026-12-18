/** Constants and action/observation layout matching rl/coup_royal_rl/constants.py (129-dim). */
import type { CoupCard, RoyalCard } from '@coup-royal/engine';

export const COUP_CARDS_ORDER: readonly CoupCard[] = ['Duke', 'Assassin', 'Captain', 'Ambassador', 'Contessa'];
export const ROYAL_CARDS_ORDER: readonly RoyalCard[] = ['Guard', 'Priest', 'Handmaid', 'Prince', 'King'];

export const COUP_TO_IDX: Record<CoupCard, number> = {
  Duke: 0,
  Assassin: 1,
  Captain: 2,
  Ambassador: 3,
  Contessa: 4,
};

export const ROYAL_TO_IDX: Record<RoyalCard, number> = {
  Guard: 0,
  Priest: 1,
  Handmaid: 2,
  Prince: 3,
  King: 4,
};

export const NUM_COUP = 5;
export const NUM_ROYAL = 5;
export const MAX_PLAYERS = 5;
export const HISTORY_LEN = 20;
export const HISTORY_FEAT_DIM = 4;
export const OBS_DIM = 129;
export const NUM_ACTIONS = 62;

export const OBS_EXCHANGE_MEM_START = 108;
export const OBS_UNACCOUNTED_START = 113;
export const OBS_CLAIMED_CARD_START = 118;
export const OBS_CLAIMER_REL_START = 123;
export const OBS_GUARANTEED_BLUFF = 128;

export const enum PhaseKind {
  MAIN_TURN = 0,
  REACTION_CHALLENGE = 1,
  REACTION_BLOCK = 2,
  REACTION_CHALLENGE_BLOCK = 3,
  RESOLVE_LOSE_INFLUENCE = 4,
  RESOLVE_AMBASSADOR = 5,
}

export const enum PendingActionType {
  NONE = 0,
  INCOME = 1,
  FOREIGN_AID = 2,
  COUP = 3,
  TAX = 4,
  ASSASSINATE = 5,
  STEAL = 6,
  EXCHANGE = 7,
  BUY_ROYAL = 8,
  USE_ROYAL = 9,
}

export const enum OutcomeFlag {
  DECLARED = 0,
  SUCCEEDED = 1,
  BLOCKED = 2,
  CHALLENGE_WON = 3,
  CHALLENGE_LOST = 4,
  FIZZLED = 5,
}

export const Action = {
  INCOME: 0,
  FOREIGN_AID: 1,
  TAX: 2,
  EXCHANGE: 3,
  BUY_ROYAL: 4,

  COUP_BASE: 5,        // 5..8   -> rel_t = 1..4
  ASSASSINATE_BASE: 9, // 9..12  -> rel_t = 1..4
  STEAL_BASE: 13,      // 13..16 -> rel_t = 1..4

  ROYAL_HANDMAID: 17,
  ROYAL_PRINCE_SELF: 18,
  ROYAL_PRINCE_BASE: 19, // 19..22 -> rel_t = 1..4
  ROYAL_PRIEST_BASE: 23, // 23..26 -> rel_t = 1..4
  ROYAL_KING_BASE: 27,   // 27..30 -> rel_t = 1..4
  ROYAL_GUARD_BASE: 31,  // 31..50 -> 4 opponents * 5 guesses

  PASS: 51,
  CHALLENGE: 52,
  BLOCK_DUKE: 53,
  BLOCK_CAPTAIN: 54,
  BLOCK_AMBASSADOR: 55,
  BLOCK_CONTESSA: 56,

  CHOOSE_CARD_BASE: 57, // 57..61 -> card_idx = 0..4
} as const;

export const BLOCK_ACTION_TO_CARD: Record<number, number> = {
  [Action.BLOCK_DUKE]: COUP_TO_IDX.Duke,
  [Action.BLOCK_CAPTAIN]: COUP_TO_IDX.Captain,
  [Action.BLOCK_AMBASSADOR]: COUP_TO_IDX.Ambassador,
  [Action.BLOCK_CONTESSA]: COUP_TO_IDX.Contessa,
};

export const CARD_TO_BLOCK_ACTION: Record<number, number> = {
  [COUP_TO_IDX.Duke]: Action.BLOCK_DUKE,
  [COUP_TO_IDX.Captain]: Action.BLOCK_CAPTAIN,
  [COUP_TO_IDX.Ambassador]: Action.BLOCK_AMBASSADOR,
  [COUP_TO_IDX.Contessa]: Action.BLOCK_CONTESSA,
};

export function guardAction(relT: number, cardIdx: number): number {
  return Action.ROYAL_GUARD_BASE + (relT - 1) * NUM_COUP + cardIdx;
}

export function decodeGuardAction(actionId: number): [number, number] {
  const offset = actionId - Action.ROYAL_GUARD_BASE;
  return [Math.floor(offset / NUM_COUP) + 1, offset % NUM_COUP];
}

export type BotStyle = 'optimal' | 'iql' | 'iql-ppo' | 'h-kl-ppo';

export interface BotObservation {
  obs: Float32Array;
  history: Float32Array; // length HISTORY_LEN * HISTORY_FEAT_DIM (row-major)
  actionMask: Uint8Array; // length NUM_ACTIONS
}

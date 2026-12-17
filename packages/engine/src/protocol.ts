/** Wire protocol shared by client and server (JSON over WebSocket). */
import type { Command, GameEvent, GameView, Settings } from './index';

export const PLAYER_COLORS = ['#36A8A3', '#E0B13C', '#E0705A', '#6C7FD6', '#76B865', '#F2A7C3', '#9B7BD4', '#8A6A44'];
export const MAX_NAME = 12;
export const CODE_LEN = 5;

export interface LobbyPlayer {
  id: string; name: string; color: string; ready: boolean; host: boolean; connected: boolean; bot?: boolean;
}
export interface RoomView {
  code: string;
  you: string;
  phase: 'lobby' | 'playing';
  players: LobbyPlayer[];
  settings: Settings;
}

export type ClientMsg =
  | { t: 'create' }
  | { t: 'join'; code: string; token?: string }
  | { t: 'rejoin'; code: string; token: string }
  | { t: 'profile'; name?: string; color?: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'settings'; settings: Partial<Settings> }
  | { t: 'addBot' }
  | { t: 'removeBot'; id: string }
  | { t: 'start' }
  | { t: 'leave' }
  | { t: 'cmd'; cmd: Record<string, unknown> & { type: Command['type'] } }
  | { t: 'pos'; x: number; y: number }
  | { t: 'emote'; kind: 1 | 2 | 3 | 4 }
  | { t: 'chat'; text: string };

export type ServerMsg =
  | { t: 'hello'; token: string; id: string }
  | { t: 'error'; msg: string }
  | { t: 'room'; room: RoomView }
  | { t: 'game'; view: GameView; events: GameEvent[]; now: number }
  | { t: 'left' }
  | { t: 'pos'; id: string; x: number; y: number }
  | { t: 'emote'; id: string; kind: 1 | 2 | 3 | 4 }
  | { t: 'chat'; id: string; text: string };



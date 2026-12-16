import {
  COIN_CAP, COUP_CARDS,
  type ActionDecl, type ClientMsg, type CoupCard, type GameEvent, type GameView,
  type PlayerView, type RoomView, type RoyalCard,
} from '@coup-royal/engine';
import {
  BUBBLE_ICONS, CARD_META, PALM_SVG, STALL_SVG, TRASH_BIN_SVG,
  cardArtSVG, deckSVG, miniCardBackHTML, miniCardHTML, miniCoinsHTML, miniSlimeHTML,
  slimeSVG, townSceneSVG, type AnyCard,
} from './art';
import { sound } from './audio';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const SPAWN_POS: Record<number, [number, number][]> = {
  3: [[28, 82], [66, 82], [47, 88]],
  4: [[26, 82], [68, 82], [79, 68], [15, 68]],
  5: [[30, 83], [63, 83], [80, 67], [14, 68], [47, 89]],
};

type EmoteKind = 1 | 2 | 3 | 4;
const EMOTE_CLASS: Record<EmoteKind, string> = { 1: 'em-jump', 2: 'em-taunt', 3: 'em-spin', 4: 'em-sad' };
const EMOTE_MS: Record<EmoteKind, number> = { 1: 1400, 2: 1400, 3: 1300, 4: 2300 };
const BUBBLE_MS = 5000;

interface CoinDom {
  id: number;
  owner: string;
  x: number;
  y: number;
  el: HTMLElement;
  collecting: boolean;
  readyAt: number;
}

export class Arena {
  private root: HTMLElement;
  private hud!: HTMLElement;
  private arena!: HTMLElement;
  private menu!: HTMLElement;
  private inspectPop!: HTMLElement;
  private trashPile!: HTMLElement;
  private statusBar!: HTMLElement;
  private phaseModal!: HTMLElement;
  private deckPanel!: HTMLElement;
  private killFeed!: HTMLElement;
  private soundBtn!: HTMLButtonElement;
  private touchBar!: HTMLElement;

  private room: RoomView;
  private view: GameView | null = null;
  private send: (m: ClientMsg) => void;
  private clockOffset = 0;

  private colorById = new Map<string, string>();
  private posById = new Map<string, { x: number; y: number }>();
  private avatarById = new Map<string, HTMLElement>();
  private prevCoins = new Map<string, number>();
  private bubTimers = new Map<string, number>();
  private emoteTimers = new Map<string, number>();

  private floorCards: { x: number; y: number; el: HTMLElement }[] = [];
  private activeFloorEl: HTMLElement | null = null;
  private coinDoms = new Map<number, CoinDom>();
  private trashCount = 0;
  private deckOpen = true;
  private deckAutoTimer: number | null = null;

  private chatLocked = false;
  private typing = false;
  private lastPosSent = 0;
  private keys = new Set<string>();
  private touchTarget: { x: number; y: number } | null = null;
  private rafId = 0;
  private lastFrameTs = 0;
  private wasMoving = false;

  private fxCursor = 0;
  private pendingTrash = 0;
  private modalTimer: number | null = null;
  private curAction: ActionDecl | null = null;
  private projCount = 0;

  private exchangeSel = new Set<number>();
  private phaseKey = '';

  private timerInterval: number;
  private pickupInterval: number;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onBlurBound: () => void;

  constructor(container: HTMLElement, room: RoomView, send: (m: ClientMsg) => void) {
    this.root = container;
    this.room = room;
    this.send = send;

    const spawns = SPAWN_POS[room.players.length] ?? SPAWN_POS[5];
    room.players.forEach((p, idx) => {
      this.colorById.set(p.id, p.color);
      const [x, y] = spawns[idx % spawns.length];
      this.posById.set(p.id, { x, y });
    });

    this.mount();
    sound.startBgm();

    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.handleKeyUp(e);
    this.onBlurBound = () => { this.keys.clear(); this.touchTarget = null; };
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);

    this.timerInterval = window.setInterval(() => this.updateCountdowns(), 200);
    this.pickupInterval = window.setInterval(() => this.checkCoinPickup(), 50);
    this.lastFrameTs = performance.now();
    this.rafId = requestAnimationFrame((ts) => this.moveLoop(ts));

    // Auto-collapse deck info panel after 6s so players see it at game start without clutter
    this.deckAutoTimer = window.setTimeout(() => {
      this.deckOpen = false;
      this.deckPanel?.classList.remove('open');
    }, 6000);
  }

  destroy() {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    cancelAnimationFrame(this.rafId);
    clearInterval(this.timerInterval);
    clearInterval(this.pickupInterval);
    if (this.deckAutoTimer !== null) clearTimeout(this.deckAutoTimer);
    this.bubTimers.forEach((t) => clearTimeout(t));
    this.emoteTimers.forEach((t) => clearTimeout(t));
    sound.stopBgm();
  }

  private serverNow(): number { return Date.now() + this.clockOffset; }
  private colorOf(id: string): string { return this.colorById.get(id) ?? '#36A8A3'; }
  private nameOf(id: string): string {
    return this.view?.players.find((p) => p.id === id)?.name
      ?? this.room.players.find((p) => p.id === id)?.name
      ?? id;
  }
  private mePlayer(): PlayerView | undefined {
    return this.view?.players.find((p) => p.id === this.view?.me);
  }

  /* ------------------------------------------------------------ DOM mount */
  private mount() {
    this.root.innerHTML = `
      <div class="app">
        <aside class="hud" id="hud" aria-label="Players"></aside>
        <div class="stage-wrap">
          <main class="arena" id="arena" aria-label="Arena">
            ${townSceneSVG()}
            <div class="plaza"><div class="fountain"></div></div>
            ${[[5, 46], [86, 44], [5, 91], [86, 91]].map(([x, y]) => `<div class="palm" style="left:${x}%;top:${y}%">${PALM_SVG}</div>`).join('')}

            <button class="obj" id="bank" style="left:47%;top:40%">${STALL_SVG}<span>Bank</span></button>
            <button class="obj" id="court" style="left:21%;top:56%">${deckSVG('#FBFBF8', '#8CCFCB', '#7FB8B4')}<span>Court Deck</span></button>
            <button class="obj" id="royal" style="left:73%;top:56%">${deckSVG('#C8372D', '#EBCB6B', '#E0B13C')}<span>Royal Deck</span></button>

            <div class="trash-zone" id="trashZone" title="Trash (face-down discarded cards)">
              <div class="trash-pile" id="trashPile"></div>
              ${TRASH_BIN_SVG}
            </div>

            <div class="status-bar" id="statusBar" aria-live="polite"></div>

            <div class="arena-top-right">
              <button type="button" class="pill-btn" id="deckToggle" title="Deck composition">Deck</button>
              <button type="button" class="pill-btn" id="soundToggle" title="Toggle music &amp; SFX"></button>
              <button type="button" class="pill-btn danger" id="leaveBtn" title="Leave room">Leave</button>
            </div>
            <div class="deck-panel open" id="deckPanel"></div>
            <div class="projector" id="projector" aria-live="polite">
              <div class="proj-roll"></div>
              <div class="proj-screen"><div class="proj-face" id="killFeed" data-n="0"><span class="proj-idle">LIFE NEWS</span></div></div>
              <svg class="proj-legs" viewBox="0 0 80 34" shape-rendering="crispEdges"><path d="M40 0V30M40 4L10 32M40 4L70 32" stroke="#3A3A3A" stroke-width="3" fill="none"/><path d="M40 0V30M40 4L10 32M40 4L70 32" stroke="#ECEFF1" stroke-width="1.2" fill="none"/></svg>
            </div>

            <div class="touch-bar" id="touchBar" aria-label="Touch controls">
              <button type="button" class="tbtn" data-act="chat" title="Chat">💬</button>
              <button type="button" class="tbtn" data-em="1" title="Jump">1</button>
              <button type="button" class="tbtn" data-em="2" title="Taunt">2</button>
              <button type="button" class="tbtn" data-em="3" title="Spin">3</button>
              <button type="button" class="tbtn" data-em="4" title="Sad">4</button>
            </div>

            <div class="inspect-pop" id="inspectPop" role="status"></div>
            <div class="menu" id="menu" role="dialog"></div>
            <div class="phase-modal" id="phaseModal"></div>
          </main>
        </div>
      </div>`;

    this.hud = this.root.querySelector('#hud')!;
    this.arena = this.root.querySelector('#arena')!;
    this.menu = this.root.querySelector('#menu')!;
    this.inspectPop = this.root.querySelector('#inspectPop')!;
    this.trashPile = this.root.querySelector('#trashPile')!;
    this.statusBar = this.root.querySelector('#statusBar')!;
    this.phaseModal = this.root.querySelector('#phaseModal')!;
    this.deckPanel = this.root.querySelector('#deckPanel')!;
    this.killFeed = this.root.querySelector('#killFeed')!;
    this.soundBtn = this.root.querySelector('#soundToggle')!;
    this.touchBar = this.root.querySelector('#touchBar')!;

    this.updateSoundBtn();
    this.soundBtn.onclick = (e) => { e.stopPropagation(); sound.toggleMute(); this.updateSoundBtn(); };
    this.root.querySelector<HTMLElement>('#deckToggle')!.onclick = (e) => {
      e.stopPropagation();
      if (this.deckAutoTimer !== null) { clearTimeout(this.deckAutoTimer); this.deckAutoTimer = null; }
      this.deckOpen = !this.deckOpen;
      this.deckPanel.classList.toggle('open', this.deckOpen);
    };
    this.root.querySelector<HTMLElement>('#leaveBtn')!.onclick = (e) => {
      e.stopPropagation();
      this.send({ t: 'leave' });
    };

    // Object click handlers
    (['bank', 'court', 'royal'] as const).forEach((k) => {
      this.arena.querySelector<HTMLElement>('#' + k)!.onclick = (e) => this.openActionMenu(k, null, e);
    });

    // Touch controls (visible only on coarse pointers / mobile)
    this.touchBar.querySelectorAll<HTMLElement>('.tbtn').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        sound.unlock();
        if (b.dataset.act === 'chat') this.openChat();
        else if (b.dataset.em) this.triggerLocalEmote(Number(b.dataset.em) as EmoteKind);
      };
    });

    // Movement (touch tap-to-move; desktop uses WASD) & dismissing popups
    this.arena.addEventListener('contextmenu', (e) => e.preventDefault());
    this.arena.addEventListener('pointerdown', (e) => {
      sound.unlock();
      const target = e.target as HTMLElement;
      if (!this.menu.contains(target) && !target.closest('.obj,.pl')) this.closeMenu();
      if (!this.inspectPop.contains(target) && !target.closest('.fc')) this.closeInspect();
      if (e.pointerType === 'touch' && !target.closest('.obj,.pl,.menu,.fc,.status-bar,.arena-top-right,.deck-panel,.touch-bar,.phase-modal')) {
        const r = this.arena.getBoundingClientRect();
        this.touchTarget = {
          x: Math.max(6, Math.min(84, ((e.clientX - r.left) / r.width) * 100)),
          y: Math.max(40, Math.min(92, ((e.clientY - r.top) / r.height) * 100)),
        };
      }
    });

    // Build avatars for all players in room
    this.room.players.forEach((p) => {
      const pos = this.posById.get(p.id) ?? { x: 50, y: 80 };
      const d = document.createElement('div');
      d.className = 'pl' + (p.id === this.room.you ? ' local' : '');
      d.innerHTML = `
        <div class="pl-head">
          <div class="turn-tri"></div>
          <span class="pl-name">${esc(p.name)}</span>
        </div>
        <div class="shield-ring"></div>
        <div class="slime-wrap">${slimeSVG(p.color)}</div>`;
      d.style.left = pos.x + '%';
      d.style.top = pos.y + '%';
      d.onclick = (e) => {
        if (!this.view) return;
        const pv = this.view.players.find((x) => x.id === p.id);
        if (!pv?.alive) return;
        this.openActionMenu(p.id === this.view.me ? 'self' : 'target', p.id, e);
      };
      this.arena.append(d);
      this.avatarById.set(p.id, d);
    });
  }

  private updateSoundBtn() {
    this.soundBtn.textContent = sound.isMuted ? 'Sound: Off' : 'Sound: On';
    this.soundBtn.classList.toggle('muted', sound.isMuted);
  }

  /* ------------------------------------------------------------ network updates */
  updateRoom(room: RoomView) {
    this.room = room;
    room.players.forEach((p) => this.colorById.set(p.id, p.color));
  }

  updateGame(view: GameView, events: GameEvent[], serverNow: number) {
    this.clockOffset = serverNow - Date.now();
    this.view = view;

    this.processEvents(events);
    this.reconcileFloorCoins(view);
    this.reconcileTrash(view.trash);
    this.renderHUD(view);
    this.syncAvatars(view);
    this.updateDecks(view);
    this.renderDeckPanel(view);
    this.renderStatusAndPhase(view);

    // Hide touch chat/emote buttons if eliminated
    const me = this.mePlayer();
    this.touchBar.classList.toggle('hidden-dead', !me?.alive);
    if (!me?.alive) this.closeChat();
  }

  onRemotePos(id: string, x: number, y: number) {
    this.posById.set(id, { x, y });
    const el = this.avatarById.get(id);
    if (!el) return;
    if (document.hidden) {
      el.style.transition = 'none';
      el.style.left = x + '%';
      el.style.top = y + '%';
      void el.offsetWidth;
      el.style.transition = '';
    } else {
      el.style.left = x + '%';
      el.style.top = y + '%';
    }
  }

  onRemoteEmote(id: string, kind: EmoteKind) {
    this.playEmote(id, kind);
  }

  onRemoteChat(id: string, text: string) {
    this.say(id, text, false);
  }

  /* ------------------------------------------------------------ HUD & Avatars */
  private renderHUD(view: GameView) {
    this.hud.dataset.n = String(view.players.length);
    this.hud.innerHTML = '';

    view.players.forEach((p) => {
      const isMe = p.id === view.me;
      const isTurn = view.turnPlayer === p.id;
      const d = document.createElement('div');
      d.className = 'slot' + (isMe ? ' me' : '') + (isTurn ? ' turn' : '') + (p.alive ? '' : ' dead');
      d.tabIndex = 0;

      const prev = this.prevCoins.get(p.id) ?? p.coins;
      let cs = '';
      for (let j = 0; j < COIN_CAP; j++) {
        const on = j < p.coins;
        const pop = on && j >= prev;
        cs += `<b class="c${on ? ' on' : ''}${pop ? ' pop' : ''}" style="animation-delay:${Math.max(0, j - prev) * 85}ms"></b>`;
      }
      this.prevCoins.set(p.id, p.coins);

      // Coup cards: show remaining hidden cards (and dim revealed ones or omit? Show face-up dimmed for revealed, face-up for own hidden, back for others' hidden)
      const coupHtml = p.influence.map((inf) => {
        if (inf.revealed && inf.card) {
          return `<i class="card face lost" title="${inf.card} (Lost)">${cardArtSVG(inf.card)}</i>`;
        }
        if (isMe && inf.card) {
          return `<i class="card face" title="${inf.card}: ${CARD_META[inf.card].desc}">${cardArtSVG(inf.card)}</i>`;
        }
        return `<i class="card back" title="Face-down character"></i>`;
      }).join('');

      // Royal cards held
      const royalCards = isMe && p.royal
        ? p.royal.map((name) => `<i class="card face r" title="${name}: ${CARD_META[name].desc}">${cardArtSVG(name)}</i>`).join('')
        : Array.from({ length: p.royalCount }, () => `<i class="card back r" title="Face-down Royal card"></i>`).join('');

      const royCount = isMe && p.royal ? p.royal.length : p.royalCount;
      const royOverlap = royCount > 3 ? ' overlap' : '';

      d.innerHTML = `
        <div class="who">
          ${slimeSVG(this.colorOf(p.id), 'hud-slime')}
          <span class="who-name">${esc(p.name)}</span>
          ${p.handmaid ? '<span class="badge-shield">Handmaid</span>' : ''}
        </div>
        <div class="coinrow" title="${p.coins} / ${COIN_CAP} coins">${cs}</div>
        <div class="cards">
          <div class="cards-group co">${coupHtml}</div>
          <div class="cards-group roy${royOverlap}">${royalCards}</div>
        </div>`;

      d.onclick = (e) => {
        if (!p.alive) return;
        this.openActionMenu(isMe ? 'self' : 'target', p.id, e);
      };
      d.onkeydown = (e) => { if (e.key === 'Enter') d.click(); };
      this.hud.append(d);
    });
  }

  private syncAvatars(view: GameView) {
    view.players.forEach((p) => {
      const el = this.avatarById.get(p.id);
      if (!el) return;
      el.classList.toggle('is-turn', view.turnPlayer === p.id && p.alive);
      el.classList.toggle('shielded', p.handmaid && p.alive);
      el.classList.toggle('dead', !p.alive);
    });
  }

  private updateDecks(view: GameView) {
    const courtBtn = this.arena.querySelector<HTMLElement>('#court')!;
    courtBtn.innerHTML = `${deckSVG('#FBFBF8', '#8CCFCB', '#7FB8B4', view.courtDeckCount === 0)}<span>Court (${view.courtDeckCount})</span>`;

    const royalBtn = this.arena.querySelector<HTMLElement>('#royal')!;
    const empty = view.royalDeckCount === 0;
    royalBtn.innerHTML = `${deckSVG('#C8372D', '#EBCB6B', '#E0B13C', empty)}<span>${empty ? 'Royal (Empty)' : `Royal (${view.royalDeckCount})`}</span>`;
    royalBtn.classList.toggle('is-empty', empty);
  }

  private renderDeckPanel(view: GameView) {
    const rows = COUP_CARDS.map((c) => {
      const n = view.copies[c] ?? 2;
      const hi = view.players.length === 4 && n === 3 ? ' hi' : '';
      return `<div class="dp-row${hi}"><span>${c}</span><b>&times;${n}</b></div>`;
    }).join('');
    this.deckPanel.innerHTML = `
      <div class="dp-title">Deck Info</div>
      ${rows}
      <div class="dp-sep"></div>
      <div class="dp-row"><span>Court Deck</span><b>${view.courtDeckCount}</b></div>
      <div class="dp-row"><span>Royal Deck</span><b>${view.royalDeckCount}</b></div>
      <div class="dp-row"><span>Trash</span><b>${view.trash}</b></div>`;
  }

  /* ------------------------------------------------------------ events & animations */
  private processEvents(events: GameEvent[]) {
    // Group bank coin drops in the same batch into one tight cluster
    const bankDrops = events.filter((e) => e.type === 'coinDrop' && e.from === 'bank');
    const cluster = bankDrops.length ? this.randomCoinSpot() : null;
    let bankIdx = 0;

    events.forEach((ev, idx) => {
      switch (ev.type) {
        case 'turnStart':
          if (ev.player === this.view?.me) sound.play('turn');
          break;
        case 'declare': {
          this.curAction = ev.action;
          this.sayHTML(ev.action.actor, this.actionBubbleHTML(ev.action), true);
          sound.play(ev.action.type === 'useRoyal' || ev.action.type === 'buyRoyal' ? 'royal' : 'click');
          break;
        }
        case 'fizzle':
          this.say(ev.action.actor, ev.reason === 'handmaid' ? 'Blocked by Handmaid!' : 'Target already out!', true);
          sound.play('fizzle');
          break;
        case 'challenge':
          this.say(ev.challenger, 'Liar, challenge you', true);
          sound.play('challenge');
          if (ev.success) this.autoEmotes(ev.challenger, ev.challenged);
          else this.autoEmotes(ev.challenged, ev.challenger);
          break;
        case 'block':
          this.sayHTML(ev.blocker, `<span>Nah, I'll block with</span>${miniCardHTML(ev.claim)}`, true);
          sound.play('block');
          break;
        case 'blockStands':
          if (this.curAction) this.autoEmotes(ev.blocker, this.curAction.actor);
          break;
        case 'reveal': {
          const next = events[idx + 1];
          const isProven = next?.type === 'swapCard' && next.player === ev.player;
          if (isProven) {
            this.sayHTML(ev.player, `<span>Proved</span>${miniCardHTML(ev.card)}`, true);
          } else {
            this.dropFloorCard(ev.player, false, ev.card);
            sound.play('card');
          }
          break;
        }
        case 'lifeLost':
          this.pushKillNotice(ev.killer, ev.victim);
          this.autoEmotes(ev.killer, ev.victim);
          break;
        case 'coinPaid':
          if (ev.amount > 0) this.flyCoinsBetween(this.posOf(ev.player), { x: 47, y: 40 }, Math.min(ev.amount, 4));
          break;
        case 'coinTransfer':
          this.flyCoinsBetween(this.posOf(ev.from), this.posOf(ev.to), ev.amount);
          sound.play('coinPickup');
          this.autoEmotes(ev.to, ev.from);
          break;
        case 'coinDrop': {
          const origin = ev.from === 'bank' ? { x: 47, y: 42 } : this.posOf(ev.from);
          const dest = ev.from === 'bank' && cluster
            ? this.clusterOffset(cluster, bankIdx++, bankDrops.length)
            : this.randomCoinSpot();
          this.spawnFloorCoin(ev.coinId, ev.owner, origin.x, origin.y, true, dest);
          sound.play('coinDrop');
          break;
        }
        case 'coinCollect':
          this.animateCoinCollect(ev.coinId, ev.owner);
          sound.play('coinPickup');
          break;
        case 'cardMove': {
          const label = ev.from === 'court' ? `Draw ×${ev.count}`
            : ev.to === 'court' ? `Return ×${ev.count}`
            : ev.from === 'royal' ? 'Royal card' : 'Swap';
          const arc = ev.from === 'court' || ev.to === 'court' || ev.from === 'royal' ? 70 : (ev.from < ev.to ? 80 : -80);
          for (let k = 0; k < ev.count; k++) {
            this.launchCard(ev.from, ev.to, { royal: ev.kind === 'royal', arc, label: k === 0 ? label : undefined });
          }
          break;
        }
        case 'royalBought':
          sound.play('royal');
          break;
        case 'royalUsed': {
          this.dropFloorCard(ev.player, true, ev.card);
          if (ev.card === 'Guard' && ev.target) {
            const hit = events.some((e) => e.type === 'lifeLost' && e.killer === ev.player && e.victim === ev.target);
            const fizzled = events.some((e) => e.type === 'fizzle');
            if (!hit && !fizzled) this.autoEmotes(ev.target, ev.player);   // wrong guess: target gloats, guesser mopes
          }
          break;
        }
        case 'handmaidOn':
          sound.play('handmaid');
          break;
        case 'trash':
          this.pendingTrash++;
          this.launchCard(ev.owner, 'trash', {
            royal: ev.kind === 'royal', arc: 60, label: 'Trash',
            onLand: () => { this.pendingTrash--; this.addTrashCard(ev.kind === 'royal'); },
          });
          break;
        case 'eliminated':
          this.say(ev.player, 'Eliminated!', true);
          break;
        case 'gameOver':
          sound.play('win');
          break;
      }
    });
  }

  private posOf(id: string): { x: number; y: number } {
    return this.posById.get(id) ?? { x: 50, y: 80 };
  }

  /** Winner celebrates (jump), loser mopes (sad). Local-only visuals driven by shared events. */
  private autoEmotes(winner: string, loser: string) {
    if (winner === loser) return;
    window.setTimeout(() => {
      this.playEmote(winner, 1, false);
      this.playEmote(loser, 4, false);
    }, 350);
  }

  /** Life-loss news shown on the big projector screen (left side of the plaza). */
  private pushKillNotice(killerId: string, victimId: string) {
    const face = this.killFeed;
    const el = document.createElement('div');
    el.className = 'proj-item';
    el.innerHTML = `
      <div class="pj-row">${miniSlimeHTML(this.colorOf(killerId), this.nameOf(killerId))}${BUBBLE_ICONS.blackSword}${miniSlimeHTML(this.colorOf(victimId), this.nameOf(victimId))}</div>
      <div class="pj-cap"><b>${esc(this.nameOf(killerId))}</b> took a life from <b>${esc(this.nameOf(victimId))}</b></div>`;
    face.append(el);
    this.projCount++;
    face.dataset.n = String(this.projCount);
    window.setTimeout(() => {
      el.classList.add('out');
      window.setTimeout(() => {
        el.remove();
        this.projCount = Math.max(0, this.projCount - 1);
        face.dataset.n = String(this.projCount);
      }, 320);
    }, BUBBLE_MS);
  }

  /* ---- card flight animations (Web Animations API: arcs, stagger, landing ring + label) ---- */
  private fxSlot(step = 520): number {
    const now = Date.now();
    const start = Math.max(now, this.fxCursor);
    this.fxCursor = start + step;
    return start - now;
  }

  private anchorPx(ref: string): { x: number; y: number } {
    const ar = this.arena.getBoundingClientRect();
    const pick = ref === 'court' ? '#court' : ref === 'royal' ? '#royal' : ref === 'trash' ? '#trashZone' : '';
    const el = pick ? this.arena.querySelector<HTMLElement>(pick) : null;
    if (el) {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2 - ar.left, y: r.top + r.height * 0.5 - ar.top };
    }
    const p = this.livePosOf(ref);
    return { x: (p.x / 100) * ar.width, y: (p.y / 100) * ar.height };
  }

  private launchCard(from: string, to: string, o: { royal: boolean; arc: number; label?: string; onLand?: () => void }) {
    const delay = this.fxSlot();
    window.setTimeout(() => {
      const a = this.anchorPx(from), b = this.anchorPx(to);
      const el = document.createElement('div');
      el.className = 'fly-card' + (o.royal ? ' r' : '');
      el.style.left = a.x + 'px';
      el.style.top = a.y + 'px';
      this.arena.append(el);
      const dx = b.x - a.x, dy = b.y - a.y;
      const mx = dx / 2, my = dy / 2 - o.arc;
      const base = 'translate(-50%,-50%)';
      const anim = el.animate([
        { transform: `${base} translate(0,0) scale(.7) rotate(-10deg)`, opacity: 0 },
        { transform: `${base} translate(0,0) scale(1.05) rotate(-6deg)`, opacity: 1, offset: .14 },
        { transform: `${base} translate(${mx}px,${my}px) scale(1.55) rotate(7deg)`, opacity: 1, offset: .52 },
        { transform: `${base} translate(${dx}px,${dy}px) scale(1) rotate(0deg)`, opacity: 1, offset: .9 },
        { transform: `${base} translate(${dx}px,${dy}px) scale(.8) rotate(0deg)`, opacity: 0 },
      ], { duration: 1050, easing: 'cubic-bezier(.4,.1,.3,1)', fill: 'both' });
      sound.play('card');
      anim.onfinish = () => el.remove();
      window.setTimeout(() => {
        this.landFx(b, o.label);
        o.onLand?.();
      }, 900);
    }, delay);
  }

  private landFx(at: { x: number; y: number }, label?: string) {
    const ring = document.createElement('div');
    ring.className = 'fx-ring';
    ring.style.left = at.x + 'px';
    ring.style.top = at.y + 'px';
    this.arena.append(ring);
    window.setTimeout(() => ring.remove(), 650);
    if (label) {
      const t = document.createElement('div');
      t.className = 'fx-label';
      t.textContent = label;
      t.style.left = at.x + 'px';
      t.style.top = at.y + 'px';
      this.arena.append(t);
      window.setTimeout(() => t.remove(), 1500);
    }
  }

  private describeAction(a: ActionDecl): string {
    const t = a.target ? ` → ${this.nameOf(a.target)}` : '';
    switch (a.type) {
      case 'income': return 'Income (+1)';
      case 'foreignAid': return 'Foreign Aid (+2)';
      case 'tax': return 'Tax · Duke (+3)';
      case 'exchange': return 'Exchange · Ambassador';
      case 'coup': return `Coup${t}`;
      case 'assassinate': return `Assassinate${t}`;
      case 'steal': return `Steal · Captain${t}`;
      case 'buyRoyal': return 'Buy Royal (3)';
      case 'useRoyal':
        if (a.royal === 'Guard') return `Guard${t}: ${a.guess}?`;
        if (a.royal === 'Prince' && a.target === a.actor) return 'Prince (Self)';
        return `${a.royal}${t}`;
    }
  }

  private actionBubbleHTML(a: ActionDecl): string {
    const actorSlime = miniSlimeHTML(this.colorOf(a.actor), this.nameOf(a.actor));
    const targetSlime = a.target ? miniSlimeHTML(this.colorOf(a.target), this.nameOf(a.target)) : '';
    switch (a.type) {
      case 'income': return `${BUBBLE_ICONS.bank}${miniCoinsHTML(1)}`;
      case 'foreignAid': return `${BUBBLE_ICONS.bank}${miniCoinsHTML(2)}`;
      case 'coup': return `${miniCoinsHTML(7)}${BUBBLE_ICONS.whiteSword}${targetSlime}`;
      case 'tax': return `${miniCardHTML('Duke')}${miniCoinsHTML(3)}`;
      case 'assassinate': return `${miniCardHTML('Assassin')}${BUBBLE_ICONS.blackSword}${targetSlime}`;
      case 'steal': return `${miniCardHTML('Captain')}${BUBBLE_ICONS.begHand}${miniCoinsHTML(2)}`;
      case 'exchange': return `${miniCardHTML('Ambassador')}${miniCardBackHTML(false)}${BUBBLE_ICONS.swapArrows}${miniCardBackHTML(false)}`;
      case 'buyRoyal': return `${miniCoinsHTML(3)}${miniCardBackHTML(true)}`;
      case 'useRoyal':
        switch (a.royal!) {
          case 'Guard': return `${miniCardHTML('Guard')}${BUBBLE_ICONS.gun}${targetSlime}${a.guess ? miniCardHTML(a.guess) : ''}`;
          case 'Priest': return `${miniCardHTML('Priest')}${BUBBLE_ICONS.eye}${targetSlime}`;
          case 'Handmaid': return `${miniCardHTML('Handmaid')}${BUBBLE_ICONS.shield}${actorSlime}`;
          case 'Prince': return `${miniCardHTML('Prince')}${BUBBLE_ICONS.trash}${targetSlime || actorSlime}`;
          case 'King': return `${miniCardHTML('King')}${miniCardBackHTML(false)}${actorSlime}${BUBBLE_ICONS.swapArrows}${miniCardBackHTML(false)}${targetSlime}`;
        }
    }
  }

  /* ------------------------------------------------------------ bubbles, chat & emotes */
  private say(id: string, text: string, isAction: boolean) {
    this.sayHTML(id, esc(text), isAction);
  }

  private sayHTML(id: string, html: string, isAction: boolean) {
    const el = this.avatarById.get(id);
    if (!el) return;
    if (isAction && id === this.view?.me) {
      this.closeChat();
    }
    const old = el.querySelector('.bub:not(.typing)');
    if (old) old.remove();
    const prevT = this.bubTimers.get(id);
    if (prevT) clearTimeout(prevT);

    const b = document.createElement('div');
    b.className = 'bub' + (isAction ? ' act' : '');
    b.innerHTML = html;
    el.append(b);

    // Both chat and action bubbles lock chat for the local player while displayed
    if (id === this.view?.me) this.chatLocked = true;
    const t = window.setTimeout(() => {
      if (b.isConnected) b.remove();
      if (id === this.view?.me) this.chatLocked = false;
    }, BUBBLE_MS);
    this.bubTimers.set(id, t);
  }

  private playEmote(id: string, kind: EmoteKind, withSound = true) {
    const el = this.avatarById.get(id);
    if (!el) return;
    el.classList.remove('em-jump', 'em-taunt', 'em-spin', 'em-sad');
    void el.offsetWidth;
    el.classList.add(EMOTE_CLASS[kind]);
    if (withSound) sound.play(kind === 4 ? 'sad' : 'emote');
    const prev = this.emoteTimers.get(id);
    if (prev) clearTimeout(prev);
    this.emoteTimers.set(id, window.setTimeout(() => el.classList.remove(EMOTE_CLASS[kind]), EMOTE_MS[kind]));
  }

  private triggerLocalEmote(kind: EmoteKind) {
    const me = this.mePlayer();
    if (!me?.alive) return;
    this.playEmote(me.id, kind);
    this.send({ t: 'emote', kind });
  }

  private openChat() {
    const me = this.mePlayer();
    if (!me?.alive || this.typing || this.chatLocked) return;
    const el = this.avatarById.get(me.id);
    if (!el) return;
    this.typing = true;
    this.closeMenu();
    const old = el.querySelector('.bub');
    if (old) old.remove();

    const b = document.createElement('div');
    b.className = 'bub typing';
    b.innerHTML = '<input maxlength="16" placeholder="Chat (max 16)..." autocomplete="off">';
    b.onclick = (ev) => ev.stopPropagation();
    el.append(b);

    const inp = b.firstChild as HTMLInputElement;
    inp.focus();
    inp.onkeydown = (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { this.closeChat(); }
      else if (ev.key === 'Enter') {
        const txt = inp.value.trim().slice(0, 16);
        this.closeChat();
        if (txt) {
          this.say(me.id, txt, false);
          this.send({ t: 'chat', text: txt });
        }
      }
    };
    inp.onblur = () => this.closeChat();
  }

  private closeChat() {
    if (!this.typing) return;
    this.typing = false;
    const id = this.view?.me;
    const b = id ? this.avatarById.get(id)?.querySelector('.bub.typing') : null;
    if (b) b.remove();
  }

  private handleKeyDown(e: KeyboardEvent) {
    if (this.typing) return;
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    const k = e.key.toLowerCase();
    if (k === 'w' || k === 'a' || k === 's' || k === 'd' || k === 'arrowup' || k === 'arrowdown' || k === 'arrowleft' || k === 'arrowright') {
      sound.unlock();
      this.keys.add(k);
      this.touchTarget = null;
      return;
    }
    if (e.key === 'Escape') { this.closeMenu(); this.closeInspect(); return; }
    if (e.key === 'Enter') { e.preventDefault(); this.keys.clear(); this.openChat(); return; }
    if (e.key === '1') this.triggerLocalEmote(1);
    else if (e.key === '2') this.triggerLocalEmote(2);
    else if (e.key === '3') this.triggerLocalEmote(3);
    else if (e.key === '4') this.triggerLocalEmote(4);
  }

  private handleKeyUp(e: KeyboardEvent) {
    this.keys.delete(e.key.toLowerCase());
  }

  /* ------------------------------------------------------------ WASD movement & coins */
  private moveLoop(ts: number) {
    const dt = Math.min(0.05, Math.max(0, (ts - this.lastFrameTs) / 1000));
    this.lastFrameTs = ts;

    let dx = 0, dy = 0;
    if (!this.typing) {
      if (this.keys.has('a') || this.keys.has('arrowleft')) dx -= 1;
      if (this.keys.has('d') || this.keys.has('arrowright')) dx += 1;
      if (this.keys.has('w') || this.keys.has('arrowup')) dy -= 1;
      if (this.keys.has('s') || this.keys.has('arrowdown')) dy += 1;
    }

    const id = this.view?.me ?? this.room.you;
    const pos = this.posById.get(id);
    const speed = 26; // fixed moderate speed (% of arena per second)

    if (pos) {
      let moved = false;
      if (dx !== 0 || dy !== 0) {
        const len = Math.hypot(dx, dy);
        pos.x = Math.max(6, Math.min(84, pos.x + (dx / len) * speed * dt));
        pos.y = Math.max(40, Math.min(92, pos.y + (dy / len) * speed * dt));
        moved = true;
      } else if (this.touchTarget) {
        const tx = this.touchTarget.x - pos.x, ty = this.touchTarget.y - pos.y;
        const dist = Math.hypot(tx, ty);
        const step = speed * dt;
        if (dist <= step) {
          pos.x = this.touchTarget.x; pos.y = this.touchTarget.y;
          this.touchTarget = null;
        } else {
          pos.x += (tx / dist) * step; pos.y += (ty / dist) * step;
        }
        moved = true;
      }

      if (moved) {
        const el = this.avatarById.get(id);
        if (el) { el.style.left = pos.x + '%'; el.style.top = pos.y + '%'; }
        const now = Date.now();
        if (now - this.lastPosSent > 70) {
          this.lastPosSent = now;
          this.send({ t: 'pos', x: +pos.x.toFixed(1), y: +pos.y.toFixed(1) });
        }
        this.wasMoving = true;
      } else if (this.wasMoving) {
        this.wasMoving = false;
        this.send({ t: 'pos', x: +pos.x.toFixed(1), y: +pos.y.toFixed(1) });
      }
    }

    this.rafId = requestAnimationFrame((t) => this.moveLoop(t));
  }

  private randomCoinSpot() {
    for (let tries = 0; tries < 14; tries++) {
      const x = 15 + Math.random() * 62;
      const y = 50 + Math.random() * 35;
      if (Math.hypot(x - 47, y - 66) > 13) return { x, y };
    }
    return { x: 24 + Math.random() * 44, y: 80 + Math.random() * 6 };
  }

  private clusterOffset(center: { x: number; y: number }, idx: number, total: number) {
    if (total <= 1) return center;
    const ang = (idx / total) * Math.PI * 2 + 0.5;
    const rad = total === 2 ? 2.6 : 3.2;
    return {
      x: Math.max(10, Math.min(82, center.x + Math.cos(ang) * rad)),
      y: Math.max(46, Math.min(88, center.y + Math.sin(ang) * rad)),
    };
  }

  private spawnFloorCoin(
    coinId: number, owner: string, ox: number, oy: number,
    animateToss: boolean, customDest?: { x: number; y: number },
  ) {
    if (this.coinDoms.has(coinId)) return;
    const dest = customDest ?? this.randomCoinSpot();
    const el = document.createElement('i');
    el.className = 'coin' + (animateToss ? ' tossing' : '');
    el.style.setProperty('--halo', this.colorOf(owner));
    el.innerHTML = '<span class="coin-dot"></span>';
    if (animateToss) {
      el.style.left = ox + '%';
      el.style.top = oy + '%';
      this.arena.append(el);
      requestAnimationFrame(() => {
        el.style.left = dest.x + '%';
        el.style.top = dest.y + '%';
      });
      window.setTimeout(() => el.classList.remove('tossing'), 580);
    } else {
      el.style.left = dest.x + '%';
      el.style.top = dest.y + '%';
      this.arena.append(el);
    }
    this.coinDoms.set(coinId, {
      id: coinId, owner, x: dest.x, y: dest.y, el, collecting: false,
      readyAt: animateToss ? Date.now() + 420 : 0,
    });
  }

  private reconcileFloorCoins(view: GameView) {
    const liveIds = new Set(view.floorCoins.map((c) => c.id));
    for (const c of view.floorCoins) {
      if (!this.coinDoms.has(c.id)) this.spawnFloorCoin(c.id, c.owner, 47, 42, false);
    }
    for (const [id, dom] of this.coinDoms) {
      if (!liveIds.has(id) && !dom.collecting) {
        dom.el.remove();
        this.coinDoms.delete(id);
      }
    }
  }

  private animateCoinCollect(coinId: number, owner: string) {
    const dom = this.coinDoms.get(coinId);
    if (!dom) return;
    dom.collecting = true;
    dom.el.classList.remove('tossing');
    const pos = this.livePosOf(owner);
    dom.el.style.left = pos.x + '%';
    dom.el.style.top = pos.y + '%';
    window.setTimeout(() => {
      dom.el.remove();
      this.coinDoms.delete(coinId);
    }, 260);
  }

  /** Reads the slime's live interpolated visual position so passing through a coin picks it up. */
  private livePosOf(id: string): { x: number; y: number } {
    const el = this.avatarById.get(id);
    if (el) {
      const ar = this.arena.getBoundingClientRect();
      const sr = el.getBoundingClientRect();
      if (ar.width > 0 && ar.height > 0) {
        return {
          x: ((sr.left + sr.width / 2 - ar.left) / ar.width) * 100,
          y: ((sr.top + sr.height / 2 - ar.top) / ar.height) * 100,
        };
      }
    }
    return this.posById.get(id) ?? { x: 50, y: 80 };
  }

  private checkCoinPickup() {
    const me = this.mePlayer();
    if (!me?.alive) return;
    const now = Date.now();
    const pos = this.livePosOf(me.id);
    for (const dom of this.coinDoms.values()) {
      if (dom.owner === me.id && !dom.collecting && now >= dom.readyAt && Math.hypot(pos.x - dom.x, pos.y - dom.y) < 7.5) {
        dom.collecting = true;
        this.send({ t: 'cmd', cmd: { type: 'collect', coinId: dom.id } });
      }
    }
  }

  private flyCoinsBetween(from: { x: number; y: number }, to: { x: number; y: number }, count: number) {
    for (let k = 0; k < count; k++) {
      window.setTimeout(() => {
        const fc = document.createElement('i');
        fc.className = 'fly-coin';
        fc.style.left = from.x + '%';
        fc.style.top = from.y + '%';
        this.arena.append(fc);
        requestAnimationFrame(() => {
          fc.style.left = to.x + '%';
          fc.style.top = to.y + '%';
          fc.style.opacity = '0.2';
        });
        window.setTimeout(() => fc.remove(), 480);
      }, k * 85);
    }
  }

  /* ------------------------------------------------------------ floor cards & trash */
  private clampAndOffset(rawX: number, rawY: number) {
    let x = Math.max(9, Math.min(82, rawX));
    let y = Math.max(46, Math.min(88, rawY));
    const dx = x - 47, dy = y - 66;
    if (Math.hypot(dx, dy) < 12) {
      const ang = Math.atan2(dy || 1, dx || 1);
      x = Math.max(9, Math.min(82, 47 + Math.cos(ang) * 14));
      y = Math.max(46, Math.min(88, 66 + Math.sin(ang) * 14));
    }
    for (let tries = 0; tries < 8; tries++) {
      if (!this.floorCards.some((fc) => Math.hypot(fc.x - x, fc.y - y) < 5.5)) break;
      x = Math.max(9, Math.min(82, x + (Math.random() - 0.5) * 9));
      y = Math.max(46, Math.min(88, y + (Math.random() - 0.5) * 8));
    }
    return { x, y };
  }

  private dropFloorCard(ownerId: string, isRoyal: boolean, name: AnyCard) {
    const base = this.posById.get(ownerId) ?? { x: 50, y: 78 };
    const pos = this.clampAndOffset(base.x + (Math.random() - 0.5) * 4, base.y + 4);
    const f = document.createElement('div');
    f.className = 'fc' + (isRoyal ? ' r' : '');
    f.style.left = pos.x + '%';
    f.style.top = pos.y + '%';
    f.style.setProperty('--rot', ((Math.random() - 0.5) * 22).toFixed(1) + 'deg');
    f.innerHTML = cardArtSVG(name);
    f.onclick = (ev) => {
      ev.stopPropagation();
      this.closeMenu();
      if (this.activeFloorEl === f) { this.closeInspect(); return; }
      this.closeInspect();
      this.activeFloorEl = f;
      f.classList.add('inspected');
      const meta = CARD_META[name];
      this.inspectPop.innerHTML = `
        <div class="ip-name">${name}</div>
        <div class="ip-type">${meta.type}</div>
        <div class="ip-owner">Owner: <b>${esc(this.nameOf(ownerId))}</b></div>`;
      this.inspectPop.style.display = 'block';
      const r = this.arena.getBoundingClientRect();
      const fr = f.getBoundingClientRect();
      const left = Math.max(8, Math.min(fr.left - r.left + fr.width / 2 - this.inspectPop.offsetWidth / 2, r.width - this.inspectPop.offsetWidth - 8));
      const top = Math.max(8, fr.top - r.top - this.inspectPop.offsetHeight - 8);
      this.inspectPop.style.left = left + 'px';
      this.inspectPop.style.top = top + 'px';
    };
    this.arena.append(f);
    this.floorCards.push({ x: pos.x, y: pos.y, el: f });
  }

  private closeInspect() {
    this.inspectPop.style.display = 'none';
    if (this.activeFloorEl) { this.activeFloorEl.classList.remove('inspected'); this.activeFloorEl = null; }
  }

  private addTrashCard(isRoyal: boolean) {
    const tc = document.createElement('div');
    tc.className = 'trash-card' + (isRoyal ? ' r' : '');
    const tx = ((this.trashCount % 5) - 2) * 7 + (Math.random() - 0.5) * 5;
    const tr = (Math.random() - 0.5) * 56;
    tc.style.setProperty('--tx', tx.toFixed(1) + 'px');
    tc.style.setProperty('--tr', tr.toFixed(1) + 'deg');
    this.trashPile.append(tc);
    this.trashCount++;
  }

  private reconcileTrash(total: number) {
    while (this.trashCount + this.pendingTrash < total) this.addTrashCard(false);
  }

  /* ------------------------------------------------------------ action menus */
  private closeMenu() { this.menu.style.display = 'none'; }

  private openActionMenu(kind: 'bank' | 'court' | 'royal' | 'target' | 'self', targetId: string | null, ev: MouseEvent) {
    ev.stopPropagation();
    this.closeInspect();
    const v = this.view;
    if (!v) return;
    const myTurn = v.phase.kind === 'action' && v.phase.player === v.me;
    const me = this.mePlayer();
    if (!me?.alive) return;

    // Special case: clicking Royal Deck when empty always tells the player it's empty
    if (kind === 'royal' && v.royalDeckCount === 0) {
      this.menu.innerHTML = `<h2>Royal Deck</h2><p>No cards left to draw.</p><div class="row"><button id="no">Close</button></div>`;
      this.menu.querySelector<HTMLElement>('#no')!.onclick = () => this.closeMenu();
      this.positionMenu(ev);
      return;
    }

    if (!myTurn) return;

    interface Opt { t: string; d: string; action: Omit<ActionDecl, 'actor'>; off?: boolean; needGuess?: boolean }
    const heldRoyal = me.royal ?? [];
    const royalOpts = (...names: RoyalCard[]): Opt[] => names
      .filter((x) => heldRoyal.includes(x))
      .map((x) => ({
        t: `${x} (Royal)`,
        d: '1 card',
        action: x === 'Handmaid' ? { type: 'useRoyal', royal: x }
          : { type: 'useRoyal', royal: x, target: targetId ?? me.id },
        needGuess: x === 'Guard',
      }));

    const full = me.coins >= COIN_CAP;
    const target = targetId ? v.players.find((p) => p.id === targetId) : undefined;
    let title = '';
    let opts: Opt[] = [];

    if (kind === 'bank') {
      title = 'Bank';
      opts = [
        { t: 'Income', d: '+1 coin', action: { type: 'income' }, off: full },
        { t: 'Foreign Aid', d: '+2 coins', action: { type: 'foreignAid' }, off: full },
        { t: 'Tax (Duke)', d: '+3 coins', action: { type: 'tax' }, off: full },
      ];
    } else if (kind === 'court') {
      title = 'Court Deck';
      opts = [{ t: 'Exchange (Ambassador)', d: 'draw 2', action: { type: 'exchange' } }];
    } else if (kind === 'royal') {
      title = `Royal Deck (${v.royalDeckCount} left)`;
      opts = [{ t: 'Buy Royal Card', d: '3 coins', action: { type: 'buyRoyal', pick: 0 }, off: me.coins < 3 }];
    } else if (kind === 'target' && target) {
      title = `Target: ${target.name}${target.handmaid ? ' (Handmaid)' : ''}`;
      opts = [
        { t: 'Coup', d: '7 coins', action: { type: 'coup', target: target.id }, off: me.coins < 7 },
        { t: 'Assassinate (Assassin)', d: '3 coins', action: { type: 'assassinate', target: target.id }, off: me.coins < 3 },
        { t: 'Steal (Captain)', d: 'take 2', action: { type: 'steal', target: target.id }, off: full || target.coins < 2 },
        ...royalOpts('Guard', 'Priest', 'King', 'Prince'),
      ];
    } else if (kind === 'self') {
      title = 'Self Actions';
      opts = royalOpts('Handmaid', 'Prince');
    }

    this.menu.innerHTML = `<h2>${esc(title)}</h2>`;
    if (!opts.length) this.menu.insertAdjacentHTML('beforeend', '<p>No self-targeted Royal cards in hand.</p>');

    let selected: Opt | null = null;
    let guess: CoupCard | null = null;

    const guessBox = document.createElement('div');
    guessBox.className = 'guess-box';
    guessBox.style.display = 'none';
    guessBox.innerHTML = `<p>Guess character:</p><div class="guess-grid">${COUP_CARDS.map((c) => `<button type="button" class="gopt" data-c="${c}">${c}</button>`).join('')}</div>`;

    const syncOk = () => {
      const ok = this.menu.querySelector<HTMLButtonElement>('#ok');
      if (ok) ok.disabled = !selected || (!!selected.needGuess && !guess);
    };

    opts.forEach((o) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt';
      b.innerHTML = `<span>${o.t}</span><small>${o.d}</small>`;
      b.setAttribute('aria-pressed', 'false');
      b.disabled = !!o.off;
      b.onclick = () => {
        selected = o;
        guess = null;
        this.menu.querySelectorAll('.opt').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        guessBox.style.display = o.needGuess ? 'block' : 'none';
        guessBox.querySelectorAll('.gopt').forEach((x) => x.classList.remove('on'));
        this.clampMenuToArena();
        syncOk();
      };
      this.menu.append(b);
    });

    guessBox.querySelectorAll<HTMLElement>('.gopt').forEach((g) => {
      g.onclick = () => {
        guess = g.dataset.c as CoupCard;
        guessBox.querySelectorAll('.gopt').forEach((x) => x.classList.toggle('on', x === g));
        syncOk();
      };
    });
    this.menu.append(guessBox);

    if (kind === 'bank' && full) this.menu.insertAdjacentHTML('beforeend', '<p>Coins full (7/7). Spend coins or use another action.</p>');
    if (kind === 'target' && target?.handmaid) {
      this.menu.insertAdjacentHTML('beforeend', '<p class="warn">Target has Handmaid: your action will fizzle and still cost resources!</p>');
    }
    this.menu.insertAdjacentHTML('beforeend', '<div class="row"><button type="button" id="no">Cancel</button><button type="button" id="ok" class="go" disabled>Confirm</button></div>');

    this.menu.querySelector<HTMLElement>('#no')!.onclick = () => this.closeMenu();
    this.menu.querySelector<HTMLElement>('#ok')!.onclick = () => {
      if (!selected) return;
      const action = { ...selected.action, ...(selected.needGuess && guess ? { guess } : {}) };
      this.closeMenu();
      this.send({ t: 'cmd', cmd: { type: 'action', action } });
    };

    this.positionMenu(ev);
  }

  private positionMenu(ev: MouseEvent) {
    const r = this.arena.getBoundingClientRect();
    this.menu.style.display = 'block';
    this.menu.style.left = (ev.clientX - r.left + 10) + 'px';
    this.menu.style.top = (ev.clientY - r.top + 10) + 'px';
    this.clampMenuToArena();
  }

  private clampMenuToArena() {
    const r = this.arena.getBoundingClientRect();
    const curL = parseFloat(this.menu.style.left) || 8;
    const curT = parseFloat(this.menu.style.top) || 8;
    const left = Math.max(8, Math.min(curL, r.width - this.menu.offsetWidth - 8));
    const top = Math.max(8, Math.min(curT, r.height - this.menu.offsetHeight - 8));
    this.menu.style.left = left + 'px';
    this.menu.style.top = top + 'px';
  }

  /* ------------------------------------------------------------ status bar & phase modals */
  private renderStatusAndPhase(view: GameView) {
    const ph = view.phase;
    const meId = view.me;
    const key = JSON.stringify({
      k: ph.kind,
      p: 'player' in ph ? ph.player : 'actor' in ph ? ph.actor : '',
      el: 'eligible' in ph ? ph.eligible : [],
      ps: 'passed' in ph ? ph.passed : [],
      b: view.blocker,
      w: ph.kind === 'gameover' ? ph.winner : '',
    });

    // Status bar (always visible at top-center; enlarges during reaction phases)
    let label = '';
    let buttons = '';
    let isReactPhase = false;
    let myReact = false;

    if (ph.kind === 'action') {
      label = ph.player === meId ? 'Your turn — click Bank, Decks, or a Player' : `${esc(this.nameOf(ph.player))}'s turn`;
    } else if (ph.kind === 'react') {
      isReactPhase = true;
      const desc = view.action ? this.describeAction(view.action) : '';
      const actor = view.action ? this.nameOf(view.action.actor) : '';
      label = `${esc(actor)}: ${esc(desc)}`;
      if (ph.eligible.includes(meId)) {
        if (ph.passed.includes(meId)) buttons = `<span class="passed-tag">Passed — waiting…</span>`;
        else {
          myReact = true;
          const parts: string[] = [];
          if (ph.canChallenge) parts.push(`<button type="button" class="sbtn red" data-act="challenge">Challenge</button>`);
          for (const c of ph.blockOptions) parts.push(`<button type="button" class="sbtn gold" data-block="${c}">Block (${c})</button>`);
          parts.push(`<button type="button" class="sbtn" data-act="pass">Pass</button>`);
          buttons = parts.join('');
        }
      }
    } else if (ph.kind === 'challengeBlock') {
      isReactPhase = true;
      const blocker = view.blocker ? this.nameOf(view.blocker) : '';
      label = `${esc(blocker)} blocks as ${view.blockClaim}`;
      if (ph.eligible.includes(meId)) {
        if (ph.passed.includes(meId)) buttons = `<span class="passed-tag">Passed — waiting…</span>`;
        else {
          myReact = true;
          buttons = `<button type="button" class="sbtn red" data-act="challenge">Challenge Block</button><button type="button" class="sbtn" data-act="pass">Allow Block</button>`;
        }
      }
    } else if (ph.kind === 'lose') {
      label = ph.player === meId ? 'Choose a card to lose' : `${esc(this.nameOf(ph.player))} is losing a card…`;
    } else if (ph.kind === 'exchange') {
      label = ph.player === meId ? 'Choose cards to keep' : `${esc(this.nameOf(ph.player))} is exchanging cards…`;
    } else if (ph.kind === 'priest') {
      label = ph.actor === meId ? `Inspecting ${esc(this.nameOf(ph.target))}'s cards` : `${esc(this.nameOf(ph.actor))} is using Priest on ${esc(this.nameOf(ph.target))}…`;
    } else if (ph.kind === 'gameover') {
      label = ph.winner ? `${esc(this.nameOf(ph.winner))} wins!` : 'Game Over';
    }

    this.statusBar.classList.toggle('react-open', isReactPhase);
    this.statusBar.classList.toggle('my-react', myReact);
    this.statusBar.innerHTML = `<div class="st-top"><span class="st-text">${label}</span><span class="st-time" id="stTime"></span></div>${buttons ? `<div class="st-btns">${buttons}</div>` : ''}`;
    this.statusBar.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        this.send({ t: 'cmd', cmd: { type: b.dataset.act as 'challenge' | 'pass' } });
      };
    });
    this.statusBar.querySelectorAll<HTMLElement>('[data-block]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        this.send({ t: 'cmd', cmd: { type: 'block', as: b.dataset.block as CoupCard } });
      };
    });

    // Only rebuild phase modal when phase actually changed (preserves exchange selection!)
    if (key !== this.phaseKey) {
      this.phaseKey = key;
      this.exchangeSel.clear();
      if (this.modalTimer !== null) { clearTimeout(this.modalTimer); this.modalTimer = null; }
      // Let the card-draw animation finish before the Exchange picker covers the arena
      const wait = this.fxCursor + 700 - Date.now();
      if (view.phase.kind === 'exchange' && wait > 150) {
        this.phaseModal.className = 'phase-modal';
        this.phaseModal.innerHTML = '';
        this.modalTimer = window.setTimeout(() => {
          this.modalTimer = null;
          if (this.view && this.phaseKey === key) this.renderPhaseModal(this.view);
        }, wait);
      } else {
        this.renderPhaseModal(view);
      }
    }
    this.updateCountdowns();
  }

  private renderPhaseModal(view: GameView) {
    const ph = view.phase;
    const me = this.mePlayer();

    if (ph.kind === 'lose' && ph.player === view.me && me) {
      const cards = me.influence
        .map((inf, idx) => ({ inf, idx }))
        .filter((x) => !x.inf.revealed && x.inf.card);
      this.phaseModal.className = 'phase-modal open';
      this.phaseModal.innerHTML = `<div class="pm-box">
        <h2>Lose Influence</h2>
        <p>Click the card you want to reveal and lose. <b class="pm-cd"></b></p>
        <div class="pm-cards">${cards.map(({ inf, idx }) => `
          <button type="button" class="pm-card" data-idx="${idx}">
            ${cardArtSVG(inf.card!)}<span>${inf.card}</span>
          </button>`).join('')}
        </div>
      </div>`;
      this.phaseModal.querySelectorAll<HTMLElement>('.pm-card').forEach((b) => {
        b.onclick = () => this.send({ t: 'cmd', cmd: { type: 'lose', index: Number(b.dataset.idx) } });
      });
      return;
    }

    if (ph.kind === 'exchange' && ph.player === view.me && me) {
      const hidden = me.influence.filter((i) => !i.revealed && i.card).map((i) => i.card!);
      const offered = (ph.offered as (CoupCard | null)[]).filter((c): c is CoupCard => c !== null);
      const pool = [...hidden, ...offered];
      this.phaseModal.className = 'phase-modal open';
      this.phaseModal.innerHTML = `<div class="pm-box">
        <h2>Ambassador Exchange</h2>
        <p>Select <b>${ph.keepCount}</b> card(s) to keep. <b class="pm-cd"></b></p>
        <div class="pm-cards">${pool.map((c, idx) => `
          <button type="button" class="pm-card" data-idx="${idx}">
            ${cardArtSVG(c)}<span>${c}</span><small>${idx < hidden.length ? 'Held' : 'Drawn'}</small>
          </button>`).join('')}
        </div>
        <div class="row"><button type="button" class="go" id="exConfirm" disabled>Confirm Keep</button></div>
      </div>`;
      const okBtn = this.phaseModal.querySelector<HTMLButtonElement>('#exConfirm')!;
      this.phaseModal.querySelectorAll<HTMLElement>('.pm-card').forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.idx);
          if (this.exchangeSel.has(i)) this.exchangeSel.delete(i);
          else if (this.exchangeSel.size < ph.keepCount) this.exchangeSel.add(i);
          b.classList.toggle('sel', this.exchangeSel.has(i));
          okBtn.disabled = this.exchangeSel.size !== ph.keepCount;
        };
      });
      okBtn.onclick = () => {
        this.send({ t: 'cmd', cmd: { type: 'exchange', keep: [...this.exchangeSel].sort((a, b) => a - b) } });
      };
      return;
    }

    if (ph.kind === 'priest' && ph.actor === view.me) {
      const seen = (ph.seen as (CoupCard | null)[]).filter((c): c is CoupCard => c !== null);
      this.phaseModal.className = 'phase-modal open';
      this.phaseModal.innerHTML = `<div class="pm-box">
        <h2>Priest Vision</h2>
        <p>${esc(this.nameOf(ph.target))}'s hidden card(s) (private to you). <b class="pm-cd"></b></p>
        <div class="pm-cards">${seen.map((c) => `
          <div class="pm-card static">${cardArtSVG(c)}<span>${c}</span></div>`).join('')}
        </div>
        <div class="row"><button type="button" class="go" id="priestClose">Close</button></div>
      </div>`;
      this.phaseModal.querySelector<HTMLElement>('#priestClose')!.onclick = () => {
        this.send({ t: 'cmd', cmd: { type: 'closePriest' } });
      };
      return;
    }

    if (ph.kind === 'gameover') {
      const winName = ph.winner ? this.nameOf(ph.winner) : 'No one';
      const winColor = ph.winner ? this.colorOf(ph.winner) : '#E0B13C';
      this.phaseModal.className = 'phase-modal open';
      this.phaseModal.innerHTML = `<div class="pm-box win-box">
        <h2>Victory!</h2>
        <div class="win-slime">${slimeSVG(winColor)}</div>
        <div class="win-name">${esc(winName)}</div>
        <p>Returning to lobby in <b class="pm-cd">5s</b>…</p>
      </div>`;
      return;
    }

    this.phaseModal.className = 'phase-modal';
    this.phaseModal.innerHTML = '';
  }

  private updateCountdowns() {
    const v = this.view;
    if (!v) return;
    const ph = v.phase;
    const targetMs = ph.kind === 'gameover' ? ph.returnAt : ph.deadline;
    const left = Math.max(0, Math.ceil((targetMs - this.serverNow()) / 1000));
    const stTime = this.statusBar.querySelector<HTMLElement>('#stTime');
    if (stTime) {
      stTime.textContent = `${left}s`;
      stTime.classList.toggle('urgent', left <= 3 && ph.kind !== 'gameover');
    }
    const pmCd = this.phaseModal.querySelector<HTMLElement>('.pm-cd');
    if (pmCd) pmCd.textContent = `${left}s`;
  }
}

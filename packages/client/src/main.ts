import {
  PLAYER_COLORS, MAX_NAME,
  type GameEvent, type GameView, type RoomView, type ServerMsg, type Settings,
} from '@coup-royal/engine';
import { Arena } from './arena';
import { miniCardHTML, slimeSVG } from './art';
import { sound } from './audio';
import { Net, session } from './net';
import './style.css';

const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T;
const app = $('#app');

let room: RoomView | null = null;
let lastGame: { view: GameView; events: GameEvent[]; now: number } | null = null;
let arenaView: Arena | null = null;
let screen: 'menu' | 'lobby' | 'game' | '' = '';
let myToken = '';
let pendingCode = '';

const net = new Net(onMsg, (ok) => document.body.classList.toggle('offline', !ok));

function toast(t: string) {
  const e = $('#toast'); e.textContent = t; e.style.display = 'block';
  clearTimeout((toast as any).t); (toast as any).t = setTimeout(() => (e.style.display = 'none'), 2600);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/* ------------------------------------------------------------ messages */
function onMsg(m: ServerMsg) {
  switch (m.t) {
    case 'hello':
      myToken = m.token;
      session.set({ code: pendingCode || room?.code || '', token: m.token });
      break;
    case 'room':
      room = m.room;
      session.set({ code: room.code, token: myToken || session.get()?.token || '' });
      if (room.phase === 'lobby') lastGame = null;
      arenaView?.updateRoom(room);
      route();
      break;
    case 'game':
      lastGame = { view: m.view, events: m.events, now: m.now };
      if (screen === 'game' && arenaView) arenaView.updateGame(m.view, m.events, m.now);
      break;
    case 'pos':
      arenaView?.onRemotePos(m.id, m.x, m.y);
      break;
    case 'emote':
      arenaView?.onRemoteEmote(m.id, m.kind);
      break;
    case 'chat':
      arenaView?.onRemoteChat(m.id, m.text);
      break;
    case 'left':
      room = null; lastGame = null; session.clear(); route();
      break;
    case 'error':
      toast(m.msg);
      if (!room && session.get()) session.clear();
      break;
  }
}

function route() {
  const want: 'menu' | 'lobby' | 'game' = !room ? 'menu' : room.phase === 'lobby' ? 'lobby' : 'game';
  if (want !== screen) {
    if (screen === 'game') {
      arenaView?.destroy();
      arenaView = null;
      document.body.classList.remove('in-game');
    }
    screen = want;
    if (want === 'menu') buildMenu();
    else if (want === 'lobby') buildLobby();
    else {
      document.body.classList.add('in-game');
      arenaView = new Arena(app, room!, (msg) => net.send(msg));
      if (lastGame) arenaView.updateGame(lastGame.view, lastGame.events, lastGame.now);
    }
  }
  if (screen === 'lobby') updateLobby();
}

/* ------------------------------------------------------------ menu */
const ruleCard = (name: Parameters<typeof miniCardHTML>[0]) => `<span class="rule-card">${miniCardHTML(name)}</span>`;
const RULES = `
<h3>Goal</h3><p>Be the last player with at least one face-down character card. You start with 2 cards. Max 7 coins.</p>
<h3>Deck Composition</h3><p>3 players: 2 copies each · 5 players: 3 copies each · 4 players: 2 copies each + 3 random characters get a 3rd copy (shown in Deck Info).</p>
<h3>Actions</h3>
<table class="rules-tbl"><tr><th>Action</th><th>Cost</th><th>Effect</th><th>Blocked by</th></tr>
<tr><td>Income</td><td>0</td><td>+1</td><td>-</td></tr>
<tr><td>Foreign Aid</td><td>0</td><td>+2</td><td>${ruleCard('Duke')} Duke</td></tr>
<tr><td>Coup</td><td>7</td><td>Target loses a card</td><td>-</td></tr>
<tr><td>${ruleCard('Duke')} <b>Duke</b>: Tax</td><td>0</td><td>+3</td><td>-</td></tr>
<tr><td>${ruleCard('Assassin')} <b>Assassin</b>: Assassinate</td><td>3</td><td>Target loses a card</td><td>${ruleCard('Contessa')} Contessa</td></tr>
<tr><td>${ruleCard('Captain')} <b>Captain</b>: Steal</td><td>0</td><td>Take 2 coins</td><td>${ruleCard('Captain')} Captain, ${ruleCard('Ambassador')} Ambassador</td></tr>
<tr><td>${ruleCard('Ambassador')} <b>Ambassador</b>: Exchange</td><td>0</td><td>Draw 2, keep your life count</td><td>-</td></tr></table>
<h3>Royal Cards (buy for 3 coins, costs your turn, cannot be blocked or challenged)</h3>
<ul class="royal-rules"><li>${ruleCard('Guard')} <b>Guard</b>: guess a character; if the target holds it, they lose it.</li>
<li>${ruleCard('Priest')} <b>Priest</b>: privately inspect a target's hidden cards.</li>
<li>${ruleCard('Handmaid')} <b>Handmaid</b>: immune until your next turn. Targeting a Handmaid still spends resources and fizzles.</li>
<li>${ruleCard('Prince')} <b>Prince</b>: target (or self) trashes 1 hidden card and draws a replacement.</li>
<li>${ruleCard('King')} <b>King</b>: swap hidden cards with a target.</li></ul>
<h3>Controls</h3>
<ul><li><kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> (or tap ground on mobile): move your slime. <b>Left mouse / tap</b>: interact with Bank, Decks, Players, or inspect floor cards.</li>
<li><kbd>Enter</kbd>: open chat bubble (private while typing). <kbd>Esc</kbd> or empty <kbd>Enter</kbd>: close. <kbd>Enter</kbd> with text: send to everyone (max 16 chars).</li>
<li><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd>: emotes (jump, taunt, spin, sad). Winning a fight auto-celebrates (jump) and the loser auto-droops (sad).</li>
<li>Dropped coins: walk over your glowing coins to collect them, or they auto-collect after 10s.</li></ul>`;

function buildMenu() {
  app.innerHTML = `
  <div class="menuwrap">
    <div class="logo"><h1>COUP <b>ROYAL</b></h1><p>Bluff · Challenge · Royalty</p></div>
    <div class="slimes">${PLAYER_COLORS.slice(0, 5).map((c) => slimeSVG(c, '')).join('')}</div>
    <nav class="menu">
      <button class="btn big primary" id="bCreate">CREATE ROOM</button>
      <button class="btn big" id="bJoin">JOIN ROOM</button>
      <button class="btn big" id="bRules">RULE BOOK</button>
    </nav>
  </div>
  <div class="modal" id="mJoin"><form class="box" id="joinForm"><h2>Join room</h2>
    <p>Enter the 5-character room code.</p><input id="code" class="codein" maxlength="5" autocomplete="off" placeholder="_____">
    <div class="row"><button type="button" class="btn" data-close>CANCEL</button><button type="submit" class="btn primary">JOIN</button></div></form></div>
  <div class="modal" id="mRules"><div class="box wide"><h2>Rule Book</h2>${RULES}<div class="row"><button class="btn primary" data-close>GOT IT</button></div></div></div>`;

  const open = (id: string) => $(id).classList.add('open');
  app.querySelectorAll('.modal').forEach((m) => m.addEventListener('pointerdown', (e) => {
    if (e.target === m) m.classList.remove('open');
  }));
  app.querySelectorAll('[data-close]').forEach((b) => ((b as HTMLElement).onclick = () => (b as HTMLElement).closest('.modal')!.classList.remove('open')));
  $('#bCreate').onclick = () => { sound.unlock(); pendingCode = ''; net.send({ t: 'create' }); };
  $('#bJoin').onclick = () => { sound.unlock(); open('#mJoin'); setTimeout(() => $<HTMLInputElement>('#code').focus(), 30); };
  $('#bRules').onclick = () => open('#mRules');
  $('#joinForm').onsubmit = (e) => {
    e.preventDefault();
    const code = $<HTMLInputElement>('#code').value.trim().toUpperCase();
    if (code.length !== 5) return toast('Room code has 5 characters');
    pendingCode = code; net.send({ t: 'join', code });
  };
}

/* ------------------------------------------------------------ lobby */
let nameSynced = false;

function buildLobby() {
  app.innerHTML = `
  <div class="page">
    <header class="top"><h1>LOBBY</h1>
      <div class="code"><small>Room code</small><b id="roomCode"></b><button class="btn sm" id="copy">Copy</button></div>
      <span class="sp"></span><span id="count" class="bold"></span><button class="btn" id="leave">Leave</button></header>
    <div class="main">
      <section class="panel"><div class="panel-head"><h2>Players (3-5)</h2><button class="btn sm primary" id="addBotBtn" hidden>+ ADD BOT</button></div><div class="slots" id="slots"></div></section>
      <aside class="panel"><h2>Your character</h2>
        <div class="field"><label>Pick a slime</label><div class="swatches" id="swatches"></div></div>
        <div class="field"><label for="nameIn">Display name</label><input id="nameIn" maxlength="${MAX_NAME}" autocomplete="off" placeholder="Enter a name..."></div>
        <button class="btn ready" id="readyBtn">READY</button>
        <div class="actions"><button class="btn" id="settingsBtn" hidden>Room settings</button>
          <button class="btn start" id="startBtn" disabled>START</button><div class="hint" id="hint"></div></div>
      </aside>
    </div>
  </div>
  <div class="modal" id="mSet"><div class="box"><h2>Room settings</h2>
    <div class="set"><div class="lb">Slow Start<small>Everyone starts with 0 coins (default 2)</small></div><button class="tg" data-k="slowStart"></button></div>
    <div class="set"><div class="lb">Turn &amp; resolution timer<small>15-60 s</small></div><input type="range" min="15" max="60" data-k="turnTimerSec"><output></output></div>
    <div class="set"><div class="lb">Reaction &amp; Priest timer<small>5-60 s</small></div><input type="range" min="5" max="60" data-k="reactionTimerSec"><output></output></div>
    <div class="set"><div class="lb">Pass Voting<small>Reaction ends early when everyone passes</small></div><button class="tg" data-k="passVoting"></button></div>
    <div class="set"><div class="lb">Replace with Bot<small>Bot takes over disconnected players</small></div><button class="tg" data-k="botReplace"></button></div>
    <div class="row"><button class="btn primary" id="setClose">DONE</button></div></div></div>`;

  $('#copy').onclick = () => { navigator.clipboard?.writeText(room!.code); toast('Room code copied'); };
  $('#leave').onclick = () => net.send({ t: 'leave' });
  const nameIn = $<HTMLInputElement>('#nameIn');
  const sendName = () => { if (room && nameIn.value.trim()) net.send({ t: 'profile', name: nameIn.value }); };
  nameIn.onchange = sendName;
  nameIn.onkeydown = (e) => { if (e.key === 'Enter') { sendName(); nameIn.blur(); } };
  $('#readyBtn').onclick = () => {
    sound.unlock();
    const me = room!.players.find((p) => p.id === room!.you)!;
    if (!me.ready) sendName();
    net.send({ t: 'ready', ready: !me.ready });
  };
  $('#startBtn').onclick = () => { sound.unlock(); net.send({ t: 'start' }); };
  $('#addBotBtn').onclick = () => { sound.unlock(); net.send({ t: 'addBot' }); };
  $('#settingsBtn').onclick = () => $('#mSet').classList.add('open');
  $('#setClose').onclick = () => $('#mSet').classList.remove('open');
  $('#mSet').addEventListener('pointerdown', (e) => { if (e.target === $('#mSet')) $('#mSet').classList.remove('open'); });
  app.querySelectorAll<HTMLElement>('.tg').forEach((b) => (b.onclick = () => net.send({ t: 'settings', settings: { [b.dataset.k!]: b.getAttribute('aria-pressed') !== 'true' } })));
  app.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((r) => (r.oninput = () => {
    r.nextElementSibling!.textContent = r.value + 's';
  }, r.onchange = () => net.send({ t: 'settings', settings: { [r.dataset.k!]: +r.value } as Partial<Settings> })));
  nameIn.value = ''; nameSynced = false;
}

function updateLobby() {
  const r = room!;
  const me = r.players.find((p) => p.id === r.you)!;
  const isHost = me.host;
  $('#roomCode').textContent = r.code;
  $('#count').textContent = `${r.players.length}/5 players`;
  const nameIn = $<HTMLInputElement>('#nameIn');
  if (!nameSynced || document.activeElement !== nameIn) { if (!nameSynced) nameIn.value = me.name; nameSynced = true; }
  nameIn.disabled = me.ready;

  let h = '';
  for (let i = 0; i < 5; i++) {
    const p = r.players[i];
    if (!p) { h += `<div class="pslot empty">Waiting for players…${i < 3 ? ' (3 needed)' : ''}</div>`; continue; }
    h += `<div class="pslot${p.id === r.you ? ' me' : ''}${p.connected ? '' : ' off'}">${slimeSVG(p.color, '')}
      <div class="pname"><span>${esc(p.name)}</span>${p.host ? '<i class="tag">HOST</i>' : ''}${p.id === r.you ? '<i class="tag you">YOU</i>' : ''}${p.bot ? '<i class="tag bot">BOT</i>' : ''}</div>
      <span class="state${p.ready ? ' ok' : ''}">${p.ready ? 'READY' : 'NOT READY'}</span>${isHost && p.bot ? `<button class="btn sm kick" data-rm-bot="${p.id}" title="Remove bot">×</button>` : ''}</div>`;
  }
  $('#slots').innerHTML = h;
  app.querySelectorAll<HTMLElement>('[data-rm-bot]').forEach((b) => (b.onclick = () => net.send({ t: 'removeBot', id: b.dataset.rmBot! })));
  const addBotBtn = $<HTMLButtonElement>('#addBotBtn');
  addBotBtn.hidden = !isHost;
  addBotBtn.disabled = r.players.length >= 5;

  const taken = new Set(r.players.filter((p) => p.id !== r.you).map((p) => p.color));
  $('#swatches').innerHTML = PLAYER_COLORS.map((c) =>
    `<button class="sw" data-c="${c}" aria-pressed="${me.color === c}" ${taken.has(c) || me.ready ? 'disabled' : ''}>${slimeSVG(c, '')}</button>`).join('');
  app.querySelectorAll<HTMLElement>('.sw').forEach((b) => (b.onclick = () => net.send({ t: 'profile', color: b.dataset.c })));

  const rb = $('#readyBtn');
  rb.textContent = me.ready ? 'CANCEL READY' : 'READY'; rb.classList.toggle('on', me.ready);

  const allReady = r.players.length >= 3 && r.players.every((p) => p.ready && p.connected);
  const st = $<HTMLButtonElement>('#startBtn');
  $('#settingsBtn').hidden = !isHost;
  st.hidden = !isHost; st.disabled = !allReady; st.classList.toggle('lit', allReady);
  $('#hint').textContent = !isHost ? (allReady ? 'Waiting for the host to start…' : 'Waiting for everyone to get ready…')
    : r.players.length < 3 ? 'Need at least 3 players.' : allReady ? 'Everyone is ready!' : `Waiting for ${r.players.filter((p) => !p.ready).length} player(s)…`;

  const s = r.settings;
  app.querySelectorAll<HTMLElement>('.tg').forEach((b) => b.setAttribute('aria-pressed', String((s as any)[b.dataset.k!])));
  app.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((x) => {
    x.value = String((s as any)[x.dataset.k!]); x.nextElementSibling!.textContent = x.value + 's';
  });
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && screen !== 'game') {
    document.querySelectorAll('.modal.open').forEach((m) => m.classList.remove('open'));
  }
});

route();


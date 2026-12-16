import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMsg } from '@coup-royal/engine';
import { Hub, type Conn } from './rooms';

const PORT = Number(process.env.PORT ?? 8787);
const hub = new Hub();

const http = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Coup Royal server OK');
});
const wss = new WebSocketServer({ server: http });

const alive = new WeakMap<WebSocket, boolean>();

wss.on('connection', (ws: WebSocket) => {
  alive.set(ws, true);
  ws.on('pong', () => alive.set(ws, true));
  ws.on('error', (err) => console.error('WS error:', err));

  const conn: Conn = { send: (m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); } };
  ws.on('message', (raw) => {
    let msg: ClientMsg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    try { hub.handle(conn, msg); } catch (e) { console.error(e); conn.send({ t: 'error', msg: 'Server error' }); }
  });
  ws.on('close', () => hub.disconnect(conn));
});

// Keep-alive ping every 25s so Render's reverse proxy does not drop idle WebSocket connections.
setInterval(() => {
  for (const ws of wss.clients) {
    if (alive.get(ws) === false) { ws.terminate(); continue; }
    alive.set(ws, false);
    ws.ping();
  }
}, 25_000);

setInterval(() => hub.tick(), 200);
http.listen(PORT, '0.0.0.0', () => console.log(`Coup Royal server listening on :${PORT}`));

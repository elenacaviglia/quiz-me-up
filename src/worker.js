// Quiz me up on Cloudflare: one Worker for the web addresses, one Durable Object per room.
import { DurableObject } from 'cloudflare:workers';
import { Game } from './engine.js';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';          // no I or O, they look like 1 and 0
const DAY = 24 * 60 * 60 * 1000;
const KEEP_UNFINISHED = 30 * DAY, KEEP_OTHER = 2 * DAY; // how long a room stays after the last visit

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      for (let tries = 0; tries < 8; tries++) {
        const code = [...crypto.getRandomValues(new Uint8Array(4))].map(n => LETTERS[n % LETTERS.length]).join('');
        const key = await env.ROOMS.get(env.ROOMS.idFromName(code)).open();
        if (key) return Response.json({ code, key });
      }
      return Response.json({ error: 'busy' }, { status: 503 });
    }

    const room = url.pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z]{4})$/);
    if (room) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(request);
    }

    return Response.redirect(url.origin + '/', 302);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // The room is saved after every change, so a restart in mid-game loses nothing.
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get(['game', 'quiz']);
      if (!saved.has('game')) return;
      this.touched = saved.get('game').touched ?? Date.now();
      this.game = new Game({ ...saved.get('game'), quiz: saved.get('quiz') ?? null });
      this.savedQuiz = this.game.s.quiz;
      const here = new Set(ctx.getWebSockets().map(ws => ws.deserializeAttachment()));
      for (const p of this.game.s.players) this.game.setOnline(p.token, here.has(p.token), Date.now());
      this.schedule();
    });
  }

  // Makes a new room and returns the host's key, or null if this code is in use.
  async open() {
    if (this.game) return null;
    const key = crypto.randomUUID();
    this.game = Game.create(key);
    await this.save();
    return key;
  }

  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (!this.game) { ws.send('{"t":"gone"}'); ws.close(4004, 'no such room'); return; }
    const now = Date.now();
    let token = ws.deserializeAttachment();
    if (m.t === 'hello') {
      if (typeof m.token !== 'string' || !/^[\w-]{16,64}$/.test(m.token)) return;
      token = m.token;
      ws.serializeAttachment(token);
      this.game.setOnline(token, true, now);
      this.game.tick(now);
    } else {
      if (!token) return;
      const error = this.game.handle(token, m, now);
      if (error) { ws.send(JSON.stringify({ t: 'error', n: m.n, error })); return; }
    }
    this.broadcast();
    // Every command is confirmed by its number, so a phone knows when to send one again.
    if (m.n) ws.send(JSON.stringify({ t: 'ok', n: m.n }));
    this.schedule();
    await this.save();
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch { /* already closed */ }
    const token = ws.deserializeAttachment();
    if (!this.game || !token) return;
    const elsewhere = this.ctx.getWebSockets().some(o => o !== ws && o.readyState === 1 && o.deserializeAttachment() === token);
    if (elsewhere) return;
    this.game.setOnline(token, false, Date.now());
    await this.changed();
  }
  webSocketError(ws) { return this.webSocketClose(ws); }

  async changed() {
    this.broadcast();
    this.schedule();
    await this.save();
  }

  broadcast() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const token = ws.deserializeAttachment();
      if (!token || ws.readyState !== 1) continue;
      try { ws.send(JSON.stringify(this.game.view(token, now))); } catch { /* the phone just left */ }
    }
  }

  schedule() {
    clearTimeout(this.timer);
    const now = Date.now(), at = this.game.wakeAt(now);
    if (at) this.timer = setTimeout(() => this.wake(), at - now);
  }

  async wake() {
    this.game.tick(Date.now());
    await this.changed();
  }

  async save() {
    const { quiz, ...rest } = this.game.s;
    if (quiz !== this.savedQuiz) {
      this.savedQuiz = quiz;
      if (quiz) this.ctx.storage.put('quiz', quiz); else this.ctx.storage.delete('quiz');
    }
    const now = Date.now(), at = this.game.wakeAt(now);
    this.touched = now;
    this.ctx.storage.put('game', { ...rest, touched: now });
    // The alarm is a safety net if the room restarts while a timer is running, and the clean-up.
    await this.ctx.storage.setAlarm(at ? at + 2000 : now + this.keep);
  }

  get keep() { return this.game.running ? KEEP_UNFINISHED : KEEP_OTHER; }

  async alarm() {
    if (!this.game) return;
    if (this.ctx.getWebSockets().length || this.game.timed && !this.game.s.paused) return this.wake();
    const eraseAt = this.touched + this.keep;
    if (Date.now() < eraseAt) return this.ctx.storage.setAlarm(eraseAt);
    this.game = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}

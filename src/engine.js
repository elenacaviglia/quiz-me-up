// Quiz me up: the rules of the game. No network code here, so the same file runs
// inside the Cloudflare room and in the tests.

export const GROUP = 5;               // questions in a round
export const SECONDS = [20, 30, 40, 60];
export const CHOICE_MS = 20_000;      // time to choose whether to play a round
export const READY_MS = 3_000;        // "get ready" before each question
export const GRACE_MS = 400;          // lets an answer sent at the last instant arrive
export const DROP_MS = 5_000;         // a phone that drops off is waited for this long
export const HOST_GONE_MS = 30_000;   // then someone else gets the host's buttons
export const MAX_PLAYERS = 50;
export const MAX_QUESTIONS = 300;

export const ANIMALS = ('mallard giraffe lion leopard tiger elephant zebra rhino hippo camel ' +
  'kangaroo koala panda bear polarbear sloth otter raccoon fox wolf dog cat rabbit mouse hedgehog ' +
  'beaver cow pig llama deer moose horse monkey gorilla bat eagle owl parrot flamingo peacock swan ' +
  'penguin rooster frog crocodile turtle whale dolphin shark octopus').split(' ');

const POINTS = 10, FAST = 5, HALF = 2;

// Points for one question. `answers` is {playerId: {c, ms}}. Speed is ranked among the
// correct answers only: fewer than 25% of them were faster than you = 5 extra points,
// fewer than 50% = 2. Equal times get equal points.
export function score(answers, correct, bonus) {
  const times = Object.values(answers).filter(a => a.c === correct).map(a => a.ms);
  const out = {};
  for (const [id, a] of Object.entries(answers)) {
    const ok = a.c === correct;
    const ahead = times.filter(t => t < a.ms).length / times.length;
    out[id] = { c: a.c, ms: a.ms, p: ok ? POINTS : 0, b: ok && bonus ? (ahead < .25 ? FAST : ahead < .5 ? HALF : 0) : 0 };
  }
  return out;
}

// Returns a clean copy of an uploaded quiz, or null if it is not one.
export function cleanQuiz(m) {
  if (!m || !Array.isArray(m.qs) || !m.qs.length || m.qs.length > MAX_QUESTIONS) return null;
  const qs = [];
  for (const x of m.qs) {
    if (!x || typeof x.q !== 'string' || !Array.isArray(x.o) || x.o.length !== 4) return null;
    const q = x.q.trim(), o = x.o.map(s => String(s ?? '').trim());
    if (!q || q.length > 1000 || o.some(s => s.length > 400) || o.filter(Boolean).length < 2) return null;
    if (![0, 1, 2, 3].includes(x.c) || !o[x.c]) return null;
    qs.push({ q, o, c: x.c });
  }
  return { name: String(m.name ?? '').slice(0, 80), qs };
}

export class Game {
  constructor(state) { this.s = state; }

  static create(hostToken) {
    return new Game({
      host: hostToken, phase: 'lobby', nextId: 1, players: [], quiz: null,
      settings: { secs: 30, bonus: true, mode: 'all' },
      i: 0, part: [], choices: {}, answers: {}, openedAt: 0, endsAt: 0, skipped: null, log: [], frozenAt: null,
    });
  }

  player(token) { return this.s.players.find(p => p.token === token); }
  get running() { return this.s.phase !== 'lobby' && this.s.phase !== 'final'; }

  /* ---- what players send ---- */

  // Returns an error code, or undefined when all is well.
  handle(token, m, now) {
    const s = this.s, me = this.player(token), host = s.host === token;
    switch (m.t) {
      case 'join': {
        const name = String(m.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);
        if (!name) return 'name';
        if (!ANIMALS.includes(m.animal)) return 'animal';
        const others = s.players.filter(p => p !== me);
        if (others.some(p => p.name.toLowerCase() === name.toLowerCase())) return 'nameTaken';
        if (others.some(p => p.animal === m.animal)) return 'animalTaken';
        if (me) { if (s.phase === 'lobby') Object.assign(me, { name, animal: m.animal }); return; }
        if (s.players.length >= MAX_PLAYERS) return 'full';
        s.players.push({ id: s.nextId++, token, name, animal: m.animal, online: true, goneAt: 0 });
        this.#thaw(now);
        return;
      }
      case 'settings':
        if (!host || s.phase !== 'lobby') return;
        if (SECONDS.includes(m.secs)) s.settings.secs = m.secs;
        if (typeof m.bonus === 'boolean') s.settings.bonus = m.bonus;
        if (m.mode === 'all' || m.mode === 'groups') s.settings.mode = m.mode;
        return;
      case 'quiz': {
        if (!host || s.phase !== 'lobby') return;
        const quiz = cleanQuiz(m);
        if (!quiz) return 'quiz';
        s.quiz = quiz;
        return;
      }
      case 'kick':
        if (host && s.phase === 'lobby') s.players = s.players.filter(p => p.id !== m.id || p.token === s.host);
        return;
      case 'start':
        if (!host || s.phase !== 'lobby' || !s.quiz || !me) return;
        s.i = 0; s.log = []; s.skipped = null;
        this.#beginAt(now);
        return;
      case 'choose':
        if (s.phase === 'choice' && me && typeof m.in === 'boolean') { s.choices[me.id] = m.in; this.tick(now); }
        return;
      case 'answer': {
        // The time that counts is the one on the room's clock, from the moment the question opened.
        if (s.phase !== 'question' || m.i !== s.i || !me || !s.part.includes(me.id) || s.answers[me.id]) return;
        if (![0, 1, 2, 3].includes(m.c) || !s.quiz.qs[s.i].o[m.c] || now > s.endsAt + GRACE_MS) return;
        s.answers[me.id] = { c: m.c, ms: Math.max(0, Math.min(now - s.openedAt, s.settings.secs * 1000)) };
        this.tick(now);
        return;
      }
      case 'next':
        if (host && s.phase === 'reveal' && m.i === s.i) { s.i++; this.#beginAt(now); }
        return;
      case 'end':
        if (host && this.running) s.phase = 'final';
        return;
      case 'again':
        if (host && s.phase === 'final') Object.assign(s, { phase: 'lobby', quiz: null, log: [], i: 0, skipped: null });
        return;
    }
  }

  setOnline(token, online, now) {
    const s = this.s, p = this.player(token);
    if (p && p.online !== online) { p.online = online; if (!online) p.goneAt = now; }
    if (!p) return;
    // If every phone drops at once (the wi-fi restarts, say) the clock stops until one is back.
    if (!s.players.some(x => x.online)) s.frozenAt ??= now;
    else this.#thaw(now);
  }

  #thaw(now) {
    const s = this.s;
    if (s.frozenAt == null) return;
    const d = now - s.frozenAt;
    s.openedAt += d; s.endsAt += d; s.frozenAt = null;
  }

  /* ---- the clock ---- */

  // Moves the game on if time is up or if everyone has done their part.
  tick(now) {
    const s = this.s;
    if (s.frozenAt != null) return;
    if (this.running) {
      const h = this.player(s.host);
      if (h && !h.online && now - h.goneAt >= HOST_GONE_MS) {
        const next = s.players.find(p => p.online);
        if (next) s.host = next.token;
      }
    }
    if (s.phase === 'choice' && (now >= s.endsAt || this.#allDone(s.players, s.choices, now))) {
      s.part = s.players.filter(p => s.choices[p.id] === true).map(p => p.id);
      if (s.part.length) this.#ready(now);
      else {
        const to = Math.min(s.i + GROUP, s.quiz.qs.length);
        s.skipped = { from: s.i + 1, to };
        s.i = to;
        this.#beginAt(now);
      }
    } else if (s.phase === 'ready' && now >= s.endsAt) {
      if (s.settings.mode === 'all') s.part = s.players.map(p => p.id);
      Object.assign(s, { phase: 'question', answers: {}, openedAt: now, endsAt: now + s.settings.secs * 1000 });
    } else if (s.phase === 'question' &&
      (now >= s.endsAt + GRACE_MS || this.#allDone(s.players.filter(p => s.part.includes(p.id)), s.answers, now))) {
      s.log.push({ i: s.i, part: s.part, a: score(s.answers, s.quiz.qs[s.i].c, s.settings.bonus) });
      s.phase = 'reveal';
    }
  }

  // When tick() has to be called next, or null.
  wakeAt(now) {
    const s = this.s;
    if (!this.running || s.frozenAt != null) return null;
    const t = [];
    if (s.phase === 'question') t.push(s.endsAt + GRACE_MS);
    else if (s.phase !== 'reveal') t.push(s.endsAt);
    for (const p of s.players) if (!p.online) {
      t.push(p.goneAt + DROP_MS);
      if (p.token === s.host) t.push(p.goneAt + HOST_GONE_MS);
    }
    const future = t.filter(x => x > now);
    return future.length ? Math.min(...future) : null;
  }

  #allDone(players, done, now) {
    const here = players.filter(p => p.online || now - p.goneAt < DROP_MS);
    return here.length > 0 && here.every(p => p.id in done);
  }

  #beginAt(now) {
    const s = this.s;
    if (s.i >= s.quiz.qs.length) { s.phase = 'final'; return; }
    if (s.settings.mode === 'groups' && s.i % GROUP === 0)
      Object.assign(s, { phase: 'choice', choices: {}, part: [], endsAt: now + CHOICE_MS });
    else this.#ready(now);
  }

  #ready(now) { Object.assign(this.s, { phase: 'ready', skipped: null, endsAt: now + READY_MS }); }

  /* ---- what each phone is shown ---- */

  // In rounds mode a player's score is the average over the questions they took part in.
  standings() {
    const s = this.s, byAvg = s.settings.mode === 'groups';
    const rows = s.players.map(p => {
      let total = 0, played = 0, right = 0;
      for (const r of s.log) if (r.part.includes(p.id)) {
        played++;
        const a = r.a[p.id];
        if (a) { total += a.p + a.b; if (a.p) right++; }
      }
      const value = byAvg ? (played ? total / played : null) : total;
      return { id: p.id, total, played, right, value };
    });
    rows.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    rows.forEach((r, k) => { r.rank = k && rows[k - 1].value === r.value ? rows[k - 1].rank : k + 1; });
    return rows;
  }

  // The right answers leave the room only in `reveal` (after a question closes) and in the
  // final review. This holds for the host too, and people sitting a round out get none of it.
  view(token, now) {
    const s = this.s, me = this.player(token), id = me?.id ?? null;
    const isIn = id != null && s.part.includes(id);
    const v = {
      t: 'view', now, phase: s.phase, settings: s.settings, me: id, host: s.host === token,
      hostId: this.player(s.host)?.id ?? null,
      players: s.players.map(p => ({ id: p.id, name: p.name, animal: p.animal, online: p.online })),
      quiz: s.quiz && { name: s.quiz.name, count: s.quiz.qs.length },
    };
    if (s.phase === 'lobby') return v;
    v.i = s.i;
    v.standings = this.standings();
    if (this.running) {
      const g = Math.floor(s.i / GROUP) * GROUP;
      v.group = { from: g + 1, to: Math.min(g + GROUP, s.quiz.qs.length) };
      v.endsAt = s.endsAt; v.part = s.part; v.in = isIn; v.skipped = s.skipped;
    }
    if (s.phase === 'choice') { v.chosen = Object.keys(s.choices).map(Number); v.choice = s.choices[id] ?? null; }
    if (s.phase === 'question') v.answered = Object.keys(s.answers).map(Number);
    if (isIn && (s.phase === 'question' || s.phase === 'reveal')) {
      const { q, o, c } = s.quiz.qs[s.i];
      v.q = { q, o };
      v.mine = s.answers[id] ?? null;
      if (s.phase === 'reveal') v.reveal = { correct: c, a: s.log.at(-1).a };
    }
    if (s.phase === 'final' && me) v.review = s.log.filter(r => r.part.includes(id)).map(r => {
      const { q, o, c } = s.quiz.qs[r.i];
      return { n: r.i + 1, q, right: o[c], mine: r.a[id] ? { ...r.a[id], text: o[r.a[id].c] } : null };
    });
    return v;
  }
}

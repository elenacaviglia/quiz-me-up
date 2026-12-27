// Quiz me up: the rules of the game. No network code here, so the same file runs
// inside the Cloudflare room and in the tests.

export const GROUP = 5;               // questions in a round
export const SECONDS = [20, 30, 40, 60];
export const CHOICE_MS = 20_000;      // time to choose whether to play a round
export const READY_MS = 3_000;        // "get ready" before each question
export const GRACE_MS = 400;          // lets an answer sent at the last instant arrive
export const DROP_MS = 5_000;         // a phone that drops off is waited for this long
export const AWAY_MS = 10_000;        // host, or most players, gone this long: the quiz pauses itself
export const TAKEOVER_MS = 60_000;    // after this the others are offered the host's buttons
export const MAX_PLAYERS = 90;        // one per animal
export const MAX_QUESTIONS = 300;

export const ANIMALS = ('mallard giraffe lion leopard tiger elephant zebra rhino hippo camel ' +
  'kangaroo koala panda bear polarbear sloth otter raccoon fox wolf dog cat rabbit mouse hedgehog ' +
  'beaver cow pig llama deer moose horse monkey gorilla bat eagle owl parrot flamingo peacock swan ' +
  'penguin rooster frog crocodile turtle whale dolphin shark octopus ' +
  'hamster skunk badger bison ox buffalo boar ram sheep goat donkey orangutan squirrel rat poodle turkey ' +
  'chick goose dodo lizard snake trex brontosaurus mammoth seal lobster crab shrimp squid tropicalfish ' +
  'pufferfish jellyfish snail butterfly caterpillar ant bee ladybug beetle cricket').split(' ');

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
  constructor(state) {
    // paused: null or {at, why}. leadIn: end of the short countdown after a pause in mid-question.
    // here: players the room counts on; if most of them vanish, the quiz pauses itself.
    this.s = { paused: null, leadIn: null, here: state.players.map(p => p.id), ...state };
    if (this.s.frozenAt != null) this.s.paused = { at: this.s.frozenAt, why: 'away' };   // rooms saved by the first version
    delete this.s.frozenAt;
  }

  static create(hostToken) {
    return new Game({
      host: hostToken, phase: 'lobby', nextId: 1, players: [], quiz: null,
      settings: { secs: 30, bonus: true, mode: 'all' },
      i: 0, part: [], choices: {}, answers: {}, openedAt: 0, endsAt: 0, skipped: null, log: [],
    });
  }

  player(token) { return this.s.players.find(p => p.token === token); }
  get running() { return this.s.phase !== 'lobby' && this.s.phase !== 'final'; }
  get timed() { return this.running && this.s.phase !== 'reveal'; }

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
        s.players.push({ id: s.nextId, token, name, animal: m.animal, online: true, goneAt: 0 });
        s.here.push(s.nextId++);
        return;
      }
      case 'reclaim': {
        // Someone back on another phone or browser takes up their own place again.
        const p = s.players.find(x => x.id === m.id);
        if (me || !p) return;
        if (p.online) return 'back';
        if (s.host === p.token) s.host = token;
        p.token = token;
        this.setOnline(token, true, now);
        return;
      }
      case 'handover': {
        const p = s.players.find(x => x.id === m.id);
        if (host && p) s.host = p.token;
        return;
      }
      case 'takeover': {
        const h = this.player(s.host);
        if (me && (!h || (!h.online && now - h.goneAt >= TAKEOVER_MS))) s.host = token;
        return;
      }
      case 'pause':
        if (host && this.running && !s.paused) this.#pause(Math.max(now, s.leadIn ?? 0), 'host');
        return;
      case 'resume':
        if (host && s.paused) this.#resume(now);
        return;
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
        s.i = 0; s.log = []; s.skipped = null; s.here = s.players.filter(p => p.online).map(p => p.id);
        this.#beginAt(now);
        return;
      case 'choose':
        if (s.phase === 'choice' && !s.paused && (m.i ?? s.i) === s.i && me && typeof m.in === 'boolean') { s.choices[me.id] = m.in; this.tick(now); }
        return;
      case 'answer': {
        // The time that counts is the one on the room's clock, from the moment the question opened.
        if (s.phase !== 'question' || s.paused || now < (s.leadIn ?? 0) || m.i !== s.i || !me || !s.part.includes(me.id) || s.answers[me.id]) return;
        if (![0, 1, 2, 3].includes(m.c) || !s.quiz.qs[s.i].o[m.c] || now > s.endsAt + GRACE_MS) return;
        s.answers[me.id] = { c: m.c, ms: Math.max(0, Math.min(now - s.openedAt, s.settings.secs * 1000)) };
        this.tick(now);
        return;
      }
      case 'next':
        if (host && s.phase === 'reveal' && !s.paused && m.i === s.i) { s.i++; this.#beginAt(now); }
        return;
      case 'end':
        if (host && this.running) Object.assign(s, { phase: 'final', paused: null, leadIn: null });
        return;
      case 'again':
        if (host && s.phase === 'final') Object.assign(s, { phase: 'lobby', quiz: null, log: [], i: 0, skipped: null });
        return;
    }
  }

  setOnline(token, online, now) {
    const s = this.s, p = this.player(token);
    if (!p) return;
    if (online && !p.online) {
      // First one back after everybody left: the others' absence counts from now, not from before the break.
      if (!s.players.some(x => x.online)) for (const x of s.players) x.goneAt = now;
      if (!s.here.includes(p.id)) s.here.push(p.id);
    }
    if (!online && p.online) p.goneAt = now;
    p.online = online;
  }

  /* ---- pausing ---- */

  // Have the host, or more than half of the players, been gone for `ms`?
  #scattered(now, ms) {
    const s = this.s, gone = p => !p.online && now - p.goneAt >= ms;
    const h = this.player(s.host), crowd = s.players.filter(p => s.here.includes(p.id));
    return (h && gone(h)) || crowd.filter(gone).length * 2 > crowd.length;
  }

  #pause(at, why) { Object.assign(this.s, { paused: { at, why }, leadIn: null }); }

  #resume(now) {
    const s = this.s, at = s.paused.at;
    s.paused = null;
    s.here = s.players.filter(p => p.online).map(p => p.id);
    if (s.phase === 'ready') s.endsAt = now + READY_MS;
    if (s.phase === 'choice') s.endsAt = Math.max(s.endsAt + now - at, now + 5000);
    if (s.phase === 'question') {
      // The question comes back after a short countdown, with the time that was left.
      s.leadIn = now + READY_MS;
      s.openedAt += s.leadIn - at;
      s.endsAt = Math.max(s.endsAt + s.leadIn - at, s.leadIn + 5000);
    }
  }

  /* ---- the clock ---- */

  // Moves the game on if time is up or if everyone has done their part.
  tick(now) {
    const s = this.s;
    if (s.paused || !this.timed) return;
    if (this.#scattered(now, AWAY_MS)) {
      const h = this.player(s.host);
      this.#pause(Math.max(h && !h.online ? h.goneAt : now, s.leadIn ?? 0), 'away');
      return;
    }
    if (s.leadIn && now >= s.leadIn) s.leadIn = null;
    // While the host or most players are out of reach, no time limit runs out on anybody.
    if (now >= s.endsAt && this.#scattered(now, 0)) return;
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
    if (!this.timed || s.paused) return null;
    const t = [s.phase === 'question' ? s.endsAt + GRACE_MS : s.endsAt];
    if (s.leadIn) t.push(s.leadIn);
    for (const p of s.players) if (!p.online) t.push(p.goneAt + DROP_MS, p.goneAt + AWAY_MS);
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
    const key = [byAvg, s.log.length, ...s.players.map(p => p.id)].join();   // the same for every phone in one broadcast
    if (this.board?.key === key && this.board.log === s.log) return this.board.rows;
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
    this.board = { key, log: s.log, rows };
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
      hostGoneAt: this.player(s.host)?.online === false ? this.player(s.host).goneAt : null,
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
    // A pause hides the question from everyone; so does the countdown after it.
    if (s.paused) return { ...v, phase: 'paused', why: s.paused.why };
    if (s.leadIn && now < s.leadIn) return { ...v, phase: 'ready', endsAt: s.leadIn };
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

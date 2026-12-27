import { html, render, useState, useEffect, useRef } from './vendor/preact-htm.js';
import { TEXT, ANIMALS } from './i18n.js';
import { readQuiz, QuizFileError } from './quizfile.js';
import './taps.js';

/* ---------- what this phone remembers ---------- */

const keep = {
  get(k) { try { return localStorage.getItem('qmu:' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('qmu:' + k, v); } catch { /* private browsing */ } },
  drop(k) { try { localStorage.removeItem('qmu:' + k); } catch { /* private browsing */ } },
};
const newToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

const S = {
  lang: keep.get('lang') || (/^it\b/i.test(navigator.language) ? 'it' : 'en'),
  code: null, link: null, up: false, view: null, error: null, offset: 0, busy: false, notice: null, name: keep.get('name') ?? '',
};
const set = patch => { Object.assign(S, patch); draw(); };

/* ---------- words and numbers ---------- */

const t = (key, vars = {}) => (TEXT[S.lang][key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const animalName = a => ANIMALS[a]?.[S.lang === 'it' ? 1 : 0] ?? '';
const num = (n, d = 2) => n.toLocaleString(S.lang, { maximumFractionDigits: d });
const secs = ms => (ms / 1000).toLocaleString(S.lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const range = (g, a, b) => g.from === g.to ? t(b, g) : t(a, g);
const nameOf = id => S.view.players.find(p => p.id === id)?.name ?? '';

/* ---------- the line to the room ---------- */

function openLine(code, token, on) {
  let ws, tries = 0, over = false, waiting = false, redial;
  const dial = () => {
    clearTimeout(redial);
    const url = new URL('api/rooms/' + code, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = url.hash = '';
    const mine = ws = new WebSocket(url);
    ws.onopen = () => { tries = 0; waiting = false; ws.send(JSON.stringify({ t: 'hello', token })); on.up(true); };
    ws.onmessage = e => {
      if (mine !== ws) return;
      if (e.data === 'pong') { waiting = false; return; }
      const m = JSON.parse(e.data);
      if (m.t === 'gone') over = true;
      on.message(m);
    };
    ws.onclose = () => { if (mine === ws) lost(); };
  };
  const lost = () => {
    const old = ws; ws = null;
    try { old?.close(); } catch { /* already closed */ }
    if (over) return;
    on.up(false);
    clearTimeout(redial);
    redial = setTimeout(dial, Math.min(400 * 2 ** tries++, 5000));
  };
  // A phone that slept or changed network can hold a dead line: ask for an echo now and then.
  const echo = () => {
    if (ws?.readyState !== 1) return;
    if (waiting) return lost();
    waiting = true; ws.send('ping');
  };
  const beat = setInterval(echo, 8000);
  // A screen that was off for a while comes back with a dead line that still looks open: start a new one straight away.
  let hiddenAt = 0;
  const fresh = () => { if (over) return; const old = ws; ws = null; try { old?.close(); } catch { /* already closed */ } tries = 0; dial(); };
  const awake = e => {
    if (over) return;
    if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return; }
    if (!ws || e?.type === 'online' || hiddenAt && Date.now() - hiddenAt > 3000) fresh(); else echo();
    hiddenAt = 0;
  };
  document.addEventListener('visibilitychange', awake);
  addEventListener('online', awake);
  dial();
  return {
    send(m) { if (ws?.readyState === 1) { ws.send(JSON.stringify(m)); return true; } return false; },
    fresh,
    close() { over = true; clearInterval(beat); clearTimeout(redial); document.removeEventListener('visibilitychange', awake); removeEventListener('online', awake); ws?.close(); },
  };
}

/* ---------- what this phone has asked for and the room has not confirmed yet ---------- */

// Every tap goes in here first and leaves only when the room confirms it. If the line is down or
// dead, the tap is sent again on the next one. A tap that arrives twice does no harm.
const outbox = new Map();
let count = 0;

function send(m) {
  S.error = null;
  const n = ++count;
  outbox.set(n, { m: { ...m, n }, born: Date.now(), sent: 0, again: 0 });
  flush();
  draw();
}
function flush() {
  for (const x of outbox.values()) if (!x.sent && S.link?.send(x.m)) x.sent = Date.now();
}
setInterval(() => {
  if (!outbox.size) return;
  const now = Date.now();
  for (const [n, x] of outbox) {
    if (now - x.born > (x.m.t === 'quiz' ? 90000 : 25000)) { outbox.delete(n); set({ error: 'err_lost' }); }
    else if (x.sent && now - x.sent > (x.m.t === 'quiz' ? 30000 : 1500 * 2 ** x.again)) { x.again++; for (const y of outbox.values()) y.sent = 0; S.link?.fresh?.(); return; }
  }
}, 500);
const asked = type => { let last = null; for (const { m } of outbox.values()) if (m.t === type) last = m; return last; };

// The room's latest view, with this phone's unconfirmed taps already showing.
function current() {
  const v = S.view;
  if (!v || !outbox.size) return v;
  const w = { ...v, settings: { ...v.settings } };
  for (const { m } of outbox.values()) {
    if (m.t === 'settings') for (const k of ['secs', 'bonus', 'mode']) if (m[k] !== undefined) w.settings[k] = m[k];
    if (m.t === 'choose' && v.phase === 'choice' && m.i === v.i) w.choice = m.in;
  }
  return w;
}

function enter(code, token) {
  S.link?.close();
  outbox.clear();
  keep.set('room:' + code, token);
  if (!window.QMU_PREVIEW) history.replaceState(null, '', '?r=' + code);
  Object.assign(S, { code, view: null, error: null, busy: false, up: false, offset: -Infinity, notice: null });
  const on = {
    up(up) {
      for (const x of outbox.values()) x.sent = 0;
      if (up) { S.offset = -Infinity; S.link && flush(); }
      set({ up });
    },
    message(m) {
      if (m.t === 'gone') { forget(code); leave(); set({ error: 'errGone' }); return; }
      if (m.t === 'ok') { outbox.delete(m.n); draw(); return; }
      if (m.t === 'error') { outbox.delete(m.n); set({ error: 'err_' + m.error }); return; }
      if (m.t !== 'view') return;
      // The room's clock minus this phone's clock; the least delayed message gives the best value.
      S.offset = Math.max(S.offset, m.now - Date.now());
      const old = S.view;
      if (old && (old.phase !== m.phase || old.i !== m.i)) scrollTo(0, 0);
      S.view = m;
      if (old?.me && m.me && old.hostId !== m.hostId && m.hostId) notify(m.host ? t('nowHost') : t('otherHost', { name: nameOf(m.hostId) }));
      if (m.me) {
        if (!old?.me) S.error = null;
        stayAwake();
        if (m.phase === 'final') forget(code); else keep.set('last', code);
      }
      draw();
    },
  };
  S.link = (window.QMU_PREVIEW ?? openLine)(code, token, on);
  draw();
}

const forget = code => { if (keep.get('last') === code) keep.drop('last'); };
let noticeOff;
function notify(text) { clearTimeout(noticeOff); S.notice = text; noticeOff = setTimeout(() => set({ notice: null }), 6000); }

function leave() {
  S.link?.close();
  outbox.clear();
  if (!window.QMU_PREVIEW) history.replaceState(null, '', location.pathname);
  scrollTo(0, 0);
  set({ link: null, code: null, view: null, up: false, error: null, busy: false, notice: null });
}

async function hostRoom() {
  set({ busy: true, error: null });
  try {
    if (window.QMU_PREVIEW) return enter('DEMO', newToken());
    const r = await fetch('api/rooms', { method: 'POST' });
    if (!r.ok) throw new Error(r.status);
    const { code, key } = await r.json();
    enter(code, key);
  } catch { set({ busy: false, error: 'errServer' }); }
}
const joinRoom = code => enter(code, keep.get('room:' + code) || newToken());

// Keeps the screen on during the game, where the browser allows it.
let lock;
async function stayAwake() {
  if (lock || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  try { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } catch { lock = null; }
}

/* ---------- small parts ---------- */

const Animal = ({ a, size = 40 }) => html`<svg class="animal" width=${size} height=${size} viewBox="0 0 32 32" aria-hidden="true"><use href=${'#' + a} /></svg>`;

function Clock({ total, big }) {
  const [, again] = useState(0);
  useEffect(() => { const id = setInterval(() => again(x => x + 1), 100); return () => clearInterval(id); }, []);
  const left = Math.max(0, Math.min(total, S.view.endsAt - (Date.now() + S.offset)));
  const shown = Math.ceil(left / 1000);
  if (big) return html`<p class="bigcount" role="timer">${Math.max(1, shown)}</p>`;
  return html`<div class=${'clock' + (left <= 5000 ? ' low' : '')} role="timer" aria-label=${shown + ' ' + t('seconds')}>
    <b>${shown}</b><i><i style=${`width:${left / total * 100}%`}></i></i></div>`;
}

const Problem = () => S.error && html`<p class="problem" role="alert">${t(S.error)}</p>`;
const waiting = n => n <= 0 ? t('allIn') : n === 1 ? t('waitN1') : t('waitN', { n });
const Skipped = ({ v }) => v.skipped && html`<p class="note">${range(v.skipped, 'skipped', 'skipped1')}</p>`;

function Lang() {
  return html`<div class="lang" role="group" aria-label=${t('language')}>
    ${['en', 'it'].map(l => html`<button type="button" id=${'lang-' + l} aria-pressed=${S.lang === l}
      aria-label=${l === 'en' ? 'English' : 'Italiano'} onClick=${() => { keep.set('lang', l); set({ lang: l }); }}>${l.toUpperCase()}</button>`)}
  </div>`;
}

function Pick({ id, label, options, value, onPick }) {
  return html`<div class="pick" role="radiogroup" aria-label=${label}>${options.map(([v, text, sub]) => html`
    <label class=${v === value ? 'on' : ''}><input type="radio" name=${id} id=${id + '-' + v} checked=${v === value} onChange=${() => onPick(v)} />
    <span>${text}${sub && html`<small>${sub}</small>`}</span></label>`)}</div>`;
}

/* ---------- start ---------- */

// Four animals standing on each other's backs. [animal, x, y, size]
const TOWER = [['elephant', 0, 226, 268], ['zebra', 62, 118, 168], ['leopard', 108, 60, 136], ['mallard', 130, 18, 100]];

function Home() {
  const [code, type] = useState('');
  const go = e => { e.preventDefault(); if (code.length === 4) joinRoom(code); };
  return html`<main class="home">
    <section class="poster">
      <h1 aria-label="Quiz me up"><span>Quiz</span> <span>me</span> <span>up</span></h1>
      <svg class="scene" viewBox="0 0 900 480" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <g class="cloud"><ellipse cx="640" cy="120" rx="70" ry="17" /><ellipse cx="664" cy="106" rx="40" ry="21" /></g>
        <path class="far" d="M-600 480V372c140-70 330-92 520-40s300 44 470-6 330-52 560 20 300 40 600 10v124z" />
        <path class="mid" d="M-600 480V420c220-60 420-40 640-24s340-44 560-34 420 60 900 20v98z" />
        <path class="near" d="M-600 480V446c260-34 520-22 760-14s420-26 700-6 380 14 640 0v54z" />
      </svg>
      <span class="orb" aria-hidden="true"></span>
      <svg class="giraffe" viewBox="2 1 28 30" aria-hidden="true"><use href="#giraffe" width="32" height="32" /></svg>
      <svg class="tower" viewBox="0 16 268 462" aria-hidden="true">${TOWER.map(([a, x, y, s]) => html`<use href=${'#' + a} x=${x} y=${y} width=${s} height=${s} />`)}</svg>
      <svg class="lion" viewBox="0 0 32 32" aria-hidden="true"><use href="#lion" width="32" height="32" /></svg>
    </section>
    <section class="ground"><div class="starts">
      <p class="tagline">${t('tagline')}</p>
      <${Problem} />
      <button class="main" id="host" onClick=${hostRoom} disabled=${S.busy}>${S.busy ? t('creating') : t('host')}</button>
      ${!window.QMU_PREVIEW && /^[A-Z]{4}$/.test(keep.get('last') ?? '') && html`<button class="second wide" id="last-room" onClick=${() => joinRoom(keep.get('last'))}>${t('lastRoom', { code: keep.get('last') })}</button>`}
      ${!window.QMU_PREVIEW && html`<form class="joinform" onSubmit=${go}>
        <label for="code">${t('code')}</label>
        <input id="code" value=${code} maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD"
          onInput=${e => type(e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4))} />
        <button class="second" disabled=${code.length !== 4}>${t('join')}</button>
      </form>`}
    </div></section>
  </main>`;
}

/* ---------- name and animal ---------- */

function Profile({ v }) {
  const name = S.name, setName = name => set({ name }), joining = asked('join') || asked('reclaim');
  const taken = new Set(v.players.map(p => p.animal));
  const [animal, setAnimal] = useState(() => { const a = keep.get('animal'); return ANIMALS[a] && !taken.has(a) ? a : null; });
  const pick = taken.has(animal) ? null : animal, ok = name.trim() && pick;
  const go = e => {
    e.preventDefault();
    if (!name.trim()) { set({ error: 'err_name' }); document.getElementById('name').focus(); return; }
    if (!pick) { set({ error: 'err_animal' }); return; }
    keep.set('name', name.trim()); keep.set('animal', pick);
    send({ t: 'join', name, animal: pick });
  };
  return html`<main class="page"><button class="link back" type="button" id="to-home" onClick=${leave}><svg viewBox="0 0 12 12" width="14" height="14" aria-hidden="true"><path d="M8 1L3 6l5 5" /></svg>${t('toHome')}</button>
    <${ComeBack} v=${v} /><form class="profile" onSubmit=${go}>
    <h1>${t('who')}</h1>
    <label for="name">${t('name')}</label>
    <input id="name" value=${name} maxlength="20" autocomplete="nickname" enterkeyhint="done" onInput=${e => { S.error = null; setName(e.target.value); }} />
    <fieldset><legend>${t('animal')}</legend><div class="zoo">
      ${Object.keys(ANIMALS).map(a => html`<label class=${(a === pick ? 'on ' : '') + (taken.has(a) ? 'taken' : '')}>
        <input type="radio" name="animal" id=${'animal-' + a} checked=${a === pick} disabled=${taken.has(a)} onChange=${() => { setAnimal(a); if (S.error) set({ error: null }); }} />
        <${Animal} a=${a} size="52" /><span>${taken.has(a) ? t('taken') : animalName(a)}</span></label>`)}
    </div></fieldset>
    <div class="bar"><${Problem} /><button class=${'main' + (ok ? '' : ' dim') + (joining ? ' sending' : '')} id="join">${pick && html`<${Animal} a=${pick} size="32" />`}${pick ? t('joinAs', { animal: animalName(pick) }) : t('pickFirst')}</button></div>
  </form></main>`;
}

// For someone who was already playing and opens the room on another phone or browser.
function ComeBack({ v }) {
  const [who, setWho] = useState(null), away = v.players.filter(p => !p.online), p = away.find(x => x.id === who);
  if (!away.length) return null;
  return html`<section class="card comeback"><h2>${t('comeBack')}</h2>${p ? html`<p>${t('comeAsk', { name: p.name })}</p><p class="row">
      <button class="second" type="button" id="reclaim-yes" onClick=${() => { setWho(null); send({ t: 'reclaim', id: p.id }); }}>${t('comeYes')}</button><button class="second" type="button" onClick=${() => setWho(null)}>${t('cancel')}</button></p>`
    : html`<p>${t('comeBackSub')}</p><${People} list=${away} onPick=${setWho} />`}</section>`;
}

const People = ({ list, onPick }) => html`<div class="people-pick">${list.map(p => html`<button type="button" class="second" key=${p.id} id=${'person-' + p.id} onClick=${() => onPick(p.id)}><${Animal} a=${p.animal} size="32" />${p.name}</button>`)}</div>`;

/* ---------- lobby ---------- */

function Invite() {
  const [copied, setCopied] = useState(false), box = useRef();
  const link = location.origin + location.pathname + '?r=' + S.code;
  useEffect(() => {
    if (window.QMU_PREVIEW) return;
    const make = () => { const q = window.qrcode(0, 'M'); q.addData(link); q.make(); if (box.current) box.current.innerHTML = q.createSvgTag({ cellSize: 4, margin: 8, scalable: true }); };
    if (window.qrcode) return make();
    const s = document.createElement('script'); s.src = 'vendor/qrcode.js'; s.onload = make; document.head.append(s);
  }, []);
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the link is shown too */ } };
  const share = () => navigator.share({ title: 'Quiz me up', url: link }).catch(() => {});
  return html`<section class="card invite">
    <div><h2>${t('code')}</h2><p class="code" id="room-code">${S.code}</p>
    ${window.QMU_PREVIEW ? html`<p>${t('noLink')}</p>` : html`<p>${t('scan')}</p><p class="url">${link.replace(/^https?:\/\//, '')}</p>
      <p class="row"><button class="second" type="button" data-native onClick=${copy}>${copied ? t('copied') : t('copy')}</button>
      ${navigator.share && html`<button class="second" type="button" data-native onClick=${share}>${t('share')}</button>`}</p>`}</div>
    ${!window.QMU_PREVIEW && html`<div class="qr" ref=${box} role="img" aria-label="QR"></div>`}
  </section>`;
}

function QuizPicker({ v }) {
  const [state, setState] = useState({}), input = useRef(), [over, setOver] = useState(false);
  const sample = `sample-quiz-${S.lang}.${window.QMU_PREVIEW ? 'csv' : 'xlsx'}`;
  const load = async file => {
    if (!file) return;
    setState({ reading: true });
    try {
      const { name, qs, problems } = await readQuiz(file);   // the questions go to the room and are not kept on this phone
      send({ t: 'quiz', name, qs });
      setState({ problems });
    } catch (e) { setState({ error: e instanceof QuizFileError ? 'file_' + e.message : 'file_read' }); }
    if (input.current) input.current.value = '';
  };
  const useSample = async () => {
    setState({ reading: true });
    try { const r = await fetch(sample); if (!r.ok) throw 0; load(new File([await r.blob()], sample)); } catch { setState({ error: 'file_read' }); }
  };
  const drop = e => { e.preventDefault(); setOver(false); load(e.dataTransfer.files[0]); };
  const bad = state.problems ?? [];
  return html`<section class=${'card file' + (over ? ' over' : '')} onDragOver=${e => { e.preventDefault(); setOver(true); }} onDragLeave=${() => setOver(false)} onDrop=${drop}>
    <h2>${t('file')}</h2>
    ${v.quiz && html`<p class="ready" role="status"><b>${v.quiz.count === 1 ? t('ready1') : t('ready', { n: v.quiz.count })}</b><span>${v.quiz.name}</span></p>`}
    ${state.error && html`<p class="problem" role="alert">${t(state.error)}</p>`}
    <label class=${'pickfile ' + (v.quiz ? 'second' : 'main')}><input ref=${input} id="quiz-file" type="file" accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange=${e => load(e.target.files[0])} />
      ${state.reading ? t('reading') : v.quiz ? t('change') : t('choose')}</label>
    ${v.quiz ? html`<p>${t('hidden')}</p>` : html`<p>${t('columns')}</p>`}
    ${bad.length > 0 && html`<div class="bad"><p>${bad.length === 1 ? t('left1') : t('left', { n: bad.length })}</p><ul>
      ${bad.slice(0, 6).map(p => html`<li>${t('row', { r: p.row, why: t('why_' + p.why) })}</li>`)}${bad.length > 6 && html`<li>${t('more', { n: bad.length - 6 })}</li>`}</ul></div>`}
    ${!v.quiz && html`<p class="row"><button class="link" type="button" id="use-sample" onClick=${useSample}>${t('sample')}</button>
      ${!window.QMU_PREVIEW && html`<a class="link" href=${sample} download>${t('template')}</a>`}</p>`}
  </section>`;
}

function Lobby({ v }) {
  const st = v.settings, hostName = nameOf(v.hostId);
  const change = m => send({ t: 'settings', ...m });
  const players = html`<section class="card people"><h2>${t('players')} <b>${v.players.length}</b></h2><ul class="crowd">
    ${v.players.map(p => html`<li key=${p.id} class=${p.online ? '' : 'gone'}><${Animal} a=${p.animal} size="56" /><b>${p.name}</b>
      <small>${!p.online ? t('away') : p.id === v.hostId ? t('isHost') : p.id === v.me ? t('you') : ''}</small>
      ${v.host && p.id !== v.me && html`<button type="button" class="kick" aria-label=${t('remove', { name: p.name })} title=${t('remove', { name: p.name })} onClick=${() => send({ t: 'kick', id: p.id })}><svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 2l8 8M10 2l-8 8" /></svg></button>`}</li>`)}</ul></section>`;
  if (!v.host) return html`<main class="page lobby guest">
    <h1>${v.quiz ? t('waitStart', { name: hostName }) : t('waitFile', { name: hostName })}</h1>
    ${players}
    <section class="card rules"><ul class="plain"><li>${t('sumSecs', { n: st.secs })}</li><li>${t('sumPts')}</li><li>${st.bonus ? t('speedOn') : t('speedOff')}</li>
      <li>${st.mode === 'groups' ? t('groupsSub') : t('allSub')}</li></ul></section>
    <${TakeOver} v=${v} />
    <button class="link" type="button" onClick=${leave}>${t('leave')}</button></main>`;
  return html`<main class="page lobby">
    <${Invite} /><${QuizPicker} v=${v} />
    <section class="card rules"><h2>${t('rules')}</h2>
      <h3>${t('secs')}</h3><div class="segments"><${Pick} id="secs" label=${t('secs')} value=${st.secs} options=${[20, 30, 40, 60].map(n => [n, String(n)])} onPick=${n => change({ secs: n })} /></div>
      <label class="switch"><span><h3>${t('speed')}</h3><small>${st.bonus ? t('speedOn') : t('speedOff')}</small></span>
        <input type="checkbox" role="switch" id="speed" checked=${st.bonus} onChange=${e => change({ bonus: e.target.checked })} /><i></i></label>
      <h3>${t('mode')}</h3><${Pick} id="mode" label=${t('mode')} value=${st.mode} options=${[['all', t('all'), t('allSub')], ['groups', t('groups'), t('groupsSub')]]} onPick=${m => change({ mode: m })} />
    </section>
    ${players}
    <div class="bar"><${Problem} /><button class=${'main' + (asked('start') ? ' sending' : '')} id="start" disabled=${!v.quiz} onClick=${() => send({ t: 'start' })}>${v.quiz ? t('start') : t('needFile')}</button></div>
  </main>`;
}

/* ---------- the game ---------- */

function Choice({ v }) {
  const n = v.group.to - v.group.from + 1, left = v.players.filter(p => p.online && !v.chosen.includes(p.id)).length;
  return html`<main class="page center">
    <${Clock} total=${20000} /><${Skipped} v=${v} />
    <p class="over">${range(v.group, 'from', 'from1')}</p><h1>${t('areYouIn')}</h1>
    <p class="lead">${t(n === 1 ? 'choiceInfo1' : 'choiceInfo', { n })}</p>
    <div class="two"><button id="play" class=${'main' + (v.choice === false ? ' dim' : '')} aria-pressed=${v.choice === true} onClick=${() => send({ t: 'choose', i: v.i, in: true })}>${t('play')}</button>
      <button id="sit" class=${'second' + (v.choice === true ? ' dim' : '')} aria-pressed=${v.choice === false} onClick=${() => send({ t: 'choose', i: v.i, in: false })}>${t('sit')}</button></div>
    <p role="status">${v.choice == null ? t('choiceLate') : (v.choice ? t('youIn') : t('youOut')) + ' ' + waiting(left)}</p>
    <${Heads} v=${v} ids=${v.chosen} />
  </main>`;
}

const Heads = ({ v, ids }) => html`<div class="heads" aria-hidden="true">${v.players.filter(p => ids.includes(p.id)).map(p => html`<span key=${p.id} title=${p.name}><${Animal} a=${p.animal} size="40" /></span>`)}</div>`;

function Ready({ v }) {
  return html`<main class="page center mid"><p class="over">${t('qOf', { n: v.i + 1, total: v.quiz.count })}</p><h1>${t('getReady')}</h1>
    <${Clock} total=${3000} big key=${v.i} />
    ${v.settings.mode === 'groups' && html`<p>${t('inRound')}</p><${Heads} v=${v} ids=${v.part} />`}</main>`;
}

function Question({ v }) {
  const mine = asked('answer'), picked = v.mine?.c ?? (mine?.i === v.i ? mine.c : null);
  const answer = c => { if (picked == null) send({ t: 'answer', i: v.i, c }); };
  const left = v.players.filter(p => p.online && v.part.includes(p.id) && !v.answered.includes(p.id)).length;
  return html`<main class="page ask"><${Clock} total=${v.settings.secs * 1000} />
    <p class="over">${t('qOf', { n: v.i + 1, total: v.quiz.count })}</p>
    <h1 class=${v.q.q.length > 140 ? 'long' : ''}>${v.q.q}</h1>
    <div class="answers">${v.q.o.map((o, c) => o && html`<button id=${'answer-' + 'abcd'[c]} class=${'opt o' + c + (picked === c ? ' picked' : picked != null ? ' dim' : '')}
      disabled=${picked != null} aria-pressed=${picked === c} onClick=${() => answer(c)}><b>${'ABCD'[c]}</b><span>${o}</span></button>`)}</div>
    <p role="status" class="after">${v.mine ? t('answeredIn', { s: secs(v.mine.ms) }) + ' ' + waiting(left) : picked != null ? t('sending') : ''}</p>
    <${Heads} v=${v} ids=${v.answered} /></main>`;
}

function Board({ v }) {
  const byAvg = v.settings.mode === 'groups', top = Math.max(1, ...v.standings.map(r => r.value ?? 0));
  const act = v.reveal?.a;
  return html`<section class="card board"><h2>${t('standings')} <small>${byAvg ? t('average') : t('total')}</small></h2><ol>
    ${v.standings.map(r => {
      const p = v.players.find(x => x.id === r.id), a = act?.[r.id], out = !v.part?.includes(r.id);
      return html`<li key=${r.id} class=${r.id === v.me ? 'me' : ''}><span class="rank">${r.value == null ? '–' : r.rank}</span><${Animal} a=${p.animal} size="40" />
        <span class="who"><b>${p.name}</b>${act && html`<small>${a ? html`<em class=${a.p ? 'yes' : 'no'}>${'ABCD'[a.c]}</em> ${secs(a.ms)} s` : out ? t('satOut') : t('noAnswer')}</small>`}
          <i class="climb"><i style=${`width:${(r.value ?? 0) / top * 100}%`}></i></i></span>
        ${a && a.p > 0 && html`<span class="plus">+${a.p + a.b}</span>`}<span class="value">${r.value == null ? '–' : num(r.value)}</span></li>`;
    })}</ol></section>`;
}

function HostBar({ v }) {
  if (!v.host) return html`<p class="waitnext" role="status">${t('waitNext', { name: nameOf(v.hostId) })}</p><${TakeOver} v=${v} />`;
  const last = v.i + 1 >= v.quiz.count, round = v.settings.mode === 'groups' && v.i + 1 === v.group.to;
  return html`<div class="bar"><button class=${'main' + (asked('next') ? ' sending' : '')} id="next" onClick=${() => send({ t: 'next', i: v.i })}>${last ? t('finish') : round ? t('nextRound') : t('next')}</button></div>`;
}

function Reveal({ v }) {
  const m = v.reveal.a[v.me], c = v.reveal.correct;
  return html`<main class="page reveal"><section class=${'verdict ' + (m?.p ? 'yes' : 'no')} role="status">
      <h1>${m ? m.p ? t('right') : t('wrong') : t('none')}${m?.p ? html` <b>+${m.p + m.b}</b>` : ''}</h1>
      <p>${m ? (m.p ? t(m.b ? 'timePts' : 'timePts0', m) : t('noPts')) + ' ' + t('answeredIn', { s: secs(m.ms) }) : t('tooLate')}</p></section>
    <section class="card recap"><p class="over">${t('qOf', { n: v.i + 1, total: v.quiz.count })}</p><h2>${v.q.q}</h2>
      <p class=${'opt fixed o' + c}><b>${'ABCD'[c]}</b><span><small>${t('correct')}</small>${v.q.o[c]}</span></p>
      ${m && m.c !== c && html`<p class=${'opt fixed mineopt o' + m.c}><b>${'ABCD'[m.c]}</b><span><small>${t('yours')}</small>${v.q.o[m.c]}</span></p>`}</section>
    <${Board} v=${v} /><${HostBar} v=${v} /></main>`;
}

function Aside({ v }) {
  const vars = { n: v.i + 1, total: v.quiz.count, to: v.group.to }, late = v.settings.mode === 'all';
  return html`<main class="page aside"><h1>${late ? t('lateTitle') : t('outTitle')}</h1>
    <p class="lead">${late ? t('lateNow') : t(v.group.to >= v.quiz.count ? 'outLast' : 'outNow', vars)}</p>
    <${Board} v=${v} />${v.phase === 'reveal' && html`<${HostBar} v=${v} />`}</main>`;
}

function Paused({ v }) {
  const here = v.players.filter(p => p.online);
  return html`<main class="page paused"><h1>${t('paused')}</h1>
    ${v.why === 'away' && html`<p class="lead">${t('awayPause')}</p>`}<p class="lead">${t('saved', { code: S.code })}</p>
    <section class="card"><h2>${t('here', { n: here.length, total: v.players.length })}</h2><ul class="crowd">${v.players.map(p => html`<li key=${p.id} class=${p.online ? '' : 'gone'}><${Animal} a=${p.animal} size="48" /><b>${p.name}</b>
      <small>${!p.online ? t('away') : p.id === v.hostId ? t('isHost') : p.id === v.me ? t('you') : ''}</small></li>`)}</ul></section>
    <${Board} v=${v} />
    ${v.host ? html`<div class="bar"><${Problem} /><button class=${'main' + (asked('resume') ? ' sending' : '')} id="resume" onClick=${() => send({ t: 'resume' })}>${t('resume')}</button></div>`
      : html`<p class="waitnext" role="status">${t('waitResume', { name: nameOf(v.hostId) })}</p><${TakeOver} v=${v} />`}</main>`;
}

// If the host has been away for a minute, the others may take over. Nothing happens by itself.
function TakeOver({ v }) {
  const [, again] = useState(0);
  useEffect(() => { const id = setInterval(() => again(x => x + 1), 1000); return () => clearInterval(id); }, []);
  if (v.host || v.me == null || !v.hostGoneAt || Date.now() + S.offset - v.hostGoneAt < 60500) return null;
  return html`<section class="card"><p>${t('hostAway', { name: nameOf(v.hostId) })}</p><p><button class="second" type="button" id="takeover" onClick=${() => send({ t: 'takeover' })}>${t('takeover')}</button></p></section>`;
}

function HostTools({ v, playing }) {
  const [open, setOpen] = useState(null), [who, setWho] = useState(null);
  const others = v.players.filter(p => p.online && p.id !== v.me), p = others.find(x => x.id === who);
  const close = () => { setOpen(null); setWho(null); };
  return html`<div class="hosttools">${open === 'host' ? html`<section class="card"><h2>${p ? t('handAsk', { name: p.name }) : t('whoHosts')}</h2>
      ${p ? '' : others.length ? html`<${People} list=${others} onPick=${setWho} />` : html`<p>${t('nobodyElse')}</p>`}
      <p class="row">${p && html`<button class="second" id="hand-yes" onClick=${() => { close(); send({ t: 'handover', id: p.id }); }}>${t('handYes')}</button>`}<button class="second" onClick=${close}>${t('cancel')}</button></p></section>`
    : open === 'end' ? html`<section class="card"><h2>${t('endAsk')}</h2><p class="row"><button class="second" id="end-yes" onClick=${() => { close(); send({ t: 'end' }); }}>${t('endYes')}</button>
      <button class="second" onClick=${close}>${t('endNo')}</button></p></section>`
    : html`<p class="row"><button class="link" id="change-host" onClick=${() => setOpen('host')}>${t('changeHost')}</button>${playing && html`<button class="link" id="end" onClick=${() => setOpen('end')}>${t('end')}</button>`}</p>`}</div>`;
}

/* ---------- results ---------- */

function Final({ v }) {
  const byAvg = v.settings.mode === 'groups', ranked = v.standings.filter(r => r.value > 0), best = ranked.filter(r => r.rank === 1);
  const person = id => v.players.find(p => p.id === id), max = ranked[0]?.value ?? 1;
  const podium = [ranked[1], ranked[0], ranked[2]];
  const title = !best.length ? t('over') : best.length === 1 ? t('wins', { name: person(best[0].id).name }) : t('tie');
  return html`<main class="page final"><h1>${title}</h1>
    ${best.length > 0 && html`<div class="podium">${podium.map(r => r ? html`<div class=${'step' + (r.rank === 1 ? ' first' : '')}><${Animal} a=${person(r.id).animal} size="88" /><b>${person(r.id).name}</b>
      <div style=${`height:${Math.round(56 + 124 * r.value / max)}px`}><span>${num(r.value)}</span></div></div>` : html`<div class="step"></div>`)}</div>`}
    <section class="card board results"><h2>${t('over')} <small>${byAvg ? t('avgPts') : t('pts')}</small></h2><ol>${v.standings.map(r => html`<li key=${r.id} class=${r.id === v.me ? 'me' : ''}>
      <span class="rank">${r.value == null ? '–' : r.rank}</span><${Animal} a=${person(r.id).animal} size="40" /><span class="who"><b>${person(r.id).name}</b>
      <small>${r.played ? (r.played === 1 ? t('played1') : t('playedN', { n: r.played })) + ', ' + t('rightN', { n: r.right }) : byAvg ? t('never') : t('played1').replace('1', '0')}</small></span>
      <span class="value">${r.value == null ? '–' : num(r.value)}</span></li>`)}</ol></section>
    <section class="card review"><h2>${t('review')}</h2>${v.review?.length ? html`<ol>${v.review.map(q => html`<li key=${q.n}><span class="rank">${q.n}</span><span class="who"><b>${q.q}</b>
      <small>${t('correct')}: ${q.right}</small>${!q.mine ? html`<small>${t('none')}</small>` : html`<small>${q.mine.p ? '' : t('yours') + ': ' + q.mine.text + ' · '}${secs(q.mine.ms)} s</small>`}</span>
      <span class=${'value ' + (q.mine?.p ? 'yes' : 'no')}>${q.mine?.p ? '+' + (q.mine.p + q.mine.b) : '0'}</span></li>`)}</ol>` : html`<p>${t('noReview')}</p>`}</section>
    ${v.host ? html`<div class="bar"><button class=${'main' + (asked('again') ? ' sending' : '')} id="again" onClick=${() => send({ t: 'again' })}>${t('again')}</button></div>` : html`<p class="waitnext">${t('waitAgain', { name: nameOf(v.hostId) })}</p><${TakeOver} v=${v} />`}
    <button class="link" type="button" onClick=${leave}>${t('home')}</button></main>`;
}

/* ---------- which screen ---------- */

function Screen({ v }) {
  if (!S.code) return html`<${Home} />`;
  if (!v) return html`<main class="page center mid"><p class="lead">${t('connecting')}</p></main>`;
  if (v.me == null) return html`<${Profile} v=${v} />`;
  if (v.phase === 'lobby') return html`<${Lobby} v=${v} />`;
  if (v.phase === 'final') return html`<${Final} v=${v} />`;
  if (v.phase === 'paused') return html`<${Paused} v=${v} />`;
  if (v.phase === 'choice') return html`<${Choice} v=${v} />`;
  if (v.phase === 'ready' && (v.in || v.settings.mode === 'all')) return html`<${Ready} v=${v} />`;
  if (!v.in) return html`<${Aside} v=${v} />`;
  return v.phase === 'reveal' ? html`<${Reveal} v=${v} />` : html`<${Question} v=${v} key=${v.i} />`;
}

function App() {
  const v = S.code ? current() : null, playing = v?.me != null && !['lobby', 'final'].includes(v.phase);
  const pause = playing && v.host && v.phase !== 'paused';
  return html`<header class="top">${!S.code ? html`<span></span>` : html`${pause ? html`<button type="button" class=${'second pausebtn' + (asked('pause') ? ' sending' : '')} id="pause" onClick=${() => send({ t: 'pause' })}>
      <svg viewBox="0 0 12 12" width="14" height="14" aria-hidden="true"><path d="M2 1h3v10H2zm5 0h3v10H7z" /></svg>${t('pause')}</button>` : html`<span class="mark">Quiz me up</span>`}
      <span class="room">${t('room')} <b>${S.code}</b></span>`}<${Lang} /></header>
    ${window.QMU_PREVIEW && html`<p class="preview">${t('preview')}</p>`}
    ${S.code && v && !S.up && html`<p class="offline" role="alert">${t('reconnecting')}</p>`}
    ${S.notice && html`<p class="offline" role="status">${S.notice}</p>`}
    ${S.error && playing && v.phase !== 'paused' && html`<p class="offline" role="alert">${t(S.error)}</p>`}
    <${Screen} v=${v} />${v?.me != null && v.host && html`<${HostTools} v=${v} playing=${playing} key=${v.hostId + v.phase} />`}`;
}

let root = document.getElementById('app');
function draw() {
  document.documentElement.lang = S.lang;
  if (!draw.on) return;
  // The page asks browsers not to translate it. If one does it anyway, it has swapped our text for its
  // own <font> tags, and drawing over those would show everything twice: start from an empty page instead.
  if (root.querySelector('font')) {
    const clean = Object.assign(document.createElement('div'), { id: 'app' });
    try { render(null, root); } catch { /* its nodes were moved */ }
    root.replaceWith(clean); root = clean;
  }
  render(html`<${App} />`, root);
}

// The animals are one drawing sheet, placed in the page so every icon can point into it.
const sheet = await fetch('animals.svg').then(r => r.text()).catch(() => '');
const holder = document.createElement('div');
holder.hidden = true; holder.innerHTML = sheet; document.body.prepend(holder);
root.textContent = ''; draw.on = true;
const invited = new URLSearchParams(location.search).get('r')?.toUpperCase();
if (/^[A-Z]{4}$/.test(invited ?? '') && !window.QMU_PREVIEW) joinRoom(invited); else draw();
document.addEventListener('visibilitychange', () => { if (S.view?.me) stayAwake(); });

'use strict';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Math.random().toString(36).slice(2, 9);
const LS = { settings: 'ic.settings.v1', state: 'ic.lastState.v1' };

function toast(message, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'error' ? ' error' : '');
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 320);
  }, 4600);
}

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(LS.settings) || '{}');
  } catch {
    saved = {};
  }
  return {
    voiceLang: 'en-IN',
    answerLang: 'english',
    answerLength: 'medium',
    autoFix: true,
    profile: '',
    ...saved,
  };
}

// Older builds defaulted to "auto" (which could answer in Hindi/Hinglish).
// This app now speaks English only, so move that old value to English.
function normalizeSettings(settings) {
  if (!settings.answerLang || settings.answerLang === 'auto') settings.answerLang = 'english';
  return settings;
}

function persistSettings() {
  try {
    localStorage.setItem(LS.settings, JSON.stringify(state.settings));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */

const state = {
  items: [], // newest first: { id, q, a, status, ts }
  activeId: null,
  listening: false,
  streamingId: null,
  server: null,
  settings: normalizeSettings(loadSettings()),
};

function activeItem() {
  return state.items.find((i) => i.id === state.activeId) || null;
}

function providerLabel() {
  const p = state.server && state.server.provider;
  if (!p) return 'loading…';
  const label = (state.server.providers[p] || {}).label || p;
  const model = state.server.model || '';
  return model ? `${label} · ${model}` : label;
}

/* ------------------------------------------------------------------ */
/* presenter sync                                                      */
/* ------------------------------------------------------------------ */

const bc = 'BroadcastChannel' in window ? new BroadcastChannel('ic-sync') : null;
let presenterWin = null;

function presenterState() {
  const item = activeItem();
  const idx = item ? state.items.indexOf(item) : -1;
  return {
    question: item ? item.q : '',
    answer: item ? item.a : '',
    status: item ? item.status : 'idle',
    index: idx >= 0 ? idx + 1 : 0,
    total: state.items.length,
    provider: providerLabel(),
    ts: Date.now(),
  };
}

let bcTimer = null;
let bcLast = 0;

function broadcast(immediate = false) {
  const push = () => {
    const snapshot = presenterState();
    try {
      if (bc) bc.postMessage({ type: 'state', state: snapshot });
      localStorage.setItem(LS.state, JSON.stringify(snapshot));
    } catch {
      /* ignore */
    }
  };

  if (immediate) {
    clearTimeout(bcTimer);
    bcTimer = null;
    bcLast = Date.now();
    push();
    return;
  }

  const now = Date.now();
  if (now - bcLast > 110) {
    bcLast = now;
    push();
  } else if (!bcTimer) {
    bcTimer = setTimeout(() => {
      bcTimer = null;
      bcLast = Date.now();
      push();
    }, 110);
  }
}

if (bc) {
  bc.onmessage = (event) => {
    const data = event.data || {};
    if (data.type === 'hello') broadcast(true);
  };
}

function openPresenter() {
  if (presenterWin && !presenterWin.closed) {
    presenterWin.focus();
    broadcast(true);
    return;
  }
  presenterWin = window.open(
    '/presenter.html',
    'ic-presenter',
    'popup=yes,width=1000,height=780'
  );
  if (!presenterWin) {
    toast('Popups are blocked — allow popups from the browser address bar.', 'error');
    return;
  }
  setTimeout(() => broadcast(true), 350);
  setTimeout(() => broadcast(true), 1200);
}

/* ------------------------------------------------------------------ */
/* server config                                                       */
/* ------------------------------------------------------------------ */

async function loadServerConfig() {
  try {
    const res = await fetch('/api/config');
    state.server = await res.json();
    renderProviderChip();
    fillSettingsForm();
  } catch {
    toast('Could not reach the server. Is `node server.js` running?', 'error');
  }
}

function renderProviderChip() {
  const chip = $('#providerChip');
  if (!state.server) {
    chip.textContent = 'offline';
    return;
  }
  chip.textContent = providerLabel();
  chip.title = state.server.hasKey || !state.server.needsKey
    ? 'Ready'
    : 'API key missing — open Settings';
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

function updateStatus() {
  const pill = $('#statusPill');
  const active = activeItem();
  pill.classList.remove('live', 'busy', 'error');

  if (state.streamingId) {
    pill.textContent = 'Answering…';
    pill.classList.add('busy');
  } else if (active && active.status === 'error') {
    pill.textContent = 'Error';
    pill.classList.add('error');
  } else if (state.listening) {
    pill.textContent = 'Listening';
    pill.classList.add('live');
  } else {
    pill.textContent = 'Idle';
    pill.classList.add('idle');
  }
}

function renderMic() {
  const btn = $('#btnMic');
  const hint = $('#micHint');
  btn.textContent = state.listening ? 'Stop listening' : 'Start listening';
  btn.classList.toggle('on', state.listening);

  const canListen = useWebSpeech || Boolean(navigator.mediaDevices && window.MediaRecorder);
  if (!canListen) {
    hint.textContent = 'Mic capture is not available in this browser — type your question below.';
    btn.disabled = true;
    return;
  }
  btn.disabled = false;

  hint.textContent = state.listening
    ? 'Listening… when you pause, the question is sent automatically. With headphones on, the interviewer’s voice will not reach your mic — type below if needed.'
    : 'Allow mic permission — the interviewer’s question will appear here live.';

  updateStatus();
}

function renderCaption(heard, interim) {
  const box = $('#liveCaption');
  box.innerHTML = '';

  if (!heard && !interim) {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = state.listening ? 'Listening…' : 'Waiting for the question…';
    box.appendChild(span);
    return;
  }

  box.appendChild(document.createTextNode(heard || ''));

  if (interim) {
    const it = document.createElement('span');
    it.className = 'interim';
    it.textContent = (heard ? ' ' : '') + interim;
    box.appendChild(it);
  }

  box.scrollTop = box.scrollHeight;
}

function renderHistory() {
  const list = $('#history');
  list.innerHTML = '';

  if (!state.items.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.style.fontSize = '12.5px';
    empty.style.padding = '6px 2px';
    empty.textContent = 'No questions yet.';
    list.appendChild(empty);
    return;
  }

  for (const item of state.items) {
    const li = document.createElement('li');
    li.className = 'h-item' + (item.id === state.activeId ? ' active' : '');
    li.dataset.id = item.id;
    li.tabIndex = 0;

    const q = document.createElement('div');
    q.className = 'h-q';
    q.textContent = item.q;

    const a = document.createElement('div');
    a.className = 'h-a';
    a.textContent = (item.a || '').replace(/\s+/g, ' ').slice(0, 120) || '—';

    const row = document.createElement('div');
    row.className = 'h-row';

    const badge = document.createElement('span');
    badge.className = 'h-badge' + (item.status === 'done' ? ' done' : item.status === 'error' ? ' error' : '');
    badge.textContent = item.status === 'streaming' ? 'thinking' : item.status;

    const time = document.createElement('span');
    time.className = 'h-time';
    time.textContent = new Date(item.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    row.append(badge, time);
    li.append(q, a, row);

    const select = () => {
      state.activeId = item.id;
      renderHistory();
      renderActive(true);
      broadcast(true);
    };
    li.addEventListener('click', select);
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select();
      }
    });

    list.appendChild(li);
  }
}

let rafPending = false;

function scheduleAnswerRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    renderActive();
  });
}

/* Keep the final "one-line difference" part of a comparison answer out of the
   scrolling body and pin it to the bottom of the panel, so it is always visible
   in an interview instead of hiding inside the scroll. */
const TAKEAWAY_RE =
  /(?:^|\n)[ \t>*_#-]*(?:\*\*|__)?\s*(one[-\s]?line\s+difference|one[-\s]?liner|in\s+one\s+line|ek\s+line\s+(?:mein|me|main))\s*:?\s*(?:\*\*|__)?\s*:?[ \t]*/i;

function splitTakeaway(text) {
  const src = String(text || '');
  const m = TAKEAWAY_RE.exec(src);
  if (!m) return { body: src, label: '', takeaway: '' };

  const rest = src
    .slice(m.index + m[0].length)
    .replace(/(?:\*\*|__)\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    body: src.slice(0, m.index).trimEnd(),
    label: 'One-line difference',
    takeaway: rest,
  };
}

function renderTakeaway(parts) {
  const bar = $('#curTakeaway');
  const textEl = $('#takeawayText');
  const labelEl = $('#takeawayLabel');

  if (!parts || !parts.takeaway) {
    bar.classList.add('hidden');
    textEl.textContent = '';
    return;
  }

  labelEl.textContent = parts.label;
  textEl.textContent = parts.takeaway;
  bar.classList.remove('hidden');
}

function emptyStateHtml() {
  return `
    <div class="empty">
      <div class="empty-orb" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <rect x="9" y="3" width="6" height="11" rx="3"/>
          <path d="M5.5 11a6.5 6.5 0 0 0 13 0"/>
          <path d="M12 17.5V21"/>
        </svg>
      </div>
      <h3>Ready when you are</h3>
      <p>Turn the mic on or type a question. The answer streams here word by word — ready to speak.</p>
      <div class="empty-grid">
        <div class="empty-tip"><kbd>M</kbd><span>Mic on / off</span></div>
        <div class="empty-tip"><kbd>Ctrl</kbd><kbd>Enter</kbd><span>Send question</span></div>
        <div class="empty-tip"><b>Present</b><span>Interviewer screen</span></div>
      </div>
    </div>`;
}

function renderActive(scrollReset = false) {
  const item = activeItem();
  const body = $('#curAnswer');
  const qEl = $('#curQuestion');
  const meta = $('#curMeta');
  const stop = $('#btnStop');

  stop.classList.toggle('hidden', !state.streamingId);

  if (!item) {
    qEl.textContent = '—';
    meta.textContent = '';
    body.innerHTML = emptyStateHtml();
    renderTakeaway(null);
    updateStatus();
    return;
  }

  if (qEl.textContent !== item.q) qEl.textContent = item.q;

  meta.textContent = item.status === 'error'
    ? 'error'
    : state.streamingId === item.id
    ? 'thinking…'
    : `${item.status} · ${providerLabel()}`;

  const parts = splitTakeaway(item.a || '');
  renderTakeaway(parts);

  body.innerHTML = mdToHtml(parts.body || item.a || '');

  if (state.streamingId === item.id) {
    if (!item.a) {
      body.innerHTML = '<span class="muted">Thinking…</span>';
    }
    const caret = document.createElement('span');
    caret.className = 'caret';
    body.appendChild(caret);
  } else if (!item.a) {
    body.innerHTML = '<span class="muted">—</span>';
  }

  if (scrollReset) body.scrollTop = 0;
  updateStatus();
}

/* ------------------------------------------------------------------ */
/* asking the AI                                                       */
/* ------------------------------------------------------------------ */

let currentAbort = null;

function historyFor(itemId) {
  const idx = state.items.findIndex((i) => i.id === itemId);
  const older = idx === -1 ? state.items : state.items.slice(idx + 1);
  return older
    .filter((i) => i.a && i.status === 'done')
    .slice(0, 3)
    .map((i) => ({ q: i.q, a: i.a }))
    .reverse();
}

async function askQuestion(question, opts = {}) {
  const text = String(question || '').trim();
  if (!text) return;
  if (text.length > 4000) {
    toast('Question is too long — please shorten it.', 'error');
    return;
  }

  if (currentAbort) {
    try {
      currentAbort.abort();
    } catch {
      /* ignore */
    }
  }

  const reuse = opts.reuseId ? state.items.find((i) => i.id === opts.reuseId) : null;
  let item;

  if (reuse && reuse.q === text) {
    item = reuse;
    item.a = '';
    item.status = 'streaming';
    item.ts = Date.now();
  } else {
    item = { id: uid(), q: text, a: '', status: 'streaming', ts: Date.now() };
    state.items.unshift(item);
  }

  state.activeId = item.id;
  state.streamingId = item.id;
  renderHistory();
  renderActive(true);
  broadcast(true);

  const ac = new AbortController();
  currentAbort = ac;

  try {
    const res = await fetch('/api/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({
        question: text,
        profile: state.settings.profile,
        answerLang: state.settings.answerLang,
        answerLength: state.settings.answerLength,
        history: historyFor(item.id),
      }),
    });

    if (!res.ok || !res.body) throw new Error('Server error ' + res.status);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);

        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;

          let ev;
          try {
            ev = JSON.parse(payload);
          } catch {
            continue;
          }

          if (ev.type === 'token' && ev.text) {
            item.a += ev.text;
            scheduleAnswerRender();
            broadcast();
          } else if (ev.type === 'error') {
            item.status = 'error';
            item.a += (item.a ? '\n\n' : '') + '**⚠️ ' + ev.message + '**';
            toast(ev.message, 'error');
          } else if (ev.type === 'notice') {
            toast(ev.message, 'error');
          }
        }
      }
    }

    if (item.status === 'streaming') item.status = 'done';
  } catch (err) {
    if (err && err.name === 'AbortError') {
      item.status = item.a ? 'done' : 'stopped';
    } else {
      item.status = 'error';
      item.a = item.a || '**⚠️ ' + (err.message || 'Request failed') + '**';
      toast(err.message || 'Request failed', 'error');
    }
  } finally {
    if (currentAbort === ac) currentAbort = null;
    if (state.streamingId === item.id) state.streamingId = null;
    renderHistory();
    renderActive();
    broadcast(true);
  }
}

/* ------------------------------------------------------------------ */
/* microphone + speech recognition                                     */
/* ------------------------------------------------------------------ */

const SRClass = window.SpeechRecognition || window.webkitSpeechRecognition;
const isElectron = /Electron/i.test(navigator.userAgent);
const useWebSpeech = Boolean(SRClass && !isElectron);

let rec = null;
let wantListen = false;
let hearBuf = '';
let interimText = '';
let silenceTimer = null;
let restartTimer = null;
let speakingTimer = null;

// Whisper VAD state (used in Electron or browsers without Web Speech)
let mediaStream = null;
let mediaRec = null;
let audioCtx = null;
let vadTimer = null;
let recChunks = [];
let hasSpoken = false;
let lastVoiceAt = 0;
let segStartAt = 0;

function startListening() {
  if (!useWebSpeech && !(navigator.mediaDevices && window.MediaRecorder)) {
    toast('Mic capture is not supported in this browser.', 'error');
    return;
  }
  wantListen = true;
  state.listening = true;
  renderMic();
  broadcast(true);
  if (useWebSpeech) startRec();
  else startWhisperListening();
}

async function startWhisperListening() {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    wantListen = false;
    state.listening = false;
    renderMic();
    toast('Please allow mic permission (Windows / app settings).', 'error');
    return;
  }

  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = audioCtx.createMediaStreamSource(mediaStream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);

    const startSegment = () => {
      if (!wantListen || !mediaStream) return;
      recChunks = [];
      hasSpoken = false;
      segStartAt = Date.now();
      lastVoiceAt = Date.now();
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      mediaRec = new MediaRecorder(mediaStream, { mimeType: mime });
      mediaRec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recChunks.push(e.data);
      };
      mediaRec.onstop = async () => {
        const chunks = recChunks;
        const spoke = hasSpoken;
        recChunks = [];
        if (wantListen) startSegment();
        if (!spoke || !chunks.length) return;
        const blob = new Blob(chunks, { type: mime });
        if (blob.size < 1800) return;
        await transcribeAndAsk(blob);
      };
      mediaRec.start(250);
    };

    startSegment();

    vadTimer = setInterval(() => {
      if (!wantListen || !mediaRec || mediaRec.state !== 'recording') return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      const now = Date.now();
      if (rms > 0.018) {
        hasSpoken = true;
        lastVoiceAt = now;
        const caption = $('#liveCaption');
        caption.classList.add('speaking');
        renderCaption('Listening (Whisper)…', '');
        clearTimeout(speakingTimer);
        speakingTimer = setTimeout(() => caption.classList.remove('speaking'), 450);
      } else if (hasSpoken && now - lastVoiceAt > 1400 && now - segStartAt > 900) {
        renderCaption('Understanding…', '');
        mediaRec.stop();
      } else if (hasSpoken && now - segStartAt > 18000) {
        mediaRec.stop();
      } else if (!hasSpoken && now - segStartAt > 12000) {
        // Reset idle buffer so audio stays small
        mediaRec.stop();
      }
    }, 120);
  } catch (err) {
    stopListening();
    toast('Mic start error: ' + (err.message || err), 'error');
  }
}

async function transcribeAndAsk(blob) {
  try {
    const buf = await blob.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    const audioBase64 = btoa(binary);
    const res = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64,
        mimeType: blob.type || 'audio/webm',
        language: state.settings.voiceLang || 'en-IN',
        context: recentQuestions(),
      }),
    });
    const data = await res.json();
    renderCaption('', '');
    if (!res.ok) {
      toast(data.error || 'Transcription error', 'error');
      return;
    }
    const heard = normalizeTechTranscript(data.text || '');
    if (heard.split(/\s+/).filter(Boolean).length < 2) return;
    const text = await refineTranscript(heard);
    askQuestion(text);
  } catch (err) {
    renderCaption('', '');
    toast('Mic transcribe fail: ' + (err.message || err), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* transcript repair (auto-correct misheard tech words)                */
/* ------------------------------------------------------------------ */

function recentQuestions() {
  return state.items.slice(0, 3).map((i) => i.q);
}

let refining = 0;

// Speech engines (Web Speech or Whisper) mishear technical words. A small AI
// pass on the server restores the intended technical wording; if it fails, the
// raw transcript is used unchanged.
async function refineTranscript(text) {
  const heard = String(text || '').trim();
  if (!heard || state.settings.autoFix === false) return heard;

  refining++;
  renderCaption('Understanding…', '');
  try {
    const res = await fetch('/api/refine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: heard, context: recentQuestions() }),
    });
    if (!res.ok) return heard;
    const data = await res.json();
    const fixed = normalizeTechTranscript(data.text || '');
    if (fixed.length < 3) return heard;
    if (fixed.length > heard.length * 2 + 80) return heard;
    return fixed;
  } catch {
    return heard;
  } finally {
    refining--;
    if (!refining) renderCaption('', '');
  }
}

function startRec() {
  if (!wantListen) return;
  try {
    rec = new SRClass();
  } catch {
    toast('Could not start speech recognition.', 'error');
    return;
  }

  rec.lang = state.settings.voiceLang || 'en-IN';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onresult = onSpeech;
  rec.onerror = (event) => {
    const code = event.error;
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      wantListen = false;
      state.listening = false;
      renderMic();
      toast('Mic permission is blocked — allow it in the browser site settings.', 'error');
    } else if (code === 'network') {
      toast('Speech service network error. Check your internet connection.', 'error');
    }
  };
  rec.onend = () => {
    if (wantListen) {
      clearTimeout(restartTimer);
      restartTimer = setTimeout(startRec, 320);
    } else {
      state.listening = false;
      renderMic();
    }
  };

  try {
    rec.start();
  } catch {
    clearTimeout(restartTimer);
    restartTimer = setTimeout(startRec, 500);
  }
}

function stopListening() {
  wantListen = false;
  state.listening = false;
  clearTimeout(silenceTimer);
  clearTimeout(restartTimer);
  clearInterval(vadTimer);
  vadTimer = null;
  try {
    if (rec) rec.stop();
  } catch {
    /* ignore */
  }
  rec = null;
  try {
    if (mediaRec && mediaRec.state !== 'inactive') mediaRec.stop();
  } catch {
    /* ignore */
  }
  mediaRec = null;
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  renderCaption('', '');
  renderMic();
  broadcast(true);
}

function onSpeech(event) {
  let finalText = '';
  let interim = '';

  for (let i = event.resultIndex; i < event.results.length; i++) {
    const result = event.results[i];
    const chunk = result[0] ? result[0].transcript : '';
    if (result.isFinal) finalText += chunk + ' ';
    else interim += chunk;
  }

  if (finalText) {
    hearBuf = (hearBuf + ' ' + finalText).replace(/\s+/g, ' ').trim();
  }
  interimText = interim;
  renderCaption(hearBuf, interimText);

  const caption = $('#liveCaption');
  caption.classList.add('speaking');
  clearTimeout(speakingTimer);
  speakingTimer = setTimeout(() => caption.classList.remove('speaking'), 450);

  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(flushHeard, 1500);
}

const TECH_FIXES = [
  [/\b(mongolia|mongoli|mongo\s*deep|mango\s*db|mongo\s*db)\b/gi, 'MongoDB'],
  [/\b(my\s*sea\s*port|my\s*sequel|my\s*esquel|my\s*skull|my\s*sql|my\s*school)\b/gi, 'MySQL'],
  [/\b(post\s*gray\s*sql|post\s*grace|post\s*gray|postgress|postgres\s*ql)\b/gi, 'PostgreSQL'],
  [/\b(no\s*sequel|no\s*school|no\s*sql)\b/gi, 'NoSQL'],
  [/\b(pie\s*thon|pithon|pyton|pie\s*charm)\b/gi, 'Python'],
  [/\b(java\s*script|java\s*strip)\b/gi, 'JavaScript'],
  [/\b(type\s*script)\b/gi, 'TypeScript'],
  [/\b(node\s*js|know\s*js|no\s*js)\b/gi, 'Node.js'],
  [/\b(react\s*js|re\s*act\s*js|re\s*ackt|reacts)\b/gi, 'React.js'],
  [/\b(next\s*js)\b/gi, 'Next.js'],
  [/\b(fast\s*api)\b/gi, 'FastAPI'],
  [/\b(rest\s*api|rest\s*a\s*p\s*i)\b/gi, 'REST API'],
  [/\b(graph\s*ql|graph\s*cool)\b/gi, 'GraphQL'],
  [/\b(get\s*hub|git\s*hub)\b/gi, 'GitHub'],
  [/\b(get\s*lab|git\s*lab)\b/gi, 'GitLab'],
  [/\b(cube\s*ernetes|cooper\s*netties|kuber\s*netes|kuber\s*netties)\b/gi, 'Kubernetes'],
  [/\b(red\s*is)\b/gi, 'Redis'],
  [/\b(to\s*pull|tupple|two\s*pull)\b/gi, 'tuple'],
  [/\b(jengo|d\s*jango)\b/gi, 'Django'],
  [/\b(flask\s*api)\b/gi, 'Flask'],
  [/\b(spring\s*boot)\b/gi, 'Spring Boot'],
  [/\b(ci\s*cd|see\s*i\s*see\s*dee)\b/gi, 'CI/CD'],
  [/\b(api\s*gateway)\b/gi, 'API gateway'],
  [/\b(linked\s*list)\b/gi, 'linked list'],
  [/\b(binary\s*search\s*tree)\b/gi, 'binary search tree'],
  [/\b(dynamic\s*programming)\b/gi, 'dynamic programming'],
  [/\b(time\s*complexity)\b/gi, 'time complexity'],
  [/\b(space\s*complexity)\b/gi, 'space complexity'],
  [/\b(big\s*oh|big\s*o)\b/gi, 'Big O'],
  [/\b(oops|o\s*o\s*p\s*s)\b/gi, 'OOP'],
  [/\b(micro\s*services)\b/gi, 'microservices'],
  [/\b(load\s*balancer|load\s*balancing)\b/gi, 'load balancer'],
  [/\b(j\s*w\s*t)\b/gi, 'JWT'],
  [/\b(o\s*auth)\b/gi, 'OAuth'],
  [/\b(web\s*socket)\b/gi, 'WebSocket'],
  [/\b(unit\s*test|unit\s*testing)\b/gi, 'unit testing'],
  [/\b(tail\s*wind)\b/gi, 'Tailwind'],
  [/\buse\s*(state|effect|memo|context|ref|callback|reducer)\b/gi, (m, hook) => 'use' + hook[0].toUpperCase() + hook.slice(1).toLowerCase()],
];

function normalizeTechTranscript(text) {
  let out = String(text || '');
  for (const [pattern, replacement] of TECH_FIXES) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}

async function flushHeard() {
  if (!useWebSpeech && mediaRec && mediaRec.state === 'recording') {
    hasSpoken = true;
    mediaRec.stop();
    return;
  }
  const raw = (hearBuf + ' ' + interimText).replace(/\s+/g, ' ').trim();
  const text = normalizeTechTranscript(raw);
  hearBuf = '';
  interimText = '';
  clearTimeout(silenceTimer);
  renderCaption('', '');

  if (text.split(/\s+/).filter(Boolean).length < 2) return;
  const fixed = await refineTranscript(text);
  askQuestion(fixed);
}

/* ------------------------------------------------------------------ */
/* settings dialog                                                     */
/* ------------------------------------------------------------------ */

function fillSettingsForm() {
  if (!state.server) return;

  const select = $('#fProvider');
  if (!select.options.length) {
    for (const [id, info] of Object.entries(state.server.providers)) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = info.label;
      select.appendChild(opt);
    }
  }

  select.value = state.server.provider;

  const defaults = state.server.providers[state.server.provider] || {};
  $('#fModel').value = state.server.model || defaults.model || '';
  $('#fBaseUrl').value = state.server.baseUrl || defaults.baseUrl || '';

  const keyState = $('#keyState');
  if (state.server.needsKey) {
    const count = Number(state.server.keyCount) || (state.server.hasKey ? 1 : 0);
    keyState.textContent = count > 1 ? `${count} keys saved` : count === 1 ? 'key saved' : 'no key';
    keyState.className = 'key-state' + (count > 0 ? ' ok' : '');
  } else {
    keyState.textContent = 'not needed';
    keyState.className = 'key-state ok';
  }

  $('#fProfile').value = state.settings.profile || '';
  $('#fVoiceLang').value = state.settings.voiceLang || 'en-IN';
  $('#fAnswerLang').value = state.settings.answerLang || 'auto';
  $('#fAnswerLength').value = state.settings.answerLength || 'medium';
  $('#fAutoFix').checked = state.settings.autoFix !== false;
  $('#fApiKey').value = '';
  $('#fApiKey').type = 'password';
  $('#btnRevealKey').textContent = 'show';
  $('#fApiKey').placeholder = state.server.hasKey ? 'saved — paste a new key to change it' : 'sk-…';
}

async function openSettings() {
  if (!state.server) await loadServerConfig();
  fillSettingsForm();
  $('#settingsDialog').showModal();
}

async function saveSettings() {
  const provider = $('#fProvider').value;
  const model = $('#fModel').value.trim();
  const baseUrl = $('#fBaseUrl').value.trim();
  const apiKey = $('#fApiKey').value.trim();

  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, model, baseUrl, ...(apiKey ? { apiKey } : {}) }),
    });
    if (!res.ok) throw new Error('Save failed (' + res.status + ')');
    state.server = await res.json();
  } catch (err) {
    toast(err.message, 'error');
    return;
  }

  const voiceChanged = state.settings.voiceLang !== $('#fVoiceLang').value;

  state.settings.profile = $('#fProfile').value;
  state.settings.voiceLang = $('#fVoiceLang').value;
  state.settings.answerLang = $('#fAnswerLang').value;
  state.settings.answerLength = $('#fAnswerLength').value;
  state.settings.autoFix = $('#fAutoFix').checked;
  persistSettings();

  renderProviderChip();
  fillSettingsForm();
  renderActive();
  $('#settingsDialog').close();
  toast('Settings saved.');

  if (voiceChanged && state.listening) {
    stopListening();
    startListening();
  }
}

async function loadModels() {
  const btn = $('#btnLoadModels');
  btn.disabled = true;
  btn.textContent = '…';

  try {
    const res = await fetch('/api/models');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not load the models list');

    const list = $('#modelList');
    list.innerHTML = '';
    const models = data.models || [];

    for (const id of models) {
      const opt = document.createElement('option');
      opt.value = id;
      list.appendChild(opt);
    }

    if (!models.length) {
      toast('The provider returned no models.', 'error');
      return;
    }

    toast(`${models.length} models found — click the Model box and pick one.`);
    $('#fModel').focus();
  } catch (err) {
    toast(err.message || 'Could not load models', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Load';
  }
}

async function removeKey() {
  const provider = $('#fProvider').value;
  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey: null }),
    });
    state.server = await res.json();
    fillSettingsForm();
    renderProviderChip();
    toast('Saved key removed.');
  } catch {
    toast('Could not remove the key.', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* events + init                                                       */
/* ------------------------------------------------------------------ */

function bindEvents() {
  $('#btnMic').addEventListener('click', () => (state.listening ? stopListening() : startListening()));
  $('#btnAsk').addEventListener('click', () => {
    const box = $('#manualQ');
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    askQuestion(text);
  });
  $('#btnAskNow').addEventListener('click', () => {
    if (hearBuf || interimText) flushHeard();
    else toast('Nothing heard yet — is the mic on?');
  });
  $('#manualQ').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      $('#btnAsk').click();
    }
  });
  $('#btnClear').addEventListener('click', () => {
    state.items = [];
    state.activeId = null;
    renderHistory();
    renderActive(true);
    broadcast(true);
  });
  $('#btnCopy').addEventListener('click', async () => {
    const item = activeItem();
    if (!item || !item.a) return toast('No answer to copy yet.');
    try {
      await navigator.clipboard.writeText(item.a);
      toast('Answer copied.');
    } catch {
      toast('Copy failed.', 'error');
    }
  });
  $('#btnRegen').addEventListener('click', () => {
    const item = activeItem();
    if (!item) return toast('Ask a question first.');
    askQuestion(item.q, { reuseId: item.id });
  });
  $('#btnStop').addEventListener('click', () => {
    if (currentAbort) currentAbort.abort();
  });
  $('#btnPresent').addEventListener('click', openPresenter);
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnCloseSettings').addEventListener('click', () => $('#settingsDialog').close());
  $('#btnSaveSettings').addEventListener('click', saveSettings);
  $('#btnLoadModels').addEventListener('click', loadModels);
  $('#btnRemoveKey').addEventListener('click', removeKey);
  $('#btnRevealKey').addEventListener('click', () => {
    const input = $('#fApiKey');
    input.type = input.type === 'password' ? 'text' : 'password';
    $('#btnRevealKey').textContent = input.type === 'password' ? 'show' : 'hide';
  });

  $('#fProvider').addEventListener('change', () => {
    const defaults = (state.server && state.server.providers[$('#fProvider').value]) || {};
    $('#fModel').value = defaults.model || '';
    $('#fBaseUrl').value = defaults.baseUrl || '';
  });

  document.addEventListener('keydown', (e) => {
    const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]');

    if (!typing && !e.repeat && !e.ctrlKey && !e.metaKey && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      state.listening ? stopListening() : startListening();
      return;
    }

    if (e.altKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      state.listening ? stopListening() : startListening();
    }
  });

  window.addEventListener('beforeunload', () => {
    try {
      if (bc) bc.close();
    } catch {
      /* ignore */
    }
  });
}

function init() {
  // Drop the previous session's mirror, otherwise the presenter can show a stale answer.
  try {
    localStorage.removeItem(LS.state);
  } catch {
    /* ignore */
  }

  bindEvents();
  renderMic();
  renderHistory();
  renderActive();
  updateStatus();
  loadServerConfig();
  broadcast(true);

  if (!useWebSpeech && !(navigator.mediaDevices && window.MediaRecorder)) {
    toast('Mic capture is not available in this browser (just type your question).', 'error');
  }
}

init();

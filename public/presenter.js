'use strict';

/* Presenter view — big, readable answer for Meet / Teams window share. */

const FONT_KEY = 'ic.presenter.font';
const STATE_KEY = 'ic.lastState.v1';

const stage = document.getElementById('stage');
const qEl = document.getElementById('q');
const aEl = document.getElementById('a');
const metaEl = document.getElementById('meta');
const liveEl = document.querySelector('.live');
const dotEl = document.getElementById('dot');
const liveText = document.getElementById('liveText');

let fontSize = Number(localStorage.getItem(FONT_KEY)) || 34;
let last = null;

function applyFont() {
  fontSize = Math.max(18, Math.min(76, fontSize));
  document.documentElement.style.setProperty('--font-size', fontSize + 'px');
  try {
    localStorage.setItem(FONT_KEY, String(fontSize));
  } catch {
    /* ignore */
  }
}

function thinkingHtml() {
  return '<span class="thinking"><i></i><i></i><i></i> &nbsp;thinking…</span>';
}

function render(snapshot) {
  if (!snapshot) return;

  const questionChanged = !last || last.question !== snapshot.question;
  if (questionChanged) stage.scrollTop = 0;

  qEl.textContent = snapshot.question || 'Interview Copilot';

  if (snapshot.status === 'streaming' && !snapshot.answer) {
    aEl.innerHTML = thinkingHtml();
  } else if (snapshot.answer) {
    aEl.innerHTML = window.mdToHtml(snapshot.answer);
    if (snapshot.status === 'streaming') {
      const caret = document.createElement('span');
      caret.className = 'caret';
      aEl.appendChild(caret);
    }
  } else if (snapshot.status === 'error') {
    aEl.innerHTML = '<span class="idle">Answer failed — check the control panel.</span>';
  } else {
    aEl.innerHTML = '<span class="idle">Answer window ready — ask a question from the control panel.</span>';
  }

  metaEl.textContent = snapshot.total
    ? `Answer ${snapshot.index} of ${snapshot.total} · ${snapshot.provider || ''}`
    : snapshot.provider || 'waiting…';

  liveEl.classList.toggle('on', snapshot.status === 'streaming');
  liveEl.classList.toggle('err', snapshot.status === 'error');
  liveText.textContent =
    snapshot.status === 'streaming'
      ? 'generating'
      : snapshot.status === 'error'
      ? 'error'
      : snapshot.status === 'idle'
      ? 'standby'
      : 'ready';

  last = snapshot;
}

/* --- live channel from the control panel --- */

const bc = 'BroadcastChannel' in window ? new BroadcastChannel('ic-sync') : null;

if (bc) {
  bc.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === 'state') render(msg.state);
  };
}

const ping = () => {
  try {
    if (bc) bc.postMessage({ type: 'hello' });
  } catch {
    /* ignore */
  }
};

// The control panel answers "hello" with the latest state.
ping();
setTimeout(ping, 350);
setTimeout(ping, 1100);

// Fallback if BroadcastChannel is blocked / the panel was closed earlier.
window.addEventListener('storage', (event) => {
  if (event.key !== STATE_KEY || !event.newValue) return;
  try {
    render(JSON.parse(event.newValue));
  } catch {
    /* ignore */
  }
});

try {
  const seed = localStorage.getItem(STATE_KEY);
  if (seed) render(JSON.parse(seed));
} catch {
  /* ignore */
}

/* --- controls --- */

document.querySelectorAll('[data-font]').forEach((btn) => {
  btn.addEventListener('click', () => {
    fontSize += Number(btn.dataset.font);
    applyFont();
  });
});

document.getElementById('btnTop').addEventListener('click', () => {
  stage.scrollTop = 0;
});

document.getElementById('btnClose').addEventListener('click', () => window.close());

applyFont();

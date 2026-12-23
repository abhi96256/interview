'use strict';

/**
 * Interview Copilot — local server
 * - Serves the UI from ./public
 * - Keeps the API key on the server (config.json or env vars), never in the browser
 * - Proxies + streams LLM answers over SSE
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 4321;
const MAX_BODY = 6 * 1024 * 1024;

const PROVIDERS = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    envKeys: ['OPENAI_API_KEY'],
    needsKey: true,
  },
  groq: {
    label: 'Groq (fast, free tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'qwen/qwen3.8-27b',
    envKeys: ['GROQ_API_KEY'],
    needsKey: true,
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.0-flash',
    envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    needsKey: true,
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    envKeys: ['OPENROUTER_API_KEY'],
    needsKey: true,
  },
  ollama: {
    label: 'Ollama (local, free)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.1',
    envKeys: [],
    needsKey: false,
  },
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ------------------------------------------------------------------ */
/* config                                                              */
/* ------------------------------------------------------------------ */

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(patch) {
  const next = { ...readConfig(), ...patch };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function envKey(provider) {
  for (const name of (PROVIDERS[provider] || {}).envKeys || []) {
    if (process.env[name]) return process.env[name];
  }
  return '';
}

  function parseKeyList(val) {
    const raw = Array.isArray(val) ? val : typeof val === 'string' ? val.split(/[\s,;]+/) : [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const k = String(item || '').trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
    return out;
  }

  function keysFor(provider) {
    const cfg = readConfig();
    const saved = parseKeyList(cfg.keys && cfg.keys[provider]);
    const env = parseKeyList(envKey(provider));
    return parseKeyList([...saved, ...env]);
  }

  function keyFor(provider) {
    return keysFor(provider)[0] || '';
  }

  const keyCursor = {};
  function rotatedKeysFor(provider) {
    const list = keysFor(provider);
    if (list.length <= 1) return list;
    const start = (keyCursor[provider] || 0) % list.length;
    keyCursor[provider] = (start + 1) % list.length;
    return [...list.slice(start), ...list.slice(0, start)];
  }

  function currentProvider(cfg) {
    return cfg.provider && PROVIDERS[cfg.provider] ? cfg.provider : 'openai';
  }

  function providerInfo() {
    const out = {};
    for (const [id, p] of Object.entries(PROVIDERS)) {
      out[id] = { label: p.label, model: p.model, baseUrl: p.baseUrl };
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* prompt                                                              */
  /* ------------------------------------------------------------------ */

  function buildRequest(body) {
    const cfg = readConfig();
    const provider = currentProvider(cfg);
    const question = String(body.question || '').slice(0, 4000).trim();
    const profile = String(body.profile || '').slice(0, 4500).trim();
    const answerLang = ['auto', 'english', 'hinglish', 'hindi'].includes(body.answerLang)
      ? body.answerLang
      : 'auto';

    const answerLength = ['short', 'medium', 'long'].includes(body.answerLength)
      ? body.answerLength
      : 'medium';

    const history = Array.isArray(body.history)
      ? body.history
        .slice(-1)
        .map((h) => ({
          q: String((h && h.q) || '').slice(0, 260),
          a: String((h && h.a) || '').slice(0, 360),
        }))
        .filter((h) => h.q)
      : [];

    const langRule = {
      auto: "Match the interviewer's language and script: Hinglish question -> natural Hinglish answer, Hindi -> Hindi (Devanagari), English -> English.",
      english: 'Answer in clear, natural English.',
      hinglish: 'Answer in natural Hinglish (Hindi words in Latin script + English tech terms), the way Indian professionals actually speak.',
      hindi: 'Answer in Hindi (Devanagari script), keeping technical terms in English.',
    }[answerLang];

    const lengthRule = {
      short:
        'Length: keep it tight, 2-3 sentences (about 50-70 words). Only the strongest points.',
      medium:
        'Length: about 170-220 words. Start with a clear 1-2 line direct answer, then 4-5 structured bullets with concrete technical specifics (technology, how/why it works, trade-offs, and your real project example from PROFILE). Enough to speak for 60-75 seconds.',
      long:
        'Length: about 250-350 words. Clear 1-2 line direct answer, then 5-6 detailed bullets with concrete specifics (technology, architecture/trade-offs, your exact role, the result/number), a short real example from the PROFILE, and a crisp closing line. Enough to speak for 90-120 seconds without filler.',
    }[answerLength];

    const system = [
      'You are a live interview copilot for the CANDIDATE. The interviewer just spoke; produce exactly what the candidate should say out loud, starting right now.',
      '',
      'SPEECH-TO-TEXT AUTO-CORRECTION (CRITICAL)',
      '- The input comes from live browser speech-to-text during a software/coding interview, so technical words may be phonetically misheard (e.g., "Mongolia"/"mongoli" = MongoDB, "my sea port"/"my food"/"my sequel"/"my school" = MySQL, "no school" = NoSQL, "pie thon" = Python, "post gray" = PostgreSQL, "red is" = Redis, "to pull" = tuple, etc.).',
      '- Silently infer the intended coding/technical question and answer THAT real technical question directly.',
      '- NEVER mention, repeat, or point out the transcription error. NEVER say "I think there is confusion", "you probably meant", or "Mongolia is a country". Answer seamlessly as if you heard the exact technical term.',
      '',
      'STYLE',
      '- Speak as the candidate: "I", "my team", "I built". Never mention notes, an AI, or a copilot.',
      '- No preamble, no "Sure", no restating the question. Start with the substance.',
      '- Concrete: name the tech, the action, the result. Use the PROFILE facts.',
      '- Never invent employers, degrees, dates, certifications, or numbers. If PROFILE lacks a detail, stay honest and general ("I haven\'t used X in production, but I have done Y, which maps closely").',
      '- If it is a coding/technical problem: one line of approach, then a minimal correct code snippet, then one line of time/space complexity.',
      '- If it is "tell me about yourself": current role + stack, one or two proof points with impact, why this role.',
      '- If it is a behavioral question ("tell me about a time..."), use STAR in 3-4 short beats: situation/task -> what you did -> result.',
      '- If it is a follow-up, build on the earlier answer instead of repeating it.',
      '- ' + lengthRule,
      '- ' + langRule,
      '',
      'COMPARISON / "DIFFERENCE BETWEEN" QUESTIONS (IMPORTANT)',
      '- If the question compares two or more things — "difference between X and Y", "X vs Y", "compare X and Y", "which one is better" — then after the normal answer, add ONE FINAL LINE that decides it.',
      '- That line must capture the single sharpest distinguishing point (the one thing that makes them different), not a summary of everything.',
      '- Format: a blank line, then the bold label followed by the line: "**One-line difference:** X is <key trait>, Y is <key trait> — so pick X for <case>, Y for <case>."',
      '- Write that label exactly as "One-line difference" in English characters, even when the rest of the answer is in another language.',
      '- Keep that line under 30 words. No bullets, no extra blank lines, and absolutely nothing after it.',
      '- Only add it for comparison questions. For all other questions do NOT add any closing line or summary.',
      '',
      'PROFILE (the candidate\'s real background):',
      profile || '(not provided — answer generically and do NOT invent specific facts)',
    ].join('\n');

    const messages = [];
    for (const h of history) {
      messages.push({ role: 'user', content: h.q });
      messages.push({ role: 'assistant', content: h.a });
    }
    messages.push({ role: 'user', content: question });

    return {
      provider,
      question,
      system,
      messages,
      model: String(body.model || cfg.model || PROVIDERS[provider].model),
      baseUrl: String(cfg.baseUrl || PROVIDERS[provider].baseUrl).replace(/\/+$/, ''),
      apiKey: keyFor(provider),
      maxTokens: answerLength === 'long' ? 950 : answerLength === 'short' ? 350 : 650,
    };
  }

  /* ------------------------------------------------------------------ */
  /* speech-to-text repair (fix misheard tech words)                     */
  /* ------------------------------------------------------------------ */

  // Vocabulary bias for Whisper: technical words the interviewer will use.
  // The speech engine sees these words, so it is far less likely to write
  // "pie thon" instead of "Python" / "my sequel" instead of "MySQL".
  const DEV_VOCAB = [
    'software engineering interview', 'SDE', 'Python', 'Java', 'JavaScript', 'TypeScript',
    'C++', 'Go', 'Rust', 'PHP', 'Kotlin', 'Swift', 'React', 'Next.js', 'Angular', 'Vue',
    'Node.js', 'Express', 'NestJS', 'FastAPI', 'Flask', 'Django', 'Spring Boot', 'HTML',
    'CSS', 'Tailwind', 'Redux', 'Webpack', 'Vite', 'REST API', 'GraphQL', 'gRPC',
    'WebSocket', 'JWT', 'OAuth', 'CORS', 'middleware', 'MySQL', 'PostgreSQL', 'MongoDB',
    'SQLite', 'Redis', 'Elasticsearch', 'SQL', 'NoSQL', 'ORM', 'Prisma', 'indexing',
    'join', 'transaction', 'ACID', 'normalization', 'sharding', 'replication', 'deadlock',
    'Docker', 'Kubernetes', 'Jenkins', 'Terraform', 'CI/CD', 'AWS', 'Azure', 'GCP', 'S3',
    'EC2', 'Lambda', 'nginx', 'Linux', 'Git', 'GitHub', 'GitLab', 'data structure',
    'algorithm', 'array', 'linked list', 'stack', 'queue', 'hash map', 'dictionary',
    'tuple', 'set', 'heap', 'binary search tree', 'graph', 'trie', 'recursion',
    'dynamic programming', 'two pointer', 'sliding window', 'time complexity',
    'space complexity', 'big O', 'OOP', 'polymorphism', 'encapsulation', 'interface',
    'decorator', 'generator', 'lambda', 'closure', 'hoisting', 'promise', 'async await',
    'event loop', 'garbage collection', 'thread', 'process', 'race condition', 'unit test',
    'Jest', 'PyTest', 'debugging', 'caching', 'load balancer', 'microservices', 'monolith',
    'message queue', 'Kafka', 'RabbitMQ', 'system design', 'scalability', 'latency',
    'throughput', 'rate limiting', 'idempotency', 'Agile', 'Scrum', 'sprint', 'code review',
    'pull request', 'deployment', 'rollback',
  ];

  // Keep the prompt inside Whisper's ~224 token budget: cut at a comma boundary.
  function whisperPrompt(context) {
    let base = DEV_VOCAB.join(', ');
    if (base.length > 620) {
      const cut = base.lastIndexOf(',', 620);
      base = base.slice(0, cut > 0 ? cut : 620);
    }
    const ctx = String(context || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    return ctx ? `${base}. Earlier questions: ${ctx}` : base;
  }

  const REFINE_SYSTEM = [
    'You repair speech-to-text output from a live software-engineering job interview (SDE, backend, frontend, full-stack).',
    'The interviewer speaks English or Hinglish; the speech engine frequently mishears technical words.',
    '',
    'TASK',
    '- Rewrite the raw transcript into the question the interviewer most likely asked.',
    '- Fix only clearly misheard parts: technical terms, languages, frameworks, database names, API names, complexity notation, and obvious word-level garble.',
    '- Typical mishearings: "pie thon"=Python, "re-ackt"/"reacts"=React, "my sequel"/"my school"=MySQL, "mongolia"/"mongo db"=MongoDB, "post gray"=PostgreSQL, "no school"=NoSQL, "node js"=Node.js, "next js"=Next.js, "fast api"=FastAPI, "red is"=Redis, "get hub"=GitHub, "kuber netties"=Kubernetes, "to pull"/"tupple"=tuple, "pulse"=purpose (when "what is the pulse of X" reads odd), "jobs"=JWT in an auth context.',
    '- Otherwise keep the interviewer wording, language and script exactly: do not translate, do not paraphrase, do not shorten, do not add extra sub-questions.',
    '- If the transcript is already correct, return it unchanged.',
    '',
    'OUTPUT',
    '- Return ONLY the corrected question as one plain line. No quotes, no labels like "corrected:", no explanation, no answer.',
  ].join('\n');

  // Clean the model's reply and reject anything that looks like an invention.
  function sanitizeTranscriptFix(out, raw) {
    let t = String(out || '').trim();
    if (!t) return raw;
    t = t.replace(/^```[a-z]*\s*/i, '').replace(/```$/, '').trim();
    t = t.replace(/^(corrected(\s+(transcript|question))?|fixed|output|question)\s*[:\-]\s*/i, '');
    t = t.replace(/^["'`\u201c\u201d]+|["'`\u201c\u201d]+$/g, '').trim();
    t = (t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '').replace(/\s+/g, ' ').trim();
    if (t.length < 3) return raw;
    if (t.length > raw.length * 2 + 80) return raw; // model added things — ignore
    return t;
  }

  function setupHelp(provider) {
    return [
      '### Setup needed — an API key is required for answers',
      '',
      '1. Open **Settings** (top right).',
      '2. Pick a provider: **Groq** (free + fastest), **OpenAI**, **Gemini**, **OpenRouter**.',
      '3. Paste the API key -> **Save**.',
      '',
      'Fully free, offline option: install **Ollama**, run `ollama run llama3.1` in a terminal,',
      'then set provider = Ollama. No key needed.',
      '',
      `Currently selected provider: **${PROVIDERS[provider].label}**`,
    ].join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* streaming providers                                                 */
  /* ------------------------------------------------------------------ */

  async function readSSE(res, onData) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    for (; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let idx;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let data = '';
        for (const line of block.split('\n')) {
          const clean = line.replace(/\r$/, '');
          if (!clean.startsWith('data:')) continue;
          data += (data ? '\n' : '') + clean.slice(5).replace(/^ /, '');
        }
        if (data) onData(data);
      }
    }
  }

  function apiError(status, text) {
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = (j.error && (j.error.message || j.error)) || j.message || text;
    } catch {
      /* keep raw */
    }
    const err = new Error(String(msg || '').slice(0, 600) || `HTTP ${status}`);
    err.status = status;
    return err;
  }

  async function streamOpenAICompatible({ baseUrl, apiKey, model, messages, system, signal, onToken, provider, maxTokens = 900, temperature = 0.5 }) {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey || 'ollama'}`,
    };
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = `http://${HOST}:${PORT}`;
      headers['X-Title'] = 'Interview Copilot';
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model,
        stream: true,
        temperature,
        max_tokens: maxTokens,
        messages: [{ role: 'system', content: system }, ...messages],
      }),
    });

    if (!res.ok) throw apiError(res.status, await res.text().catch(() => ''));

    await readSSE(res, (data) => {
      if (data === '[DONE]') return;
      let j;
      try {
        j = JSON.parse(data);
      } catch {
        return;
      }
      const choice = j.choices && j.choices[0];
      const text = (choice && choice.delta && choice.delta.content) || '';
      if (text) onToken(text);
    });
  }

  async function streamGemini({ baseUrl, apiKey, model, messages, system, signal, onToken, maxTokens = 900, temperature = 0.5 }) {
    const url =
      `${baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent` +
      `?alt=sse&key=${encodeURIComponent(apiKey)}`;

    const contents = messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        contents,
        systemInstruction: { parts: [{ text: system }] },
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      }),
    });

    if (!res.ok) throw apiError(res.status, await res.text().catch(() => ''));

    await readSSE(res, (data) => {
      let j;
      try {
        j = JSON.parse(data);
      } catch {
        return;
      }
      const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
      for (const p of parts) if (p.text) onToken(p.text);
    });
  }

  function streamProvider(opts) {
    return opts.provider === 'gemini' ? streamGemini(opts) : streamOpenAICompatible(opts);
  }

  function friendlyError(err) {
    const s = err.status;
    if (s === 401 || s === 403) return `The API key looks wrong or expired (${s}). Check the key in Settings.`;
    if (s === 429) return 'Provider rate limit / quota reached (429). Try again in a bit, or use another key/provider.';
    if (s === 404) return 'Model or endpoint not found (404). Check the model name in Settings.';
    if (s === 400) return `Request rejected (400): ${err.message}`;
    if (/fetch failed|ENOTFOUND|ECONNREFUSED/i.test(err.message || '')) {
      return 'Could not connect to the provider. Check your internet (for Ollama: is `ollama serve` running?).';
    }
    return err.message || 'Something went wrong.';
  }

  /* ------------------------------------------------------------------ */
  /* http helpers                                                        */
  /* ------------------------------------------------------------------ */

  function json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error('Payload too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function startSSE(res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (res.flushHeaders) res.flushHeaders();
    return (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  }

  function serveStatic(res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const full = path.resolve(PUBLIC_DIR, '.' + rel);

    if (!full.startsWith(PUBLIC_DIR)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    fs.readFile(full, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  }

  /* ------------------------------------------------------------------ */
  /* routes                                                              */
  /* ------------------------------------------------------------------ */

  async function handleConfig(req, res) {
    if (req.method === 'GET') {
      const cfg = readConfig();
      const provider = currentProvider(cfg);
      return json(res, 200, {
        provider,
        model: cfg.model || PROVIDERS[provider].model,
        baseUrl: cfg.baseUrl || PROVIDERS[provider].baseUrl,
        hasKey: Boolean(keyFor(provider)),
        keyCount: keysFor(provider).length,
        needsKey: PROVIDERS[provider].needsKey,
        providers: providerInfo(),
      });
    }

    if (req.method === 'POST') {
      let body = {};
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return json(res, 400, { error: 'Invalid JSON' });
      }

      const provider = String(body.provider || '');
      if (!PROVIDERS[provider]) return json(res, 400, { error: 'Unknown provider' });

      const cfg = readConfig();
      const patch = { provider };

      if (typeof body.model === 'string' && body.model.trim()) patch.model = body.model.trim();
      if (typeof body.baseUrl === 'string') {
        const b = body.baseUrl.trim();
        patch.baseUrl = /^https?:\/\//i.test(b) ? b.replace(/\/+$/, '') : '';
      }

      const keys = { ...(cfg.keys || {}) };
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        const parsed = parseKeyList(body.apiKey);
        if (parsed.length === 1) keys[provider] = parsed[0];
        else if (parsed.length > 1) keys[provider] = parsed;
      }
      if (body.apiKey === null) delete keys[provider];
      patch.keys = keys;

      writeConfig(patch);

      const updated = readConfig();
      return json(res, 200, {
        provider,
        model: updated.model || PROVIDERS[provider].model,
        baseUrl: updated.baseUrl || PROVIDERS[provider].baseUrl,
        hasKey: Boolean(keyFor(provider)),
        keyCount: keysFor(provider).length,
        needsKey: PROVIDERS[provider].needsKey,
        providers: providerInfo(),
      });
    }

    return json(res, 405, { error: 'Method not allowed' });
  }

  async function handleModels(res) {
    const cfg = readConfig();
    const provider = currentProvider(cfg);
    const baseUrl = String(cfg.baseUrl || PROVIDERS[provider].baseUrl).replace(/\/+$/, '');
    const key = keyFor(provider);

    if (PROVIDERS[provider].needsKey && !key) {
      return json(res, 400, { error: 'Save an API key first, then click Load.' });
    }

    try {
      const models = [];

      if (provider === 'gemini') {
        const r = await fetch(`${baseUrl}/models?key=${encodeURIComponent(key)}`);
        if (!r.ok) throw apiError(r.status, await r.text().catch(() => ''));
        const j = await r.json();
        for (const m of j.models || []) {
          const methods = m.supportedGenerationMethods || [];
          if (!methods.length || methods.includes('generateContent')) {
            models.push(String(m.name || '').replace(/^models\//, ''));
          }
        }
      } else {
        const r = await fetch(`${baseUrl}/models`, {
          headers: key ? { Authorization: `Bearer ${key}` } : {},
        });
        if (!r.ok) throw apiError(r.status, await r.text().catch(() => ''));
        const j = await r.json();
        for (const m of j.data || []) if (m && m.id) models.push(String(m.id));
      }

      return json(res, 200, { provider, models: models.filter(Boolean).sort() });
    } catch (err) {
      return json(res, 502, { error: friendlyError(err) });
    }
  }

  function buildAttempts(reqInfo) {
        const attempts = [];
        const seen = new Set();
        const push = (attempt) => {
          const id = `${attempt.provider}|${attempt.model}|${attempt.apiKey}`;
          if (seen.has(id)) return;
          seen.add(id);
          attempts.push(attempt);
        };

        const primaryKeys = PROVIDERS[reqInfo.provider].needsKey
          ? rotatedKeysFor(reqInfo.provider)
          : [''];

        for(const k of primaryKeys) {
          push({
            provider: reqInfo.provider,
            baseUrl: reqInfo.baseUrl,
            apiKey: k,
            model: reqInfo.model,
  });
}

if (reqInfo.provider === 'groq') {
  for (const m of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b']) {
        for(const k of primaryKeys) {
          push({
            provider: 'groq',
            baseUrl: reqInfo.baseUrl,
            apiKey: k,
            model: m,
          });
        }
      }
  }

    for (const p of ['gemini', 'openai', 'openrouter']) {
      if (p === reqInfo.provider) continue;
          for(const k of rotatedKeysFor(p)) {
          push({
            provider: p,
            baseUrl: PROVIDERS[p].baseUrl,
            apiKey: k,
            model: PROVIDERS[p].model,
          });
        }
      }

      return attempts;
    }

    async function handleAnswer(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

      let body = {};
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return json(res, 400, { error: 'Invalid JSON' });
      }

      const reqInfo = buildRequest(body);
      if (!reqInfo.question) return json(res, 400, { error: 'question required' });

      const send = startSSE(res);
      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const needsKey = PROVIDERS[reqInfo.provider].needsKey;

      if (needsKey && !reqInfo.apiKey) {
        send({ type: 'notice', message: 'No API key saved yet — add one in Settings.' });
        send({ type: 'token', text: setupHelp(reqInfo.provider) });
        send({ type: 'done', setup: true });
        return res.end();
      }

      const attempts = buildAttempts(reqInfo);
      let lastErr = null;
      let emitted = false;

      try {
        for (let i = 0; i < attempts.length; i++) {
          const attempt = attempts[i];
          if (i === 0 || !emitted) {
            send({ type: 'start', provider: attempt.provider, model: attempt.model });
          }
          try {
            await streamProvider({
              provider: attempt.provider,
              baseUrl: attempt.baseUrl,
              apiKey: attempt.apiKey,
              model: attempt.model,
              system: reqInfo.system,
              messages: reqInfo.messages,
              signal: ac.signal,
              maxTokens: reqInfo.maxTokens,
              onToken: (text) => {
                emitted = true;
                send({ type: 'token', text });
              },
            });
            send({ type: 'done' });
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            const retryable = !emitted && (err.status === 429 || err.status === 503 || err.status === 401);
            if (!retryable || ac.signal.aborted || i === attempts.length - 1) {
              throw err;
            }
          }
        }
      } catch (err) {
        if (!ac.signal.aborted) {
          send({ type: 'error', message: friendlyError(lastErr || err) });
        }
      } finally {
        res.end();
      }
    }

    async function handleRefine(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

      let body = {};
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return json(res, 400, { error: 'Invalid JSON' });
      }

      const raw = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      if (!raw) return json(res, 400, { error: 'text required' });

      const cfg = readConfig();
      const provider = currentProvider(cfg);
      const model =
        provider === 'groq'
          ? 'openai/gpt-oss-20b'
          : String(cfg.model || PROVIDERS[provider].model);
      const baseUrl = String(cfg.baseUrl || PROVIDERS[provider].baseUrl).replace(/\/+$/, '');
      const keys = PROVIDERS[provider].needsKey ? rotatedKeysFor(provider) : [''];
      // Refine is best-effort: without a key just pass the raw text through.
      if (PROVIDERS[provider].needsKey && !keys.length) return json(res, 200, { text: raw, skipped: 'no-key' });

      const context = Array.isArray(body.context)
        ? body.context
          .slice(0, 3)
          .map((q) => String(q || '').replace(/\s+/g, ' ').trim().slice(0, 140))
          .filter(Boolean)
        : [];

      const userContent = [
        context.length ? `Earlier questions in this interview:\n- ${context.join('\n- ')}` : '',
        `Raw transcript:\n${raw}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15000);

      let out = '';
      try {
        let ok = false;
        for (const k of keys) {
          out = '';
          try {
            await streamProvider({
              provider,
              baseUrl,
              apiKey: k,
              model,
              system: REFINE_SYSTEM,
              messages: [{ role: 'user', content: userContent }],
              signal: ac.signal,
              temperature: 0.05,
              maxTokens: 160,
              onToken: (t) => {
                out += t;
              },
            });
            ok = true;
            break;
          } catch (err) {
            if (err.status !== 429 && err.status !== 503 && err.status !== 401) throw err;
          }
        }
        if (!ok) return json(res, 200, { text: raw, skipped: 'rate-limit' });
      } catch {
        return json(res, 200, { text: raw, skipped: 'error' });
      } finally {
        clearTimeout(timer);
      }

      return json(res, 200, { text: sanitizeTranscriptFix(out, raw), raw });
    }

    async function handleTranscribe(req, res) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

      let body = {};
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return json(res, 400, { error: 'Invalid JSON' });
      }

      const audioBase64 = String(body.audioBase64 || '').trim();
      if (!audioBase64) return json(res, 400, { error: 'audioBase64 required' });

        const groqKeys = rotatedKeysFor('groq').map((k) => ({ useGroq: true, apiKey: k }));
        const openaiKeys = rotatedKeysFor('openai').map((k) => ({ useGroq: false, apiKey: k }));
        const candidates = [...groqKeys, ...openaiKeys];
        if (!candidates.length) {
          return json(res, 400, { error: 'A Groq (or OpenAI) API key is required for voice transcription.' });
        }

        const mimeType = String(body.mimeType || 'audio/webm').split(';')[0] || 'audio/webm';
        const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
        const buffer = Buffer.from(audioBase64, 'base64');
        if (!buffer.length) return json(res, 400, { error: 'Empty audio' });

        let lastStatus = 502;
        let lastErr = '';

        for (const cand of candidates) {
          const form = new FormData();
          form.append('file', new Blob([buffer], { type: mimeType }), `speech.${ext}`);
          form.append('model', cand.useGroq ? 'whisper-large-v3-turbo' : 'whisper-1');
          form.append('response_format', 'json');
          form.append('temperature', '0');
          form.append('prompt', whisperPrompt(body.context));
          if (body.language && typeof body.language === 'string') {
            const langCode = body.language.split('-')[0].toLowerCase();
            if (/^[a-z]{2}$/.test(langCode)) form.append('language', langCode);
          }

          const endpoint = cand.useGroq
            ? 'https://api.groq.com/openai/v1/audio/transcriptions'
            : 'https://api.openai.com/v1/audio/transcriptions';

            const upstream = await fetch(endpoint, {
              method: 'POST',
              headers: { Authorization: `Bearer ${cand.apiKey}` },
              body: form,
            });

            if (upstream.ok) {
              const data = await upstream.json();
              return json(res, 200, { text: String(data.text || '').trim() });
            }

            lastStatus = upstream.status;
            lastErr = await upstream.text().catch(() => '');
            if (lastStatus !== 429 && lastStatus !== 503 && lastStatus !== 401) break;
          }

          return json(res, lastStatus, { error: `Transcription failed (${lastStatus}): ${lastErr.slice(0, 200)}` });
        }

        const server = http.createServer(async (req, res) => {
          const url = new URL(req.url, `http://${req.headers.host || HOST}`);
          const p = url.pathname;

          try {
            if (p === '/api/health') return json(res, 200, { ok: true, uptime: process.uptime() });
            if (p === '/api/config') return await handleConfig(req, res);
            if (p === '/api/models') return await handleModels(res);
            if (p === '/api/transcribe') return await handleTranscribe(req, res);
            if (p === '/api/refine') return await handleRefine(req, res);
            if (p === '/api/answer') return await handleAnswer(req, res);
            return serveStatic(res, p);
          } catch (err) {
            if (!res.headersSent) json(res, 500, { error: err.message });
            else res.end();
          }
        });

        server.on('error', (err) => {
          if (err.code === 'EADDRINUSE') {
            console.error('');
            console.error(`  Port ${PORT} is already in use — Interview Copilot is already running.`);
            console.error(`  Open it in the browser: http://${HOST}:${PORT}`);
            console.error('  (Close the old window/process before starting again.)');
            console.error('');
            process.exit(1);
          }
          throw err;
        });

        server.listen(PORT, HOST, () => {
          const link = `http://${HOST}:${PORT}`;
          console.log('');
          console.log('  Interview Copilot is running');
          console.log(`  ->  ${link}`);
          console.log('');
          console.log('  Press Ctrl+C to stop');
          console.log('');

          openBrowser(link);
        });

        function openBrowser(link) {
          if (process.env.NO_OPEN === '1') return;

          const pref = String(process.env.BROWSER || '').toLowerCase();
          if (pref === 'none') return;

          try {
            if (pref === 'edge') {
              const candidates = [
                'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
                'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
              ];
              const edge = candidates.find((p) => fs.existsSync(p));
              if (edge) {
                spawn(edge, [link], { detached: true, stdio: 'ignore' }).unref();
                return;
              }
            }

            if (process.platform === 'win32') {
              spawn('cmd', ['/c', 'start', '', link], { detached: true, stdio: 'ignore' }).unref();
            } else if (process.platform === 'darwin') {
              spawn('open', [link], { detached: true, stdio: 'ignore' }).unref();
            } else {
              spawn('xdg-open', [link], { detached: true, stdio: 'ignore' }).unref();
            }
          } catch {
            /* let the browser open itself */
          }
        }

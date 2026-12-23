# Interview Copilot

A local interview assistant that:

1. **Listens to the interviewer's question** through your mic and turns it into live text (speech-to-text).
2. **Drafts the answer with AI** using your resume/profile, ready to speak out loud.
3. **Shows a presenter window** you can share as a window in Google Meet / Microsoft Teams.

Everything runs on your own computer. Nothing to install except Node.js.

---

## 1. How to run it

You need Node.js 18+ (you have 22 ✅).

```bat
cd C:\Users\lenovo\Desktop\interview
node server.js
```

Or just double-click `start.bat`.

The browser opens automatically: **http://127.0.0.1:4321**
If it does not open, paste that link yourself (Chrome or Edge — Firefox does not support mic-to-text).

To stop the server, press `Ctrl + C` in the terminal.

---

## 2. Add an AI key (one-time setup)

If no key is saved, the answer panel shows setup instructions. Steps:

1. Open **Settings** (top right).
2. Pick a **Provider**, paste your **API key**, then **Save**.

| Provider | Free? | Notes |
|---|---|---|
| **Groq** | Yes, free tier | Fastest. Best for interviews. Key: console.groq.com |
| **Google Gemini** | Yes, free tier | Key from aistudio.google.com/apikey |
| **OpenAI** | Paid | platform.openai.com/api-keys |
| **OpenRouter** | Paid / free models | openrouter.ai/keys |
| **Ollama** | 100% free + offline | Install it, then run `ollama run llama3.1`. No key needed. |

The key is stored **only on this computer**, in `config.json`. It is never saved in the browser and never sent anywhere except to the provider you picked.

> If you use Ollama, keep `ollama serve` (or `ollama run llama3.1`) running in a terminal first.

---

## 3. Important: fill in your profile

Open Settings → **Your profile / resume** and paste:

- current role, company, tech stack
- 2–4 projects (what you built, which tech, what the result was)
- achievements and real numbers (only if they are true)
- the job description you are interviewing for

The AI answers only from these facts. With an empty profile the answers stay generic. This text is stored in your browser only.

---

## 4. During the interview

1. Press **Start listening** (or the **`M`** key). Allow mic permission.
2. The interviewer speaks → the question appears live in the caption box.
3. About 1.5 s after they stop talking, the question is sent to the AI and the answer streams in.
4. Press **Present window** — a clean answer window opens.
5. Share that window in Meet/Teams:
   - **Google Meet**: Present now → **A window** → pick "Answer — Interview Copilot".
   - **Microsoft Teams**: Share → **Window** → pick "Answer — Interview Copilot".
6. In the presenter window, move the mouse to reveal `A- / A+` (font size) and `↑` (back to top).

**Answer length**: Settings → **Answer length** → `Short` / `Medium` / `Detailed`. **Detailed** works best in interviews (200-300 words, structured bullets); use Medium when you want it short.

**Forgot the model name?** Settings → press **Load** next to the Model field — it lists the models available from the provider (for example `llama-3.3-70b-versatile`, `llama3.1:latest`). This avoids "model decommissioned" errors.

### Shortcuts

| Shortcut | What it does |
|---|---|
| `M` | mic on / off (works anywhere except while typing in a text box) |
| `Alt + L` | mic on / off (alternative) |
| `Ctrl + Enter` (in the type box) | send the typed question |
| `Ask what I heard` | send what the mic heard right now, without waiting |
| `Regenerate` | a fresh answer to the same question |
| `Stop` | stop answer generation |

---

## 5. Watch out: the headphones issue

The browser mic listens to **your microphone**, not to your computer's speakers.

- If you wear **headphones**, the interviewer's voice never reaches your mic → auto-transcribe will not work.
- Fixes:
  1. Take the interview on **speakers** (no headphones), or
  2. On Windows, enable **Stereo Mix** (Sound → Recording → right click → Show disabled devices → Stereo Mix → Enable), then in Chrome site settings → Microphone → choose Stereo Mix, or
  3. Simplest fallback: **type/paste** the question — the AI answers the same way.

Sharing the presenter window keeps your other windows private (only the window you pick is visible).

---

## 6. Troubleshooting

| Problem | Fix |
|---|---|
| Chrome says "Quit Google Chrome and try again" | Quit Chrome completely (Ctrl+Shift+Q, or Task Manager → chrome.exe → End task), then reopen. Do not run `start.bat` as administrator. If it still happens, use `start-edge.bat`. |
| Mic button does nothing | Use Chrome/Edge, allow the mic in site settings, reload the page |
| "No API key" | Save a key in Settings (or run Ollama) |
| `404` / "model decommissioned" | Settings → **Load** next to the Model field, pick an available model, Save. Groq retires old models. |
| `401` error | Wrong or expired key — paste a new one |
| `429` error | Free quota used up — wait a bit or switch provider |
| Cannot connect to Ollama | Is `ollama serve` running? Does `http://127.0.0.1:11434` open? |
| Port already in use | `set PORT=4400 && node server.js` |
| Presenter window is blank | Keep the control-panel tab open (it is the source) |

---

## 7. Privacy

- Audio is never recorded — speech-to-text runs in the browser's built-in engine (Chrome/Edge).
- Only the question text and your profile go to the AI provider.
- The API key stays local in `config.json` (do not commit this file — it is already in `.gitignore`).

---

## 8. A small note

This tool is an assistant for **your own notes and memory**. Before using it in any interview or exam, check the company's rules — some companies do not allow recording or assistance. Be honest; the tool should only help you speak in a more structured way.

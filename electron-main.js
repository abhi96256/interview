'use strict';

const { app, BrowserWindow, session, globalShortcut } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 4321;
const APP_URL = `http://${HOST}:${PORT}`;

let mainWin = null;
let serverProc = null;

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/api/health`, { timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureServer() {
  if (await checkHealth()) return;

  serverProc = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: { ...process.env, NO_OPEN: '1', ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'ignore',
  });

  for (let i = 0; i < 30; i++) {
    if (await checkHealth()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

function protectWindow(win) {
  if (!win || win.isDestroyed()) return;
  // Windows SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE) — hides window from Meet/Teams/Zoom screen share
  win.setContentProtection(true);
  win.setMenuBarVisibility(false);
}

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 760,
    minHeight: 540,
    title: 'Interview Copilot (Protected)',
    backgroundColor: '#090d16',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  protectWindow(mainWin);

  mainWin.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 960,
      height: 720,
      backgroundColor: '#090d16',
      autoHideMenuBar: true,
    },
  }));

  mainWin.webContents.on('did-create-window', (childWin) => {
    protectWindow(childWin);
  });

  mainWin.loadURL(APP_URL);

  mainWin.on('closed', () => {
    mainWin = null;
  });
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL() || '';
    if (url.startsWith(APP_URL) && (permission === 'media' || permission === 'clipboard-read')) {
      return callback(true);
    }
    return callback(false);
  });

  await ensureServer();
  createWindow();

  globalShortcut.register('Alt+H', () => {
    if (!mainWin) return;
    if (mainWin.isVisible()) mainWin.hide();
    else {
      mainWin.show();
      mainWin.focus();
    }
  });

  globalShortcut.register('Alt+T', () => {
    if (!mainWin) return;
    mainWin.setAlwaysOnTop(!mainWin.isAlwaysOnTop(), 'floating');
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (serverProc && !serverProc.killed) {
    try {
      serverProc.kill();
    } catch {
      /* ignore */
    }
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

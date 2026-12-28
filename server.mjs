import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { exec, execFile, spawn } from 'node:child_process';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT) || 4173;
const url = `http://localhost:${port}/`;
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary',
};
const openBrowser = () => {
  if (!process.argv.includes('--no-open')) exec(`${{ win32: 'start ""', darwin: 'open' }[process.platform] ?? 'xdg-open'} "${url}"`);
};

const helper = join(root, 'native', 'loopback.exe'), source = join(root, 'native', 'loopback.cs');
const age = (f) => stat(f).then((s) => s.mtimeMs, () => 0);
const linux = process.platform === 'linux';
const run = (cmd, args) => new Promise((ok, fail) => execFile(cmd, args, { timeout: 4000 }, (e, out) => (e ? fail(e) : ok(out.trim()))));
const defaultSink = () => run('pactl', ['get-default-sink']);
async function buildHelper() {
  if (linux) {
    await Promise.all([run('parec', ['--version']), run('pactl', ['--version'])]).catch(() => { throw new Error('To play to this device\'s sound, install parec and pactl (package pulseaudio-utils, or libpulse on Arch), then start Ringroad again.'); });
    return;
  }
  if (process.platform !== 'win32') throw new Error('Direct device sound needs Windows or Linux.');
  if (await age(helper) >= await age(source)) return;
  const csc = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await new Promise((ok, fail) => execFile(csc, ['/nologo', '/optimize', `/out:${helper}`, source], { windowsHide: true }, (e, out) => (e ? fail(new Error(out || e.message)) : ok())));
}
const built = buildHelper();
built.catch((e) => console.log(`Direct device sound is off, so ${linux ? 'use a music file, the microphone or the built-in track' : 'the browser will ask to share the screen'} instead. ${e.message}`));

// Works with PulseAudio and with PipeWire's PulseAudio service. Every output has a monitor that records what it plays.
async function sendMonitor(res) {
  let tap, sink, sent = 0, why = '', closed = false;
  const write = (d) => {
    if (closed) return;
    if (!res.headersSent) { res.socket?.setNoDelay(true); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); }
    if (res.writableLength < 200000) { res.write(d); sent += d.length; }
  };
  const end = () => { if (closed) return; if (!res.headersSent) res.writeHead(503); res.end(res.headersSent && sent ? undefined : why.trim() || 'Device sound is unavailable.'); };
  const listen = () => {
    const mine = tap = spawn('parec', ['--device=@DEFAULT_MONITOR@', '--format=float32le', '--rate=48000', '--channels=1', '--latency-msec=20', '--client-name=Ringroad'], { stdio: ['ignore', 'pipe', 'pipe'] });
    mine.stdout.on('data', (d) => { if (mine === tap) write(d); });
    mine.stderr.on('data', (d) => { why += d; });
    mine.on('error', (e) => { why = e.message; });
    mine.on('close', () => { if (mine === tap) end(); });
  };
  // PipeWire sends nothing from an idle output, and the page would give up waiting.
  const idle = setTimeout(() => { if (!sent && tap?.exitCode === null) write(Buffer.alloc(3840)); }, 1200);
  const follow = setInterval(async () => {
    const next = await defaultSink().catch(() => sink);
    if (closed || next === sink) return;
    sink = next;
    const old = tap;
    // Samples are 4 bytes, so finish a split one before the next stream starts.
    if (sent % 4) write(Buffer.alloc(4 - sent % 4));
    listen();
    old.kill();
  }, 1500);
  res.on('close', () => { closed = true; clearTimeout(idle); clearInterval(follow); tap?.kill(); });
  sink = await defaultSink().catch(() => undefined);
  if (!closed) listen();
}

async function sendAudio(req, res) {
  // Only the game's own page may listen to this computer.
  const own = [`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host) && req.headers['sec-fetch-site'] === 'same-origin';
  if (!own) { res.writeHead(403).end('Not allowed'); return; }
  try { await built; } catch (e) { res.writeHead(503).end(e.message); return; }
  if (res.destroyed) return;
  if (linux) { sendMonitor(res); return; }
  const tap = spawn(helper, { windowsHide: true });
  let why = '';
  const refuse = () => { if (!res.headersSent) res.writeHead(503); res.end(res.headersSent ? undefined : why || 'Device sound is unavailable.'); };
  tap.stderr.on('data', (d) => { why += d; });
  tap.stdin.on('error', () => {});
  tap.on('error', (e) => { why = e.message; refuse(); });
  tap.on('close', () => { if (!res.writableEnded) refuse(); });
  tap.stdout.on('data', (d) => {
    if (!res.headersSent) { res.socket?.setNoDelay(true); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); }
    if (res.writableLength < 200000) res.write(d);
  });
  res.on('close', () => tap.kill());
}

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, url).pathname);
    if (path === '/audio') { await sendAudio(req, res); return; }
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error('outside root');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`Port ${port} is busy. If Ringroad is already running, use the window that is open. Otherwise set PORT to another number.`);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => { console.log(`Ringroad is running at ${url}\nClose this window to stop it.`); openBrowser(); });

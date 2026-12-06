import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

// Game bridge (Claude & Antigravity CLI), dev only. The in-game overlay (src/dev/claudeBridge.ts)
// posts a message here; this saves the screenshot and debug report under scratch/claude-bridge/ and
// types one line into the iTerm2 session running `claude` or `agy`, as if typed at the keyboard.
// `apply: 'serve'` keeps it out of `vite build`.
//
//   GET  /__claude/sessions  iTerm2 sessions whose tty runs a `claude` or `agy` process
//   POST /__claude/send      { sessionId, message, screenshot?: dataURL, debug?: string, dryRun? }

const OUT_DIR = 'scratch/claude-bridge';
const MAX_BODY = 40 * 1024 * 1024;
// Text and Return go in two writes: one chunk could read as a paste, with Return as a new line.
const SUBMIT_DELAY_S = 0.25;

type AgentKind = 'claude' | 'antigravity';

interface Session {
  id: string;
  agent: AgentKind;
  tty: string;
  name: string;
  busy: boolean;
  cwd: string;
  sameProject: boolean;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)
    );
  });
}

const LIST_SCRIPT = `
if application "iTerm2" is not running then return ""
-- Inside the tell block "tab" means an iTerm2 tab, so the separator is taken out here.
set TB to tab
tell application "iTerm2"
  set out to ""
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        set out to out & (id of s) & TB & (tty of s) & TB & (is processing of s) & TB & (name of s) & linefeed
      end repeat
    end repeat
  end repeat
  return out
end tell`;

const WRITE_SCRIPT = `
on run argv
  set sid to item 1 of argv
  set msg to item 2 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if (id of s) is sid then
            tell s to write text msg newline NO
            delay ${SUBMIT_DELAY_S}
            tell s to write text ""
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  error "session not found: " & sid
end run`;

// tty ("ttys002") -> { cwd, agent } for claude or agy processes on it.
async function agentTtys(): Promise<Map<string, { cwd: string; agent: AgentKind }>> {
  const out = await run('ps', ['-axo', 'pid=,tty=,comm=']);
  const found = new Map<string, { cwd: string; agent: AgentKind }>();
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
    if (!m || m[2] === '??') continue;
    const bin = path.basename(m[3]);
    const agent: AgentKind | null = bin === 'claude' ? 'claude' : bin === 'agy' ? 'antigravity' : null;
    if (!agent) continue;
    let cwd = '';
    try {
      const lsof = await run('lsof', ['-a', '-p', m[1], '-d', 'cwd', '-Fn']);
      cwd = lsof.split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? '';
    } catch {
      /* cwd is only a label */
    }
    found.set(m[2], { cwd, agent });
  }
  return found;
}

async function listSessions(root: string): Promise<Session[]> {
  const [ttys, list] = await Promise.all([
    agentTtys().catch(() => new Map<string, { cwd: string; agent: AgentKind }>()),
    run('osascript', ['-e', LIST_SCRIPT]).catch(() => ''),
  ]);
  const sessions: Session[] = [];
  for (const line of list.split('\n')) {
    const [id, tty, busy, ...name] = line.split('\t');
    if (!id || !tty) continue;
    const short = tty.replace(/^\/dev\//, '');
    const info = ttys.get(short);
    if (!info) continue;
    sessions.push({
      id,
      agent: info.agent,
      tty: short,
      name: name.join('\t').trim(),
      busy: busy === 'true',
      cwd: info.cwd,
      sameProject: info.cwd === root,
    });
  }
  return sessions.sort((a, b) => Number(b.sameProject) - Number(a.sameProject));
}

// Only this page may drive the terminal: loopback peer, and a same-origin request (a web page on
// another origin could otherwise post here and type into Claude).
/** True when server.json names another process that still runs. */
function otherServerAlive(file: string): boolean {
  try {
    const { pid } = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid?: number };
    if (!pid || pid === process.pid) return false;
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process runs, as another user. No file, bad JSON or ESRCH: no live server.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isTrusted(req: IncomingMessage): boolean {
  const peer = req.socket.remoteAddress ?? '';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return false;
  if (req.headers['x-claude-bridge'] !== '1') return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin';
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) reject(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

// One line: a newline would submit half the message. Control characters are dropped.
function oneLine(text: string): string {
  return text
    .replace(/\r\n?|\n/g, ' / ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

export function claudeBridge(): Plugin {
  let root = process.cwd();
  return {
    name: 'claude-bridge',
    apply: 'serve',
    configResolved(config) {
      root = config.root;
    },
    // Variant modules are loaded by URL when Claude pushes them; a save must not reload the page and
    // drop what is shown. Claude pushes the variant again to see the change.
    handleHotUpdate(ctx) {
      if (ctx.file.includes('/src/dev/variants/')) return [];
    },
    configureServer(server) {
      // Push channel (Claude → game), used by the MCP server (tools/claude-bridge/mcp.mjs): a POST to
      // /__claude/push goes to the open game over Vite's socket, and the game's reply is the response.
      const pending = new Map<string, (reply: unknown) => void>();
      let nextId = 1;
      server.ws.on('claude:reply', (data: { id?: string }) => {
        const done = data?.id ? pending.get(data.id) : undefined;
        if (done) {
          pending.delete(data.id!);
          done(data);
        }
      });
      // Where the MCP server finds this dev server (the port can change between runs). A second dev
      // server (a test harness on its own port) leaves the file to the one already running, the
      // one the user plays in.
      server.httpServer?.once('listening', () => {
        const addr = server.httpServer?.address();
        if (!addr || typeof addr === 'string') return;
        const file = path.join(root, OUT_DIR, 'server.json');
        if (otherServerAlive(file)) return;
        fs.mkdirSync(path.join(root, OUT_DIR), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ url: `http://localhost:${addr.port}`, pid: process.pid }));
      });

      server.middlewares.use('/__claude', async (req, res) => {
        if (!isTrusted(req)) return send(res, 403, { error: 'forbidden' });
        try {
          if (req.method === 'POST' && req.url?.startsWith('/push')) {
            const body = JSON.parse(await readBody(req)) as { type?: string; timeoutMs?: number };
            if (!body.type) return send(res, 400, { error: 'missing type' });
            if (server.ws.clients.size === 0) {
              return send(res, 409, { error: 'The game is not open in a browser. Ask the user to open the dev server page.' });
            }
            const id = String(nextId++);
            const timeoutMs = Math.min(Math.max(body.timeoutMs ?? 20000, 1000), 120000);
            const reply = await new Promise<unknown>((resolve) => {
              const timer = setTimeout(() => {
                pending.delete(id);
                resolve({ ok: false, error: `No answer from the game within ${timeoutMs / 1000}s (tab in background or still loading?)` });
              }, timeoutMs);
              pending.set(id, (r) => {
                clearTimeout(timer);
                resolve(r);
              });
              server.ws.send('claude:push', { ...body, id });
            });
            return send(res, 200, reply);
          }
          if (req.method === 'GET' && req.url?.startsWith('/sessions')) {
            return send(res, 200, { sessions: await listSessions(root) });
          }
          if (req.method === 'POST' && req.url?.startsWith('/send')) {
            const body = JSON.parse(await readBody(req)) as {
              sessionId?: string;
              message?: string;
              screenshot?: string;
              debug?: string;
              effect?: string;
              visualTests?: boolean;
              target?: string;
              dryRun?: boolean;
            };
            const message = oneLine(body.message ?? '');
            // No empty line into the prompt: a bare Return would submit nothing, or whatever was typed.
            if (!/[^\s/]/.test(message)) return send(res, 400, { error: 'empty message' });
            const sessions = await listSessions(root);
            const target = sessions.find((s) => s.id === body.sessionId);
            if (!target) return send(res, 404, { error: 'Session not found, pick another' });

            const dir = path.join(root, OUT_DIR);
            fs.mkdirSync(dir, { recursive: true });
            const base = stamp();
            // Relative paths when the agent runs in this project, else absolute.
            const ref = (file: string) => (target.sameProject ? path.relative(root, file) : file);
            const refs: string[] = [];
            // "target: @a at x, y, z" or "targets: @a at …; @b at …", formatted by the game.
            const picked = oneLine(body.target ?? '');
            if (picked) refs.push(/^targets?:/.test(picked) ? picked : `target: ${picked}`);
            const effect = oneLine(body.effect ?? '');
            if (effect) refs.push(`effect: ${effect}`);
            if (body.screenshot?.startsWith('data:image/jpeg;base64,')) {
              const file = path.join(dir, `${base}.jpg`);
              fs.writeFileSync(file, Buffer.from(body.screenshot.slice('data:image/jpeg;base64,'.length), 'base64'));
              refs.push(`screenshot: ${ref(file)}`);
            } else if (body.screenshot?.startsWith('data:image/png;base64,')) {
              const file = path.join(dir, `${base}.png`);
              fs.writeFileSync(file, Buffer.from(body.screenshot.slice('data:image/png;base64,'.length), 'base64'));
              refs.push(`screenshot: ${ref(file)}`);
            }
            if (body.debug) {
              const file = path.join(dir, `${base}.md`);
              fs.writeFileSync(file, `# Message from the game\n\n${body.message}\n\n## Debug\n\n\`\`\`\n${body.debug}\n\`\`\`\n`);
              refs.push(`debug: ${ref(file)}`);
            }
            if (body.visualTests === false) {
              refs.push(
                'NO visual tests: skip taking/requesting screenshots (pass screenshot: false to game_show_variant, do not call game_screenshot or cam_shot.mjs) — the user is visually testing in-game'
              );
            }
            const line = `[from game] ${message}${refs.length ? ` [${refs.join(', ')}]` : ''}`;
            if (!body.dryRun) await run('osascript', ['-e', WRITE_SCRIPT, target.id, line]);
            return send(res, 200, { ok: true, line, busy: target.busy, dryRun: !!body.dryRun });
          }
          send(res, 404, { error: 'not found' });
        } catch (err) {
          send(res, 500, { error: (err as Error).message });
        }
      });
      server.config.logger.info('  ➜  Game bridge: press Enter in the game to message Claude or Antigravity (agy)', { timestamp: false });
    },
  };
}

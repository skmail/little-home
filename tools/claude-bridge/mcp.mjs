#!/usr/bin/env node
// MCP server: lets Claude Code (.mcp.json) and Antigravity (.agents/plugins/little-home-game/mcp_config.json)
// push things into the running game (dev server only) and read messages queued from the in-game overlay.
// Speaks MCP over stdio (newline-delimited JSON-RPC) and forwards each tool call to the Vite dev server
// (/__claude/push and /__claude/inbox). No dependencies.
//
// The dev server writes its address to scratch/claude-bridge/server.json when it starts; GAME_URL
// overrides it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_FILE = path.join(ROOT, 'scratch/claude-bridge/server.json');

const TOOLS = [
  {
    name: 'game_show_variant',
    description:
      'Show a variation in the running game (no page reload). Write the variant module first (see docs/game-bridge.md): ' +
      'src/dev/variants/<set>/<name>.ts exporting `{ label, apply(ctx) }`. The game loads it, tells the user it is ready ' +
      '("See it" button), and on click applies it and flies the camera to it. Variants of one set replace each other; ' +
      'the user can switch between them and press Keep, which messages you back. Call again after editing the file to reload it. ' +
      'Returns load errors so you can fix them. Use show_now to apply at once and get apply errors back.',
    inputSchema: {
      type: 'object',
      properties: {
        set: { type: 'string', description: 'Group id, e.g. "rocks". Variants in one set are alternatives.' },
        module: { type: 'string', description: 'Project-relative path, e.g. "src/dev/variants/rocks/a.ts".' },
        label: { type: 'string', description: 'Short name shown to the user, e.g. "Mossy boulder". Defaults to the module label.' },
        message: { type: 'string', description: 'Optional one-line note shown in the notification.' },
        show_now: { type: 'boolean', description: 'Apply and fly the camera now instead of waiting for "See it". Default false.' },
      },
      required: ['set', 'module'],
    },
  },
  {
    name: 'game_notify',
    description: 'Show a short notification in the game (progress, a question, "3 rocks coming").',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'game_focus',
    description:
      'Fly the game camera to an object (by scene object name) or to a position. Orbit mode only. ' +
      'Give object, or look_at (and optionally position).',
    inputSchema: {
      type: 'object',
      properties: {
        object: { type: 'string', description: 'Scene object name, e.g. "bridge_merged".' },
        look_at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
        position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Camera position; default keeps the current viewing direction.' },
      },
    },
  },
  {
    name: 'game_screenshot',
    description: 'Take a screenshot of what the game shows now (to check a variant you pushed). Returns the image.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'game_clear_variants',
    description: 'Remove a set of variants from the game (or all sets) and restore the original scene.',
    inputSchema: { type: 'object', properties: { set: { type: 'string', description: 'Omit to clear all sets.' } } },
  },
  {
    name: 'game_get_messages',
    description:
      'Read messages queued by the user from the in-game overlay ("Antigravity · Inbox / Copy") or Keep button. ' +
      'Optionally waits up to 60 seconds for the next message to arrive. Returns the formatted [from game] lines ' +
      '(with debug file paths) and any attached screenshots.',
    inputSchema: {
      type: 'object',
      properties: {
        wait_seconds: { type: 'number', description: 'Seconds to wait for a new message if the inbox is empty (0–60). Default 0.' },
        include_read: { type: 'boolean', description: 'Include previously read messages from recent history. Default false.' },
        include_screenshots: { type: 'boolean', description: 'Attach screenshot images when present. Default true.' },
      },
    },
  },
];

function gameUrl() {
  if (process.env.GAME_URL) return process.env.GAME_URL.replace(/\/$/, '');
  try {
    return JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8')).url;
  } catch {
    throw new Error('Dev server not found. Ask the user to run `bun run dev` (it writes scratch/claude-bridge/server.json).');
  }
}

async function push(payload) {
  let res;
  try {
    res = await fetch(`${gameUrl()}/__claude/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Claude-Bridge': '1' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (err.message.startsWith('Dev server not found')) throw err;
    throw new Error(`Dev server not reachable (${err.message}). Ask the user to run \`bun run dev\`.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function getInbox({ waitMs = 0, includeRead = false } = {}) {
  let res;
  try {
    const qs = new URLSearchParams({
      waitMs: String(waitMs),
      includeRead: includeRead ? '1' : '0',
      consume: '1',
    });
    res = await fetch(`${gameUrl()}/__claude/inbox?${qs}`, {
      headers: { 'X-Claude-Bridge': '1' },
    });
  } catch (err) {
    if (err.message.startsWith('Dev server not found')) throw err;
    throw new Error(`Dev server not reachable (${err.message}). Ask the user to run \`bun run dev\`.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data.messages || [];
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });

async function callTool(name, args = {}) {
  switch (name) {
    case 'game_show_variant': {
      const module = String(args.module || '').replace(/^\.?\//, '');
      if (!module.startsWith('src/dev/variants/')) throw new Error('module must be under src/dev/variants/ (see docs/game-bridge.md)');
      if (!fs.existsSync(path.join(ROOT, module))) throw new Error(`No file ${module}`);
      const r = await push({ type: 'variant', set: args.set, module, label: args.label, message: args.message, showNow: !!args.show_now });
      return text(r.result || 'Shown.');
    }
    case 'game_notify': {
      const r = await push({ type: 'notify', title: args.title, message: args.message });
      return text(r.result || 'Notified.');
    }
    case 'game_focus': {
      const r = await push({ type: 'focus', object: args.object, lookAt: args.look_at, position: args.position });
      return text(r.result || 'Camera moved.');
    }
    case 'game_screenshot': {
      const r = await push({ type: 'screenshot', timeoutMs: 30000 });
      const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/.exec(r.image || '') || [];
      if (!data) throw new Error('The game sent no image');
      return { content: [{ type: 'image', data, mimeType }, { type: 'text', text: r.result || '' }] };
    }
    case 'game_clear_variants': {
      const r = await push({ type: 'clear', set: args.set });
      return text(r.result || 'Cleared.');
    }
    case 'game_get_messages': {
      const waitMs = Math.min(Math.max(Math.round((Number(args.wait_seconds) || 0) * 1000), 0), 60000);
      const messages = await getInbox({ waitMs, includeRead: !!args.include_read });
      if (!messages.length) return text('No pending messages in the game inbox.');
      const includeShots = args.include_screenshots !== false;
      const content = [];
      for (const m of messages) {
        content.push({ type: 'text', text: m.line });
        if (includeShots && m.screenshotPath) {
          const full = path.isAbsolute(m.screenshotPath) ? m.screenshotPath : path.join(ROOT, m.screenshotPath);
          try {
            const data = fs.readFileSync(full).toString('base64');
            content.push({ type: 'image', data, mimeType: 'image/png' });
          } catch {
            /* screenshot may have been removed */
          }
        }
      }
      return { content };
    }
    default:
      throw Object.assign(new Error(`Unknown tool ${name}`), { code: -32602 });
  }
}

function reply(id, result, error) {
  process.stdout.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications (initialized, cancelled)
  try {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: params?.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'little-home-game', version: '0.1.0' },
          instructions: 'Push variants, notifications and camera moves into the running Little Home game. Read docs/game-bridge.md first.',
        });
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: TOOLS });
      case 'tools/call':
        try {
          return reply(id, await callTool(params?.name, params?.arguments));
        } catch (err) {
          if (err.code === -32602) throw err;
          // Tool errors go back to the agent as a result, so it can act on them.
          return reply(id, { content: [{ type: 'text', text: err.message }], isError: true });
        }
      default:
        return reply(id, undefined, { code: -32601, message: `Method not found: ${method}` });
    }
  } catch (err) {
    reply(id, undefined, { code: err.code || -32603, message: err.message });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      reply(null, undefined, { code: -32700, message: 'Parse error' });
      continue;
    }
    void handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));

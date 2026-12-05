// What the look panel writes, shared by the panel (panel.ts) and the dev server's save handler
// (vite.config.ts), so the two can not disagree. No imports: the Vite config bundles this file.

/** First line of every file the panel writes. The server overwrites only files that start with it. */
export const PANEL_MARK = '// Saved by the look panel (dev, key L). The panel overwrites only files that start with this line.';

/** An effect name: the file is src/look/effects/<name>.ts and the URL is ?effect=<name>. */
export const EFFECT_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** The HMR events of a save: the panel sends a request, the server replies to that client only. */
export const SAVE_EVENT = 'look:save';
export const SAVED_EVENT = 'look:saved';

export interface SaveRequest {
  name: string;
  source: string;
  /** True only for the last effect in ?effect: the server then overwrites it, if the panel wrote it. */
  replace: boolean;
}

export type SaveReply = { name: string; ok: true; created: boolean; unchanged: boolean } | { name: string; ok: false; error: string };

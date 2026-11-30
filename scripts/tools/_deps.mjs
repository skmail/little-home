import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadDep(name) {
  try {
    const cwdRequire = createRequire(path.join(process.cwd(), 'package.json'));
    const resolved = cwdRequire.resolve(name);
    const mod = await import(pathToFileURL(resolved).href);
    return mod.default ?? mod;
  } catch {
    const mod = await import(name);
    return mod.default ?? mod;
  }
}

export function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

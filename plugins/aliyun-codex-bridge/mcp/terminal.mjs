import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { catalog, entries, check, Problem, localGuidance } from './catalog.mjs';
import { safeProfile, safeRegion } from './runtime.mjs';
import { createHash } from 'node:crypto';

export function terminalTarget(a) {
  check(!!a.command !== !!a.extension, 'INVALID_TARGET');
  if (a.command) {
    const info = entries.get(a.command);
    check(info?.route === 'terminal' && !info.deprecated, 'WRONG_ROUTE', '仅允许标记为人工终端的接口。');
    return { command: a.command, reason: info.reason, ...localGuidance(a.command) };
  }
  check(
    catalog.extensions.some((e) => e.name === a.extension),
    'UNKNOWN_EXTENSION',
  );
  return { extension: a.extension, reason: 'interactive_extension' };
}
export const accountBinding = (value) => createHash('sha256').update(value).digest('hex');
export async function launchTerminal({ args, scope, binding }) {
  const entry = terminalTarget(args);
  check(
    process.platform === 'darwin' && safeProfile(scope.profile) && safeRegion(scope.region),
    'TERMINAL_UNAVAILABLE',
    '需要 macOS 本机交互终端。',
  );
  const parts = [
    process.execPath,
    fileURLToPath(new URL('../scripts/private.mjs', import.meta.url)),
    scope.profile,
    scope.region,
    entry.command ? 'api' : 'extension',
    entry.command ?? entry.extension,
    accountBinding(binding),
  ];
  // No user-supplied payload, secrets, or interpolation in the AppleScript itself.
  const program =
    'on run argv\nset lineToRun to ""\nrepeat with arg in argv\nset lineToRun to lineToRun & quoted form of (contents of arg) & " "\nend repeat\ntell application "Terminal" to do script lineToRun\nend run';
  try {
    await promisify(execFile)('/usr/bin/osascript', ['-e', program, ...parts], { timeout: 10000 });
  } catch {
    throw new Problem('TERMINAL_UNAVAILABLE', '未确认终端启动，请先查看本机窗口。');
  }
  return {
    ...scope,
    ...entry,
    terminal_requested: true,
    submitted: false,
    verification: 'manual_review_required',
  };
}

// Verify the terminal file adapter using synthetic data, no terminal or login.
import { isolateInput, prepareLocal } from '../mcp/local-input.mjs';
import { endpointInfo } from '../mcp/endpoints.mjs';
import { dryArgs, parseDry, generated } from '../mcp/native-input.mjs';
import { regionKeys } from '../mcp/fields.mjs';
import { variants, regionsFor } from './samples.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
export async function checkLocal(todo, env, lists) {
  const results = {};
  async function worker() {
    while (todo.length) {
      const { cmd, code, version, info, route } = todo.shift();
      const parameters = info.parameters.map((p) => ({
        ...p,
        ...(lists[cmd]?.[p.name] ? { members: lists[cmd][p.name] } : {}),
        required: p.required || p.location === 'path',
      }));
      route.inputs = parameters
        .filter(
          (p) =>
            p.required &&
            !regionKeys.has(p.name) &&
            !generated(p) &&
            !(p.name === 'X-Request-Id' && p.location === 'header'),
        )
        .map(({ name, type, location }) => ({ name, type, location }));
      const args = variants({ parameters }, {})[0];
      delete args['X-Request-Id'];
      const regions = endpointInfo(code, version).regions || regionsFor({ parameters });
      route.local_check = 'requires_input';
      for (const region of regions) {
        try {
          const prepared = prepareLocal(args, parameters, region);
          await isolateInput(prepared, async (argv) => {
            const { stdout } = await run('aliyun', dryArgs(cmd, region, argv), {
              maxBuffer: 4194304,
              env,
              timeout: 12000,
            });
            parseDry(stdout, { ...info, version }, cmd, region, argv);
          });
          route.local_check = 'compiled';
          route.local_region = region;
          break;
        } catch (e) {
          if (/unknown endpoint for region/i.test(e.stderr || '')) {
            route.local_check = 'unknown_region';
            continue;
          }
          route.local_check =
            e.code === 'UNSUPPORTED_HEADER'
              ? 'external_header'
              : e.code === 'RESERVED_FIELD' || /conflicts with the global flag/i.test(e.stderr || '')
                ? 'cli_conflict'
                : 'requires_input';
          break;
        }
      }
      results[route.local_check] = (results[route.local_check] || 0) + 1;
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker));
  console.log('Local input preflight', results);
}

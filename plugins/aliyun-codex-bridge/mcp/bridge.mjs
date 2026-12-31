import { endpointFor } from './endpoints.mjs';
import { listCommands, commandHint } from './commands.mjs';
import { compatibility } from './compatibility.mjs';
import { randomUUID } from 'node:crypto';
import { AliyunCLI, select } from './runtime.mjs';
import { Problem, check, discover, describe, compile, coverage } from './catalog.mjs';
import { prepareOrder, submitOrder } from './dms-orders.mjs';
import { Dms } from './dms.mjs';
import { queryLogs } from './query.mjs';
import { terminalTarget, launchTerminal } from './terminal.mjs';
import { Ack } from './ack.mjs';
import { RedisStore } from './redis.mjs';
import { browseOss, OssTransfer, OssBatch } from './oss.mjs';
import { openApi, nativeRead, nativePreview, nativeApply } from './openapi.mjs';
import { writes, reads, probes, lifecycle, expanded, native } from './policy.mjs';
import { Connection } from './connection.mjs';
import { clean, countOf, present, actualTarget } from './results.mjs';
import { validate, tools } from './tools.mjs';

class Tickets {
  items = new Map();
  put(item) {
    for (const [k, v] of this.items) if (v.until <= Date.now()) this.items.delete(k);
    if (this.items.size >= 48) this.items.delete(this.items.keys().next().value);
    const id = randomUUID();
    this.items.set(id, { item, until: Date.now() + 300000 });
    return id;
  }
  take(id) {
    const value = this.items.get(id);
    this.items.delete(id);
    check(
      value && Date.now() < value.until,
      'EXPIRED_TICKET',
      '预览或翻页凭据已过期或用过，请重新发起。',
    );
    return value.item;
  }
}
export class Bridge {
  changes = new Tickets();
  cursors = new Tickets();
  constructor(cli = new AliyunCLI()) {
    this.cli = cli;
    this.connection = new Connection(cli);
  }
  close() {
    this.connection.stop();
  }
  async call(name, a = {}) {
    validate(name, a);
    a = structuredClone(a);
    switch (name) {
      case 'inspect_aliyun_cli':
        return compatibility(a);
      case 'discover_aliyun_commands':
        return a.kind === 'tools' ? listCommands(a) : discover(a);
      case 'describe_aliyun_command': {
        const d = await describe(a, this.cli);
        if (d.restricted) d.input_schema = tools.find((t) => t.name === d.tool)?.inputSchema;
        if (!d.help_only) d.command_line = commandHint(d);
        return d;
      }
      case 'list_aliyun_profiles':
        return { profiles: await this.cli.profiles() };
      case 'get_aliyun_status': {
        const list = await this.cli.profiles();
        await this.cli.executable();
        const info = {
          coverage,
          configured_profiles: list.filter((x) => x.configured).length,
          active: list.find((x) => x.active)?.profile ?? null,
        };
        if (!a.verify) return { ...info, verified: false };
        const scope = select(list, a.profile, a.region);
        return { ...info, ...scope, ...(await this.cli.identity(scope)) };
      }
      case 'connect_aliyun':
        return this.connection.connect(a);
      case 'get_aliyun_connection':
        return this.connection.poll(a.session_id);
      case 'cancel_aliyun_connection':
        return this.connection.poll(a.session_id, true);
      case 'check_aliyun_access':
        return this.probe(a);
      case 'browse_aliyun_dms':
      case 'query_aliyun_dms':
      case 'get_aliyun_dms_order':
      case 'preview_aliyun_dms_order':
      case 'preview_aliyun_dms_permission': {
        const ctx = await this.context(a);
        const dms = await new Dms(this.cli, ctx.scope).connect();
        if (name === 'browse_aliyun_dms') return dms.browse(a);
        if (name === 'query_aliyun_dms') return dms.query(a);
        if (name === 'get_aliyun_dms_order') return dms.order(a.order_id);
        if (name === 'preview_aliyun_dms_order') {
          const prepared = await prepareOrder(dms, a);
          return this.special(ctx, 'dms_order', a, prepared, 'high', {
            ...prepared.view,
            command: 'dms-enterprise ' + prepared.action,
          });
        }
        const prepared = await dms.prepare(a);
        return this.special(ctx, 'dms', a, prepared, 'permission', {
          ...prepared.target,
          days: a.days,
          reason: a.reason,
          level: a.level,
          permission: a.permission ?? 'QUERY',
          applicant: 'self',
        });
      }
      case 'query_aliyun_logs':
        return queryLogs(this.cli, (await this.context(a)).scope, a);
      case 'prepare_aliyun_terminal': {
        const ctx = await this.context(a);
        const target = terminalTarget(a);
        if (target.command) endpointFor(target.command, ctx.scope.region);
        return this.special(ctx, 'terminal', a, {}, 'high', {
          ...target,
          local_only: true,
          manual_review_required: true,
        });
      }
      case 'read_aliyun_redis':
      case 'preview_aliyun_redis_change': {
        const ctx = await this.context(a);
        const redis = new RedisStore(this.cli, ctx.scope);
        if (name === 'read_aliyun_redis') return redis.read(a);
        const prepared = await redis.prepare(a);
        return this.special(ctx, 'redis', a, prepared, 'high', { ...a, exists: prepared.exists });
      }
      case 'read_aliyun_ack':
      case 'preview_aliyun_ack_change': {
        const ctx = await this.context(a);
        const ack = new Ack(this.cli, ctx.scope);
        if (name === 'read_aliyun_ack') return ack.read(a);
        const prepared = await ack.prepare(a);
        return this.special(ctx, 'ack', a, prepared, 'high', { ...a, before: prepared.before });
      }
      case 'preview_aliyun_oss_batch': {
        const ctx = await this.context(a);
        const prepared = await new OssBatch(this.cli, ctx.scope).plan(a);
        return this.special(ctx, 'oss_batch', a, prepared, 'file', {
          bucket: a.bucket,
          operation: a.operation,
          bytes: prepared.bytes,
          files: prepared.items.map(({ key, filename, skip, prepared: p }) => ({
            key,
            filename,
            skip: !!skip,
            bytes: p?.bytes,
            etag: p?.etag,
            sha256: p?.sha256,
          })),
        });
      }
      case 'browse_aliyun_oss':
        return browseOss(this.cli, (await this.context(a)).scope, a);
      case 'preview_aliyun_oss_transfer': {
        const ctx = await this.context(a);
        const prepared = await new OssTransfer(this.cli, ctx.scope).prepare(a);
        return this.special(
          ctx,
          'oss',
          a,
          prepared,
          a.operation === 'delete_version' || a.replace_version ? 'high' : 'file',
          prepared,
        );
      }
      case 'call_aliyun_openapi':
        return openApi(this, a);
      case 'read_aliyun_command':
        return this.read(a);
      case 'preview_aliyun_change':
        return this.preview(a);
      case 'write_aliyun_command':
        return this.apply(a);
      default:
        throw new Problem('UNKNOWN_TOOL', '没有该工具。');
    }
  }
  special(ctx, kind, a, prepared, risk, publicView) {
    const preview_id = this.changes.put({
      ...ctx,
      kind,
      args: structuredClone(a),
      prepared: structuredClone(prepared),
      risk,
    });
    return {
      ...ctx.scope,
      preview_id,
      ...publicView,
      risk,
      submitted: false,
      expires_in_seconds: 300,
      local_only: kind === 'terminal',
    };
  }
  async context(a) {
    const list = await this.cli.profiles();
    const scope = select(list, a.profile, a.region);
    return { scope, binding: list.find((x) => x.profile === scope.profile).binding };
  }
  async probe(a) {
    const { scope } = await this.context(a);
    const results = [];
    // Use one tiny page per selected API. Serial execution avoids concurrent OAuth refreshes.
    for (const product of new Set(a.products)) {
      const [command, params, path] = probes[product];
      try {
        const raw = await this.cli.request(scope, command, compile(command, params, scope.region));
        const total = countOf(raw, path);
        check(total !== undefined, 'UNEXPECTED_RESPONSE', '未获得预期计数。');
        results.push({ product, command, status: 'allowed', total });
      } catch (e) {
        const code = e instanceof Problem ? e.code : 'UNKNOWN';
        if (code === 'LOGIN_REQUIRED' || code === 'CLI_MISSING' || code === 'VERSION_MISMATCH') throw e;
        results.push({
          product,
          command,
          status: code === 'ACCESS_DENIED' ? 'denied' : 'unverified',
          error: code,
        });
      }
    }
    return {
      ...scope,
      results,
      scope_note: '每个结果只代表本次指定接口的读取，未测试其他接口、地域或写权限。',
    };
  }
  async read(a) {
    let token;
    if (a.cursor) {
      check(Object.keys(a).length === 1, 'CURSOR_ONLY', '翻页仅传 cursor，复用原查询条件。');
      const prior = this.cursors.take(a.cursor);
      a = prior.args;
      token = prior.token;
      check(
        (await this.context(a)).binding === prior.binding,
        'PROFILE_CHANGED',
        '配置已更换或刷新，请重新查询。',
      );
    }
    const { command, parameters = {}, fields } = a;
    const extended = Object.hasOwn(expanded.schemas, command) || native[command]?.route === 'native';
    const view = a.view ?? (extended && !fields ? 'summary' : 'data');
    if (extended && view === 'data')
      check(fields?.length, 'FIELDS_REQUIRED', '扩展接口仅返回明确指定的字段，请传 fields。');
    if (native[command]?.mode === 'read') {
      const { scope, binding } = await this.context(a);
      return nativeRead(this, scope, binding, a, token);
    }
    check(reads.has(command), 'READ_NOT_ALLOWED', '该命令未开放直接读取，请核对目录。');
    const { scope, binding } = await this.context(a);
    const argv = compile(command, parameters, scope.region);
    if (command === 'sts GetCallerIdentity')
      return { ...scope, command, ...(await this.cli.identity(scope)) };
    if (token) argv.push('--NextToken', token);
    const result = await this.cli.request(scope, command, argv);
    const next = result.NextToken ?? result.Data?.NextToken;
    const response = { ...scope, command, ...present(result, parameters, view, fields, extended) };
    if (next && (!extended || expanded.schemas[command].nextToken)) {
      check(
        typeof next === 'string' &&
          next.length <= 4096 &&
          /^[A-Za-z0-9+/_=.%-]+$/.test(next) &&
          !next.startsWith('-') &&
          next !== token,
        'PAGINATION_ERROR',
        '分页标记异常或重复，结果不完整。',
      );
      response.next_cursor = this.cursors.put({ token: next, binding, args: { ...a, ...scope } });
    }
    return response;
  }
  async preview(a) {
    if (native[a.command]?.mode === 'write') return nativePreview(this, a);
    check(!a.read_back && !a.result_fields, 'FIXED_READ_BACK', '该操作已有固定核对接口。');
    const { command, parameters } = a,
      policy = writes.get(command) ?? lifecycle.get(command);
    check(policy, 'WRITE_NOT_ALLOWED', '请按 describe 返回的专用工具和允许字段执行。');
    const { scope, binding } = await this.context(a);
    const argv = compile(command, parameters, scope.region);
    check(
      Object.entries(parameters).every(([k, v]) => clean(v) === v),
      'PRIVATE_VALUE',
      '请勿在名称或备注中提供敏感信息。',
    );
    const preview_id = this.changes.put({
      command,
      risk: policy.risk ?? 'metadata',
      parameters: structuredClone(parameters),
      scope,
      binding,
      argv,
    });
    return {
      preview_id,
      ...scope,
      command,
      parameters,
      local_only: true,
      submitted: false,
      expires_in_seconds: 300,
      read_back: policy.read,
      risk: policy.risk ?? 'metadata',
      ...(policy.kind ? { impact: '可能中断服务或产生费用。重启后须另行核实恢复状态。' } : {}),
    };
  }
  async apply({ preview_id, confirmed, acknowledge_risk }) {
    check(confirmed === true, 'CONFIRMATION_REQUIRED', '仅在用户明确授权预览中的目标和字段时提交。');
    check(!this.applying, 'BUSY', '已有变更正在执行。');
    this.applying = true;
    try {
      const item = this.changes.take(preview_id);
      const { command, parameters, scope, binding, argv, risk } = item;
      check(
        risk === 'metadata' || risk === acknowledge_risk,
        'RISK_CONFIRMATION_REQUIRED',
        '请先明确核对本次预览列出的风险与目标，再按相同风险等级确认。',
      );
      const guard = async () =>
        check(
          (await this.context(scope)).binding === binding,
          'PROFILE_CHANGED',
          '授权配置已刷新或切换，请重新预览。',
        );
      await guard();
      const identity = await this.cli.identity(scope);
      check(identity.verified, 'IDENTITY_UNVERIFIED');
      await guard();
      if (item.kind === 'terminal') return await launchTerminal(item);
      if (item.kind === 'ack') return await new Ack(this.cli, scope).apply(item, guard);
      if (item.kind === 'redis') return await new RedisStore(this.cli, scope).apply(item, guard);
      if (item.kind === 'oss_batch') return await new OssBatch(this.cli, scope).apply(item, guard);
      if (item.kind === 'openapi') return await nativeApply(this, item, guard, identity);
      if (item.kind === 'dms_order')
        return await submitOrder(await new Dms(this.cli, scope).connect(), item, guard);
      if (item.kind === 'dms')
        return await (await new Dms(this.cli, scope).connect()).submit(item, guard);
      if (item.kind === 'oss') return await new OssTransfer(this.cli, scope).apply(item, guard);
      const rule = writes.get(command) ?? lifecycle.get(command);
      const target = parameters[rule.id];
      const readArgs = compile(rule.read, { [rule.id]: target }, scope.region);
      const read = async () =>
        actualTarget(
          await this.cli.request(scope, rule.read, readArgs),
          rule,
          target,
          scope.region,
          command,
        );
      const before = await read();
      const desired = rule.kind === 'start' ? rule.running : rule.stopped;
      if (rule.kind)
        check(
          [rule.running, rule.stopped].filter(Boolean).includes(before[rule.field]) &&
            (rule.kind !== 'restart' || before[rule.field] === rule.running),
          'UNSTABLE_RESOURCE',
          '实例状态不允许执行该操作。',
        );
      if (rule.exact)
        check(
          rule.fields.filter((k) => Object.hasOwn(parameters, k)).every((k) => Object.hasOwn(before, k)),
          'UNVERIFIED_FIELD',
          '未读到目标字段，取消变更。',
        );
      const matches = (obj) =>
        rule.kind
          ? rule.kind !== 'restart' && obj[rule.field] === desired
          : rule.fields
              .filter((k) => Object.hasOwn(parameters, k))
              .every((k) => obj[k] === parameters[k]);
      const receipt = { command, ...scope, target, read_back: rule.read };
      if (matches(before)) return { ...receipt, submitted: false, verification: 'already_matches' };
      await guard();
      try {
        await this.cli.request(scope, command, argv, true);
      } catch (e) {
        if (e instanceof Problem && ['ACCESS_DENIED', 'INVALID_REQUEST', 'CLI_POLICY'].includes(e.code))
          throw e;
        throw new Problem('MUTATION_OUTCOME_UNKNOWN', '结果未知，请按原账号、地域和目标执行 read_back，不要重放变更。', { ...receipt, retry: false });
      }
      try {
        await guard();
        const after = await read();
        return {
          ...receipt,
          submitted: true,
          ...(rule.kind
            ? {
                observed_state: clean(after[rule.field]),
                verification: matches(after) ? 'verified' : 'read_back_required',
              }
            : { verification: matches(after) ? 'verified' : 'read_back_mismatch' }),
        };
      } catch {
        return { ...receipt, submitted: true, verification: 'read_back_required' };
      }
    } finally {
      this.applying = false;
    }
  }
}

import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { check, compile, Problem } from './catalog.mjs';
import { clean } from './results.mjs';
const exec = promisify(execFile);
const env = {
  HOME: homedir(),
  PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
  LANG: 'en_US.UTF-8',
};
async function kube(context, args, raw = false, write = false) {
  let bin;
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])
    if (
      await access(dir + '/kubectl', 1).then(
        () => true,
        () => false,
      )
    ) {
      bin = dir + '/kubectl';
      break;
    }
  check(bin, 'KUBECTL_REQUIRED', '需要本机 kubectl 和已获授权的 ACK 上下文。');
  try {
    const { stdout } = await exec(bin, ['--context', context, '--request-timeout=15s', ...args], {
      env,
      timeout: 22000,
      maxBuffer: 2097152,
    });
    return raw ? stdout : JSON.parse(stdout);
  } catch {
    throw new Problem(
      write ? 'MUTATION_OUTCOME_UNKNOWN' : 'KUBECTL_FAILED',
      write
        ? '工作负载更新回执不明，请先回读，禁止自动重试。'
        : '无法取得集群状态，请检查上下文、网络和 RBAC 权限。',
    );
  }
}
const label = (s) => typeof s === 'string' && /^[a-z0-9](?:[a-z0-9.-]{0,125}[a-z0-9])?$/.test(s);
function summary(d) {
  return clean({
    name: d.metadata?.name,
    namespace: d.metadata?.namespace,
    version: d.metadata?.resourceVersion,
    phase: d.status?.phase,
    replicas: d.spec?.replicas,
    ready: d.status?.readyReplicas,
    available: d.status?.availableReplicas,
    updated: d.status?.updatedReplicas,
    generation: d.metadata?.generation,
    observed_generation: d.status?.observedGeneration,
    containers: (d.spec?.template?.spec?.containers ?? d.spec?.containers ?? []).map((c) => ({
      name: c.name,
      image: c.image,
    })),
  });
}
export class Ack {
  constructor(cli, scope, run = kube) {
    this.cli = cli;
    this.scope = scope;
    this.run = run;
  }
  async validate(a) {
    check(
      /^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,127}$/.test(a.context) &&
        label(a.namespace) &&
        (!a.name || label(a.name)) &&
        (!a.container || label(a.container)),
      'INVALID_KUBE_TARGET',
    );
    const cmd = 'cs DescribeClusterDetail';
    const d = await this.cli.request(
      this.scope,
      cmd,
      compile(cmd, { ClusterId: a.cluster_id }, this.scope.region),
    );
    check(d.cluster_id === a.cluster_id && d.region_id === this.scope.region, 'TARGET_MISMATCH');
    let endpoints = d.master_url;
    if (typeof endpoints === 'string') {
      try {
        endpoints = JSON.parse(endpoints);
      } catch {
        endpoints = { url: endpoints };
      }
    }
    const local = await this.run(
      a.context,
      ['config', 'view', '--minify', '-o', 'jsonpath={.clusters[0].cluster.server}'],
      true,
    );
    check(
      /^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?\/?$/.test(local) &&
        Object.values(endpoints ?? {}).some(
          (s) => typeof s === 'string' && s.replace(/\/$/, '') === local.replace(/\/$/, ''),
        ),
      'KUBE_ENDPOINT_MISMATCH',
      '本机上下文指向的 API Server 与云上集群不一致。',
    );
    return hashTarget(a, local);
  }
  async get(a, kind) {
    const args = ['--namespace', a.namespace, 'get', kind, ...(a.name ? [a.name] : []), '-o', 'json'];
    return this.run(a.context, args);
  }
  async read(a) {
    await this.validate(a);
    if (a.kind === 'logs') {
      check(a.name && a.container, 'MISSING_PARAMETER', '日志需要明确 Pod 和容器名称。');
      const text = await this.run(
        a.context,
        [
          '--namespace',
          a.namespace,
          'logs',
          a.name,
          '--container',
          a.container,
          '--tail',
          String(a.limit ?? 30),
          '--limit-bytes',
          '32768',
        ],
        true,
      );
      return {
        ...this.scope,
        cluster_id: a.cluster_id,
        namespace: a.namespace,
        pod: a.name,
        container: a.container,
        lines: text
          .split('\n')
          .filter(Boolean)
          .map((x) => clean(x)),
      };
    }
    check(
      ['pods', 'deployments', 'statefulsets', 'services', 'jobs', 'daemonsets'].includes(a.kind) &&
        !a.container,
      'INVALID_KUBE_OPERATION',
    );
    const raw = await this.get(a, a.kind);
    const list = a.name ? [raw] : raw.items;
    check(
      Array.isArray(list) &&
        list.every(
          (x) => x.metadata?.namespace === a.namespace && (!a.name || x.metadata.name === a.name),
        ),
      'TARGET_MISMATCH',
    );
    return {
      ...this.scope,
      cluster_id: a.cluster_id,
      namespace: a.namespace,
      kind: a.kind,
      total: list.length,
      rows: list.slice(a.offset ?? 0, (a.offset ?? 0) + (a.limit ?? 50)).map(summary),
    };
  }
  async prepare(a) {
    const target = await this.validate(a);
    const d = await this.get(a, 'deployment');
    check(
      d.metadata?.name === a.name &&
        d.metadata?.namespace === a.namespace &&
        d.metadata.uid &&
        d.metadata.resourceVersion,
      'TARGET_MISMATCH',
    );
    const patch = [
      { op: 'test', path: '/metadata/uid', value: d.metadata.uid },
      { op: 'test', path: '/metadata/resourceVersion', value: d.metadata.resourceVersion },
    ];
    if (a.operation === 'scale') {
      check(a.replicas !== undefined && !a.container && !a.image, 'INVALID_KUBE_OPERATION');
      patch.push({ op: 'replace', path: '/spec/replicas', value: a.replicas });
    } else if (a.operation === 'image') {
      check(
        a.container &&
          a.replicas === undefined &&
          typeof a.image === 'string' &&
          /^[a-z0-9.-]+\.aliyuncs\.com\/[a-z0-9._/-]+(?::[A-Za-z0-9._-]{1,128}|@sha256:[a-f0-9]{64})$/.test(
            a.image,
          ) &&
          !a.image.includes('..') &&
          !a.image.endsWith(':latest'),
        'INVALID_KUBE_IMAGE',
        '指定阿里云镜像仓库及明确版本或摘要。',
      );
      const index = d.spec.template.spec.containers.findIndex((x) => x.name === a.container);
      check(index >= 0, 'TARGET_MISMATCH');
      patch.push({
        op: 'replace',
        path: '/spec/template/spec/containers/' + index + '/image',
        value: a.image,
      });
    } else {
      check(
        a.operation === 'restart' && !a.container && !a.image && a.replicas === undefined,
        'INVALID_KUBE_OPERATION',
      );
      if (!d.spec?.template?.metadata?.annotations)
        patch.push({ op: 'add', path: '/spec/template/metadata/annotations', value: {} });
      patch.push({
        op: 'add',
        path: '/spec/template/metadata/annotations/kubectl.kubernetes.io~1restartedAt',
        value: '<submission time>',
      });
    }
    return { target, before: summary(d), patch };
  }
  async apply({ args: a, prepared }, guard) {
    const now = await this.prepare(a);
    check(JSON.stringify(now) === JSON.stringify(prepared), 'TARGET_CHANGED');
    if (a.operation === 'restart') now.patch.at(-1).value = new Date().toISOString();
    await guard();
    const result = await this.run(
      a.context,
      [
        '--namespace',
        a.namespace,
        'patch',
        'deployment',
        a.name,
        '--type=json',
        '-p',
        JSON.stringify(now.patch),
        '-o',
        'json',
      ],
      false,
      true,
    );
    const receipt = {
      ...this.scope,
      cluster_id: a.cluster_id,
      namespace: a.namespace,
      name: a.name,
      operation: a.operation,
      submitted: true,
    };
    try {
      await guard();
      check((await this.validate(a)) === prepared.target, 'TARGET_CHANGED');
      const after = await this.get(a, 'deployment');
      check(
        result.metadata?.uid === prepared.patch[0].value && after.metadata?.uid === result.metadata.uid,
        'TARGET_CHANGED',
      );
      const observed = summary(after);
      const matched =
        a.operation === 'scale'
          ? observed.replicas === a.replicas
          : a.operation === 'image'
            ? observed.containers.some((c) => c.name === a.container && c.image === a.image)
            : after.spec?.template?.metadata?.annotations?.['kubectl.kubernetes.io/restartedAt'] ===
              now.patch.at(-1).value;
      return {
        ...receipt,
        verification: matched ? 'spec_verified' : 'read_back_mismatch',
        observed,
        rollout_complete: !!(
          matched &&
          observed.generation === observed.observed_generation &&
          observed.replicas === observed.updated &&
          observed.ready === observed.replicas
        ),
      };
    } catch {
      return { ...receipt, verification: 'read_back_required' };
    }
  }
}
function hashTarget(a, endpoint) {
  return JSON.stringify([a.cluster_id, a.context, a.namespace, endpoint]);
}

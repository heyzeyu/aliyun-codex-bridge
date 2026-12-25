import { check } from './problem.mjs';

// Public endpoints from OpenAPI metadata. The remaining entries follow the
// regional rule in the matching alibabacloud-go SDK and were DNS checked.
// Do not derive a host from tool input or fall back across regions.
const data = {
  riskmanagement: ['2026-04-24', 'public'],
  eduinterpreting: ['2024-08-28', 'public'],
  realtranslationagent: ['2026-06-22', 'public'],
  agenthitldata: ['2026-08-10', 'cn-hangzhou cn-shanghai ap-southeast-1'],
  btripopen: ['2022-05-20', 'cn-hangzhou'],
  wyota: ['2021-04-20', 'cn-hangzhou ap-southeast-1'],
  ecdbiz: ['2024-09-29', 'cn-hangzhou cn-shanghai cn-beijing cn-shenzhen cn-zhangjiakou ap-southeast-1'],
  milvusknowledgebase: ['2026-06-04', 'cn-hangzhou cn-beijing cn-shenzhen cn-zhangjiakou'],
  bailianvoicebot: ['2025-01-01', 'cn-beijing'],
  wuyingai: ['2026-03-11', 'cn-shanghai ap-southeast-1'],
  sasclaw: ['2026-06-26', 'cn-shanghai ap-southeast-1'],
};
const profiles = new Map(
  Object.entries(data).map(([code, [version, access]]) => [
    code,
    {
      version,
      public: access === 'public',
      hosts: new Map(
        access
          .split(' ')
          .map((region) => [region, code + (region === 'public' ? '' : '.' + region) + '.aliyuncs.com']),
      ),
    },
  ]),
);
export function endpointInfo(code, version) {
  const rule = profiles.get(code);
  if (!rule) return {};
  check(rule.version === version, 'ENDPOINT_VERSION', '需重新核对当前 API 版本的官方接入点。');
  return {
    endpoint_source: rule.public ? 'public_metadata' : 'verified_regions',
    ...(!rule.public ? { regions: [...rule.hosts.keys()] } : {}),
    ...(code === 'btripopen'
      ? { authorization_note: '需另有商旅企业授权。插件仅发送当前阿里云身份，不代填企业凭证。' }
      : {}),
  };
}
export function endpointFor(command, region) {
  const rule = profiles.get(command.split(' ')[0]);
  if (!rule) return;
  const endpoint = rule.hosts.get(rule.public ? 'public' : region);
  check(endpoint, 'REGION_UNSUPPORTED', '该产品未核实此地域的接入地址，请按接口说明选择地域。');
  return endpoint;
}
export function endpointArgs(command, region) {
  const host = endpointFor(command, region);
  return host ? ['--endpoint', host] : [];
}

// Only derive parameter names and constrained shapes from the pinned CLI.
// Never execute its examples, read a profile or persist actual parameter values.
import { fromRegion } from '../mcp/fields.mjs';
import { generated } from '../mcp/native-input.mjs';
const dates = { StartTime: '2026-01-01T00:00:00Z', EndTime: '2026-01-01T01:00:00Z' };
function value(name) {
  const seed = {
    Tag: 'test',
    Key: 'test',
    Value: 'demo',
    ResourceType: 'instance',
    InstanceId: 'i-example',
    DBClusterId: 'pc-example',
    DBInstanceId: 'rm-example',
    DBNodeId: 'pi-example',
    ZoneId: 'cn-hangzhou-i',
    TargetClass: 'polar.mysql.x4.medium',
    ModifyType: 'Upgrade',
    DBNodeClass: 'polar.mysql.x4.medium',
    ProductCode: 'ecs',
    SubscriptionType: 'PayAsYouGo',
    PriceType: 'Hour',
    ModuleCode: 'Instance',
    DomainName: 'example.com',
    IpAddress: '192.0.2.1',
    StartIp: '192.0.2.1',
    EndIp: '192.0.2.254',
    Address: '192.0.2.1/32',
    LineName: 'test',
    StartTime: dates.StartTime,
    EndTime: dates.EndTime,
    CountryCode: 'CN',
    NextToken: '0',
    nextToken: '0',
    PageNumber: 1,
    PageSize: 10,
    PriorityId: 1,
    Port: 80,
    OpsType: 'Add',
    RR: 'www',
  };
  return (
    seed[name] ??
    (/^(?:url|logo|imageurl|fileurl)$/i.test(name)
      ? 'https://example.com/demo'
      : /^(?:limit|size|count|offset|maxresults|index|amount|weight|number|ttl|page|priority)$/i.test(
            name,
          )
        ? 1
        : 'example')
  );
}
function arrayExample(p, example, alt) {
  if (p.members?.length) {
    const examples = [...example.matchAll(/(?:^|\s)--([a-zA-Z0-9_]+)\.1\.([a-zA-Z_][a-zA-Z0-9_]*)/g)]
      .filter((m) => m[1] === p.name)
      .map((m) => m[2]);
    const chosen = p.members.filter(
      (m) => m.required || (!alt && examples.includes(m.name) && m.type !== 'array'),
    );
    if (!chosen.length) chosen.push(p.members.find((m) => m.type !== 'array') ?? p.members[0]);
    return [Object.fromEntries(chosen.map((m) => [m.name, field(m, '', alt)]))];
  }
  const fields = [...example.matchAll(/(?:^|\s)--([a-zA-Z0-9_]+)\.1\.([a-zA-Z_][a-zA-Z0-9_]*)/g)]
    .filter((m) => m[1] === p.name)
    .map((m) => m[2]);
  const known = {
    Tag: ['Key', 'Value'],
    DBNode: ['DBNodeId', 'TargetClass'],
    IpSegment: ['StartIp', 'EndIp'],
    MetricList: ['MetricName', 'Value'],
    ResourceInstanceList: ['ResourceId'],
    Disk: ['DiskId', 'SnapshotId'],
    ModuleList: ['ModuleCode', 'PriceType', 'Config'],
    DomainRecordInfo: ['DomainName', 'RR', 'Type', 'Value'],
    HbaItem: ['Database', 'User', 'Address', 'Method', 'PriorityId'],
  };
  const sub = alt ? known[p.name] : fields.length ? fields : known[p.name];
  if (sub?.length) return [Object.fromEntries(sub.map((n) => [n, value(n)]))];
  return [p.name === 'ResourceId' ? 'i-demo' : 'example'];
}
function field(p, example, alt, source) {
  const c = p.constraints ?? {};
  if (p.source === 'dns_name') return 'example.rds.aliyuncs.com';
  if (['dep_date', 'check_in', 'check_out'].includes(p.name)) return '2026-01-01 10:00:00';
  if (p.name === 'Name' && p.constraints?.pattern?.includes('a-z')) return 'demo';
  if (p.name === 'Value' && alt) return '1';
  if (p.type === 'int' || p.type === 'float') {
    const en = c.enum?.find((x) => Number(x) > 0);
    if (en !== undefined) return Number(en);
    const lo = Math.ceil(Number(c.minimum ?? 0)),
      hi = Math.floor(Number(c.maximum ?? 1e10));
    return Number(c.enum?.[0] ?? Math.min(hi, Math.max(lo, 1)));
  }
  if (p.type === 'bool') return false;
  if (p.type === 'array') return arrayExample(p, example, alt);
  if (p.name === 'body' || ['object', 'map', 'any'].includes(p.type)) return { Name: 'test' };
  if (p.location === 'host') return 'demo-project';
  if (c.enum?.length) return String(c.enum[0]);
  if (/^(page_?size|page(no|number)|current(page)?|limit|maxResults|size)$/i.test(p.name)) return '1';
  const v = source?.example;
  if (
    alt &&
    typeof v === 'string' &&
    [
      'Add',
      'Delete',
      'Modify',
      'Update',
      'Enable',
      'Disable',
      'Create',
      'UpdateInstance',
      'A',
      'TXT',
      'IPv4',
      'IPv6',
    ].includes(v)
  )
    return v;
  if (/\\d|0-9/.test(c.pattern || '') || /^[0-9]+$/.test(v ?? '')) return '12345678';
  const text = String(value(p.name));
  const min = Number(c.minLength || 0);
  return min <= 256 ? text.padEnd(min, '0').slice(0, Number(c.maxLength || 256)) : text;
}

export function variants(info, help) {
  const examples = help?.examples?.camel || '';
  return [false, true].map((alt) =>
    Object.fromEntries(
      info.parameters
        .filter((p) => p.required && !fromRegion(p) && !generated(p))
        .map((p) => [
          p.name,
          field(
            p,
            examples,
            alt,
            help?.parameterSets?.camel?.find((x) => x.name === p.name),
          ),
        ]),
    ),
  );
}
export function regionsFor(item, region) {
  const explicit = item.parameters
    .filter((p) => fromRegion(p) && p.constraints?.enum)
    .flatMap((p) => p.constraints.enum);
  const list = explicit.length
    ? [
        ...explicit.filter((x) => ['cn-hangzhou', 'cn-shanghai', 'cn-beijing'].includes(x)),
        ...explicit.slice(0, 5),
      ]
    : [
        region,
        'cn-hangzhou',
        'cn-shanghai',
        'cn-beijing',
        'cn-shenzhen',
        'ap-southeast-1',
        'cn-hongkong',
        'us-west-1',
        'cn-zhangjiakou',
      ];
  return [...new Set(list.filter((k) => k && /^[a-z][a-z0-9]{1,14}(-[a-z0-9]{1,24}){1,4}$/.test(k)))];
}

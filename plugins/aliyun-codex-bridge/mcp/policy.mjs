import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
// Execution is opt-in per exact OpenAPI action, independent of the size of the help index.
// No prefix-based inference. Read-looking actions can return credentials or have side effects.
export const READS = {
  sts: 'GetCallerIdentity',
  ecs: 'DescribeRegions DescribeZones DescribeInstances DescribeInstanceStatus DescribeInstanceAttribute DescribeInstanceTypes DescribeInstanceMonitorData DescribeDisks DescribeDiskMonitorData DescribeImages DescribeSnapshots DescribeInstancesFullStatus DescribeSecurityGroups ListTagResources',
  rds: 'DescribeDatabases DescribeRegions DescribeAvailableZones DescribeDBInstances DescribeDBInstanceAttribute DescribeDBInstancePerformance DescribeBackupPolicy DescribeBackups DescribeAvailableMetrics DescribeDBInstanceNetInfo DescribeTags',
  'r-kvstore':
    'DescribeRegions DescribeZones DescribeInstances DescribeInstanceAttribute DescribeBackups DescribeBackupPolicy DescribeTags',
  polardb:
    'DescribeDatabases DescribeRegions DescribeDBClusters DescribeDBClusterAttribute DescribeDBClusterPerformance DescribeDBInstances DescribeBackups',
  dds: 'DescribeRegions DescribeDBInstances DescribeDBInstanceAttribute DescribeDBInstancePerformance DescribeBackups',
  vpc: 'DescribeRegions DescribeZones DescribeVpcs DescribeVpcAttribute DescribeVSwitches DescribeVSwitchAttributes DescribeEipAddresses DescribeEipMonitorData DescribeNatGateways DescribeRouteTableList DescribeRouteEntryList DescribeCommonBandwidthPackages',
  slb: 'DescribeRegions DescribeZones DescribeLoadBalancers DescribeLoadBalancerAttribute DescribeLoadBalancerListeners DescribeHealthStatus DescribeVServerGroups DescribeRules',
  alb: 'DescribeRegions DescribeZones ListLoadBalancers GetLoadBalancerAttribute ListListeners GetListenerHealthStatus ListServerGroups ListServerGroupServers',
  nlb: 'DescribeRegions DescribeZones ListLoadBalancers GetLoadBalancerAttribute ListListeners GetListenerHealthStatus ListServerGroups ListServerGroupServers',
  sls: 'DescribeRegions ListProject GetProject ListLogStores GetLogStore GetHistograms',
  cms: 'DescribeMetricMetaList DescribeMetricLast DescribeMetricList DescribeMetricData DescribeMetricTop DescribeMonitorGroups DescribeMonitorGroupInstances DescribeActiveMetricRuleList',
  alidns:
    'DescribeDomains DescribeDomainInfo DescribeDomainRecords DescribeSubDomainRecords DescribeDomainRecordInfo DescribeDomainGroups',
  bssopenapi:
    'QueryProductList QueryAccountBalance QueryBillOverview QueryBill QueryAccountBill DescribeInstanceBill QueryResourcePackageInstances',
  'swas-open':
    'ListRegions ListInstances ListInstanceStatus DescribeMonitorData DescribeDatabaseInstances',
  cs: 'DescribeClustersV1 DescribeClusterDetail DescribeClusterNodes DescribeClusterNodePools',
  ess: 'DescribeRegions DescribeScalingGroups DescribeScalingInstances DescribeScalingActivities DescribeScalingRules',
  nas: 'DescribeRegions DescribeFileSystems DescribeMountTargets DescribeSnapshots',
  cdn: 'DescribeUserDomains DescribeCdnDomainDetail DescribeDomainBpsData DescribeDomainTrafficData',
  rocketmq: 'ListInstances ListConsumerGroups ListTopics GetConsumerGroupLag',
  ons: 'OnsRegionList OnsInstanceInServiceList OnsGroupList OnsTopicList OnsTopicStatus',
  resourcemanager: 'ListResourceGroups ListResources GetResourceGroup',
  resourcecenter: 'SearchResources ListTagKeys ListTagValues',
  tag: 'ListTagKeys ListTagValues ListTagResources DescribeRegions',
  mse: 'ListClusters ListNamespaces',
  cr: 'ListInstance ListRepoTag',
  sae: 'ListApplications DescribeApplicationStatus',
};
export const writes = new Map([
  [
    'ecs ModifyInstanceAttribute',
    { id: 'InstanceId', fields: ['InstanceName', 'Description'], read: 'ecs DescribeInstanceAttribute' },
  ],
  [
    'rds ModifyDBInstanceDescription',
    { id: 'DBInstanceId', fields: ['DBInstanceDescription'], read: 'rds DescribeDBInstanceAttribute' },
  ],
  [
    'slb SetLoadBalancerName',
    { id: 'LoadBalancerId', fields: ['LoadBalancerName'], read: 'slb DescribeLoadBalancerAttribute' },
  ],
  [
    'vpc ModifyVpcAttribute',
    { id: 'VpcId', fields: ['VpcName', 'Description'], read: 'vpc DescribeVpcAttribute' },
  ],
  [
    'alidns UpdateDomainRecordRemark',
    { id: 'RecordId', fields: ['Remark'], read: 'alidns DescribeDomainRecordInfo' },
  ],
]);
for (const [command, id, fields, read] of [
  [
    'polardb ModifyDBClusterDescription',
    'DBClusterId',
    ['DBClusterDescription'],
    'polardb DescribeDBClusterAttribute',
  ],
  [
    'vpc ModifyVSwitchAttribute',
    'VSwitchId',
    ['VSwitchName', 'Description'],
    'vpc DescribeVSwitchAttributes',
  ],
  [
    'r-kvstore ModifyInstanceAttribute',
    'InstanceId',
    ['InstanceName'],
    'r-kvstore DescribeInstanceAttribute',
  ],
])
  writes.set(command, { id, fields, read, exact: true });
export const lifecycle = new Map();
for (const [product, key, read, field, running, stopped, start, stop, restart] of [
  [
    'ecs',
    'InstanceId',
    'DescribeInstanceAttribute',
    'Status',
    'Running',
    'Stopped',
    'StartInstance',
    'StopInstance',
    'RebootInstance',
  ],
  [
    'rds',
    'DBInstanceId',
    'DescribeDBInstanceAttribute',
    'DBInstanceStatus',
    'Running',
    'Stopped',
    'StartDBInstance',
    'StopDBInstance',
    'RestartDBInstance',
  ],
  [
    'polardb',
    'DBClusterId',
    'DescribeDBClusterAttribute',
    'DBClusterStatus',
    'Running',
    null,
    null,
    null,
    'RestartDBCluster',
  ],
  [
    'dds',
    'DBInstanceId',
    'DescribeDBInstanceAttribute',
    'DBInstanceStatus',
    'Running',
    null,
    null,
    null,
    'RestartDBInstance',
  ],
])
  for (const [action, kind] of [
    [start, 'start'],
    [stop, 'stop'],
    [restart, 'restart'],
  ])
    if (action)
      lifecycle.set(product + ' ' + action, {
        id: key,
        kind,
        read: product + ' ' + read,
        field,
        running,
        stopped,
        risk: 'high',
      });
export const custom = {
  'dms-enterprise CreateDataCorrectOrder': ['preview_aliyun_dms_order', 'change', 'write'],
  'dms-enterprise CreateDataExportOrder': ['preview_aliyun_dms_order', 'export', 'write'],
  'dms-enterprise CreateSQLReviewOrder': ['preview_aliyun_dms_order', 'review', 'write'],
  'dms-enterprise ApproveOrder': ['preview_aliyun_dms_order', 'approval', 'write'],
  'dms-enterprise GetUserActiveTenant': ['browse_aliyun_dms', 'tenant'],
  'dms-enterprise ListInstances': ['browse_aliyun_dms', 'instances'],
  'dms-enterprise ListDatabases': ['browse_aliyun_dms', 'databases'],
  'dms-enterprise ListTables': ['browse_aliyun_dms', 'tables'],
  'dms-enterprise ListColumns': ['browse_aliyun_dms', 'columns'],
  'dms-enterprise ListIndexes': ['browse_aliyun_dms', 'indexes'],
  'dms-enterprise ExecuteScript': ['query_aliyun_dms', '单条受限 SELECT、JOIN、CTE 和分页'],
  'dms-enterprise ListOrders': ['browse_aliyun_dms', 'orders'],
  'dms-enterprise CreateOrder': ['preview_aliyun_dms_permission', '本人单项权限', 'write'],
  'dms-enterprise GetOrderBaseInfo': ['get_aliyun_dms_order', '工单'],
  'dms-enterprise GetPermApplyOrderDetail': ['get_aliyun_dms_order', '权限范围'],
  'dms-enterprise GetApprovalDetail': ['get_aliyun_dms_order', '审批节点'],
  'sls GetLogsV2': ['query_aliyun_logs', '日志检索或受限分析 SQL'],
};
export const curated = new Set(
  Object.entries(READS).flatMap(([p, list]) => list.split(' ').map((a) => p + ' ' + a)),
);
export const manualWrites = new Map(writes);
const expandedPath = new URL('expanded.json.gz', import.meta.url);
export const expanded = existsSync(expandedPath)
  ? JSON.parse(gunzipSync(readFileSync(expandedPath)))
  : { schemas: {}, rules: {} };
const readsExtra = Object.keys(expanded.schemas).filter((c) => !Object.hasOwn(expanded.rules, c));
export const reads = new Set([...curated, ...readsExtra]);
for (const [k, v] of Object.entries(expanded.rules)) writes.set(k, v);
const extraUrl = new URL('native.json.gz', import.meta.url);
export const index = existsSync(extraUrl)
  ? JSON.parse(gunzipSync(readFileSync(extraUrl)))
  : { routes: {} };
export const native = index.routes;
export const mode = (c) =>
  custom[c]
    ? custom[c][2] || 'read'
    : reads.has(c)
      ? 'read'
      : writes.has(c) || lifecycle.has(c)
        ? 'write'
        : (native[c]?.mode ?? 'catalog');
export const probes = {
  ecs: ['ecs DescribeInstances', { PageNumber: 1, PageSize: 1 }, 'TotalCount'],
  rds: ['rds DescribeDBInstances', { PageNumber: 1, PageSize: 1 }, 'TotalRecordCount'],
  slb: ['slb DescribeLoadBalancers', { PageNumber: 1, PageSize: 1 }, 'TotalCount'],
  vpc: ['vpc DescribeVpcs', { PageNumber: 1, PageSize: 1 }, 'TotalCount'],
  sls: ['sls ListProject', { offset: 0, size: 1 }, 'total'],
  cms: ['cms DescribeMetricMetaList', { PageNumber: 1, PageSize: 1 }, 'TotalCount'],
  alidns: ['alidns DescribeDomains', { PageNumber: 1, PageSize: 1 }, 'TotalCount'],
  bssopenapi: ['bssopenapi QueryProductList', { PageNum: 1, PageSize: 1 }, 'Data.TotalCount'],
};

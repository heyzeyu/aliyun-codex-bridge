// Narrow exceptions to product-level private handling. All routes still go
// through the ordinary effect and parameter checks, including explicit writes.
const publicMetadata = {
  kms: 'DescribeAccountKmsStatus DescribeApplicationAccessPoint DescribeKey DescribeKeyVersion DescribeNetworkRule DescribeRegions GetDefaultKmsInstance GetKmsInstance GetKmsInstanceQuotaInfos ListAliases ListAliasesByKeyId ListApplicationAccessPoints ListKeys ListKeyVersions ListKmsInstances ListNetworkRules ListPolicies ListResourceTags ListTagResources',
  eiam: 'GetApplication GetApplicationRole GetApplicationTemplate GetBrand GetCloudAccountResource GetCloudAccountRole GetCustomField GetCustomPrivacyPolicy GetDomain GetGroup GetIdentityProviderStatusCheckJob GetInstance GetInstanceGlobalizationConfig GetInstanceLicense GetInstanceModuleInfo GetInstanceQuota GetInstanceTrialStatus GetInventorySynchronizationJob GetNetworkAccessEndpoint GetNetworkZone GetOrganizationalUnit GetResourceServerScope GetRootOrganizationalUnit GetServiceQuota GetSynchronizationJob ListActionTrackEventTypes ListApplicationRoles ListApplications ListApplicationsForGroup ListApplicationsForNetworkAccessEndpoint ListApplicationsForNetworkZone ListApplicationsForOrganizationalUnit ListApplicationSupportedProvisionProtocolTypes ListBrands ListCloudAccountResources ListCloudAccountRoles ListCloudPermissionTemplates ListCustomPrivacyPolicies ListCustomPrivacyPoliciesForBrand ListDomains ListEiamInstances ListEiamRegions ListEventTypes ListGroups ListGroupsForApplication ListGroupsForResourceServer ListIdentityProviders ListInstances ListInventorySynchronizationJobs ListNetworkAccessEndpointAvailableRegions ListNetworkAccessEndpointAvailableZones ListNetworkAccessEndpoints ListNetworkZones ListOrganizationalUnitParents ListOrganizationalUnits ListOrganizationalUnitsForApplication ListOrganizationalUnitsForResourceServer ListRegions ListResourceServerScopes ListSynchronizationJobs ListTrustedOrigins',
  cloudsso:
    'GetAccessConfiguration GetDirectory GetDirectoryStatistics GetGroup GetSCIMSynchronizationStatus GetServiceStatus GetTask GetTaskStatus GetUserProvisioningRdAccountStatistics GetUserProvisioningStatistics ListAccessConfigurationProvisionings ListAccessConfigurations ListDirectories ListGroups ListTagResources ListTasks ListUserProvisionings',
  'yundun-bastionhost':
    'DescribeInstanceAttribute DescribeInstances DescribeRegions GetHostGroup GetInstanceStoreInfo GetProject GetReviewRule GetUserGroup ListHostGroups ListProjects ListReviewRules ListTagKeys ListTagResources ListUserGroups',
  'ecs-workbench': 'DescribeTerminalSettings',
  live: 'DescribeMeterLiveBypassDuration',
  quanmiaolightapp: 'RunScriptChat RunScriptContinue RunScriptPlanning RunScriptRefine',
};
const guarded = {
  eiam: 'CreateGroup UpdateGroup DeleteGroup CreateOrganizationalUnit UpdateOrganizationalUnit DeleteOrganizationalUnit CreateBrand UpdateBrand DeleteBrand',
  cloudsso: 'CreateGroup UpdateGroup DeleteGroup TagResources UntagResources',
  kms: 'TagResource UntagResource TagResources UntagResources UpdateKeyDescription',
  'yundun-bastionhost':
    'CreateHostGroup ModifyHostGroup DeleteHostGroup CreateUserGroup ModifyUserGroup DeleteUserGroup TagResources UntagResources',
};
const matches = (map, code, action) => Object.hasOwn(map, code) && map[code].split(' ').includes(action);
export const scoped = (code, action) =>
  matches(publicMetadata, code, action) || matches(guarded, code, action);
export const privateOnly = new Set([
  'ververica FlinkApiProxy',
  'ververica StartSqlExecution',
  'ververica CreateVariable',
  'ververica UpdateVariable',
  'ververica GetVariable',
  'ververica ListVariables',
  'agentcore CreateAgentFileDownload',
  'agentcore CreateAgentFileUpload',
  'domain SaveBatchTaskForCreatingOrderTransfer',
  'domain SaveBatchTaskForTransferOutByAuthorizationCode',
  'ehpc AddUsers',
  'btripopen HotelOrderCreate',
  'btripopen FlightCreateOrder',
  'mpserverless RunDBCommand',
  'mpserverless RunFunction',
]);
export const dnsCommands = new Set([
  'polardb CheckConnectionString',
  'rds ModifyDBInstanceConnectionString',
  'gpdb ModifyDBInstanceConnectionString',
  'adb ModifyClusterConnectionString',
  'r-kvstore ModifyDBInstanceConnectionString',
  'polardbx ModifyDBInstanceConnectionString',
]);
export function annotate(p, code) {
  if (code === 'pvtz' && p.name === 'Region' && p.type === 'array' && p.serialization === 'repeatList')
    p = { ...p, source: 'region_collection' };
  if (
    ['rds', 'r-kvstore', 'gpdb', 'adb', 'polardbx', 'dds'].includes(code) &&
    /^(?:Current|New)?ConnectionString$/.test(p.name) &&
    p.type === 'string'
  )
    p = { ...p, source: 'dns_name' };
  if (p.location === 'path' || (code === 'sls' && p.location === 'host')) p = { ...p, required: true };
  if (
    ['agentcore', 'bdrc', 'aimiaobi', 'winnexo'].includes(code) &&
    /^(sessionId|SessionId)$/.test(p.name) &&
    p.required
  )
    p = { ...p, source: 'resource_id' };
  return p;
}

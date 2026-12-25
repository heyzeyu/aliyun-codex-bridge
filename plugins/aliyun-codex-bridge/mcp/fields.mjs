export const regionKeys = new Set(['RegionId', 'Region', 'region_id', 'regionId']);
export const fromRegion = (p) => regionKeys.has(p.name) && p.source !== 'api_scope';
const reserved =
  /^(?:profile|language|endpoint|output|configpath|mode|version|apiversion|method|debug|processcommand|force|body|header|help|yes|pager|waiter|skipsecureverify|marker|nextmarker|useragent|ownerid|owneraccount|resourceownerid|resourceowneraccount|billownerid|accountid|usercid|userid|uid|rolearn|action|format|signature|callback|keypairname|file|filepath|cli.+|region|dryrun|retrycount|readtimeout|connecttimeout|proxy|proxyhost|socks5proxy|quiet|raw|outputformat|autoplugininstall|timeout|ignoreconfigures|endpointtype|loglevel|configfile|acceptencoding|apiname|servicecode|forceyes)$/i;
const sensitive =
  /password|passwd|token|secret|authorization|credential|privatekey|accesskey|userdata|webhook|reallogin|identityticket|apikey|securitykey|clientkey|cookie|endpoint|url|script|command|signature|rolearn|certificate|kubeconfig/i;
export function allowed(p, extended = false) {
  if (regionKeys.has(p.name)) return p.type === 'string' && p.location !== 'header';
  const k = p.name.replace(/[-_.]/g, '');
  if (
    !/^[A-Za-z][A-Za-z0-9_.-]{0,80}$/.test(p.name) ||
    reserved.test(k) ||
    sensitive.test(k) ||
    !['query', 'host', 'path', 'body', 'formData'].includes(p.location)
  )
    return false;
  if (
    extended &&
    (/^body$|statement|^sql|content|^code$|^request$|^params$|context|policy|redirect|environment|file|^payload$|^config$|^path$|expression/i.test(
      k,
    ) ||
      p.location === 'host' ||
      p.name.includes('.'))
  )
    return false;
  if (p.type === 'array') return !extended && p.serialization === 'repeatList';
  return ['string', 'int', 'bool', 'float'].includes(p.type);
}

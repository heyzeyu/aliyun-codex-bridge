import { randomUUID } from 'node:crypto';
import { check, Problem } from './catalog.mjs';
import { select } from './runtime.mjs';

export class Connection {
  constructor(cli) {
    this.cli = cli;
  }
  async connect({ profile, site, region, reauthorize = false }) {
    check(!this.starting && !this.current?.child, 'CONNECTION_BUSY', '请先完成或取消当前授权。');
    this.starting = true;
    try {
      const local = await this.cli.profiles();
      const old = local.find((p) => p.profile === profile && p.mode !== 'empty');
      check(!old || old.mode === 'OAuth', 'PROFILE_EXISTS', '同名配置不是 OAuth，请选新名称。');
      check(!old?.site || old.site === site, 'SITE_MISMATCH', '该配置属于另一个站点，请使用独立配置。');
      if (old && !reauthorize) {
        const scope = select(local, profile, region);
        return { state: 'ready', ...scope, ...(await this.cli.identity(scope)), reused: true };
      }
      const child = await this.cli.login(profile);
      const s = { id: randomUUID(), child, state: 'preparing', profile, site, region };
      this.current = s;
      const fail = (code) => {
        s.state = 'failed';
        s.error = code;
        this.stop(s);
      };
      let tail = '',
        sentSite = false,
        sentRegion = false,
        sentLanguage = false;
      const consume = (chunk) => {
        if (!s.child) return;
        tail = (tail + chunk.toString('utf8')).replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').slice(-2048);
        if (!sentSite && /OAuth Site Type[^\n]*:\s*$/i.test(tail)) {
          sentSite = true;
          tail = '';
          s.state = 'awaiting_browser';
          child.stdin.write(site === 'CN' ? '0\n' : '1\n');
        } else if (!sentRegion && /Default Region Id [^\n]*:\s*$/i.test(tail)) {
          if (!sentSite && !old?.site) return fail('SITE_UNCONFIRMED');
          sentRegion = true;
          tail = '';
          s.state = 'saving';
          child.stdin.write(region + '\n');
        } else if (!sentLanguage && /Default Language [^\n]*:\s*$/i.test(tail)) {
          sentLanguage = true;
          tail = '';
          child.stdin.write('zh\n');
        } else if (/SignIn url|browser to authorize|登录授权/i.test(tail)) s.state = 'awaiting_browser';
      };
      child.stdout.on('data', consume);
      child.stderr.on('data', consume);
      child.stdin.on('error', () => {});
      child.once('error', () => fail('LOGIN_START_FAILED'));
      child.once('close', async (code) => {
        clearTimeout(s.timer);
        tail = '';
        if (!s.child) return;
        if (code !== 0) return fail('LOGIN_FAILED');
        s.state = 'verifying';
        try {
          const list = await this.cli.profiles();
          const match = list.find((p) => p.profile === profile);
          check(match?.site === site, 'SITE_MISMATCH');
          const result = await this.cli.identity(select(list, profile, region));
          if (s.child) {
            s.identity = result;
            s.state = 'ready';
          }
        } catch (e) {
          if (s.child) {
            s.state = 'failed';
            s.error = e instanceof Problem ? e.code : 'VERIFICATION_FAILED';
          }
        } finally {
          s.child = null;
        }
      });
      s.timer = setTimeout(() => fail('LOGIN_EXPIRED'), 240000);
      s.timer.unref();
      return this.poll(s.id);
    } finally {
      this.starting = false;
    }
  }
  poll(id, cancel = false) {
    const s = this.current;
    check(s && id === s.id, 'UNKNOWN_SESSION', '会话不存在。请先查询当前登录状态。');
    if (cancel && s.child) {
      s.state = 'cancelled';
      this.stop(s);
    }
    return {
      session_id: s.id,
      state: s.state,
      profile: s.profile,
      site: s.site,
      region: s.region,
      error: s.error,
      ...s.identity,
    };
  }
  stop(s = this.current) {
    if (s?.child) {
      clearTimeout(s.timer);
      const c = s.child;
      s.child = null;
      c.kill('SIGTERM');
    }
  }
}

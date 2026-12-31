# 阿里云工作台

SLS 和 DMS 分开提示错误位置、筛选项与分页问题。只读请求短时排队，变更结果不明时按原目标核验。

阿里云工作台通过本机官方 CLI 检索、预演和调用 OpenAPI。支持 DMS 查询、权限与变更工单，SLS 分析、OSS 批量同步、Redis 单 Key、ACK 工作负载和云效流水线等操作。写入和影响不明的请求均须先预览，再按实际授权范围操作。

0.5.5 支持按读取、确认提交和本人终端筛选接口。按官方 CLI 3.7.6 默认版本计，26,092 个接口有直接调用入口，1,517 个接口通过本人终端参数预演。实际执行仍需产品授权、可用地域和有效业务参数。

本版补充错误信息脱敏、分页范围和写入结果核验说明，并区分 DMS 工单进度与实际执行结果。

## 终端命令和完整指令集

可用自然语言操作，也可通过命令执行。[插件命令手册](plugins/aliyun-codex-bridge/skills/aliyun-cloud/COMMANDS.md)列出 27 条短命令及对应 MCP 工具、原生 `aliyun` 用法、DMS 与 RDS 查询、预演和确认示例。以下命令从源码仓库根目录运行，全部只读本地目录。

```sh
cd plugins/aliyun-codex-bridge
node scripts/cli.mjs manual
node scripts/cli.mjs tools
node scripts/cli.mjs help dms
node scripts/cli.mjs search --product rds --query 数据库
node scripts/cli.mjs describe rds DescribeDatabases
node scripts/cli.mjs index dms-enterprise
```

在插件目录用 `node scripts/cli.mjs index --all` 输出全量指令集。在线调用复用已授权的 CLI 配置。变更必须在同一 session 内核对预览并明确确认。

## 安装

在 Codex CLI 中添加本仓库并安装插件。

```sh
codex plugin marketplace add https://github.com/heyzeyu/aliyun-codex-bridge.git --ref main
codex plugin add aliyun-codex-bridge@aliyun-local
```

通过 WZY Codex Marketplace 安装时，使用 `codex plugin add aliyun-codex-bridge@wzy-codex-marketplace`。

插件支持复用本机已有的阿里云 OAuth 配置。当前版本需要 Node.js 20 或以上和阿里云 CLI 3.7.6。使用 OSS 时另需官方 ossutil 2.4.1。macOS 上通过 Homebrew 安装的用户可运行 `brew upgrade aliyun-cli`，再用 `aliyun version` 核对版本。

插件代码位于 `plugins/aliyun-codex-bridge/`。详细的使用说明、权限范围和验证命令见[插件说明](plugins/aliyun-codex-bridge/README.md)。

## 许可证

插件自有代码采用 [MIT](LICENSE) 许可证。随包分发的阿里云 CLI 接口元数据及其来源见[第三方声明](plugins/aliyun-codex-bridge/NOTICE.md)。

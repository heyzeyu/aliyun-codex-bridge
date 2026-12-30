# 阿里云工作台 0.5.2

在 Codex 中通过官方 aliyun CLI 使用云资源。这个本地非官方插件提供 27 个 MCP 工具，复用本机浏览器 OAuth，不分发账号、业务数据或个人凭据。依赖 Node.js 20 以上及 aliyun CLI 3.7.6。无需 npm 运行时依赖。

## 命令行执行

可用 Codex 对话，也可以在本插件目录直接运行命令。[完整指令集和示例](skills/aliyun-cloud/COMMANDS.md)列出了 27 条插件命令、对应 MCP 工具、参数说明、原生 `aliyun` 命令和确认流程。

```sh
node scripts/cli.mjs --help
node scripts/cli.mjs manual
node scripts/cli.mjs tools
node scripts/cli.mjs help sql
node scripts/cli.mjs search --product rds --query 数据库
node scripts/cli.mjs describe rds DescribeDatabases
node scripts/cli.mjs index dms-enterprise
```

`index --all` 输出完整 API 指令集。MCP 的 `discover_aliyun_commands` 传 `kind=tools` 可检索短命令。具体 API 的 `describe_aliyun_command` 返回 command_line、业务字段和适用条件。命令行与 MCP 共享插件策略，票据仅在创建它的进程内有效。用 `node scripts/cli.mjs session` 进行登录、翻页、预览和明确确认。原生 `aliyun` 是独立命令，不经过插件审核和输出过滤。

## 快速使用

- “找到指定 DMS 测试实例，在同一个库中关联两张表，按唯一键排序取前 20 行。”
- “列出我需要审批的 DMS 工单，只查看，不处理。”
- “在云效查看指定流水线的最近一次运行，列出状态和失败阶段。”
- “预览新增一条 DNS 解析记录，只展示影响，先别提交。”
- “列出 OSS 文件夹增量同步清单，核对会传输哪些文件。”

## 目录和执行方式

CLI 3.7.6 默认版本共 366 个产品、28,229 个 OpenAPI 条目。345 个产品可通过插件直接调用。加上本人终端，共 350 个产品有接口通过预演。21 个 CLI 扩展单独计数。以下各行互斥。

| 入口 | 条目数 | 行为 |
|---|---:|---|
| 只读 | 10,108 | 专用流程或结构化单页查询 |
| 受控操作 | 15,984 | 写入、审批、发布、带副作用或不能判定为只读的请求都要先预览 |
| 本人终端 | 1,517 | 合成数据已通过本机参数文件预演。本人在独立终端核对和确认，回执留在终端 |
| 按实参预演 | 134 | 132 项未匹配到可核实的地域，2 项未通过 CLI 参数校验。实际请求通过官方预演后才可产生确认票据 |
| 需人工核对 | 130 | 89 项需要专用请求头或协议，35 项有字段冲突，4 项地域未匹配，2 项需实际参数 |
| 仅参考 | 356 | 287 项已弃用、67 项限制操作、1 项缺少 HTTPS 结构、1 项使用新版日志接口 |

前两项合计 26,092，含本人终端共 27,609。样例通过仅证明能构建对应请求。[阿里云 CLI 预演说明](https://help.aliyun.com/zh/cli/understanding-command-line-parameters)介绍了验证范围。仍须核对 RAM、地域、配额、产品条件和业务必填参数。preview_id 和确认字段表达已经取得的用户授权，不能替代云端授权。写入可产生费用、发出通知、改变权限或删除资源。仅按用户明确要求操作。

## 接口覆盖情况

0.5.2 按阿里云 CLI 3.7.6 重建命令目录、参数与执行路由。目录新增 19 个 OpenAPI 条目。上游公开元数据补齐后，`ada` 和 `agenthitldata` 的 6 项查询改为只读入口。只读、确认提交和本人终端均使用合成参数做本地预演。

- `discover_aliyun_commands` 支持 `execution=read`、`confirm`、`local`。可用 `availability` 筛选已预演的 verified、按实参预演的 conditional、待人工核对的 manual_review 和仅参考的 reference。原有 mode、route 筛选保持兼容。
- Flink 工作空间只接受工作空间 ID，由插件设置固定请求头。ECS 标签、PolarDB 节点和文件配额等重复对象用 JSON 数组。子字段参考 `members`。数据库连接地址只接受指定产品的阿里云域名，不接收含用户密码的连接串。ESA 的 IPv6 业务范围 Region 需要单独指明。
- `generated_fields` 列出的幂等标记和请求 ID 由本机生成，预览与确认使用相同值。禁止在业务参数中覆盖。服务端是否支持幂等以对应接口为准，[官方幂等说明](https://help.aliyun.com/zh/ecs/developer-reference/how-to-ensure-idempotence)给出了 ECS 的使用示例。
- CLI 无法直接解析的部分产品使用固定的官方公开接入点，按产品版本及地域核对。地域规则见 [无影 SDK](https://github.com/alibabacloud-go/wyota-20210420/blob/master/client/client.go) 和 [商旅 SDK](https://github.com/alibabacloud-go/btripopen-20220520/blob/master/client/client.go)。不接受用户指定的地址，未核实的地域不自动切换。商旅企业授权等服务条件仍需另行满足。
- 本人终端仅接受命令名或扩展名。通过 `local_check`、`local_required` 和 `local_guidance` 查看验证状态及字段名。输入 JSON 文件须归当前用户所有，权限建议 0600，不接受符号链接、硬链接或覆盖 CLI 身份的字段。使用本机临时副本执行离线预演，确认时再次预演，正常完成或异常返回时清理副本。本人在终端核对实际响应。专用认证头和冲突字段仅展示帮助，需要在对应产品处理。

## MCP 调用

1. 用 `list_aliyun_profiles` 选择配置，`get_aliyun_status` 加 verify=true 核实脱敏身份。`connect_aliyun` 可复用 OAuth 或打开官方浏览器，按需用 `get_aliyun_connection` 与 `cancel_aliyun_connection`。首次授权可能激活对应配置。CLI 负责签名、刷新和保存。`check_aliyun_access` 只验证指定的小页读取。
2. `discover_aliyun_commands` 按产品、关键词、模式或 route 查找，`describe_aliyun_command` 核对 tool、参数、风险与读写标记。detail=help 可看原生帮助。bridge 为已有封装，workflow 为专用流程，native 为结构化接口，terminal 交给本人，reference 只提供参考。terminal 中的 conditional_preflight 允许按实参验证。coverage.catalog_only 沿用旧统计口径，包含终端和仅参考，两者在新版单列。
3. `read_aliyun_command` 读一页。扩展接口默认仅给摘要，用 fields 投影标量字段。继续翻页只传 cursor。`call_aliyun_openapi` 只接收目录中的完整命令，例如 `devops ListPipelineRuns`，默认预演，dry_run=false 仅限直接读取。数组、对象和 JSON body 用原生结构传入。禁止原始 shell、任意端点、身份替换、私密参数和本机文件引用。预演在独立临时 HOME 中调用官方编译器，核验 RPC 操作或 ROA 路径及 HTTP 方法。
4. `preview_aliyun_change` 和专用预览返回一次性 ID。确认后通过 `write_aliyun_command` 提交。高风险、权限和文件操作还需同值 acknowledge_risk。受控通用接口支持 result_fields 和可选同产品 read_back，部分命令已固定回读。预览可读取身份、资源和文件信息，未提交目标修改。五分钟到期，切换身份或目标变化时重新核对。遇到服务拒绝或结果未知不自动重放。仅观察到回执、启动终端、读回状态均不能证明业务完成。
5. `prepare_aliyun_terminal` 只接受已标记的命令或已知扩展名。确认后由本人在 macOS Terminal 审阅输入，在终端再次明确确认。私密 API 参数文件使用仅本人可读的本地 JSON，绝不通过对话发送。扩展需要单独安装和兼容的原生参数。插件不自动安装扩展，不能保证所有扩展都能运行。

### 专用流程

- DMS 支持单库受限 SELECT、JOIN、子查询、非递归 CTE、分页、逻辑库、本人权限、工单和审批。单页上限 1,000 行，受服务返回与 MCP 大小限制。查询语法是保守子集。已有工单用于核实本人 DMS 身份。权限申请一次仅本人一项，默认查询。变更、导出、SQL 审核只创建工单，审批只允许当前处理人明确同意或拒绝。禁止自批。[阿里云公布了 ExecuteScript 迁移计划](https://help.aliyun.com/zh/dms/product-overview/announcement-executescript-openapi-upgrade)，请按租户实际可用性核验。无法调用时需要管理员接入新版数据服务。
- SLS 检索和分析使用 GetLogsV2。单次窗口 7 天以内。查询正文选 fields，分析用不含管道和 FROM 的 SELECT。结果是否完整以 progress、精度、分页及限制为准。
- OSS 需官方 ossutil 2.4.1。传输目录 `~/Downloads/AliyunBridge`，只接受普通文件。单文件 512 MiB，批量最多 20 个、合计 1 GiB。目录同步单向增量，不镜像删除。失败或回执不明即停。单文件替换要求桶开启版本控制并指明当前版本，旧版本保留。指定版本删除不可假设能够恢复。
- Redis 复核指定阿里云实例内网地址后使用 TLS。数据权限独立于 OAuth，需要可达网络及本机预配的 `~/.config/aliyun-codex-bridge/redis.json`。文件属当前用户，权限 0600，顶层字段名为 `profile:region:instance_id`，值包含 password 和可选 user。勿提交该文件。限单个业务 Key 和短文本，SET 需 TTL，SET 和 DEL 使用 WATCH/MULTI/EXEC，禁止清库、遍历或脚本。
- ACK 需本机已授权的 kubectl 上下文。验证上下文地址与云端集群匹配，限定命名空间和工作负载，可读指定容器日志。仅支持给现有 Deployment 改镜像、扩缩容和重启。提交时检查 UID 和资源版本。发布规格生效后仍须检查就绪状态。禁止交互式容器命令。
- 云效、RDS、PolarDB、ECS、DNS、CDN、SLB、RAM 和其他产品按 describe 结果调用。资源 API 与数据库连接、应用发布权限互相独立。官方服务可能记录查询，脱敏过滤无法保证识别任意自由文本。只查询和分享所需字段。

工具的字段、查询顺序、权限和回执说明见[操作指引](skills/aliyun-cloud/SKILL.md)。

## 安装与验证

在插件商城根目录安装本地副本。

```sh
codex plugin marketplace add .
codex plugin add aliyun-codex-bridge@aliyun-local
```

在插件子目录运行以下命令。

```sh
node --test
node scripts/smoke.mjs
node scripts/catalog.mjs --audit
node scripts/dry-run.mjs
node scripts/cli.mjs describe ecs DescribeInstances
```

测试使用合成数据、临时文件和模拟回执。smoke 默认不联网，附加 `--live <profile> <region>` 时验证 STS 和 ECS 读取。dry-run 覆盖 6,447 个原有和专用入口。其余 19,327 个直接入口在生成 native.json.gz 时用官方 CLI 单独离线预演，另行验证本人终端的文件参数。区域候选仅用于样例，在线不会自动切换账号或地域。

## CLI 换版

`inspect_aliyun_cli` 只核对版本和目录差异。实际 CLI 与固定版本不符时在线调用停止。先安装已核实的新 CLI，再用 `node scripts/rebuild.mjs 3.7.6 /path/to/existing-parent`，将版本替换为选定版本，父目录应位于插件目录外。需要 Python 3、curl、Node 和外网访问公开的 api.aliyun.com 产品定义。程序在新目录重新收集本地帮助、交叉检查读写分类、构建索引并运行测试。只生成候选副本，审查差异与权限后再发布。不会覆盖运行中的插件。

[官方命令参数](https://help.aliyun.com/zh/cli/understanding-command-line-parameters) · [OAuth](https://help.aliyun.com/zh/cli/oauth-credentials) · [DMS 工单](https://help.aliyun.com/zh/dms/developer-reference/api-dms-enterprise-2018-11-01-createorder) · [SLS 查询](https://help.aliyun.com/en/sls/developer-reference/query-logs-get-logs-v2) · [OSS](https://help.aliyun.com/zh/cli/use-alibaba-cloud-cli-to-manage-oss-data)

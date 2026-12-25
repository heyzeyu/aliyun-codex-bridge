# 阿里云工作台命令手册

可以在 Codex 对话里要求执行命令，也可以自己开终端。插件命令和 MCP 共用一套参数检查、预览、确认及结果过滤。原生 `aliyun` 命令单独运行，适合查官方帮助和核对请求。

## 第一次使用

在包含 `scripts/cli.mjs` 的插件目录执行。从源码仓库根目录进入 `plugins/aliyun-codex-bridge`，从本机缓存安装时进入对应的插件版本目录。也可把脚本换成绝对路径。要求 Node.js 20 或以上，在线操作需要已适配的阿里云 CLI 3.6.4。示例适用于 macOS 的 zsh 和 bash。

```sh
node scripts/cli.mjs --help
node scripts/cli.mjs tools
node scripts/cli.mjs help dms
node scripts/cli.mjs search --product rds --query 数据库 --limit 5
node scripts/cli.mjs describe rds DescribeDatabases
```

以上命令只读本地目录。随时运行 `node scripts/cli.mjs manual` 重看本手册，也可用 `npm run cli -- tools`。在 Codex 对话里可以说“用阿里云插件按命令查询测试环境的 DMS 实例，列出实际使用的命令”。

## 查阅全部指令

| 想查什么 | 在插件目录执行 |
|---|---|
| 27 条短命令、MCP 名和可选参数 | `node scripts/cli.mjs tools` |
| 参数类型、必填、范围、枚举 | `node scripts/cli.mjs help sql` 或 `node scripts/cli.mjs sql --help` |
| 产品代码、扩展 | `node scripts/cli.mjs products` 或 `node scripts/cli.mjs extensions` |
| 某产品的全部 API | `node scripts/cli.mjs index polardb` |
| 27,864 个 API 的完整索引 | `node scripts/cli.mjs index --all` |
| 仅看已预演的读取 | `node scripts/cli.mjs search --product ecs --execution read` |
| 需确认、本人处理的接口 | `node scripts/cli.mjs search --execution confirm` 或 `node scripts/cli.mjs search --execution local` |
| 尚需核对的接口 | `node scripts/cli.mjs search --availability manual_review` |
| 查看 API 业务字段 | `node scripts/cli.mjs describe ecs TagResources` |
| 查看原生帮助字段 | `node scripts/cli.mjs describe ecs TagResources --detail help` |

`index` 输出制表符分隔的清单，包含产品、API、版本、执行方式、验证状态、短命令、MCP 工具和用途。空的 execution 表示未通过三种方式中的任何一种。verified 只说明合成样例通过预演，conditional 还需按实参预演，manual_review 需本人核对，reference 仅供查阅。检索和帮助按返回的 next_offset 传 `--offset` 继续，`--limit` 最大 80。

`describe` 结果里，command_line.usage 给出命令开头，required_options 列出还需要补充的选项。请同时查看 required、parameters、members、regions 和专用工具的 input_schema。generated_fields 由插件生成。示例中的账号、实例、工单和库表 ID 均为占位值。

## 插件指令集

短命令也可以换成右侧 MCP 工具全名。下面列出固定必填字段，具体业务所需参数由所选操作决定。标记 ¹ 的命令只在 `session` 内使用。

| 短命令 | 用途 | 固定必填字段 | MCP 工具 |
|---|---|---|---|
| `profiles` | 查看配置名、站点和登录状态 | 见帮助 | `list_aliyun_profiles` |
| `status` | 本机状态，verify 为 true 时在线核验身份 | 见帮助 | `get_aliyun_status` |
| `access` | 小分页核对产品读取权限 | `products` | `check_aliyun_access` |
| `login` ¹ | 复用 OAuth 或启动浏览器登录 | `profile`、`site`、`region` | `connect_aliyun` |
| `login-status` ¹ | 轮询当前登录 | `session_id` | `get_aliyun_connection` |
| `login-cancel` ¹ | 取消当前登录流程 | `session_id` | `cancel_aliyun_connection` |
| `inspect` | 检查 CLI 版本和目录差异 | 见帮助 | `inspect_aliyun_cli` |
| `search` | 按产品、模式或关键词查指令 | 见帮助 | `discover_aliyun_commands` |
| `describe` | 查看 API 参数、限制和调用入口 | `command` | `describe_aliyun_command` |
| `read` | 读取一页，或用 cursor 续查 | 见帮助 | `read_aliyun_command` |
| `openapi` | 默认预演，dry_run=false 仅限读取 | `profile`、`region`、`command` | `call_aliyun_openapi` |
| `preview` | 预览受控操作 | `profile`、`region`、`command`、`parameters` | `preview_aliyun_change` |
| `apply` ¹ | 确认已核对的预览 | `preview_id`、`confirmed` | `write_aliyun_command` |
| `terminal` | 预览本机人工操作 | `profile`、`region` | `prepare_aliyun_terminal` |
| `dms` | DMS 实例、库、表、列、权限与工单 | `kind` | `browse_aliyun_dms` |
| `sql` | 单条受限 SELECT | `database_id`、`env`、`sql` | `query_aliyun_dms` |
| `order` | 工单状态和审批人 | `order_id` | `get_aliyun_dms_order` |
| `permission-preview` | 申请本人权限的预览 | `profile`、`region`、`level`、`instance_id`、`env`、`days`、`reason` | `preview_aliyun_dms_permission` |
| `order-preview` | 导出、变更、审核或审批预览 | `profile`、`region`、`kind`、`reason` | `preview_aliyun_dms_order` |
| `logs` | SLS 检索和聚合 | `project`、`logstore`、`from`、`to` | `query_aliyun_logs` |
| `oss` | 列桶、对象和元数据 | `kind` | `browse_aliyun_oss` |
| `oss-preview` | 预览单文件传输或指定版本删除 | `profile`、`region`、`bucket`、`key`、`operation` | `preview_aliyun_oss_transfer` |
| `oss-batch-preview` | 预览批量传输或增量同步 | `profile`、`region`、`operation`、`bucket` | `preview_aliyun_oss_batch` |
| `redis` | 读取一个业务 Key | `profile`、`region`、`instance_id`、`key`、`operation` | `read_aliyun_redis` |
| `redis-preview` | 预览单 Key 写入或删除 | `profile`、`region`、`instance_id`、`key`、`operation` | `preview_aliyun_redis_change` |
| `ack` | 查询工作负载或日志 | `profile`、`region`、`cluster_id`、`context`、`namespace`、`kind` | `read_aliyun_ack` |
| `ack-preview` | 预览镜像、扩缩容或重启 | `profile`、`region`、`cluster_id`、`namespace`、`context`、`name`、`operation` | `preview_aliyun_ack_change` |

### 传参约定

- 常规形式为 `node scripts/cli.mjs 短命令 --选项 值`。外层 `--instance-id` 和 `--instance_id` 等价。接口名称、业务字段区分大小写，保留诸如 `DBInstanceId` 的原始写法。
- 通用 API 支持 `产品代码 API名` 两个位置参数，也支持 `--command 'rds DescribeDatabases'`。API 参数放在 `--parameters` 的 JSON 对象里。地域通常用外层 `--region`。布尔值明确写 true 或 false，数组写 JSON，如 `--fields '["DBInstanceId","DBInstanceStatus"]'`。
- 可用 `--json '{"kind":"instances","env":"test"}'` 传完整工具对象。也可用 `--json -` 从标准输入读取。两种 JSON 形式均不与其他选项混用。DMS 数字 ID 传字符串。
- 命令行参数可能进入 shell 历史或进程列表。不要输入令牌、密钥、Cookie、密码、签名链接或私密文件内容。仅传必要的非敏感业务条件。返回 JSON，失败时错误写入标准错误，单次命令返回非零退出码。

## 账号与资源查询

先用 profiles 查看配置。将示例里的 my-cn 替换成实际配置名，按目标选择地域。status 加 verify 会在线核验，access 只抽查指定产品的只读接口。

```sh
node scripts/cli.mjs profiles
P=my-cn
R=cn-hangzhou
node scripts/cli.mjs status --profile "$P" --region "$R" --verify true
node scripts/cli.mjs access --profile "$P" --region "$R" --products '["ecs","rds"]'
node scripts/cli.mjs read rds DescribeDBInstances --profile "$P" --region "$R" --parameters '{"PageNumber":1,"PageSize":10}' --fields '["DBInstanceId","DBInstanceStatus"]'
node scripts/cli.mjs read rds DescribeDatabases --profile "$P" --region "$R" --parameters '{"DBInstanceId":"rm-example"}' --fields '["DBName","DBStatus"]'
node scripts/cli.mjs read polardb DescribeDatabases --profile "$P" --region "$R" --parameters '{"DBClusterId":"pc-example"}' --fields '["DBName"]'
```

扩展读接口默认返回摘要。需要数据时只选必要的标量字段。拿到 next_cursor 后需在同一 session 里只传 cursor。普通 PageNumber 分页可以分次执行。

## DMS 数据库与工单

按实例、库、表、列逐级查，使用上一步返回的 DMS ID。实例类型、库名、EnvType 需匹配。查询示例只返回常数。DMS 权限独立于 RDS 和 PolarDB 资源读取权限。

```sh
node scripts/cli.mjs dms --profile "$P" --region "$R" --kind instances --env test --page-size 20
node scripts/cli.mjs dms --profile "$P" --region "$R" --kind databases --instance-id 123 --page 1 --page-size 100
node scripts/cli.mjs dms --profile "$P" --region "$R" --kind tables --database-id 456
node scripts/cli.mjs dms --profile "$P" --region "$R" --kind columns --table-id 789
node scripts/cli.mjs sql --profile "$P" --region "$R" --env test --instance-id 123 --database-id 456 --sql 'SELECT 1 AS ok' --limit 1
node scripts/cli.mjs dms --profile "$P" --region "$R" --kind orders --order-role AS_HANDLER --order-type ALL --status RUNNING
node scripts/cli.mjs order --profile "$P" --region "$R" --order-id 12345
```

`sql` 只支持受限的单条 SELECT，同库 JOIN、子查询、非递归 CTE 和 offset 分页。逻辑库用 `--logic true` 并省略 instance_id。本人查询权限预览用 permission-preview，数据导出、变更、SQL 审核及审批用 order-preview。提交申请、审批通过和实际执行分别核实。

## 日志、文件、云效及其他产品

```sh
node scripts/cli.mjs logs --profile "$P" --region "$R" --project demo-project --logstore demo-store --from 1767225600 --to 1767226500 --sql 'SELECT count(*) AS total'
node scripts/cli.mjs oss --profile "$P" --region "$R" --kind buckets --limit 10
node scripts/cli.mjs read devops ListPipelines --profile "$P" --region "$R" --parameters '{"organizationId":"example","maxResults":10,"nextToken":"0"}' --view summary
node scripts/cli.mjs redis --profile "$P" --region "$R" --instance-id r-example --operation TTL --key sample
node scripts/cli.mjs ack --profile "$P" --region "$R" --cluster-id c-example --context demo --namespace test --kind pods --limit 10
```

SLS 使用秒级起止时间，请替换示例时间。OSS 需 ossutil 2.4.1。Redis 需预配本机认证及 TLS 网络。ACK 需本机授权的 kubectl 上下文。扩展另计，未集成的扩展请先查 extensions 和用户终端提示。

## 预演、确认与本人终端

只看请求时可以单次运行 openapi，默认 dry_run 为 true。只有已支持的读取才可以设置 `--dry-run false`。预演变更可能核对身份及读取当前状态，不会提交目标变更。

```sh
node scripts/cli.mjs openapi ecs DescribeInstances --profile "$P" --region "$R" --parameters '{"PageSize":10}'
node scripts/cli.mjs openapi ecs TagResources --profile "$P" --region "$R" --parameters '{"ResourceId":["i-example"],"ResourceType":"instance","Tag":[{"Key":"env","Value":"test"}]}'
```

确认票据、登录状态和游标仅保存在当前进程内。需要继续处理时，先在交互终端运行 `node scripts/cli.mjs session`。进入后每行输入“短命令 空格 JSON 对象”，不写 node 前缀，不在 JSON 外加单引号。输入 `exit` 退出。

**登录或翻页**按需执行。已有配置可直接用 status。首次登录由本人在浏览器授权，轮询使用实际 session_id。

```text
login {"profile":"my-cn","region":"cn-hangzhou","site":"CN"}
login-status {"session_id":"替换为当前登录会话ID"}
read {"command":"ecs DescribeInstances","profile":"my-cn","region":"cn-hangzhou","parameters":{"PageSize":10},"view":"summary"}
read {"cursor":"替换为上一页返回的next_cursor"}
```

**权限申请示例**仅预览本人对一个测试库的查询权限。此行不会提单。

```text
permission-preview {"profile":"my-cn","region":"cn-hangzhou","level":"database","instance_id":"123","database_id":"456","env":"test","permission":"QUERY","days":7,"reason":"开发联调核对测试数据"}
```

**实际提交**仅在用户明确授权且已核对账号、地域、目标、费用和影响后执行。将下行占位值换成同一进程本次预览的 preview_id。预览有效期五分钟，只能使用一次。风险为 high、permission 或 file 时，acknowledge_risk 必须与预览一致。metadata 可省略该字段。结果不明时先回读，禁止自动重试。

```text
apply {"preview_id":"替换为当前预览ID","confirmed":true,"acknowledge_risk":"permission"}
```

**敏感操作**先用 `describe` 核对 local_check 和 local_guidance。在 session 内用 terminal 传 profile、region 和 command 或 extension，确认后由本人在独立 macOS 终端核对并完成。私密参数只由本人在终端通过本地文件提供。终端启动不代表云端成功。external_header 和 cli_conflict 仅展示帮助，需转相应产品处理。

## 官方 aliyun 命令

终端已安装官方 CLI 时可以直接使用以下命令。原生命令使用独立的参数格式和输出，绕过插件的预览、脱敏和回读流程。不要用原生命令代替插件的确认流程，也不要把未脱敏的结果发到对话中。

```sh
aliyun version
aliyun --help
aliyun rds --help
aliyun rds DescribeDatabases --help
aliyun dms-enterprise ListDatabases --help
aliyun ecs DescribeInstances --RegionId cn-hangzhou --region cn-hangzhou --cli-dry-run
```

确需在本人终端新建 OAuth 配置时用 `aliyun configure --mode OAuth --profile my-cn`，选择中国站并完成浏览器授权。已配置时无需重复登录。以下为真实只读请求的格式，实际执行前替换配置和资源标识并核对权限。

```sh
aliyun rds DescribeDBInstances --profile "$P" --region "$R" --RegionId "$R" --PageSize 10
aliyun rds DescribeDatabases --profile "$P" --region "$R" --DBInstanceId rm-example
```

参阅阿里云官方的[命令结构](https://help.aliyun.com/zh/cli/understanding-command-structure)、[命令参数与预演](https://help.aliyun.com/zh/cli/understanding-command-line-parameters)和 [OAuth 登录](https://help.aliyun.com/zh/cli/oauth-credentials)。

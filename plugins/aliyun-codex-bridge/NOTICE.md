# 阿里云工作台的第三方声明

阿里云工作台是社区维护的非官方插件，使用自绘的云和终端图标。官方 `aliyun` 与 `ossutil` 由用户另行安装。

插件从 [阿里云 CLI 3.6.4](https://github.com/aliyun/aliyun-cli/tree/v3.6.4) 的本地结构化帮助提取产品名、操作名、参数类型和部分说明，并写入 `mcp/` 下的压缩索引。上游 CLI 及其[固定版本的 OpenAPI 元数据](https://github.com/aliyun/aliyun-openapi-meta/tree/ac4af8ef6f91fa5171a958d8ed5a9cee5c91644c) 采用 [Apache-2.0](LICENSES/Apache-2.0.txt)。提取过程中对说明做了筛选、清理和截短，并增加了本插件的参数及调用规则。

路由生成脚本另参考[阿里云公开 OpenAPI 元数据](https://api.aliyun.com/openmeta/guide)的操作分类字段。随包提供的是插件生成的路由决策。

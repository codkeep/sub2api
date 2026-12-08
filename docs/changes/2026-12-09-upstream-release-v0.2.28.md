# 2026-12-09 · 合并上游 v0.2.28（Codkeep v0.2.68）

## 合并基线

- 本地 `main` 和同步前的 `origin/main`：`d57b7e53a28fbaa9a76fa55a4127c029df7574af`（Codkeep `v0.2.67`）；合并前工作区干净。
- GitHub 最新正式版：[Wei-Shaw/sub2api v0.2.28](https://github.com/Wei-Shaw/sub2api/releases/tag/v0.2.28)，提交 `aa5d53fe81509314f371d53e3b3aa6495ac88b00`。通过 `upstream/v0.2.28` 取标签，不把滚动的 `upstream/main` 或叉库同名版本作为上线基线。共同祖先 `4f41f253f4422753ce7ba16f7ad7ab5d0bdf05e5`。
- 18 个冲突路径按业务语义处理，保留两侧行为，不整文件覆盖。服务版本更新为 `0.2.68`。

## 保留的业务与兼容处理

- **路由、准入与计费**：合入 Composite 跨平台账号池及 Ollama Cloud 独立平台。鉴权和面向客户端模型的白名单仍先于 Composite 路由改写，保留本地分组模型映射；池请求继续执行候选平台校验、续链归属检查、紧凑/计数端点收窄及按实际平台的配额预检和计费。保留账号质量探测的 API Key、分组和账号固定、探针不写生产粘连，以及质量降级优先级。既有 OpenAI/Anthropic 兼容账号配置的 Ollama Cloud 用量链保留；新平台使用新门禁、定价和监控适配。
- **协议、Skills 与错误**：保留全局、分组、指定模型 Skills 的组合、去重和预算。渠道监控仅跳过 Skills，不跳过鉴权、白名单、计费或错误映射。Responses 按原始客户端 `instructions` 回显，保留 HTTP 失败换号与 WS 续轮/重放的快照；继续使用上游复用扫描结果的快速路径。保留本地错误映射和 WS 订阅限额结构，以及上游 `Retry-After`、SSE 终态和 `previous_response_id` 处理、Gemini Responses/搜索、Codex zstd 和显式主机白名单 gzip。
- **管理端与用户端**：保留兑换码限额/提示、返利提现、订阅单位、思考等级计费、会话管理和个人更新源。保留本地 proxy 密码更新兼容与脱敏。React 门户补齐 Ollama Cloud 渠道/探针标识及该平台的 Codex 配置；手动下载使用 `/v1/models?format=codex`，在线客户端仍协商自己的版本。Vue 保留 `vue-i18n` / Intlify `11.4.27`、DOMPurify `3.5.0`，冻结锁文件安装通过。

## 验证

| 范围 | 结果 |
| --- | --- |
| 后端单测与接口 | `go test -tags unit -json ./...`：60 个包通过、52 个包无测试文件；14,249 条顶层用例通过、43 条按原条件跳过。覆盖鉴权与 API 契约、准入/映射、Skills 与探针绕过、错误、SSE/WS、Composite、Ollama Cloud、Gemini、频控与计费、兑换/提现、会话及配置。`sysutil` 的一条 cgroup 夹具在创建符号链接时缺 Windows 权限，`v0.2.67` 独立对照同样失败；未修改断言，不把全量标为全绿。 |
| 双前端 | Vue Vitest **401 文件 / 3,379 条**；最终 React 门户 **75 条**、双入口装配 **5 条**，全部通过。生产构建执行 `vue-tsc`、门户两套 `tsc`、两套 Vite 及入口装配；仍有大 chunk 告警。 |
| 后端生产构建 | Go 1.27.4，Windows/amd64、Linux/amd64 的 `-tags embed` 构建通过；Windows `-version` 确认为 `0.2.68`。验证完成后恢复此前的前端生成目录，验证制品不进入 Git。 |
| PostgreSQL 18.1 | 独立真实实例完成空库初始化、`v0.2.67` 升级和重复执行。迁移 **325 → 326**，既有 325 项 checksum 都未变化，旧 OpenAI 监控数据保留；监控/模板接受 `ollama_cloud`，继续拒绝 `typesafe`。另有 109 条定向仓储集成通过，涵盖用量、计费/配额、在途预留、探针、代理、兑换与邀请返利；缓存依赖为 miniredis，不是真实 Redis。 |

## 性能对照

Windows amd64 / Core i7-14700KF / Go 1.27.4；同机比较 `d57b7e53` 和合并结果，`GOMAXPROCS=2`，`-tags unit -p 2 -run '^$' -cpu 2 -benchmem -count 5 -benchtime 160ms`。在 service、handler、apicompat 共对照 51 个子项。表中是五次样本中位数；时间用适合阅读的单位，内存为累计 `B/op`，不是峰值 RSS。

| 路径 | 时间（合并前 → 后） | B/op（前 → 后） | allocs/op（前 → 后） |
| --- | ---: | ---: | ---: |
| OpenAI 约 1 KiB 内容会话哈希（成对复测） | 5.72 → 3.15 µs（−44.9%） | 9,276 → 1,200 | 39 → 22 |
| OpenAI 4 MiB 内容会话哈希（成对复测） | 10.36 → 5.68 ms（−45.2%） | 28,381,380 → 1,200 | 58 → 22 |
| Responses 32 MiB 元数据（成对复测） | 5.15 → 5.10 ms（−1.1%） | 56 → 56 | 3 → 3 |
| Responses 32 MiB 原始 JSON patch | 16.06 → 16.58 ms（+3.2%） | 33,571,812 → 33,571,028 | 108 → 98 |
| Responses 16 MiB 图片计费字段（成对复测） | 8.14 → 8.25 ms（+1.3%） | 104 → 104 | 2 → 2 |
| Gemini 4 MiB 请求解析（成对复测） | 2.904 → 2.903 ms | 432 → 432 | 4 → 4 |
| Claude 32 MiB 请求解析 | 23.58 → 23.78 ms（+0.8%） | 13,982 → 13,982 | 174 → 174 |
| Responses 大 tools 生图路由（扫描一次） | 3.87 → 3.32 ms（−14.3%） | 0 → 0 | 0 → 0 |
| WS 转发 / 池获取 | 83.14 → 84.10 µs / 621.3 → 612.1 ns | 33,222 → 33,226 / 280 → 280 | 847 → 847 / 4 → 4 |
| 调度快照批查询复用（万账号夹具） | 1.110 → 1.119 µs（+0.8%） | 976 → 976 | 23 → 23 |
| OpenAI 调度 TopK（256 选 5） | 1.455 → 1.479 µs（+1.6%） | 1,120 → 1,120 | 11 → 11 |
| 已缓存的 Skills 注入 | 1.000 → 0.998 µs（−0.2%） | 1,360 → 1,360 | 13 → 13 |
| Anthropic 转 Responses SSE，512 KiB text（成对复测） | 844.59 → 844.95 µs | 4,373,856 → 4,504,928 | 8,221 → 8,221 |
| Anthropic 转 Responses SSE，512 KiB thinking（成对复测） | 803.76 → 862.60 µs（+7.3%） | 4,373,856 → 4,504,930 | 8,221 → 8,221 |

- 首轮 32 MiB 元数据耗时 +6.5%，首轮部分大 JSON 项微量分配波动；隔离进程成对复测后未复现该项变慢，元数据和图片计费字段仍无随请求大小增长的分配。会话哈希首轮复用的测试请求上下文会累计历史值；复测隔离每次请求的初始上下文，基线与候选使用同一夹具、时长与统计口径。大内容哈希两轮均减少整段拷贝。
- SSE 新增引用注解字段，扩展了事件结构；text/thinking/arguments 的累计分配约增加 3%，分配次数不变。thinking 512 KiB 首轮 +3.7%、成对复测 +7.3%；签名 32 KiB 两轮分别 +2.5% 和 +10.3%，内存不变。保留这些结果，不以整体均值抵消，也不改阈值。这里测的是本地协议转换，未测真实首字/尾延迟。
- Composite 多平台池按候选平台读取快照或对应仓储并去重；选定实际平台后检查该平台的配额缓存，冷缓存可回源 SQL，不重复执行 RPM 计数。WS 并发槽排队、限时重试和可用性诊断的短期有界缓存按上游实现保留。微基准没有量化真实数据库、Redis 或多上游并发下的往返和排队开销。

## 验证边界

- 本机 Docker daemon 不可用，未进行真实 Redis、本地镜像构建、浏览器端到端或线上流量/负载验证；没有连接生产数据库或上游账号。迁移的生产锁等待时间没有实测。建议升级前做备份，并在部署后观察跨平台池、配额/计费与长流请求。
- 未改动的发布工具在本机补测时，POSIX 可执行权限断言与依赖 `bash` 的脚本夹具未通过：Windows 文件模式不呈现 `0755`，且 PATH 选中了未安装发行版的 WSL。实际发布工作流使用 Ubuntu；本机未把这组补测标为通过（`release-helper-tests.log`）。
- 本地原始日志与夹具在 `.dev/upstream-v0.2.28/`，包括 `backend-unit-r2.jsonl`、`baseline-windows-fixtures.log`、`pg-migration.log`、`pg-repository.log`、`frontend-production.log`、`bench-before.txt`、`bench-after.txt` 及 `bench-isolated-*.txt`，均不提交。

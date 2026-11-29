# 2026-11-29 上游合并与 v0.2.39 验证记录

## 合并范围

- 本地分支：`codex/upstream-release-0.2.35`；合并前工作区干净。
- 本地及 `origin/main` 基线：`18b25db6eda44fb0dd18c51902a3b74c684b4961`（v0.2.38）。
- 上游：`Wei-Shaw/sub2api`，从 `4233cc3d8018bf2f399c4c366d94067c42eb697e` 更新到 `f53641e53c8da5efd959595c1eac696bdc0a3a57`，共 27 个提交、42 个变更文件。
- 按业务语义合并；唯一文本冲突为版本号，沿用本地版本序列 `0.2.39`。没有覆盖上游或本地整份文件。
- 本次没有新增数据库迁移、Ent schema、Go/前端依赖或锁文件变更。

## 业务兼容性核对

| 范围 | 核对内容 |
| --- | --- |
| Skills 与渠道监控 | 全局、分组、指定模型配置、四种协议注入与去重保留；probe 在读设置前跳过注入；30 秒缓存、singleflight 和保存后失效保持原样。 |
| 分组与账号管理 | 上游提示框定位变更与本地 Skills、订阅单位、模型白名单/映射共同保留；创建、编辑、批量编辑的 combined JSON 保存路径保留。 |
| 错误处理与兑换码 | 自定义错误模板/映射、原始错误保留模式、兑换限制与具体错误消息保留。 |
| 邀请返利 | 提现门槛、用户申请/记录、管理员处理、幂等操作与金额校验保留。 |
| 鉴权与模型准入 | 鉴权、模型允许列表、协议路由与会话管理保留；上游第三方首登邮箱验证码入口修复保留。 |
| 协议转换与流式响应 | 保留 Responses 对象参数、工具调用后 commentary 合并、无 index 并行调用拆分、length 截断的 response.incomplete、AI Studio 签名补全。 |
| 用量与计费 | 保留本地思考等级计费与订阅显示单位；上游 message_start 输出 token 计入及后续累计覆盖、Antigravity 配额小数精度保留。 |
| 配额与重试 | QUOTA_EXHAUSTED 立即冷却并切换账号；积分仍先尝试一次；裸 429 每请求最多冷却一个账号的限制保留。 |
| 个人更新源 | 仍为 codkeep/sub2api；接受上游回退为校验和可选的更新兼容逻辑，有 checksums.txt 时仍校验且失败中止。 |

## 本次性能修复

上游 `ensureGeminiChatThoughtSignatures` 对每个缺失签名的工具调用执行一次完整请求体 `sjson.SetBytes`。历史越长、工具调用越多，复制量越大。约 1 MiB、32 次工具调用的初测每请求分配 53,711,776 字节。

保留 AI Studio 的补全条件、已有签名及其他 provider 行为，将单个工具调用的修改汇总，再一次拼接输出。回归覆盖多个消息/调用、已有 Google 和其他元数据、空签名、大工具结果、输入不变及重复执行幂等。

这条新路径没有增加数据库、Redis 或外部网络请求；其他 provider 在 URL 判断后返回原请求。Antigravity 新分支复用原有冷却/粘性清理逻辑，减少配额耗尽后的无效重试；没有新增正常请求的并发队列或缓存策略。

## 已完成验证

- 前端 `pnpm run build` 通过，包含 i18n 完整性、`vue-tsc -b` 与 Vite 生产构建；保留已有 chunk 大小提示，没有调整阈值。
- 前端全量 Vitest：398 个文件中 389 个通过、9 个失败；3,248 项通过、48 项失败。对合并前 v0.2.38 源码单独复测这 9 个文件，48 项失败的名称完全相同，没有新增失败。没有修改这些无关测试或业务代码。
- 前端通过范围包括分组新增/编辑、模型白名单、思考等级、订阅单位相关用例、返利提现、兑换码、渠道配置，以及上游改动的配额精度、OAuth 表单和提示框定位。`UsageTable` 中 5 项失败也在基线存在。
- 后端 `go build -tags embed ./cmd/server` 通过，构建产物 `-version` 输出 `0.2.39`。
- 后端全包单测首次运行时其他包通过，`internal/service` 在累计 180 秒处超时。随后单独完整运行服务包，600 秒仅作为整套测试的执行上限，约 287 秒完成；22,413 项通过（含子用例）、3 项失败、10 项跳过，没有再次超时。对合并前源码同样完整运行，失败集合完全一致。测试执行上限与性能基准参数分开记录。
- 后端既有失败：`TestAdminService_CreateGroup_PricingUnit`（非订阅分组归一化为 USD 与旧断言 points 不一致）、`TestCommandCodeGatewayPassesThroughCatalogProtocols`（全量执行中的目录回退断言）、`TestOllamaProbeCallback_StaleLongDoesNotOverrideNewShort`（短冷却时间的 CAS 断言）。前后两次全量均复现这三项；Ollama 用例还在前后各自独立重复 20 次时各失败 19 次。相关运行时代码和旧测试均未修改，没有将它们计为通过。
- 新增 AI Studio 大历史与签名保留定向回归通过。

## 验证边界

- Docker Desktop Linux daemon 的管道不存在，本次未运行需要真实 PostgreSQL/Redis 的集成验证；不能把 mock、内存 Redis 或单元测试作为真实数据库验证。
- 未连接用户部署服务器，没有测量线上真实渠道延迟、数据库负载、并发压测或浏览器实机交互。
- 本地基准只能用于相同环境下的代码路径对比，不能表述为线上业务与性能完全没有影响。

## 性能对比

环境为 Windows amd64、Intel i7-14700KF、Go 1.27.4，测试进程固定逻辑 CPU 0，GOMEMLIMIT=2GiB；前后均使用 -cpu=1 -count=5 -benchtime=300ms，以下为算术平均数。基线取 v0.2.38 源码；AI Studio 专项在隔离基线中加入本次上游原始 helper 与相同基准，以便与优化实现比较，其余旧代码不变。

初次未固定 CPU 的探索样本中，未改代码也出现较大耗时变化，未用于性能结论。下面完整保留第一轮固定 CPU 的全部结果，包括不利变化；Skills 与 Anthropic 扫描的差异另列前后顺序为 ABBA 的同参数复测，不直接将首轮差异判为通过。

| 基准 | 前 µs/op | 后 µs/op | 耗时变化 | 前→后 B/op | 前→后 allocs/op |
| --- | ---: | ---: | ---: | ---: | ---: |
| ApplyGroupDefaultSkillsCached | 2.425 | 2.912 | +20.11% | 1536.0→1536.0 | 23.0→23.0 |
| EnsureGeminiChatThoughtSignatures/turns_1/aistudio_false | 0.183 | 0.198 | +7.83% | 144.0→144.0 | 1.0→1.0 |
| EnsureGeminiChatThoughtSignatures/turns_1/aistudio_true | 41.832 | 35.416 | -15.34% | 84016.0→83152.0 | 15.0→11.0 |
| EnsureGeminiChatThoughtSignatures/turns_32/aistudio_false | 0.182 | 0.196 | +7.47% | 144.0→144.0 | 1.0→1.0 |
| EnsureGeminiChatThoughtSignatures/turns_32/aistudio_true | 21004.967 | 1091.617 | -94.80% | 53711776.0→2149680.0 | 299.0→233.0 |
| GatewayService_ParseSSEUsage_MessageDelta | 3.237 | 3.396 | +4.93% | 1664.0→1664.0 | 34.0→34.0 |
| GatewayService_ParseSSEUsage_MessageStart | 3.701 | 3.744 | +1.17% | 2056.0→2056.0 | 39.0→39.0 |
| GatewayService_ParseSSEUsagePassthrough_MessageDelta | 1.430 | 1.371 | -4.13% | 16.0→16.0 | 2.0→2.0 |
| GatewayService_ParseSSEUsagePassthrough_MessageStart | 1.424 | 1.544 | +8.38% | 16.0→16.0 | 2.0→2.0 |
| OpenAIPassthroughImageIntentReuse_LargeBody/Once | 18672.333 | 18215.075 | -2.45% | 0.0→0.0 | 0.0→0.0 |
| OpenAIPassthroughImageIntentReuse_LargeBody/Twice | 36347.980 | 36990.111 | +1.77% | 0.0→0.0 | 0.0→0.0 |
| OpenAIStoreFalseMetadataRewrite | 108249.647 | 113377.420 | +4.74% | 72364005.6→72364037.2 | 49.0→49.4 |
| ParseGatewayRequestScan/anthropic_1MiB/legacy | 1578.464 | 1589.010 | +0.67% | 232.0→232.0 | 3.0→3.0 |
| ParseGatewayRequestScan/anthropic_1MiB/scan | 774.792 | 834.206 | +7.67% | 232.0→232.0 | 3.0→3.0 |
| ParseGatewayRequestScan/anthropic_1MiB/scan_validated | 228.774 | 256.097 | +11.94% | 232.0→232.0 | 3.0→3.0 |
| ParseGatewayRequestScan/responses_128KiB/legacy | 239.484 | 244.486 | +2.09% | 216.0→216.0 | 3.0→3.0 |
| ParseGatewayRequestScan/responses_128KiB/scan | 102.470 | 103.750 | +1.25% | 216.0→216.0 | 3.0→3.0 |
| ParseGatewayRequestScan/responses_128KiB/scan_validated | 32.841 | 32.259 | -1.77% | 216.0→216.0 | 3.0→3.0 |
| ParseGatewayRequestScan/responses_1MiB/legacy | 1914.424 | 1934.590 | +1.05% | 216.0→216.0 | 3.0→3.0 |
| ParseGatewayRequestScan/responses_1MiB/scan | 822.587 | 803.996 | -2.26% | 216.0→216.0 | 3.0→3.0 |
| ParseGatewayRequestScan/responses_1MiB/scan_validated | 248.668 | 256.703 | +3.23% | 216.0→216.0 | 3.0→3.0 |
| WSIngressPayloadParseOptimized | 3.455 | 3.454 | -0.02% | 1576.0→1576.0 | 38.0→38.0 |

### 同参数 ABBA 复核

对有疑问的路径按基线、合并后、合并后、基线顺序串行采样，每轮仍为同一 CPU、300ms、5 次；每侧合并 10 个样本求算术平均。没有修改统计口径、数据、参数或阈值。

| 场景 | 前 µs/op | 后 µs/op | 变化 | 前→后 B/op | 前→后 allocs/op |
| --- | ---: | ---: | ---: | ---: | ---: |
| ApplyGroupDefaultSkillsCached | 2.380 | 2.413 | +1.39% | 1536→1536 | 23→23 |
| GatewayService_ParseSSEUsagePassthrough_MessageStart | 1.380 | 1.485 | +7.62% | 16→16 | 2→2 |
| ParseGatewayRequestScan/anthropic_1MiB/scan | 745.168 | 761.929 | +2.25% | 232→232 | 3→3 |
| ParseGatewayRequestScan/anthropic_1MiB/scan_validated | 219.187 | 221.809 | +1.20% | 232→232 | 3→3 |

Skills 首轮 +20.11% 与 Anthropic validated 扫描 +11.94% 的差异未在顺序平衡复测中重现，分别为 +1.39% 与 +1.20%，分配完全一致；相关源码与基线相同。SSE message_start 的额外 output_tokens 查询则有可重复的约 0.105 µs（+7.62%）成本，不新增分配；它仅发生在首帧，用来保留流提前中断时已上报的输出 token，不能将这部分宣称为零开销。message_delta 没有新增该查询。

AI Studio 32 次工具调用在第一轮固定 CPU 中从 21.005 ms、53,711,776 B/op、299 allocs/op 降为 1.092 ms、2,149,680 B/op、233 allocs/op，耗时约下降 94.8%、分配字节约下降 96.0%。非 AI Studio 新增的 URL 判断约 0.2 µs、144 B/op，不解析或改写请求体。其他已测旧路径没有发现可重复的明显回退；这不替代线上负载验证。

## 发布

版本文件为 0.2.39，按既有 Release 工作流生成五个平台归档、checksums.txt 和 GHCR linux/amd64、linux/arm64 镜像。本记录先保存发布前验证；远端完成状态、产物校验与镜像标签以本次任务的最终发布核验为准。

# 用户 API Key → OpenAI：验收、放量与回退

适用基线：Sub2API v0.2.69。这里的用户 Key 由 Sub2API 签发；上游可能是 OpenAI API Key、Codex OAuth 或配置好的兼容账号。HTTP/SSE 与 Responses WS 独立验收。本文是验收手册，不是放行记录；执行真实流量、部署或改变生产配置需要单独授权。

## 1. 环境与对照

- 固定对照组和候选组的构建号、模型/路由映射、账号类别、价表、PG/Redis 拓扑、客户端重试策略及负载分布。改一个开关就配一组同流量对照，不把落到不同行为或失败更快的请求算成生成提速。使用合成正文与专用低额度测试 Key；凭证从获批的密钥注入渠道提供，不进代码、聊天、报告或日志。
- 先在真实隔离 PostgreSQL/Redis 上通过定向回归、并发、故障与迁移。模拟上游只证明网关、协议夹具及账务行为。授权后用实际 OpenAI 和拟部署的代理拓扑复验 HTTP/1.1、HTTP/2、SSE、所用 WS 模式；记录连接复用、断流、空闲超时、头部保留、客户端首输出及终止。按实际上游账号类型和传输路径分层，不将普通上游 API Key、Codex OAuth、SetupToken 或插件接管的样本混算。
- 先跑专用测试租户，再以经批准的最小灰度比例放量。覆盖稳态、峰值、一个可预期的结算/故障恢复窗口；每档记录同窗成功率、P50/P95/P99、请求数与资源占用。样本不足以比较某分层或 P99 时留在当前档，不能拿全局均值代替。阶段指标取同窗口计数/桶增量；进程重启或负载分布改变时重新分窗。

## 2. 不可放宽的业务门槛

| 范围 | 必须验证 | 停止条件 |
|---|---|---|
| OA-01/02：入口与收尾 | 鉴权先于白名单，白名单先于复合路由改写；验证撤 Key、分组变更、模型映射、Skills、渠道监控探针、错误映射及计价；原生 Chat 的角色帧/心跳不计首输出，完整 `[DONE]` 后结束，不吞 usage。对照组内重发和路由换号不能多计请求。 | 权限行为变化、跨组准入、终止后槽位持续占用、usage 丢失或重复。 |
| OA-03：续链 | 旧→新、新→旧及新→新都能即时续链；同组同用户换 Key、跨用户/组拒绝、状态缺失、暂不可查以及原账号不可用分别核对。慢 Redis 校验共享状态 I/O 上限；经真实代理确认发布失败的重试提示不会被剥掉或改写。 | 越权续链、错误路由、不确定状态放行、网关在已生成后重发。旧写端不是原子发布；旧实例退出前不宣称全网享有新保障。`x-should-retry: false` 不等于客户端/代理都遵守，更不提供生成幂等。 |
| OA-04：字段契约 | 原生 Chat 与混合组合池分别核对 `n=2`、`stop`、含两字段的请求，覆盖 JSON/SSE、模型映射和原生候选暂不可用；验证完整 choices、实际传给上游的字段、区分字段错误/容量错误/上游 `429`。预留是一份输入加 N 份输出，按次价不乘 N；最终按聚合 usage 结算一笔。 | 字段被静默丢弃、少返回 choice、错返回模型不支持、余额预留不足或重复账单。 |
| OA-05/06：计费、预留和恢复 | 对账业务事件、上游 usage、账本、余额/订阅、Key 配额、账号/平台配额、Redis 预留与用量。让队列满、客户断线、Redis 回复丢失、PG 写失败、回收 worker 重启。监视接收前失败和已接收滞留两个阶段；埋点检查缓存更新而不输出正文或凭证。 | 结算差额、漏扣、重扣、用户槽/账号槽泄漏、过期后仍有非预期预留；出现未确认收件、积压无法回落或恢复滞后越过预案。Redis Cluster/故障转移拓扑未由单端点试验证明。 |
| OA-07：大正文 | 与真实请求大小/嵌套结构匹配；验证转义/重复字段、正文大小限制、Skills 和计费仍正确。只对无消费者时省略解析/策略摘要；有消费者的结果与基线相同。 | 本应触发的规则或计费字段被跳过，或大正文在同吞吐下导致 P95/P99、GC/RSS 越过既有预算。 |
| OA-08：HTTP 压缩 | 仅对拟启用的核心 Codex HTTP 转发账号做压缩关/开：OAuth 和同协议的 SetupToken 分开；固定账号、代理与载荷，按尺寸和压缩比统计实际出站 `Content-Encoding`、egress、CPU、RSS、P95/P99、拒绝率与重试。加入难压对照、代理不接受编码的验证。插件接管的 OAuth 请求不进入核心编码器，须独立验插件路径；账号连通性测试不替代网关真实转发取样。 | 拒绝或重试率上升、CPU/GC/RSS 或延迟越线、被编码的请求未在实际链路接受，或者同流量无端到端净收益；保持关闭，不通过重发生成兜底。 |
| OA-09：组合池与 WS | 分用户排队、账号排队、握手、首输出、完成、失败。检查队列计数、备号命中、重试次数、正常成功率和槽位归还。测试短窗口内的慢主号/备号和超过窗口的正常长生成；HTTP 池级 503 不应冒充普通排队 429。WS 发过下游内容后不得换号重放，连接内后续 turn 有独立准备窗口。 | 正常成功率下降、有效生成被提前截断、容量退避行为异常、会话亲和丢失、已输出后再次生成，或本地预算超时把健康账号降级。 |

延迟与容量门槛在拉流前以现有 SLO 确定：同时比较成功样本的首有效输出、终止到释放，以及全流量失败/拒绝率、每协议结算滞后、PG 池等待/事务重试/WAL、Redis 命令与 Lua 尾延迟、CPU/GC/RSS。没有批准的基线、容差或容量余量就不放量；不会为了通过而放宽 SLO。网关只读面板 `GET /api/v1/admin/ops/dashboard/openai-http-stages` 提供本进程分桶统计，非客户端 TTFT，WS 和代理各自另测。

**本地压力信号，不是线上基线。** 最终 Docker 回环、PG 同步提交开启，交错各 32 个相同 SSE 请求：OA-05 `off→enabled` 的 handler 返回 P95 `18.67→32.97 ms`，网关首/末写入 P95 `13.90→15.95 ms`。必须单独验证 PG 写入负载、handler 尾部和恢复能力。WS/HTTP 预算把部分本可完成的慢请求改为 `1013`/`503`，不得只按全请求延迟评估。余额预留保留原有 fail-open 降级；若账务要求 Redis 不可用时也绝不超限，需先定独立准入政策并在真实拓扑验证，不按当前本地通过直接放量。

早期同一 WSL 环境的 OA-05 三轮补充对照（各 32 对）也看到 handler 返回尾延迟增加，集中在持久收件、扣账事务和清理；不与 Docker 绝对耗时横比。实际压测须分开量这些阶段、PG 连接池等待、WAL 同步和结算积压。不因 SSE 已写出而放行，也不改 `fsync` 或 `synchronous_commit` 来换通过。

## 3. 开关、依赖与回退顺序

1. **先部署兼容代码，保持可选功能关闭。** `billing.openai_settlement_mode: off`；`gateway.scheduling.composite_account_retry_budget: 0s`；不新增 `extra.codex_request_compression: true`。先对 OA-01～04、OA-06/07 跑常态与故障基线。WS 原有重连上限与新增组合池准备窗口分开检查。不要把此表视为已读取的线上配置。
2. **独立启用 OA-05 前，先应用并核对 migration `267_openai_durable_settlement.sql`。** 确认所有会写同一平台配额账本的旧 Redis→PG 快照 flusher 停止接新任务，排空已排队的刷新并对拍额度/窗口后，再启动 `enabled`；运行态须 `database.user_platform_quota_flusher_enabled: false`，配置校验不能跨实例替你阻断旧进程。不要把启用后的同一账务范围与仍在写旧快照的节点混跑。先摸清 outbox 的 PG 写入、索引、恢复、告警和容量，再扩大。
3. **OA-05 守住收件边界。** 成功写入 PG 收件表之后可恢复；它不是上游请求的幂等键。收到上游结果到落库之间的进程中止、确定未写入、上游 usage 缺失，不保证自动补账；要告警、查实并人工对账，不能为了补一笔而重发生成。流完成时客户端可能已经收到终止帧。恢复 worker 用持久化事件键对账、清理缓存，财务写成功后缓存失败只重试缓存失效/释放预留及删除收件，不重新扣费。未采用批量延后删除；隔离同步提交对照虽减少 DELETE 调用，却没有稳定改善并发 P95，且延长了收件收敛时间。
4. **OA-05 回退：先停止新收件，保持 `drain`。** 同一账务范围的所有实例退出 `enabled` 后，保留支持 migration 267 和事件版本的 `drain` worker，不开旧 flusher；等待收件表为零、未确认收件无悬案、现金/额度/usage 账差为零、Redis 遗留持有按预期收敛。只有这些成立才改 `off`、回退旧二进制或考虑恢复旧流水策略；不要删收件表或手动清空待处理事件。若无法回收，需要保留证据并修理恢复链，不扩大流量。
5. **OA-08、OA-09 分开灰度。** 压缩仅接受布尔开关，默认关闭；POST 目标 Codex Responses、32 KiB–4 MiB、两个并发编码位、至少节约 12.5% 才发送压缩体，不等待编码槽。样本明显难压时即使未发送压缩也有 CPU 与分配成本。压缩不达标直接关闭账号开关。OA-09 以成功率和资源占用为先，504/503/1013 应分类，回退额外预算到 `0s`；保留其他正常等待/重试上限，不靠无限等待通过。

### 收件积压的只读检查（授权环境才执行）

```sql
SELECT count(*) AS outstanding,
       count(*) FILTER (WHERE applied_at IS NULL) AS unapplied,
       count(*) FILTER (WHERE applied_at IS NOT NULL) AS applied_pending_reconcile_or_cleanup,
       count(*) FILTER (WHERE next_attempt_at <= now()) AS due_now,
       max(now() - received_at) AS oldest_age
FROM openai_settlement_outbox;
```

`applied_at IS NOT NULL` 是已扣账但仍有收件，可能在 Redis 对账、租约等待或收件删除阶段，不能全算成缓存失效错误。按 `received_at` 与成功结算时间观测流入/流出和延迟，监控 `openai_settlement_recovery_failed`、`receipt stored, recovery pending`、`durable receipt not confirmed` 和对账差值。每档先约定积压上限及峰后收敛时限；积压持续增长、故障解除后未在时限内回落，或实际账差不为零，停止放量。回退时必须清零收件且没有未确认收件悬案。表为零**不**能证明未成功入表的事件不存在；还必须核对错误日志、上游 usage 及账本。不要读取或归档完整的 outbox payload 作为常规验收证据。

### 本地复验（非放行）

用本机专用 Docker 测试容器，不指向已有共享、生产或真实 OpenAI 实例。复验使用 `backend/go.mod` 指定的 Go 版本，并记录实际工具链、镜像 ID、PostgreSQL/Redis 服务版本和 SDK 版本。此前通过的容器为 PostgreSQL 18.1 / Redis 8.4.8；tag 可能随时间漂移，延迟比较只在同一镜像和环境内进行。

1. **构建混跑节点。** 在新建的临时目录用 `git archive --format=tar -o <临时目录>/baseline.tar a2482cccd backend` 归档并解包旧版 `backend`，不切换当前工作区。把当前 `backend/internal/repository/testdata/openai_mixed_node/main.go` 复制到旧版树中的同一相对位置（创建缺失目录）。分别在两棵树的 `backend` 下运行 `go build -o <该节点的绝对输出路径> ./internal/repository/testdata/openai_mixed_node`。记录旧/新二进制哈希，分别填入 `OA03_BASELINE_NODE`、`OA03_PATCHED_NODE`；不能用同一个构建替代两版。
2. **准备 SDK 和隔离参数。** `OA03_OPENAI_SDK_PYTHON` 设为装有 OpenAI Python SDK 的解释器绝对路径（已验证版本 `3.46.0`）。夹具只访问回环，使用自建 Key，不需要真实 API 凭证。以下 PowerShell 命令在补丁工作区的 `backend` 下、已设完三条路径的新终端中运行：

   ```powershell
   $env:CI = 'true'
   $env:SUB2API_TEST_DOCKER_LOOPBACK = '1'
   $env:SUB2API_TEST_POSTGRES_DURABLE = '1'
   $env:OA03_REQUIRE_MIXED_NODE = '1'
   $run = '^Test(ConcurrencyCacheSuite|MigrationsRunner_(ConcurrentInstancesSerializeOnSessionLock|IsIdempotent_AndSchemaIsUpToDate|AuthIdentityAndPaymentSchemaStayAligned)|InflightCachedBalance(WithRedis|ServicePostgresMissAndDecisionParity|ServiceLostRedisReply)|UsageLogRepositoryCacheWriteTTLRoundTrip|ChannelCacheWriteTTLPricesRoundTrip|OpenAI(Durable.*|GenericCrossProtocolChatFieldsAndSettlement|HTTPContinuation(WithPostgresAndRedis|MixedProcesses)|ContinuationRedisSocketDeadline|WSComposite.*|CompositeHTTPWaitBudgetSameTrafficAB|GatewaySettlementWithPostgresAndRedis))$'
   go test -tags integration ./internal/repository -run $run -count=1 -v
   ```

3. **核对实际执行，而非只看退出码。** 应看到 `fsync=on`、`synchronous_commit=on`、`baseline_to_patched`、`patched_to_baseline`、`python_sdk_default_retries` 通过。终版记录 28 个顶层组通过；崩溃子入口按设计跳过，父测试必须实际终止子进程并覆盖持久收件后、扣账提交后、释放预留后但同步 DELETE 前三处，按自然租约恢复且不重扣、不重发。`TestGetAccountsLoadBatch` 是已有的子用例跳过；若 SDK、混跑、耐久或整套容器夹具跳过，不算矩阵通过。DELETE 已提交但丢回包也应独立通过。

只复验 OA-05 时可把 `-run $run` 换为 `-run '^TestOpenAIDurable'`，无须构建混跑节点或准备 SDK。隔离环境变量不改变部署配置；这些验证不覆盖真实代理链、数据库宿主机掉电或 Redis 故障转移。

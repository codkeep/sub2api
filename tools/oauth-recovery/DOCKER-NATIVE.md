# Docker 内的原生无头 OAuth 验证

> 当前实现与验证入口。**必须以本次容器运行的验证报告为准，不能拿旧 Windows 浏览器记录宣称 Docker 成功。** 本工具不承诺所有 Cloudflare 策略都可自动完成；需要人工处理或被拒绝时应报告失败，不伪造通行结果。

## 范围

- Node、Linux Chromium、浏览器网络、回调服务与 curl token 交换均在同一个 Linux 容器内。
- 不调用宿主 Windows Chrome、不挂载 Docker socket、不使用宿主 HTTP 恢复桥。
- Chromium 原生网络处理服务器 Cookie、分区和页面脚本，不使用响应重写、stealth 插件或 navigator 伪装。
- 遇到唯一可见的验证复选框时，最多执行一次正常 CDP 鼠标交互；没有服务端通行结果不得报告挑战通过。
- OAuth 使用每次新建的 state/PKCE；精确校验 `http://localhost:1455/auth/callback`，token 交换沿用该 verifier。
- `httpContinuation: true` 是显式连续模式：**只有本轮真实根文档挑战、一次正常交互和精确关联的服务器新 clearance 都成立后**，才把同一授权 URL/state/PKCE 与受限同值 Cookie 交给容器内标准 Linux curl。GET 不合成 `Sec-Fetch-*`；账号/MFA API 沿用现有协议。这不等于浏览器原文档导航已放行，也不证明 clearance 的因果必要性。
- 代理认证通过**同一容器内 CONNECT-only 中继**预先交给明确配置的上游；中继不解密或重写 TLS，不属于宿主 HTTP 桥。证据要核对实际认证供应次数与 CONNECT `200`，不能只看配置存在。
- token 客户端明确使用 `sub2api-container-oauth/1.0` UA；不声称与浏览器 TLS／出口身份完全相同。

## 文件

- `container-run.cjs`：容器内单次入口，stdin 接受有界 JSON。
- `lib/native-cdp.cjs`：原生浏览器网络、代理认证、脱敏证据和进程清理。
- `lib/native-oauth.cjs`：state/PKCE、回调校验、TOTP 和导出纯函数。
- `docker/Dockerfile`：独立浏览器运行环境；镜像选择及实际版本由构建记录确认。
- `test/native-oauth.test.cjs`：只含假数据/RFC 向量的单元测试。

本页说明纯 Docker 单次工作进程。此前的宿主协调实验不随版本发布；本入口不调用 Windows Chrome 或宿主恢复组件。

**单容器限制：** 一次只处理一个账号，回调端口固定为容器内部 `1455`，输出名称固定。不要在同一容器/输出目录并发启动多个任务。新增多账号队列、持久记录、重试与中文进度台请使用 [BATCH.md](./BATCH.md)，它为每次尝试创建独立容器；真实多账号CF外网并发尚未实测。

## 构建与执行

```sh
docker build -t sub2api-oauth-headless:dev-v1 tools/oauth-recovery/docker
node --test tools/oauth-recovery/test/native-oauth.test.cjs
```

挂载本目录到容器 `/app`（只读），单独挂载全新输出目录到 `/output`，不发布 CDP 或 callback 端口。使用非 root UID 1000、只读根文件系统、受限 `/tmp`、内存/PID 上限。示例：

```sh
docker run --rm -i --read-only --user 1000:1000 \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory 2g --cpus 2 --pids-limit 256 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=768m,uid=1000,gid=1000,mode=700 \
  --mount type=bind,source=ABSOLUTE_TOOLS_DIRECTORY,target=/app,readonly \
  --mount type=bind,source=ABSOLUTE_NEW_OUTPUT_DIRECTORY,target=/output \
  -e OAUTH_CONTAINER_RUNTIME=1 -e HOME=/tmp \
  sub2api-oauth-headless:dev-v1 node /app/container-run.cjs < PRIVATE_INPUT.json
```

`ABSOLUTE_*` 必须替换为经过核对的目录。输出目录需要 UID 1000 写入权限。

stdin 的 JSON 形状（仅展示占位符，不要把真实秘密提交到仓库）：

```json
{
  "mode": "challenge",
  "proxyURL": "http://PROXY_USER:PROXY_PASSWORD@PROXY_HOST:PROXY_PORT",
  "chromePath": "/usr/bin/chromium",
  "outputDirectory": "/output",
  "timeoutMS": 100000,
  "httpContinuation": true,
  "transport": "native",
  "noSandbox": false
}
```

- `challenge` 模式不需要账号登录密码/TOTP，只验证挑战及正常登录页。
- `login` 模式还需要瞬时 `email`、`password`、`totpSecret`，最长 300 秒。只通过 stdin 传递；自行建立的输入文件应仅本人可读、用后删除。不要用命令参数或公开日志承载秘密。
- `noSandbox` 默认 `false`。若当前 Docker 的用户命名空间策略使浏览器自身 sandbox 无法启动，需先有明确失败证据，再显式选择容器隔离下的 `true`；不得把该配置称为浏览器 sandbox 正常，也不应为本工具修改宿主 daemon 安全策略。
- 输入中的代理认证只交给明确配置的上游 HTTP 代理（CONNECT 预认证）；中继拒绝非允许目标和普通 HTTP 转发。网页服务器鉴权不会收到代理密码。
- `transport` 默认 `native`；`http1` 仅用于有记录的协议协商对照，不保证帮助通过挑战。
- `login` 模式不保存常规截图；失败时在关闭浏览器前尝试实际视口，输入/表单/iframe/shadow组件及已知秘密文字区域经过离线像素遮盖后才保存。不能安全取得时明确记录中文不可用原因。`challenge` 成功模式仅在不含登录秘密时保留最终截图。
- 本工具只有标准登录流程，不支持任意第三方跳转、邮件验证码收件、凭据错误自动重试或多账号批量暴力尝试。

## 如何判定结果

`verification.json` 应分别读取：

- `browser.processPlatform === "linux"`、`browser.containerRuntime === true`、实际 Chromium 版本与 headless UA。
- `genuineChallengeObserved`：真实文档 `403` 且 `cf-mitigated: challenge`，不能仅凭脚本下载或 `cf-ray`。
- `clearanceValueServerLinked`、`challengeCompletionObserved`：新存储值必须能关联本轮服务器签发，并到达真实登录页/回调。
- `jsonGenerated`、`jsonChecks`：新 JSON 的结构、账号、令牌与有效期；只有完整同一流程才标 `pureDockerChallengeToJSONVerified`。
- 若未遇到挑战但直接登录成功，只能说明本次 OAuth 成功；**不能声称已经验证了挑战恢复能力**。
- `browser.processExited`、`browser.profileDeleted`、`runWorkDeleted`、`callbackServerClosed`：结束清理必须核对。

`account.json` 含访问及刷新令牌，只能存放在可信位置，不得提交到 Git 或分享给无关人员。报告只记录 Cookie 属性/每轮 HMAC，不记录 Cookie 值、密码、TOTP seed、授权码或 token。

## 本次实测结果

在本会话实际 Docker Desktop Linux/amd64 环境中，已用 `sub2api-oauth-headless:dev-v1`（image ID `sha256:606c609eae0c81e1a6be200517dff25e56f56178fb8a30d48c9c8926e028d8bf`）完成：

`Linux headless Chromium 真正 auth 根文档 403 → 一次正常复选框点击 → auth 服务器签发新分区 clearance → 同容器 curl 标准 HTTP 连续协议 → 密码/MFA → 同一 state/PKCE 的 token HTTP 200 → 本轮新账号 JSON`

- Node `24.24.0`、Chromium `156.0.8078.149`、curl `7.88.1`，UID 1000；16 项容器离线回归及本地原生浏览器表单烟测通过。
- 此环境浏览器自身 namespace sandbox 被 Docker 策略拒绝，完整包负对照后显式使用 `noSandbox: true`；外层仍为非 root、只读、cap-drop、no-new-privileges、资源受限，未改宿主 daemon。
- 成功采用 `httpContinuation: true`；直接浏览器自然导航和 HTTP/1.1 对照的失败证据保留。不声称 clearance 因果必要性、所有 CF 规则通用成功或生产默认已接入。
- 上游代理是显式配置的外部服务；浏览器、CONNECT 中继、所有 HTTP/JS/回调/令牌操作都在容器内，宿主仅提供 Docker 生命周期和 stdin，不启动 Windows Chrome/HTTP桥。
- 真实 token JSON 与操作证据位于操作者选定的 Git 忽略输出目录，绝不放进镜像或提交。

## 当前部署边界

这是独立的受控单次运行入口，不等于管理端已经默认接入、已有服务器已升级或镜像 Release 已发布。只有在目标 Docker 主机上完成真实挑战到新 JSON 的本轮运行，并核对全部证据后，才可对该环境声称通过。

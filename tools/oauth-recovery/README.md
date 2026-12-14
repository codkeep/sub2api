# Docker OAuth 恢复与批量处理台

这是显式启动的独立辅助工具，**不是项目管理端默认自动恢复功能**。现支持有界多账号队列、持久化尝试历史、显式重试、中文错误/逐阶段进度和经过脱敏的真实失败截图。

## 入口

- **多账号处理台：** 按 [BATCH.md](./BATCH.md) 初始化独立密钥和私有数据目录，运行 `batch-server.cjs serve`，浏览器打开回环地址。默认2并发、可配置1–8，每账号每尝试独立Docker容器。
- **单账号严格CF验证：** 详细构建、启动、输入字段与安全说明见 [DOCKER-NATIVE.md](./DOCKER-NATIVE.md)。

```sh
# 在仓库根目录构建独立浏览器运行镜像
# 该镜像不会把配置、账号导出或浏览器 profile 打入镜像
docker build -t sub2api-oauth-headless:dev-v1 tools/oauth-recovery/docker

# 只使用假数据和本地回环的单元测试；不使用真实账号
node --test tools/oauth-recovery/test/*.test.cjs
```

真正执行时，按文档将本目录只读挂载为 `/app`，全新输出目录挂载为 `/output`，通过 stdin 提供本次瞬时配置/凭据。不要公开 CDP/回调端口，不要挂载 Docker socket，不要把秘密放进命令行、镜像或 Git。

## 能力与约束

- Linux 容器内 Node + headless Chromium 执行真实页面，相关网络及 token 交换均在容器中；不依赖 Windows 宿主浏览器。
- 遇到唯一可见复选框最多作一次正常交互。没有本轮服务端凭据及业务响应证据，不报告挑战成功；不使用 stealth、navigator 伪装或修改挑战代码。
- 可显式选择 `httpContinuation: true`：浏览器处理真实挑战后，同一授权 URL、state/PKCE、受限 Cookie 状态交给同容器 Linux curl 标准 HTTP 协议继续。这个请求合同切换会记录在报告，不声称浏览器原始导航或 clearance 因果必要性已被证明。
- 单工作容器仍只处理一个账号；新处理台以持久队列调度多个独立容器，显式失败重试保留旧记录，不自动反复尝试错误密码。未提供邮件验证码收取或项目管理端自动接入。
- 并发/持久化/重试和页面交互已用本地假账号与无外网Docker进程验证，真实多账号CF并发成功率与生产容量尚未实测。
- 默认保留浏览器 sandbox。只有目标环境的明确失败证据支持时才显式选择 `noSandbox: true`；容器隔离不能被表述为浏览器 sandbox。
- `account.json` 含有效凭据，必须保护且不得提交。登录过程不保存常规截图；失败时仅在能安全遮盖表单/已知秘密且文档一致时保存实际浏览器视口，不能安全取得则给出中文不可用原因。
- 实测范围为 Docker Desktop Linux/amd64；其他 Linux 主机、架构和上游策略应单独验证，不能保证普适成功。

## 发布范围

项目标准服务镜像不会自动安装或运行此浏览器辅助工具。更新主服务版本不等于启动了恢复工具，也不等于线上服务器已部署或升级。请按独立 Docker 说明运行，并检查本次输出的 `pureDockerChallengeToJSONVerified` 与清理状态。

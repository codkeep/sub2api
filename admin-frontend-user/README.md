# 独立用户门户

独立的 React 用户前端。沿用 Sub2API 现有普通用户接口，不包含管理后台、管理员操作或安装向导。默认公开首页为 `/home`，登录后的门户首页为 `/dashboard`。业务覆盖和兼容差异见 [迁移清单](MIGRATION.md)。

## 本地开发

在本项目目录使用 Node.js 24.x 和 pnpm 9.15.9：

```bash
pnpm install --frozen-lockfile
pnpm dev
```

默认开发地址为 `http://127.0.0.1:3001`。项目的 `pnpm build` 先执行 TypeScript 检查，再写入本目录的 `dist/`；`pnpm preview` 用于预览现有产物。使用 `pnpm dev` 可直接测试源码更新；切换到 `pnpm preview` 前请先执行 `pnpm build`。

## 环境和部署

复制 `.env.example` 为 `.env.local`，按部署环境配置。所有 `VITE_` 配置都可能被浏览器读取，不要写入面板令牌、网关 API Key 或支付凭证。

| 配置 | 用途 |
| --- | --- |
| `VITE_API_BASE_URL` | 面板 API 基址，默认 `/api/v1`。 |
| `VITE_GATEWAY_BASE_URL` | 可选的网关基址，留空时使用面板 API 的来源；默认部署下与页面同源。 |
| `VITE_DEV_PROXY_TARGET` | Vite 开发和预览代理目标，默认 `http://127.0.0.1:8080`。 |
| `VITE_DEV_PORT`、`VITE_PREVIEW_PORT` | 本地监听端口，默认分别为 `3001`、`4173`。 |

Vite 将 `/api`、`/v1`（包括 WebSocket）、`/v1beta` 和 `/antigravity` 代理到后端。生产环境部署 `dist/` 时，应先让 API 和网关路径命中后端，再对页面路由回退到 `index.html`；OAuth、支付返回、法务文档和其他深链也需要 SPA 回退。正式部署的第三方 OAuth 与支付回跳地址应配置为实际门户来源，并使用 HTTPS。

账单、充值、订阅和订单使用与旧用户前端相同的接口。使用本机导入数据联调时，设置 `VITE_DEV_PROXY_TARGET=http://127.0.0.1:28084` 和 `VITE_DEV_PROXY_LOCAL_PREVIEW=true`，并使用 `http://127.0.0.1:3001` 访问开发服务器。`28084` 需要运行已启用支付读取的隔离宿主：充值和订阅登录后读取真实渠道、限额和套餐，订单仅查询当前账号。提交订单时，隔离宿主返回 `LOCAL_PREVIEW_ORDER_DISABLED`，前端在原页提示，不会创建订单或扣款。导入库不是线上实时数据。需要验证付款结果时，请另用独立支付沙箱后端，并取消 `VITE_DEV_PROXY_LOCAL_PREVIEW`。

## 国际化

- 用户端支持简体中文和英文。公开页和登录页在顶部提供语言切换；登录后可在侧栏底部的账户菜单切换。首次使用跟随浏览器语言，随后读取本机的 `sub2api_locale`，与旧前端沿用相同的键名（浏览器按来源隔离存储）。首屏加载文案、HTML `lang` 及请求的 `Accept-Language` 与该偏好一致。
- 可翻译文案集中在 `src/i18n/locales/{zh,en}.ts`。新增文案时在两份词库添加相同的语义键和命名占位符，组件用 `useTranslation()` 获取翻译函数，例如 `text('app.documentTitle', { name })`。数字和日期在格式化层按语言显示；订单号、ID、支付渠道名称和其他后端业务数据不由词库修改。
- 修改词库后运行 `pnpm test` 检查键、占位符和插值，再运行 `pnpm run typecheck`。

## 界面与状态

- 登录后使用窄侧栏、带公告条的圆角工作区、不限最大宽度的内容区和紧凑表格；移动端改用抽屉导航。密钥接入与结账独立呈现，账户设置使用双栏面板。
- 英文界面使用构建时随站点打包的 Inter 可变字体（Fontsource `@fontsource-variable/inter` 5.3.1 的 Latin 字重子集，[OFL 许可](public/licenses/Inter-OFL.txt)）；中文沿用系统字体回退。加载页与门户共用字体栈，不依赖在线字体 CDN。
- 刷新时先显示跟随当前主题的品牌加载页。站点名称取后台公开配置；首屏优先用服务端注入名称或同标签页上次取得的名称，尚未收到配置时显示「用户门户 / User Portal」。加载与会话恢复使用统一的门户图标，正常页面及标签栏图标仍优先用后台自定义 Logo。站内切换时保留导航，仅在等待页面组件时显示内容骨架。
- 在账户菜单的「账户设置 → 外观」切换浅色或深色，也可跟随系统；公开页面提供主题切换入口。主题和语言偏好保存在当前浏览器。
- 登录后的「模型」可在分页目录或分组视图间切换，保留可用渠道、价格详情和费率。密钥接入支持客户端配置和 CC Switch，账单区分充值报价、渠道付款和余额到账；支付结果以服务器返回为准。
- 后端配置决定支付渠道、登录方式、开放模型、公告、导航和自定义首页。参考图用于布局和样式，不用于填充模拟业务数据。
- Axios 负责请求和错误解包，TanStack Query 按账号会话管理查询缓存。Zustand + Immer 维护主题、布局和短期交互状态。面板登录会话与待完成的登录 OAuth 状态可保存在浏览器存储；完整网关密钥和支付表单交接密钥不写入浏览器存储。

主要入口：`src/App.tsx`（路由）、`src/components/layout/`（门户布局）、`src/pages/`（页面）、`src/services/`（接口和查询）、`src/stores/`（客户端状态）、`src/styles/`（主题和门户样式）。

export default {
  oauthJson: {
    title: 'OAuth JSON 生成',
    description: '逐一登录 OpenAI 账号，查看处理状态并预览或下载生成的 JSON。',
    inputLabel: '账号凭据',
    inputPlaceholder: 'email----password----TOTP-secret\n每行一个账号',
    inputHint: '每行必须包含邮箱、密码和 TOTP 密钥，并用四个连字符分隔。凭据仅随本次请求发送。',
    proxyLabel: '代理（可选）',
    proxyHint: '代理列表与账号管理一致。若代理启用了“密码来自账号名称”，每行邮箱会作为账号名称传给代理。',
    privacyTitle: '凭据处理',
    privacyItems: {
      transient: '开始生成后清空输入，凭据仅用于本次请求。',
      server: '系统按输入顺序处理账号，每行完成后立即更新状态。',
      download: '结果仅保留在当前页面，可逐条预览或下载。'
    },
    accountCount: '已识别 {count} 行',
    generate: '生成 JSON',
    generating: '正在生成…',
    longRunning: '请保持页面打开。每个账号的处理可能需要数分钟。',
    validation: {
      empty: '请至少输入一行账号凭据。',
      limit: '每次最多处理 50 个账号，输入不得超过 256 KB。',
      invalidLines: '第 {lines} 行格式不正确。请检查邮箱、密码和 TOTP 密钥。'
    },
    result: {
      title: '账号处理状态',
      progress: '已完成 {done}/{total} · 成功 {succeeded} · 失败 {failed}',
      line: '输入行号',
      account: '账号',
      queued: '等待中',
      processing: '处理中',
      succeeded: '成功',
      failed: '失败',
      stopped: '已停止',
      preview: '查看 JSON',
      download: '下载 JSON',
      sensitive: 'JSON 包含 OAuth 令牌，请妥善保管。'
    },
    errors: {
      cloudflareChallenge: 'OpenAI HTTP 请求遇到 Cloudflare challenge，本次协议请求未完成。',
      httpRejected: 'OpenAI HTTP 接口拒绝了请求（例如普通 403）；这不表示遇到 Cloudflare challenge。',
      rateLimited: 'OpenAI HTTP 请求被限流（429），请稍后重试。',
      invalidCredentials: '邮箱或密码不正确。',
      invalidTotp: '两步验证码被拒绝，请检查 TOTP 密钥和时间。',
      networkError: 'OpenAI HTTP 网络请求失败，请检查网络或代理。',
      sessionInitFailed: 'OpenAI HTTP 会话初始化失败（可能为普通 403 拒绝），未识别到 Cloudflare challenge。',
      invalidResponse: 'OpenAI 返回了无效的 HTTP 响应。',
      proxyInvalid: '所选代理 URL 无效。',
      curlUnavailable: '服务器未找到 curl，无法完成 OpenAI HTTP 登录。',
      generateFailed: 'OAuth JSON 生成失败。请检查输入或稍后重试。',
      proxyLoadFailed: '代理列表加载失败，可刷新页面重试或继续使用默认网络。'
    }
  }
}

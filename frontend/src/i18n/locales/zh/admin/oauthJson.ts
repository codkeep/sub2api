export default {
  oauthJson: {
    title: 'OAuth JSON 生成',
    description: '批量登录 OpenAI 账号并下载后端生成的 OAuth JSON 文件。',
    inputLabel: '账号凭据',
    inputPlaceholder: 'email----password----TOTP-secret\n每行一个账号',
    inputHint: '每行必须包含邮箱、密码和 TOTP 密钥，并用四个连字符分隔。凭据仅随本次请求发送。',
    proxyLabel: '代理（可选）',
    proxyHint: '代理列表与账号管理一致。若代理启用了“密码来自账号名称”，每行邮箱会作为账号名称传给代理。',
    privacyTitle: '凭据处理',
    privacyItems: {
      transient: '输入不会写入浏览器存储，请求结束后立即清空。',
      server: '登录与文件打包由后端串行执行，耗时取决于账号数量。',
      download: '单条成功下载 JSON；多条或含失败项时下载 ZIP。'
    },
    accountCount: '已识别 {count} 行',
    generate: '生成并下载',
    generating: '正在生成…',
    longRunning: '请保持页面打开。每个账号的处理可能需要数分钟。',
    validation: {
      empty: '请至少输入一行账号凭据。',
      invalidProxyId: '代理 ID 必须是正整数。',
      invalidLines: '第 {lines} 行格式不正确。每行必须恰好包含三个非空字段。'
    },
    result: {
      title: '生成任务已完成',
      downloaded: '文件已开始下载：{filename}',
      total: '总数',
      succeeded: '成功',
      failed: '失败',
      unavailable: '—'
    },
    errors: {
      generateFailed: 'OAuth JSON 生成失败。请检查输入或稍后重试。',
      proxyLoadFailed: '代理列表加载失败，可刷新页面重试或继续使用默认网络。',
      emptyDownload: '后端返回了空文件，未开始下载。'
    }
  }
}

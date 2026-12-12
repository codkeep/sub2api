export default {
  oauthJson: {
    title: 'OAuth JSON Generator',
    description: 'Sign in to OpenAI accounts in bulk and download the OAuth JSON files produced by the server.',
    inputLabel: 'Account credentials',
    inputPlaceholder: 'email----password----TOTP-secret\nOne account per line',
    inputHint: 'Each line must contain an email, password, and TOTP secret separated by four hyphens. Credentials are sent only with this request.',
    proxyLabel: 'Proxy (optional)',
    proxyHint: 'Uses the same proxy list as account management. When “password from account name” is enabled, each line’s email is passed to the proxy as the account name.',
    privacyTitle: 'Credential handling',
    privacyItems: {
      transient: 'Input is never written to browser storage and is cleared as soon as the request finishes.',
      server: 'The server signs in and packages accounts sequentially, so duration depends on the batch size.',
      download: 'One success downloads JSON; multiple entries or any failure downloads a ZIP.'
    },
    accountCount: '{count} line identified',
    generate: 'Generate and download',
    generating: 'Generating…',
    longRunning: 'Keep this page open. Each account can take several minutes to process.',
    validation: {
      empty: 'Enter at least one line of account credentials.',
      invalidProxyId: 'Proxy ID must be a positive integer.',
      invalidLines: 'Lines {lines} are invalid. Every line must contain exactly three non-empty fields.'
    },
    result: {
      title: 'Generation completed',
      downloaded: 'Download started: {filename}',
      total: 'Total',
      succeeded: 'Succeeded',
      failed: 'Failed',
      unavailable: '—'
    },
    errors: {
      generateFailed: 'OAuth JSON generation failed. Check the input and try again later.',
      proxyLoadFailed: 'Failed to load proxies. Refresh the page or continue with the default network.',
      emptyDownload: 'The server returned an empty file, so no download was started.'
    }
  }
}

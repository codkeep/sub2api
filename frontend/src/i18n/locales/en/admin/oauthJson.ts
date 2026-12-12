export default {
  oauthJson: {
    title: 'OAuth JSON Generator',
    description: 'Track each OpenAI sign-in, then preview or download its OAuth JSON.',
    inputLabel: 'Account credentials',
    inputPlaceholder: 'email----password----TOTP-secret\nOne account per line',
    inputHint: 'Each line must contain an email, password, and TOTP secret separated by four hyphens. Credentials are sent only with this request.',
    proxyLabel: 'Proxy (optional)',
    proxyHint: 'Uses the same proxy list as account management. When “password from account name” is enabled, each line’s email is passed to the proxy as the account name.',
    privacyTitle: 'Credential handling',
    privacyItems: {
      transient: 'The input clears when generation starts. Credentials are used only for this run.',
      server: 'Accounts run in input order. Each row updates as soon as it finishes.',
      download: 'Results stay on this page. Preview or download each file separately.'
    },
    accountCount: '{count} lines identified',
    generate: 'Generate JSON',
    generating: 'Generating…',
    longRunning: 'Keep this page open. Each account can take several minutes to process.',
    validation: {
      empty: 'Enter at least one line of account credentials.',
      limit: 'Enter up to 50 accounts and keep the input under 256 KB.',
      invalidLines: 'Check the email, password, and TOTP secret on lines {lines}.'
    },
    result: {
      title: 'Account status',
      progress: '{done} of {total} complete. {succeeded} succeeded, {failed} failed.',
      line: 'Input line',
      account: 'Account',
      queued: 'Waiting',
      processing: 'Processing',
      succeeded: 'Succeeded',
      failed: 'Failed',
      stopped: 'Stopped',
      preview: 'View JSON',
      download: 'Download JSON',
      sensitive: 'This JSON contains OAuth tokens. Keep it secure.'
    },
    errors: {
      generateFailed: 'OAuth JSON generation failed. Check the input and try again later.',
      proxyLoadFailed: 'Failed to load proxies. Refresh the page or continue with the default network.'
    }
  }
}

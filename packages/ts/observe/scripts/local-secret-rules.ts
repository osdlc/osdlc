/**
 * Rules of our own, beside the imported ones.
 *
 * betterleaks scans files, so most of its token rules end at a quote, a space, a `;` or the end of
 * the text, and give the token one exact length. In a log a token may stand before a comma or a
 * bracket, and providers issue other lengths. These find the same providers' tokens by prefix and
 * least length, whatever follows. A run that something must follow has a limit, so that a hostile
 * text takes linear time (see `CONTEXT_CAP` in `re2.ts`). Without them, tokens the redactor found before it took
 * betterleaks' rules would get through; `tests/secret-rules.test.ts` holds a sample of each.
 */
import type { UpstreamRule } from './import-secret-rules.ts'

/**
 * What may stand before a token: anything but a letter, or an escape that ends in one. That is a
 * terminal sequence such as a colour (`ESC[1;32m`, whose ESC a log may write in many ways, so only
 * the part from `[` is asked for), `\n`, `\x0c` or `\u003c` in a quoted string, and `%3D` in a URL.
 */
const BEFORE = String.raw`(?:^|[^A-Za-z]|\\[abfnrtv]|\\x[0-9A-Fa-f]{2}|\\u[0-9A-Fa-f]{4}|\\U[0-9A-Fa-f]{8}|%[0-9A-Fa-f]{2}|\[[0-?]{0,64}[A-Za-z])`

/** A token that starts with one of `prefixes`. */
function token(id: string, prefixes: string[], pattern: string): UpstreamRule {
  return { id, regex: `${BEFORE}(${pattern})`, keywords: prefixes, confidence: 'high' }
}

const URL_SAFE = '[A-Za-z0-9_-]'

export const LOCAL_RULES: UpstreamRule[] = [
  token('anthropic-key', ['sk-ant-api'], `sk-ant-api[0-9]{2}-${URL_SAFE}{90,}`),
  token(
    'openai-key',
    ['t3blbkfj'],
    `sk-(?:(?:proj|svcacct|admin)-)?${URL_SAFE}{20,200}T3BlbkFJ${URL_SAFE}{20,}`,
  ),
  token('groq-key', ['gsk_'], 'gsk_[A-Za-z0-9]{52,}'),
  token('huggingface-token', ['hf_'], 'hf_[A-Za-z]{34,}'),
  // Exactly 36 characters: npm's own variables (`npm_package_...`) are longer words.
  {
    id: 'npm-token',
    regex: `${BEFORE}(npm_[A-Za-z0-9_]{36})\\b`,
    keywords: ['npm_'],
    confidence: 'high',
  },
  token(
    'github-token',
    ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_'],
    // The first is an app's token, which is a JWT behind a prefix.
    `ghs_[0-9]{1,20}_${URL_SAFE}{1,1000}\\.${URL_SAFE}+\\.${URL_SAFE}+|gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{82,}`,
  ),
  token('gitlab-token', ['glpat-'], `glpat-${URL_SAFE}{20,}`),
  token(
    'slack-token',
    ['xoxb-', 'xoxp-', 'xoxa-', 'xoxo-', 'xoxr-', 'xapp-'],
    '(?:xox[bpaor]|xapp)-(?:[A-Za-z0-9]+-)+[A-Za-z0-9]+',
  ),
  token('linear-key', ['lin_api_'], 'lin_api_[A-Za-z0-9_]{32,}'),
  token('notion-token', ['ntn_'], 'ntn_[0-9]{11}[A-Za-z0-9]{35,}'),
  token('sendgrid-key', ['sg.'], `SG\\.${URL_SAFE}{8,}\\.${URL_SAFE}{16,}`),
  token(
    'shopify-token',
    ['shppa_', 'shpca_', 'shpat_', 'shpss_'],
    'shp(?:pa|ca|at|ss)_[A-Za-z0-9]{32,}',
  ),
  token(
    'stripe-key',
    ['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'],
    '[sr]k_(?:live|test)_[A-Za-z0-9]{24,}',
  ),
  token(
    'grafana-token',
    ['glc_', 'glsa_'],
    'glc_[A-Za-z0-9+/]{32,}={0,2}|glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}',
  ),
  token('onepassword-token', ['ops_ey'], 'ops_ey[A-Za-z0-9+/=]{100,}'),
  token('vault-key', ['hvs.', 'hvb.', 'hvr.'], `hv[sbr]\\.${URL_SAFE}{90,}`),
  token('vercel-token', ['vcp_', 'vci_', 'vca_', 'vcr_', 'vck_'], 'vc[piark]_[A-Za-z0-9]{20,}'),
  token('databricks-token', ['dapi'], 'dapi[A-Fa-f0-9]{32}(?:-[0-9])?'),
  token('docker-token', ['dckr_pat_'], `dckr_pat_${URL_SAFE}{27,}`),
  token('figma-token', ['figd_'], `figd_${URL_SAFE}{40,}`),
  token('cloudflare-token', ['cfk_', 'cfut_', 'cfat_'], 'cf(?:k|ut|at)_[A-Za-z0-9]{40}[0-9a-f]{8}'),
  token('tailscale-token', ['tskey-'], 'tskey-[a-z]{2,20}-[A-Za-z0-9_]{8,}-[A-Za-z0-9_]{16,}'),
  // GitHub takes a token as the user name, with this fixed password.
  {
    id: 'github-oauth-url',
    regex: 'https?://([^\\s:/@]{1,256}):x-oauth-basic@',
    keywords: [':x-oauth-basic@'],
    confidence: 'high',
  },
]

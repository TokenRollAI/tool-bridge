import { html } from 'hono/html'

function hostLabel(url: string): string {
  return URL.parse(url)?.host ?? ''
}

export function consentPage(action: string, redirectUri: string, invalidKey = false): Response {
  const gatewayHost = hostLabel(action)
  const callbackHost = hostLabel(redirectUri) || 'ChatGPT'
  const describedBy = invalidKey ? 'sk-error sk-note' : 'sk-note'
  const page = html`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>授权 ChatGPT 访问 Tool Bridge</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #F6F6F8;
      --surface: #FFFFFF;
      --surface-subtle: #F7F7F9;
      --fg: #09090B;
      --muted: #52525B;
      --subtle: #686872;
      --border: #E4E4E8;
      --border-strong: #D4D4DC;
      --primary: #09090B;
      --primary-hover: #27272A;
      --primary-fg: #FFFFFF;
      --secondary-hover: #EFEFF3;
      --input-bg: #FFFFFF;
      --ring: #8A5A00;
      --ring-soft: rgba(138, 90, 0, 0.16);
      --destructive: #B92534;
      --destructive-soft: #FFF0F2;
      --destructive-border: rgba(185, 37, 52, 0.28);
      --destructive-ring: rgba(185, 37, 52, 0.16);
      --shadow: 0 1px 2px rgba(9, 9, 11, 0.04), 0 10px 28px -16px rgba(9, 9, 11, 0.12);
      --font-sans: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', ui-sans-serif, system-ui, sans-serif;
      --font-mono: 'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    }

    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #09090B;
        --surface: #101013;
        --surface-subtle: #16161A;
        --fg: #F4F4F6;
        --muted: #B4B4BC;
        --subtle: #8A8A94;
        --border: #242429;
        --border-strong: #383842;
        --primary: #F4F4F6;
        --primary-hover: #E4E4E8;
        --primary-fg: #09090B;
        --secondary-hover: #1E1E24;
        --input-bg: #09090B;
        --ring: #F5C451;
        --ring-soft: rgba(245, 196, 81, 0.2);
        --destructive: #FF9DA6;
        --destructive-soft: #381D23;
        --destructive-border: rgba(255, 157, 166, 0.3);
        --destructive-ring: rgba(255, 157, 166, 0.2);
        --shadow: 0 1px 2px rgba(0, 0, 0, 0.35), 0 18px 38px -18px rgba(0, 0, 0, 0.7);
      }
    }

    *, *::before, *::after { box-sizing: border-box; }

    html, body { height: 100%; }

    body {
      margin: 0;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 24px 16px;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }

    .shell {
      width: 100%;
      max-width: 432px;
    }

    .brand-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      padding: 0 2px;
    }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--fg);
      flex-shrink: 0;
    }

    .brand svg {
      width: 24px;
      height: 18px;
      display: block;
    }

    .host {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--muted);
    }

    .host svg {
      width: 12px;
      height: 12px;
      flex-shrink: 0;
      color: var(--subtle);
    }

    .host span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: var(--shadow);
      overflow: hidden;
    }

    .card-head {
      padding: 24px 24px 20px;
    }

    .eyebrow {
      margin: 0 0 8px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--subtle);
    }

    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
      line-height: 1.3;
      letter-spacing: -0.02em;
    }

    .lead {
      margin: 0;
      font-size: 13.5px;
      line-height: 1.55;
      color: var(--muted);
    }

    .facts {
      margin: 0;
      padding: 14px 24px;
      background: var(--surface-subtle);
      border-top: 1px solid var(--border);
      border-bottom: 1px solid var(--border);
      display: grid;
      gap: 10px;
    }

    .fact {
      display: grid;
      grid-template-columns: 76px minmax(0, 1fr);
      gap: 12px;
      align-items: baseline;
      font-size: 13px;
      line-height: 1.45;
    }

    .fact dt {
      color: var(--subtle);
    }

    .fact dd {
      margin: 0;
      color: var(--fg);
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .mono {
      font-family: var(--font-mono);
      font-size: 12.5px;
    }

    .dim {
      color: var(--subtle);
    }

    .nowrap {
      white-space: nowrap;
    }

    .card-body {
      padding: 22px 24px 24px;
    }

    .field-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 7px;
    }

    label {
      font-size: 13px;
      font-weight: 500;
      color: var(--fg);
    }

    .hint {
      font-size: 12px;
      color: var(--subtle);
    }

    input[type="password"] {
      display: block;
      width: 100%;
      height: 42px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--input-bg);
      color: var(--fg);
      font-family: var(--font-mono);
      font-size: 14px;
      line-height: 1.4;
      outline: none;
      transition: border-color 120ms ease, box-shadow 120ms ease;
    }

    input[type="password"]::placeholder {
      color: var(--subtle);
      opacity: 0.75;
    }

    input[type="password"]:focus {
      border-color: var(--ring);
      box-shadow: 0 0 0 3px var(--ring-soft);
    }

    input[type="password"][aria-invalid="true"] {
      border-color: var(--destructive);
    }

    input[type="password"][aria-invalid="true"]:focus {
      border-color: var(--destructive);
      box-shadow: 0 0 0 3px var(--destructive-ring);
    }

    .alert {
      margin: 10px 0 0;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--destructive-border);
      background: var(--destructive-soft);
      color: var(--destructive);
      font-size: 12.5px;
      line-height: 1.45;
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }

    .alert svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
      margin-top: 2px;
    }

    .actions {
      margin-top: 18px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .btn {
      width: 100%;
      height: 40px;
      padding: 0 16px;
      border-radius: 8px;
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, opacity 120ms ease;
    }

    .btn:focus-visible {
      outline: 2px solid var(--ring);
      outline-offset: 2px;
    }

    .btn-primary {
      border: 1px solid transparent;
      background: var(--primary);
      color: var(--primary-fg);
    }

    .btn-primary:hover {
      background: var(--primary-hover);
    }

    .btn-secondary {
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
    }

    .btn-secondary:hover {
      background: var(--secondary-hover);
      color: var(--fg);
      border-color: var(--border-strong);
    }

    .footnote {
      margin: 14px 0 0;
      font-size: 12px;
      line-height: 1.5;
      color: var(--subtle);
      text-align: center;
    }

    @media (pointer: coarse) {
      input[type="password"] {
        height: 46px;
        font-size: 16px;
      }

      .btn {
        height: 46px;
      }
    }

    @media (max-width: 440px) {
      body {
        padding: 16px 12px;
      }

      .card-head {
        padding: 20px 18px 18px;
      }

      .facts {
        padding: 14px 18px;
      }

      .fact {
        grid-template-columns: 68px minmax(0, 1fr);
        gap: 10px;
      }

      .card-body {
        padding: 18px;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition-duration: 0.01ms !important;
      }
    }
  </style>
</head>
<body>
  <main class="shell">
    <header class="brand-bar">
      <div class="brand">
        <svg viewBox="0 0 40 30" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M7.8 11.8Q20 1.4 32.2 11.8"/>
          <path d="M8.4 14.8H12.2V13Q12.2 11.8 13.6 11.7L16.6 11.5"/>
          <path d="M31.6 14.8H27.8V13Q27.8 11.8 26.4 11.7L23.4 11.5"/>
          <path d="M20 14.9V21.1"/>
          <circle cx="5" cy="14" r="3.4"/>
          <circle cx="35" cy="14" r="3.4"/>
          <circle cx="20" cy="11.5" r="3.4"/>
          <circle cx="20" cy="24.5" r="3.4"/>
        </svg>
        <span>Tool Bridge</span>
      </div>
      ${gatewayHost
        ? html`<div class="host" title="${gatewayHost}">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3.5" y="7.25" width="9" height="6.25" rx="1.5"/>
              <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2"/>
            </svg>
            <span>${gatewayHost}</span>
          </div>`
        : ''}
    </header>

    <section class="card" aria-labelledby="consent-title">
      <div class="card-head">
        <p class="eyebrow">MCP OAuth</p>
        <h1 id="consent-title">授权 ChatGPT 访问</h1>
        <p class="lead">使用访问密钥（SK）建立长期 MCP 连接。密钥仅提交至当前网关，不会传给 ChatGPT。</p>
      </div>

      <dl class="facts">
        <div class="fact">
          <dt>客户端</dt>
          <dd>ChatGPT <span class="mono dim">· ${callbackHost}</span></dd>
        </div>
        <div class="fact">
          <dt>访问范围</dt>
          <dd>仅 <span class="mono">/~mcp</span>，权限与所填 SK 一致</dd>
        </div>
        <div class="fact">
          <dt>续期与撤销</dt>
          <dd>自动续期（90 天闲置过期）；<span class="nowrap">禁删 SK 立即失效</span></dd>
        </div>
      </dl>

      <div class="card-body">
        <form method="post" action="${action}">
          <div class="field-head">
            <label for="sk">网关访问密钥（SK）</label>
            <span class="hint">建议使用专用受限密钥</span>
          </div>
          <input
            id="sk"
            name="sk"
            type="password"
            autocomplete="off"
            spellcheck="false"
            placeholder="tbk_…"
            required
            autofocus
            aria-invalid="${invalidKey ? 'true' : 'false'}"
            aria-describedby="${describedBy}"
          >
          ${invalidKey
            ? html`<div id="sk-error" class="alert" role="alert">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.25"/>
                  <path d="M8 5v3.5"/>
                  <circle cx="8" cy="11.25" r="0.5" fill="currentColor" stroke="none"/>
                </svg>
                <span>密钥无效、已禁用或已过期，请核对后重新输入。</span>
              </div>`
            : ''}
          <div class="actions">
            <button type="submit" class="btn btn-primary">确认授权</button>
            <button type="submit" name="decision" value="deny" formnovalidate class="btn btn-secondary">取消</button>
          </div>
          <p id="sk-note" class="footnote">确认后将返回 <span class="mono">${callbackHost}</span> 完成连接。</p>
        </form>
      </div>
    </section>
  </main>
</body>
</html>`
  return new Response(page.toString(), {
    status: invalidKey ? 401 : 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${redirectUri}`,
    },
  })
}

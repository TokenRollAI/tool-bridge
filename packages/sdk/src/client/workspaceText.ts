// Best-effort screening for public workspace names, selectors and paths.
// Callers handling URIs also check the decoded text. Never treat this as
// permission to share an arbitrary document, credential or user input.
const credential = /\p{Cf}|tbk_|(?:^|[^a-z0-9])(?:sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[a-z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.|bearer\s|basic\s+[a-z0-9+/]{8,}={0,2}|(?:authorization|token|password|secret|access[_-]?token|(?:x[_-])?api[_-]?key)\s*[:=])|\/~store\/(?:refs|shares|uploads)\//iu

export function isSensitiveWorkspaceText(value: string, sk?: string) {
  return credential.test(value) || (!!sk && value.toLowerCase().includes(sk.toLowerCase()))
}

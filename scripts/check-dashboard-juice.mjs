#!/usr/bin/env node
/**
 * Tool Bridge Dashboard — Juice UI Compliance Scanner
 *
 * Enforces the standing repository rule:
 *   All Dashboard UI components in `packages/dashboard/src/` must use
 *   `@tokenroll/juice` (`@tokenroll/juice/primitives` / `@tokenroll/juice/blocks`)
 *   or compose Juice-backed `@/components/ui/*` components — never hand-rolled
 *   Radix / cmdk / Sonner wrappers or raw interactive HTML controls.
 */

import process from 'node:process'
import path from 'node:path'
import fs from 'node:fs'

const repoRoot = path.resolve(import.meta.dirname, '..')
const dashboardDir = path.join(repoRoot, 'packages/dashboard')
const srcDir = path.join(dashboardDir, 'src')
const uiDir = path.join(srcDir, 'components/ui')

const BANNED_PACKAGES = [
  'radix-ui',
  'sonner',
  'cmdk',
]

const BANNED_PREFIXES = [
  '@radix-ui/',
  '@headlessui/',
  '@base-ui/',
]

const BANNED_RAW_TAGS = ['button', 'input', 'textarea', 'select', 'label', 'table', 'aside', 'header', 'nav']
const LEGACY_SURFACE_CLASS_RE = /\btb-(?:slab|well)\b/g

function isBannedPackage(specifier) {
  return BANNED_PACKAGES.includes(specifier) || BANNED_PREFIXES.some(prefix => specifier.startsWith(prefix))
}

function isJuicePackage(specifier) {
  return specifier === '@tokenroll/juice' || specifier.startsWith('@tokenroll/juice/')
}

function walkFiles(dir, exts) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts))
    } else if (exts.some(ext => entry.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out.sort()
}

function extractImports(content) {
  const results = []
  const re = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
  let match
  while ((match = re.exec(content)) !== null) {
    const line = content.slice(0, match.index).split('\n').length
    results.push({ specifier: match[1], line })
  }
  return results
}

function stripComments(content) {
  // Preserve line counts when removing block & single-line comments.
  return content
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function readJsxOpeningTag(source, startIdx) {
  let depth = 0
  let quote = null
  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
    } else if (ch === '>' && depth === 0) {
      return source.slice(startIdx, i + 1)
    }
  }
  return source.slice(startIdx, startIdx + 400)
}

function findRawHtmlControls(content) {
  const cleaned = stripComments(content)
  const hits = []
  const tagPattern = new RegExp(`<(${BANNED_RAW_TAGS.join('|')})(?=[\\s/>])`, 'g')
  let match
  while ((match = tagPattern.exec(cleaned)) !== null) {
    const tag = match[1]
    const startIdx = match.index
    const line = cleaned.slice(0, startIdx).split('\n').length

    // Allow hidden/native `<input type="file">` upload triggers
    if (tag === 'input') {
      const openTag = readJsxOpeningTag(cleaned, startIdx)
      if (/\btype\s*=\s*(?:["']file["']|\{\s*["']file["']\s*\})/.test(openTag)) {
        continue
      }
    }

    hits.push({ tag, line })
  }
  return hits
}

function findLegacySurfaceClasses(content) {
  const cleaned = stripComments(content)
  const hits = []
  let match
  LEGACY_SURFACE_CLASS_RE.lastIndex = 0
  while ((match = LEGACY_SURFACE_CLASS_RE.exec(cleaned)) !== null) {
    const line = cleaned.slice(0, match.index).split('\n').length
    hits.push({ className: match[0], line })
  }
  return hits
}

function resolveUiSibling(fromFile, specifier) {
  let candidateBase = null
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    candidateBase = path.resolve(path.dirname(fromFile), specifier)
  } else if (specifier.startsWith('@/')) {
    candidateBase = path.resolve(srcDir, specifier.slice(2))
  }
  if (!candidateBase) return null
  const tries = [
    candidateBase,
    `${candidateBase}.tsx`,
    `${candidateBase}.ts`,
    path.join(candidateBase, 'index.tsx'),
    path.join(candidateBase, 'index.ts'),
  ]
  for (const t of tries) {
    if (fs.existsSync(t) && fs.statSync(t).isFile()) return t
  }
  return null
}

const violations = []

// 1. Check packages/dashboard/package.json for banned direct UI libraries
const pkgPath = path.join(dashboardDir, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
  const deps = pkg[section] ?? {}
  for (const name of Object.keys(deps)) {
    if (isBannedPackage(name)) {
      violations.push({
        file: path.relative(repoRoot, pkgPath),
        line: 1,
        rule: 'banned-ui-dependency',
        message: `Remove "${name}" from ${section}; Dashboard must use @tokenroll/juice instead.`,
      })
    }
  }
}

// 2. Scan all dashboard source files for banned imports & raw HTML controls
const srcFiles = walkFiles(srcDir, ['.ts', '.tsx'])
const fileImports = new Map()

for (const file of srcFiles) {
  const rel = path.relative(repoRoot, file)
  const content = fs.readFileSync(file, 'utf8')
  const imports = extractImports(content)
  fileImports.set(file, imports)

  for (const imp of imports) {
    if (isBannedPackage(imp.specifier)) {
      violations.push({
        file: rel,
        line: imp.line,
        rule: 'banned-ui-import',
        message: `Forbidden UI import "${imp.specifier}". Use @tokenroll/juice or a Juice-backed @/components/ui/* component.`,
      })
    }
  }

  if (file.endsWith('.tsx')) {
    for (const hit of findRawHtmlControls(content)) {
      violations.push({
        file: rel,
        line: hit.line,
        rule: 'raw-html-control',
        message: `Raw <${hit.tag}> is forbidden in Dashboard UI. Use @tokenroll/juice/primitives or a Juice-backed @/components/ui/* wrapper.`,
      })
    }
    for (const hit of findLegacySurfaceClasses(content)) {
      violations.push({
        file: rel,
        line: hit.line,
        rule: 'legacy-surface-class',
        message: `Legacy ".${hit.className}" container class is forbidden. Compose @tokenroll/juice Card or Surface instead.`,
      })
    }
  }
}

// 3. Verify every component in packages/dashboard/src/components/ui/*.tsx
//    directly imports @tokenroll/juice or transitively composes a Juice-backed module
const uiTsxFiles = walkFiles(uiDir, ['.tsx'])
const juiceBackedCache = new Map()

function tracesToJuice(file, visiting = new Set()) {
  if (juiceBackedCache.has(file)) return juiceBackedCache.get(file)
  if (visiting.has(file)) return false
  visiting.add(file)

  const imports = fileImports.get(file) ?? []
  for (const imp of imports) {
    if (isJuicePackage(imp.specifier)) {
      juiceBackedCache.set(file, true)
      return true
    }
    const resolved = resolveUiSibling(file, imp.specifier)
    if (resolved && tracesToJuice(resolved, visiting)) {
      juiceBackedCache.set(file, true)
      return true
    }
  }
  juiceBackedCache.set(file, false)
  return false
}

let juiceBackedCount = 0
for (const file of uiTsxFiles) {
  if (tracesToJuice(file)) {
    juiceBackedCount += 1
  } else {
    violations.push({
      file: path.relative(repoRoot, file),
      line: 1,
      rule: 'unbacked-ui-primitive',
      message: 'UI primitive does not import or compose @tokenroll/juice. Replace with @tokenroll/juice/primitives.',
    })
  }
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({
    ok: violations.length === 0,
    uiPrimitivesTotal: uiTsxFiles.length,
    uiPrimitivesJuiceBacked: juiceBackedCount,
    violationCount: violations.length,
    violations,
  }, null, 2))
} else if (violations.length === 0) {
  console.log(
    `[check-dashboard-juice] PASS — ${juiceBackedCount}/${uiTsxFiles.length} UI primitives backed by @tokenroll/juice, 0 banned UI deps/imports, 0 raw HTML controls/shells, 0 legacy .tb-slab/.tb-well containers.`,
  )
} else {
  const byRule = new Map()
  for (const v of violations) {
    byRule.set(v.rule, (byRule.get(v.rule) ?? 0) + 1)
  }
  console.error(
    `[check-dashboard-juice] FAIL — ${violations.length} violation(s) (${juiceBackedCount}/${uiTsxFiles.length} UI primitives Juice-backed):`,
  )
  for (const [rule, count] of byRule) {
    console.error(`  - ${rule}: ${count}`)
  }
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.message}`)
  }
}

process.exit(violations.length === 0 ? 0 : 1)

#!/usr/bin/env node
/**
 * SleepBanana Global Community i18n Validator & Registry Sync
 * Validates ALL THREE surfaces:
 *   - locales/  (Browser Extension flat packs, {var} placeholders)
 *   - desktop/  (Desktop nested i18next packs, {{var}} placeholders)
 *   - mobile/   (Mobile nested packs, {{var}} placeholders)
 *
 * Usage:
 *   node scripts/validate.mjs                   # Validate all Extension + Desktop packs
 *   node scripts/validate.mjs --update-registry # Recompute coveragePct & translatedKeys in both registries
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const updateRegistry = process.argv.includes('--update-registry')

function extractSingleBraces(str) {
  const found = new Set()
  const re = /\{([a-zA-Z0-9_]+)\}/g
  let m
  while ((m = re.exec(str)) !== null) found.add(m[1])
  return Array.from(found).sort()
}

function extractDoubleBraces(str) {
  const found = new Set()
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g
  let m
  while ((m = re.exec(str)) !== null) found.add(m[1])
  return Array.from(found).sort()
}

function flattenNested(obj, prefix = '', out = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenNested(v, key, out)
    } else if (typeof v === 'string') {
      out[key] = v
    }
  }
  return out
}

function validateExtensionPacks() {
  const localesDir = resolve(repoRoot, 'locales')
  const enPath = resolve(localesDir, 'en.json')
  const registryPath = resolve(localesDir, 'registry.json')

  const enData = JSON.parse(readFileSync(enPath, 'utf8'))
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'))
  const enMessages = enData.messages ?? {}
  const enKeys = Object.keys(enMessages)

  const files = readdirSync(localesDir)
    .filter((f) => f.endsWith('.json') && f !== 'registry.json')
    .sort()

  let hasErrors = false
  const summaryRows = []
  const registryEntries = Array.isArray(registry.locales) ? registry.locales : []
  const registryMap = new Map(registryEntries.map((l) => [l.code, l]))

  for (const file of files) {
    const fullPath = resolve(localesDir, file)
    const raw = JSON.parse(readFileSync(fullPath, 'utf8'))
    const meta = raw._meta ?? {}
    const msgs = raw.messages ?? {}
    const code = meta.code || file.replace(/\.json$/, '')

    if (!meta.code || !meta.name || !meta.nativeName) {
      console.error(`[FAIL] locales/${file}: missing required _meta fields (code, name, nativeName)`)
      hasErrors = true
    }
    if (meta.dir && meta.dir !== 'ltr' && meta.dir !== 'rtl') {
      console.error(`[FAIL] locales/${file}: _meta.dir must be "ltr" or "rtl"`)
      hasErrors = true
    }
    const regEntry = registryMap.get(code)
    if (!regEntry) {
      console.error(`[FAIL] locales/${file}: locale "${code}" is missing from locales/registry.json`)
      hasErrors = true
    }

    const isBundled = Boolean(regEntry?.bundled)
    const missing = []
    const extra = []
    const placeholderMismatch = []

    for (const key of enKeys) {
      if (typeof msgs[key] !== 'string' || msgs[key].trim() === '') {
        missing.push(key)
      } else {
        const expectedVars = extractSingleBraces(enMessages[key])
        const actualVars = extractSingleBraces(msgs[key])
        if (expectedVars.join(',') !== actualVars.join(',')) {
          placeholderMismatch.push(
            `${key}: expected {${expectedVars.join(', ')}} got {${actualVars.join(', ')}}`
          )
        }
      }
    }

    for (const key of Object.keys(msgs)) {
      if (!(key in enMessages)) extra.push(key)
    }

    const translatedKeys = enKeys.length - missing.length
    const coveragePct = Math.round((translatedKeys / enKeys.length) * 100)
    summaryRows.push({
      code,
      name: meta.nativeName ?? code,
      pct: coveragePct,
      translatedKeys,
      missing: missing.length,
      bundled: isBundled
    })

    if (regEntry && updateRegistry) {
      regEntry.name = meta.name ?? regEntry.name
      regEntry.nativeName = meta.nativeName ?? regEntry.nativeName
      regEntry.dir = meta.dir === 'rtl' ? 'rtl' : 'ltr'
      regEntry.file = `locales/${file}`
      regEntry.coveragePct = coveragePct
      regEntry.translatedKeys = translatedKeys
      regEntry.version = meta.version ?? enData._meta?.version ?? '0.43.2'
      if (meta.author) regEntry.author = meta.author
    }

    if (extra.length > 0) {
      console.error(
        `[FAIL] locales/${file}: ${extra.length} unknown keys not in en.json: ${extra.slice(0, 8).join(', ')}`
      )
      hasErrors = true
    }
    if (placeholderMismatch.length > 0) {
      console.error(
        `[FAIL] locales/${file}: placeholder mismatch:\n  - ${placeholderMismatch.slice(0, 10).join('\n  - ')}`
      )
      hasErrors = true
    }
    if (isBundled && missing.length > 0) {
      console.error(
        `[FAIL] locales/${file} (bundled): ${missing.length} missing keys: ${missing.slice(0, 10).join(', ')}`
      )
      hasErrors = true
    }
  }

  if (updateRegistry && !hasErrors) {
    registry.canonicalKeys = enKeys.length
    registry.updatedAt = new Date().toISOString().slice(0, 10)
    writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
  }

  console.log('\nSleepBanana Extension i18n Validation (locales/):')
  for (const row of summaryRows) {
    const tag = row.bundled ? 'bundled  ' : 'community'
    console.log(
      `  ${row.code.padEnd(6)} ${row.name.padEnd(18)} [${tag}]  ${String(row.pct).padStart(3)}% (${row.translatedKeys}/${enKeys.length} keys)`
    )
  }
  return { hasErrors, count: summaryRows.length, canonical: enKeys.length }
}

function validateNestedPacks(dirName, label) {
  const packDir = resolve(repoRoot, dirName)
  const enPath = resolve(packDir, 'en.json')
  const registryPath = resolve(packDir, 'registry.json')
  if (!existsSync(enPath) || !existsSync(registryPath)) {
    return { hasErrors: false, count: 0, canonical: 0 }
  }

  const enFlat = flattenNested(JSON.parse(readFileSync(enPath, 'utf8')))
  const enKeys = Object.keys(enFlat)
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'))
  const registryEntries = Array.isArray(registry.locales) ? registry.locales : []
  const registryMap = new Map(registryEntries.map((l) => [l.code, l]))

  const files = readdirSync(packDir)
    .filter((f) => f.endsWith('.json') && f !== 'registry.json')
    .sort()

  let hasErrors = false
  const summaryRows = []

  for (const file of files) {
    const code = file.replace(/\.json$/, '')
    const flat = flattenNested(JSON.parse(readFileSync(resolve(packDir, file), 'utf8')))
    const regEntry = registryMap.get(code)
    if (!regEntry) {
      console.error(`[FAIL] ${dirName}/${file}: locale "${code}" is missing from ${dirName}/registry.json`)
      hasErrors = true
    }

    const isBundled = Boolean(regEntry?.bundled)
    let translatedKeys = 0
    const missing = []
    const extra = []
    const placeholderMismatch = []

    for (const key of enKeys) {
      const val = flat[key]
      if (typeof val !== 'string' || val.trim() === '') {
        missing.push(key)
        continue
      }
      translatedKeys += 1
      const expectedVars = extractDoubleBraces(enFlat[key])
      const actualVars = extractDoubleBraces(val)
      if (expectedVars.join(',') !== actualVars.join(',')) {
        placeholderMismatch.push(
          `${key}: expected {{${expectedVars.join(', ')}}} got {{${actualVars.join(', ')}}}`
        )
      }
    }

    for (const key of Object.keys(flat)) {
      if (!(key in enFlat)) extra.push(key)
    }

    const coveragePct = Math.round((translatedKeys / enKeys.length) * 100)
    summaryRows.push({
      code,
      name: regEntry?.nativeName ?? code,
      pct: coveragePct,
      translatedKeys,
      bundled: isBundled
    })

    if (regEntry && updateRegistry) {
      regEntry.file = `${dirName}/${file}`
      regEntry.coveragePct = coveragePct
      regEntry.translatedKeys = translatedKeys
    }

    if (dirName === 'mobile' && extra.length > 0) {
      console.error(
        `[FAIL] ${dirName}/${file}: ${extra.length} unknown keys not in en.json: ${extra.slice(0, 8).join(', ')}`
      )
      hasErrors = true
    }
    if (placeholderMismatch.length > 0) {
      console.error(
        `[FAIL] ${dirName}/${file}: placeholder mismatch:\n  - ${placeholderMismatch.slice(0, 10).join('\n  - ')}`
      )
      hasErrors = true
    }
    if (isBundled && missing.length > 0) {
      console.error(
        `[FAIL] ${dirName}/${file} (bundled): ${missing.length} missing keys: ${missing.slice(0, 10).join(', ')}`
      )
      hasErrors = true
    }
  }

  if (updateRegistry && !hasErrors) {
    registry.canonicalKeys = enKeys.length
    registry.updatedAt = new Date().toISOString().slice(0, 10)
    writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
  }

  console.log(`\nSleepBanana ${label} i18n Validation (${dirName}/):`)
  for (const row of summaryRows) {
    const tag = row.bundled ? 'bundled  ' : 'community'
    console.log(
      `  ${row.code.padEnd(6)} ${row.name.padEnd(18)} [${tag}]  ${String(row.pct).padStart(3)}% (${row.translatedKeys}/${enKeys.length} keys)`
    )
  }
  return { hasErrors, count: summaryRows.length, canonical: enKeys.length }
}

function validateHelpPacks() {
  const helpDir = resolve(repoRoot, 'help')
  const enPath = resolve(helpDir, 'en.json')
  const registryPath = resolve(helpDir, 'registry.json')
  if (!existsSync(enPath) || !existsSync(registryPath)) {
    return { hasErrors: false, count: 0, canonical: 0 }
  }

  const enPack = JSON.parse(readFileSync(enPath, 'utf8'))
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'))
  const registryEntries = Array.isArray(registry.locales) ? registry.locales : []
  const registryMap = new Map(registryEntries.map((l) => [l.code, l]))

  const enDocs = enPack.docs ?? {}
  const enDocIds = Object.keys(enDocs)
  const enCategories = Object.keys(enPack.categoryLabels ?? {})
  const enQuickCount = Array.isArray(enPack.quickQuestions) ? enPack.quickQuestions.length : 0

  const TYPOGRAPHIC_DASH_RE = /[‒–—―]/
  const PRIVATE_OR_INTERNAL_RE =
    /github\.com\/traylinx|\b(jevvel|orca|makakoo|product studio|developer mode)\b|\bv1\.2\.\d{2,}\b/i
  const A5_DOC_IDS = new Set([
    'peer-data',
    'sleepbanana-mail',
    'sleepbanana-chat',
    'sleepbanana-files',
    'calls-voice',
  ])
  const A5_FORBIDDEN_RE =
    /\b(encrypt\w*|end-to-end|post-quantum|storage peers|post-quantique)\b|ende-zu-ende|de extremo a extremo|bout en bout|ponta a ponta|koniec-koniec|od końca do końca|端到端|エンドツーエンド|종단간|종단 간|量子後|耐量子|후양자/i
  const HELP_LINK_RE = /\]\(#help\/([a-z0-9-]+)\)/g
  const H2_RE = /^## /gm

  const files = readdirSync(helpDir)
    .filter((f) => f.endsWith('.json') && f !== 'registry.json')
    .sort()

  let hasErrors = false
  const summaryRows = []

  for (const file of files) {
    const code = file.replace(/\.json$/, '')
    const pack = JSON.parse(readFileSync(resolve(helpDir, file), 'utf8'))
    const regEntry = registryMap.get(code)
    if (!regEntry) {
      console.error(`[FAIL] help/${file}: locale "${code}" is missing from help/registry.json`)
      hasErrors = true
    }
    const isBundled = Boolean(regEntry?.bundled)
    if (pack.schemaVersion !== 1 || pack.locale !== code) {
      console.error(`[FAIL] help/${file}: invalid schemaVersion or locale`)
      hasErrors = true
    }
    for (const cat of enCategories) {
      const val = pack.categoryLabels?.[cat]
      if (isBundled && (typeof val !== 'string' || !val.trim())) {
        console.error(`[FAIL] help/${file}: missing categoryLabels.${cat}`)
        hasErrors = true
      } else if (typeof val === 'string' && TYPOGRAPHIC_DASH_RE.test(val)) {
        console.error(`[FAIL] help/${file}: typographic dash in categoryLabels.${cat}`)
        hasErrors = true
      }
    }
    if (isBundled && (!Array.isArray(pack.quickQuestions) || pack.quickQuestions.length !== enQuickCount)) {
      console.error(`[FAIL] help/${file}: quickQuestions must have ${enQuickCount} entries`)
      hasErrors = true
    }

    const docsObj = pack.docs ?? {}
    let translatedDocs = 0
    for (const extraId of Object.keys(docsObj)) {
      if (!(extraId in enDocs)) {
        console.error(`[FAIL] help/${file}: unknown doc id "${extraId}"`)
        hasErrors = true
      }
    }

    for (const docId of enDocIds) {
      const enDoc = enDocs[docId]
      const tr = docsObj[docId]
      if (!tr) {
        if (isBundled) {
          console.error(`[FAIL] help/${file}: missing bundled doc "${docId}"`)
          hasErrors = true
        }
        continue
      }
      if (tr.sourceHash !== enDoc.sourceHash) {
        if (isBundled) {
          console.error(`[FAIL] help/${file}/${docId}: sourceHash mismatch (${tr.sourceHash} !== ${enDoc.sourceHash})`)
          hasErrors = true
        }
        continue
      }
      translatedDocs += 1

      const serialized = JSON.stringify({ id: docId, title: tr.title ?? '', body: tr.body ?? '' })
      const utf8Bytes = Buffer.byteLength(serialized, 'utf8')
      if (serialized.length > 6000 || utf8Bytes > 6000) {
        console.error(`[FAIL] help/${file}/${docId}: size ${serialized.length} chars / ${utf8Bytes}B exceeds 6000`)
        hasErrors = true
      }
      const enH2 = (enDoc.body.match(H2_RE) ?? []).length
      const trH2 = ((tr.body ?? '').match(H2_RE) ?? []).length
      if (enH2 !== trH2) {
        console.error(`[FAIL] help/${file}/${docId}: H2 count mismatch (${trH2} !== ${enH2})`)
        hasErrors = true
      }
      const enLinks = [...enDoc.body.matchAll(HELP_LINK_RE)].map((m) => m[1]).sort().join(',')
      const trLinks = [...(tr.body ?? '').matchAll(HELP_LINK_RE)].map((m) => m[1]).sort().join(',')
      if (enLinks !== trLinks) {
        console.error(`[FAIL] help/${file}/${docId}: #help/ links mismatch`)
        hasErrors = true
      }
      const strings = [tr.title ?? '', tr.badge ?? '', tr.summary ?? '', tr.body ?? '', ...(tr.keywords ?? [])]
      if (enDoc.media) {
        for (const mediaId of Object.keys(enDoc.media)) {
          const tm = tr.media?.[mediaId]
          if (isBundled && (!tm || typeof tm.alt !== 'string' || !tm.alt.trim())) {
            console.error(`[FAIL] help/${file}/${docId}: missing media.${mediaId}.alt`)
            hasErrors = true
          } else if (tm) {
            strings.push(tm.alt ?? '', tm.caption ?? '')
          }
        }
      }
      for (const s of strings) {
        if (TYPOGRAPHIC_DASH_RE.test(s)) {
          console.error(`[FAIL] help/${file}/${docId}: typographic dash detected`)
          hasErrors = true
          break
        }
        const priv = s.match(PRIVATE_OR_INTERNAL_RE)
        if (priv) {
          console.error(`[FAIL] help/${file}/${docId}: forbidden token "${priv[0]}"`)
          hasErrors = true
          break
        }
        if (A5_DOC_IDS.has(docId)) {
          const a5 = s.match(A5_FORBIDDEN_RE)
          if (a5) {
            console.error(`[FAIL] help/${file}/${docId}: A5-restricted term "${a5[0]}"`)
            hasErrors = true
            break
          }
        }
      }
    }

    const coveragePct = enDocIds.length > 0 ? Math.round((translatedDocs / enDocIds.length) * 100) : 0
    summaryRows.push({
      code,
      name: regEntry?.nativeName ?? code,
      pct: coveragePct,
      translatedDocs,
      bundled: isBundled,
    })
    if (regEntry && updateRegistry) {
      regEntry.file = `help/${file}`
      regEntry.coveragePct = coveragePct
      regEntry.translatedDocs = translatedDocs
    }
  }

  if (updateRegistry && !hasErrors) {
    registry.canonicalDocs = enDocIds.length
    registry.updatedAt = new Date().toISOString().slice(0, 10)
    writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
  }

  console.log('\nSleepBanana Help i18n Validation (help/):')
  for (const row of summaryRows) {
    const tag = row.bundled ? 'bundled  ' : 'community'
    console.log(
      `  ${row.code.padEnd(6)} ${row.name.padEnd(18)} [${tag}]  ${String(row.pct).padStart(3)}% (${row.translatedDocs}/${enDocIds.length} docs)`
    )
  }
  return { hasErrors, count: summaryRows.length, canonical: enDocIds.length }
}

const ext = validateExtensionPacks()
const desk = validateNestedPacks('desktop', 'Desktop')
const mob = validateNestedPacks('mobile', 'Mobile')
const help = validateHelpPacks()

if (ext.hasErrors || desk.hasErrors || mob.hasErrors || help.hasErrors) {
  console.error('\nValidation FAILED.')
  process.exit(1)
}
console.log(
  `\nPASS: ${ext.count} Extension pack(s) (${ext.canonical} keys) + ${desk.count} Desktop pack(s) (${desk.canonical} keys) + ${mob.count} Mobile pack(s) (${mob.canonical} keys) + ${help.count} Help pack(s) (${help.canonical} docs) validated.`
)

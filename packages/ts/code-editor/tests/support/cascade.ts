/**
 * Which mounted rule wins an element's background: a small CSS cascade over
 * the rules CodeMirror's style-mod writes into the document.
 *
 * jsdom keeps the rules but resolves no cascade worth trusting (and drops
 * values such as `color-mix()` it cannot parse), so the rules are read as text
 * from the `<style>` tags, matched with `Element.matches`, and ranked by
 * specificity then source order, which is all the cascade CodeMirror's themes
 * rely on. Pseudo-element selectors (`::selection`) are skipped: no element
 * matches them.
 */

export interface Rule {
  selectors: string[]
  declarations: Map<string, string>
}

/** Split `text` on `sep` at paren depth 0. */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === sep && depth === 0) {
      out.push(text.slice(start, i))
      start = i + 1
    }
  }
  out.push(text.slice(start))
  return out.map((s) => s.trim()).filter(Boolean)
}

/** Top-level `prelude { body }` blocks; at-rules (`@keyframes`, `@media`) are skipped. */
export function parseRules(css: string): Rule[] {
  const rules: Rule[] = []
  let depth = 0
  let preludeStart = 0
  let bodyStart = 0
  let prelude = ''
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '{') {
      if (depth === 0) {
        prelude = css.slice(preludeStart, i).trim()
        bodyStart = i + 1
      }
      depth++
    } else if (c === '}') {
      depth--
      if (depth === 0) {
        if (!prelude.startsWith('@')) {
          const declarations = new Map<string, string>()
          for (const decl of splitTop(css.slice(bodyStart, i), ';')) {
            const colon = decl.indexOf(':')
            if (colon > 0)
              declarations.set(decl.slice(0, colon).trim(), decl.slice(colon + 1).trim())
          }
          rules.push({ selectors: splitTop(prelude, ','), declarations })
        }
        preludeStart = i + 1
      }
    }
  }
  return rules
}

/** [ids, classes/attributes/pseudo-classes, types/pseudo-elements] for a simple selector list entry. */
function specificity(selector: string): [number, number, number] {
  const a = (selector.match(/#[\w-]+/g) ?? []).length
  const b =
    (selector.match(/\.[^\s.#>+~:[]+/g) ?? []).length +
    (selector.match(/\[[^\]]*\]/g) ?? []).length +
    (selector.match(/(^|[^:]):[\w-]+/g) ?? []).length
  const c = (selector.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length
  return [a, b, c]
}

function compare(x: [number, number, number], y: [number, number, number]): number {
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/**
 * The background colour the cascade gives `el`: the `background-color` (or
 * `background` shorthand) of the matching rule with the highest specificity,
 * the later one on a tie. `null` when no rule sets one.
 */
export function winningBackground(el: Element): string | null {
  return winningValue(el, ['background-color', 'background'])
}

/** The value the cascade gives `el` for the first of `properties` that a rule sets, as above. */
export function winningValue(el: Element, properties: readonly string[]): string | null {
  const css = [...el.ownerDocument.querySelectorAll('style')].map((s) => s.textContent).join('\n')
  let best: { spec: [number, number, number]; value: string } | null = null
  for (const rule of parseRules(css)) {
    const property = properties.find((name) => rule.declarations.has(name))
    const value = property && rule.declarations.get(property)
    if (value === undefined) continue
    for (const selector of rule.selectors) {
      if (selector.includes('::')) continue
      let matches = false
      try {
        matches = el.matches(selector)
      } catch {
        continue
      }
      if (!matches) continue
      const spec = specificity(selector)
      if (!best || compare(spec, best.spec) >= 0) best = { spec, value }
    }
  }
  return best?.value ?? null
}

/**
 * `value` with every outermost `var(--…, fallback)` replaced by an OPAQUE
 * colour, the worst case a token can resolve to. What is left shows whether the wash stays see-through.
 */
export function withOpaqueTokens(value: string): string {
  let out = ''
  let i = 0
  while (i < value.length) {
    if (value.startsWith('var(', i)) {
      let depth = 0
      let j = i
      for (; j < value.length; j++) {
        if (value[j] === '(') depth++
        else if (value[j] === ')' && --depth === 0) break
      }
      out += '#ededf1'
      i = j + 1
    } else {
      out += value[i++]
    }
  }
  return out
}

/**
 * True when `value` is a mix against `transparent` at under 100%, whatever its
 * tokens resolve to: a line wash drawSelection's layer can show through.
 */
export function isTranslucentWash(value: string | null): boolean {
  if (value === null) return false
  const match = /^color-mix\(in srgb, .+ (\d+(?:\.\d+)?)%, transparent\)$/.exec(
    withOpaqueTokens(value),
  )
  return match !== null && Number(match[1]) < 100
}

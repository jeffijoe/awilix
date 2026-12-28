/**
 * Token type.
 */
export type TokenType =
  | 'ident'
  | '('
  | ')'
  | ','
  | '='
  | '*'
  | 'function'
  | 'class'
  | 'destructuring'
  | 'EOF'

/**
 * Lexer Token.
 */
export interface Token {
  type: TokenType
  value?: string
}

/**
 * Flags that can be passed to the tokenizer to toggle certain things.
 */
export const TokenizerFlags = {
  None: 0,
  /**
   * If this is set, the tokenizer will not attempt to be smart about skipping expressions.
   */
  Dumb: 1,
  /**
   * If this is set, the tokenizer will report an opening brace or bracket at the start of a parameter.
   */
  ParameterStart: 2,
} as const

export type TokenizerFlags =
  (typeof TokenizerFlags)[keyof typeof TokenizerFlags]

/**
 * Creates a tokenizer for the specified source.
 *
 * @param source
 */
export function createTokenizer(source: string) {
  const end = source.length
  let pos: number = 0
  let type: TokenType = 'EOF'
  let value: string = ''
  let flags: TokenizerFlags = TokenizerFlags.None
  // These are used to greedily skip as much as possible.
  // Whenever we reach a paren, we increment these.
  let parenLeft = 0
  let parenRight = 0

  return {
    next,
    done,
  }

  /**
   * Advances the tokenizer and returns the next token.
   */
  function next(nextFlags: TokenizerFlags = TokenizerFlags.None): Token {
    flags = nextFlags
    advance()
    return createToken()
  }

  /**
   * Advances the tokenizer state.
   */
  function advance() {
    value = ''
    type = 'EOF'

    while (true) {
      if (pos >= end) {
        return (type = 'EOF')
      }

      const ch = source.charAt(pos)
      // Whitespace is irrelevant
      if (isWhiteSpace(ch)) {
        pos++
        continue
      }

      switch (ch) {
        case '(':
          pos++
          parenLeft++
          return (type = ch)
        case ')':
          pos++
          parenRight++
          return (type = ch)
        case '*':
          pos++
          return (type = ch)
        case ',':
          pos++
          return (type = ch)
        case '{':
        case '[':
          pos++
          // If we're currently parsing the start of a parameter,
          // any brace or bracket indicates a destructuring pattern.
          if ((flags & TokenizerFlags.ParameterStart) !== 0) {
            return (type = 'destructuring')
          }
          break
        case '=':
          pos++
          if ((flags & TokenizerFlags.Dumb) === 0) {
            // Not in dumb-mode, so attempt to skip.
            skipExpression()
          }
          // We need to know that there's a default value so we can
          // skip it if it does not exist when resolving.
          return (type = ch)
        case '/': {
          pos++
          const nextCh = source.charAt(pos)
          if (nextCh === '/') {
            skipUntil((c) => c === '\n', true)
            pos++
          }
          if (nextCh === '*') {
            skipUntil((c) => {
              const closing = source.charAt(pos + 1)
              return c === '*' && closing === '/'
            }, true)
            pos++
          }
          break
        }
        case "'":
        case '"':
        case '`': {
          // A quote with no closing quote is not a string (e.g. the `"` in
          // the regex `/"/`), so only skip that one character.
          if (!isClosedString()) {
            pos++
            break
          }
          // Skip strings so their contents (e.g. `'src/**/*.js'` or
          // `"constructor(x)"` in a class body) are not read as code.
          const start = pos
          skipString()
          // A quoted method name like `'constructor'(a) {}` is still the
          // class constructor.
          if (
            ch !== '`' &&
            source.substring(start + 1, pos - 1) === 'constructor'
          ) {
            value = 'constructor'
            return (type = 'ident')
          }
          break
        }
        default:
          // Scans an identifier.
          if (isIdentifierStart(ch)) {
            scanIdentifier()
            return type
          }

          // Elegantly skip over tokens we don't care about.
          pos++
      }
    }
  }

  /**
   * Scans an identifier, given it's already been proven
   * we are ready to do so.
   */
  function scanIdentifier() {
    const identStart = source.charAt(pos)
    const start = ++pos
    while (isIdentifierPart(source.charAt(pos))) {
      pos++
    }
    value = '' + identStart + source.substring(start, pos)
    type = value === 'function' || value === 'class' ? value : 'ident'
    if (type !== 'ident') {
      value = ''
    }
    return value
  }

  /**
   * Skips everything until the next comma or the end of the parameter list.
   * Checks the parenthesis balance so we correctly skip function calls,
   * and the brace/bracket balance so we skip object and array literals.
   */
  function skipExpression() {
    let bracketDepth = 0
    // The previous significant character (or word), used to tell a regex
    // literal apart from a division operator: a `/` can only start a
    // regex where a value cannot precede it.
    let prev = '='
    let prevWord = ''
    while (pos < source.length) {
      const ch = source.charAt(pos)
      const isAtRoot = parenLeft === parenRight + 1 && bracketDepth === 0
      if (ch === ',' && isAtRoot) {
        return
      }
      if (isWhiteSpace(ch)) {
        pos++
        continue
      }
      if (isStringQuote(ch)) {
        skipString()
        prev = '"'
        prevWord = ''
        continue
      }
      if (ch === '/' && canStartRegex(prev, prevWord)) {
        skipRegex()
        prev = '/'
        prevWord = ''
        continue
      }
      if (ch === '{' || ch === '[') {
        bracketDepth++
      } else if (ch === '}' || ch === ']') {
        bracketDepth--
      } else if (ch === '(') {
        parenLeft++
      } else if (ch === ')') {
        parenRight++
        if (isAtRoot) {
          return
        }
      }
      if (isIdentifierPart(ch) && ch !== '.' && ch !== '?') {
        prevWord += ch
      } else {
        prevWord = ''
      }
      prev = ch
      pos++
    }
  }

  /**
   * Whether a `/` at the current position can start a regex literal,
   * given the previous significant character/word of the expression.
   * After a value (identifier, number, string, `)`, `]`, ...) a `/`
   * is division; after an operator or a keyword like `typeof` it
   * starts a regex.
   */
  function canStartRegex(prev: string, prevWord: string): boolean {
    if (prevWord) {
      return REGEX_PRECEDING_KEYWORDS.has(prevWord)
    }
    // `x++ / 2` and `x-- / 2` are divisions, not regexes, even though
    // the previous significant character is an operator.
    if (
      (prev === '+' || prev === '-') &&
      /[\w$\])]\s*(\+\+|--)\s*$/.test(source.slice(0, pos))
    ) {
      return false
    }
    return '=(:,[!&|?{};+-*%<>^~'.includes(prev)
  }

  /**
   * Skips a regex literal at the current position, including any
   * character class and flags, so delimiters inside it (e.g. the `)`
   * in `/)/` or the `,` in `/,/`) are not read as parameter syntax.
   * Comments are left to the caller: `//` and `/*` are not regexes.
   */
  function skipRegex() {
    const nextCh = source.charAt(pos + 1)
    if (nextCh === '/' || nextCh === '*') {
      pos++
      return
    }
    pos++ // opening slash
    let inClass = false
    while (pos < source.length) {
      const ch = source.charAt(pos)
      if (ch === '\\') {
        pos += 2
        continue
      }
      if (ch === '\n') {
        return
      }
      if (inClass) {
        if (ch === ']') {
          inClass = false
        }
        pos++
        continue
      }
      if (ch === '[') {
        inClass = true
        pos++
        // A `]` right after `[` or `[^` is a literal, not the closer.
        if (source.charAt(pos) === '^') {
          pos++
        }
        if (source.charAt(pos) === ']') {
          pos++
        }
        continue
      }
      pos++
      if (ch === '/') {
        break
      }
    }
    // Flags
    while (pos < source.length && /[a-z]/i.test(source.charAt(pos))) {
      pos++
    }
  }

  /**
   * Skips strings and whitespace until the predicate is true.
   *
   * @param callback stops skipping when this returns `true`.
   * @param dumb if `true`, does not skip whitespace and strings;
   * it only stops once the callback returns `true`.
   */
  function skipUntil(callback: (ch: string) => boolean, dumb = false) {
    while (pos < source.length) {
      const ch = source.charAt(pos)
      if (callback(ch)) {
        return
      }

      if (!dumb) {
        if (isWhiteSpace(ch)) {
          pos++
          continue
        }

        if (isStringQuote(ch)) {
          skipString()
          continue
        }
      }
      pos++
    }
  }

  /**
   * Given the current position is at a string quote, determines whether the
   * string is closed. Quoted strings must close on the same line.
   */
  function isClosedString() {
    const quote = source.charAt(pos)
    for (let i = pos + 1; i < end; i++) {
      const ch = source.charAt(i)
      if (ch === '\\') {
        i++
      } else if (ch === quote) {
        return true
      } else if (ch === '\n' && quote !== '`') {
        return false
      }
    }
    return false
  }

  /**
   * Given the current position is at a string quote, skips the entire string.
   */
  function skipString() {
    const quote = source.charAt(pos)
    pos++
    while (pos < source.length) {
      const ch = source.charAt(pos)
      // Consume escape sequences entirely (e.g. `\'`, `\\`) so neither an
      // escaped quote nor a literal backslash can affect string termination.
      if (ch === '\\') {
        pos += 2
        continue
      }

      if (ch === quote) {
        pos++
        return
      }

      // Template strings are a bit tougher, we want to skip the interpolated values.
      if (quote === '`') {
        const next = source.charAt(pos + 1)
        if (next === '$') {
          const afterDollar = source.charAt(pos + 2)
          if (afterDollar === '{') {
            // This is the start of an interpolation; skip the ${
            pos = pos + 2
            // Skip strings and whitespace until we reach the ending }.
            // This includes skipping nested interpolated strings. :D
            skipUntil((ch) => ch === '}')
          }
        }
      }

      pos++
    }
  }

  /**
   * Creates a token from the current state.
   */
  function createToken(): Token {
    if (value) {
      return { value, type }
    }
    return { type }
  }

  /**
   * Determines if we are done parsing.
   */
  function done() {
    return type === 'EOF'
  }
}

/**
 * Determines if the given character is a whitespace character.
 *
 * @param  {string}  ch
 * @return {boolean}
 */
function isWhiteSpace(ch: string): boolean {
  switch (ch) {
    case '\r':
    case '\n':
    case ' ':
      return true
  }
  return false
}

/**
 * Determines if the specified character is a string quote.
 * @param  {string}  ch
 * @return {boolean}
 */
function isStringQuote(ch: string): boolean {
  switch (ch) {
    case "'":
    case '"':
    case '`':
      return true
  }
  return false
}

// NOTE: I've added the `.` character, optionally prefixed by `?` so
// that member expression paths are seen as identifiers.
// This is so we don't get a constructor token for stuff
// like `MyClass.prototype?.constructor()`
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'instanceof',
  'yield',
  'await',
  'else',
  'do',
])

const IDENT_START_EXPR = /^[_$a-zA-Z\xA0-\uFFFF]$/
const IDENT_PART_EXPR = /^[?._$a-zA-Z0-9\xA0-\uFFFF]$/

/**
 * Determines if the character is a valid JS identifier start character.
 */
function isIdentifierStart(ch: string) {
  return IDENT_START_EXPR.test(ch)
}

/**
 * Determines if the character is a valid JS identifier start character.
 */
function isIdentifierPart(ch: string) {
  return IDENT_PART_EXPR.test(ch)
}

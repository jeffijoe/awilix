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
        case '/':
          if (!skipComment()) {
            pos++
          }
          break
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
    skipUntil((ch) => {
      const isAtRoot = parenLeft === parenRight + 1 && bracketDepth === 0
      if (ch === ',' && isAtRoot) {
        return true
      }

      if (ch === '{' || ch === '[') {
        bracketDepth++
        return false
      }

      if (ch === '}' || ch === ']') {
        bracketDepth--
        return false
      }

      if (ch === '(') {
        parenLeft++
        return false
      }

      if (ch === ')') {
        parenRight++
        if (isAtRoot) {
          return true
        }
      }

      return false
    })
  }

  /**
   * Skips strings, comments, regular expressions and whitespace until the
   * predicate is true.
   *
   * @param callback stops skipping when this returns `true`.
   */
  function skipUntil(callback: (ch: string) => boolean) {
    // The last character that was not whitespace or part of a comment.
    let last = ''
    while (pos < source.length) {
      const ch = source.charAt(pos)
      if (callback(ch)) {
        return
      }

      if (isWhiteSpace(ch)) {
        pos++
        continue
      }

      if (ch === '/' && (skipComment() || skipRegExp(last))) {
        continue
      }

      last = ch
      if (isStringQuote(ch)) {
        skipString()
        continue
      }
      pos++
    }
  }

  /**
   * Skips the comment at the current position, if there is one.
   */
  function skipComment(): boolean {
    const isLine = source.startsWith('//', pos)
    if (!isLine && !source.startsWith('/*', pos)) {
      return false
    }

    const close = isLine ? '\n' : '*/'
    const index = source.indexOf(close, pos + 2)
    pos = index === -1 ? end : index + close.length
    return true
  }

  /**
   * Skips the regular expression at the current position, if there is one.
   *
   * @param last the character before it, which tells it apart from a division.
   */
  function skipRegExp(last: string): boolean {
    REGEXP_EXPR.lastIndex = pos
    if (!BEFORE_REGEXP_EXPR.test(last) || !REGEXP_EXPR.test(source)) {
      return false
    }

    pos = REGEXP_EXPR.lastIndex
    return true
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
const IDENT_START_EXPR = /^[_$a-zA-Z\xA0-\uFFFF]$/
const IDENT_PART_EXPR = /^[?._$a-zA-Z0-9\xA0-\uFFFF]$/

// A regular expression literal. A `/` in a character class does not end it.
const REGEXP_EXPR = /\/(?:[^\\/[\n]|\\.|\[(?:[^\\\]\n]|\\.)*\])+\//y
// What can come before one. After anything else, a `/` is a division.
const BEFORE_REGEXP_EXPR = /^$|[=([{,:;?&|!>]/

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

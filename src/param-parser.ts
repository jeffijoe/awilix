import {
  type Token,
  createTokenizer,
  TokenizerFlags,
} from './function-tokenizer.ts'

/**
 * Return value used for detecting a destructured parameter which
 * `CLASSIC` mode disallows.
 */
export const DESTRUCTURED_PARAMETER = Symbol('Destructured parameter')

/**
 * A parameter for a function.
 */
export interface Parameter {
  /**
   * Parameter name.
   */
  name: string
  /**
   * True if the parameter is optional.
   */
  optional: boolean
}

/*
 * Parses the parameter list of a function string, including ES6 class constructors.
 *
 * @param {string} source
 * The source of a function to extract the parameter list from
 *
 * Returns the parameters, `null` for a class without a constructor, or
 * `DESTRUCTURED_PARAMETER` when the signature uses a binding pattern.
 */
export function parseParameterList(
  source: string,
): Array<Parameter> | typeof DESTRUCTURED_PARAMETER | null {
  const { next: _next, done } = createTokenizer(source)
  const params: Array<Parameter> = []

  let t: Token = null!
  nextToken()
  while (!done()) {
    switch (t.type) {
      case 'class': {
        const foundConstructor = advanceToConstructor()
        // If we didn't find a constructor token, then we know that there
        // are no dependencies in the defined class.
        if (!foundConstructor) {
          return null
        }

        break
      }
      case 'function': {
        let next = nextToken()
        if (next.type === '*') {
          // Generator star. Skip it.
          next = nextToken()
        }
        if (next.type === 'ident') {
          // This is the function name. Skip it.
          nextToken()
        }
        break
      }
      case '(': {
        const result = parseParams()
        if (result === DESTRUCTURED_PARAMETER) {
          return result
        }
        break
      }
      case ')':
        // We're now out of the parameter list.
        return params

      // A leading identifier can be a method name, the single
      // parameter of a paren-less arrow function, or the async keyword.
      // Look at the next token to distinguish between them.
      // This path won't be hit if we've already identified the `(` token.
      case 'ident': {
        const param = { name: t.value!, optional: false }
        const next = nextToken(TokenizerFlags.Dumb)
        // A method, e.g. `foo(bar) {}`, where the identifier is its name.
        if (next.type === '(') {
          break
        }
        // Skip the async keyword unless it's the parameter itself,
        // e.g. `async => ...`.
        if (param.name === 'async' && next.type !== '=') {
          break
        }
        params.push(param)
        return params
      }
      default:
        throw unexpected()
    }
  }

  return params

  /**
   * After having been placed within the parameter list of
   * a function, parses the parameters.
   */
  function parseParams() {
    // Current token is a left-paren
    let param: Parameter = { name: '', optional: false }
    while (true) {
      const token = nextToken(
        t.type === '(' || t.type === ','
          ? TokenizerFlags.ParameterStart
          : TokenizerFlags.None,
      )
      switch (token.type) {
        case 'destructuring':
          return DESTRUCTURED_PARAMETER
        case 'ident':
          param.name = token.value!
          break
        case '=':
          param.optional = true
          break
        case ',':
          params.push(param)
          param = { name: '', optional: false }
          break
        case ')':
          if (param.name) {
            params.push(param)
          }
          return
        default:
          throw unexpected()
      }
    }
  }

  /**
   * Advances until we reach the constructor identifier followed by
   * a `(` token.
   *
   * @returns `true` if a constructor was found, `false` otherwise.
   */
  function advanceToConstructor() {
    while (!done()) {
      if (isConstructorToken()) {
        // Consume the token
        nextToken(TokenizerFlags.Dumb)

        // If the current token now isn't a `(`, then it wasn't the actual
        // constructor.
        if (t.type !== '(') {
          continue
        }

        return true
      }
      nextToken(TokenizerFlags.Dumb)
    }

    return false
  }

  /**
   * Determines if the current token represents a constructor, and the next token after it is a paren
   * @return {boolean}
   */
  function isConstructorToken(): boolean {
    return t.type === 'ident' && t.value === 'constructor'
  }

  /**
   * Advances the tokenizer and stores the previous token in history
   */
  function nextToken(flags: TokenizerFlags = TokenizerFlags.None) {
    t = _next(flags)
    return t
  }

  /**
   * Returns an error describing an unexpected token.
   */
  function unexpected() {
    return new SyntaxError(
      `Parsing parameter list, did not expect ${t.type} token`,
    )
  }
}

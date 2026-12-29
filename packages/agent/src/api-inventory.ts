import { posix } from 'node:path'
import ts from 'typescript'
import type { ApiBrief, ApiInventory, ApiRoute, SourceReader } from './api-brief.ts'
import { safeEndpoint, selectRoutes } from './api-brief.ts'

// Parse committed modules as data. Never import, transpile or run project code.
// Only follow relative modules and the conventional @/ alias to the source root.
type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction
type Route = Pick<ApiRoute, 'guards' | 'at'> & {
  path: string
  method: string
  handler: ts.Expression
  options?: ts.Expression | undefined
}
type Scope = { body: ts.Node; receiver: string; prefix: string; guards: string[] }
const reference =
  /(?:^|[._/-])(?:tests?|spec|fixtures?|harness|examples?|scripts?|cli)(?:[._/-]|$)/i
const identifier = (value: string) =>
  /^[a-z_$][\w$]{0,59}$/i.test(value) &&
  !/(?:[a-z0-9]{32}|\d{12}|(?:AKIA|ASIA)[A-Z0-9]{16}|github_pat_|gh[a-z]_)/i.test(value)
const location = (node: ts.Node) => {
  const file = node.getSourceFile()
  return file.fileName + ':' + (file.getLineAndCharacterOfPosition(node.getStart()).line + 1)
}
function walk(node: ts.Node, visit: (node: ts.Node) => void | false) {
  if (visit(node) !== false)
    ts.forEachChild(node, (child) => {
      walk(child, visit)
    })
}
function key(node?: ts.Node) {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)))
    return node.text
}
function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression
  return node
}
function fn(node?: ts.Node): node is Fn {
  return (
    !!node &&
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node))
  )
}
function field(node: ts.Node | undefined, name: string | RegExp) {
  if (!node || !ts.isObjectLiteralExpression(node)) return
  for (const prop of node.properties) {
    const label = key(prop.name)
    if (!label || !(typeof name === 'string' ? label === name : name.test(label))) continue
    if (ts.isPropertyAssignment(prop)) return unwrap(prop.initializer)
    if (ts.isShorthandPropertyAssignment(prop)) return prop.name
  }
}
function literal(node?: ts.Node) {
  if (node && ts.isStringLiteralLike(node)) return node.text
}

class Snapshot {
  readonly files = new Map<string, ts.SourceFile>()
  readonly names: Set<string>
  readonly read: SourceReader['read']
  readonly allowed: (name: string) => boolean
  readonly withheld = new Set<string>()
  readonly loaded = new Set<string>()
  unresolved = 0
  constructor(names: string[], read: SourceReader['read'], allowed: (name: string) => boolean) {
    this.names = new Set(names)
    this.read = read
    this.allowed = allowed
  }

  async load(names: string[]) {
    const wanted = [...new Set(names)].filter((name) => !this.loaded.has(name))
    if (!wanted.length) return
    const picked = wanted
      .filter((name) => {
        if (this.allowed(name)) return true
        this.withheld.add(name)
        return false
      })
      .slice(0, Math.min(400, Math.max(0, 600 - this.loaded.size)))
    for (const name of wanted) this.loaded.add(name)
    const files = picked.length ? await this.read(picked) : new Map<string, string>()
    for (const [name, source] of files) {
      this.files.set(name, ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true))
    }
    this.unresolved += wanted.filter((name) => this.allowed(name)).length - files.size
  }

  // Return only the declaration bound to this identifier, never a similarly
  // named function in an unrelated file or an unmounted route plugin.
  imported(id: ts.Identifier) {
    const file = id.getSourceFile()
    for (const stmt of file.statements) {
      if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue
      const clause = stmt.importClause
      const list = clause.namedBindings
      const member =
        list && ts.isNamedImports(list) && list.elements.find((item) => item.name.text === id.text)
      const name = member
        ? (member.propertyName ?? member.name).text
        : clause.name?.text === id.text
          ? 'default'
          : undefined
      if (!name) continue
      const from = literal(stmt.moduleSpecifier)
      if (!from || !/^(?:\.\.?\/|@\/)/.test(from)) return { external: true } as const
      const root = /^(?:.*?\/)?src(?=\/)/.exec(file.fileName)?.[0]
      const base = from.startsWith('@/')
        ? root && posix.join(root, from.slice(2))
        : posix.join(posix.dirname(file.fileName), from)
      if (!base || base.startsWith('..')) return
      const stem = base.replace(/\.[cm]?js$/, '')
      const path = [
        base,
        ...['.ts', '.mts', '.js', '.mjs', '/index.ts', '/index.js'].map((ext) => stem + ext),
      ].find((path) => this.names.has(path) && /\.[cm]?[jt]s$/.test(path))
      if (path) return { path, name }
    }
  }

  async resolve(node?: ts.Node): Promise<ts.Node | undefined> {
    if (!node || !ts.isIdentifier(node)) return node
    for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
      if (!ts.isBlock(scope)) continue
      for (const stmt of scope.statements) {
        if (!ts.isVariableStatement(stmt)) continue
        const value = stmt.declarationList.declarations.find(
          (d) => key(d.name) === node.text,
        )?.initializer
        if (value) return unwrap(value)
      }
    }
    const imported = this.imported(node)
    if (imported?.external) return
    if (imported) await this.load([imported.path])
    const file = imported ? this.files.get(imported.path) : node.getSourceFile()
    let name = imported?.name ?? node.text
    if (!file) return
    if (name === 'default') {
      const assignment = file.statements.find(ts.isExportAssignment)
      if (assignment && ts.isIdentifier(assignment.expression)) name = assignment.expression.text
    }
    for (const stmt of file.statements) {
      if (
        ts.isFunctionDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt)
      ) {
        if (
          name === key(stmt.name) ||
          (name === 'default' &&
            stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
        )
          return stmt
      }
      if (ts.isVariableStatement(stmt)) {
        const value = stmt.declarationList.declarations.find(
          (d) => key(d.name) === name,
        )?.initializer
        if (value) return unwrap(value)
      }
      if (name === 'default' && ts.isExportAssignment(stmt) && !ts.isIdentifier(stmt.expression))
        return stmt.expression
    }
  }
}

const hooks = ['onRequest', 'preValidation', 'preHandler']
function guardNames(node?: ts.Expression): string[] {
  if (!node) return []
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(guardNames).slice(0, 8)
  const ref = ts.isCallExpression(node) ? node.expression : node
  const name = key(ts.isPropertyAccessExpression(ref) ? ref.name : ref)
  return [name && identifier(name) ? name : 'inline hook']
}
function scopedCalls({ body, receiver }: Scope) {
  const calls: { method: string; call: ts.CallExpression }[] = []
  walk(body, (node) => {
    if (fn(node)) return false
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
    if (key(node.expression.expression) === receiver)
      calls.push({ method: node.expression.name.text, call: node })
  })
  return calls
}
async function scan(project: Snapshot, entries: string[], signal: AbortSignal) {
  const routes: Route[] = []
  const queue: Scope[] = []
  for (const name of entries) {
    const file = project.files.get(name)
    if (!file) continue
    walk(file, (node) => {
      if (
        !ts.isVariableDeclaration(node) ||
        !node.initializer ||
        !ts.isCallExpression(node.initializer)
      )
        return
      const receiver = key(node.name)
      if (!receiver || !/^[Ff]astify$/.test(key(node.initializer.expression) ?? '')) return
      const body = node.parent.parent.parent
      if (ts.isBlock(body) || ts.isSourceFile(body))
        queue.push({ body, receiver, prefix: '', guards: [] })
    })
  }
  const seen = new Set<string>()
  while (queue.length && seen.size < 600) {
    signal.throwIfAborted()
    const level = queue.splice(0, 600 - seen.size)
    const registrations: { target: ts.Expression; prefix: string; guards: string[] }[] = []
    const modules: string[] = []
    for (const scope of level) {
      const id =
        location(scope.body) + ':' + scope.body.pos + ' ' + scope.prefix + ' ' + scope.receiver
      if (seen.has(id)) continue
      seen.add(id)
      const calls = scopedCalls(scope)
      const guards = [...scope.guards]
      for (const { method, call } of calls) {
        if (method === 'addHook' && hooks.includes(literal(call.arguments[0]) ?? ''))
          guards.push(...guardNames(call.arguments[1]))
      }
      for (const { method, call } of calls) {
        if (!/^(?:get|post|put|patch|delete|head|options|all|route|register)$/.test(method))
          continue
        const [first, second, third] = call.arguments
        if (!first) continue
        if (method === 'register') {
          const imported = ts.isIdentifier(first) && project.imported(first)
          if (imported && imported.external) continue
          if (imported) modules.push(imported.path)
          const opts = await project.resolve(second)
          const mount = field(opts, 'prefix')
          const prefix = mount ? literal(await project.resolve(mount)) : ''
          if ((second && !opts) || prefix === undefined) {
            project.unresolved++
            continue
          }
          registrations.push({ target: first, prefix: scope.prefix + prefix, guards })
          continue
        }
        const long = method === 'route'
        const opts = await project.resolve(long ? first : third ? second : undefined)
        const handler = long ? field(opts, 'handler') : (third ?? second)
        const verb = long ? literal(field(opts, 'method'))?.toLowerCase() : method
        const own = literal(await project.resolve(long ? field(opts, 'url') : first))
        const path =
          (scope.prefix + (own === '/' ? '' : (own ?? ''))).replace(/\/{2,}/g, '/') || '/'
        if (
          !handler ||
          own === undefined ||
          !verb ||
          !/^(get|post|put|patch|delete|options|head|all)$/.test(verb) ||
          !/^\/[\w:/.*-]*$/.test(path) ||
          !safeEndpoint(path)
        ) {
          project.unresolved++
          continue
        }
        const local = hooks.flatMap((hook) => guardNames(field(opts, hook)))
        if (third && !opts) local.push('unresolved options')
        routes.push({
          method: verb.toUpperCase(),
          path,
          at: location(call),
          guards: [...new Set([...guards, ...local])],
          handler,
          options: opts && ts.isExpression(opts) ? opts : undefined,
        })
      }
    }
    await project.load(modules)
    for (const { target, prefix, guards } of registrations) {
      const plugin = await project.resolve(target)
      const receiver = fn(plugin) && key(plugin.parameters[0]?.name)
      if (receiver && plugin.body) queue.push({ body: plugin.body, receiver, prefix, guards })
      else project.unresolved++
    }
  }
  project.unresolved += queue.length
  return routes
}

// Summaries intentionally discard values, descriptions, examples, defaults,
// bodies and dynamic keys. Limit both recursion and the total work per route.
function fields(entries: (string | undefined)[]) {
  const names = entries.filter(Boolean)
  if (!names.length) return
  return '{ ' + names.slice(0, 24).join(', ') + (names.length > 24 ? ', …' : '') + ' }'
}
function returned(body: ts.Node) {
  const returns: ts.Expression[] = []
  if (ts.isExpression(body)) return [unwrap(body)]
  walk(body, (node) => {
    if (fn(node)) return false
    if (ts.isReturnStatement(node) && node.expression) returns.push(unwrap(node.expression))
  })
  return returns
}
function label(node: ts.Node | undefined) {
  const name = key(node)
  return name && identifier(name) ? name : undefined
}

// Read bounded integer controls only. Do not expose example values, strings,
// identifiers, or expressions used to calculate a default.
function integerQuery(schema?: ts.Node): ApiRoute['query'] {
  if (!schema) return
  type Integer = NonNullable<ApiRoute['query']>['integers'][number]
  const integers: Integer[] = []
  let node = schema
  for (
    let i = 0;
    i < 24 && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression);
    i++
  ) {
    const name = literal(node.arguments[0])
    let value = node.arguments[1]
    const method = node.expression.name.text
    node = node.expression.expression
    if (
      method !== 'prop' ||
      !name ||
      !/^(?:days|hours|months|weeks|limit|offset|page|page_?size|count|interval|range|size)$/i.test(
        name,
      )
    )
      continue
    const parameter: Integer = { name }
    for (
      let j = 0;
      j < 8 &&
      value &&
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression);
      j++
    ) {
      const op = value.expression.name.text
      const arg = value.arguments[0]
      if (op === 'integer') {
        integers.unshift(parameter)
        break
      }
      if (
        (op === 'minimum' || op === 'maximum' || op === 'default') &&
        parameter[op] === undefined &&
        arg &&
        ts.isNumericLiteral(arg) &&
        /^\d{1,6}$/.test(arg.text)
      )
        parameter[op] = Number(arg.text)
      value = value.expression.expression
    }
  }
  if (integers.length) return { at: location(schema), integers }
}

class Shapes {
  readonly project: Snapshot
  remaining = 240
  constructor(project: Snapshot) {
    this.project = project
  }

  async schema(node?: ts.Node, depth = 0): Promise<string | undefined> {
    if (!node || depth > 8 || --this.remaining < 0) return
    const value = await this.project.resolve(node)
    if (!value) return
    const props: [string, ts.Expression | undefined][] = []
    let current = value
    if (ts.isObjectLiteralExpression(value)) {
      const array = field(value, 'items')
      if (array) return '[' + ((await this.schema(array, depth + 1)) ?? '') + ']'
      const options = field(value, /^(?:oneOf|anyOf)$/)
      if (options && ts.isArrayLiteralExpression(options)) {
        for (const item of options.elements.slice(0, 6)) {
          const shape = await this.schema(item, depth + 1)
          if (shape) return shape
        }
      }
      const object = await this.project.resolve(field(value, 'properties'))
      if (object && ts.isObjectLiteralExpression(object))
        for (const prop of object.properties) {
          const name = label(prop.name)
          if (name) props.push([name, field(object, name)])
          if (props.length > 24) break
        }
    } else {
      while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
        const [arg, child] = current.arguments
        const method = current.expression.name.text
        const name = literal(arg)
        if (method === 'prop' && name && identifier(name)) props.unshift([name, child])
        if (method === 'items') return '[' + ((await this.schema(arg, depth + 1)) ?? '') + ']'
        current = current.expression.expression
      }
    }
    const parts: string[] = []
    for (const [name, child] of props.slice(0, 25)) {
      const shape = await this.schema(child, depth + 1)
      parts.push(name + (shape ? ': ' + shape : ''))
    }
    return fields(parts)
  }

  async type(node?: ts.TypeNode, depth = 0): Promise<string | undefined> {
    if (!node || depth > 4) return
    if (ts.isArrayTypeNode(node)) {
      const item = await this.type(node.elementType, depth + 1)
      return item && '[' + item + ']'
    }
    if (ts.isTypeLiteralNode(node)) return fields(node.members.map((m) => label(m.name)))
    if (!ts.isTypeReferenceNode(node)) return
    if (key(node.typeName) === 'Promise') return this.type(node.typeArguments?.[0], depth + 1)
    const ref = await this.project.resolve(node.typeName)
    if (ref && ts.isInterfaceDeclaration(ref)) return fields(ref.members.map((m) => label(m.name)))
    if (ref && ts.isTypeAliasDeclaration(ref)) return this.type(ref.type, depth + 1)
  }

  async value(expr: ts.Expression, depth = 0): Promise<string | undefined> {
    if (depth > 5 || --this.remaining < 0) return
    const node = unwrap(expr)
    if (ts.isObjectLiteralExpression(node)) {
      if (field(node, 'error') || field(node, 'statusCode')) return
      const parts: string[] = []
      for (const prop of node.properties.slice(0, 25)) {
        const name = label(prop.name)
        if (!name) {
          if (ts.isSpreadAssignment(prop)) parts.push('…')
          continue
        }
        const child = ts.isPropertyAssignment(prop)
          ? await this.value(prop.initializer, depth + 1)
          : undefined
        parts.push(name + (child ? ': ' + child : ''))
      }
      return fields(parts)
    }
    if (fn(node) && node.body) return this.handler(node, depth + 1)
    if (!ts.isCallExpression(node)) return
    const callee = node.expression
    const first = node.arguments[0]
    if (ts.isPropertyAccessExpression(callee) && first) {
      if (callee.name.text === 'send' && key(callee.expression) === 'reply')
        return this.value(first, depth + 1)
      if (callee.name.text === 'run' && fn(first)) return this.value(first, depth + 1)
      return
    }
    const target = await this.project.resolve(callee)
    if (!fn(target) || !target.body) return
    const shape = await this.handler(target, depth + 1)
    // A success wrapper may return its first argument or a callback result as data.
    if (!shape || !/\bdata(?=,| \})/.test(shape)) return shape
    const callback = node.arguments.findLast(fn)
    const inner = callback ?? first
    const data = inner && (await this.value(inner, depth + 1))
    return data ? shape.replace(/\bdata(?=,| \})/, () => 'data: ' + data) : shape
  }

  async handler(target: Fn, depth = 0): Promise<string | undefined> {
    if (!target.body || depth > 5) return
    const annotation = await this.type(target.type)
    if (annotation) return annotation
    for (const expr of returned(target.body).slice(-12).reverse()) {
      const shape = await this.value(expr, depth)
      if (shape) return shape
    }
  }

  // A factory can select a different result for each registered operation.
  // Follow only an exact literal branch, and keep this weaker evidence labelled.
  async branch(factory: ts.CallExpression) {
    const op = literal(factory.arguments[0])
    const target = await this.project.resolve(factory.expression)
    if (!op || !fn(target) || !target.body || !ts.isArrowFunction(target.body)) return
    const parameter = key(target.parameters[0]?.name)
    if (!parameter) return
    let match: ts.Statement | undefined
    let fallback: ts.Statement | undefined
    walk(target.body.body, (node) => {
      if (!ts.isIfStatement(node) || !ts.isBinaryExpression(node.expression)) return
      const { left, right, operatorToken } = node.expression
      if (key(left) !== parameter || operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken)
        return
      if (literal(right) === op) match = node.thenStatement
      if (node.elseStatement && ts.isBlock(node.elseStatement)) fallback = node.elseStatement
    })
    if (!match && fallback) {
      // A handler may send a stream directly instead of returning an object.
      const calls: ts.Identifier[] = []
      walk(fallback, (node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          key(node.arguments[0]) === 'reply'
        )
          calls.push(node.expression)
      })
      for (let i = 0; i < Math.min(5, calls.length); i++) {
        const stream = await this.project.resolve(calls[i])
        if (!fn(stream) || !stream.body) continue
        let sse = false
        walk(stream.body, (child) => {
          if (
            ts.isCallExpression(child) &&
            ts.isIdentifier(child.expression) &&
            key(child.arguments[0]) === 'reply' &&
            calls.length < 5
          )
            calls.push(child.expression)
          if (
            ts.isPropertyAssignment(child) &&
            key(child.name)?.toLowerCase() === 'content-type' &&
            literal(child.initializer)?.startsWith('text/event-stream')
          )
            sse = true
        })
        if (sse) return 'Server-sent events'
      }
    }
    if (!match) return
    const expressions: ts.Expression[] = []
    walk(match, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        key(node.left) === 'result'
      )
        expressions.push(node.right)
    })
    if (expressions.length !== 1) return
    const value = expressions[0]!
    const shape = await this.value(value)
    if (shape) return shape
    if (ts.isCallExpression(value) && value.arguments[0] && ts.isCallExpression(value.arguments[0]))
      return this.value(value.arguments[0])
  }

  async route(route: Route): Promise<ApiRoute> {
    const { method, path, guards, at, options, handler } = route
    const info: ApiRoute = { route: method + ' ' + path, guards, at }
    if (fn(handler) && handler.body) {
      walk(handler.body, (node) => {
        if (
          ts.isIfStatement(node) &&
          ts.isThrowStatement(node.thenStatement) &&
          ts.isBinaryExpression(node.expression) &&
          node.expression.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
          ts.isPropertyAccessExpression(node.expression.left) &&
          node.expression.left.name.text === 'method' &&
          literal(node.expression.right) === 'cdp'
        )
          info.conditions = ['Requires a CDP connection']
      })
    }
    const schema = await this.project.resolve(field(options, 'schema'))
    const query = integerQuery(await this.project.resolve(field(schema, 'querystring')))
    if (query) info.query = query
    const response = await this.project.resolve(field(schema, 'response'))
    const declared = await this.schema(field(response, /^2(?:\d\d|xx)$/i))
    const handlerNode = await this.project.resolve(handler)
    const inferred =
      declared ?? (fn(handlerNode) ? await this.handler(handlerNode) : await this.value(handler))
    const shape = inferred ?? (ts.isCallExpression(handler) && (await this.branch(handler)))
    if (shape) {
      info.basis = declared ? 'response schema' : inferred ? 'handler' : 'handler branch'
      info.returns = shape.length > 420 ? shape.slice(0, 419) + '…' : shape
    }
    return info
  }
}

// Report separate observations, without interpreting a missing guard as
// proof of public access or a matching header as a successful web request.
async function bearerEvidence(project: Snapshot) {
  const files = [...project.names].filter((name) =>
    /(?:^|\/)src\/plugins\/auth\.ts$|(?:^|\/)(?:frontend|web)\/src\/(?:utils|services)\/api\.ts$/.test(
      name,
    ),
  )
  await project.load(files.slice(0, 8))
  const evidence: { guard?: string; webClient?: string } = {}
  for (const name of files) {
    const file = project.files.get(name)
    if (!file) continue
    walk(file, (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'decorate' &&
        literal(node.arguments[0]) === 'authenticate' &&
        node.arguments[1] &&
        fn(node.arguments[1])
      ) {
        walk(node.arguments[1], (child) => {
          if (
            ts.isCallExpression(child) &&
            key(child.expression) === 'extractBearerToken' &&
            child.arguments[0]?.getText() === 'request.headers.authorization'
          )
            evidence.guard = location(child)
        })
      }
      if (
        ts.isPropertyAssignment(node) &&
        key(node.name)?.toLowerCase() === 'authorization' &&
        ts.isTemplateExpression(node.initializer) &&
        node.initializer.head.text === 'Bearer ' &&
        /(?:frontend|web)\//.test(name)
      )
        evidence.webClient = location(node)
    })
  }
  if (evidence.guard || evidence.webClient) return evidence
}

export async function apiInventory(
  source: Pick<ApiInventory, 'repo' | 'sha' | 'committed' | 'reviewed'>,
  brief: ApiBrief,
  reader: SourceReader,
  allowed: (path: string) => boolean,
  signal: AbortSignal,
): Promise<ApiInventory | undefined> {
  const code = (path: string) => allowed(path) && !reference.test(path)
  const entries = (await reader.entries()).filter(code)
  if (!entries.length) return
  const project = new Snapshot(await reader.names(), reader.read, code)
  await project.load(entries)
  const all = await scan(project, entries, signal)
  if (!all.length) return
  const { selected, ...matches } = selectRoutes(brief, all)
  const routes: ApiRoute[] = []
  for (const route of selected.slice(0, 80)) {
    signal.throwIfAborted()
    routes.push(await new Shapes(project).route(route))
  }
  const authentication =
    routes.some((r) => r.guards.includes('authenticate')) && (await bearerEvidence(project))
  const omitted = selected.length - routes.length
  return {
    ...source,
    registered: all.length,
    files: new Set(all.map((r) => r.at.split(':')[0])).size,
    gaps: { withheldFiles: project.withheld.size, unresolved: project.unresolved },
    ...matches,
    routes,
    ...(authentication ? { authentication } : {}),
    ...(omitted ? { omitted } : {}),
  }
}

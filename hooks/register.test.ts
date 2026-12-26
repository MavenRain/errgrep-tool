import type { On, ProcessSpawnChunk, ProcessSpawnRequest, ProcessSpawnResult, ToolSpec } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const ARGV = ['/Users/oobi/.local/bin/langc', 'run', '/Users/oobi/Documents/errgrep-tool/runner.lang', 'main']

const SEARCH = { tool: 'mcp__errgrep__search', tool_use_id: 'toolu_search', pattern: 'a', paths: ['/p'] } as const
const FILES = { tool: 'mcp__errgrep__files', tool_use_id: 'toolu_files', paths: ['/p'] } as const
const EXTRACT = { tool: 'mcp__errgrep__extract', tool_use_id: 'toolu_extract', paths: ['/p/a'], end_line: 5 } as const

const STRINGS = { type: 'array', items: { type: 'string' } }
const PATHS = { ...STRINGS, minItems: 1, maxItems: 64 }
const FLAG = { type: 'boolean' }
const FROM_1 = { type: 'integer', minimum: 1 }
const UP_TO_100 = { type: 'integer', minimum: 0, maximum: 100 }
const UP_TO_2000 = { type: 'integer', minimum: 1, maximum: 2000 }
const FILTERS = { types: STRINGS, globs: STRINGS, hidden: FLAG, no_ignore: FLAG, max_depth: FROM_1 }

/** Stands in for the engine's spawn: records each request and plays one child. */
const playChild = (on: On, pieces: readonly ProcessSpawnChunk[], end: ProcessSpawnResult): ProcessSpawnRequest[] => {
  const requests: ProcessSpawnRequest[] = []

  on('process.spawn', async function* (_, e) {
    requests.push(e)
    yield* pieces

    return { value: end }
  })

  return requests
}

/** Collects what the plugin registers when a session starts. */
const collectSpecs = (on: On): ToolSpec[] => {
  const specs: ToolSpec[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => {
    specs.push(e)

    return { value: { tool: `mcp__errgrep__${e.name}` } }
  })

  return specs
}

/** A schema as plain data, without the description of each field. */
const bare = ({ inputSchema }: ToolSpec) =>
  JSON.parse(JSON.stringify(inputSchema, (key, value) => (key === 'description' ? undefined : value)))

test('registers three read-only tools, visible without ToolSearch', async ($, on) => {
  const specs = collectSpecs(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(specs.map(({ name, isDeferred, isReadOnly, runsCode }) => ({ name, isDeferred, isReadOnly, runsCode }))).toEqual([
    { name: 'search', isDeferred: false, isReadOnly: true, runsCode: undefined },
    { name: 'files', isDeferred: false, isReadOnly: true, runsCode: undefined },
    { name: 'extract', isDeferred: false, isReadOnly: true, runsCode: undefined },
  ])
  expect(specs.filter(({ description }) => /instead of Bash for errgrep.*Paths are absolute/.test(description))).toHaveLength(3)
})

test('the schemas are closed and give every field and limit', async ($, on) => {
  const specs = collectSpecs(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // The whole schema: anyOf, oneOf or allOf at the top would make the API refuse the tool.
  expect(specs.map(bare)).toEqual([
    {
      type: 'object',
      properties: {
        pattern: { type: 'string', minLength: 1 },
        paths: PATHS,
        fixed: FLAG,
        word: FLAG,
        invert: FLAG,
        case: { type: 'string', enum: ['sensitive', 'ignore', 'smart'] },
        show: { type: 'string', enum: ['lines', 'files', 'count', 'matches'] },
        context: UP_TO_100,
        before: UP_TO_100,
        after: UP_TO_100,
        ...FILTERS,
        max_per_file: FROM_1,
        limit: UP_TO_2000,
        max_columns: UP_TO_2000,
        max_file_bytes: FROM_1,
      },
      required: ['pattern', 'paths'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { paths: PATHS, ...FILTERS },
      required: ['paths'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        paths: PATHS,
        start_line: FROM_1,
        end_line: FROM_1,
        fields: { type: 'array', items: { type: 'integer' }, minItems: 1 },
        separator: { type: 'string', minLength: 1 },
        output_separator: { type: 'string' },
        pattern: { type: 'string', minLength: 1 },
        max_columns: UP_TO_2000,
      },
      required: ['paths'],
      additionalProperties: false,
    },
  ])
})

test('search and extract say that a pattern has no line break', async ($, on) => {
  const specs = collectSpecs(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const patterns = specs.map(({ inputSchema }) => JSON.stringify(inputSchema, ['properties', 'pattern', 'description']))
  expect(patterns.map(text => text.includes('No line break'))).toEqual([true, false, true])
})

test('search and files say that symbolic links in a folder are left out', async ($, on) => {
  const specs = collectSpecs(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(specs.map(({ description }) => description.includes('symbolic links'))).toEqual([true, true, false])
})

test('search says what its regex engine does not have', async ($, on) => {
  const specs = collectSpecs(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(specs.map(({ description }) => description.includes('no backreferences, \\p{L} or [[:digit:]]'))).toEqual([true, false, false])
})

test('search and files say how to write a glob with a folder', async ($, on) => {
  const specs = collectSpecs(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const globs = specs.map(({ inputSchema }) => JSON.stringify(inputSchema, ['properties', 'globs', 'description']))
  expect(globs.map(text => text.includes('**/src/*.ts, not src/*.ts'))).toEqual([true, true, false])
})

test('search starts the runner once, in the sandbox, with the input unchanged', async ($, on) => {
  const requests = playChild(on, [], { code: 0, signal: null })
  const input = {
    pattern: '-e $(id); "q" \\ \n',
    paths: ['/p/a b', '', 'na\u00efve \u{1F600}'],
    fixed: false,
    case: 'no such case',
    limit: 9999,
    cwd: '/not/an/option',
  }

  await $.tool.run({ tool: 'mcp__errgrep__search', tool_use_id: 'toolu_1', agentId: 'agent_1', ...input })

  // The whole request: no cwd and no env, so both are the engine's defaults.
  expect(requests).toEqual([{ argv: ARGV, input: JSON.stringify({ tool: 'search', input }), sandbox: true }])
})

test('files starts the same runner, named files', async ($, on) => {
  const requests = playChild(on, [], { code: 0, signal: null })

  await $.tool.run(FILES)

  expect(requests).toEqual([{ argv: ARGV, input: '{"tool":"files","input":{"paths":["/p"]}}', sandbox: true }])
})

test('extract starts the same runner, named extract', async ($, on) => {
  const requests = playChild(on, [], { code: 0, signal: null })

  await $.tool.run(EXTRACT)

  expect(requests).toEqual([
    { argv: ARGV, input: '{"tool":"extract","input":{"paths":["/p/a"],"end_line":5}}', sandbox: true },
  ])
})

test('exit 0 gives the whole of stdout as the result', async ($, on) => {
  playChild(
    on,
    [
      { stream: 'stdout', text: '/p/a:1:x\n--- err' },
      { stream: 'stderr', text: 'not shown' },
      { stream: 'stdout', text: 'ors\nno permission\n' },
    ],
    { code: 0, signal: null },
  )

  const ran = await $.tool.run(SEARCH)

  expect(ran.deny).toBeUndefined()
  expect(ran.result).toBe('/p/a:1:x\n--- errors\nno permission\n')
})

test('exit 2 gives stdout as an error', async ($, on) => {
  playChild(on, [{ stream: 'stdout', text: 'refused: paths must be absolute\n' }], { code: 2, signal: null })

  const ran = await $.tool.run(SEARCH)

  expect(ran.result).toBeUndefined()
  expect(ran.deny).toBe('refused: paths must be absolute\n')
})

test('exit 2 with no stdout is not an empty error', async ($, on) => {
  playChild(on, [{ stream: 'stderr', text: 'langc: IO: runner.lang' }], { code: 2, signal: null })

  expect((await $.tool.run(FILES)).deny).toBe('The errgrep runner exited with code 2.\nlangc: IO: runner.lang')
})

test('another code gives the code and the last 2000 characters of stderr', async ($, on) => {
  playChild(
    on,
    [
      { stream: 'stdout', text: 'not shown' },
      { stream: 'stderr', text: 'x'.repeat(3000) },
      { stream: 'stderr', text: 'langc: RUN_FUEL' },
    ],
    { code: 125, signal: null },
  )

  expect((await $.tool.run(EXTRACT)).deny).toBe(
    `The errgrep runner exited with code 125.\n${'x'.repeat(1985)}langc: RUN_FUEL`,
  )
})

test('a signal gives its name', async ($, on) => {
  playChild(on, [{ stream: 'stderr', text: 'last words' }], { code: null, signal: 'SIGKILL' })

  expect((await $.tool.run(SEARCH)).deny).toBe('The errgrep runner was stopped by SIGKILL.\nlast words')
})

test('a rejected spawn is an error, and nothing is started again', async ($, on) => {
  const requests: ProcessSpawnRequest[] = []
  // The kit has no engine beneath this hook. Record its rejection without depending on the kit's wording.
  let reason = ''
  on('process.spawn', async function* (_, e, next) {
    requests.push(e)
    try {
      return yield* next(e)
    } catch (error) {
      if (error instanceof Error) reason = error.message
      throw error
    }
  })

  const { deny } = await $.tool.run(SEARCH)
  expect(reason).toMatch(/^\S/)
  expect(deny).toBe(`The errgrep runner did not start, or it was cut off part way: ${reason}`)
  expect(requests.map(({ sandbox }) => sandbox)).toEqual([true])
})

import type { EngineInterface, Register, ToolCallInput, ToolCallResult } from 'claude-code'

const RUNNER = ['/Users/oobi/.local/bin/langc', 'run', '/Users/oobi/Documents/errgrep-tool/runner.lang', 'main']

const pathsOf = (what: string) => ({
  type: 'array',
  items: { type: 'string' },
  minItems: 1,
  maxItems: 64,
  description: `Absolute paths of ${what}.`,
})

/** The fields that choose files. search and files both have them. */
const filters = {
  types: {
    type: 'array',
    items: { type: 'string' },
    description: 'Type names, such as rs, py or md. c also takes h, ts also takes tsx. Any other name is an extension, without the dot.',
  },
  globs: {
    type: 'array',
    items: { type: 'string' },
    description: 'Globs: *.ts or **/src/*.ts, not src/*.ts. A leading ! excludes a name in each folder: !*.md or !node_modules. Give two globs for {a,b}, and do not write *a* or ?a.',
  },
  hidden: { type: 'boolean', description: 'Include hidden files. .git needs no_ignore too.' },
  no_ignore: { type: 'boolean', description: 'Include files that .gitignore excludes.' },
  max_depth: { type: 'integer', minimum: 1, description: 'Folder levels to go down.' },
}

/** search and extract both have it. */
const maxColumns = { type: 'integer', minimum: 1, maximum: 2000, description: 'Longer lines are cut. Default: 300.' }

/** Serves the three tools with one sandboxed process. All the logic is in runner.lang. */
const serve = async ($: EngineInterface, e: ToolCallInput): Promise<ToolCallResult> => {
  // The engine spreads the model's input beside its own four keys.
  const { tool, tool_use_id: _id, agentId: _agent, requestMeta: _meta, ...input } = e
  const request = JSON.stringify({ tool: tool.replace('mcp__errgrep__', ''), input })
  const out = { stdout: '', stderr: '' }

  try {
    // The only spawn. If the sandbox is off it rejects: never retry, never drop `sandbox`.
    const child = $.process.spawn({ argv: RUNNER, input: request, sandbox: true })
    for await (const { stream, text } of child) out[stream] += text
    const { code, signal } = await child.result
    const end = signal === null ? `exited with code ${code}` : `was stopped by ${signal}`

    return code === 0
      ? { result: out.stdout }
      : { deny: code === 2 && out.stdout !== '' ? out.stdout : `The errgrep runner ${end}.\n${out.stderr.slice(-2000)}` }
  } catch (error) {
    // The runner writes only when it ends, so a failed start and a run that was cut off look the same here.
    const why = error instanceof Error ? error.message : String(error)

    return { deny: `The errgrep runner did not start, or it was cut off part way: ${why}` }
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'search',
      description:
        'Search the contents of files. Use this instead of Bash for errgrep. The regex engine has classes, groups, |, {m,n}, lazy repeats, lookaround and (?i), but no backreferences, \\p{L} or [[:digit:]]. In a folder, symbolic links are left out. types, globs, hidden, no_ignore and max_depth act only in folders. Paths are absolute.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            minLength: 1,
            description: 'Regex, or plain text if fixed is true. No line break: the search goes line by line. Only ASCII counts when case is ignored and for word, \\w, \\W, \\b and \\s: no accented letters.',
          },
          paths: pathsOf('files or folders'),
          fixed: { type: 'boolean', description: 'Read the pattern as plain text.' },
          word: { type: 'boolean', description: 'Match whole words only.' },
          invert: { type: 'boolean', description: 'Show the lines that do not match. Not with show matches.' },
          case: {
            type: 'string',
            enum: ['sensitive', 'ignore', 'smart'],
            description: 'Default: sensitive. smart ignores case if the pattern has no capital letter.',
          },
          show: {
            type: 'string',
            enum: ['lines', 'files', 'count', 'matches'],
            description: 'Default: lines. files gives only paths, count a number for each file, matches only the matched text.',
          },
          context: {
            type: 'integer',
            minimum: 0,
            maximum: 100,
            description: 'Lines to show around each match. Only with show lines, like before and after.',
          },
          before: { type: 'integer', minimum: 0, maximum: 100, description: 'Lines before a match. Wins over context.' },
          after: { type: 'integer', minimum: 0, maximum: 100, description: 'Lines after a match. Wins over context.' },
          ...filters,
          max_per_file: {
            type: 'integer',
            minimum: 1,
            description: 'Most matches for each file. Not with show files or count.',
          },
          limit: { type: 'integer', minimum: 1, maximum: 2000, description: 'Most results in total. Default: 200.' },
          max_columns: { ...maxColumns, description: `${maxColumns.description} Not with show files or count.` },
          max_file_bytes: { type: 'integer', minimum: 1, description: 'Size limit for a file. Default: 2 MiB.' },
        },
        required: ['pattern', 'paths'],
        additionalProperties: false,
      },
      isDeferred: false,
      isReadOnly: true,
    })
    await $.tool.register({
      name: 'files',
      description:
        'List the files in folders, without symbolic links and those that .gitignore excludes. Use this instead of Bash for errgrep --files. Paths are absolute.',
      inputSchema: {
        type: 'object',
        properties: { paths: pathsOf('folders'), ...filters },
        required: ['paths'],
        additionalProperties: false,
      },
      isDeferred: false,
      isReadOnly: true,
    })
    await $.tool.register({
      name: 'extract',
      description:
        'Print a range of lines, or some fields of each line. Use this instead of Bash for errgrep --lines and --fields. Give at least one of start_line, end_line and fields. It cannot read a file over 2 MiB. Paths are absolute.',
      // The API refuses anyOf at the top of a schema, so the runner checks that one of the three is there.
      inputSchema: {
        type: 'object',
        properties: {
          paths: pathsOf('files'),
          start_line: { type: 'integer', minimum: 1, description: 'First line. Default: 1.' },
          end_line: {
            type: 'integer',
            minimum: 1,
            description: 'Last line, included. Not less than start_line. Default: the end of the file.',
          },
          fields: {
            type: 'array',
            items: { type: 'integer' },
            minItems: 1,
            description: 'Field numbers, at most 200: 1 is the first, -1 the last, 0 the whole line.',
          },
          separator: {
            type: 'string',
            minLength: 1,
            description: 'What divides the fields. Default: white space. Only with fields.',
          },
          output_separator: {
            type: 'string',
            description: 'What to print between fields. Default: a space. Only with fields.',
          },
          pattern: {
            type: 'string',
            minLength: 1,
            description: 'Regex. Only lines that match are used. No line break. Only ASCII counts for (?i), \\w, \\W, \\b and \\s: no accented letters.',
          },
          max_columns: maxColumns,
        },
        required: ['paths'],
        additionalProperties: false,
      },
      isDeferred: false,
      isReadOnly: true,
    })

    return next(e)
  })

  on('tool.run', { tool: 'mcp__errgrep__search' }, serve)
  on('tool.run', { tool: 'mcp__errgrep__files' }, serve)
  on('tool.run', { tool: 'mcp__errgrep__extract' }, serve)
}

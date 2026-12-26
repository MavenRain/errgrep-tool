# errgrep-tool

A Claude Code plugin with three tools, so that Claude can search files with errgrep without the Bash tool.

- `mcp__errgrep__search` searches the contents of files. Example: `{"pattern": "^def main", "paths": ["/Users/oobi/Documents/errgrep-tool"], "types": ["lang"], "max_columns": 60}`
- `mcp__errgrep__files` lists the files in folders. Example: `{"paths": ["/Users/oobi/Documents/errgrep-tool"], "types": ["lang"]}`
- `mcp__errgrep__extract` prints a range of lines, or some fields of each line. Example: `{"paths": ["/Users/oobi/Documents/errgrep-tool/try.lang"], "start_line": 1, "end_line": 2}`

`hooks/register.ts` (the loader) registers the tools, describes each field and starts one sandboxed process for each call. All other logic of the tools is in `runner.lang`.

Live test on 2026-12-25: in one `claude -p` session, Claude called the three tools five times. Each result was right, and one of them was a refused glob.

## What it needs

- [errgrep](https://github.com/MavenRain/errgrep) at `/Users/oobi/.local/bin/errgrep`. It lists folders with `fd`.
- `langc` of [errand-lang](https://github.com/MavenRain/errand-lang) at `/Users/oobi/.local/bin/langc`
- This folder at `/Users/oobi/Documents/errgrep-tool`
- For the gate only: `claude` at `/Users/oobi/.local/bin/claude`
- For the hook only: `bash-tool-first-guard` at `/Users/oobi/.claude/hooks/bash-tool-first-guard`

These paths are fixed in the loader, its test, `hooks/hooks.json`, `runner.lang`, `runner_test.lang`, `gate.lang` and `try.lang`. Change them for another machine.

## Install: read this first

The loader holds the only `sandbox: true`. A person or a script that can edit the loader can remove it, and the next load then runs programs on the host with no sandbox. Sandboxed commands can write in this folder. Thus:

- Install the loader as real files, in a folder below `~/.claude` that sandboxed commands cannot write.
- Do not install it as a link to this folder.
- Do not use `--plugin-dir` on this folder for daily work.
- After each change here, read the diff of the loader and of `hooks/hooks.json` before you copy them again. The command in `hooks/hooks.json` does not run in the sandbox.

`runner.lang` and `langc` stay in folders that a sandboxed script can write. That is accepted, because they run only in the sandbox.

If the sandbox is off or not available, the tools give an error and start nothing.

An install copies three files to `/Users/oobi/.claude/skills/errgrep` and nothing else: `hooks/register.ts`, `hooks/hooks.json` and `.claude-plugin/plugin.json`.

## The hook

The plugin also has a PreToolUse hook for Bash. It denies `errgrep` in Bash, and its message names the tool. Bash stays open for `errgrep` in these cases:

- The sandbox is off for that call.
- The command contains the text `[skip-disk]` or `[hard-handoff-override]`.
- The call comes from the agent type `claude-code-guide`, which has Bash but not these tools. If another agent type on your machine has Bash but not these tools, add its name to the command in `hooks/hooks.json`.

The guard looks only at the first word of the command: `errgrep`, `/Users/oobi/.local/bin/errgrep` or `~/.local/bin/errgrep`. For each other command it is silent, also for `cat FILE | errgrep x`. It does not test if a tool fits, so it denies `errgrep --help` too.

The hook starts `/Users/oobi/.claude/hooks/bash-tool-first-guard`. That program is not in this repo. Without it, the hook command ends with exit 127 and denies nothing. For another machine, keep only `"modules": ["./register.ts"]` in `hooks/hooks.json`.

## The result

- Normal: the output of errgrep, with no status line.
- Nothing found: `no matches`, `no files` or `no lines`. This is not an error.
- `--- cut`: only the first part of the output is shown. The line says how much, and how to narrow the call.
- `--- limit`: search stopped at `limit`.
- `--- errors`: messages of errgrep, for example for a path that does not exist. If errgrep also gave output, the result is still normal.
- `--- skipped`: named files that errgrep did not read.
- An error starts with `refused:`, `errgrep gave exit N`, `errgrep was stopped by signal N`, `errgrep could not be started` or `stopped`. If the runner itself fails, it starts with `The errgrep runner`.

## Limits

- Shown: 8,000 bytes of output, cut after a whole line, or inside the first line if that line alone is too long, and 2,000 bytes of errors.
- search gives 200 results if `limit` is absent, and at most 2,000.
- A line is cut at 300 columns if `max_columns` is absent, and at most at 2,000.
- errgrep has 120 s. A check for skipped files can add 10 s.
- Over 4 MiB of output or 1 MiB of errors, the result is an error.
- 1 to 64 paths, at most 200 types, 200 globs and 200 fields. A request has at most 32,768 bytes, all globs together at most 2,048 bytes, and a command at most 65,536 bytes.
- extract cannot read a file over 2 MiB. search can, with `max_file_bytes`.
- errgrep can run out of memory before it prints. Extract of a whole file worked with 40,000 lines of 7 letters and failed with 50,000. Two lines at the end of the same file worked. The error says how to narrow the call.

## What is refused

A regex is refused if errgrep would read a part of it in the wrong way with no message:

- Read as plain characters: for example `(a)\1`, `\p{L}`, `\x41`, `[[:digit:]]`, `\<`, `\>`, `a{,3}`, `a{,}`, a repeat with spaces such as `a{1, 2}`, and `&&`, `--` or `~~` in a set.
  - Write `[0-9]` or `\d` for a digit, and `\[` for a `[` in a set.
  - For `\<` and `\>`, write `<` and `>` for the characters, or `\b` for a word limit. For example, `Vec\<u8\>` becomes `Vec<u8>`.
  - Write `a{0,3}` for `a{,3}`, `a*` for `a{,}`, and `a{1,2}` for `a{1, 2}`. A plain `{` that looks like the start of a repeat is `\{`. Others, such as in `main() {`, need no `\`.
  - In a set, write `&`, `-` or `~` one time, and a `-` first or last.
- `(?i)` after the start acts on the whole pattern: write it only at the start, or `(?i:...)` for a part. `(?-i)` and `(?-i:...)` are refused, because they do not stop an option or a `(?i)` that ignores case. errgrep has no other flags.
- A number of more than 9 digits in a repeat. errgrep reads 2^64 or more as another number.
- `\n` fits nothing, because the search goes line by line. It can stand only in a set that starts with `[^`. Such a set never fits the end of a line.
- `\z` and `\Z` fit at the end of each line, not only at the end of the file: write `$`. `\A` is worse: `\Aabc` finds each line that starts with `abc` if the file starts with `abc`, and nothing in other files. Write `^`.

With `fixed`, the pattern is plain text and this rule does not apply.

Not refused: only ASCII counts when case is ignored, and for `word`, `\w`, `\W`, `\b` and `\s`. So `é` does not find `É`, and `\w` does not find `é`.

These are refused too:

- An unknown field, by its name.
- A path that is not absolute, is over 1,023 bytes, or has a line break or a NUL. A pipe or a device.
- In files, a path that is not a folder. In extract, a path that is not a file.
- An empty pattern, or one with a line break: the search goes line by line.
- An extension with a dot, such as `.rs`. An empty separator or list of fields.
- A glob of a form that is not in the list below.
- An option that errgrep would ignore:
  - `context`, `before` and `after` without show `lines`
  - `max_per_file` and `max_columns` with show `files` or `count`
  - `invert` with show `matches`
  - `types`, `globs`, `hidden`, `no_ignore` and `max_depth` if files are named and no path is a folder
  - `separator` and `output_separator` without `fields`
- In extract: none of `start_line`, `end_line` and `fields`, or an `end_line` less than `start_line`.

In `separator` and `output_separator`, errgrep reads the two characters `\t` as a tab.

## Types and globs

errgrep reads `types` as type names: `c` also takes `h`, `ts` also takes `mts`, `cts` and `tsx`, and `rust` is the same as `rs`. A name that errgrep does not know is an extension. Upper and lower case are the same in `types`, so that `ts` also takes `A.TS`. They are different in a glob.

These forms of a glob are accepted. All others are refused, because errgrep can read them in the wrong way and gives no message.

- `*.ts` or `test*.ts`: a file name, in each folder. A glob that starts with `*` has no other `*` and no `?`. A glob cannot start with `?`. If `hidden` is true, `*.ts` also takes `.a.ts`.
- `**/*.ts` or `**/a.ts`: the same. A `*` can stand only at the start, and a `?` is refused.
- `**/src/*.ts`: one or more folders, then a file name. It is compared with the whole path. Here `*` and `?` also fit a `/`, so that it takes the files in the folders below `src` too. `src` can also be a folder above the searched one.
- `!*.md` or `!**/*.md`: leaves out what the same glob without the `!` takes. It also leaves out the folders with such a name below the searched one, and all that is in them. A glob with `!` cannot hold a folder and a name, such as `!src/*.md`: write `!src` to leave out each folder `src`.

A name can hold `*`, `?` and sets of letters, digits and `_`, such as `[a-z0-9_]`. A set cannot start with `!`, and a range must go up: `[b-a]` is refused. A `?` or a set fits one byte, so that `é` needs `??`. A name cannot hold `{`, `}`, `\`, `**`, another `[`, `]` or `!`, or white space other than a space, and cannot be only dots. A glob cannot end with a space, and a `-` cannot stand at its start, or after its `!` or `**/`. Where a `?` can stand, write it for such a character. Give two globs for `{a,b}`.

## What errgrep leaves out

In a folder, `files` and `search` leave out symbolic links to files and to folders. There is no message. A link that you name in `paths` is read.

errgrep skips a file that is not UTF-8, has a NUL byte, or is over the size limit (2 MiB, or `max_file_bytes` in search), and gives no message. If such a file was named in `paths`, and there is more than one path or nothing was found, the result names it. If errgrep also gives an error, such as for a file that is not there, the result can leave that name out. If the skipped file is inside a folder, the result cannot tell.

In a folder, `search` also leaves out a file that it is not permitted to read, and gives no message. `files` gives the name of such a file. Both leave out all that is in a folder that they are not permitted to read, with no message.

In a folder, errgrep leaves out hidden files unless `hidden` is true, and files that `.gitignore`, `.ignore`, `.fdignore` or `.git/info/exclude` excludes unless `no_ignore` is true. It leaves out `.git` unless both are true.

`\w` and ignoring case know only the letters of ASCII: `\w` does not fit `é`, and `é` with `case` `ignore` does not find `É`.

errgrep lists a folder with `fd`. If `fd` is not there, fails or needs more than 15 s, errgrep lists the folder itself and gives no message. That list ends after 8 levels (12 at most, with `max_depth`), does not use `.gitignore`, and has no files from `.git`, `target`, `.lake`, `node_modules`, `_build` and `__pycache__`. There, a glob after `!` leaves out only files, not folders.

## Checks

- `langc run /Users/oobi/Documents/errgrep-tool/gate.lang main` runs every check: `langc check` and `langc fmt --check` on each program, the tests of the runner, `claude plugin validate` and `claude plugin test`. It exits 0 only if all of them pass. With a folder after `main`, it checks that copy.
- `langc run /Users/oobi/Documents/errgrep-tool/try.lang main JSON` sends one request to the runner, as the loader does. JSON is `{"tool": "search", "input": {...}}`.

The gate was tried on two copies with a changed text and on an empty folder. It failed each time, as it must.

Not tested: a cancel. After a cancel or a time limit, errgrep or a process that it started may go on for some time. They only read files.

## License

MIT OR Apache-2.0.

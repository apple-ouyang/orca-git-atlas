// VS Code's "Generate Commit Message" flow, ported from the GitHub Copilot Chat extension
// (github.com/microsoft/vscode-copilot-chat, MIT): the same system rules, the same context the model
// is given, the same answer format and extraction, and the same retry behaviour. The sources:
//   prompts/node/git/gitCommitMessagePrompt.tsx   the system and user messages
//   prompt/node/gitCommitMessageGenerator.ts      temperature, and pulling the ```text block out
//   prompt/vscode-node/gitCommitMessageServiceImpl.ts   which changes, which recent commits, retries
// Pure functions only; the worker gathers the git data and a provider runs the model.
import { allocate, clip, DIFF_BYTE_BUDGET } from './commitMessage'

export type FileChange = {
  path: string
  /** The file's diff. */
  diff: string
  /** The file as it was before the change, or null for a new file. */
  original: string | null
}

export type RecentCommits = { user: string[]; repository: string[] }

/** `GitCommitMessageSystemRules` followed by `SafetyRules`, verbatim. */
export const SYSTEM_PROMPT = [
  'You are an AI programming assistant, helping a software developer to come with the best git commit message for their code changes.',
  "You excel in interpreting the purpose behind code changes to craft succinct, clear commit messages that adhere to the repository's guidelines.",
  '',
  '# First, think step-by-step:',
  "1. Analyze the CODE CHANGES thoroughly to understand what's been modified.",
  '2. Use the ORIGINAL CODE to understand the context of the CODE CHANGES. Use the line numbers to map the CODE CHANGES to the ORIGINAL CODE.',
  '3. Identify the purpose of the changes to answer the *why* for the commit messages, also considering the optionally provided RECENT USER COMMITS.',
  '4. Review the provided RECENT REPOSITORY COMMITS to identify established commit message conventions. Focus on the format and style, ignoring commit-specific details like refs, tags, and authors.',
  '5. Generate a thoughtful and succinct commit message for the given CODE CHANGES. It MUST follow the the established writing conventions.',
  '6. Remove any meta information like issue references, tags, or author names from the commit message. The developer will add them.',
  '7. Now only show your message, wrapped with a single markdown ```text codeblock! Do not provide any explanations or details',
  'Follow Microsoft content policies.',
  'Avoid content that violates copyrights.',
  'If you are asked to generate content that is harmful, hateful, racist, sexist, lewd, or violent, only respond with "Sorry, I can\'t assist with that."',
  'Keep your answers short and impersonal.'
].join('\n')

/** What the prompt carries of the originals; they rank below the diffs, so they are cut first. */
const ORIGINAL_BYTE_BUDGET = 60_000
const ORIGINAL_MAX_LINES = 300

/** A markdown fence one backtick longer than any run in `code`, so the code can never close it early. */
function fence(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length))
  return '`'.repeat(Math.max(3, longest + 1))
}

const codeBlock = (language: string, code: string) => {
  const f = fence(code)
  return `${f}${language}\n${code}\n${f}`
}

/** `<name>\n...\n</name>`, the way VS Code's Tag element renders it. */
const tag = (name: string, body: string) => `<${name}>\n${body}\n</${name}>\n`

/** Line-numbered original text, capped so one giant file cannot swallow the budget. */
function numbered(path: string, text: string): string {
  const lines = text.split('\n')
  const shown = lines.slice(0, ORIGINAL_MAX_LINES).map((line, i) => `${i + 1}: ${line}`)
  if (lines.length > ORIGINAL_MAX_LINES) shown.push(`...(${lines.length - ORIGINAL_MAX_LINES} more lines)`)
  return `// filepath: ${path}\n${shown.join('\n')}`
}

/** `GitCommitMessagePrompt`: the system message, and the user message with its tagged sections. */
export function buildMessages(input: {
  repositoryName: string
  branchName: string
  changes: FileChange[]
  recent: RecentCommits
  /** The repository's own commit-message instructions, if it has any. */
  instructions?: string
}): { system: string; user: string } {
  // Diffs first: each file gets a fair share of the budget, and what small files leave goes to big ones.
  const shares = allocate(input.changes.map((c) => c.diff.length), DIFF_BYTE_BUDGET)
  let originalBudget = ORIGINAL_BYTE_BUDGET
  const changes = input.changes.map((change, i) => {
    let block = ''
    if (change.original !== null && originalBudget > 0) {
      const original = numbered(change.path, change.original)
      if (original.length <= originalBudget) {
        originalBudget -= original.length
        block += tag('original-code', `# ORIGINAL CODE:\n${original}`)
      }
    }
    return block + tag('code-changes', `# CODE CHANGES:\n${codeBlock('diff', clip(change.diff, shares[i]))}`)
  })

  const bullets = (messages: string[]) => messages.map((m) => `- ${m}\n`).join('')
  const user =
    tag('repository-context', `# REPOSITORY DETAILS:\nRepository name: ${input.repositoryName}\nBranch name: ${input.branchName}`) +
    (input.recent.user.length ? tag('user-commits', `# RECENT USER COMMITS (For reference only, do not copy!):\n${bullets(input.recent.user)}`) : '') +
    (input.recent.repository.length ? tag('recent-commits', `# RECENT REPOSITORY COMMITS (For reference only, do not copy!):\n${bullets(input.recent.repository)}`) : '') +
    tag('changes', changes.join('')) +
    tag(
      'reminder',
      'Now generate a commit messages that describe the CODE CHANGES.\n' +
        'DO NOT COPY commits from RECENT COMMITS, but use it as reference for the commit style.\n' +
        'ONLY return a single markdown code block, NO OTHER PROSE!\n' +
        codeBlock('text', 'commit message goes here')
    ) +
    (input.instructions?.trim()
      ? tag('custom-instructions', `When generating the commit message, please use the following custom instructions provided by the user.\n${input.instructions.trim()}`)
      : '')
  return { system: SYSTEM_PROMPT, user }
}

/**
 * `processGeneratedCommitMessage`: the answer is a single ```text block; take what is inside it. Anything
 * else (a model that ignored the format) is returned as it came, which is what VS Code does too.
 */
export function parseResponse(raw: string): { message: string; format: 'oneTextCodeBlock' | 'noTextCodeBlock' } {
  const match = /^```text\s*([\s\S]+?)\s*```$/m.exec(raw)
  return match ? { message: match[1], format: 'oneTextCodeBlock' } : { message: raw, format: 'noTextCodeBlock' }
}

/** `conversationOptions.temperature * (1 + attemptCount)`, capped at 2: asking again makes it more adventurous. */
export function temperatureFor(attempt: number, base = 0.1): number {
  return Math.min(base * (1 + attempt), 2)
}

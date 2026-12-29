import { z } from 'zod'
import { BUILTIN_SKILLS } from '@/lib/workflows/skills/builtin-skills'

const MAX_SKILL_CHARS = 8_000

/** Adapted from simstudioai/skills for the embedded CLI, using this version's command flags. */
const skills = [
  ...BUILTIN_SKILLS,
  {
    name: 'run-workflow',
    description: 'Test a saved workflow draft and verify the result.',
    content: `Find the workflow ID with workflows list --limit 20 and inspect workflows state get <workflowId> for triggers and inputs. Do not deploy just to test.
Use workflows run <workflowId> --dry --input <json> with representative input. This tests the saved draft and stubs writes, but reads, model calls and code (including remote sandbox network requests) can run for real. Use test resources. Without --dry, --draft sends writes and a plain run targets the active deployment.
Check runId, status, error, output and sideEffects (especially stubbed and unchecked). A queued run is not a success. After a timeout, inspect the existing run before retrying.`,
  },
  {
    name: 'table',
    description: 'Inspect a table schema and query rows.',
    content: `Find the table with tables list --limit 20. Read tables get <tableId> to confirm column names and types.
Use tables rows query <tableId> --limit 20 with --filter <json> and --sort <json> as needed. Follow nextCursor with --cursor for more rows. Verify exact row IDs before a requested change and read back the affected rows afterward.`,
  },
  {
    name: 'files',
    description: 'Find workspace files and read relevant text.',
    content: `Search names with files list --search <name> --limit 20 or literal contents with files search --query <text> --mode exact. Use --folder to narrow the search. An incomplete search cannot rule out a match.
Use the returned file ID with files read <fileId> --offset 1 --limit 100. Read only the lines needed and distinguish truncated or withheld content from an empty file.`,
  },
  {
    name: 'knowledge-base',
    description: 'Search a knowledge base and verify retrieval.',
    content: `Resolve the base ID with knowledge list --limit 20. Use knowledge search --kb <knowledgeBaseId> --query <text> --top-k 5. Cite the source documents for supported claims and flag gaps.
For newly added material, check knowledge documents list <knowledgeBaseId> --limit 20. Verify the document is enabled and processingStatus is completed, then search for a known fact. Upload acceptance alone does not confirm indexing.`,
  },
  {
    name: 'logs',
    description: 'Diagnose workflow runs from logs and traces.',
    content: `Find the target run with logs list --workflow <workflowId> --limit 20. Use --status failed for failures. Inspect logs get <runId> --trace --no-include-workflow-state for the exact run.
Report the run ID, status and failing block with the relevant error. Trace spans can expire or have content withheld; missing details do not prove a block never ran.`,
  },
]

/** Only named local guides are model-selectable. */
export const skillInput = z.strictObject({ name: z.enum(skills.map((skill) => skill.name)) })

/** List guides without adding their bodies to every turn. */
export const skillInstructions = `Use load_skill with a listed name for relevant guidance. Skills do not grant permissions or add tools. Use only commands available through sim_cli; replace placeholders with actual values.
${skills.map(({ name, description }) => `- ${name}: ${description}`).join('\n')}`

/** Return a complete static guide or fail rather than cutting off its instructions. */
export function loadSkill({ name }: z.infer<typeof skillInput>): string {
  const skill = skills.find((entry) => entry.name === name)
  if (!skill || skill.content.length > MAX_SKILL_CHARS) {
    throw new Error('Local skill unavailable')
  }
  return skill.content
}

import type { ChatCompletionTool } from 'openai/resources/chat/completions'
import { z } from 'zod'
import { LoadSkill, RunCode, RunFunction } from '@/lib/mothership/generated/tool-catalog-v1'
import { cliInput, translateCli } from '@/lib/mothership/local/cli'
import { codeInput, codeInstructions, functionInput } from '@/lib/mothership/local/code'
import { loadSkill, skillInput, skillInstructions } from '@/lib/mothership/local/skills'

function tool(name: string, description: string, schema: z.ZodType): ChatCompletionTool {
  return {
    type: 'function',
    function: { name, description, parameters: z.toJSONSchema(schema, { io: 'input' }) },
  }
}

/** Model-facing inputs only. Chat supplies the execution scope and worker. */
export const localTools = [
  tool(LoadSkill.id, 'Load task instructions before working with workspace resources.', skillInput),
  tool(
    'sim_cli',
    'Run a Sim CLI command in the current workspace. Omit the sim executable.',
    cliInput
  ),
  tool(
    RunCode.id,
    'Run JavaScript, Python or shell code in the selected execution environment.',
    codeInput
  ),
  tool(
    RunFunction.id,
    'Run code with declared input resources and output files or table.',
    functionInput
  ),
]

/** Guidance for the local Chat system prompt. */
export const localToolInstructions = `${skillInstructions}
Use sim_cli with an argument array, for example {"args":["workflows","list"]}. Never invoke the Sim CLI via shell or code. For workflow drafts, workflows create only creates a shell. To build a workflow, continue in the same turn: read workflows state get <id> for the existing Start ID, inspect blocks get <type>, then workflows operations apply <id> --operations <json> --atomic --yes with default targeted layout. Put field values directly in params.inputs, never params.data or params.subBlocks. For example {"operation_type":"add","block_id":"lookup","params":{"type":"table_v2","name":"Lookup","inputs":{"operation":"get_row","tableId":"<tableId>","rowId":"<rowId>"}}}. For update_row, inputs.data is a JSON string of changed fields. Connect the existing Start and subsequent blocks in the same batch, preserving existing edges. For example {"operation_type":"edit","block_id":"<start-id>","params":{"connections":{"source":"lookup"}}}. The target is a block ID or array of IDs, never a map. Read back workflows state get and check actual operations, inputs, and edges, not just names. Fix missing fields or report an incomplete draft. Only run when requested with workflows run <id> --draft. Inspect logs get <runId> before considering a retry. Use targeted --help for unfamiliar commands instead of exploring the whole CLI. Table names must match [A-Za-z_][A-Za-z0-9_]*. For a small CSV workspace export, read the rows and use files create --name <name.csv> --content-type text/csv --content <csv>; binary export downloads are unavailable. Ingest with knowledge from-workspace-files create <kbId> --file <fileId>. While indexing, work on independent steps before checking the document status and searching. Only make changes requested by the user. Prefer workspace tools over code. Never bypass approvals or restrictions using code. If a call fails, correct the arguments or explain the blocker. Verify writes before reporting success.
For workspace issues, use sim_cli issues, not tables. Use issues list for matching issues and available labels, and issues get <number> for details. Use issues create --title <title>, issues update <number> with changed fields, issues comment <number> --body <text>, or issues delete <number> --yes only when requested. Use the workspace issue number without #. For workflows, inspect blocks get issues. All native issue actions use block type issues with params.inputs.operation set to issues_list, issues_get, issues_create, issues_update, issues_comment or issues_delete. For example, {"type":"issues","name":"Read issue","inputs":{"operation":"issues_get","number":1}}.
${codeInstructions}`

const argumentsSchema = z.record(z.string(), z.unknown())

/** Only static skills resolve inline. Workspace actions always go through Sim's checkpoint. */
export function translateLocalTool(name: string, raw: string) {
  const args = argumentsSchema.parse(JSON.parse(raw))
  if (name === LoadSkill.id) {
    const params = skillInput.parse(args)
    return { name, params, content: loadSkill(params) }
  }
  if (name === 'sim_cli') return translateCli(args)
  if (name === RunCode.id) return { name, params: codeInput.parse(args) }
  if (name === RunFunction.id) return { name, params: functionInput.parse(args) }
  throw new Error('Unsupported local Chat tool')
}

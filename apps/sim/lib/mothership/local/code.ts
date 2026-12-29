import { z } from 'zod'
import { functionExecuteBodySchema } from '@/lib/api/contracts/hotspots'
import { CodeLanguage } from '@/lib/execution/languages'
import { MAX_SANDBOX_OUTPUT_FILES } from '@/lib/execution/remote-sandbox/output-limits'

const body = functionExecuteBodySchema.shape
const mounts = body.inputs.unwrap().shape
const outputFile = body.outputs.unwrap().shape.files.unwrap().element.shape
const reference = z.string().trim().min(1)

/** Chat owns the worker and session. Custom mount paths could overwrite files on a native worker. */
export const codeInput = z.strictObject({
  code: body.code.regex(/\S/, 'Provide non-empty code'),
  language: z.enum(CodeLanguage).optional(),
  inputs: z
    .strictObject({
      files: z.array(mounts.files.unwrap().element.pick({ path: true })).optional(),
      directories: z.array(mounts.directories.unwrap().element.pick({ path: true })).optional(),
      tables: z
        .array(
          z.union([z.strictObject({ path: reference }), z.strictObject({ tableId: reference })])
        )
        .optional(),
    })
    .optional(),
})

/** Only run_function routes returned values through Chat's workspace write handlers. */
export const functionInput = codeInput.extend({
  timeout: z
    .number()
    .int()
    .positive()
    .max(900)
    .optional()
    .describe('Execution timeout in seconds.'),
  outputs: z
    .strictObject({
      files: z
        .array(
          z.strictObject({
            path: outputFile.path.regex(
              /^files\/.+/,
              'Use a workspace path such as files/report.csv'
            ),
            mode: outputFile.mode.unwrap(),
            format: outputFile.format,
            mimeType: outputFile.mimeType,
          })
        )
        .min(1)
        .max(MAX_SANDBOX_OUTPUT_FILES),
    })
    .optional(),
  outputTable: reference
    .optional()
    .describe(
      'Table ID. Replaces all rows with the returned objects. Only when explicitly requested.'
    ),
})

/** Result conventions and file placement for both Sim and a selected native worker. */
export const codeInstructions = `Use run_code for computation. A selected worker runs code directly on its host. Return a value in JavaScript (default), set __sim_result__ in Python, or print to stdout in Bash (language: shell; print __SIM_RESULT__=<JSON> for a typed result).
Mount files or uploads by inputs.files[].path, folders by inputs.directories[].path, and CSV tables by inputs.tables[].tableId or path. Look under SIM_INPUT_DIR when set, otherwise /home/user. Files written to SIM_OUTPUT_DIR automatically export to the workspace.
Use run_function to save the returned value via outputs.files, e.g. [{"path":"files/report.csv","mode":"create"}]. Only overwrite files or use outputTable when explicitly requested: outputTable replaces all rows with a nonempty array of returned objects.`

import { runEnrollmentCli } from '#worker/enrollment'

await runEnrollmentCli(process.argv.slice(2))

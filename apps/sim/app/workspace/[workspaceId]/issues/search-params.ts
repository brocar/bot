import { parseAsInteger, parseAsString, parseAsStringLiteral } from 'nuqs/server'
import { issueSortSchema, issueStatusSchema } from '@/lib/api/contracts/issues'
import { createSortParams } from '@/lib/url-state'

/** Match the default workspace issue order. */
export const issueSortParams = createSortParams(issueSortSchema.options, {
  column: 'updatedAt',
  direction: 'desc',
})

/** Filters and one-based page of the shared workspace issue list. */
export const issueParsers = {
  search: parseAsString.withDefault(''),
  status: parseAsStringLiteral(issueStatusSchema.options),
  assigneeId: parseAsString.withDefault(''),
  labelId: parseAsString.withDefault(''),
  page: parseAsInteger.withDefault(1),
}

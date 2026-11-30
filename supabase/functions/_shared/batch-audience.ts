// Who a message batch goes to (plan smooth-pondering-quill, Round A, 2026-11-30).
//
// Before: message-sender read any segment it had no case for ('custom', 'churned', a typo) as
// "every member of the app": a batch with segment 'custom' and an empty member_ids list (the weekly
// owner digest's shape) selected ALL members. Now an explicit member list wins, a known segment
// selects its members, and anything else is refused, so the batch fails instead of reaching everyone.
//
// Pure, so vitest can load it.

export const KNOWN_SEGMENTS = ['all', 'vip', 'active', 'at_risk', 'new'] as const
export type KnownSegment = typeof KNOWN_SEGMENTS[number]

export type BatchAudience =
  | { kind: 'members'; ids: string[] }
  | { kind: 'segment'; segment: KnownSegment }
  | { kind: 'none'; reason: string }

export function batchAudience(batch: { member_ids?: string[] | null; segment?: string | null }): BatchAudience {
  const ids = Array.isArray(batch.member_ids) ? batch.member_ids.filter(Boolean) : []
  if (ids.length > 0) return { kind: 'members', ids }
  const segment = batch.segment
  if (segment && (KNOWN_SEGMENTS as readonly string[]).includes(segment)) {
    return { kind: 'segment', segment: segment as KnownSegment }
  }
  if (!segment) return { kind: 'none', reason: 'Batch has no recipients and no segment' }
  return { kind: 'none', reason: `Batch has no recipients and segment '${segment}' does not select members` }
}

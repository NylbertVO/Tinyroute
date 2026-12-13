/**
 * Pure, unit-testable helper for owner-side link deletion with paginated click
 * discovery and Firestore-safe multi-batch chunking (staying strictly below the
 * 500-operation Firestore writeBatch limit while deleting the link and its
 * public route atomically in the first batch).
 */

export const OWNER_CLICK_PAGE_SIZE = 450;
export const OWNER_FIRST_BATCH_CLICK_LIMIT = 450;
export const OWNER_FOLLOWUP_BATCH_CLICK_LIMIT = 450;

export interface ClickPageItem<TRef> {
  ref: TRef;
  linkId: string;
}

export interface ClickPageResult<TRef, TCursor> {
  items: ClickPageItem<TRef>[];
  lastCursor: TCursor | null;
  hasMore: boolean;
}

export interface ChunkedOwnerLinkDeletionDeps<TRef, TCursor> {
  linkId: string;
  linkRef: TRef;
  publicRouteRef: TRef;
  fetchClicksPage: (
    cursor: TCursor | null,
    pageSize: number,
  ) => Promise<ClickPageResult<TRef, TCursor>>;
  commitDeleteBatch: (refs: TRef[]) => Promise<void>;
  pageSize?: number;
  firstBatchClickLimit?: number;
  followupBatchClickLimit?: number;
  maxPages?: number;
}

export interface ChunkedOwnerLinkDeletionResult {
  deletedClicks: number;
  batchesCommitted: number;
  pagesScanned: number;
}

export async function deleteOwnerLinkWithChunkedClicks<TRef, TCursor>(
  deps: ChunkedOwnerLinkDeletionDeps<TRef, TCursor>,
): Promise<ChunkedOwnerLinkDeletionResult> {
  const pageSize = deps.pageSize ?? OWNER_CLICK_PAGE_SIZE;
  const firstLimit = deps.firstBatchClickLimit ?? OWNER_FIRST_BATCH_CLICK_LIMIT;
  const followupLimit =
    deps.followupBatchClickLimit ?? OWNER_FOLLOWUP_BATCH_CLICK_LIMIT;
  const maxPages = deps.maxPages ?? 200;

  // Paginate through all owner clicks (using single-field ownerId query compatible
  // with active firestore.rules without requiring a composite index) and collect
  // all click refs belonging to the link being deleted.
  const matchingClickRefs: TRef[] = [];
  let cursor: TCursor | null = null;
  let pagesScanned = 0;

  while (pagesScanned < maxPages) {
    const page = await deps.fetchClicksPage(cursor, pageSize);
    pagesScanned += 1;

    for (const item of page.items) {
      if (item.linkId === deps.linkId) {
        matchingClickRefs.push(item.ref);
      }
    }

    if (!page.hasMore || page.lastCursor === null || page.items.length === 0) {
      break;
    }
    cursor = page.lastCursor;
  }

  // Batch 1: atomically delete the link document, public redirect route, and the
  // first chunk of matching click documents (<= 452 ops, safely below Firestore's 500 limit).
  const firstClickChunk = matchingClickRefs.slice(0, firstLimit);
  await deps.commitDeleteBatch([
    deps.linkRef,
    deps.publicRouteRef,
    ...firstClickChunk,
  ]);
  let batchesCommitted = 1;

  // Subsequent batches: clean up any remaining matching click documents in chunks <= 450.
  for (
    let offset = firstClickChunk.length;
    offset < matchingClickRefs.length;
    offset += followupLimit
  ) {
    const chunk = matchingClickRefs.slice(offset, offset + followupLimit);
    if (chunk.length > 0) {
      await deps.commitDeleteBatch(chunk);
      batchesCommitted += 1;
    }
  }

  return {
    deletedClicks: matchingClickRefs.length,
    batchesCommitted,
    pagesScanned,
  };
}

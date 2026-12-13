import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteOwnerLinkWithChunkedClicks } from './linkDeletion';

test('deleteOwnerLinkWithChunkedClicks deletes link and public route atomically when link has 0 clicks', async () => {
  const batches: string[][] = [];
  const res = await deleteOwnerLinkWithChunkedClicks<string, number>({
    linkId: 'lnk_empty',
    linkRef: 'users/u1/links/lnk_empty',
    publicRouteRef: 'publicRoutes/empty1',
    fetchClicksPage: async () => ({
      items: [],
      lastCursor: null,
      hasMore: false,
    }),
    commitDeleteBatch: async (refs) => {
      batches.push(refs);
    },
  });

  assert.equal(res.deletedClicks, 0);
  assert.equal(res.batchesCommitted, 1);
  assert.deepEqual(batches, [
    ['users/u1/links/lnk_empty', 'publicRoutes/empty1'],
  ]);
});

test('deleteOwnerLinkWithChunkedClicks paginates and chunks >400 clicks across multiple Firestore-safe batches', async () => {
  // 1,100 total clicks for target link, interleaved with 200 clicks for another link
  const allClicks = [
    ...Array.from({ length: 1100 }, (_, i) => ({
      ref: `users/u1/clicks/target_${i}`,
      linkId: 'lnk_big',
    })),
    ...Array.from({ length: 200 }, (_, i) => ({
      ref: `users/u1/clicks/other_${i}`,
      linkId: 'lnk_other',
    })),
  ];

  const committedBatches: string[][] = [];
  const res = await deleteOwnerLinkWithChunkedClicks<string, number>({
    linkId: 'lnk_big',
    linkRef: 'users/u1/links/lnk_big',
    publicRouteRef: 'publicRoutes/biglink',
    fetchClicksPage: async (cursor, pageSize) => {
      const start = cursor ?? 0;
      const slice = allClicks.slice(start, start + pageSize);
      const nextOffset = start + slice.length;
      return {
        items: slice,
        lastCursor: slice.length > 0 ? nextOffset : null,
        hasMore: slice.length === pageSize && nextOffset < allClicks.length,
      };
    },
    commitDeleteBatch: async (refs) => {
      // Every committed batch must stay strictly below Firestore's 500-op limit
      assert.ok(refs.length <= 499, `Batch exceeded Firestore limit: ${refs.length}`);
      committedBatches.push(refs);
    },
  });

  assert.equal(res.deletedClicks, 1100);
  assert.equal(res.batchesCommitted, 3);
  assert.equal(res.pagesScanned, 3);

  // Batch 1 deletes link + publicRoute + first 450 clicks = 452 ops
  assert.equal(committedBatches[0].length, 452);
  assert.equal(committedBatches[0][0], 'users/u1/links/lnk_big');
  assert.equal(committedBatches[0][1], 'publicRoutes/biglink');
  assert.equal(committedBatches[1].length, 450);
  assert.equal(committedBatches[2].length, 200);

  // Other link's clicks were never touched
  const allDeleted = committedBatches.flat();
  assert.equal(
    allDeleted.some((ref) => ref.includes('other_')),
    false,
  );
});

test('deleteOwnerLinkWithChunkedClicks finds target clicks past index 400 when other links dominate earlier pages', async () => {
  const allClicks = [
    ...Array.from({ length: 500 }, (_, i) => ({
      ref: `users/u1/clicks/other_${i}`,
      linkId: 'lnk_other',
    })),
    ...Array.from({ length: 12 }, (_, i) => ({
      ref: `users/u1/clicks/late_target_${i}`,
      linkId: 'lnk_late',
    })),
  ];

  const committedBatches: string[][] = [];
  const res = await deleteOwnerLinkWithChunkedClicks<string, number>({
    linkId: 'lnk_late',
    linkRef: 'users/u1/links/lnk_late',
    publicRouteRef: 'publicRoutes/latelink',
    fetchClicksPage: async (cursor, pageSize) => {
      const start = cursor ?? 0;
      const slice = allClicks.slice(start, start + pageSize);
      const nextOffset = start + slice.length;
      return {
        items: slice,
        lastCursor: slice.length > 0 ? nextOffset : null,
        hasMore: slice.length === pageSize && nextOffset < allClicks.length,
      };
    },
    commitDeleteBatch: async (refs) => {
      committedBatches.push(refs);
    },
  });

  assert.equal(res.pagesScanned, 2);
  assert.equal(res.deletedClicks, 12);
  assert.equal(res.batchesCommitted, 1);
  assert.equal(committedBatches[0].length, 14);
});

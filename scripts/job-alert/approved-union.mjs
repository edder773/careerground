import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { compareBatchIds, parseBatchId } from './batch-id.mjs';
import { buildPending } from './pipeline.mjs';
import { loadSubmissions, readJson } from './store.mjs';

const FIELDS = [
  'companyName',
  'title',
  'sourceName',
  'sourceUrl',
  'deadlineAt',
  'rolling',
  'careerScope',
  'itRole',
];

const sameSourceObject = (left, right) =>
  FIELDS.every((field) => (left[field] ?? null) === (right[field] ?? null));

export const combinedFingerprint = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Resolve every batch separately. An individual test and release must both
// refer to the same immutable source fingerprint and running code. Review
// quorum is checked inside its own batch, before any cross-batch matching.
export function buildApprovedUnion({
  dataDir,
  testDir,
  ledger,
  now,
  codeSha,
  batchDates,
  readiness,
}) {
  if (
    !codeSha ||
    !Array.isArray(batchDates) ||
    !batchDates.length ||
    new Set(batchDates).size !== batchDates.length ||
    batchDates.some((batch) => !parseBatchId(batch))
  ) {
    throw new Error('유효하고 중복 없는 승인 배치와 코드 SHA가 필요합니다.');
  }
  const dates = [...batchDates].sort(compareBatchIds);
  const batches = dates.map((date) => {
    const state = readiness(dataDir, date);
    const release = readJson(join(testDir, 'releases', `${date}.json`));
    const receipt = readJson(join(testDir, 'results', `${date}.json`));
    if (
      !state.ready ||
      !release ||
      release.status !== 'READY' ||
      release.batchDate !== date ||
      release.codeSha !== codeSha ||
      release.fingerprint !== state.fingerprint ||
      !release.testRunId ||
      !receipt ||
      receipt.mode !== 'live' ||
      receipt.status !== 'SENT' ||
      receipt.destination !== 'test' ||
      receipt.batchDate !== date ||
      receipt.codeSha !== codeSha ||
      receipt.fingerprint !== state.fingerprint ||
      receipt.runId !== release.testRunId ||
      receipt.reviewCount !== 3 ||
      receipt.heldCount !== 0 ||
      receipt.jobCount !== release.jobCount
    ) {
      throw new Error(`배치 ${date}의 테스트·승인·원본이 현재 코드와 일치하지 않습니다.`);
    }
    const collectors = loadSubmissions(dataDir, date, 'collector');
    const reviews = loadSubmissions(dataDir, date, 'reviewer');
    const pending = buildPending({ collectors, sentJobs: ledger.sentJobs, now });
    const jobs = pending.jobs.filter(
      (candidate) =>
        reviews.filter((review) =>
          review.jobs.some((passed) => sameSourceObject(candidate, passed)),
        ).length >= 2,
    );
    return { date, fingerprint: state.fingerprint, testRunId: release.testRunId, jobs };
  });
  // Prefer the newest independently approved representation when duplicates
  // occur, which preserves the later batch's more detailed source object.
  const union = buildPending({
    collectors: [...batches].reverse().map(({ jobs }) => ({ jobs })),
    sentJobs: ledger.sentJobs,
    now,
  });
  return {
    batchDates: dates,
    batches: batches.map(({ date, fingerprint, testRunId }) => ({ date, fingerprint, testRunId })),
    jobs: union.jobs,
    skipped: union.skipped,
  };
}

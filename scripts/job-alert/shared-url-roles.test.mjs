import { describe, expect, it } from 'vitest';
import { parseJobList } from './job-list.mjs';
import { buildFinal, buildPending } from './pipeline.mjs';
import { mergeCatalogBaseline } from './store.mjs';

const now = new Date('2026-12-01T02:00:00Z');
const role = (name, overrides = {}) => ({
  companyName: '예시금융정보',
  title: `2027 신입 공개채용 - 금융 보안 분야 - ${name}`,
  sourceName: '예시채용',
  sourceUrl: 'https://jobs.example.test/recruit/123',
  deadlineAt: '2026-12-13T23:59:00+09:00',
  rolling: false,
  careerScope: 'NEW_GRAD_ONLY',
  itRole: name,
  ...overrides,
});
const consulting = role('정보보호 컨설팅');
const monitoring = role('통합 보안관제');
const operations = role('정보보호 시스템 운영');

describe('explicit distinct roles with a shared posting URL', () => {
  it('retains separate roles while collapsing a repeated role at ingestion', () => {
    const { jobs, rejected } = parseJobList(
      JSON.stringify({
        jobs: [
          consulting,
          monitoring,
          operations,
          { ...monitoring, sourceUrl: `${monitoring.sourceUrl}?utm_source=test` },
        ],
      }),
    );
    expect(rejected).toEqual([]);
    expect(jobs).toHaveLength(3);
    expect(jobs).toEqual(expect.arrayContaining([consulting, monitoring, operations]));
  });

  it('retains distinct roles in pending, but blocks the role already delivered', () => {
    const pending = buildPending({
      collectors: [{ jobs: [consulting, monitoring, operations] }],
      sentJobs: [],
      now,
    });
    expect(pending.jobs).toHaveLength(3);
    const later = buildPending({
      collectors: [{ jobs: [consulting, monitoring, operations] }],
      sentJobs: [consulting],
      now,
    });
    expect(later.jobs).toHaveLength(2);
    expect(later.jobs).toEqual(expect.arrayContaining([monitoring, operations]));
    expect(later.skipped.alreadySent).toBe(1);
  });

  it('does not let review approval of one role approve different roles', () => {
    const final = buildFinal({
      pending: { jobs: [consulting, monitoring, operations] },
      reviews: [{ jobs: [consulting] }, { jobs: [consulting] }, { jobs: [monitoring] }],
      now,
    });
    expect(final.jobs).toEqual([consulting]);
    expect(final.notPassed).toBe(2);
  });

  it('does not treat a reviewer omitting a role as approval of other roles on that URL', () => {
    const ambiguousReview = { ...consulting };
    delete ambiguousReview.itRole;
    const pending = buildPending({
      collectors: [{ jobs: [consulting] }, { jobs: [monitoring] }],
      sentJobs: [],
      now,
    });
    expect(pending.jobs).toHaveLength(2);
    const final = buildFinal({
      pending,
      reviews: [{ jobs: [ambiguousReview] }, { jobs: [ambiguousReview] }],
      now,
    });
    expect(final.jobs).not.toContainEqual(monitoring);
  });

  it('does not approve a different shared-URL role from an ambiguous mirrored review', () => {
    const review = { ...consulting, sourceUrl: 'https://mirror.example.test/456' };
    delete review.itRole;
    const pending = buildPending({
      collectors: [{ jobs: [consulting] }, { jobs: [operations] }],
      sentJobs: [],
      now,
    });
    expect(pending.jobs).toHaveLength(2);
    const final = buildFinal({ pending, reviews: [{ jobs: [review] }, { jobs: [review] }], now });
    expect(final.jobs).not.toContainEqual(operations);
  });

  it('keeps legacy catalog URL baselines conservative when the catalog contains distinct roles', () => {
    const ledger = { sentJobs: [], deliveries: {} };
    mergeCatalogBaseline(ledger, [consulting, monitoring]);
    expect(
      buildPending({
        collectors: [{ jobs: [consulting, monitoring] }],
        sentJobs: ledger.sentJobs,
        now,
      }).jobs,
    ).toEqual([]);
    expect(mergeCatalogBaseline(ledger, [consulting, monitoring])).toBe(0);
  });

  it('adds the conservative catalog baseline even when a specific role was already in the ledger', () => {
    const ledger = { sentJobs: [{ ...consulting, sentOn: '2026-11-30' }], deliveries: {} };
    mergeCatalogBaseline(ledger, [consulting, monitoring]);
    expect(
      buildPending({ collectors: [{ jobs: [monitoring] }], sentJobs: ledger.sentJobs, now }).jobs,
    ).toEqual([]);
  });

  it('treats existing legacy catalog ledger entries as URL-level sent evidence', () => {
    const sentJobs = [{ ...consulting, sentOn: 'catalog' }];
    const result = buildPending({ collectors: [{ jobs: [monitoring] }], sentJobs, now });
    expect(result.jobs).toEqual([]);
    expect(result.skipped.alreadySent).toBe(1);
    const specific = buildPending({
      collectors: [{ jobs: [monitoring] }],
      sentJobs: [{ ...consulting, sentOn: '2026-11-30' }],
      now,
    });
    expect(specific.jobs).toEqual([monitoring]);
  });

  it('continues treating broad and role-less shared URL postings as duplicates', () => {
    const broad = role('정보보호 컨설팅, 통합 보안관제', {
      title: '2027 신입 공개채용 - 금융 보안 분야',
    });
    expect(
      buildPending({ collectors: [{ jobs: [consulting] }], sentJobs: [broad], now }).jobs,
    ).toEqual([]);
    expect(
      parseJobList(JSON.stringify({ jobs: [consulting, { ...monitoring, itRole: null }] })).jobs,
    ).toHaveLength(1);
  });

  it('does not split comparable role spelling variants', () => {
    const a = role('백엔드 개발');
    const b = role('백엔드 개발자');
    expect(parseJobList(JSON.stringify({ jobs: [a, b] })).jobs).toHaveLength(1);
  });

  it('keeps the former URL behavior when the campaign or employer does not match', () => {
    const differentCampaign = role('통합 보안관제', { title: '다른 공개채용 - 통합 보안관제' });
    const differentEmployer = role('통합 보안관제', { companyName: '다른회사' });
    expect(
      parseJobList(JSON.stringify({ jobs: [consulting, differentCampaign] })).jobs,
    ).toHaveLength(1);
    expect(
      parseJobList(JSON.stringify({ jobs: [consulting, differentEmployer] })).jobs,
    ).toHaveLength(1);
  });
});

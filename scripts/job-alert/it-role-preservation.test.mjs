import { describe, expect, it } from 'vitest';
import { parseJobList } from './job-list.mjs';
import { buildAlertMessage } from './slack-message.mjs';

const job = (itRole) => ({
  companyName: '예시회사',
  title: '통합 신입 채용',
  sourceName: 'Example',
  sourceUrl: 'https://example.com/job/1',
  deadlineAt: '2026-12-30T18:00:00+09:00',
  rolling: false,
  careerScope: 'NEW_GRAD_ONLY',
  itRole,
});

const messageFor = (jobs) =>
  buildAlertMessage({
    date: '2026-12-02',
    jobs,
    challenges: [],
    heldCount: 0,
    siteUrl: 'https://example.com',
    baeumzipUrl: 'https://example.com',
  });

describe('IT role preservation', () => {
  it.each([79, 80, 81, 127, 500])(
    'preserves all %i characters during collection and review',
    (n) => {
      const role = `${'가'.repeat(n - 2)}끝말`;
      const collector = parseJobList(JSON.stringify({ jobs: [job(role)] })).jobs[0];
      const reviewer = parseJobList(JSON.stringify({ jobs: [collector] })).jobs[0];
      expect(collector.itRole).toBe(role);
      expect(reviewer.itRole).toBe(role);
      expect(JSON.stringify(messageFor([collector]))).toContain(`IT 분야: ${role}`);
    },
  );

  it('splits very long escaped roles into Slack-safe sections without losing content', () => {
    const role = '개발&<>😀'.repeat(1_000);
    const message = messageFor([job(role)]);
    const texts = message.blocks
      .filter((block) => block.text?.type === 'mrkdwn')
      .map((b) => b.text.text);
    expect(texts.every((text) => text.length <= 2_800)).toBe(true);
    const joined = texts.join('\n\n');
    const renderedRole = joined.split('  IT 분야: ')[1].split('\n\n  마감 ')[0];
    expect(renderedRole.replaceAll('\n\n  ', '')).toBe('개발&amp;&lt;&gt;😀'.repeat(1_000));
  });

  it('fails before sending when an oversized message would exceed Slack’s block limit', () => {
    const jobs = Array.from({ length: 51 }, (_, i) => ({
      ...job('개발'.repeat(1_500)),
      sourceUrl: `https://example.com/job/${i}`,
    }));
    expect(() => messageFor(jobs)).toThrow('Slack 블록 수 제한');
  });
});

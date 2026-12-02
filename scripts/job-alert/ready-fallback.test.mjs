import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batchReadiness, dispatchAlert } from './dispatch.mjs';
import { saveSubmission, writeJson } from './store.mjs';

const NOW = new Date('2026-10-06T08:00:00+09:00');
const OLD = '2026-10-01-A2';
const NEW = '2026-10-02';
const CODE = 'test-code-sha';
const job = (id) => ({
  companyName: `예시 ${id}`,
  title: `신입 개발 ${id}`,
  sourceName: 'Example',
  sourceUrl: `https://example.com/jobs/${id}`,
  deadlineAt: '2026-10-20T23:59:00+09:00',
  rolling: false,
  careerScope: 'NEW_GRAD_ONLY',
});
let root, source, testDir, env, posts;
const seed = (date) => {
  for (const kind of ['collector', 'reviewer'])
    for (let slot = 1; slot <= (kind === 'collector' ? 5 : 3); slot++)
      saveSubmission(source, date, { kind, slot, date, jobs: [job(date)] });
};
const approve = (date, codeSha = CODE) =>
  writeJson(join(testDir, 'releases', `${date}.json`), {
    status: 'READY',
    batchDate: date,
    codeSha,
    fingerprint: batchReadiness(source, date).fingerprint,
  });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'job-alert-fallback-'));
  source = join(root, 'source');
  testDir = join(root, 'test');
  posts = [];
  writeJson(join(source, 'ledger.json'), { sentJobs: [], deliveries: {} });
  seed(OLD);
  seed(NEW);
  approve(OLD);
  env = {
    JOB_ALERT_DATA_DIR: source,
    JOB_ALERT_TEST_DATA_DIR: testDir,
    JOB_ALERT_DESTINATION: 'production',
    JOB_ALERT_LIVE: 'true',
    JOB_ALERT_PRODUCTION_START_DATE: '2026-10-02',
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/TTEST/BTEST/fake',
    CAREERGROUND_SITE_URL: 'https://example.com',
    BAEUMZIP_URL: 'https://example.com',
    GITHUB_SHA: CODE,
    GITHUB_RUN_ID: 'production-run',
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const dispatch = () =>
  dispatchAlert({
    env,
    now: NOW,
    fetchImpl: async (_url, init = {}) => {
      if (init.method === 'POST') {
        posts.push(JSON.parse(init.body));
        return new globalThis.Response('ok');
      }
      return new globalThis.Response('not found', { status: 404 });
    },
  });

describe('automatic production selection', () => {
  it('does not let a newer reviewed but unapproved batch block an older READY batch', async () => {
    const result = await dispatch();
    expect(result).toMatchObject({ status: 'sent', batchDate: OLD });
    expect(posts).toHaveLength(1);
  });
  it('selects the oldest valid READY batch when both are approved', async () => {
    approve(NEW);
    const result = await dispatch();
    expect(result).toMatchObject({ status: 'sent', batchDate: OLD });
    expect(posts).toHaveLength(1);
  });
  it('ignores a newer READY record for a different code SHA', async () => {
    approve(NEW, 'different-code');
    const result = await dispatch();
    expect(result).toMatchObject({ status: 'sent', batchDate: OLD });
    expect(posts).toHaveLength(1);
  });
  it('ignores a newer READY record whose batch fingerprint changed', async () => {
    approve(NEW);
    saveSubmission(source, NEW, { kind: 'reviewer', slot: 1, date: NEW, jobs: [] });
    const result = await dispatch();
    expect(result).toMatchObject({ status: 'sent', batchDate: OLD });
    expect(posts).toHaveLength(1);
  });
  it('skips without posting when neither prior batch is approved', async () => {
    writeJson(join(testDir, 'releases', `${OLD}.json`), { status: 'NOT_READY' });
    expect(await dispatch()).toMatchObject({
      status: 'skipped',
      reason: 'no-reviewed-prior-batch',
    });
    expect(posts).toHaveLength(0);
  });
  it('does not let force bypass a holiday or the 08:00 cutoff', async () => {
    approve(NEW);
    const weekend = await dispatchAlert({
      env: { ...env, JOB_ALERT_FORCE: 'true' },
      now: new Date('2026-10-10T09:00:00+09:00'),
    });
    expect(weekend).toMatchObject({ status: 'skipped', reason: 'weekend' });
    const early = await dispatchAlert({
      env: { ...env, JOB_ALERT_FORCE: 'true' },
      now: new Date('2026-10-06T07:59:59+09:00'),
    });
    expect(early).toMatchObject({ status: 'skipped', reason: 'before-08:00' });
    expect(posts).toHaveLength(0);
  });
  it('sends the remaining approved batch on a later business day without starving it', async () => {
    approve(NEW);
    expect(await dispatch()).toMatchObject({ status: 'sent', batchDate: OLD });
    const nextDay = await dispatchAlert({
      env,
      now: new Date('2026-10-07T08:00:00+09:00'),
      fetchImpl: async (_url, init = {}) => {
        if (init.method === 'POST') {
          posts.push(JSON.parse(init.body));
          return new globalThis.Response('ok');
        }
        return new globalThis.Response('not found', { status: 404 });
      },
    });
    expect(nextDay).toMatchObject({ status: 'sent', batchDate: NEW });
    expect(posts).toHaveLength(2);
  });
});

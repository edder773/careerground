import process from 'node:process';
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batchReadiness, dispatchAlert } from './dispatch.mjs';
import { buildApprovedUnion, combinedFingerprint } from './approved-union.mjs';
import { readJson, saveSubmission, writeJson } from './store.mjs';

const NOW = new Date('2026-10-06T08:00:00+09:00');
const OLD = '2026-10-01-A2';
const NEW = '2026-10-02';
const CODE = 'test-code-sha';
const HOOK = 'https://hooks.slack.com/services/TTEST/BTEST/fake';
const job = (id, companyName, title) => ({
  companyName,
  title,
  sourceName: 'Example',
  sourceUrl: `https://example.com/jobs/${id}`,
  deadlineAt: '2026-10-20T23:59:00+09:00',
  rolling: false,
  careerScope: 'NEW_GRAD_ONLY',
});
const olderOnly = job('older', '기존 회사', '기존 역할');
const newerOnly = job('newer', '신규 회사', '신규 역할');
const sharedOld = job('shared', '공통 회사', '공통 역할');
const sharedNew = { ...sharedOld };
const unreviewedOld = job('unreviewed', '미검증 회사', '미검증 역할');
let root, source, testDir, env, posts, durable;

const seed = (date, collected, passed) => {
  for (let slot = 1; slot <= 5; slot++)
    saveSubmission(source, date, {
      kind: 'collector',
      slot,
      date,
      jobs: slot === 1 ? collected : [],
    });
  for (let slot = 1; slot <= 3; slot++)
    saveSubmission(source, date, { kind: 'reviewer', slot, date, jobs: passed });
  const { fingerprint } = batchReadiness(source, date);
  const result = {
    mode: 'live',
    status: 'SENT',
    destination: 'test',
    batchDate: date,
    fingerprint,
    codeSha: CODE,
    runId: `test-${date}`,
    reviewCount: 3,
    heldCount: 0,
    jobCount: passed.length,
  };
  writeJson(join(testDir, 'results', `${date}.json`), result);
  writeJson(join(testDir, 'releases', `${date}.json`), {
    status: 'READY',
    batchDate: date,
    fingerprint,
    codeSha: CODE,
    testRunId: result.runId,
    jobCount: result.jobCount,
    reviewCount: 3,
  });
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'job-alert-combined-'));
  source = join(root, 'source');
  testDir = join(root, 'test');
  posts = [];
  durable = [];
  writeJson(join(source, 'ledger.json'), { sentJobs: [], deliveries: {} });
  seed(OLD, [olderOnly, sharedOld, unreviewedOld], [olderOnly, sharedOld]);
  seed(NEW, [newerOnly, sharedNew], [newerOnly, sharedNew]);
  const batches = [OLD, NEW].map((date) => ({
    date,
    fingerprint: batchReadiness(source, date).fingerprint,
    testRunId: `test-${date}`,
  }));
  const core = {
    version: 1,
    targetDate: '2026-10-06',
    codeSha: CODE,
    batchDates: [OLD, NEW],
    batches,
    jobs: [olderOnly, newerOnly, sharedNew],
    ledgerFingerprint: combinedFingerprint({ sentJobs: [], deliveries: {} }),
  };
  const fingerprint = combinedFingerprint(core);
  writeJson(join(testDir, 'combined-results', '2026-10-06.json'), {
    status: 'SENT',
    mode: 'live',
    destination: 'test',
    runId: 'combined-test-run',
    core,
    fingerprint,
  });
  writeJson(join(testDir, 'combined-releases', '2026-10-06.json'), {
    status: 'READY',
    testRunId: 'combined-test-run',
    core,
    fingerprint,
  });
  env = {
    JOB_ALERT_DATA_DIR: source,
    JOB_ALERT_TEST_DATA_DIR: testDir,
    JOB_ALERT_DESTINATION: 'production',
    JOB_ALERT_LIVE: 'true',
    JOB_ALERT_PRODUCTION_START_DATE: '2026-10-02',
    SLACK_WEBHOOK_URL: HOOK,
    CAREERGROUND_SITE_URL: 'https://example.com',
    BAEUMZIP_URL: 'https://example.com',
    GITHUB_SHA: CODE,
    GITHUB_RUN_ID: 'production-run',
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const dispatch = (overrides = {}) =>
  dispatchAlert({
    env: { ...env, ...overrides },
    now: NOW,
    persistClaim: async (ledger) => durable.push(globalThis.structuredClone(ledger)),
    fetchImpl: async (_url, init = {}) => {
      if (init.method === 'POST') {
        posts.push({
          body: JSON.parse(init.body),
          durableAtPost: globalThis.structuredClone(durable),
        });
        return new globalThis.Response('ok');
      }
      return new globalThis.Response('not found', { status: 404 });
    },
  });
const union = () =>
  buildApprovedUnion({
    dataDir: source,
    testDir,
    ledger: readJson(join(source, 'ledger.json')),
    now: NOW,
    codeSha: CODE,
    batchDates: [OLD, NEW],
    readiness: batchReadiness,
  });

describe('multiple independently approved batches', () => {
  it('tests the target morning output when a posting expires overnight', async () => {
    const expired = { ...olderOnly, deadlineAt: '2026-10-06T23:59:00+09:00' };
    seed(OLD, [expired, sharedOld], [expired, sharedOld]);
    unlinkSync(join(testDir, 'combined-results', '2026-10-06.json'));
    unlinkSync(join(testDir, 'combined-releases', '2026-10-06.json'));
    const testEnv = {
      ...env,
      JOB_ALERT_DESTINATION: 'test',
      JOB_ALERT_COMBINED_TEST: 'true',
      JOB_ALERT_COMBINED_TARGET_DATE: '2026-10-07',
      JOB_ALERT_BATCH_DATES: `${OLD},${NEW}`,
      SLACK_TEST_WEBHOOK_URL: HOOK,
      GITHUB_RUN_ID: 'combined-test-run',
    };
    const now = new Date('2026-10-06T22:00:00+09:00');
    const result = await dispatchAlert({
      env: testEnv,
      now,
      fetchImpl: async (_url, init = {}) =>
        init.method === 'POST'
          ? new globalThis.Response('ok')
          : new globalThis.Response('not found', { status: 404 }),
    });
    expect(result.core.jobs.map((item) => item.sourceUrl)).not.toContain(expired.sourceUrl);
    const { approveCombinedTest } = await import('./dispatch.mjs');
    expect(approveCombinedTest({ env: testEnv, now })).toMatchObject({ status: 'READY' });
  });
  it('tests and separately approves the exact combined manifest without changing the production ledger', async () => {
    unlinkSync(join(testDir, 'combined-results', '2026-10-06.json'));
    unlinkSync(join(testDir, 'combined-releases', '2026-10-06.json'));
    const before = readFileSync(join(source, 'ledger.json'), 'utf8');
    const testEnv = {
      ...env,
      JOB_ALERT_DESTINATION: 'test',
      JOB_ALERT_COMBINED_TEST: 'true',
      JOB_ALERT_COMBINED_TARGET_DATE: '2026-10-06',
      JOB_ALERT_BATCH_DATES: `${OLD},${NEW}`,
      SLACK_TEST_WEBHOOK_URL: HOOK,
      GITHUB_RUN_ID: 'combined-test-run',
    };
    const result = await dispatchAlert({
      env: testEnv,
      now: NOW,
      fetchImpl: async (_url, init = {}) => {
        if (init.method === 'POST') {
          posts.push(JSON.parse(init.body));
          return new globalThis.Response('ok');
        }
        return new globalThis.Response('not found', { status: 404 });
      },
    });
    expect(result.status).toBe('sent');
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toMatch(/^\[테스트\]/u);
    expect(readFileSync(join(source, 'ledger.json'), 'utf8')).toBe(before);
    const receipt = readJson(join(testDir, 'combined-results', '2026-10-06.json'));
    expect(receipt).toMatchObject({
      status: 'SENT',
      mode: 'live',
      codeSha: CODE,
      runId: 'combined-test-run',
    });
    const { approveCombinedTest } = await import('./dispatch.mjs');
    expect(approveCombinedTest({ env: testEnv, now: NOW })).toMatchObject({
      status: 'READY',
      testRunId: 'combined-test-run',
    });
    expect(readFileSync(join(source, 'ledger.json'), 'utf8')).toBe(before);
  });
  it('deduplicates only after each original batch has its own exact-source quorum', () => {
    expect(
      union()
        .jobs.map((j) => j.sourceUrl)
        .sort(),
    ).toEqual([olderOnly, newerOnly, sharedNew].map((j) => j.sourceUrl).sort());
  });
  it('rejects a stale individual test or mismatched release before combining', () => {
    writeJson(join(testDir, 'results', `${OLD}.json`), { status: 'SENT', runId: 'different' });
    expect(union).toThrow('테스트·승인·원본');
  });
  it('does not let a second batch approve a job missing quorum within its own batch', () => {
    for (let slot = 1; slot <= 3; slot++)
      saveSubmission(source, OLD, { kind: 'reviewer', slot, date: OLD, jobs: [sharedOld] });
    seed(OLD, [olderOnly, sharedOld, unreviewedOld], [sharedOld]);
    const combined = union();
    expect(combined.jobs.map((j) => j.sourceUrl)).not.toContain(olderOnly.sourceUrl);
    expect(combined.jobs.map((j) => j.sourceUrl)).toContain(newerOnly.sourceUrl);
  });
  it('sends the combined, individually reviewed and deduplicated jobs in one message after persisting a claim', async () => {
    const result = await dispatch();
    expect(result.status).toBe('sent');
    expect(result.final.jobs.map((j) => j.sourceUrl).sort()).toEqual(
      [olderOnly, newerOnly, sharedNew].map((j) => j.sourceUrl).sort(),
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].durableAtPost).toHaveLength(1);
    expect(posts[0].durableAtPost[0].deliveries['2026-10-06']).toMatchObject({
      status: 'CLAIMED',
      batches: [OLD, NEW],
    });
    expect(readJson(join(source, 'ledger.json')).deliveries['2026-10-06']).toMatchObject({
      status: 'SENT',
      batches: [OLD, NEW],
    });
  });
  it('selects an older approved batch when the newer reviewed batch lacks a release', async () => {
    unlinkSync(join(testDir, 'combined-results', '2026-10-06.json'));
    unlinkSync(join(testDir, 'combined-releases', '2026-10-06.json'));
    writeJson(join(testDir, 'releases', `${NEW}.json`), { status: 'NOT_READY' });
    const result = await dispatch();
    expect(result.status).toBe('sent');
    expect(result.batchDate).toBe(OLD);
    expect(posts).toHaveLength(1);
  });
  it('does not add an unreviewed posting merely because another batch is approved', async () => {
    const result = await dispatch();
    expect(result.final.jobs.map((j) => j.sourceUrl)).not.toContain(unreviewedOld.sourceUrl);
  });
  it('does not let an explicitly selected single batch bypass combined intent', async () => {
    expect(await dispatch({ JOB_ALERT_BATCH_DATE: OLD })).toMatchObject({
      status: 'skipped',
      reason: 'combined-approval-required',
    });
    expect(posts).toHaveLength(0);
  });
  it('never sends an untested combined payload if its combined receipt is uncertain', async () => {
    const receipt = readJson(join(testDir, 'combined-results', '2026-10-06.json'));
    writeJson(join(testDir, 'combined-results', '2026-10-06.json'), {
      ...receipt,
      status: 'UNCERTAIN',
    });
    await expect(dispatch()).rejects.toThrow('combined-approval-invalid');
    expect(posts).toHaveLength(0);
  });
  it('does not combine an individually stale fingerprint', async () => {
    saveSubmission(source, NEW, { kind: 'reviewer', slot: 1, date: NEW, jobs: [] });
    await expect(dispatch()).rejects.toThrow('combined-approval-invalid');
    expect(posts).toHaveLength(0);
  });
  it('permits tested jobs to expire but never adds a job absent from the approved test', async () => {
    const receipt = readJson(join(testDir, 'combined-results', '2026-10-06.json'));
    const expired = {
      ...job('expired', '마감 회사', '마감 역할'),
      deadlineAt: '2026-10-05T12:00:00+09:00',
    };
    receipt.core.jobs.push(expired);
    receipt.fingerprint = combinedFingerprint(receipt.core);
    writeJson(join(testDir, 'combined-results', '2026-10-06.json'), receipt);
    writeJson(join(testDir, 'combined-releases', '2026-10-06.json'), {
      status: 'READY',
      testRunId: receipt.runId,
      core: receipt.core,
      fingerprint: receipt.fingerprint,
    });
    const result = await dispatch();
    expect(result.status).toBe('sent');
    expect(result.final.jobs.map((item) => item.sourceUrl)).not.toContain(expired.sourceUrl);
  });
  it('blocks when even one current object was not in the tested combined manifest', async () => {
    const receipt = readJson(join(testDir, 'combined-results', '2026-10-06.json'));
    receipt.core.jobs = receipt.core.jobs.filter((item) => item.sourceUrl !== newerOnly.sourceUrl);
    receipt.fingerprint = combinedFingerprint(receipt.core);
    writeJson(join(testDir, 'combined-results', '2026-10-06.json'), receipt);
    writeJson(join(testDir, 'combined-releases', '2026-10-06.json'), {
      status: 'READY',
      testRunId: receipt.runId,
      core: receipt.core,
      fingerprint: receipt.fingerprint,
    });
    await expect(dispatch()).rejects.toThrow('combined-approval-invalid');
    expect(posts).toHaveLength(0);
  });
  it('does not post after a persisted live claim, even if the previous process stopped', async () => {
    writeJson(join(source, 'ledger.json'), {
      sentJobs: [],
      deliveries: {
        '2026-10-06': { mode: 'live', status: 'CLAIMED', batches: [OLD, NEW], runId: 'prior-run' },
      },
    });
    await expect(dispatch()).rejects.toThrow('delivery-uncertain');
    expect(posts).toHaveLength(0);
  });
  it('rejects a combined approval when its source ledger changes', async () => {
    writeJson(join(source, 'ledger.json'), { sentJobs: [olderOnly], deliveries: {} });
    await expect(dispatch()).rejects.toThrow('combined-approval-invalid');
    expect(posts).toHaveLength(0);
  });
  it('sends no message if durable claim persistence fails', async () => {
    await expect(
      dispatchAlert({
        env,
        now: NOW,
        persistClaim: async () => {
          throw new Error('remote claim failed');
        },
        fetchImpl: async (_url, init = {}) => {
          if (init.method === 'POST') posts.push('POST');
          return new globalThis.Response('ok');
        },
      }),
    ).rejects.toThrow('remote claim failed');
    expect(posts).toHaveLength(0);
  });
  it('blocks another automatic send after a network-uncertain combined POST', async () => {
    await expect(
      dispatchAlert({
        env,
        now: NOW,
        persistClaim: async (ledger) => durable.push(globalThis.structuredClone(ledger)),
        fetchImpl: async (_url, init = {}) => {
          if (init.method === 'POST') {
            posts.push('POST');
            throw new Error('network uncertain');
          }
          return new globalThis.Response('not found', { status: 404 });
        },
      }),
    ).rejects.toThrow('network uncertain');
    expect(readJson(join(source, 'ledger.json')).deliveries['2026-10-06']).toMatchObject({
      status: 'UNCERTAIN',
      batches: [OLD, NEW],
    });
    await expect(dispatch()).rejects.toThrow('delivery-uncertain');
    expect(posts).toHaveLength(1);
  });
  it('allows only one sender to continue after competing conditional claims', async () => {
    let claimHeld = false;
    const attempt = () =>
      dispatchAlert({
        env,
        now: NOW,
        persistClaim: async () => {
          if (claimHeld) throw new Error('claim conflict');
          claimHeld = true;
        },
        fetchImpl: async (_url, init = {}) => {
          if (init.method === 'POST') posts.push('POST');
          return new globalThis.Response('ok');
        },
      });
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(posts).toHaveLength(1);
  });
  it('allows only one actual dispatch when a stale single run races a combined run through a bare remote', async () => {
    const run = (args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    run(['init', '--bare', 'remote.git']);
    run(['-C', source, 'init', '-b', 'job-alert-data']);
    run(['-C', source, 'add', '-A']);
    run([
      '-C',
      source,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-m',
      'seed',
    ]);
    run(['-C', source, 'remote', 'add', 'origin', join(root, 'remote.git')]);
    run(['-C', source, 'push', 'origin', 'job-alert-data']);
    for (const name of ['single', 'combined'])
      run(['clone', '-b', 'job-alert-data', 'remote.git', name]);
    const staleTests = join(root, 'stale-tests');
    cpSync(testDir, staleTests, { recursive: true });
    unlinkSync(join(staleTests, 'combined-results', '2026-10-06.json'));
    unlinkSync(join(staleTests, 'combined-releases', '2026-10-06.json'));
    const worker = join(root, 'dispatch-worker.mjs');
    writeFileSync(
      worker,
      `import { appendFileSync } from 'node:fs';\nimport { dispatchAlert, persistRemoteClaim } from ${JSON.stringify(pathToFileURL(resolve('scripts/job-alert/dispatch.mjs')).href)};\nconst [dir,testDir,id,log]=process.argv.slice(2);\nconst now=new Date('2026-10-06T08:00:00+09:00');\nconst env={JOB_ALERT_DATA_DIR:dir,JOB_ALERT_TEST_DATA_DIR:testDir,JOB_ALERT_DESTINATION:'production',JOB_ALERT_LIVE:'true',JOB_ALERT_PRODUCTION_START_DATE:'2026-10-02',SLACK_WEBHOOK_URL:'https://hooks.slack.com/services/TTEST/BTEST/fake',CAREERGROUND_SITE_URL:'https://example.com',BAEUMZIP_URL:'https://example.com',GITHUB_SHA:'test-code-sha',GITHUB_RUN_ID:id,...(id==='single'?{JOB_ALERT_BATCH_DATE:'2026-10-01-A2'}:{})};\nawait dispatchAlert({env,now,persistClaim:async ledger=>persistRemoteClaim(env,now,ledger),fetchImpl:async (_url,init={})=>{if(init.method==='POST'){appendFileSync(log,id+'\\n');return new globalThis.Response('ok');}return new globalThis.Response('not found',{status:404});}});\n`,
    );
    const start = (name, testPath) =>
      new Promise((resolvePromise, reject) => {
        const child = spawn(
          process.execPath,
          [worker, join(root, name), testPath, name, join(root, 'dispatch-post.log')],
          { cwd: process.cwd(), stdio: 'pipe' },
        );
        child.on('error', reject);
        child.on('close', (code) => resolvePromise({ name, code }));
      });
    const results = await Promise.all([start('single', staleTests), start('combined', testDir)]);
    expect(results.filter((result) => result.code === 0)).toHaveLength(1);
    const winner = results.find((result) => result.code === 0).name;
    expect(readFileSync(join(root, 'dispatch-post.log'), 'utf8').trim()).toBe(winner);
    const remote = JSON.parse(
      run(['--git-dir', join(root, 'remote.git'), 'show', 'job-alert-data:ledger.json']).toString(),
    );
    expect(remote.deliveries['2026-10-06']).toMatchObject({ status: 'CLAIMED', runId: winner });
  }, 20_000);
});

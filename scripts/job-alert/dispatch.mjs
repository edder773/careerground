import process from 'node:process';
import { parseBatchId } from './batch-id.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { kstDateKey, kstMinutes } from './job-list.mjs';
import { getKoreanDispatchDecision } from '../slack/korean-business-day.mjs';
import { loadChallenges, sendDecision, sendJobAlert } from './send.mjs';
import { buildAlertMessage } from './slack-message.mjs';
import { buildApprovedUnion, combinedFingerprint } from './approved-union.mjs';
import {
  ledgerEntry,
  loadLedger,
  loadSubmissions,
  openBatchDates,
  readJson,
  saveLedger,
  writeJson,
} from './store.mjs';

const enabled = (value) => ['1', 'true'].includes(String(value ?? '').toLowerCase());
const dateKey = (value) =>
  /^\d{4}-\d{2}-\d{2}$/u.test(String(value)) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export function batchReadiness(dataDir, date) {
  if (!parseBatchId(date)) throw new Error('유효한 배치 식별자가 필요합니다.');
  const collectors = loadSubmissions(dataDir, date, 'collector');
  const reviewers = loadSubmissions(dataDir, date, 'reviewer');
  const complete = (items, kind, count) =>
    items.length === count &&
    Array.from({ length: count }, (_, i) => i + 1).every((slot) =>
      items.some(
        (item) =>
          item.slot === slot &&
          item.kind === kind &&
          item.date === date &&
          Array.isArray(item.jobs),
      ),
    );
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify(
        [...collectors, ...reviewers].map(({ kind, slot, date, jobs }) => ({
          kind,
          slot,
          date,
          jobs,
        })),
      ),
    )
    .digest('hex');
  return {
    date,
    fingerprint,
    collectorCount: collectors.length,
    reviewCount: reviewers.length,
    ready: complete(collectors, 'collector', 5) && complete(reviewers, 'reviewer', 3),
  };
}
// A delayed weekday 21:00 schedule still tests that evening's batch. Keep
// this separate from the actual send time, whose holiday/time guards remain.
const scheduledTestDate = (now) => {
  const slot = new Date(`${kstDateKey(now)}T21:00:00+09:00`);
  while (slot > now || [0, 6].includes(new Date(slot.getTime() + 9 * 60 * 60_000).getUTCDay())) {
    slot.setTime(slot.getTime() - 24 * 60 * 60_000);
  }
  return kstDateKey(slot);
};
const skip = (reason) => ({ status: 'skipped', reason });
const matchesRelease = (release, batchDate, readiness, codeSha) =>
  Boolean(
    release &&
    release.status === 'READY' &&
    release.batchDate === batchDate &&
    codeSha &&
    release.codeSha === codeSha &&
    release.fingerprint === readiness.fingerprint,
  );

const objectKey = (job) =>
  JSON.stringify([
    job.companyName,
    job.title,
    job.sourceName,
    job.sourceUrl,
    job.deadlineAt,
    job.rolling,
    job.careerScope,
    job.itRole ?? null,
  ]);

function combinedCore({ env, now, sourceLedger }) {
  const targetDate = String(env.JOB_ALERT_COMBINED_TARGET_DATE || '');
  const batchDates = String(env.JOB_ALERT_BATCH_DATES || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (
    !dateKey(targetDate) ||
    targetDate < kstDateKey(now) ||
    batchDates.length < 2 ||
    batchDates.some((batch) => !parseBatchId(batch) || parseBatchId(batch).date >= targetDate)
  ) {
    throw new Error('통합 대상 날짜와 서로 다른 이전 배치가 필요합니다.');
  }
  const targetTime = new Date(`${targetDate}T08:00:00+09:00`);
  const targetDecision = getKoreanDispatchDecision(targetTime);
  if (!targetDecision.shouldSend)
    throw new Error(`운영 대상일이 영업일이 아닙니다: ${targetDecision.reason}`);
  const open = openBatchDates(env.JOB_ALERT_DATA_DIR, sourceLedger, now);
  if (batchDates.some((date) => !open.includes(date)))
    throw new Error('열려 있는 승인 배치만 통합할 수 있습니다.');
  const union = buildApprovedUnion({
    dataDir: env.JOB_ALERT_DATA_DIR,
    testDir: env.JOB_ALERT_TEST_DATA_DIR,
    ledger: sourceLedger,
    now: targetTime,
    codeSha: env.GITHUB_SHA,
    batchDates,
    readiness: batchReadiness,
  });
  return {
    version: 1,
    targetDate,
    codeSha: env.GITHUB_SHA,
    batchDates: union.batchDates,
    batches: union.batches,
    jobs: union.jobs,
    ledgerFingerprint: combinedFingerprint(sourceLedger),
  };
}

const combinationMatchesCore = ({ env, now, core, sourceLedger }) => {
  if (
    !core ||
    core.version !== 1 ||
    !dateKey(core.targetDate) ||
    core.codeSha !== env.GITHUB_SHA ||
    !Array.isArray(core.batchDates) ||
    core.batchDates.length < 2 ||
    !Array.isArray(core.jobs) ||
    core.ledgerFingerprint !== combinedFingerprint(sourceLedger)
  )
    return false;
  let union;
  try {
    const targetTime = new Date(`${core.targetDate}T08:00:00+09:00`);
    const validationTime = now > targetTime ? now : targetTime;
    union = buildApprovedUnion({
      dataDir: env.JOB_ALERT_DATA_DIR,
      testDir: env.JOB_ALERT_TEST_DATA_DIR,
      ledger: sourceLedger,
      now: validationTime,
      codeSha: env.GITHUB_SHA,
      batchDates: core.batchDates,
      readiness: batchReadiness,
    });
  } catch {
    return false;
  }
  const tested = new Set(core.jobs.map(objectKey));
  return (
    JSON.stringify(union.batchDates) === JSON.stringify(core.batchDates) &&
    JSON.stringify(union.batches) === JSON.stringify(core.batches) &&
    union.jobs.every((job) => tested.has(objectKey(job)))
  );
};

async function dispatchCombinedTest({ env, now, fetchImpl }) {
  const live = !enabled(env.JOB_ALERT_DRY_RUN);
  const day = getKoreanDispatchDecision(now);
  if (!day.shouldSend) return skip(day.reason);
  if (!enabled(env.JOB_ALERT_FORCE) && kstMinutes(now) < 7 * 60) return skip('too-early');
  const sourceLedger = loadLedger(env.JOB_ALERT_DATA_DIR);
  if (!sourceLedger) throw new Error('운영 공고 기준선 원장이 없습니다.');
  if (
    !env.JOB_ALERT_TEST_DATA_DIR ||
    resolve(env.JOB_ALERT_TEST_DATA_DIR) === resolve(env.JOB_ALERT_DATA_DIR)
  ) {
    throw new Error('테스트 원장을 운영 원장과 분리해야 합니다.');
  }
  const core = combinedCore({ env, now, sourceLedger });
  const path = join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-results', `${core.targetDate}.json`);
  const previous = readJson(path);
  if (previous?.status === 'UNCERTAIN') throw new Error('통합 테스트 수신 여부가 불확실합니다.');
  if (previous?.status === 'SENT' && !enabled(env.JOB_ALERT_RETEST)) return skip('already-sent');
  if (enabled(env.JOB_ALERT_RETEST) && previous?.status !== 'SENT') {
    throw new Error('기존 통합 테스트 수신이 확인된 경우에만 재시험할 수 있습니다.');
  }
  const challenges = await loadChallenges(env, fetchImpl);
  const message = buildAlertMessage({
    date: core.targetDate,
    jobs: core.jobs,
    challenges,
    heldCount: 0,
    showEmptyJobs: true,
    siteUrl: env.CAREERGROUND_SITE_URL,
    baeumzipUrl: env.BAEUMZIP_URL,
  });
  message.text = `[테스트] ${message.text}`;
  message.blocks[0].text.text = `[테스트] ${message.blocks[0].text.text}`;
  message.blocks.splice(1, 0, {
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `통합 테스트 · 수집 배치 ${core.batchDates.join(', ')} · 운영 원장 미반영`,
      },
    ],
  });
  if (message.blocks.length > 50)
    throw new Error('Slack 블록 수 제한을 초과하여 알림을 전송할 수 없습니다.');
  const fingerprint = combinedFingerprint(core);
  const base = {
    mode: live ? 'live' : 'dry-run',
    destination: 'test',
    codeSha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID || null,
    core,
    fingerprint,
  };
  if (!live) return { status: 'dry-run', core, message };
  if (!base.runId) throw new Error('통합 테스트 실행 ID가 필요합니다.');
  const webhook = new globalThis.URL(String(env.SLACK_TEST_WEBHOOK_URL || ''));
  if (webhook.protocol !== 'https:' || webhook.hostname !== 'hooks.slack.com') {
    throw new Error('테스트 채널 전용 Slack 공식 Incoming Webhook 주소가 필요합니다.');
  }
  let response;
  try {
    response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      signal: globalThis.AbortSignal.timeout(15_000),
    });
  } catch (error) {
    writeJson(path, { ...base, status: 'UNCERTAIN' });
    throw error;
  }
  if (!response.ok) {
    writeJson(path, { ...base, status: 'UNCERTAIN' });
    throw new Error(`Slack 테스트 전송 오류: HTTP ${response.status}`);
  }
  writeJson(path, { ...base, status: 'SENT' });
  return { status: 'sent', destination: 'test', batchDates: core.batchDates, core, message };
}

export function approveCombinedTest({ env = process.env, now = new Date() } = {}) {
  const targetDate = String(env.JOB_ALERT_COMBINED_TARGET_DATE || '');
  if (!dateKey(targetDate)) throw new Error('통합 승인 대상 날짜가 필요합니다.');
  const receipt = readJson(
    join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-results', `${targetDate}.json`),
  );
  const sourceLedger = loadLedger(env.JOB_ALERT_DATA_DIR);
  if (
    !receipt ||
    receipt.mode !== 'live' ||
    receipt.status !== 'SENT' ||
    receipt.destination !== 'test' ||
    !receipt.runId ||
    receipt.codeSha !== env.GITHUB_SHA ||
    receipt.core?.targetDate !== targetDate ||
    receipt.fingerprint !== combinedFingerprint(receipt.core) ||
    !sourceLedger ||
    !combinationMatchesCore({ env, now, core: receipt.core, sourceLedger })
  ) {
    throw new Error('현재 코드와 배치의 정상 통합 테스트 발송 기록이 없습니다.');
  }
  const release = {
    status: 'READY',
    testRunId: receipt.runId,
    fingerprint: receipt.fingerprint,
    core: receipt.core,
    approvedAt: now.toISOString(),
  };
  writeJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-releases', `${targetDate}.json`), release);
  return release;
}

function approvedCombination({ env, now, today, sourceDir, sourceLedger, dates }) {
  const release = readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-releases', `${today}.json`));
  const receipt = readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-results', `${today}.json`));
  const core = release?.core;
  if (
    !core ||
    release.status !== 'READY' ||
    !receipt ||
    receipt.status !== 'SENT' ||
    receipt.mode !== 'live' ||
    receipt.destination !== 'test' ||
    release.testRunId !== receipt.runId ||
    !release.testRunId ||
    release.fingerprint !== combinedFingerprint(core) ||
    receipt.fingerprint !== release.fingerprint ||
    JSON.stringify(receipt.core) !== JSON.stringify(core) ||
    core.version !== 1 ||
    core.targetDate !== today ||
    core.codeSha !== env.GITHUB_SHA ||
    core.ledgerFingerprint !== combinedFingerprint(sourceLedger) ||
    !Array.isArray(core.batchDates) ||
    core.batchDates.length < 2 ||
    core.batchDates.some((batch) => !dates.includes(batch) || parseBatchId(batch).date >= today) ||
    !Array.isArray(core.jobs)
  )
    return null;
  let union;
  try {
    union = buildApprovedUnion({
      dataDir: sourceDir,
      testDir: env.JOB_ALERT_TEST_DATA_DIR,
      ledger: sourceLedger,
      now,
      codeSha: env.GITHUB_SHA,
      batchDates: core.batchDates,
      readiness: batchReadiness,
    });
  } catch {
    return null;
  }
  if (
    JSON.stringify(union.batchDates) !== JSON.stringify(core.batchDates) ||
    JSON.stringify(union.batches) !== JSON.stringify(core.batches)
  )
    return null;
  const tested = new Set(core.jobs.map(objectKey));
  if (union.jobs.some((job) => !tested.has(objectKey(job)))) return null;
  return union;
}

async function sendApprovedCombination({
  env,
  now,
  today,
  sourceDir,
  sourceLedger,
  union,
  live,
  fetchImpl,
  persistClaim,
}) {
  const decision = sendDecision({
    trigger: 'manual',
    now,
    ledger: sourceLedger,
    reviewCount: 3,
    live,
    force: enabled(env.JOB_ALERT_FORCE),
  });
  if (!decision.send) return skip(decision.reason);
  const final = { jobs: union.jobs, reviewCount: 3, heldCount: 0, quorum: 2, notPassed: 0 };
  const pending = { date: union.batchDates.at(-1), batches: union.batchDates, jobs: union.jobs };
  const challenges = await loadChallenges(env, fetchImpl);
  const message = buildAlertMessage({
    date: today,
    jobs: union.jobs,
    challenges,
    heldCount: 0,
    showEmptyJobs: true,
    siteUrl: env.CAREERGROUND_SITE_URL,
    baeumzipUrl: env.BAEUMZIP_URL,
  });
  message.blocks.splice(1, 0, {
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `수집 배치 ${union.batchDates.join(', ')}` }],
  });
  if (message.blocks.length > 50)
    throw new Error('Slack 블록 수 제한을 초과하여 알림을 전송할 수 없습니다.');
  const delivery = {
    mode: live ? 'live' : 'dry-run',
    trigger: 'manual',
    at: now.toISOString(),
    jobCount: final.jobs.length,
    heldCount: 0,
    reviewCount: 3,
    batches: union.batchDates,
  };
  if (!live) return { destination: 'production', status: 'dry-run', final, pending, message };
  if (!env.GITHUB_RUN_ID) throw new Error('중복 방지를 위한 운영 실행 ID가 필요합니다.');
  const webhook = new globalThis.URL(String(env.SLACK_WEBHOOK_URL || ''));
  if (webhook.protocol !== 'https:' || webhook.hostname !== 'hooks.slack.com') {
    throw new Error('Slack 공식 Incoming Webhook 주소가 필요합니다.');
  }
  sourceLedger.deliveries[today] = {
    ...delivery,
    status: 'CLAIMED',
    runId: env.GITHUB_RUN_ID || null,
  };
  await persistClaim(sourceLedger);
  let response;
  try {
    response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      signal: globalThis.AbortSignal.timeout(15_000),
    });
  } catch (error) {
    sourceLedger.deliveries[today] = { ...delivery, status: 'UNCERTAIN' };
    saveLedger(sourceDir, sourceLedger, now);
    throw error;
  }
  if (!response.ok) {
    sourceLedger.deliveries[today] = { ...delivery, status: 'UNCERTAIN' };
    saveLedger(sourceDir, sourceLedger, now);
    throw new Error(`Slack 전송 오류: HTTP ${response.status}`);
  }
  sourceLedger.deliveries[today] = { ...delivery, status: 'SENT' };
  sourceLedger.sentJobs.push(...union.jobs.map((job) => ledgerEntry(job, today)));
  saveLedger(sourceDir, sourceLedger, now);
  return {
    destination: 'production',
    status: 'sent',
    batchDates: union.batchDates,
    final,
    pending,
    message,
  };
}

// Called only by the production CLI for a combined message. A successful
// remote read-back of the claim is required before the first Slack POST.
export function persistRemoteClaim(env, now, ledger) {
  const sourceDir = resolve(env.JOB_ALERT_DATA_DIR);
  saveLedger(sourceDir, ledger, now);
  const claimEnv = {
    ...env,
    JOB_ALERT_DATA_DIR: sourceDir,
    JOB_ALERT_DATA_BRANCH: 'job-alert-data',
  };
  execFileSync(
    'bash',
    [resolve('scripts/job-alert/data-branch.sh'), 'save', `claim ${env.GITHUB_RUN_ID || 'manual'}`],
    { env: claimEnv, stdio: 'pipe' },
  );
  execFileSync(
    'git',
    ['-C', sourceDir, 'fetch', '--quiet', '--depth=1', 'origin', 'job-alert-data'],
    { env: claimEnv, stdio: 'pipe' },
  );
  const remote = execFileSync('git', ['-C', sourceDir, 'show', 'FETCH_HEAD:ledger.json'], {
    env: claimEnv,
    encoding: 'utf8',
  });
  const local = readFileSync(join(sourceDir, 'ledger.json'), 'utf8');
  if (remote !== local) throw new Error('원격 발송 선점 기록 재확인에 실패했습니다.');
}
export async function dispatchAlert({
  env = process.env,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  persistClaim = async (ledger) => saveLedger(env.JOB_ALERT_DATA_DIR, ledger, now),
} = {}) {
  const destination = env.JOB_ALERT_DESTINATION || 'production';
  if (!['test', 'production'].includes(destination)) throw new Error('알 수 없는 발송 대상입니다.');
  const today = kstDateKey(now);
  const live = !enabled(env.JOB_ALERT_DRY_RUN);
  if (destination === 'production') {
    if (!enabled(env.JOB_ALERT_LIVE)) return skip('production-disabled');
    if (!dateKey(env.JOB_ALERT_PRODUCTION_START_DATE))
      throw new Error('유효한 운영 시작 날짜를 설정해야 합니다.');
    if (today < env.JOB_ALERT_PRODUCTION_START_DATE) return skip('before-production-start');
    if (kstMinutes(now) < 8 * 60) return skip('before-08:00');
  }
  const sourceDir = env.JOB_ALERT_DATA_DIR;
  const sourceLedger = loadLedger(sourceDir);
  if (!sourceLedger) throw new Error('운영 공고 기준선 원장이 없습니다.');
  if (destination === 'test' && enabled(env.JOB_ALERT_COMBINED_TEST)) {
    return dispatchCombinedTest({ env, now, fetchImpl });
  }
  if (
    destination === 'production' &&
    env.JOB_ALERT_BATCH_DATE &&
    (!parseBatchId(env.JOB_ALERT_BATCH_DATE) ||
      parseBatchId(env.JOB_ALERT_BATCH_DATE).date >= today)
  )
    throw new Error('운영 발송은 이전 날짜에 수집·검증한 배치만 사용합니다.');
  const existingDelivery = sourceLedger.deliveries[today];
  if (destination === 'production' && existingDelivery?.mode === 'live') {
    if (existingDelivery.status === 'SENT') return skip('already-sent');
    throw new Error('delivery-uncertain: 운영 Slack 수신을 직접 확인해야 합니다.');
  }
  const dates = openBatchDates(sourceDir, sourceLedger, now);
  const hasCombinedIntent =
    destination === 'production' &&
    Boolean(
      readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-results', `${today}.json`)) ||
      readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'combined-releases', `${today}.json`)),
    );
  if (hasCombinedIntent && env.JOB_ALERT_BATCH_DATE) return skip('combined-approval-required');
  if (destination === 'production' && !env.JOB_ALERT_BATCH_DATE) {
    const union = approvedCombination({ env, now, today, sourceDir, sourceLedger, dates });
    if (union)
      return sendApprovedCombination({
        env,
        now,
        today,
        sourceDir,
        sourceLedger,
        union,
        live,
        fetchImpl,
        persistClaim,
      });
    // A declared combined run is an atomic intent: falling back to one batch
    // would silently lose part of that intent when approval becomes stale.
    if (hasCombinedIntent)
      throw new Error(
        'combined-approval-invalid: 통합 테스트 또는 승인과 현재 원본이 일치하지 않습니다.',
      );
  }
  const batchDate =
    env.JOB_ALERT_BATCH_DATE ||
    (destination === 'test'
      ? env.GITHUB_EVENT_NAME === 'schedule'
        ? scheduledTestDate(now)
        : today
      : dates.find((batch) => {
          if (parseBatchId(batch).date >= today) return false;
          const readiness = batchReadiness(sourceDir, batch);
          if (!readiness.ready) return false;
          const release = readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'releases', `${batch}.json`));
          return matchesRelease(release, batch, readiness, env.GITHUB_SHA);
        }));
  if (!batchDate) return skip('no-reviewed-prior-batch');
  const identity = parseBatchId(batchDate);
  if (
    !identity ||
    identity.date > today ||
    (destination === 'production' && identity.date >= today)
  )
    throw new Error('운영 발송은 이전 날짜에 수집·검증한 배치만 사용합니다.');
  const readiness = batchReadiness(sourceDir, batchDate);
  if (!readiness.ready)
    throw new Error(
      `배치 미완료: ${batchDate}, 수집 ${readiness.collectorCount}/5, 검증 ${readiness.reviewCount}/3`,
    );
  if (destination === 'production') {
    const release = readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'releases', `${batchDate}.json`));
    if (!matchesRelease(release, batchDate, readiness, env.GITHUB_SHA))
      throw new Error('해당 배치와 코드의 테스트·확인 승인 기록이 없습니다.');
    if (sourceLedger.deliveries[today]?.mode === 'live') return skip('already-sent');
    if (!dates.includes(batchDate)) return skip('batch-closed');
    if (live) {
      const decision = sendDecision({
        trigger: 'manual',
        now,
        ledger: sourceLedger,
        reviewCount: 3,
        live,
        force: enabled(env.JOB_ALERT_FORCE),
      });
      if (!decision.send) return skip(decision.reason);
      if (!env.GITHUB_RUN_ID) throw new Error('중복 방지를 위한 운영 실행 ID가 필요합니다.');
      sourceLedger.deliveries[today] = {
        mode: 'live',
        status: 'CLAIMED',
        batches: [batchDate],
        at: now.toISOString(),
        runId: env.GITHUB_RUN_ID,
      };
      await persistClaim(sourceLedger);
      // The durable claim remains on the remote until sendJobAlert replaces it.
      // Remove it only from this in-memory ledger so that the existing send
      // path can proceed without interpreting our own claim as a prior send.
      delete sourceLedger.deliveries[today];
    }
    const result = await sendJobAlert({
      dataDir: sourceDir,
      ledger: sourceLedger,
      env,
      trigger: 'manual',
      live,
      force: enabled(env.JOB_ALERT_FORCE),
      fetchImpl,
      now,
      batchDate,
      allowEmpty: true,
    });
    return { destination, batchDate, readiness, ...result };
  }
  const testDir = env.JOB_ALERT_TEST_DATA_DIR;
  if (!testDir || resolve(testDir) === resolve(sourceDir))
    throw new Error('테스트 원장을 운영 원장과 분리해야 합니다.');
  const testLedger = readJson(join(testDir, 'ledger.json'), { deliveries: {} });
  const previous =
    readJson(join(testDir, 'results', `${batchDate}.json`)) ||
    (testLedger.deliveries[today]?.batchDate === batchDate ? testLedger.deliveries[today] : null);
  const isolated = mkdtempSync(join(tmpdir(), 'job-alert-test-'));
  try {
    cpSync(join(sourceDir, 'batches', batchDate), join(isolated, 'batches', batchDate), {
      recursive: true,
    });
    const ledger = {
      sentJobs: globalThis.structuredClone(sourceLedger.sentJobs),
      // Each batch has its own receipt; a morning recovery must not block tonight's test.
      deliveries: previous ? { [today]: globalThis.structuredClone(previous) } : {},
    };
    if (enabled(env.JOB_ALERT_RETEST)) {
      if (ledger.deliveries[today]?.status === 'UNCERTAIN')
        throw new Error('수신 여부가 불확실한 테스트는 Slack 확인 후 수동 복구가 필요합니다.');
      delete ledger.deliveries[today];
    }
    const prior = JSON.stringify(ledger.deliveries[today]);
    const webhook = String(env.SLACK_TEST_WEBHOOK_URL || '');
    if (live && !webhook) throw new Error('테스트 채널 전용 SLACK_TEST_WEBHOOK_URL이 필요합니다.');
    const testFetch = async (url, init = {}) => {
      if (init.method !== 'POST') return fetchImpl(url, init);
      if (String(url) !== webhook) throw new Error('테스트 발송 주소 불일치');
      const message = JSON.parse(init.body);
      message.text = '[테스트] ' + message.text;
      message.blocks[0].text.text = '[테스트] ' + message.blocks[0].text.text;
      message.blocks.splice(1, 0, {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `테스트 채널 전용 · 수집 배치 ${batchDate} · 운영 발송 기록에 반영하지 않습니다.`,
          },
        ],
      });
      return fetchImpl(url, { ...init, body: JSON.stringify(message) });
    };
    let result;
    try {
      result = await sendJobAlert({
        dataDir: isolated,
        ledger,
        env: { ...env, SLACK_WEBHOOK_URL: webhook },
        trigger: 'manual',
        live,
        force: enabled(env.JOB_ALERT_FORCE),
        fetchImpl: testFetch,
        now,
        batchDate,
        allowEmpty: true,
      });
      return { destination, batchDate, readiness, ...result };
    } finally {
      const delivery = ledger.deliveries[today];
      if (delivery && JSON.stringify(delivery) !== prior) {
        const record = {
          ...delivery,
          destination: 'test',
          batchDate,
          fingerprint: readiness.fingerprint,
          codeSha: env.GITHUB_SHA || null,
          runId: env.GITHUB_RUN_ID || null,
        };
        testLedger.deliveries[today] = record;
        writeJson(join(testDir, 'ledger.json'), testLedger);
        writeJson(join(testDir, 'results', `${batchDate}.json`), record);
      }
    }
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
}
export function approveTest({ env = process.env, now = new Date() } = {}) {
  const batchDate = env.JOB_ALERT_BATCH_DATE || kstDateKey(now);
  if (!parseBatchId(batchDate)) throw new Error('승인할 배치 식별자가 필요합니다.');
  const readiness = batchReadiness(env.JOB_ALERT_DATA_DIR, batchDate);
  const result = readJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'results', `${batchDate}.json`));
  if (
    !result ||
    result.mode !== 'live' ||
    result.status !== 'SENT' ||
    result.reviewCount !== 3 ||
    result.heldCount !== 0 ||
    result.batchDate !== batchDate ||
    !env.GITHUB_SHA ||
    result.codeSha !== env.GITHUB_SHA ||
    !readiness.ready ||
    result.fingerprint !== readiness.fingerprint
  )
    throw new Error('이 코드와 배치의 정상 테스트 발송 기록이 없습니다.');
  const release = {
    status: 'READY',
    batchDate,
    fingerprint: readiness.fingerprint,
    codeSha: env.GITHUB_SHA,
    testRunId: result.runId,
    jobCount: result.jobCount,
    reviewCount: result.reviewCount,
    approvedAt: now.toISOString(),
  };
  writeJson(join(env.JOB_ALERT_TEST_DATA_DIR, 'releases', `${batchDate}.json`), release);
  return release;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const now = new Date();
    const result =
      process.env.JOB_ALERT_COMBINED_APPROVE === 'true'
        ? approveCombinedTest({ now })
        : process.env.JOB_ALERT_APPROVE === 'true'
          ? approveTest({ now })
          : await dispatchAlert({
              now,
              persistClaim: async (ledger) => persistRemoteClaim(process.env, now, ledger),
            });
    const summary = {
      status: result.status,
      reason: result.reason ?? null,
      destination: result.destination ?? null,
      batchDate: result.batchDate ?? null,
      jobCount: result.final?.jobs.length ?? result.jobCount ?? null,
      reviewCount: result.final?.reviewCount ?? result.reviewCount ?? null,
      heldCount: result.final?.heldCount ?? null,
    };
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## Job alert\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '알리미 처리 실패';
    process.stderr.write(
      `${message.replace(/https:\/\/hooks\.slack\.com\/[^\s]+/gu, '[redacted webhook]')}\n`,
    );
    process.exitCode = 1;
  }
}

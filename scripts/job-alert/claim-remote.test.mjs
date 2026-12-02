import process from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

it('allows only one POST after single and combined claims compete through a real git remote', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-alert-claim-race-'));
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'pipe' });
  try {
    run('git', ['init', '--bare', 'remote.git']);
    run('git', ['clone', 'remote.git', 'seed']);
    run('git', ['-C', 'seed', 'switch', '-c', 'job-alert-data']);
    writeFileSync(
      join(root, 'seed', 'ledger.json'),
      JSON.stringify({ sentJobs: [], deliveries: {} }),
    );
    run('git', ['-C', 'seed', 'add', 'ledger.json']);
    run('git', [
      '-C',
      'seed',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-m',
      'seed',
    ]);
    run('git', ['-C', 'seed', 'push', 'origin', 'job-alert-data']);
    for (const name of ['one', 'two'])
      run('git', ['clone', '-b', 'job-alert-data', 'remote.git', name]);
    const worker = join(root, 'worker.mjs');
    writeFileSync(
      worker,
      `import { appendFileSync } from 'node:fs';\nimport { persistRemoteClaim } from ${JSON.stringify(pathToFileURL(resolve('scripts/job-alert/dispatch.mjs')).href)};\nconst dir=process.argv[2], id=process.argv[3], log=process.argv[4];\nconst now=new Date('2026-10-06T08:00:00+09:00');\nconst batches=id==='one'?['2026-10-01-A2']:['2026-10-01-A2','2026-10-02'];\nconst ledger={sentJobs:[], deliveries:{'2026-10-06':{mode:'live',status:'CLAIMED',batches,runId:id}}};\npersistRemoteClaim({...process.env,JOB_ALERT_DATA_DIR:dir,GITHUB_RUN_ID:id},now,ledger);\nappendFileSync(log,id+'\\n');\n`,
    );
    const start = (name) =>
      new Promise((resolvePromise, reject) => {
        const child = spawn(
          process.execPath,
          [worker, join(root, name), name, join(root, 'post.log')],
          { cwd: process.cwd(), stdio: 'pipe' },
        );
        let stderr = '';
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        child.on('error', reject);
        child.on('close', (code) => resolvePromise({ name, code, stderr }));
      });
    const results = await Promise.all([start('one'), start('two')]);
    expect(results.filter((result) => result.code === 0)).toHaveLength(1);
    const winner = results.find((result) => result.code === 0).name;
    const loser = results.find((result) => result.code !== 0).name;
    expect(readFileSync(join(root, 'post.log'), 'utf8').trim()).toBe(winner);
    // Simulate the workflow's unconditional final save after the failed claim.
    execFileSync('bash', [resolve('scripts/job-alert/data-branch.sh'), 'save', 'always'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        JOB_ALERT_DATA_DIR: join(root, loser),
        JOB_ALERT_DATA_BRANCH: 'job-alert-data',
      },
      stdio: 'pipe',
    });
    const remote = JSON.parse(
      run('git', [
        '--git-dir',
        join(root, 'remote.git'),
        'show',
        'job-alert-data:ledger.json',
      ]).toString(),
    );
    expect(remote.deliveries['2026-10-06']).toMatchObject({ status: 'CLAIMED', runId: winner });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/job-alert.yml', 'utf8');

describe('job alert workflow', () => {
  it('does not schedule or automatically trigger job alert workflows', () => {
    for (const path of [
      '.github/workflows/job-alert.yml',
      '.github/workflows/job-alert-test.yml',
      '.github/workflows/daily-slack-digest.yml',
    ]) {
      const source = readFileSync(path, 'utf8');
      const triggers = source.split('\non:\n')[1]?.split('\npermissions:')[0];
      expect(triggers).toBeDefined();
      expect(triggers).not.toMatch(/^ {2}(?:schedule|issues|workflow_run|repository_dispatch):/mu);
      expect(triggers).toMatch(/^ {2}workflow_dispatch:/mu);
    }
  });
  it('keeps one-line run commands free of YAML comment markers', () => {
    // " #" starts a YAML comment and silently truncates a plain one-line command.
    const truncated = workflow.split('\n').filter((line) => /^\s+run: [^|>].*\s#/u.test(line));
    expect(truncated).toEqual([]);
  });
});

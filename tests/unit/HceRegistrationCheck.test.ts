import { spawnSync } from 'child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const SCRIPT = join(__dirname, '../../scripts/check-hce-registration.sh');
const LOCAL_LINK = 'ComponentInfo{app.metevo.wallet/app.metevo.wallet.localelink.MetevoLocalLinkApduService}';
const CONTACT = 'ComponentInfo{app.metevo.wallet/app.metevo.wallet.contactnfc.MetevoContactNfcApduService}';
const OTHER_APP = 'ComponentInfo{com.example.other/com.example.other.HceService}';

function aidBlock(aid: string, defaultService: string | null): string {
  const route =
    defaultService === null ? '' : `        *DEFAULT* ApduService: ${defaultService}, UID: 10300, description: test\n`;
  return `    "${aid}" (category: other)\n${route}\n`;
}

function runCheck(dumpsys: string): { status: number | null; stdout: string } {
  const dir = mkdtempSync(join(tmpdir(), 'hce-check-'));
  try {
    writeFileSync(join(dir, 'dumpsys.txt'), `    AID cache entries: \n${dumpsys}    Service preferred by foreground app: null\n`);
    const fakeAdb = join(dir, 'adb');
    writeFileSync(fakeAdb, `#!/usr/bin/env bash\ncat "${join(dir, 'dumpsys.txt')}"\n`);
    chmodSync(fakeAdb, 0o755);
    const result = spawnSync('bash', [SCRIPT], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
    });
    return { status: result.status, stdout: result.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('scripts/check-hce-registration.sh', () => {
  test('passes when each AID defaults to its own METEVO service', () => {
    const result = runCheck(aidBlock('F04D455445564F01', LOCAL_LINK) + aidBlock('F04D455445564F02', CONTACT));
    expect(result.status).toBe(0);
    expect(result.stdout.match(/^OK/gm)).toHaveLength(2);
  });

  test('accepts the short component form', () => {
    const result = runCheck(
      aidBlock('F04D455445564F01', 'ComponentInfo{app.metevo.wallet/.localelink.MetevoLocalLinkApduService}') +
        aidBlock('F04D455445564F02', 'ComponentInfo{app.metevo.wallet/.contactnfc.MetevoContactNfcApduService}'),
    );
    expect(result.status).toBe(0);
  });

  test('fails when another app owns the default route', () => {
    const result = runCheck(aidBlock('F04D455445564F01', LOCAL_LINK) + aidBlock('F04D455445564F02', OTHER_APP));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('NOT DEFAULT F04D455445564F02');
  });

  test('fails when the AID is registered but has no default', () => {
    const result = runCheck(aidBlock('F04D455445564F01', LOCAL_LINK) + aidBlock('F04D455445564F02', null));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('NOT DEFAULT F04D455445564F02');
  });

  test('fails when an AID routes to the other METEVO service', () => {
    const result = runCheck(aidBlock('F04D455445564F01', CONTACT) + aidBlock('F04D455445564F02', CONTACT));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('NOT DEFAULT F04D455445564F01');
  });

  test('fails when an AID is missing from the cache', () => {
    const result = runCheck(aidBlock('F04D455445564F01', LOCAL_LINK));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('MISSING     F04D455445564F02');
  });

  test('a default line of the next block never counts for an AID without one', () => {
    const result = runCheck(aidBlock('F04D455445564F02', null) + aidBlock('F04D455445564F01', CONTACT));
    expect(result.stdout).toContain('NOT DEFAULT F04D455445564F02');
  });
});

import fs from 'fs';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('QVAC Android native packaging (issue #15)', () => {
  test('pins NDK 29+ and stages its libc++_shared.so ahead of React Native AARs', () => {
    const appGradle = fs.readFileSync(path.join(REPO_ROOT, 'android/app/build.gradle'), 'utf8');
    const rootGradle = fs.readFileSync(path.join(REPO_ROOT, 'android/build.gradle'), 'utf8');

    const appNdkMatch = appGradle.match(/ndkVersion\s+["'](\d+)\./);
    expect(appNdkMatch).not.toBeNull();
    expect(Number(appNdkMatch![1])).toBeGreaterThanOrEqual(29);

    const rootNdkMatch = rootGradle.match(/ext\.ndkVersion\s*=\s*["'](\d+)\./);
    expect(rootNdkMatch).not.toBeNull();
    expect(Number(rootNdkMatch![1])).toBeGreaterThanOrEqual(29);

    expect(appGradle).toContain('stageNdkCxxRuntime');
    expect(appGradle).toContain('**/libc++_shared.so');
    // The staged directory must be invalidated and cleared when the requested
    // ABI changes, or x86_64 builds reuse the arm64-only output.
    expect(appGradle).toContain('inputs.property("activeAbis"');
    expect(appGradle).toContain('delete(outRoot)');
  });

  test('does not patch @qvac/sdk to rewrite linked: addons into file:// .so URLs', () => {
    const patchesDir = path.join(REPO_ROOT, 'patches');
    const qvacPatches = fs
      .readdirSync(patchesDir)
      .filter((name) => name.startsWith('@qvac+sdk+'));

    for (const file of qvacPatches) {
      const content = fs.readFileSync(path.join(patchesDir, file), 'utf8');
      expect(content).not.toContain('rewriteLinkedAddons');
    }
  });
});

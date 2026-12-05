import { createClipHandoff } from '../../src/voice/clipHandoff';

describe('createClipHandoff', () => {
  test('a normal release waits for the clip the stop produces', async () => {
    const handoff = createClipHandoff();
    const clip = handoff.take(async () => {
      setTimeout(() => handoff.deliver('file:///turn.m4a'), 0);
      return true;
    });
    await expect(clip).resolves.toBe('file:///turn.m4a');
  });

  test('a clip finished by the silence auto-stop is handed to the later release', async () => {
    const handoff = createClipHandoff();
    handoff.deliver('file:///auto-stopped.m4a');
    const stop = jest.fn(async () => false);

    await expect(handoff.take(stop)).resolves.toBe('file:///auto-stopped.m4a');
    expect(stop).not.toHaveBeenCalled();
  });

  test('a release on an idle recorder with no clip resolves null instead of hanging', async () => {
    const handoff = createClipHandoff();
    await expect(handoff.take(async () => false)).resolves.toBeNull();
  });

  test('a stop that throws resolves null', async () => {
    const handoff = createClipHandoff();
    await expect(
      handoff.take(async () => {
        throw new Error('recorder gone');
      }),
    ).resolves.toBeNull();
  });

  test('a release while the auto-stop is still stopping waits for its clip', async () => {
    const handoff = createClipHandoff();
    const clip = handoff.take(async () => true);
    handoff.deliver('file:///late.m4a');
    await expect(clip).resolves.toBe('file:///late.m4a');
  });

  test('reset drops a clip left over from an older recording', async () => {
    const handoff = createClipHandoff();
    handoff.deliver('file:///old.m4a');
    handoff.reset();
    await expect(handoff.take(async () => false)).resolves.toBeNull();
  });

  test('each clip is handed out once', async () => {
    const handoff = createClipHandoff();
    handoff.deliver('file:///once.m4a');
    await expect(handoff.take(async () => false)).resolves.toBe('file:///once.m4a');
    await expect(handoff.take(async () => false)).resolves.toBeNull();
  });
});

import { createSessionGuard } from '../../src/services/metevo/sessionGuard';

describe('wallet worklet session guard', () => {
  test('forgets the seed once cleared', () => {
    const guard = createSessionGuard();
    guard.stageSecrets('fake test seed, never a real one', 'fake-password');

    guard.clearSecrets();

    expect(() => guard.requireSecrets()).toThrow('not staged');
  });

  test('rejects a second node until the first one is released', () => {
    const guard = createSessionGuard();
    const first = {};
    const second = {};
    guard.bind(first);

    expect(() => guard.assertCanBind(first)).not.toThrow();
    expect(() => guard.assertCanBind(second)).toThrow('second RLN node');

    guard.releaseNode();
    expect(() => guard.assertCanBind(second)).not.toThrow();
  });
});

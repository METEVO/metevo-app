import {
  BackActionStack,
  IGNORE_BACK,
  canCancelPaymentStage,
  dismissInboxRequest,
} from '../../src/utils/backActionStack';

describe('BackActionStack', () => {
  it('runs the fallback when no card registered an action', () => {
    const stack = new BackActionStack();
    const fallback = jest.fn();

    stack.handle(fallback);

    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('runs only the newest registered action', () => {
    const stack = new BackActionStack();
    const older = jest.fn();
    const newer = jest.fn();
    const fallback = jest.fn();
    stack.push(older);
    stack.push(newer);

    stack.handle(fallback);

    expect(newer).toHaveBeenCalledTimes(1);
    expect(older).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });

  it('removes only the entry of the card that unmounts', () => {
    const stack = new BackActionStack();
    const older = jest.fn();
    const newer = jest.fn();
    const olderId = stack.push(older);
    stack.push(newer);

    stack.remove(olderId);
    stack.handle(jest.fn());

    expect(stack.size).toBe(1);
    expect(newer).toHaveBeenCalledTimes(1);
  });

  it('falls back again once every action is removed', () => {
    const stack = new BackActionStack();
    const fallback = jest.fn();
    stack.remove(stack.push(jest.fn()));

    stack.handle(fallback);

    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('swallows Back without closing the card while money is moving', () => {
    const stack = new BackActionStack();
    const fallback = jest.fn();
    stack.push(IGNORE_BACK);

    stack.handle(fallback);

    expect(fallback).not.toHaveBeenCalled();
  });

  it('refuses cancel during authorizing, submitting, and watching', () => {
    expect(canCancelPaymentStage('authorizing')).toBe(false);
    expect(canCancelPaymentStage('submitting')).toBe(false);
    expect(canCancelPaymentStage('watching')).toBe(false);
    expect(canCancelPaymentStage('review')).toBe(true);
    expect(canCancelPaymentStage('requesting')).toBe(true);
    expect(canCancelPaymentStage('unknown')).toBe(true);
  });

  it('dismiss(requestId) leaves a newer pending invoice request intact', () => {
    const newer = {
      requestId: 'req-new',
      amountUsd: 5,
    };
    const handled = new Set<string>();

    const afterStaleDismiss = dismissInboxRequest(newer, handled, 'req-old');
    expect(afterStaleDismiss).toBe(newer);
    expect(handled.has('req-old')).toBe(true);
    expect(handled.has('req-new')).toBe(false);

    const afterMatchingDismiss = dismissInboxRequest(newer, handled, 'req-new');
    expect(afterMatchingDismiss).toBeNull();
    expect(handled.has('req-new')).toBe(true);
  });

  it('keeps answering repeated Back presses with the same action', () => {
    const stack = new BackActionStack();
    const action = jest.fn();
    const fallback = jest.fn();
    stack.push(action);

    stack.handle(fallback);
    stack.handle(fallback);
    stack.handle(fallback);

    expect(action).toHaveBeenCalledTimes(3);
    expect(fallback).not.toHaveBeenCalled();
  });
});

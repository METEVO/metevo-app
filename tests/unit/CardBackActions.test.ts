import { IGNORE_BACK } from '../../src/utils/backActionStack';
import {
  inPersonBackAction,
  invoiceRequestBackAction,
  receiveBackAction,
  sendPaymentBackAction,
} from '../../src/utils/cardBackActions';

const finish = () => undefined;

describe('receive card Back', () => {
  const actions = {
    stopWaiting: () => undefined,
    stopLocalReceive: () => undefined,
    backToCompose: () => undefined,
  };
  test.each([
    ['compose', null],
    ['creating', IGNORE_BACK],
    ['waiting', actions.stopWaiting],
    ['local-preparing', actions.stopLocalReceive],
    ['local-serving', actions.stopLocalReceive],
    ['received', actions.backToCompose],
    ['request-error', actions.backToCompose],
    ['local-received', actions.backToCompose],
    ['local-error', actions.backToCompose],
  ] as const)('%s', (stage, expected) => {
    expect(receiveBackAction(stage, actions)).toBe(expected);
  });
});

describe('send card Back', () => {
  test.each([
    ['idle', finish],
    ['requesting', finish],
    ['review', finish],
    ['authorizing', IGNORE_BACK],
    ['submitting', IGNORE_BACK],
    ['watching', IGNORE_BACK],
    ['settled', finish],
    ['failed', finish],
    ['unknown', finish],
    ['error', finish],
  ] as const)('%s', (stage, expected) => {
    expect(sendPaymentBackAction(stage, finish)).toBe(expected);
  });
});

describe('in-person card Back', () => {
  test.each([
    ['idle', finish],
    ['scanning', finish],
    ['fetching', finish],
    ['review', finish],
    ['paying', IGNORE_BACK],
    ['watching', IGNORE_BACK],
    ['settled', finish],
    ['failed', finish],
    ['unknown', finish],
    ['error', finish],
  ] as const)('%s', (stage, expected) => {
    expect(inPersonBackAction(stage, finish)).toBe(expected);
  });
});

describe('invoice request card Back', () => {
  const leaveUnanswered = () => undefined;
  test.each([
    ['review', leaveUnanswered],
    ['creating', IGNORE_BACK],
    ['sent', null],
    ['declined', null],
    ['error', null],
  ] as const)('%s', (stage, expected) => {
    expect(invoiceRequestBackAction(stage, leaveUnanswered)).toBe(expected);
  });
});

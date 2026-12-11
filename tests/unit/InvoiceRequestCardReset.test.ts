import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';

const mockDecline = jest.fn(async () => undefined);
const mockAccept = jest.fn(async () => undefined);
const mockDismiss = jest.fn();
const mockWatchPayment = jest.fn(async () => ({ status: 'settled' as const, transfer: null }));
const mockStopWatching = jest.fn();
const mockRecordSettledPayment = jest.fn(async (..._args: unknown[]) => undefined);
const mockWatcher = { watchPayment: mockWatchPayment, stopWatching: mockStopWatching };

jest.mock('react-native', () => ({ View: 'View', Text: 'Text' }));
jest.mock('../../src/assets/voice_attention_dark.svg', () => 'AttentionVoice');
jest.mock('../../src/assets/voice_success_dark.svg', () => 'SuccessVoice');
jest.mock('../../src/components/styles', () => ({ layout: { rowGap: 12, panelGap: 12, buttonGap: 12 } }));
jest.mock('../../src/design/ThemeContext', () => ({
  useThemedStyles: (factory: (theme: unknown) => unknown) =>
    factory({
      typography: { title: {}, body: {}, caption: {} },
      voiceStates: {
        idle: { ink: '#000' },
        processing: { ink: '#000' },
        attention: { ink: '#f00' },
      },
      colors: { surface: '#fff', border: '#ccc', text: '#000', primary: '#00f', onPrimary: '#fff' },
    }),
}));
jest.mock('../../src/hooks/useBackAction', () => ({ useBackAction: jest.fn() }));
jest.mock('../../src/components/AttentionSignal', () => ({ useAttentionSignal: jest.fn() }));
jest.mock('../../src/hooks/useInvoiceInbox', () => ({
  relayErrorMessage: () => 'relay error',
  useInvoiceInbox: () => ({
    pending: null,
    error: null,
    accept: mockAccept,
    decline: mockDecline,
    dismiss: mockDismiss,
  }),
}));
jest.mock('../../src/hooks/useWalletSession', () => ({
  useWalletSession: () => ({
    wallet: { nodePubkey: 'alice-pubkey' },
    checkPayment: jest.fn(async () => 'settled'),
    createUsdmInvoice: jest.fn(async () => ({ invoice: 'lnbcrt1test', paymentHash: 'ab'.repeat(32) })),
  }),
}));
jest.mock('../../src/hooks/useTransferWatcher', () => ({
  useTransferWatcher: () => mockWatcher,
}));
jest.mock('../../src/services/metevo/paymentJournal', () => ({
  recordSettledPayment: (...args: unknown[]) => mockRecordSettledPayment(...args),
}));
const mockFiles: Record<string, string> = {};
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/docs/',
  getInfoAsync: jest.fn(async (path: string) => ({ exists: path in mockFiles })),
  readAsStringAsync: jest.fn(async (path: string) => mockFiles[path]),
  writeAsStringAsync: jest.fn(async (path: string, value: string) => {
    mockFiles[path] = value;
  }),
}));
jest.mock('../../src/services/metevo/tacton', () => ({ playTacton: jest.fn() }));
jest.mock('../../src/services/spokenInteraction', () => ({ speakAnnouncement: jest.fn() }));
jest.mock('../../src/components/ui/ActionButton', () => ({
  ActionButton: ({ label, onPress }: { label: string; onPress?: () => void }) =>
    React.createElement('ActionButton', { label, onPress }),
}));

import { InvoiceRequestCard } from '../../src/components/intent-cards/InvoiceRequestCard';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function renderedText(tree: ReactTestRenderer): string {
  return JSON.stringify(tree.toJSON());
}

test('resets terminal declined stage to review when a newer requestId arrives', async () => {
  const firstRequest = { requestId: 'a'.repeat(64), amountUsd: 25, senderName: 'Bob' };
  const secondRequest = { requestId: 'b'.repeat(64), amountUsd: 2, senderName: 'Bob' };

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(React.createElement(InvoiceRequestCard, { payload: firstRequest }));
  });
  expect(renderedText(tree)).toContain('25.00 USDm');

  const declineButton = tree.root.find(
    (node) => (node.type as unknown) === 'ActionButton' && node.props.label === 'Decline',
  );
  await act(async () => {
    await declineButton.props.onPress();
  });
  expect(mockDecline).toHaveBeenCalledTimes(1);
  expect(renderedText(tree)).toContain('Request declined');

  // While the terminal screen is still open, a newer relayed request replaces payload.
  await act(async () => {
    tree.update(React.createElement(InvoiceRequestCard, { payload: secondRequest }));
  });
  expect(renderedText(tree)).not.toContain('Request declined');
  expect(renderedText(tree)).toContain('2.00 USDm');
  expect(
    tree.root.find(
      (node) => (node.type as unknown) === 'ActionButton' && node.props.label === 'Create invoice',
    ),
  ).toBeDefined();

  await act(async () => {
    tree.unmount();
  });
});

test('transitions from Invoice sent to Money received and journals when payment settles', async () => {
  mockRecordSettledPayment.mockClear();
  const req = { requestId: 'c'.repeat(64), amountUsd: 3, senderName: 'Bob' };

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(React.createElement(InvoiceRequestCard, { payload: req }));
  });
  const acceptButton = tree.root.find(
    (node) => (node.type as unknown) === 'ActionButton' && node.props.label === 'Create invoice',
  );
  await act(async () => {
    await acceptButton.props.onPress();
  });
  expect(renderedText(tree)).toContain('Money received');
  expect(renderedText(tree)).toContain('Received 3.00 USDm from Bob.');
  expect(mockRecordSettledPayment).toHaveBeenCalledWith(
    expect.objectContaining({
      direction: 'received',
      amountUsdm: 3,
      counterparty: 'Bob',
      channel: 'remote',
    }),
  );

  await act(async () => {
    tree.unmount();
  });
});

test('still journals the receive when the card is closed before it settles', async () => {
  mockRecordSettledPayment.mockClear();
  mockWatchPayment.mockImplementationOnce(() => new Promise<never>(() => {}));
  const req = { requestId: 'd'.repeat(64), amountUsd: 4, senderName: 'Bob' };

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(React.createElement(InvoiceRequestCard, { payload: req }));
  });
  const button = (label: string) =>
    tree.root.find(
      (node) => (node.type as unknown) === 'ActionButton' && node.props.label === label,
    );
  await act(async () => {
    await button('Create invoice').props.onPress();
  });
  await act(async () => {
    tree.unmount();
  });

  expect(mockRecordSettledPayment).toHaveBeenCalledWith(
    expect.objectContaining({ direction: 'received', amountUsdm: 4 }),
  );
});

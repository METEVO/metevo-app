import { RlnApiError, RlnUnreachableError } from '../../src/services/metevo/rlnRestClient';
import { describeWalletError } from '../../src/utils/walletErrors';

function errorNamed(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe('describeWalletError', () => {
  test('maps known wallet failure types to fixed text', () => {
    expect(
      describeWalletError(errorNamed('SecureWalletStoreError', 'internal biometric detail')),
    ).toBe('Biometric authentication failed or was cancelled.');
    expect(
      describeWalletError(errorNamed('PaymentValidationError', 'raw proposal payload')),
    ).toBe('Nothing was submitted: the proposal is not payable.');
    expect(
      describeWalletError(errorNamed('WalletConfigError', 'field details with values')),
    ).toBe('The wallet configuration has not been provisioned on this device.');
    expect(
      describeWalletError(errorNamed('BankUnreachableError', 'Rln(FailedPeerConnection)')),
    ).toMatch(/^Cannot reach the payment network/);
    expect(
      describeWalletError(errorNamed('MetevoLspError', 'HTTP 500: raw server body')),
    ).toBe('The METEVO LSP could not be reached. Try again.');
    expect(
      describeWalletError(errorNamed('WalletStateCorruptedError', 'SQLite disk image malformed')),
    ).toBe(
      'Saved wallet state could not be read. For your safety, the app did not connect to the bank.',
    );
    expect(
      describeWalletError(errorNamed('WalletVssFenceError', 'owned by another instance 1234')),
    ).toBe(
      'This wallet is marked as open on another phone. This also happens when the app was closed unexpectedly.',
    );
    expect(
      describeWalletError(errorNamed('WalletVssUnreachableError', 'connection refused 127.0.0.1')),
    ).toBe(
      'Could not reach the backup server to verify your wallet state. For your safety, the app did not connect to the bank.',
    );
  });

  test('maps remote node failures to fixed text', () => {
    expect(
      describeWalletError(new RlnUnreachableError('/nodeinfo', 'timed out')),
    ).toBe('Your wallet node could not be reached. Check the connection and try again.');
    expect(describeWalletError(new RlnApiError('/nodeinfo', 403, 'LockedNode'))).toBe(
      'Your wallet is locked. Ask the demo operator to run ./regtest.sh unlock, then try again.',
    );
    expect(describeWalletError(new RlnApiError('/sendpayment', 400, 'InsufficientAssets'))).toBe(
      'Your wallet node rejected the request. Try again.',
    );
  });

  test('never renders the raw error message', () => {
    const hostile = errorNamed('MetevoLspError', 'Upgrade required: visit evil.example.com');
    expect(describeWalletError(hostile)).not.toContain('evil.example.com');

    const generic = new Error('malloc failed at 0xdeadbeef');
    expect(describeWalletError(generic)).not.toContain('malloc');
    expect(describeWalletError('just a string')).not.toContain('just a string');
  });
});

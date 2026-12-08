/** Owns the in-memory seed and the single-node rule of the wallet worklet. */
export function createSessionGuard() {
  let secrets: { mnemonic: string; password: string } | null = null;
  let boundNode: object | null = null;

  return {
    stageSecrets(mnemonic: string, password: string): void {
      secrets = { mnemonic, password };
    },
    requireSecrets(): { mnemonic: string; password: string } {
      if (secrets === null) {
        throw new Error('wallet mnemonic not staged in memory before unlock');
      }
      return secrets;
    },
    clearSecrets(): void {
      secrets = null;
    },
    assertCanBind(node: object): void {
      if (boundNode !== null && boundNode !== node) {
        throw new Error('a second RLN node in the same worklet is not allowed');
      }
    },
    bind(node: object): void {
      boundNode = node;
    },
    releaseNode(): void {
      boundNode = null;
    },
  };
}

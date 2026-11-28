// What every build that is not for localnet gets in place of lib/wallet/test-wallet.ts (see next.config.ts):
// no keypair, no signing, nothing.
export const createTestWallet = (): null => null;

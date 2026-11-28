// "bop-test-wallet" is not a package. next.config.ts points it at lib/wallet/test-wallet.ts in a localnet build
// and at lib/wallet/test-wallet.off.ts in every other build, so the dev wallet's code cannot reach a real deployment.
declare module "bop-test-wallet" {
  import type { Wallet } from "@wallet-standard/base";
  export function createTestWallet(): Wallet | null;
}

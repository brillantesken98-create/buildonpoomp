#!/usr/bin/env node
// `bop-crank`: the public crank loop. A STUB ON PURPOSE (WP16): the bin is
// registered in package.json so the name and the file are settled; WP22 fills
// it in with a loop over the SDK's `planCranks`.
//
// What it will be: no database, no rewards key, a keypair from `--keypair`
// only (it never reads the Solana CLI config), and a `--help` that names the
// cluster it is pointed at and says who it is not.
//
// Until then it sends nothing and exits with a non-zero code, so nobody can
// mistake it for a running crank.
export const NOTICE = "Not affiliated with pump.fun";

export function main(argv: readonly string[] = process.argv.slice(2), write: (line: string) => void = (l) => process.stdout.write(l + "\n")): number {
  write("bop-crank is not built yet in this version of the keeper. It sends nothing.");
  write("Every crank it will send is open to any wallet today through @bop/sdk.");
  write(NOTICE);
  return argv.includes("--help") || argv.includes("-h") ? 0 : 1;
}

// run only when started as a program, never when a test imports it
if (process.argv[1] && /crank-main\.(js|ts)$/.test(process.argv[1])) process.exitCode = main();

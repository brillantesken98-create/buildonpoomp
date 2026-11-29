// F1: the crank planner. EMPTY ON PURPOSE.
//
// WP08 creates this file and exports it from `index.ts` so the module path is
// settled before three packages need it; WP13 fills it in with `CrankKind`,
// `CrankAction`, `planCranks`, `buildCrankTransaction`, `simulateCrank`,
// `EpochFileSource`, `httpEpochFiles` and `claimsFromEpochFile`.
//
// The epoch-file shape those read is already settled, in `epoch-file.ts`.
export {};

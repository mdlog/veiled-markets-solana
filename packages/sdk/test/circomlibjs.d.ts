// Test-only typing for circomlibjs (the independent Poseidon reference the tests compare against).
declare module 'circomlibjs' {
  interface PoseidonFn {
    (inputs: bigint[]): Uint8Array;
    F: { toObject(x: Uint8Array): bigint };
  }
  export function buildPoseidon(): Promise<PoseidonFn>;
}

// Copied from web/src/lib/poseidon-lite.ts.
// poseidon-lite's root index pulls the round constants of all 16 arities (about 600 KB) into any bundle that imports
// it. The SDK only uses arities 1, 2 and 5; app/vite.config.ts points `poseidon-lite` here so the rest is never shipped.
export { poseidon1 } from 'poseidon-lite/poseidon1'
export { poseidon2 } from 'poseidon-lite/poseidon2'
export { poseidon5 } from 'poseidon-lite/poseidon5'

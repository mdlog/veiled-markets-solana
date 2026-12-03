import base from './playwright.config'

// The opt-in devnet specs (devnet.spec.ts, venue-devnet.spec.ts) run against an already served build (their *_URL
// variables), so this config starts no preview server and leaves port 4174 to the mock suite. Their own output folder
// keeps a devnet run from clearing the artifacts of a mock run going on at the same time.
export default { ...base, webServer: undefined, outputDir: 'test-results-devnet' }

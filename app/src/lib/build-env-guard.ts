// Vite copies every VITE_* variable into the JavaScript it builds, which anyone can read in the browser. This lists
// the ones that look like credentials, so `vite build` can refuse to ship them (vite.config.ts).

/** Names that suggest a credential. A public key named as such (…PUBKEY, …PUBLIC_KEY) is not one. */
const SECRET_NAME = /KEY|SECRET|JWT|TOKEN|PRIVATE|PASSWORD|PASSWD|CREDENTIAL|AUTH|SEED|MNEMONIC/i
const PUBLIC_NAME = /(PUBKEY|PUBLIC_KEY)$/i

/** The VITE_* variables in `env` that are set (not blank) and named like a credential, sorted. */
export function secretLikeViteEnv(env: Record<string, string | undefined>): string[] {
  return Object.entries(env)
    .filter(([name, value]) => name.startsWith('VITE_') && (value ?? '').trim() !== '')
    .map(([name]) => name)
    .filter((name) => SECRET_NAME.test(name.slice('VITE_'.length)) && !PUBLIC_NAME.test(name))
    .sort()
}

/** The build's error message for those variables; it names them and never shows a value. */
export function secretEnvError(names: string[]): string {
  return (
    `Refusing to build: ${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} set, and Vite would copy ` +
    `${names.length === 1 ? 'it' : 'them'} into the public JavaScript bundle. Unset ${names.length === 1 ? 'it' : 'them'} ` +
    `(in the shell or the app's .env files); a server-side secret belongs to a service, not to the app.`
  )
}

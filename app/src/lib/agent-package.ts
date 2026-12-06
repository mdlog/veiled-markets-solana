// The npm package the site's agent instructions run, pinned to one version so a copied `npx` line keeps running the
// code it was written for. It names packages/sdk/package.json's version; agent-package.test.ts holds every copy of the
// pin (this one, public/skill.md, the READMEs) to it.
export const AGENT_PACKAGE_NAME = '@veiled-markets/solana'
export const AGENT_PACKAGE_VERSION = '0.4.0'
export const AGENT_PACKAGE = `${AGENT_PACKAGE_NAME}@${AGENT_PACKAGE_VERSION}`
/** `npx -y -p <package@version> veiled-agent` */
export const AGENT_NPX = `npx -y -p ${AGENT_PACKAGE} veiled-agent`

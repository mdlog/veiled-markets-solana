// `@veiled/sdk/agent`: the evidence agent behind the `veiled-agent` command (Node only).
export {
  DEFAULT_API, DEFAULT_RPC, USAGE, configFromEnv, parseAgentArgs, recoveredRow, runAgent, type AgentArgs, type AgentConfig, type Sent,
} from './agent.js';
export { SPEND_ARTIFACTS, loadProverFiles, type ProverFiles } from './artifacts.js';

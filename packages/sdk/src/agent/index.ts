// `@veiled/sdk/agent`: the evidence agent behind the `veiled-agent` command (Node only).
export {
  DEFAULT_API, DEFAULT_RPC, USAGE, configFromEnv, contentPostBody, evidenceInput, parseAgentArgs, prepareSend, recoveredRow, repostBody, runAgent,
  type AgentArgs, type AgentConfig, type AttachedFile, type ContentPostBody, type EvidenceInput, type KeptFile, type Sent,
} from './agent.js';
export { SPEND_ARTIFACTS, loadProverFiles, type ProverFiles } from './artifacts.js';

// ============================================================================
// Governance Components — Barrel Export
// ============================================================================
// NearGovernance is the page on this deployment. The rest belongs to the proposal workspace the page keeps behind
// FEATURES.proposals = false (NEAR-PORT §4.3): it is the NEAR app's Aleo governance UI, restored so the flagged
// branch compiles, and it renders only if the flag is ever turned on.

export { NearGovernance } from './NearGovernance';
export { GovernanceHeader } from './GovernanceHeader';
export { ProposalCard } from './ProposalCard';
export { ProposalList } from './ProposalList';
export { CreateProposalModal, type ProposalFormData } from './CreateProposalModal';
export { VotePanel } from './VotePanel';
export { GovernanceStats } from './GovernanceStats';
export { RewardClaimPanel } from './RewardClaimPanel';
export { ResolverPanel } from './ResolverPanel';
export { EscalationPanel } from './EscalationPanel';
export { ActorDetailDrawer } from './ActorDetailDrawer';

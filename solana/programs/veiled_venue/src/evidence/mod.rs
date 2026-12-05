//! Evidence pots (docs/solana/EVIDENCE-DESIGN.md): dated, sourced facts about a venue market, staked privately,
//! judged in commit order by an AI judge that writes its forecast before and after each one, and paid at resolution
//! by how far each moved the forecast toward the real outcome (a quadratic score, gains from the funder's subsidy).
//!
//! - `math`: the score, the deltas, the payout and the item id as pure integer functions (the SDK twin is
//!   `packages/sdk/src/venue/evidence.ts`, with the same vectors).
//! - `state`: `EvidencePot` and `EvidenceItem`.
//! - `instructions`: `open_evidence_pot`, `refresh_forecast`, `judge_evidence`, `close_evidence_pot`,
//!   `sweep_evidence_pot`.
//! - `execute`: the private actions EVIDENCE_COMMIT (16) and EVIDENCE_CLAIM (17), run by `execute`.
//!
//! The venue's solvency rule with pots: `vault = Σ market books + parlay pool and fees + Σ pot.balance` (a pot's
//! balance is its subsidy, plus every stake, less every payout, the funder's refund and a sweep).
pub mod execute;
pub mod instructions;
pub mod math;
pub mod state;

pub use instructions::*;
pub use state::{EvidenceItem, EvidencePot, EVIDENCE_ITEM_LEGACY_LEN};

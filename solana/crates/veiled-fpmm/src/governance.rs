//! The one piece of market accounting the math module also owns: counting a bonded vote.

use crate::fpmm::MAX_OUTCOMES;

/// Winner of a bonded vote: the highest bond, ties to the lower outcome (NEAR `math.rs:136`, Leo
/// `finalize_votes`). Returns the 1-based outcome.
pub fn vote_winner(bonds: [u128; 4], n: u8) -> u8 {
    let n = if n > MAX_OUTCOMES { MAX_OUTCOMES } else { n };
    let mut best = 0usize;
    for k in 1..(n as usize) {
        if bonds[k] > bonds[best] {
            best = k;
        }
    }
    best as u8 + 1
}

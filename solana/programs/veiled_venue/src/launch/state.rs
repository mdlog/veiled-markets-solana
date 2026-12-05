//! The `Launch` account (design §2.1). Field order is the design's: the services and the app decode these bytes
//! against the same list, so a new field is only ever carved from `reserved`.
use anchor_lang::prelude::*;

use super::constants::*;
use crate::errors::VenueError;

/// One proposed market waiting for its pledges, PDA `["launch", market_id u64 LE]`.
#[account]
#[derive(InitSpace)]
pub struct Launch {
    /// The id the graduated Market gets (`derive_market_id(metadata_hash)`), at byte offset 8 where `Market.id` sits,
    /// so `veiled`'s `market_id_of` reads a launch note's asset unchanged.
    pub market_id: u64,
    pub bump: u8,
    /// LAUNCH_FUNDING, LAUNCH_GRADUATED or LAUNCH_CANCELLED.
    pub status: u8,
    /// Bound at propose; the Market inherits it.
    pub metadata_hash: [u8; 32],
    /// The Market's times, checked at propose with MKT_CREATE's bounds.
    pub close_ts: i64,
    pub resolution_deadline: i64,
    /// Pledges and graduation stop here.
    pub funding_deadline: i64,
    /// Gross micro-USDC needed to graduate.
    pub threshold: u64,
    /// Gross pledged per side now (index 0 Yes, 1 No); frozen at graduation.
    pub pledged: [u64; 2],
    /// Pledge actions so far (informational: withdrawals do not lower it).
    pub pledge_count: u32,
    /// Paid `propose_launch` (the relayer, through the API): no fee and no rights.
    pub proposer: Pubkey,
    pub created_at: i64,
    pub graduated_at: i64,
    /// Booked into the market's protocol fees at graduation.
    pub launch_fee: u64,
    /// Zero, for later fields.
    pub reserved: [u8; 32],
}

/// `8 + Launch::INIT_SPACE`, pinned: the services decode this length.
pub const LAUNCH_ACCOUNT_LEN: usize = 190;
const _: () = assert!(8 + <Launch as anchor_lang::Space>::INIT_SPACE == LAUNCH_ACCOUNT_LEN);

/// `pledged`'s index of a side (1 Yes, 2 No).
pub fn side_index(side: u8) -> Result<usize> {
    match side {
        LAUNCH_YES => Ok(0),
        LAUNCH_NO => Ok(1),
        _ => err!(VenueError::BadOutcome),
    }
}

impl Launch {
    /// Both sides' gross pledges.
    pub fn total(&self) -> Result<u64> {
        self.pledged[0].checked_add(self.pledged[1]).ok_or(error!(VenueError::Overflow))
    }

    pub fn is_funding(&self) -> bool {
        self.status == LAUNCH_FUNDING
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn size_and_the_market_id_offset() {
        let l = Launch {
            market_id: 0x0102_0304_0506_0708,
            bump: 254,
            status: LAUNCH_FUNDING,
            metadata_hash: [7; 32],
            close_ts: 1,
            resolution_deadline: 2,
            funding_deadline: 3,
            threshold: 4,
            pledged: [5, 6],
            pledge_count: 7,
            proposer: Pubkey::new_from_array([8; 32]),
            created_at: 9,
            graduated_at: 10,
            launch_fee: 11,
            reserved: [0; 32],
        };
        let mut data = vec![];
        l.try_serialize(&mut data).unwrap();
        assert_eq!(data.len(), LAUNCH_ACCOUNT_LEN);
        assert_eq!(u64::from_le_bytes(data[8..16].try_into().unwrap()), 0x0102_0304_0506_0708);
        assert_eq!(&data[8 + 8 + 2 + 32 + 24 + 8..][..16], &[5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
    }
}

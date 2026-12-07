//! Migration from v3 and v4 multisigs: one instruction for each asset class and lineage. Each
//! runs inside a source transaction, checks the lineage and the governance, and moves assets only
//! to the successor smart account with the matching index.

pub use common::*;
pub use create_from::*;
pub use programs::*;
pub use sol::*;
pub use stakes::*;
pub use token_authorities::*;
pub use tokens::*;
pub use v3::*;
pub use vote_accounts::*;

mod common;
mod create_from;
mod programs;
mod sol;
mod stakes;
mod token_authorities;
mod tokens;
mod v3;
mod vote_accounts;

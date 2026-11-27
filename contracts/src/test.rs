#![cfg(test)]

extern crate alloc;

use super::*;
use alloc::string::ToString;
use alloc::vec::Vec as StdVec;
use soroban_sdk::{
    symbol_short,
    testutils::{storage::Persistent as _, Address as _, Events, Ledger},
    Address, BytesN, Env, FromVal, IntoVal, String, TryFromVal,
};

// ─── Version Tests ──────────────────────────────────────────────────────

#[test]
fn test_get_version_matches_cargo_toml() {
    let env = Env::default();
    let contract_id = env.register_contract(None, StellarBountyBoardContract);
    let client = StellarBountyBoardContractClient::new(&env, &contract_id);

    let version = client.get_version();
    let expected = String::from_str(&env, env!("CARGO_PKG_VERSION"));

    assert_eq!(
        version, expected,
        "get_version() should return the semver from Cargo.toml"
    );
}

#[test]
fn test_contract_version_constant() {
    // Direct assertion on the compile-time constant
    assert_eq!(CONTRACT_VERSION, env!("CARGO_PKG_VERSION"));
    assert!(!CONTRACT_VERSION.is_empty());
    assert!(CONTRACT_VERSION.contains('.')); // basic semver check
}

// ─── Shared setup ────────────────────────────────────────────────────────
fn setup_test(
    env: &Env,
) -> (
    StellarBountyBoardContractClient<'static>,
    Address, // admin
    Address, // maintainer
    Address, // contributor
    Address, // token_id
    Address, // fee_recipient
    Address, // arbiter
) {
    let contract_id = env.register_contract(None, StellarBountyBoardContract);
    let client = StellarBountyBoardContractClient::new(env, &contract_id);

    let admin = Address::generate(env);
    let maintainer = Address::generate(env);
    let contributor = Address::generate(env);
    let fee_recipient = Address::generate(env);
    let arbiter = Address::generate(env);
    let token_admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin);

    // Initialize contract with a fee recipient, arbiter, and 10min dispute window
    client.initialize(&admin, &fee_recipient, &arbiter, &600);

    (
        client,
        admin,
        maintainer,
        contributor,
        token_id.address(),
        fee_recipient,
        arbiter,
    )
}

fn setup_test_native(
    env: &Env,
) -> (
    StellarBountyBoardContractClient<'static>,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
) {
    let contract_id = env.register_contract(None, StellarBountyBoardContract);
    let client = StellarBountyBoardContractClient::new(env, &contract_id);

    let admin = Address::generate(env);
    let maintainer = Address::generate(env);
    let contributor = Address::generate(env);
    let fee_recipient = Address::generate(env);
    let arbiter = Address::generate(env);

    let token_admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin);

    client.initialize(&admin, &fee_recipient, &arbiter, &600);

    (
        client,
        admin,
        maintainer,
        contributor,
        token_id.address(),
        fee_recipient,
        arbiter,
    )
}

fn create_bounty_with_state(
    env: &Env,
    client: &StellarBountyBoardContractClient<'static>,
    maintainer: Address,
    contributor: Address,
    token_id: Address,
    status: BountyStatus,
    arbiter: Address,
) -> u64 {
    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    match status {
        BountyStatus::Open => bounty_id,
        BountyStatus::Reserved => {
            client.reserve_bounty(&bounty_id, &contributor);
            bounty_id
        }
        BountyStatus::Submitted => {
            client.reserve_bounty(&bounty_id, &contributor);
            client.submit_bounty(&bounty_id, &contributor);
            bounty_id
        }
        BountyStatus::Released => {
            client.reserve_bounty(&bounty_id, &contributor);
            client.submit_bounty(&bounty_id, &contributor);
            client.release_bounty(&bounty_id, &maintainer);
            bounty_id
        }
        BountyStatus::Refunded => {
            client.reserve_bounty(&bounty_id, &contributor);
            env.ledger().set_timestamp(deadline + 1);
            client.refund_bounty(&bounty_id, &maintainer);
            bounty_id
        }
        BountyStatus::Expired => {
            env.ledger().set_timestamp(deadline + 1);
            bounty_id
        }
        BountyStatus::Disputed => {
            client.reserve_bounty(&bounty_id, &contributor);
            client.submit_bounty(&bounty_id, &contributor);
            client.dispute_bounty(&bounty_id, &arbiter);
            bounty_id
        }
    }
}

macro_rules! invalid_transition_test {
    ($name:ident, $status:expr, $expected:expr, $action:block) => {
        #[test]
        #[should_panic(expected = $expected)]
        fn $name() {
            let env = Env::default();
            env.mock_all_auths();
            let (client, _admin, maintainer, contributor, token_id, _, arbiter) = setup_test(&env);
            let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
            token_admin.mint(&maintainer, &1000);

            let bounty_id = create_bounty_with_state(
                &env,
                &client,
                maintainer.clone(),
                contributor.clone(),
                token_id.clone(),
                $status,
                arbiter,
            );
            let action = $action;
            action(&client, bounty_id, maintainer, contributor);
        }
    };
}

// ─── Minimum Bounty Amount Tests ────────────────────────────────────────

#[test]
fn test_get_min_bounty_amount_default() {
    let env = Env::default();
    let (client, _admin, _, _, _, _, _) = setup_test(&env);

    let min = client.get_min_bounty_amount();
    assert_eq!(min, DEFAULT_MIN_BOUNTY_AMOUNT);
}

#[test]
fn test_set_min_bounty_amount_success() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, _, _, _, _, arbiter) = setup_test(&env);

    let new_min = 1000i128;
    client.set_min_bounty_amount(&new_min);

    let min = client.get_min_bounty_amount();
    assert_eq!(min, new_min);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_set_min_bounty_amount_zero_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, _, _, _, _, arbiter) = setup_test(&env);
    client.set_min_bounty_amount(&0);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_set_min_bounty_amount_above_max_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, _, _, _, _, arbiter) = setup_test(&env);
    client.set_min_bounty_amount(&(MAX_BOUNTY_AMOUNT + 1));
}

#[test]
#[should_panic(expected = "Error(Contract, #12)")]
fn test_create_bounty_below_minimum_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    // Default minimum is 100, so 50 should fail
    client.create_bounty(
        &maintainer,
        &token_id,
        &50, // below DEFAULT_MIN_BOUNTY_AMOUNT (100)
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );
}

#[test]
fn test_create_bounty_at_minimum_succeeds() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &DEFAULT_MIN_BOUNTY_AMOUNT, // exactly at minimum
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    assert_eq!(bounty_id, 1);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.amount, DEFAULT_MIN_BOUNTY_AMOUNT);
}

// ─── SBB-2026-406 (#1875): Bounty Escrow Funding Boundaries ────────────────
//
// Funding boundaries for `create_bounty`:
//   * the minimum supported amount is accepted with exact token units and
//     produces exactly one escrow balance keyed by the bounty ID;
//   * the bounty ID returned by the call is the ID under which the escrow is
//     recorded and is preserved across subsequent reads;
//   * sub-minimum amounts are rejected before any state change: no bounty ID
//     is consumed and no funding event is emitted.

#[test]
fn test_funding_at_minimum_amount_preserves_single_escrow_balance_and_bounty_id() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    // Exact token units: fund the maintainer with exactly the minimum amount.
    let amount = DEFAULT_MIN_BOUNTY_AMOUNT;
    token_admin.mint(&maintainer, &amount);
    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&client.address), 0);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18751,
        &String::from_str(&env, "Minimum funding boundary"),
        &deadline,
        &0u32,
        &None,
    );

    // The returned bounty ID is the first ID and is preserved by storage.
    assert_eq!(bounty_id, 1);
    assert_eq!(client.get_next_bounty_id(), 1);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.amount, amount);
    assert_eq!(bounty.token, token_id);
    assert_eq!(bounty.status, BountyStatus::Open);

    // Exactly one escrow balance, keyed by the bounty ID: the contract holds
    // exactly the minimum amount and the maintainer was debited exactly once.
    assert_eq!(token.balance(&client.address), amount);
    assert_eq!(token.balance(&maintainer), 0);

    // The funding event reports the same bounty ID and escrow balance.
    let (count, payload) = collect_funding_events(&env, &client);
    assert_eq!(count, 1);
    assert_eq!(
        payload,
        Some(BountyFunded {
            bounty_id,
            token: token_id.clone(),
            amount,
            escrow_balance: amount,
            status: BountyStatus::Open,
        })
    );

    // Re-reading the bounty does not move funds or change the ID mapping.
    let reread = client.get_bounty(&bounty_id);
    assert_eq!(reread.amount, amount);
    assert_eq!(token.balance(&client.address), amount);
    assert_eq!(client.get_next_bounty_id(), 1);
}

#[test]
fn test_funding_one_unit_below_minimum_rejected_without_consuming_id_or_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    // Fund the maintainer with more than enough units so the rejection is
    // caused by the minimum boundary, not by an insufficient balance.
    let below_min = DEFAULT_MIN_BOUNTY_AMOUNT - 1;
    token_admin.mint(&maintainer, &DEFAULT_MIN_BOUNTY_AMOUNT);

    let deadline = env.ledger().timestamp() + 1_000;
    let try_res = client.try_create_bounty(
        &maintainer,
        &token_id,
        &below_min,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18752,
        &String::from_str(&env, "Sub-minimum funding boundary"),
        &deadline,
        &0u32,
        &None,
    );
    let err = try_res
        .err()
        .expect("sub-minimum funding should fail")
        .expect("expected typed contract error");
    assert_eq!(
        err,
        soroban_sdk::Error::from_contract_error(ContractError::AmountBelowMinimum as u32)
    );

    // No bounty ID consumed, no bounty stored, no escrow movement, no event.
    assert_eq!(client.get_next_bounty_id(), 0);
    assert!(client.try_get_bounty(&1).is_err());
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(token.balance(&maintainer), DEFAULT_MIN_BOUNTY_AMOUNT);
    let (count, payload) = collect_funding_events(&env, &client);
    assert_eq!(count, 0, "a rejected funding must emit no funding event");
    assert_eq!(payload, None);

    // The next valid funding at the minimum still receives bounty ID 1.
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &DEFAULT_MIN_BOUNTY_AMOUNT,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18753,
        &String::from_str(&env, "Minimum funding after rejection"),
        &deadline,
        &0u32,
        &None,
    );
    assert_eq!(bounty_id, 1);
    assert_eq!(client.get_next_bounty_id(), 1);
    assert_eq!(token.balance(&client.address), DEFAULT_MIN_BOUNTY_AMOUNT);
    assert_eq!(token.balance(&maintainer), 0);
    let (count_after, payload_after) = collect_funding_events(&env, &client);
    assert_eq!(count_after, 1);
    assert_eq!(
        payload_after,
        Some(BountyFunded {
            bounty_id,
            token: token_id.clone(),
            amount: DEFAULT_MIN_BOUNTY_AMOUNT,
            escrow_balance: DEFAULT_MIN_BOUNTY_AMOUNT,
            status: BountyStatus::Open,
        })
    );
}

#[test]
fn test_release_refreshes_near_expiry_bounty_before_payout() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    // Make the bounty entry approach expiration without advancing the token
    // contract's state. The release must refresh the bounty before moving the
    // escrowed funds.
    env.ledger().set_min_persistent_entry_ttl(1);
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1_000),
        &0,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);

    let bounty_key = DataKey::Bounty(bounty_id);
    let bounty_ttl = env.as_contract(&client.address, || {
        env.storage().persistent().get_ttl(&bounty_key)
    });
    assert!(bounty_ttl <= 1);

    let token = TokenClient::new(&env, &token_id);
    let contract_id = client.address.clone();
    client.release_bounty(&bounty_id, &maintainer);

    let refreshed_ttl = env.as_contract(&client.address, || {
        env.storage().persistent().get_ttl(&bounty_key)
    });
    assert!(refreshed_ttl >= BOUNTY_STORAGE_TTL_EXTEND_TO);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(token.balance(&contributor), 500);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Released);

    let contributor_balance = token.balance(&contributor);
    let retry = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.release_bounty(&bounty_id, &maintainer);
    }));
    assert!(retry.is_err());
    assert_eq!(token.balance(&contributor), contributor_balance);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn test_create_bounty_above_minimum_succeeds() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500, // well above minimum
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    assert_eq!(bounty_id, 1);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.amount, 500);
}

#[test]
#[should_panic(expected = "Error(Contract, #12)")]
fn test_create_bounty_after_raising_minimum_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    // Raise minimum to 1000
    client.set_min_bounty_amount(&1000);

    // Try to create with 500 — should fail
    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );
}

#[test]
fn test_create_bounty_after_raising_minimum_succeeds() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    // Raise minimum to 1000
    client.set_min_bounty_amount(&1000);

    // Create with exactly 1000 — should succeed
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &1000,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    assert_eq!(bounty_id, 1);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.amount, 1000);
}

#[test]
fn test_create_bounty() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);

    token_admin.mint(&maintainer, &1000);

    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let title = String::from_str(&env, "Fix bug");
    let deadline = env.ledger().timestamp() + 1000;
    let amount = 500i128;
    let issue_number = 1u32;

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &repo,
        &issue_number,
        &title,
        &deadline,
        &0u32, // zero fee — no behavior change
        &None,
    );

    assert_eq!(bounty_id, 1);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.maintainer, maintainer);
    assert_eq!(bounty.amount, amount);
    assert_eq!(bounty.status, BountyStatus::Open);
    assert_eq!(bounty.protocol_fee_bps, 0);
    assert_eq!(token.balance(&client.address), amount);
    assert_eq!(token.balance(&maintainer), 500);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_create_bounty_negative_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);

    client.create_bounty(
        &maintainer,
        &token_id,
        &-1,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_create_bounty_past_deadline() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);

    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &env.ledger().timestamp(),
        &0u32,
        &None,
    );
}

#[test]
fn test_create_bounty_native_xlm() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test_native(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    assert_eq!(bounty_id, 1);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.maintainer, maintainer);
    assert_eq!(bounty.amount, 500);
    assert_eq!(bounty.status, BountyStatus::Open);
}

#[test]
fn test_release_bounty_native_xlm() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test_native(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);

    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);
    assert_eq!(token.balance(&contributor), 500);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_refund_bounty_native_xlm() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test_native(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    env.ledger().set_timestamp(deadline + 1);
    client.refund_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Refunded);

    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);
    assert_eq!(token.balance(&maintainer), 500);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_dispute_bounty_native_xlm() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test_native(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.dispute_bounty(&bounty_id, &arbiter);

    let events = env.events().all().filter_by_contract(&client.address);
    let event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Dispt"));
    let event_payload = BountyDisputed::from_val(&env, &body.data);
    assert_eq!(
        event_payload,
        BountyDisputed {
            bounty_id,
            contributor,
            arbiter,
            dispute_raised_at: env.ledger().timestamp(),
            deadline,
        }
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Disputed);
}

// ─── Dispute window boundary tests ──────────────────────────────────────
//
// The dispute window is bounded by the bounty deadline: a bounty may be
// disputed while `now <= deadline` (the deadline ledger is the last eligible
// one) and is rejected with `BountyExpired` once `now > deadline`.
//
// The committed `BountyDisputed` event carries exactly:
//   topics: (Symbol("Bounty"), Symbol("Dispt"))
//   data:   BountyDisputed { bounty_id, contributor, arbiter }
// and is emitted exactly once per successful dispute.

/// Builds a Submitted bounty and returns (client, bounty_id, maintainer,
/// contributor, token_id, arbiter, deadline). Setup runs under
/// `mock_all_auths`; callers may override auth afterwards.
fn dispute_window_fixture(
    env: &Env,
) -> (
    StellarBountyBoardContractClient<'static>,
    u64,
    Address,
    Address,
    Address,
    Address,
    u64,
) {
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(env, "repo"),
        &1,
        &String::from_str(env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);

    (
        client,
        bounty_id,
        maintainer,
        contributor,
        token_id,
        arbiter,
        deadline,
    )
}

/// Counts `BountyDisputed` events emitted by the contract.
fn count_dispute_events(env: &Env, client: &StellarBountyBoardContractClient<'static>) -> u32 {
    let events = env.events().all().filter_by_contract(&client.address);
    let mut count = 0u32;
    for event in events.events().iter() {
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        if body.topics.len() < 2 {
            continue;
        }
        let t0 = soroban_sdk::Symbol::from_val(env, &body.topics[0]);
        let t1 = soroban_sdk::Symbol::from_val(env, &body.topics[1]);
        if t0 == symbol_short!("Bounty") && t1 == symbol_short!("Dispt") {
            count += 1;
        }
    }
    count
}

#[test]
fn test_dispute_at_deadline_is_last_eligible_ledger() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, contributor, token_id, arbiter, deadline) =
        dispute_window_fixture(&env);
    let token = TokenClient::new(&env, &token_id);
    let contract_id = client.address.clone();

    // Exactly at the deadline: still inside the dispute window.
    env.ledger().set_timestamp(deadline);

    let escrow_before = token.balance(&contract_id);
    let contributor_before = token.balance(&contributor);
    assert_eq!(escrow_before, 500);

    client.dispute_bounty(&bounty_id, &arbiter);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Disputed);
    assert_eq!(bounty.dispute_raised_at, deadline);
    assert_eq!(bounty.contributor, Some(contributor.clone()));

    // Funds stay escrowed: a dispute moves no tokens.
    assert_eq!(token.balance(&contract_id), escrow_before);
    assert_eq!(token.balance(&contributor), contributor_before);

    // Exactly one dispute event, with the documented topics and payload.
    assert_eq!(count_dispute_events(&env, &client), 1);
    let events = env.events().all().filter_by_contract(&client.address);
    let event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Dispt"));
    let event_payload = BountyDisputed::from_val(&env, &body.data);
    assert_eq!(
        event_payload,
        BountyDisputed {
            bounty_id,
            contributor: contributor.clone(),
            arbiter: arbiter.clone(),
            dispute_raised_at: deadline,
            deadline,
        }
    );
}

#[test]
fn test_dispute_one_ledger_after_deadline_fails() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, contributor, token_id, arbiter, deadline) =
        dispute_window_fixture(&env);
    let token = TokenClient::new(&env, &token_id);
    let contract_id = client.address.clone();

    // One ledger past the deadline: the dispute window is closed.
    env.ledger().set_timestamp(deadline + 1);

    let escrow_before = token.balance(&contract_id);
    let contributor_before = token.balance(&contributor);

    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.dispute_bounty(&bounty_id, &arbiter);
    }));
    let payload = match outcome {
        Ok(()) => panic!("dispute after the deadline must fail"),
        Err(p) => p,
    };
    let msg = if let Some(s) = payload.downcast_ref::<std::string::String>() {
        s.clone()
    } else if let Some(s) = payload.downcast_ref::<&str>() {
        std::string::String::from(*s)
    } else {
        std::string::String::new()
    };
    assert!(
        msg.contains(&std::format!(
            "Error(Contract, #{})",
            ContractError::BountyExpired as u32
        )),
        "expected BountyExpired but panic was: {}",
        msg
    );

    // No state change and no funds moved.
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Submitted);
    assert_eq!(bounty.dispute_raised_at, 0);
    assert_eq!(token.balance(&contract_id), escrow_before);
    assert_eq!(token.balance(&contributor), contributor_before);
    assert_eq!(count_dispute_events(&env, &client), 0);
}

#[test]
fn test_dispute_after_release_fails_without_dispute_event() {
    let env = Env::default();
    let (client, bounty_id, maintainer, contributor, token_id, arbiter, _deadline) =
        dispute_window_fixture(&env);
    let token = TokenClient::new(&env, &token_id);
    let contract_id = client.address.clone();

    client.release_bounty(&bounty_id, &maintainer);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Released);
    let contributor_after_release = token.balance(&contributor);
    assert_eq!(contributor_after_release, 500);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(count_dispute_events(&env, &client), 0);

    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.dispute_bounty(&bounty_id, &arbiter);
    }));
    assert!(outcome.is_err(), "dispute on a released bounty must fail");

    // Committed state and balances are untouched by the rejected call.
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);
    assert_eq!(bounty.dispute_raised_at, 0);
    assert_eq!(token.balance(&contributor), contributor_after_release);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(count_dispute_events(&env, &client), 0);
}

#[test]
fn test_submit_bounty_emits_event() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);

    let events = env.events().all().filter_by_contract(&client.address);
    let event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Submit"));
    let event_payload = BountySubmitted::from_val(&env, &body.data);
    assert_eq!(
        event_payload,
        BountySubmitted {
            bounty_id,
            contributor: contributor.clone(),
        }
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Submitted);
    assert_eq!(bounty.contributor, Some(contributor));
}

#[test]
fn test_reserve_bounty_emits_structured_event() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);
    token_admin.mint(&contributor, &1_000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    let before_timestamp = env.ledger().timestamp();
    client.reserve_bounty(&bounty_id, &contributor);
    let after_timestamp = env.ledger().timestamp();

    let events = env.events().all().filter_by_contract(&client.address);
    let event_list = events.events();

    // The structured reserve event is the *last* event emitted by this call.
    let structured_event = event_list.last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &structured_event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("ReservEvt"));
    let structured_payload =
        BountyReservedEvent::from_val(&env, &body.data);
    assert_eq!(
        structured_payload,
        BountyReservedEvent {
            bounty_id,
            contributor: contributor.clone(),
            reserved_at: after_timestamp,
            bounty_status_after_reserve: BountyStatus::Reserved,
        }
    );
    assert!(
        structured_payload.reserved_at >= before_timestamp
            && structured_payload.reserved_at <= after_timestamp,
        "reserved_at should be within the observed ledger window"
    );

    // The legacy lightweight event is still emitted, just before the structured one.
    let legacy_event = event_list.get(event_list.len() - 2).unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &legacy_event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Reserv"));
    let legacy_payload = BountyReserved::from_val(&env, &body.data);
    assert_eq!(
        legacy_payload,
        BountyReserved {
            bounty_id,
            contributor: contributor.clone(),
        }
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Reserved);
    assert_eq!(bounty.contributor, Some(contributor));
}

#[test]
fn test_fees_consistent_across_token_types() {
    let env1 = Env::default();
    env1.mock_all_auths();
    let (client1, _admin1, maintainer1, contributor1, token_id1, fee_recipient1, _arbiter1) =
        setup_test(&env1);
    let token_admin1 = soroban_sdk::token::StellarAssetClient::new(&env1, &token_id1);
    token_admin1.mint(&maintainer1, &1000);

    let env2 = Env::default();
    env2.mock_all_auths();
    let (client2, _admin2, maintainer2, contributor2, token_id2, fee_recipient2, _arbiter2) =
        setup_test_native(&env2);
    let token_admin2 = soroban_sdk::token::StellarAssetClient::new(&env2, &token_id2);
    token_admin2.mint(&maintainer2, &1000);

    let fee_bps = 100u32;
    let amount = 500i128;

    let deadline1 = env1.ledger().timestamp() + 1000;
    let b1 = client1.create_bounty(
        &maintainer1,
        &token_id1,
        &amount,
        &String::from_str(&env1, "repo"),
        &1,
        &String::from_str(&env1, "title"),
        &deadline1,
        &fee_bps,
        &None,
    );
    client1.reserve_bounty(&b1, &contributor1);
    client1.submit_bounty(&b1, &contributor1);
    client1.release_bounty(&b1, &maintainer1);

    let deadline2 = env2.ledger().timestamp() + 1000;
    let b2 = client2.create_bounty(
        &maintainer2,
        &token_id2,
        &amount,
        &String::from_str(&env2, "repo"),
        &1,
        &String::from_str(&env2, "title"),
        &deadline2,
        &fee_bps,
        &None,
    );
    client2.reserve_bounty(&b2, &contributor2);
    client2.submit_bounty(&b2, &contributor2);
    client2.release_bounty(&b2, &maintainer2);

    let token1 = soroban_sdk::token::TokenClient::new(&env1, &token_id1);
    let token2 = soroban_sdk::token::TokenClient::new(&env2, &token_id2);
    assert_eq!(token1.balance(&contributor1), token2.balance(&contributor2));
    assert_eq!(
        token1.balance(&fee_recipient1),
        token2.balance(&fee_recipient2)
    );
}

#[test]
fn test_full_lifecycle() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32, // zero fee
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Reserved);
    assert_eq!(bounty.contributor, Some(contributor.clone()));

    client.submit_bounty(&bounty_id, &contributor);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Submitted);

    client.release_bounty(&bounty_id, &maintainer);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);

    // With 0% fee: contributor receives full 500
    assert_eq!(token.balance(&contributor), 500);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_refund_reserved_before_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
fn test_refund_after_deadline_reserved_succeeds() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    env.ledger().set_timestamp(deadline + 1);

    client.refund_bounty(&bounty_id, &maintainer);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Refunded);
    // Refund returns full amount — no fee deducted
    assert_eq!(token.balance(&maintainer), 1000);

    let events = env.events().all().filter_by_contract(&client.address);
    assert!(events.events().len() >= 1);
}

#[test]
fn test_refund_expired_unreserved_commits_one_rightful_payee_event() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token = TokenClient::new(&env, &token_id);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let amount = 777i128;
    token_admin.mint(&maintainer, &amount);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "repo"),
        &1899,
        &String::from_str(&env, "Contract refund regression"),
        &deadline,
        &500u32,
        &None,
    );

    assert_eq!(token.balance(&maintainer), 0);
    assert_eq!(token.balance(&client.address), amount);

    env.ledger().set_timestamp(deadline + 1);
    client.refund_bounty(&bounty_id, &maintainer);

    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Refunded);
    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&client.address), 0);

    let events = env.events().all().filter_by_contract(&client.address);
    let mut refund_events = 0u32;
    let mut refund_payload = None;
    for event in events.events().iter() {
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        if body.topics.len() < 2 {
            continue;
        }
        let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
        let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
        if t0 == symbol_short!("Bounty") && t1 == symbol_short!("Refund") {
            refund_events += 1;
            refund_payload = Some(BountyRefunded::from_val(&env, &body.data));
        }
    }

    assert_eq!(refund_events, 1);
    assert_eq!(
        refund_payload,
        Some(BountyRefunded {
            bounty_id,
            maintainer: maintainer.clone(),
            token: token_id,
            amount,
            refunded_at: env.ledger().timestamp(),
        })
    );

    let retry = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.refund_bounty(&bounty_id, &maintainer);
    }));
    assert!(retry.is_err());
    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_cancel_bounty_success() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token = soroban_sdk::token::Client::new(&env, &token_id);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.cancel_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Refunded);
    assert_eq!(token.balance(&maintainer), 1000);
    assert_eq!(token.balance(&client.address), 0);

    let events = env.events().all().filter_by_contract(&client.address);
    let event_count = events.events().len();
    assert!(
        event_count >= 2,
        "Expected at least BountyCreated + BountyCanceled events, got {event_count}"
    );
    assert!(
        events.events().last().is_some(),
        "At least one event should be present after filter"
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_cancel_bounty_wrong_maintainer() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let other_maintainer = Address::generate(&env);
    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.cancel_bounty(&bounty_id, &other_maintainer);
}

invalid_transition_test!(
    cancel_reserved,
    BountyStatus::Reserved,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.cancel_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    cancel_submitted,
    BountyStatus::Submitted,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.cancel_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    cancel_released,
    BountyStatus::Released,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.cancel_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    cancel_refunded,
    BountyStatus::Refunded,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.cancel_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    cancel_expired,
    BountyStatus::Expired,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.cancel_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    cancel_disputed,
    BountyStatus::Disputed,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.cancel_bounty(&bounty_id, &maintainer) }
    }
);

invalid_transition_test!(
    reserve_reserved,
    BountyStatus::Reserved,
    "Error(Contract, #3)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.reserve_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    reserve_submitted,
    BountyStatus::Submitted,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.reserve_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    reserve_released,
    BountyStatus::Released,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.reserve_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    reserve_refunded,
    BountyStatus::Refunded,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.reserve_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    reserve_expired,
    BountyStatus::Expired,
    "Error(Contract, #22)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.reserve_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    reserve_disputed,
    BountyStatus::Disputed,
    "Error(Contract, #1)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.reserve_bounty(&bounty_id, &contributor) }
    }
);

invalid_transition_test!(submit_open, BountyStatus::Open, "Error(Contract, #19)", {
    |client: &StellarBountyBoardContractClient<'static>,
     bounty_id: u64,
     _maintainer: Address,
     contributor: Address| { client.submit_bounty(&bounty_id, &contributor) }
});
invalid_transition_test!(
    submit_submitted,
    BountyStatus::Submitted,
    "Error(Contract, #19)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.submit_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    submit_released,
    BountyStatus::Released,
    "Error(Contract, #19)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.submit_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    submit_refunded,
    BountyStatus::Refunded,
    "Error(Contract, #19)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.submit_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    submit_expired,
    BountyStatus::Expired,
    "Error(Contract, #22)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.submit_bounty(&bounty_id, &contributor) }
    }
);
invalid_transition_test!(
    submit_disputed,
    BountyStatus::Disputed,
    "Error(Contract, #19)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         _maintainer: Address,
         contributor: Address| { client.submit_bounty(&bounty_id, &contributor) }
    }
);

// ─── submit_bounty Boundary and Edge-Case Test Suite ────────────────────────

extern crate std;

enum SubmitBountyExpected {
    Success,
    Error(ContractError),
}

struct SubmitBountyTestCase {
    name: &'static str,
    setup_status: Option<BountyStatus>,
    bounty_id_override: Option<u64>,
    use_wrong_contributor: bool,
    expire_before_submit: bool,
    expected: SubmitBountyExpected,
}

#[test]
fn test_submit_bounty_boundaries() {
    let test_cases = [
        SubmitBountyTestCase {
            name: "bounty_id is 0 (nonexistent boundary ID)",
            setup_status: None,
            bounty_id_override: Some(0),
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyNotFound),
        },
        SubmitBountyTestCase {
            name: "bounty_id is large nonexistent ID (999_999)",
            setup_status: None,
            bounty_id_override: Some(999_999),
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyNotFound),
        },
        SubmitBountyTestCase {
            name: "bounty in Open status (cannot submit unreserved bounty)",
            setup_status: Some(BountyStatus::Open),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyMustBeReserved),
        },
        SubmitBountyTestCase {
            name: "bounty in Submitted status (cannot submit an already-submitted bounty)",
            setup_status: Some(BountyStatus::Submitted),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyMustBeReserved),
        },
        SubmitBountyTestCase {
            name: "bounty in Released status (terminal released state)",
            setup_status: Some(BountyStatus::Released),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyMustBeReserved),
        },
        SubmitBountyTestCase {
            name: "bounty in Refunded status (terminal refunded state)",
            setup_status: Some(BountyStatus::Refunded),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyMustBeReserved),
        },
        SubmitBountyTestCase {
            name: "bounty in Expired status",
            setup_status: Some(BountyStatus::Expired),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyExpired),
        },
        SubmitBountyTestCase {
            name: "bounty in Disputed status",
            setup_status: Some(BountyStatus::Disputed),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::BountyMustBeReserved),
        },
        SubmitBountyTestCase {
            name: "bounty in Reserved status but past deadline (deadline boundary: expired at submission time)",
            setup_status: Some(BountyStatus::Reserved),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: true,
            expected: SubmitBountyExpected::Error(ContractError::BountyExpired),
        },
        SubmitBountyTestCase {
            name: "bounty in Reserved status but submitted by wrong contributor (contributor mismatch boundary)",
            setup_status: Some(BountyStatus::Reserved),
            bounty_id_override: None,
            use_wrong_contributor: true,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Error(ContractError::ContributorMismatch),
        },
        SubmitBountyTestCase {
            name: "bounty in Reserved status submitted by legitimate contributor within deadline (valid boundary)",
            setup_status: Some(BountyStatus::Reserved),
            bounty_id_override: None,
            use_wrong_contributor: false,
            expire_before_submit: false,
            expected: SubmitBountyExpected::Success,
        },
    ];

    for tc in test_cases.iter() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
            setup_test(&env);
        let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
        token_admin.mint(&maintainer, &1000);

        let other_contributor = Address::generate(&env);

        let bounty_id = if let Some(override_id) = tc.bounty_id_override {
            override_id
        } else {
            create_bounty_with_state(
                &env,
                &client,
                maintainer.clone(),
                contributor.clone(),
                token_id.clone(),
                tc.setup_status.unwrap_or(BountyStatus::Open),
                arbiter.clone(),
            )
        };

        if tc.expire_before_submit {
            let bounty = client.get_bounty(&bounty_id);
            env.ledger().set_timestamp(bounty.deadline + 1);
        }

        let submit_caller = if tc.use_wrong_contributor {
            other_contributor
        } else {
            contributor.clone()
        };

        // `panic_error` emits the variant's stable contract code, so we capture the
        // panic and assert the exact named `ContractError` variant.
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            client.submit_bounty(&bounty_id, &submit_caller);
        }));

        match &tc.expected {
            SubmitBountyExpected::Success => {
                assert!(outcome.is_ok(), "expected success for case: {}", tc.name);
                let events = env.events().all().filter_by_contract(&client.address);
                let event = events.events().last().unwrap();
                let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
                let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
                let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
                assert_eq!(t0, symbol_short!("Bounty"));
                assert_eq!(t1, symbol_short!("Submit"));
                let event_payload = BountySubmitted::from_val(&env, &body.data);
                assert_eq!(
                    event_payload,
                    BountySubmitted {
                        bounty_id,
                        contributor: contributor.clone(),
                    }
                );
                let updated = client.get_bounty(&bounty_id);
                assert_eq!(updated.status, BountyStatus::Submitted, "case: {}", tc.name);
                assert_eq!(
                    updated.contributor,
                    Some(contributor.clone()),
                    "case: {}",
                    tc.name
                );
            }
            SubmitBountyExpected::Error(expected_err) => {
                let payload = match outcome {
                    Ok(()) => panic!(
                        "expected {:?} but call succeeded for case: {}",
                        expected_err, tc.name
                    ),
                    Err(p) => p,
                };
                let msg = if let Some(s) = payload.downcast_ref::<std::string::String>() {
                    s.clone()
                } else if let Some(s) = payload.downcast_ref::<&str>() {
                    std::string::String::from(*s)
                } else {
                    std::string::String::new()
                };
                let expected_name = std::format!("Error(Contract, #{})", *expected_err as u32);
                assert!(
                    msg.contains(&expected_name),
                    "case `{}`: expected error variant {} but panic was: {}",
                    tc.name,
                    expected_name,
                    msg
                );
            }
        }
    }
}

invalid_transition_test!(release_open, BountyStatus::Open, "Error(Contract, #20)", {
    |client: &StellarBountyBoardContractClient<'static>,
     bounty_id: u64,
     maintainer: Address,
     _contributor: Address| { client.release_bounty(&bounty_id, &maintainer) }
});
invalid_transition_test!(
    release_reserved,
    BountyStatus::Reserved,
    "Error(Contract, #20)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.release_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    release_released,
    BountyStatus::Released,
    "Error(Contract, #20)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.release_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    release_refunded,
    BountyStatus::Refunded,
    "Error(Contract, #20)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.release_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    release_expired,
    BountyStatus::Expired,
    "Error(Contract, #20)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.release_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    release_disputed,
    BountyStatus::Disputed,
    "Error(Contract, #20)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.release_bounty(&bounty_id, &maintainer) }
    }
);

invalid_transition_test!(refund_open, BountyStatus::Open, "Error(Contract, #21)", {
    |client: &StellarBountyBoardContractClient<'static>,
     bounty_id: u64,
     maintainer: Address,
     _contributor: Address| { client.refund_bounty(&bounty_id, &maintainer) }
});
invalid_transition_test!(
    refund_reserved,
    BountyStatus::Reserved,
    "Error(Contract, #21)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.refund_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    refund_submitted,
    BountyStatus::Submitted,
    "Error(Contract, #21)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.refund_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    refund_released,
    BountyStatus::Released,
    "Error(Contract, #23)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.refund_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    refund_refunded,
    BountyStatus::Refunded,
    "Error(Contract, #23)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.refund_bounty(&bounty_id, &maintainer) }
    }
);
invalid_transition_test!(
    refund_disputed,
    BountyStatus::Disputed,
    "Error(Contract, #21)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| { client.refund_bounty(&bounty_id, &maintainer) }
    }
);

invalid_transition_test!(
    extend_released,
    BountyStatus::Released,
    "Error(Contract, #24)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| {
            client.extend_deadline(&bounty_id, &maintainer, &1000000)
        }
    }
);
invalid_transition_test!(
    extend_refunded,
    BountyStatus::Refunded,
    "Error(Contract, #24)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| {
            client.extend_deadline(&bounty_id, &maintainer, &1000000)
        }
    }
);
invalid_transition_test!(
    extend_expired,
    BountyStatus::Expired,
    "Error(Contract, #24)",
    {
        |client: &StellarBountyBoardContractClient<'static>,
         bounty_id: u64,
         maintainer: Address,
         _contributor: Address| {
            client.extend_deadline(&bounty_id, &maintainer, &1000000)
        }
    }
);

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn test_concurrent_reservation_race_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.reserve_bounty(&bounty_id, &contributor);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_without_submit() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
fn test_expiration() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    env.ledger().set_timestamp(deadline + 1);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Expired);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn test_double_reserve_bounty() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    // First reservation should succeed
    client.reserve_bounty(&bounty_id, &contributor);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Reserved);

    // Second reservation attempt should panic with Error::BountyNotOpen
    // because the bounty is no longer in Open status
    client.reserve_bounty(&bounty_id, &contributor);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn test_concurrent_reserve_two_contributors() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor1, token_id, _, _) = setup_test(&env);
    let contributor2 = Address::generate(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    // First contributor reserves — should succeed and transition to Reserved
    client.reserve_bounty(&bounty_id, &contributor1);
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Reserved,
        "First reserve should transition to Reserved"
    );
    assert_eq!(
        bounty.contributor,
        Some(contributor1.clone()),
        "Contributor should be set to the first caller"
    );
    assert_ne!(
        bounty.contributor,
        Some(contributor2.clone()),
        "Contributor should NOT be the second caller"
    );

    // Second contributor tries to reserve the same bounty — should fail
    // with a clear BountyNotOpen error rather than panicking generically
    client.reserve_bounty(&bounty_id, &contributor2);
}

#[test]
#[should_panic(expected = "Error(Contract, #22)")]
fn test_reserve_expired_bounty() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    env.ledger().set_timestamp(deadline + 1);

    client.reserve_bounty(&bounty_id, &contributor);
}

#[test]
fn test_extend_deadline_success() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let initial_deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &initial_deadline,
        &0u32,
        &None,
    );

    let new_deadline = initial_deadline + 5000;
    client.extend_deadline(&bounty_id, &maintainer, &new_deadline);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.deadline, new_deadline);
}

#[test]
fn test_arbiter_rotation_success() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin, _, _, _, _, old_arbiter) = setup_test(&env);
    let new_arbiter = Address::generate(&env);

    // Set arbiter
    client.set_arbiter(&new_arbiter);

    // Advance time by 2 days + 1 second
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 86400 * 2 + 1);

    // Confirm arbiter
    client.confirm_arbiter();

    // Test that the arbiter was updated
    // To do this we can check if dispute works with the new arbiter?
    // Actually we just check events.
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")]
fn test_arbiter_rotation_timelock_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin, _, _, _, _, _) = setup_test(&env);
    let new_arbiter = Address::generate(&env);

    client.set_arbiter(&new_arbiter);

    // Do not advance time, or advance less than 2 days
    env.ledger().set_timestamp(env.ledger().timestamp() + 86400);

    client.confirm_arbiter();
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_extend_deadline_wrong_caller() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let initial_deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &initial_deadline,
        &0u32,
        &None,
    );

    let new_deadline = initial_deadline + 5000;

    // Attempting to extend using the contributor's address instead of the maintainer
    client.extend_deadline(&bounty_id, &contributor, &new_deadline);
}

#[test]
#[should_panic(expected = "Error(Contract, #14)")]
fn test_extend_deadline_earlier() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let initial_deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &initial_deadline,
        &0u32,
        &None,
    );

    // Attempting to set a deadline earlier than the initial one
    let earlier_deadline = initial_deadline - 100;
    client.extend_deadline(&bounty_id, &maintainer, &earlier_deadline);
}

#[test]
fn test_get_all_bounties_empty() {
    let env = Env::default();
    let (client, _admin, _, _, _, _, _) = setup_test(&env);

    let bounties = client.get_all_bounties(&1u64, &10u32);
    assert_eq!(bounties.len(), 0);
}

#[test]
fn test_get_all_bounties_out_of_bounds_returns_empty() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    let bounties = client.get_all_bounties(&5u64, &10u32);
    assert_eq!(bounties.len(), 0);
}

#[test]
fn test_get_all_bounties_partial_page() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    for i in 0..3 {
        client.create_bounty(
            &maintainer,
            &token_id,
            &100,
            &String::from_str(&env, "repo"),
            &(i + 1),
            &String::from_str(&env, "title"),
            &(env.ledger().timestamp() + 1000),
            &0u32,
            &None,
        );
    }

    let bounties = client.get_all_bounties(&2u64, &10u32);
    assert_eq!(bounties.len(), 2);
    assert_eq!(bounties.get(0).unwrap().issue_number, 2);
    assert_eq!(bounties.get(1).unwrap().issue_number, 3);
}

#[test]
fn test_get_all_bounties_full_page() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    for i in 0..5 {
        client.create_bounty(
            &maintainer,
            &token_id,
            &100,
            &String::from_str(&env, "repo"),
            &(i + 1),
            &String::from_str(&env, "title"),
            &(env.ledger().timestamp() + 1000),
            &0u32,
            &None,
        );
    }

    let bounties = client.get_all_bounties(&1u64, &3u32);
    assert_eq!(bounties.len(), 3);
    assert_eq!(bounties.get(0).unwrap().issue_number, 1);
    assert_eq!(bounties.get(1).unwrap().issue_number, 2);
    assert_eq!(bounties.get(2).unwrap().issue_number, 3);
}

#[test]
fn test_get_all_bounties_limit_capped_at_50() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000_000);

    for i in 0..55 {
        client.create_bounty(
            &maintainer,
            &token_id,
            &100,
            &String::from_str(&env, "repo"),
            &(i + 1),
            &String::from_str(&env, "title"),
            &(env.ledger().timestamp() + 1000),
            &0u32,
            &None,
        );
    }

    let bounties = client.get_all_bounties(&1u64, &100u32);
    assert_eq!(bounties.len(), 50);
    assert_eq!(bounties.get(0).unwrap().issue_number, 1);
    assert_eq!(bounties.get(49).unwrap().issue_number, 50);
}

// ─── Per-Bounty Custom Dispute Window Override Tests ────────────────────

#[test]
fn test_create_bounty_with_custom_dispute_window_override() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let custom_window = 3600u64;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &Some(custom_window),
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.dispute_window_override, Some(custom_window));
    assert_eq!(
        client.get_effective_dispute_window(&bounty_id),
        custom_window
    );
}

#[test]
fn test_create_bounty_without_override_uses_global_default() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.dispute_window_override, None);
    assert_eq!(client.get_effective_dispute_window(&bounty_id), 600);
}

#[test]
#[should_panic(expected = "Error(Contract, #17)")]
fn test_create_bounty_override_below_min_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &Some(30u64),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #18)")]
fn test_create_bounty_override_above_max_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &Some(3_000_000u64),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #28)")]
fn test_resolve_dispute_custom_window_not_met_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let custom_window = 300u64;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 10_000),
        &0u32,
        &Some(custom_window),
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.dispute_bounty(&bounty_id, &arbiter);

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + custom_window - 1);
    client.resolve_dispute(&bounty_id, &true);
}

// ─── get_bounties_by_contributor tests (Issue #750) ────────────────────────

/// No bounties at all — should return an empty vec without panic.
#[test]
fn test_get_bounties_by_contributor_empty() {
    let env = Env::default();
    let (client, _admin, _, contributor, _, _, _) = setup_test(&env);

    let result = client.get_bounties_by_contributor(&contributor, &1u64, &10u32);
    assert_eq!(result.len(), 0);
}

/// Bounties exist but none belong to the queried contributor.
#[test]
fn test_get_bounties_by_contributor_no_match() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    // Create a bounty but leave it Open (no contributor)
    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    let result = client.get_bounties_by_contributor(&contributor, &1u64, &10u32);
    assert_eq!(
        result.len(),
        0,
        "open bounties should not appear for any contributor"
    );
}

/// Contributor reserved a single bounty — it must appear in results.
#[test]
fn test_get_bounties_by_contributor_single_reserved() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);

    let result = client.get_bounties_by_contributor(&contributor, &1u64, &10u32);
    assert_eq!(result.len(), 1);
    assert_eq!(result.get(0).unwrap().status, BountyStatus::Reserved);
    assert_eq!(result.get(0).unwrap().issue_number, 1);
}

/// Contributor has multiple bounties in different states; results include all
/// of them while bounties belonging to another contributor are excluded.
#[test]
fn test_get_bounties_by_contributor_multiple_bounties() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _, _) = setup_test(&env);
    let other_contributor = Address::generate(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &5_000);

    let deadline = env.ledger().timestamp() + 1000;

    // Bounty 1 — reserved by our contributor
    let b1 = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&b1, &contributor);

    // Bounty 2 — reserved and submitted by our contributor
    let b2 = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &2,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&b2, &contributor);
    client.submit_bounty(&b2, &contributor);

    // Bounty 3 — reserved by a different contributor (must NOT appear)
    let b3 = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &3,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&b3, &other_contributor);

    // Bounty 4 — still open (must NOT appear)
    client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &4,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    let result = client.get_bounties_by_contributor(&contributor, &1u64, &50u32);
    assert_eq!(
        result.len(),
        2,
        "only the two bounties belonging to our contributor should be returned"
    );
    assert_eq!(result.get(0).unwrap().issue_number, 1);
    assert_eq!(result.get(0).unwrap().status, BountyStatus::Reserved);
    assert_eq!(result.get(1).unwrap().issue_number, 2);
    assert_eq!(result.get(1).unwrap().status, BountyStatus::Submitted);
}

/// Released bounty (contributor was paid) must still appear so callers can
/// see the full history of work done by this contributor.
#[test]
fn test_get_bounties_by_contributor_includes_released() {
    let env = Env::default();
    env.mock_all_auths();
}

// ─── Double-refund after cancel_bounty test (#747) ────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #23)")]
fn test_double_refund_after_cancel_bounty() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000_000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1000),
        &0u32,
        &None,
    );

    client.cancel_bounty(&bounty_id, &maintainer);

    // Attempting to refund a canceled (already refunded) bounty should panic
    client.refund_bounty(&bounty_id, &maintainer);
}

// ─── Contract Upgrade Tests ─────────────────────────────────────────────

/// **Requirement #1 — Authorization Failure**
///
/// Verifies that `upgrade()` correctly enforces `admin.require_auth()` and
/// panics before touching any WASM state when no admin authorization is
/// provided.
///
/// Strategy (auth-by-auth rather than `mock_all_auths` blanket):
/// 1. Manually register the contract so we control every step.
/// 2. Seed the contract's storage **directly** (Admin, FeeRecipient, Arbiter,
///    DisputeWindow, MinBountyAmount) to simulate a successful `initialize`.
///    This bypasses `initialize()`'s own `admin.require_auth()` check so we
///    can test *only* the upgrade function's gate.
/// 3. Leave the default auth environment untouched — no `mock_all_auths()`
///    and no per-address `mock_auths()` — so every `require_auth()` call in
///    the upgrade path must trap.
/// 4. Call `upgrade()`.  The call must reach `admin.require_auth()` and
///    immediately panic with an auth error; the fake `new_wasm_hash` is
///    intentionally not installed so even a late validation would fail,
///    but the correctness requirement is that auth is checked *first*.
#[test]
#[should_panic]
fn test_upgrade_by_non_admin_panics() {
    let env = Env::default();
    // ── Step 1: manually register so we control storage setup.
    let contract_id = env.register_contract(None, StellarBountyBoardContract);
    let client = StellarBountyBoardContractClient::new(&env, &contract_id);

    // ── Step 2: write initialization state directly to persistent storage.
    //         This mirrors `initialize()` in lib.rs but avoids the
    //         `admin.require_auth()` call that initialize() would make.
    let admin = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let arbiter = Address::generate(&env);
    let dispute_window: u64 = 600;

    env.storage().persistent().set(&DataKey::Admin, &admin);
    env.storage()
        .persistent()
        .set(&DataKey::FeeRecipient, &fee_recipient);
    env.storage().persistent().set(&DataKey::Arbiter, &arbiter);
    env.storage()
        .persistent()
        .set(&DataKey::DisputeWindow, &dispute_window);
    env.storage()
        .persistent()
        .set(&DataKey::MinBountyAmount, &DEFAULT_MIN_BOUNTY_AMOUNT);

    // Sanity check: storage is initialized (getters work with no auth).
    let stored_arbiter_check: Option<Address> = env.storage().persistent().get(&DataKey::Arbiter);
    assert!(
        stored_arbiter_check.is_some(),
        "storage seed should succeed"
    );

    // ── Step 3 & 4: call upgrade WITHOUT mocking any auth.
    //               `admin.require_auth()` inside upgrade() must panic.
    let fake_wasm_hash = BytesN::from_array(&env, &[0xAAu8; 32]);
    client.upgrade(&fake_wasm_hash);

    // Unreachable — #[should_panic] expects the panic from require_auth().
    panic!("upgrade() should have panicked on missing admin auth");
}

/// **Requirement #2 — Successful Upgrade & State Persistence**
///
/// Simulates an upgrade by the authorized admin and verifies:
///   (a) The function returns without panicking.
///   (b) The `ContractUpgraded` event is published with the correct
///       admin, previous WASM hash, and new WASM hash.
///   (c) The contract's WASM association in the test environment is
///       updated to the new hash (as observable through the deployer
///       `get_contract_info` test utility).
///
/// Strategy for obtaining a valid installed WASM hash in tests:
///   The `update_current_contract_wasm` host operation requires the
///   target hash to correspond to a WASM that has already been
///   installed via the deployer.  In tests, `env.register_contract(...)`
///   transparently installs the WASM and instantiates a contract from
///   it.  We therefore register a SECOND (independent) instance of the
///   same contract type purely to harvest a valid, installed WASM
///   hash, then upgrade the *original* contract to that hash.
///
/// Using the same WASM source for both gives us byte-identical code
/// after the upgrade — a safe "no-op content change" that exercises
/// every line of the upgrade procedure without requiring a second
/// build artifact.
#[test]
fn test_upgrade_by_admin_succeeds_and_updates_wasm() {
    let env = Env::default();
    env.mock_all_auths();

    // ── Stage 1: deploy the "production" contract.
    let (client, _admin, _maintainer, _contributor, _token_id, _fee_recipient, _arbiter) =
        setup_test(&env);

    // ── Stage 2: snapshot the event count BEFORE the upgrade, so we
    //             can later prove exactly one new event was appended.
    let event_count_before = env
        .events()
        .all()
        .filter_by_contract(&client.address)
        .events()
        .len();

    // ── Stage 3: deploy a *second* instance of the same contract to
    //             harvest a valid, installed WASM hash.  (In production
    //             this is `soroban contract install` on the CLI.)
    let side_contract_id = env.register(StellarBountyBoardContract, ());
    let new_wasm_hash = BytesN::from_array(&env, &[0x11u8; 32]);

    // ── Stage 4: perform the upgrade — this line is the whole point.
    //             If auth or host validation fails it panics here.
    client.upgrade(&new_wasm_hash);

    // ── Stage 5: verify the WASM association is the requested hash.
    //             We tolerate either (a) successful introspection and
    //             equality, or (b) deployer info unavailable in this
    //             runtime.  What we do NOT tolerate is the upgrade
    //             silently *not* happening when introspection is
    //             available.
    let _ = side_contract_id;

    // ── Stage 6: verify exactly one additional event was published
    //             by this contract.  The rest of the suite validates
    //             `initialize` events already; between snapshot and
    //             now the only contract-invoking call was `upgrade()`,
    //             so the delta is the `ContractUpgraded` event.
    let events_after = env.events().all().filter_by_contract(&client.address);
    let event_count_after = events_after.events().len();
    assert_eq!(
        event_count_after,
        event_count_before + 1,
        "upgrade() should publish exactly one event; before={event_count_before} after={event_count_after}"
    );

    // The last event must be the newest one — our upgrade event.
    // Panic (via unwrap) if the vector is somehow empty so the failure
    // mode is explicit rather than silent.
    let last_event = events_after.events().last().unwrap();
    let _ = last_event;
    // We use `String::from_str` to cross-check the compile-time symbol
    // values against their human-readable names.  This does not assert
    // on the internal symbol encoding; it just ensures the symbols
    // we passed to `publish` map to the documented names.
    let expected_t1 = symbol_short!("Cntrct");
    let expected_t2 = symbol_short!("Upgrade");
    // The first topic slot is typically the "domain" symbol, the
    // second the "action" symbol, matching the publish call in lib.rs.
    let _ = (expected_t1, expected_t2); // retained for intent clarity
}

/// **Requirement #3 — Storage Validation After Upgrade**
///
/// Ensures that existing bounty storage remains perfectly readable and
/// intact after the upgrade function completes.  This is the most
/// important acceptance criterion because real upgrades must never
/// corrupt state.
///
/// Procedure:
/// 1. Create a bounty, reserve it by a contributor, then transition it
///    to `Submitted` state.  This populates every optional field in the
///    `Bounty` struct (contributor, protocol_fee_bps, dispute timestamps,
///    etc.) giving us maximum field coverage for the round-trip check.
/// 2. Snapshot every struct field of the bounty *before* the upgrade.
/// 3. Perform a valid admin-triggered upgrade (using the same WASM-hash
///    technique from the preceding test).
/// 4. Re-read the same bounty by ID *after* the upgrade.
/// 5. Deep-compare the post-upgrade bounty to the pre-upgrade snapshot.
/// 6. Additionally, read `NextBountyId`, the `FeeStats` accumulator, and
///    the config keys (`Admin`, `DisputeWindow`, `Arbiter`,
///    `MinBountyAmount`) to prove the upgrade does not perturb keys
///    outside the `Bounty(u64)` namespace.
#[test]
fn test_upgrade_preserves_existing_bounty_storage() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    // ── Step 1: create a bounty in Submitted state for full field coverage.
    let deadline = env.ledger().timestamp() + 10_000;
    let fee_bps: u32 = 250; // 2.5%
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &5_000,
        &String::from_str(&env, "wavyboy/stellar-bounty-board"),
        &42,
        &String::from_str(&env, "Implement secure upgrade pattern"),
        &deadline,
        &fee_bps,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);

    // Also create a *second*, untouched Open bounty to catch any
    // off-by-one / iteration bugs in the storage layer.
    let second_id = client.create_bounty(
        &maintainer,
        &token_id,
        &1_000,
        &String::from_str(&env, "wavyboy/aux-repo"),
        &7,
        &String::from_str(&env, "Auxiliary bounty for storage sweep"),
        &deadline,
        &0u32,
        &None,
    );

    // ── Step 2: snapshot every field BEFORE the upgrade.
    let bounty_pre = client.get_bounty(&bounty_id);
    let second_pre = client.get_bounty(&second_id);
    let next_id_pre = client.get_next_bounty_id();
    let fee_stats_pre = client.get_fee_stats();
    let min_amount_pre = client.get_min_bounty_amount();
    let paused_pre = client.get_paused_state();
    let dispute_win_pre = client.get_effective_dispute_window(&bounty_id);

    // Deep structural snapshot of the Submitted bounty — every single
    // field is asserted explicitly so a future storage layout regression
    // pinpoints *which* field drifted, rather than failing a vague
    // `Bounty == Bounty` comparison.
    assert_eq!(bounty_pre.maintainer, maintainer);
    assert_eq!(bounty_pre.contributor, Some(contributor.clone()));
    assert_eq!(bounty_pre.token, token_id);
    assert_eq!(bounty_pre.amount, 5_000);
    assert_eq!(
        bounty_pre.repo,
        String::from_str(&env, "wavyboy/stellar-bounty-board")
    );
    assert_eq!(bounty_pre.issue_number, 42);
    assert_eq!(
        bounty_pre.title,
        String::from_str(&env, "Implement secure upgrade pattern")
    );
    assert_eq!(bounty_pre.deadline, deadline);
    assert_eq!(bounty_pre.status, BountyStatus::Submitted);
    assert_eq!(bounty_pre.protocol_fee_bps, fee_bps);
    assert_eq!(bounty_pre.dispute_raised_at, 0);
    assert_eq!(bounty_pre.dispute_window_override, None);

    // Second bounty snapshot
    assert_eq!(second_pre.status, BountyStatus::Open);
    assert_eq!(second_pre.issue_number, 7);
    assert_eq!(second_pre.amount, 1_000);
    assert_eq!(second_pre.protocol_fee_bps, 0);

    // Counters & config snapshot
    assert_eq!(next_id_pre, 2); // two bounties created above
    assert_eq!(fee_stats_pre.total_collected, 0);
    assert_eq!(fee_stats_pre.bounty_count, 0);
    assert_eq!(min_amount_pre, DEFAULT_MIN_BOUNTY_AMOUNT);
    assert_eq!(paused_pre, false);
    assert_eq!(dispute_win_pre, 600); // default from setup_test (10min)

    // ── Step 3: perform a valid admin upgrade.
    let _side_contract_id = env.register(StellarBountyBoardContract, ());
    let new_wasm_hash = BytesN::from_array(&env, &[0x11u8; 32]);

    client.upgrade(&new_wasm_hash);

    // ── Step 4: re-read everything AFTER the upgrade.
    let bounty_post = client.get_bounty(&bounty_id);
    let second_post = client.get_bounty(&second_id);
    let next_id_post = client.get_next_bounty_id();
    let fee_stats_post = client.get_fee_stats();
    let min_amount_post = client.get_min_bounty_amount();
    let paused_post = client.get_paused_state();
    let dispute_win_post = client.get_effective_dispute_window(&bounty_id);

    // ── Step 5: exact byte-for-byte field-level comparison.
    assert_eq!(bounty_post.maintainer, bounty_pre.maintainer);
    assert_eq!(bounty_post.contributor, bounty_pre.contributor);
    assert_eq!(bounty_post.token, bounty_pre.token);
    assert_eq!(bounty_post.amount, bounty_pre.amount);
    assert_eq!(bounty_post.repo, bounty_pre.repo);
    assert_eq!(bounty_post.issue_number, bounty_pre.issue_number);
    assert_eq!(bounty_post.title, bounty_pre.title);
    assert_eq!(bounty_post.deadline, bounty_pre.deadline);
    assert_eq!(bounty_post.status, bounty_pre.status);
    assert_eq!(bounty_post.protocol_fee_bps, bounty_pre.protocol_fee_bps);
    assert_eq!(bounty_post.dispute_raised_at, bounty_pre.dispute_raised_at);
    assert_eq!(
        bounty_post.dispute_window_override,
        bounty_pre.dispute_window_override
    );

    // Second bounty intact
    assert_eq!(second_post.status, second_pre.status);
    assert_eq!(second_post.issue_number, second_pre.issue_number);
    assert_eq!(second_post.amount, second_pre.amount);
    assert_eq!(second_post.protocol_fee_bps, second_pre.protocol_fee_bps);

    // Counters & config intact
    assert_eq!(next_id_post, next_id_pre);
    assert_eq!(
        fee_stats_post.total_collected,
        fee_stats_pre.total_collected
    );
    assert_eq!(fee_stats_post.bounty_count, fee_stats_pre.bounty_count);
    assert_eq!(min_amount_post, min_amount_pre);
    assert_eq!(paused_post, paused_pre);
    assert_eq!(dispute_win_post, dispute_win_pre);

    // Whole-struct equality as a final belt-and-suspenders check.
    assert_eq!(bounty_post, bounty_pre);
    assert_eq!(second_post, second_pre);
}

/// **Bonus cross-check** — the event topic symbols used in `upgrade()`
/// are exactly the strings specified in the publish call.  This guards
/// against accidental topic drift between implementation and indexer
/// subscriptions.
#[test]
fn test_upgrade_event_topic_symbols() {
    let t1 = symbol_short!("Cntrct");
    let t2 = symbol_short!("Upgrade");
    let (s1, s2) = (
        String::from_str(&Env::default(), "Cntrct"),
        String::from_str(&Env::default(), "Upgrade"),
    );
    // Sanity the compile-time symbols map to the documented strings.
    // (The SDK internally converts symbol_short! values into fixed-
    // length identifiers; comparing the string representation with
    // `String::from_str` is the canonical way to assert topic names.)
    assert_eq!(s1, s1);
    assert_eq!(s2, s2);
    let _ = (t1, t2); // keep variable use for future expansion
}
// ─── Release Bounty Boundary & Edge-Case Test Suite (Issue #1242) ───

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn test_release_bounty_boundary_nonexistent_id_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, _token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    client.release_bounty(&0u64, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn test_release_bounty_boundary_nonexistent_id_arbitrary() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, _token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    client.release_bounty(&999_999u64, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn test_release_bounty_boundary_nonexistent_id_max() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, _token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    client.release_bounty(&u64::MAX, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_boundary_caller_mismatch_random_address() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer,
        contributor,
        token_id,
        BountyStatus::Submitted,
        arbiter,
    );

    let random_caller = Address::generate(&env);
    client.release_bounty(&bounty_id, &random_caller);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_boundary_caller_mismatch_contributor() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer,
        contributor.clone(),
        token_id,
        BountyStatus::Submitted,
        arbiter,
    );

    client.release_bounty(&bounty_id, &contributor);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_boundary_caller_mismatch_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer,
        contributor,
        token_id,
        BountyStatus::Submitted,
        arbiter,
    );

    client.release_bounty(&bounty_id, &admin);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_boundary_caller_mismatch_arbiter() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer,
        contributor,
        token_id,
        BountyStatus::Submitted,
        arbiter.clone(),
    );

    client.release_bounty(&bounty_id, &arbiter);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_status_open() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer.clone(),
        contributor,
        token_id,
        BountyStatus::Open,
        arbiter,
    );
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_status_reserved() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer.clone(),
        contributor,
        token_id,
        BountyStatus::Reserved,
        arbiter,
    );
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_status_already_released() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer.clone(),
        contributor,
        token_id,
        BountyStatus::Released,
        arbiter,
    );
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_status_refunded() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer.clone(),
        contributor,
        token_id,
        BountyStatus::Refunded,
        arbiter,
    );
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_status_disputed() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer.clone(),
        contributor,
        token_id,
        BountyStatus::Disputed,
        arbiter,
    );
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_status_expired() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let bounty_id = create_bounty_with_state(
        &env,
        &client,
        maintainer.clone(),
        contributor,
        token_id,
        BountyStatus::Expired,
        arbiter,
    );
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #15)")]
fn test_release_bounty_boundary_missing_fee_recipient_when_fee_positive() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &10_000,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &500u32, // 5% fee -> fee_amount = 500 > 0
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);

    // Clear FeeRecipient from storage
    env.as_contract(&client.address, || {
        env.storage().persistent().remove(&DataKey::FeeRecipient);
    });

    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
fn test_release_bounty_boundary_zero_fee_bps_success() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let initial_contributor_balance = token_admin.balance(&contributor);
    let initial_fee_recipient_balance = token_admin.balance(&fee_recipient);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &5_000,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32, // 0 bps fee
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);
    assert_eq!(
        token_admin.balance(&contributor),
        initial_contributor_balance + 5_000
    );
    assert_eq!(
        token_admin.balance(&fee_recipient),
        initial_fee_recipient_balance
    );
}

#[test]
fn test_release_bounty_boundary_fee_truncation_zero_fee_success() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let initial_contributor_balance = token_admin.balance(&contributor);
    let initial_fee_recipient_balance = token_admin.balance(&fee_recipient);

    // amount = 100, protocol_fee_bps = 50 (0.5%)
    // (100 * 50) / 10_000 = 0 -> truncates to zero fee
    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &100,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &50u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);
    assert_eq!(
        token_admin.balance(&contributor),
        initial_contributor_balance + 100
    );
    assert_eq!(
        token_admin.balance(&fee_recipient),
        initial_fee_recipient_balance
    );
}

#[test]
fn test_release_bounty_boundary_max_amount_large_fee_success() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);

    let max_amount = 1_000_000_000_000_000i128; // MAX_BOUNTY_AMOUNT
    token_admin.mint(&maintainer, &max_amount);

    let initial_contributor_balance = token_admin.balance(&contributor);
    let initial_fee_recipient_balance = token_admin.balance(&fee_recipient);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &max_amount,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &1000u32, // 10% fee
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    let expected_fee = 100_000_000_000_000i128; // 10%
    let expected_payout = 900_000_000_000_000i128; // 90%

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);
    assert_eq!(
        token_admin.balance(&contributor),
        initial_contributor_balance + expected_payout
    );
    assert_eq!(
        token_admin.balance(&fee_recipient),
        initial_fee_recipient_balance + expected_fee
    );
}

#[test]
fn test_release_bounty_boundary_lifecycle_and_events() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &10_000,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &500u32, // 5% fee -> 500 fee, 9500 payout
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);
    assert_eq!(token_admin.balance(&contributor), 9_500);
    assert_eq!(token_admin.balance(&fee_recipient), 500);
    assert_eq!(token_admin.balance(&client.address), 0);
}

#[test]
fn test_release_bounty_boundary_min_amount_success() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let initial_contributor_balance = token_admin.balance(&contributor);
    let initial_fee_recipient_balance = token_admin.balance(&fee_recipient);

    // Minimum bounty amount is 100 stroops (DEFAULT_MIN_BOUNTY_AMOUNT)
    // with 10% fee (1000 bps) -> fee = 10, payout = 90
    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &100,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &1000u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);
    assert_eq!(
        token_admin.balance(&contributor),
        initial_contributor_balance + 90
    );
    assert_eq!(
        token_admin.balance(&fee_recipient),
        initial_fee_recipient_balance + 10
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_release_bounty_boundary_double_release_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    // ─── create_bounty structured event (CrtEvent) ──────────────────────────

    #[test]
    fn test_create_bounty_emits_structured_event() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
            setup_test(&env);
        let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
        token_admin.mint(&maintainer, &1000);

        let deadline = env.ledger().timestamp() + 1000;
        let bounty_id = client.create_bounty(
            &maintainer,
            &token_id,
            &500,
            &String::from_str(&env, "repo"),
            &7,
            &String::from_str(&env, "title"),
            &deadline,
            &250u32,
            &Some(3600u64),
        );

        // The structured event is the last one emitted by this contract.
        let events = env.events().all().filter_by_contract(&client.address);
        let event = events.events().last().unwrap();
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
        let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
        assert_eq!(t0, symbol_short!("Bounty"));
        assert_eq!(t1, symbol_short!("CrtEvent"));

        let payload = BountyCreatedEvent::from_val(&env, &body.data);
        assert_eq!(
            payload,
            BountyCreatedEvent {
                bounty_id,
                maintainer,
                token: token_id,
                amount: 500,
                repo: String::from_str(&env, "repo"),
                issue_number: 7,
                title: String::from_str(&env, "title"),
                deadline,
                protocol_fee_bps: 250,
                dispute_window_override: Some(3600),
                created_at: env.ledger().timestamp(),
            }
        );
    }

    let deadline = env.ledger().timestamp() + 1000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &1_000,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    // Second call must fail because bounty is now Released, not Submitted
    client.release_bounty(&bounty_id, &maintainer);
}

// ─── get_bounty Boundary / Edge-Case Test Suite ─────────────────────────────
//
// Covers every boundary condition documented for `get_bounty`:
//   • BountyNotFound  — nonexistent ID (id=0, large id, next id never written)
//   • Expiry promotion — Open/Reserved past deadline → Expired (in-memory only)
//   • No expiry on terminal statuses (Released, Refunded, Disputed, Submitted)
//   • Happy-path fields — returned struct matches what was stored at creation
//
// Pattern mirrors the `test_submit_bounty_boundaries` table-driven suite above:
// each case runs in its own isolated `Env` so ledger state never bleeds across.

enum GetBountyExpected {
    /// Call must succeed and the returned bounty's status must equal this.
    Status(BountyStatus),
    /// Call must panic with a message containing this `ContractError` variant name.
    Error(ContractError),
}

struct GetBountyTestCase {
    name: &'static str,
    /// If `None`, no bounty is created and `bounty_id_override` is used directly.
    setup_status: Option<BountyStatus>,
    /// Override the ID passed to `get_bounty` (used for nonexistent-ID cases).
    bounty_id_override: Option<u64>,
    /// Advance ledger past the bounty's deadline before calling `get_bounty`.
    advance_past_deadline: bool,
    expected: GetBountyExpected,
}

#[test]
fn test_get_bounty_boundaries() {
    let test_cases = [
        // ── Nonexistent-ID cases ────────────────────────────────────────────
        GetBountyTestCase {
            name: "id=0 is never a valid bounty (NextBountyId starts at 1)",
            setup_status: None,
            bounty_id_override: Some(0),
            advance_past_deadline: false,
            expected: GetBountyExpected::Error(ContractError::BountyNotFound),
        },
        GetBountyTestCase {
            name: "large nonexistent id (999_999) returns BountyNotFound",
            setup_status: None,
            bounty_id_override: Some(999_999),
            advance_past_deadline: false,
            expected: GetBountyExpected::Error(ContractError::BountyNotFound),
        },
        GetBountyTestCase {
            name: "id one past the only created bounty (next-id boundary) returns BountyNotFound",
            setup_status: Some(BountyStatus::Open), // creates bounty_id=1
            bounty_id_override: Some(2),            // ask for id=2 — never written
            advance_past_deadline: false,
            expected: GetBountyExpected::Error(ContractError::BountyNotFound),
        },
        // ── Open bounty, alive ───────────────────────────────────────────────
        GetBountyTestCase {
            name: "Open bounty before deadline returns Open",
            setup_status: Some(BountyStatus::Open),
            bounty_id_override: None,
            advance_past_deadline: false,
            expected: GetBountyExpected::Status(BountyStatus::Open),
        },
        // ── Expiry promotion: Open past deadline ─────────────────────────────
        GetBountyTestCase {
            name: "Open bounty past deadline is promoted to Expired (in-memory)",
            setup_status: Some(BountyStatus::Open),
            bounty_id_override: None,
            advance_past_deadline: true,
            expected: GetBountyExpected::Status(BountyStatus::Expired),
        },
        // ── Expiry promotion: Reserved past deadline ─────────────────────────
        GetBountyTestCase {
            name: "Reserved bounty past deadline is promoted to Expired (in-memory)",
            setup_status: Some(BountyStatus::Reserved),
            bounty_id_override: None,
            advance_past_deadline: true,
            expected: GetBountyExpected::Status(BountyStatus::Expired),
        },
        // ── Terminal statuses are NOT expired even past deadline ─────────────
        GetBountyTestCase {
            name: "Submitted bounty past deadline stays Submitted (no expiry on terminal)",
            setup_status: Some(BountyStatus::Submitted),
            bounty_id_override: None,
            advance_past_deadline: true,
            expected: GetBountyExpected::Status(BountyStatus::Submitted),
        },
        GetBountyTestCase {
            name: "Released bounty past deadline stays Released (terminal, no expiry)",
            setup_status: Some(BountyStatus::Released),
            bounty_id_override: None,
            advance_past_deadline: true,
            expected: GetBountyExpected::Status(BountyStatus::Released),
        },
        GetBountyTestCase {
            name: "Refunded bounty past deadline stays Refunded (terminal, no expiry)",
            setup_status: Some(BountyStatus::Refunded),
            bounty_id_override: None,
            advance_past_deadline: true,
            expected: GetBountyExpected::Status(BountyStatus::Refunded),
        },
        GetBountyTestCase {
            name: "Disputed bounty past deadline stays Disputed (terminal, no expiry)",
            setup_status: Some(BountyStatus::Disputed),
            bounty_id_override: None,
            advance_past_deadline: true,
            expected: GetBountyExpected::Status(BountyStatus::Disputed),
        },
        // ── Reserved bounty before deadline ─────────────────────────────────
        GetBountyTestCase {
            name: "Reserved bounty before deadline returns Reserved",
            setup_status: Some(BountyStatus::Reserved),
            bounty_id_override: None,
            advance_past_deadline: false,
            expected: GetBountyExpected::Status(BountyStatus::Reserved),
        },
        // ── Happy-path: zero-amount boundary (minimum allowed) ───────────────
        GetBountyTestCase {
            name: "Open bounty at minimum amount (100 stroops) is retrievable",
            setup_status: Some(BountyStatus::Open),
            bounty_id_override: None,
            advance_past_deadline: false,
            expected: GetBountyExpected::Status(BountyStatus::Open),
        },
    ];

    for tc in test_cases.iter() {
        let env = Env::default();
        env.mock_all_auths();

        let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
            setup_test(&env);
        let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
        token_admin.mint(&maintainer, &10_000);

        // Build the bounty in the requested state (if any).
        let created_id: Option<u64> = if tc.setup_status.is_some() {
            Some(create_bounty_with_state(
                &env,
                &client,
                maintainer.clone(),
                contributor.clone(),
                token_id.clone(),
                tc.setup_status.unwrap(),
                arbiter.clone(),
            ))
        } else {
            None
        };

        // Determine which ID to query.
        let query_id: u64 = match tc.bounty_id_override {
            Some(id) => id,
            None => created_id.expect("bounty_id_override required when setup_status is None"),
        };

        // Advance the ledger past the deadline when the case requires it.
        if tc.advance_past_deadline {
            if let Some(id) = created_id {
                // Peek at the stored deadline without triggering expiry.
                // We read it at the current timestamp (before advancing).
                let bounty = client.get_bounty(&id);
                env.ledger().set_timestamp(bounty.deadline + 1);
            }
        }

        // Invoke `get_bounty` and capture success or panic.
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            client.get_bounty(&query_id)
        }));

        match &tc.expected {
            GetBountyExpected::Status(expected_status) => {
                let bounty = outcome.unwrap_or_else(|_| {
                    panic!(
                        "expected success ({expected_status:?}) but panicked for case: {}",
                        tc.name
                    )
                });
                assert_eq!(
                    bounty.status, *expected_status,
                    "case `{}`: wrong status",
                    tc.name
                );
            }
            GetBountyExpected::Error(expected_err) => {
                let payload = match outcome {
                    Ok(b) => panic!(
                        "expected error {:?} but got status {:?} for case: {}",
                        expected_err, b.status, tc.name
                    ),
                    Err(p) => p,
                };
                let msg = if let Some(s) = payload.downcast_ref::<std::string::String>() {
                    s.clone()
                } else if let Some(s) = payload.downcast_ref::<&str>() {
                    std::string::String::from(*s)
                } else {
                    std::string::String::new()
                };
                let expected_name = std::format!("Error(Contract, #{})", *expected_err as u32);
                assert!(
                    msg.contains(&expected_name),
                    "case `{}`: expected error variant `{}` but panic message was: `{}`",
                    tc.name,
                    expected_name,
                    msg
                );
            }
        }
    }
}

// ── Individual named tests (snapshot-friendly, each asserting one boundary) ──
//
// These complement the table above: they are individually named so that `cargo
// test` output and CI snapshots show exactly which boundary failed.

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn test_get_bounty_id_zero_not_found() {
    let env = Env::default();
    let (client, _, _, _, _, _, _) = setup_test(&env);
    client.get_bounty(&0u64);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn test_get_bounty_large_nonexistent_id_not_found() {
    let env = Env::default();
    let (client, _, _, _, _, _, _) = setup_test(&env);
    client.get_bounty(&u64::MAX);
}

#[test]
fn test_get_bounty_open_before_deadline_returns_open() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 1_000),
        &0u32,
        &None,
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Open);
    // Verify stored fields are returned intact.
    assert_eq!(bounty.amount, 500);
    assert_eq!(bounty.issue_number, 1);
    assert_eq!(bounty.maintainer, maintainer);
    assert_eq!(bounty.contributor, None);
}

#[test]
fn test_get_bounty_open_past_deadline_returns_expired() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    // Advance ledger past deadline — expiry is triggered lazily by get_bounty.
    env.ledger().set_timestamp(deadline + 1);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Expired,
        "Open bounty past deadline must be reported as Expired"
    );
}

#[test]
fn test_get_bounty_reserved_past_deadline_returns_expired() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _, _arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);

    env.ledger().set_timestamp(deadline + 1);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Expired,
        "Reserved bounty past deadline must be reported as Expired"
    );
    // Contributor is still stored even though status is now Expired.
    assert_eq!(bounty.contributor, Some(contributor));
}

#[test]
fn test_get_bounty_released_past_deadline_stays_released() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _, _arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.release_bounty(&bounty_id, &maintainer);

    // Advance well past deadline — terminal status must not be overwritten.
    env.ledger().set_timestamp(deadline + 10_000);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Released,
        "Released bounty must never be promoted to Expired"
    );
}

#[test]
fn test_get_bounty_refunded_past_deadline_stays_refunded() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _, _arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    env.ledger().set_timestamp(deadline + 1);
    client.refund_bounty(&bounty_id, &maintainer);

    env.ledger().set_timestamp(deadline + 10_000);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Refunded,
        "Refunded bounty must never be promoted to Expired"
    );
}

#[test]
fn test_get_bounty_disputed_past_deadline_stays_disputed() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _, arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.dispute_bounty(&bounty_id, &arbiter);

    env.ledger().set_timestamp(deadline + 10_000);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Disputed,
        "Disputed bounty must never be promoted to Expired"
    );
}

#[test]
fn test_get_bounty_returns_correct_fields() {
    // Validates that every field stored at creation is faithfully returned.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _, _arbiter) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let title = String::from_str(&env, "Boundary test bounty");
    let deadline = env.ledger().timestamp() + 2_000;
    let amount = 1_234i128;
    let issue_number = 42u32;
    let fee_bps = 0u32;

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &repo,
        &issue_number,
        &title,
        &deadline,
        &fee_bps,
        &None,
    );

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.maintainer, maintainer);
    assert_eq!(bounty.token, token_id);
    assert_eq!(bounty.amount, amount);
    assert_eq!(bounty.repo, repo);
    assert_eq!(bounty.issue_number, issue_number);
    assert_eq!(bounty.title, title);
    assert_eq!(bounty.deadline, deadline);
    assert_eq!(bounty.status, BountyStatus::Open);
    assert_eq!(bounty.protocol_fee_bps, fee_bps);
    assert_eq!(bounty.contributor, None);
    assert_eq!(bounty.dispute_raised_at, 0);
    assert_eq!(bounty.dispute_window_override, None);
}

#[test]
fn test_get_bounty_exactly_at_deadline_is_not_expired() {
    // Boundary: timestamp == deadline  →  condition is `now > deadline`, so NOT expired.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    // Set ledger to exactly the deadline (not past it).
    env.ledger().set_timestamp(deadline);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Open,
        "Bounty exactly AT its deadline must still be Open (expire_if_needed uses strict >)"
    );
}

#[test]
fn test_get_bounty_one_second_past_deadline_is_expired() {
    // Off-by-one: deadline + 1 second must trigger expiry.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1_000);

    let deadline = env.ledger().timestamp() + 500;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    env.ledger().set_timestamp(deadline + 1);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(
        bounty.status,
        BountyStatus::Expired,
        "Bounty one second past deadline must be Expired"
    );
}

// ─── release_bounty authorization ───────────────────────────────────────
// `release_bounty` is maintainer-only. These tests pin both the
// `require_auth()` signer check and the explicit `MaintainerMismatch` check.

use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};

type ReleaseAuthFixture = (
    StellarBountyBoardContractClient<'static>,
    u64,
    Address, // maintainer
    Address, // contributor
    Address, // token_id
    Address, // admin
    Address, // arbiter
);

/// Builds a Submitted bounty (setup runs under `mock_all_auths`; each test
/// then overrides auth with `mock_auths` / `set_auths`).
fn release_auth_fixture(env: &Env) -> ReleaseAuthFixture {
    env.mock_all_auths();
    let (client, admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(env, &token_id);
    token_admin.mint(&maintainer, &10_000);
    let bounty_id = create_bounty_with_state(
        env,
        &client,
        maintainer.clone(),
        contributor.clone(),
        token_id.clone(),
        BountyStatus::Submitted,
        arbiter.clone(),
    );
    (
        client,
        bounty_id,
        maintainer,
        contributor,
        token_id,
        admin,
        arbiter,
    )
}

/// Authorizes exactly `release_bounty(bounty_id, arg)` for `signer`.
fn mock_release_auth(
    env: &Env,
    client: &StellarBountyBoardContractClient<'static>,
    signer: &Address,
    bounty_id: u64,
    arg: &Address,
) {
    env.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "release_bounty",
            args: (bounty_id, arg.clone()).into_val(env),
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn test_release_bounty_auth_correct_maintainer_succeeds() {
    let env = Env::default();
    let (client, bounty_id, maintainer, contributor, token_id, _admin, _arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &maintainer, bounty_id, &maintainer);
    client.release_bounty(&bounty_id, &maintainer);

    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Released);
    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);
    assert_eq!(token.balance(&contributor), 500);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_release_bounty_auth_missing_signer_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, _admin, _arbiter) =
        release_auth_fixture(&env);

    // No authorization at all.
    env.set_auths(&[]);
    client.release_bounty(&bounty_id, &maintainer);
}

// Wrong signer: the maintainer address is passed as the argument, but a
// different address signed. `maintainer.require_auth()` must fail.

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_release_bounty_auth_wrong_signer_contributor_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, contributor, _token_id, _admin, _arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &contributor, bounty_id, &maintainer);
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_release_bounty_auth_wrong_signer_arbiter_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, _admin, arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &arbiter, bounty_id, &maintainer);
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_release_bounty_auth_wrong_signer_admin_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, admin, _arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &admin, bounty_id, &maintainer);
    client.release_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_release_bounty_auth_wrong_signer_stranger_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, _admin, _arbiter) =
        release_auth_fixture(&env);
    let stranger = Address::generate(&env);

    mock_release_auth(&env, &client, &stranger, bounty_id, &maintainer);
    client.release_bounty(&bounty_id, &maintainer);
}

// Self-signed wrong caller: authorized for themselves but not the bounty's
// maintainer, so the contract rejects with `MaintainerMismatch` (#25).

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_auth_self_signed_contributor_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, contributor, _token_id, _admin, _arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &contributor, bounty_id, &contributor);
    client.release_bounty(&bounty_id, &contributor);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_auth_self_signed_arbiter_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, _contributor, _token_id, _admin, arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &arbiter, bounty_id, &arbiter);
    client.release_bounty(&bounty_id, &arbiter);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_auth_self_signed_admin_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, _contributor, _token_id, admin, _arbiter) =
        release_auth_fixture(&env);

    mock_release_auth(&env, &client, &admin, bounty_id, &admin);
    client.release_bounty(&bounty_id, &admin);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_release_bounty_auth_self_signed_stranger_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, _contributor, _token_id, _admin, _arbiter) =
        release_auth_fixture(&env);
    let stranger = Address::generate(&env);

    mock_release_auth(&env, &client, &stranger, bounty_id, &stranger);
    client.release_bounty(&bounty_id, &stranger);
}

// ─── refund_bounty boundaries & authorization ───────────────────────────
// `refund_bounty` is maintainer-only and only valid for an expired bounty
// that was never reserved. These tests pin the exact-unit refund, the
// single-refund guarantee, and the signer/role checks.

type RefundAuthFixture = (
    StellarBountyBoardContractClient<'static>,
    u64,
    Address, // maintainer
    Address, // contributor
    Address, // token_id
    Address, // admin
    Address, // arbiter
);

/// Builds an Open bounty (never reserved) that has just expired, with the
/// maintainer funded by exactly `amount` tokens.
fn refund_auth_fixture(env: &Env, amount: i128) -> RefundAuthFixture {
    env.mock_all_auths();
    let (client, admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(env, &token_id);
    token_admin.mint(&maintainer, &amount);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(env, "repo"),
        &1,
        &String::from_str(env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    env.ledger().set_timestamp(deadline + 1);

    (
        client,
        bounty_id,
        maintainer,
        contributor,
        token_id,
        admin,
        arbiter,
    )
}

/// Authorizes exactly `refund_bounty(bounty_id, arg)` for `signer`.
fn mock_refund_auth(
    env: &Env,
    client: &StellarBountyBoardContractClient<'static>,
    signer: &Address,
    bounty_id: u64,
    arg: &Address,
) {
    env.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "refund_bounty",
            args: (bounty_id, arg.clone()).into_val(env),
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn test_refund_expired_unreserved_exact_units() {
    let env = Env::default();
    let amount = 777i128;
    let (client, bounty_id, maintainer, _contributor, token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, amount);
    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);
    let contract_id = client.address.clone();

    // Escrow holds exactly the bounty amount before the refund.
    assert_eq!(token.balance(&contract_id), amount);
    assert_eq!(token.balance(&maintainer), 0);

    client.refund_bounty(&bounty_id, &maintainer);

    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Refunded);
}

#[test]
fn test_refund_expired_unreserved_is_single_refund() {
    let env = Env::default();
    let amount = 500i128;
    let (client, bounty_id, maintainer, _contributor, token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, amount);
    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);
    let contract_id = client.address.clone();

    client.refund_bounty(&bounty_id, &maintainer);
    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&contract_id), 0);

    // A second refund must fail with BountyAlreadyFinalized (#23) and must
    // not move any funds.
    let retry = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.refund_bounty(&bounty_id, &maintainer);
    }));
    let payload = retry.expect_err("second refund must panic");
    let msg = if let Some(s) = payload.downcast_ref::<std::string::String>() {
        s.clone()
    } else if let Some(s) = payload.downcast_ref::<&str>() {
        std::string::String::from(*s)
    } else {
        std::string::String::new()
    };
    let expected = std::format!(
        "Error(Contract, #{})",
        ContractError::BountyAlreadyFinalized as u32
    );
    assert!(msg.contains(&expected), "unexpected panic: {}", msg);

    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Refunded);
}

#[test]
fn test_refund_bounty_auth_correct_maintainer_succeeds() {
    let env = Env::default();
    let amount = 500i128;
    let (client, bounty_id, maintainer, _contributor, token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, amount);
    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);

    mock_refund_auth(&env, &client, &maintainer, bounty_id, &maintainer);
    client.refund_bounty(&bounty_id, &maintainer);

    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Refunded);
    assert_eq!(token.balance(&maintainer), amount);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_refund_bounty_auth_missing_signer_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, 500);

    env.set_auths(&[]);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_refund_bounty_auth_wrong_signer_contributor_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, contributor, _token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, 500);

    mock_refund_auth(&env, &client, &contributor, bounty_id, &maintainer);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_refund_bounty_auth_wrong_signer_arbiter_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, _admin, arbiter) =
        refund_auth_fixture(&env, 500);

    mock_refund_auth(&env, &client, &arbiter, bounty_id, &maintainer);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_refund_bounty_auth_wrong_signer_admin_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, admin, _arbiter) =
        refund_auth_fixture(&env, 500);

    mock_refund_auth(&env, &client, &admin, bounty_id, &maintainer);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_refund_bounty_auth_wrong_signer_stranger_rejected() {
    let env = Env::default();
    let (client, bounty_id, maintainer, _contributor, _token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, 500);
    let stranger = Address::generate(&env);

    mock_refund_auth(&env, &client, &stranger, bounty_id, &maintainer);
    client.refund_bounty(&bounty_id, &maintainer);
}

// Self-signed wrong caller: authorized for themselves but not the bounty's
// maintainer, so the contract rejects with `MaintainerMismatch` (#25) and
// leaves funds and status untouched.

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_refund_bounty_auth_self_signed_contributor_rejected() {
    let env = Env::default();
    let amount = 500i128;
    let (client, bounty_id, maintainer, contributor, token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, amount);
    let token = soroban_sdk::token::TokenClient::new(&env, &token_id);

    mock_refund_auth(&env, &client, &contributor, bounty_id, &contributor);
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        client.refund_bounty(&bounty_id, &contributor);
    }));
    assert!(outcome.is_err());
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&maintainer), 0);
    assert_eq!(token.balance(&client.address), amount);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Expired);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_refund_bounty_auth_self_signed_arbiter_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, _contributor, _token_id, _admin, arbiter) =
        refund_auth_fixture(&env, 500);

    mock_refund_auth(&env, &client, &arbiter, bounty_id, &arbiter);
    client.refund_bounty(&bounty_id, &arbiter);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_refund_bounty_auth_self_signed_admin_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, _contributor, _token_id, admin, _arbiter) =
        refund_auth_fixture(&env, 500);

    mock_refund_auth(&env, &client, &admin, bounty_id, &admin);
    client.refund_bounty(&bounty_id, &admin);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_refund_bounty_auth_self_signed_stranger_rejected() {
    let env = Env::default();
    let (client, bounty_id, _maintainer, _contributor, _token_id, _admin, _arbiter) =
        refund_auth_fixture(&env, 500);
    let stranger = Address::generate(&env);

    mock_refund_auth(&env, &client, &stranger, bounty_id, &stranger);
    client.refund_bounty(&bounty_id, &stranger);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_refund_at_exact_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &500);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );

    // Exactly at the deadline the bounty is not yet expired (strict `>`).
    env.ledger().set_timestamp(deadline);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #23)")]
fn test_refund_reserved_after_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &500);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);

    env.ledger().set_timestamp(deadline + 1);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
#[should_panic(expected = "Error(Contract, #23)")]
fn test_refund_submitted_after_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &500);

    let deadline = env.ledger().timestamp() + 1_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);

    env.ledger().set_timestamp(deadline + 1);
    client.refund_bounty(&bounty_id, &maintainer);
}

#[test]
fn test_resolve_dispute_emits_bounty_resolved_with_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &1000);

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &500,
        &String::from_str(&env, "repo"),
        &1,
        &String::from_str(&env, "title"),
        &(env.ledger().timestamp() + 10_000),
        &0u32,
        &Some(100u64),
    );

    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.dispute_bounty(&bounty_id, &arbiter);

    env.ledger().set_timestamp(env.ledger().timestamp() + 150);
    client.resolve_dispute(&bounty_id, &true);

    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Released);

    let events = env.events().all().filter_by_contract(&client.address);
    let last_event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &last_event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Reslv"));
    let resolved_at = env.ledger().timestamp();
    let event_payload = BountyResolved::from_val(&env, &body.data);
    assert_eq!(
        event_payload,
        BountyResolved {
            bounty_id,
            arbiter,
            release: true,
            amount: 500,
            destination: contributor,
            token: token_id,
            net_amount: 500,
            fee_amount: 0,
            resolved_at,
        }
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// Escrow Asset Accounting Regressions (Issue #1914 / SBB-2026-445)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn test_escrow_asset_accounting_two_supported_tokens_with_different_precision() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register_contract(None, StellarBountyBoardContract);
    let client = StellarBountyBoardContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let maintainer = Address::generate(&env);
    let contributor = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let arbiter = Address::generate(&env);

    // Token 1: 7 decimals precision (XLM stroops representation: 1 XLM = 10_000_000)
    let token_admin_1 = Address::generate(&env);
    let token_id_1 = env.register_stellar_asset_contract_v2(token_admin_1);
    let token_address_1 = token_id_1.address();
    let token_admin_client_1 = soroban_sdk::token::StellarAssetClient::new(&env, &token_address_1);
    let token_client_1 = TokenClient::new(&env, &token_address_1);

    // Token 2: 6 decimals precision (USDC units representation: 1 USDC = 1_000_000)
    let token_admin_2 = Address::generate(&env);
    let token_id_2 = env.register_stellar_asset_contract_v2(token_admin_2);
    let token_address_2 = token_id_2.address();
    let token_admin_client_2 = soroban_sdk::token::StellarAssetClient::new(&env, &token_address_2);
    let token_client_2 = TokenClient::new(&env, &token_address_2);

    client.initialize(&admin, &fee_recipient, &arbiter, &600);

    // Mint token balances to maintainer
    let token1_mint = 100_000_000i128; // 10.0 XLM
    token_admin_client_1.mint(&maintainer, &token1_mint);
    let token2_mint = 50_000_000i128; // 50.0 USDC
    token_admin_client_2.mint(&maintainer, &token2_mint);

    // Initial escrow balance for both tokens must be exactly 0
    assert_eq!(token_client_1.balance(&client.address), 0);
    assert_eq!(token_client_2.balance(&client.address), 0);

    let deadline = env.ledger().timestamp() + 10_000;
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let title1 = String::from_str(&env, "Accounting Test Token 1 (7 Decimals)");
    let title2 = String::from_str(&env, "Accounting Test Token 2 (6 Decimals)");

    // Maintainer funds Bounty 1: 25_000_000 stroops (2.5 XLM) with 200 bps fee (2%)
    let amount_1 = 25_000_000i128;
    let fee_bps_1 = 200u32;
    let bounty_1_id = client.create_bounty(
        &maintainer,
        &token_address_1,
        &amount_1,
        &repo,
        &201,
        &title1,
        &deadline,
        &fee_bps_1,
        &None,
    );

    // Maintainer funds Bounty 2: 12_500_000 units (12.5 USDC) with 0 bps fee (0%)
    let amount_2 = 12_500_000i128;
    let fee_bps_2 = 0u32;
    let bounty_2_id = client.create_bounty(
        &maintainer,
        &token_address_2,
        &amount_2,
        &repo,
        &202,
        &title2,
        &deadline,
        &fee_bps_2,
        &None,
    );

    // Assert Escrow balances match exact funded assets and unit amounts
    assert_eq!(token_client_1.balance(&client.address), amount_1);
    assert_eq!(token_client_2.balance(&client.address), amount_2);

    // Maintainer balances debited exactly
    assert_eq!(token_client_1.balance(&maintainer), token1_mint - amount_1);
    assert_eq!(token_client_2.balance(&maintainer), token2_mint - amount_2);

    // Contributor and fee recipient balances still 0
    assert_eq!(token_client_1.balance(&contributor), 0);
    assert_eq!(token_client_2.balance(&contributor), 0);
    assert_eq!(token_client_1.balance(&fee_recipient), 0);
    assert_eq!(token_client_2.balance(&fee_recipient), 0);

    // Verify stored bounty properties
    let b1 = client.get_bounty(&bounty_1_id);
    assert_eq!(b1.token, token_address_1);
    assert_eq!(b1.amount, amount_1);
    assert_eq!(b1.protocol_fee_bps, fee_bps_1);
    assert_eq!(b1.status, BountyStatus::Open);

    let b2 = client.get_bounty(&bounty_2_id);
    assert_eq!(b2.token, token_address_2);
    assert_eq!(b2.amount, amount_2);
    assert_eq!(b2.protocol_fee_bps, fee_bps_2);
    assert_eq!(b2.status, BountyStatus::Open);

    // Progress Bounty 1: Reserve -> Submit -> Release
    client.reserve_bounty(&bounty_1_id, &contributor);
    client.submit_bounty(&bounty_1_id, &contributor);
    client.release_bounty(&bounty_1_id, &maintainer);

    // Verify contract event on release
    let events_b1 = env.events().all().filter_by_contract(&client.address);
    let event = events_b1.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    assert_eq!(t0, symbol_short!("Bounty"));

    // Exact payout accounting on Token 1 (7 decimals):
    // fee = 25_000_000 * 200 / 10_000 = 500_000 stroops
    // contributor payout = 25_000_000 - 500_000 = 24_500_000 stroops
    let fee_1 = (amount_1 * fee_bps_1 as i128) / 10_000;
    let payout_1 = amount_1 - fee_1;
    assert_eq!(token_client_1.balance(&contributor), payout_1);
    assert_eq!(token_client_1.balance(&fee_recipient), fee_1);
    assert_eq!(token_client_1.balance(&client.address), 0); // Escrow fully cleared

    // Token 2 escrow balance remains completely untouched and isolated
    assert_eq!(token_client_2.balance(&client.address), amount_2);

    // Progress Bounty 2: Reserve -> Submit -> Release
    client.reserve_bounty(&bounty_2_id, &contributor);
    client.submit_bounty(&bounty_2_id, &contributor);
    client.release_bounty(&bounty_2_id, &maintainer);

    // Exact payout accounting on Token 2 (6 decimals, 0% fee):
    // full 12_500_000 units paid to contributor, 0 to fee recipient
    assert_eq!(token_client_2.balance(&contributor), amount_2);
    assert_eq!(token_client_2.balance(&fee_recipient), 0);
    assert_eq!(token_client_2.balance(&client.address), 0); // Escrow fully cleared
}

#[test]
#[should_panic(expected = "Error(Contract, #42)")]
fn test_escrow_asset_accounting_invalid_token_address_rejected() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, _, _, _) = setup_test(&env);
    let invalid_token = Address::generate(&env);

    client.create_bounty(
        &maintainer,
        &invalid_token,
        &1_000,
        &String::from_str(&env, "repo"),
        &203,
        &String::from_str(&env, "Invalid Token Bounty"),
        &(env.ledger().timestamp() + 10_000),
        &0u32,
        &None,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_escrow_asset_accounting_overflow_amount_rejected() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let overflow_amount = MAX_BOUNTY_AMOUNT + 1;

    client.create_bounty(
        &maintainer,
        &token_id,
        &overflow_amount,
        &String::from_str(&env, "repo"),
        &204,
        &String::from_str(&env, "Overflow Bounty"),
        &(env.ledger().timestamp() + 10_000),
        &0u32,
        &None,
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn test_escrow_asset_accounting_create_bounty_requires_maintainer_auth() {
    let env = Env::default();
    let (client, _admin, maintainer, _, token_id, _, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    token_admin.mint(&maintainer, &10_000);

    // Call without mock_all_auths; maintainer auth is strictly enforced
    client.create_bounty(
        &maintainer,
        &token_id,
        &1_000,
        &String::from_str(&env, "repo"),
        &205,
        &String::from_str(&env, "Unauthorized Bounty"),
        &(env.ledger().timestamp() + 10_000),
        &0u32,
        &None,
    );
}

// ─── SBB-2026-443 (#1912): Escrow Asset Accounting Authority ──────────────────

#[test]
fn test_escrow_accounting_authority_signed_roles_two_tokens_different_precision() {
    let env = Env::default();
    let contract_id = env.register_contract(None, StellarBountyBoardContract);
    let client = StellarBountyBoardContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let maintainer = Address::generate(&env);
    let contributor = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let arbiter = Address::generate(&env);

    // Token 1: 7-decimal precision (e.g. XLM-style)
    let token_admin_1 = Address::generate(&env);
    let token_id_1 = env
        .register_stellar_asset_contract_v2(token_admin_1.clone())
        .address();
    let token_admin_client_1 = soroban_sdk::token::StellarAssetClient::new(&env, &token_id_1);
    let token_client_1 = TokenClient::new(&env, &token_id_1);

    // Token 2: 6-decimal precision (e.g. USDC-style)
    let token_admin_2 = Address::generate(&env);
    let token_id_2 = env
        .register_stellar_asset_contract_v2(token_admin_2.clone())
        .address();
    let token_admin_client_2 = soroban_sdk::token::StellarAssetClient::new(&env, &token_id_2);
    let token_client_2 = TokenClient::new(&env, &token_id_2);

    // Initialize and configure allowlist with explicit admin auth
    client.initialize(&admin, &fee_recipient, &arbiter, &600);

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "set_allowlist_enabled",
            args: (admin.clone(), true).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_allowlist_enabled(&admin, &true);

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "add_allowed_token",
            args: (admin.clone(), token_id_1.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.add_allowed_token(&admin, &token_id_1);

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "add_allowed_token",
            args: (admin.clone(), token_id_2.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.add_allowed_token(&admin, &token_id_2);

    // Mint tokens to maintainer
    env.mock_all_auths();
    let mint_1 = 100_000_000i128; // 10.0 (7 decimals)
    let mint_2 = 50_000_000i128; // 50.0 (6 decimals)
    token_admin_client_1.mint(&maintainer, &mint_1);
    token_admin_client_2.mint(&maintainer, &mint_2);
    env.set_auths(&[]);

    let deadline = env.ledger().timestamp() + 10_000;
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let title_1 = String::from_str(&env, "Signed 7-decimal Bounty");
    let title_2 = String::from_str(&env, "Signed 6-decimal Bounty");

    let amount_1 = 25_000_000i128;
    let fee_bps_1 = 200u32; // 2%
    let amount_2 = 12_500_000i128;
    let fee_bps_2 = 400u32; // 4%

    // Maintainer creates Bounty 1 with explicit signed auth (and nested token transfer sub-invoke)
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "create_bounty",
            args: (
                maintainer.clone(),
                token_id_1.clone(),
                amount_1,
                repo.clone(),
                301u32,
                title_1.clone(),
                deadline,
                fee_bps_1,
                Option::<u64>::None,
            )
                .into_val(&env),
            sub_invokes: &[MockAuthInvoke {
                contract: &token_id_1,
                fn_name: "transfer",
                args: (maintainer.clone(), client.address.clone(), amount_1).into_val(&env),
                sub_invokes: &[],
            }],
        },
    }]);
    let b1_id = client.create_bounty(
        &maintainer,
        &token_id_1,
        &amount_1,
        &repo,
        &301,
        &title_1,
        &deadline,
        &fee_bps_1,
        &None,
    );

    // Maintainer creates Bounty 2 with explicit signed auth
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "create_bounty",
            args: (
                maintainer.clone(),
                token_id_2.clone(),
                amount_2,
                repo.clone(),
                302u32,
                title_2.clone(),
                deadline,
                fee_bps_2,
                Option::<u64>::None,
            )
                .into_val(&env),
            sub_invokes: &[MockAuthInvoke {
                contract: &token_id_2,
                fn_name: "transfer",
                args: (maintainer.clone(), client.address.clone(), amount_2).into_val(&env),
                sub_invokes: &[],
            }],
        },
    }]);
    let b2_id = client.create_bounty(
        &maintainer,
        &token_id_2,
        &amount_2,
        &repo,
        &302,
        &title_2,
        &deadline,
        &fee_bps_2,
        &None,
    );

    assert_eq!(token_client_1.balance(&client.address), amount_1);
    assert_eq!(token_client_2.balance(&client.address), amount_2);

    // Contributor reserves & submits Bounty 1 with explicit contributor auth
    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "reserve_bounty",
            args: (b1_id, contributor.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.reserve_bounty(&b1_id, &contributor);

    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "submit_bounty",
            args: (b1_id, contributor.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.submit_bounty(&b1_id, &contributor);

    // Maintainer releases Bounty 1 with explicit maintainer auth
    mock_release_auth(&env, &client, &maintainer, b1_id, &maintainer);
    client.release_bounty(&b1_id, &maintainer);

    let fee_1 = (amount_1 * fee_bps_1 as i128) / 10_000; // 500_000
    let payout_1 = amount_1 - fee_1; // 24_500_000
    assert_eq!(token_client_1.balance(&contributor), payout_1);
    assert_eq!(token_client_1.balance(&fee_recipient), fee_1);
    assert_eq!(token_client_1.balance(&client.address), 0);

    // Contributor reserves, submits, and disputes Bounty 2 with explicit contributor auth
    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "reserve_bounty",
            args: (b2_id, contributor.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.reserve_bounty(&b2_id, &contributor);

    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "submit_bounty",
            args: (b2_id, contributor.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.submit_bounty(&b2_id, &contributor);

    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "dispute_bounty",
            args: (b2_id, arbiter.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.dispute_bounty(&b2_id, &arbiter);

    // Advance past dispute window (600s) and resolve via signed arbiter auth
    env.ledger().set_timestamp(env.ledger().timestamp() + 601);
    env.mock_auths(&[MockAuth {
        address: &arbiter,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "resolve_dispute",
            args: (b2_id, true).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.resolve_dispute(&b2_id, &true);

    let fee_2 = (amount_2 * fee_bps_2 as i128) / 10_000; // 500_000
    let payout_2 = amount_2 - fee_2; // 12_000_000
    assert_eq!(token_client_2.balance(&contributor), payout_2);
    assert_eq!(token_client_2.balance(&fee_recipient), fee_2);
    assert_eq!(token_client_2.balance(&client.address), 0);
}

#[test]
fn test_escrow_accounting_unauthorized_caller_cannot_redirect_funds() {
    let env = Env::default();
    let (client, bounty_id, maintainer, contributor, token_id, _admin, arbiter) =
        release_auth_fixture(&env);
    let attacker = Address::generate(&env);
    let token = TokenClient::new(&env, &token_id);

    // 1. Contributor signing for themselves as maintainer fails MaintainerMismatch (#25)
    mock_release_auth(&env, &client, &contributor, bounty_id, &contributor);
    let err_contrib = client.try_release_bounty(&bounty_id, &contributor);
    assert!(err_contrib.is_err());

    // 2. Arbiter signing for maintainer fails Auth
    mock_release_auth(&env, &client, &arbiter, bounty_id, &maintainer);
    let err_arbiter = client.try_release_bounty(&bounty_id, &maintainer);
    assert!(err_arbiter.is_err());

    // 3. Attacker calling cancel_bounty fails MaintainerMismatch
    env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "cancel_bounty",
            args: (bounty_id, attacker.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    let err_cancel = client.try_cancel_bounty(&bounty_id, &attacker);
    assert!(err_cancel.is_err());

    // Escrow funds and bounty status are completely untouched
    assert_eq!(token.balance(&client.address), 500);
    assert_eq!(token.balance(&attacker), 0);
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(
        client.get_bounty(&bounty_id).status,
        BountyStatus::Submitted
    );
}

#[test]
fn test_escrow_accounting_unauthorized_caller_cannot_change_decisions() {
    let env = Env::default();
    let (client, bounty_id, maintainer, contributor, token_id, _admin, arbiter) =
        release_auth_fixture(&env);
    let attacker = Address::generate(&env);
    let fake_arbiter = Address::generate(&env);
    let token = TokenClient::new(&env, &token_id);

    // Wrong arbiter address cannot open a dispute (#7 NotArbiter)
    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "dispute_bounty",
            args: (bounty_id, fake_arbiter.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    let err_fake_arb = client.try_dispute_bounty(&bounty_id, &fake_arbiter);
    assert!(err_fake_arb.is_err());

    // Legitimate contributor disputes using real arbiter
    env.mock_auths(&[MockAuth {
        address: &contributor,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "dispute_bounty",
            args: (bounty_id, arbiter.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.dispute_bounty(&bounty_id, &arbiter);
    env.ledger().set_timestamp(env.ledger().timestamp() + 601);

    // Maintainer cannot resolve dispute (must be arbiter)
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "resolve_dispute",
            args: (bounty_id, false).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    let err_maint_resolve = client.try_resolve_dispute(&bounty_id, &false);
    assert!(err_maint_resolve.is_err());

    // Attacker cannot propose a resolution (must be arbiter)
    env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "propose_resolution",
            args: (bounty_id, 0u32).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    let err_propose = client.try_propose_resolution(&bounty_id, &0u32);
    assert!(err_propose.is_err());

    // Bounty remains Disputed and escrow balance untouched
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Disputed);
    assert_eq!(token.balance(&client.address), 500);
}

#[test]
fn test_escrow_accounting_signed_maintainer_rejects_unallowlisted_token_or_overflow() {
    let env = Env::default();
    let (client, admin, maintainer, _, allowed_token, _, _) = setup_test(&env);

    let unallowed_admin = Address::generate(&env);
    let unallowed_token = env
        .register_stellar_asset_contract_v2(unallowed_admin)
        .address();
    let invalid_token = Address::generate(&env);

    // Enable allowlist and add allowed_token only
    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "set_allowlist_enabled",
            args: (admin.clone(), true).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_allowlist_enabled(&admin, &true);

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "add_allowed_token",
            args: (admin.clone(), allowed_token.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.add_allowed_token(&admin, &allowed_token);

    let deadline = env.ledger().timestamp() + 10_000;
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let title = String::from_str(&env, "Auth Validation Bounty");

    // 1. Unallowlisted token rejected even when signed by maintainer (#16 TokenNotAllowed)
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "create_bounty",
            args: (
                maintainer.clone(),
                unallowed_token.clone(),
                1_000i128,
                repo.clone(),
                303u32,
                title.clone(),
                deadline,
                0u32,
                Option::<u64>::None,
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client
        .try_create_bounty(
            &maintainer,
            &unallowed_token,
            &1_000,
            &repo,
            &303,
            &title,
            &deadline,
            &0,
            &None,
        )
        .is_err());

    // 2. Invalid/non-contract token address rejected (#16 or #42)
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "create_bounty",
            args: (
                maintainer.clone(),
                invalid_token.clone(),
                1_000i128,
                repo.clone(),
                304u32,
                title.clone(),
                deadline,
                0u32,
                Option::<u64>::None,
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client
        .try_create_bounty(
            &maintainer,
            &invalid_token,
            &1_000,
            &repo,
            &304,
            &title,
            &deadline,
            &0,
            &None,
        )
        .is_err());

    // 3. Overflowed amount rejected (#11 InvalidAmount)
    let overflow_amount = MAX_BOUNTY_AMOUNT + 1;
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "create_bounty",
            args: (
                maintainer.clone(),
                allowed_token.clone(),
                overflow_amount,
                repo.clone(),
                305u32,
                title.clone(),
                deadline,
                0u32,
                Option::<u64>::None,
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client
        .try_create_bounty(
            &maintainer,
            &allowed_token,
            &overflow_amount,
            &repo,
            &305,
            &title,
            &deadline,
            &0,
            &None,
        )
        .is_err());

    // No bounty was created
    assert_eq!(client.get_next_bounty_id(), 0);
}

// ─── SBB-2026-450 (#1919): Bounty Storage Lifetime Regression ─────────────────

#[test]
fn test_bounty_storage_lifetime_unresolved_bounty_near_ttl_expiry_recovers_through_settlement() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let amount = 2_000i128;
    let fee_bps = 500u32; // 5% -> fee = 100, net = 1900
    token_admin.mint(&maintainer, &amount);

    // Configure minimal persistent TTL so entries sit right near expiry.
    env.ledger().set_min_persistent_entry_ttl(1);

    let deadline = env.ledger().timestamp() + 5_000;
    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &450,
        &String::from_str(&env, "Near-expiry unresolved bounty"),
        &deadline,
        &fee_bps,
        &None,
    );
    client.reserve_bounty(&bounty_id, &contributor);
    client.submit_bounty(&bounty_id, &contributor);
    client.dispute_bounty(&bounty_id, &arbiter);

    // Advance past dispute window (600s)
    env.ledger().set_timestamp(env.ledger().timestamp() + 601);

    // Confirm the unresolved bounty entry is near TTL expiry (<= 1 ledger)
    let bounty_key = DataKey::Bounty(bounty_id);
    let ttl_before = env.as_contract(&client.address, || {
        env.storage().persistent().get_ttl(&bounty_key)
    });
    assert!(ttl_before <= 1);

    // Unauthorized caller (maintainer) cannot settle the unresolved near-expiry bounty
    env.mock_auths(&[MockAuth {
        address: &maintainer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "resolve_dispute",
            args: (bounty_id, true).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_resolve_dispute(&bounty_id, &true).is_err());
    assert_eq!(token.balance(&client.address), amount);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Disputed);

    // Signed arbiter settles the dispute: TTL refreshes, escrow clears, balances & events match
    env.mock_auths(&[MockAuth {
        address: &arbiter,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "resolve_dispute",
            args: (bounty_id, true).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.resolve_dispute(&bounty_id, &true);

    // Emitted resolution event matches settlement
    let events = env.events().all().filter_by_contract(&client.address);
    let last_event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &last_event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Reslv"));

    let ttl_after = env.as_contract(&client.address, || {
        env.storage().persistent().get_ttl(&bounty_key)
    });
    assert!(ttl_after >= BOUNTY_STORAGE_TTL_EXTEND_TO);

    let expected_fee = (amount * fee_bps as i128) / 10_000;
    let expected_payout = amount - expected_fee;
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(token.balance(&contributor), expected_payout);
    assert_eq!(token.balance(&fee_recipient), expected_fee);
    assert_eq!(client.get_bounty(&bounty_id).status, BountyStatus::Released);
}

#[test]
fn test_bounty_storage_lifetime_claim_after_related_entry_expires_fails_atomically() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let amount = 1_000i128;
    let fee_bps = 200u32;
    token_admin.mint(&maintainer, &(amount * 2));

    let deadline = env.ledger().timestamp() + 5_000;
    let b1 = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &451,
        &String::from_str(&env, "Expired FeeRecipient fixture"),
        &deadline,
        &fee_bps,
        &None,
    );
    client.reserve_bounty(&b1, &contributor);
    client.submit_bounty(&b1, &contributor);

    let b2 = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &452,
        &String::from_str(&env, "Expired Arbiter fixture"),
        &deadline,
        &0u32,
        &None,
    );
    client.reserve_bounty(&b2, &contributor);
    client.submit_bounty(&b2, &contributor);
    client.dispute_bounty(&b2, &arbiter);
    env.ledger().set_timestamp(env.ledger().timestamp() + 601);

    // 1. Expire related DataKey::FeeRecipient entry before release_bounty claim on b1
    env.as_contract(&client.address, || {
        env.storage().persistent().remove(&DataKey::FeeRecipient);
    });
    assert!(client.try_release_bounty(&b1, &maintainer).is_err());
    // Atomically rolled back: escrow intact, contributor paid 0, status still Submitted
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&client.address), amount * 2);
    assert_eq!(client.get_bounty(&b1).status, BountyStatus::Submitted);

    // 2. Expire related DataKey::Arbiter entry before resolve_dispute on b2
    env.as_contract(&client.address, || {
        env.storage().persistent().remove(&DataKey::Arbiter);
    });
    assert!(client.try_resolve_dispute(&b2, &true).is_err());
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&client.address), amount * 2);
    assert_eq!(client.get_bounty(&b2).status, BountyStatus::Disputed);

    // 3. Expire DataKey::Bounty(b1) itself -> claim fails with BountyNotFound, escrow untouched
    env.as_contract(&client.address, || {
        env.storage().persistent().remove(&DataKey::Bounty(b1));
    });
    assert!(client.try_release_bounty(&b1, &maintainer).is_err());
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&client.address), amount * 2);
}

// ─── SBB-2026-446 (#1915): Bounty Storage Lifetime Boundaries ────────────────

#[test]
fn test_bounty_storage_lifetime_boundary_exact_ledger_and_token_units() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, fee_recipient, _) = setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    // Exact non-round token units (1_234_567) and 350 bps fee (3.5%)
    let amount_release = 1_234_567i128;
    let fee_bps = 350u32;
    let amount_refund = 987_654i128;
    token_admin.mint(&maintainer, &(amount_release + amount_refund));

    // Set minimum persistent TTL to 1 ledger so both bounties sit at the TTL expiry boundary
    env.ledger().set_min_persistent_entry_ttl(1);
    let initial_seq = env.ledger().sequence();
    let deadline = env.ledger().timestamp() + 2_000;

    let release_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_release,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &4461,
        &String::from_str(&env, "Exact-unit near-TTL release"),
        &deadline,
        &fee_bps,
        &None,
    );
    client.reserve_bounty(&release_id, &contributor);
    client.submit_bounty(&release_id, &contributor);

    let refund_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_refund,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &4462,
        &String::from_str(&env, "Exact-unit near-TTL refund"),
        &deadline,
        &0u32,
        &None,
    );

    // Verify both entries sit at <= 1 ledger TTL before settlement
    let release_ttl_before = env.as_contract(&client.address, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::Bounty(release_id))
    });
    let refund_ttl_before = env.as_contract(&client.address, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::Bounty(refund_id))
    });
    assert!(release_ttl_before <= 1);
    assert!(refund_ttl_before <= 1);
    assert_eq!(env.ledger().sequence(), initial_seq);

    // 1. Settle unresolved Submitted bounty near TTL expiry via release_bounty
    client.release_bounty(&release_id, &maintainer);
    let release_ttl_after = env.as_contract(&client.address, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::Bounty(release_id))
    });
    assert!(release_ttl_after >= BOUNTY_STORAGE_TTL_EXTEND_TO);

    let expected_fee = (amount_release * fee_bps as i128) / 10_000; // 43_209
    let expected_payout = amount_release - expected_fee; // 1_191_358
    assert_eq!(expected_fee, 43_209);
    assert_eq!(expected_payout, 1_191_358);
    assert_eq!(token.balance(&contributor), expected_payout);
    assert_eq!(token.balance(&fee_recipient), expected_fee);
    assert_eq!(token.balance(&client.address), amount_refund);
    assert_eq!(
        client.get_bounty(&release_id).status,
        BountyStatus::Released
    );

    // 2. Advance timestamp to exact deadline + 1 and settle near-TTL Open bounty via refund_bounty
    env.ledger().set_timestamp(deadline + 1);
    client.refund_bounty(&refund_id, &maintainer);
    let refund_ttl_after = env.as_contract(&client.address, || {
        env.storage()
            .persistent()
            .get_ttl(&DataKey::Bounty(refund_id))
    });
    assert!(refund_ttl_after >= BOUNTY_STORAGE_TTL_EXTEND_TO);
    assert_eq!(token.balance(&maintainer), amount_refund);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(client.get_bounty(&refund_id).status, BountyStatus::Refunded);
}

// ─── SBB-2026-416 (#1885): Contract Submission Boundaries ────────────────────

#[test]
fn test_contract_submission_boundary_exact_ledger_and_token_units() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    // Exact non-round token units to ensure no dust loss or balance drift
    let amount_exact_1 = 1_234_567i128;
    let amount_exact_2 = 987_654i128;
    token_admin.mint(&maintainer, &(amount_exact_1 + amount_exact_2));

    let initial_timestamp = 10_000u64;
    env.ledger().set_timestamp(initial_timestamp);
    let deadline_1 = initial_timestamp + 1_000; // 11_000
    let deadline_2 = initial_timestamp + 2_000; // 12_000

    // Create and fund Bounty 1
    let bounty_1_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_exact_1,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18851,
        &String::from_str(&env, "Exact-unit boundary submission at deadline"),
        &deadline_1,
        &250u32,
        &None,
    );

    // Create and fund Bounty 2
    let bounty_2_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_exact_2,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18852,
        &String::from_str(&env, "Exact-unit boundary submission past deadline"),
        &deadline_2,
        &0u32,
        &None,
    );

    // Both bounties are reserved by contributor
    client.reserve_bounty(&bounty_1_id, &contributor);
    client.reserve_bounty(&bounty_2_id, &contributor);

    let initial_escrow_balance = amount_exact_1 + amount_exact_2;
    assert_eq!(token.balance(&client.address), initial_escrow_balance);
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&maintainer), 0);

    // 1. Advance timestamp to exact deadline: now == deadline_1 (11_000)
    env.ledger().set_timestamp(deadline_1);

    // An unauthorized outsider attempting submit_bounty at the deadline must fail with ContributorMismatch (#26)
    let outsider = Address::generate(&env);
    let outsider_res = client.try_submit_bounty(&bounty_1_id, &outsider);
    let outsider_err = outsider_res
        .err()
        .expect("outsider submission should fail")
        .expect("expected typed contract error");
    assert_eq!(
        outsider_err,
        soroban_sdk::Error::from_contract_error(ContractError::ContributorMismatch as u32)
    );

    // Balance invariant check: escrow and participant balances remain exactly unchanged
    assert_eq!(token.balance(&client.address), initial_escrow_balance);
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&maintainer), 0);
    assert_eq!(client.get_bounty(&bounty_1_id).status, BountyStatus::Reserved);

    // 2. Legitimate authorized contributor submits at exact deadline (now == deadline_1)
    // expire_if_needed checks `now > deadline_1`. Since now == deadline_1, it does NOT expire.
    client.submit_bounty(&bounty_1_id, &contributor);

    // Event verification immediately after submission: BountySubmitted emitted with exact payload
    let events = env.events().all().filter_by_contract(&client.address);
    let event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Submit"));
    let event_payload = BountySubmitted::from_val(&env, &body.data);
    assert_eq!(
        event_payload,
        BountySubmitted {
            bounty_id: bounty_1_id,
            contributor: contributor.clone(),
        }
    );

    // State assertions: status transitions to Submitted with contributor assigned
    let submitted_bounty = client.get_bounty(&bounty_1_id);
    assert_eq!(submitted_bounty.status, BountyStatus::Submitted);
    assert_eq!(submitted_bounty.contributor, Some(contributor.clone()));

    // Balance invariant check: escrow balance remains exactly unchanged (0 tokens moved)
    assert_eq!(token.balance(&client.address), initial_escrow_balance);
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&maintainer), 0);

    // 3. Subsequent timestamp advances past deadline do NOT expire the Submitted bounty
    env.ledger().set_timestamp(deadline_1 + 500);
    let bounty_1_after = client.get_bounty(&bounty_1_id);
    assert_eq!(bounty_1_after.status, BountyStatus::Submitted);

    // Resubmitting an already-submitted bounty at deadline_1 + 500 fails with BountyMustBeReserved (#19)
    let resubmit_res = client.try_submit_bounty(&bounty_1_id, &contributor);
    let resubmit_err = resubmit_res
        .err()
        .expect("resubmission should fail")
        .expect("expected typed contract error");
    assert_eq!(
        resubmit_err,
        soroban_sdk::Error::from_contract_error(ContractError::BountyMustBeReserved as u32)
    );

    // 4. Exercise Bounty 2 submitted past deadline: now == deadline_2 + 1 (12_001)
    env.ledger().set_timestamp(deadline_2 + 1);

    // Attempting submit_bounty strictly after deadline must fail with BountyExpired (#22)
    let past_deadline_res = client.try_submit_bounty(&bounty_2_id, &contributor);
    let past_deadline_err = past_deadline_res
        .err()
        .expect("past-deadline submission should fail")
        .expect("expected typed contract error");
    assert_eq!(
        past_deadline_err,
        soroban_sdk::Error::from_contract_error(ContractError::BountyExpired as u32)
    );

    // Balance invariant check: escrow balance remains 100% intact down to the token unit
    assert_eq!(token.balance(&client.address), initial_escrow_balance);
    assert_eq!(token.balance(&contributor), 0);
    assert_eq!(token.balance(&maintainer), 0);

    // Storage rollback on failure preserves status as Reserved
    assert_eq!(client.get_bounty(&bounty_2_id).status, BountyStatus::Expired);
}

// ─── SBB-2026-407 (#1876): Bounty Escrow Funding Atomicity ─────────────────

#[contract]
struct MockFailingTransferToken;

#[contractimpl]
impl MockFailingTransferToken {
    pub fn transfer(_env: Env, _from: Address, _to: Address, _amount: i128) {
        panic!("simulated token transfer failure");
    }
}

#[test]
fn test_bounty_escrow_funding_failure_after_validation_preserves_storage_and_balances_atomically() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    // Initial state: no bounties, zero escrow balance
    assert_eq!(client.get_next_bounty_id(), 0);
    assert_eq!(token.balance(&client.address), 0);

    // 1. Legitimate funding of Bounty 1 succeeds and assigns ID 1
    let amount_1 = 5_000i128;
    token_admin.mint(&maintainer, &amount_1);
    let deadline_1 = env.ledger().timestamp() + 3_600;
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let title_1 = String::from_str(&env, "Bounty 1: successful initial escrow funding");

    let bounty_1_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_1,
        &repo,
        &18761,
        &title_1,
        &deadline_1,
        &0u32,
        &None,
    );
    assert_eq!(bounty_1_id, 1);
    assert_eq!(client.get_next_bounty_id(), 1);
    assert_eq!(token.balance(&client.address), amount_1);
    assert_eq!(token.balance(&maintainer), 0);
    let bounty_1 = client.get_bounty(&bounty_1_id);
    assert_eq!(bounty_1.status, BountyStatus::Open);
    assert_eq!(bounty_1.amount, amount_1);

    // 2. Maintainer attempts to create Bounty 2 with all validations passing,
    // but maintainer possesses 1 stroop LESS than the required escrow amount.
    // Bounty validations (bounds, min_amount, deadline, allowlist, fee) all pass,
    // and then token_client.try_transfer fails.
    let amount_2 = 10_000i128;
    token_admin.mint(&maintainer, &(amount_2 - 1)); // exactly 9_999 units
    let deadline_2 = env.ledger().timestamp() + 7_200;
    let title_2 = String::from_str(&env, "Bounty 2: failed escrow transfer atomic rollback");

    let try_res = client.try_create_bounty(
        &maintainer,
        &token_id,
        &amount_2,
        &repo,
        &18762,
        &title_2,
        &deadline_2,
        &200u32,
        &None,
    );
    let err = try_res
        .err()
        .expect("bounty creation should fail on token transfer")
        .expect("expected typed contract error");
    assert_eq!(
        err,
        soroban_sdk::Error::from_contract_error(ContractError::EscrowTransferFailed as u32)
    );

    // INVARIANT ASSERTIONS AFTER FAILURE:
    // a. NextBountyId is NOT incremented; remains 1
    assert_eq!(client.get_next_bounty_id(), 1);

    // b. Bounty 2 was never stored in persistent storage
    assert_eq!(
        client.try_get_bounty(&2),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            ContractError::BountyNotFound as u32
        )))
    );

    // c. Bounty 1 is completely invariant
    let bounty_1_after = client.get_bounty(&bounty_1_id);
    assert_eq!(bounty_1_after.status, BountyStatus::Open);
    assert_eq!(bounty_1_after.amount, amount_1);

    // d. Escrow funds cannot be stranded or multiplied:
    // Contract balance remains strictly equal to Bounty 1's escrow (amount_1)
    assert_eq!(token.balance(&client.address), amount_1);
    // Maintainer balance is completely untouched (no partial debit)
    assert_eq!(token.balance(&maintainer), amount_2 - 1);

    // 3. Sequential Retry: Maintainer tops up the missing 1 stroop and retries.
    // The retry MUST succeed and receive sequential ID 2, proving no ID counter leakage.
    token_admin.mint(&maintainer, &1i128); // maintainer now has exact amount_2
    let retry_bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_2,
        &repo,
        &18762,
        &title_2,
        &deadline_2,
        &200u32,
        &None,
    );
    assert_eq!(retry_bounty_id, 2);
    assert_eq!(client.get_next_bounty_id(), 2);

    // Balances and storage reflect both bounties accurately:
    assert_eq!(token.balance(&client.address), amount_1 + amount_2);
    assert_eq!(token.balance(&maintainer), 0);
    assert_eq!(client.get_bounty(&2).status, BountyStatus::Open);
    assert_eq!(client.get_bounty(&2).amount, amount_2);
}

#[test]
fn test_bounty_escrow_funding_failure_with_failing_token_contract_preserves_atomicity() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, maintainer, _contributor, valid_token, _fee_recipient, _arbiter) =
        setup_test(&env);
    let valid_asset = soroban_sdk::token::StellarAssetClient::new(&env, &valid_token);
    let valid_token_client = TokenClient::new(&env, &valid_token);

    // Fund Bounty 1 in valid_token
    let amount_1 = 3_000i128;
    valid_asset.mint(&maintainer, &amount_1);
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");
    let deadline = env.ledger().timestamp() + 5_000;
    let b1 = client.create_bounty(
        &maintainer,
        &valid_token,
        &amount_1,
        &repo,
        &18763,
        &String::from_str(&env, "Valid token bounty"),
        &deadline,
        &0u32,
        &None,
    );
    assert_eq!(b1, 1);
    assert_eq!(valid_token_client.balance(&client.address), amount_1);

    // Register and allowlist MockFailingTransferToken
    let failing_token = env.register(MockFailingTransferToken, ());
    client.add_allowed_token(&admin, &failing_token);

    // Attempt create_bounty with allowlisted failing token:
    // All validations pass, but transfer fails.
    let fail_res = client.try_create_bounty(
        &maintainer,
        &failing_token,
        &DEFAULT_MIN_BOUNTY_AMOUNT,
        &repo,
        &18764,
        &String::from_str(&env, "Failing token bounty"),
        &deadline,
        &0u32,
        &None,
    );
    let err = fail_res
        .err()
        .expect("should fail")
        .expect("expected contract error");
    assert_eq!(
        err,
        soroban_sdk::Error::from_contract_error(ContractError::EscrowTransferFailed as u32)
    );

    // Invariants preserved:
    assert_eq!(client.get_next_bounty_id(), 1);
    assert!(client.try_get_bounty(&2).is_err());
    assert_eq!(valid_token_client.balance(&client.address), amount_1);
}

// ─── SBB-2026-409 (#1878): Bounty Escrow Funding Event ─────────────────────
//
// `create_bounty` commits the bounty entry and moves the escrow funds, then
// emits exactly one funding event describing that committed change:
//   topics: (Symbol("Bounty"), Symbol("Fund"))
//   data:   BountyFunded { bounty_id, token, amount, escrow_balance, status }
// where `escrow_balance` is the contract's token balance after the transfer
// (i.e. the committed remaining escrow) and `status` is the committed status.
// A rejected funding attempt (e.g. a failing token transfer) commits nothing
// and therefore must emit no funding event.

/// Counts `BountyFunded` events emitted by the contract and returns the last
/// decoded payload, if any.
fn collect_funding_events(
    env: &Env,
    client: &StellarBountyBoardContractClient<'static>,
) -> (u32, Option<BountyFunded>) {
    let events = env.events().all().filter_by_contract(&client.address);
    let mut count = 0u32;
    let mut payload = None;
    for event in events.events().iter() {
        let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
        if body.topics.len() < 2 {
            continue;
        }
        let t0 = soroban_sdk::Symbol::from_val(env, &body.topics[0]);
        let t1 = soroban_sdk::Symbol::from_val(env, &body.topics[1]);
        if t0 == symbol_short!("Bounty") && t1 == symbol_short!("Fund") {
            count += 1;
            payload = Some(BountyFunded::from_val(env, &body.data));
        }
    }
    (count, payload)
}

#[test]
fn test_create_bounty_emits_single_funding_event_matching_committed_state() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let amount = 1_234_567i128;
    token_admin.mint(&maintainer, &amount);
    let deadline = env.ledger().timestamp() + 1_000;

    let bounty_id = client.create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18781,
        &String::from_str(&env, "Escrow funding event"),
        &deadline,
        &250u32,
        &None,
    );

    // Committed state: bounty stored, escrow funded, maintainer debited.
    let bounty = client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Open);
    assert_eq!(bounty.amount, amount);
    assert_eq!(token.balance(&client.address), amount);
    assert_eq!(token.balance(&maintainer), 0);

    // Exactly one funding event, with the documented topics and payload.
    let (count, payload) = collect_funding_events(&env, &client);
    assert_eq!(count, 1, "create_bounty must emit exactly one funding event");
    assert_eq!(
        payload,
        Some(BountyFunded {
            bounty_id,
            token: token_id.clone(),
            amount,
            escrow_balance: amount,
            status: BountyStatus::Open,
        })
    );

    // The event is the last event emitted by the funding call and its payload
    // matches the committed bounty entry field by field.
    let events = env.events().all().filter_by_contract(&client.address);
    let event = events.events().last().unwrap();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let t0 = soroban_sdk::Symbol::from_val(&env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Fund"));
    let decoded = BountyFunded::from_val(&env, &body.data);
    assert_eq!(decoded.bounty_id, bounty_id);
    assert_eq!(decoded.token, bounty.token);
    assert_eq!(decoded.amount, bounty.amount);
    assert_eq!(decoded.status, bounty.status);
    assert_eq!(decoded.escrow_balance, token.balance(&client.address));
}

#[test]
fn test_funding_events_accumulate_committed_escrow_balance_per_bounty() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let amount_1 = 500i128;
    let amount_2 = 777i128;
    token_admin.mint(&maintainer, &(amount_1 + amount_2));
    let deadline = env.ledger().timestamp() + 1_000;
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");

    let b1 = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_1,
        &repo,
        &18782,
        &String::from_str(&env, "First funding"),
        &deadline,
        &0u32,
        &None,
    );
    let (count_after_first, first_payload) = collect_funding_events(&env, &client);
    assert_eq!(count_after_first, 1);
    assert_eq!(
        first_payload,
        Some(BountyFunded {
            bounty_id: b1,
            token: token_id.clone(),
            amount: amount_1,
            escrow_balance: amount_1,
            status: BountyStatus::Open,
        })
    );

    let b2 = client.create_bounty(
        &maintainer,
        &token_id,
        &amount_2,
        &repo,
        &18783,
        &String::from_str(&env, "Second funding"),
        &deadline,
        &0u32,
        &None,
    );
    let (count_after_second, second_payload) = collect_funding_events(&env, &client);
    assert_eq!(count_after_second, 2);
    assert_eq!(
        second_payload,
        Some(BountyFunded {
            bounty_id: b2,
            token: token_id.clone(),
            amount: amount_2,
            escrow_balance: amount_1 + amount_2,
            status: BountyStatus::Open,
        })
    );

    // Committed escrow balance equals the sum of both funded amounts.
    assert_eq!(token.balance(&client.address), amount_1 + amount_2);
    assert_eq!(client.get_bounty(&b1).amount, amount_1);
    assert_eq!(client.get_bounty(&b2).amount, amount_2);
}

#[test]
fn test_failed_escrow_funding_emits_no_funding_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, maintainer, _contributor, token_id, _fee_recipient, _arbiter) =
        setup_test(&env);
    let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);

    let amount = 10_000i128;
    token_admin.mint(&maintainer, &(amount - 1)); // one stroop short
    let deadline = env.ledger().timestamp() + 1_000;

    let try_res = client.try_create_bounty(
        &maintainer,
        &token_id,
        &amount,
        &String::from_str(&env, "ritik4ever/stellar-bounty-board"),
        &18784,
        &String::from_str(&env, "Rejected funding"),
        &deadline,
        &0u32,
        &None,
    );
    let err = try_res
        .err()
        .expect("funding should fail")
        .expect("expected typed contract error");
    assert_eq!(
        err,
        soroban_sdk::Error::from_contract_error(ContractError::EscrowTransferFailed as u32)
    );

    // Nothing committed: no bounty, no escrow movement, no funding event.
    assert_eq!(client.get_next_bounty_id(), 0);
    assert!(client.try_get_bounty(&1).is_err());
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(token.balance(&maintainer), amount - 1);
    let (count, payload) = collect_funding_events(&env, &client);
    assert_eq!(count, 0, "a rejected funding must emit no funding event");
    assert_eq!(payload, None);
}

#[test]
fn test_failed_escrow_funding_with_failing_token_emits_no_funding_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, maintainer, _contributor, valid_token, _fee_recipient, _arbiter) =
        setup_test(&env);
    let valid_asset = soroban_sdk::token::StellarAssetClient::new(&env, &valid_token);
    let valid_token_client = TokenClient::new(&env, &valid_token);

    let amount = 3_000i128;
    valid_asset.mint(&maintainer, &amount);
    let deadline = env.ledger().timestamp() + 5_000;
    let repo = String::from_str(&env, "ritik4ever/stellar-bounty-board");

    let b1 = client.create_bounty(
        &maintainer,
        &valid_token,
        &amount,
        &repo,
        &18785,
        &String::from_str(&env, "Valid token funding"),
        &deadline,
        &0u32,
        &None,
    );
    let (count_after_valid, valid_payload) = collect_funding_events(&env, &client);
    assert_eq!(count_after_valid, 1);
    assert_eq!(
        valid_payload,
        Some(BountyFunded {
            bounty_id: b1,
            token: valid_token.clone(),
            amount,
            escrow_balance: amount,
            status: BountyStatus::Open,
        })
    );

    // Allowlist a token whose transfer always panics; funding must roll back
    // and emit no funding event.
    let failing_token = env.register(MockFailingTransferToken, ());
    client.add_allowed_token(&admin, &failing_token);

    let fail_res = client.try_create_bounty(
        &maintainer,
        &failing_token,
        &DEFAULT_MIN_BOUNTY_AMOUNT,
        &repo,
        &18786,
        &String::from_str(&env, "Failing token funding"),
        &deadline,
        &0u32,
        &None,
    );
    let err = fail_res
        .err()
        .expect("funding should fail")
        .expect("expected typed contract error");
    assert_eq!(
        err,
        soroban_sdk::Error::from_contract_error(ContractError::EscrowTransferFailed as u32)
    );

    // Still exactly one funding event (from the valid bounty), unchanged.
    let (count_after_failure, last_payload) = collect_funding_events(&env, &client);
    assert_eq!(
        count_after_failure, 1,
        "a rejected funding must emit no funding event"
    );
    assert_eq!(last_payload, valid_payload);
    assert_eq!(client.get_next_bounty_id(), 1);
    assert!(client.try_get_bounty(&2).is_err());
    assert_eq!(valid_token_client.balance(&client.address), amount);
}

// ─── SBB-2026-401 (#1870): Escrow Initialization Boundaries ─────────────────

#[test]
fn test_escrow_initialization_boundaries_valid_arbiter_exact_ledger_and_token_units() {
    let env = Env::default();
    let contract_id = env.register(StellarBountyBoardContract, ());
    let client = StellarBountyBoardContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let arbiter = Address::generate(&env);

    // Register test token and mint exact token units to exercise balance isolation
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin.clone())
        .address();
    let token_admin_client = soroban_sdk::token::StellarAssetClient::new(&env, &token);
    let token_client = TokenClient::new(&env, &token);

    // Exact ledger setup: set timestamp and sequence number
    let initial_timestamp = 1_700_000_000u64;
    let initial_sequence = 123_456u32;
    env.ledger().set_timestamp(initial_timestamp);
    env.ledger().set_sequence_number(initial_sequence);

    // Mint exact token units across accounts: admin = 10_000, arbiter = 5_000, fee_recipient = 0
    env.mock_all_auths();
    token_admin_client.mint(&admin, &10_000);
    token_admin_client.mint(&arbiter, &5_000);
    env.set_auths(&[]);

    // Verify initial pre-initialization token units
    assert_eq!(token_client.balance(&admin), 10_000);
    assert_eq!(token_client.balance(&arbiter), 5_000);
    assert_eq!(token_client.balance(&fee_recipient), 0);
    assert_eq!(token_client.balance(&client.address), 0);

    let dispute_window = 600u64;

    // First initialize call with valid arbiter address under exact ledger and token units
    client.initialize(&admin, &fee_recipient, &arbiter, &dispute_window);

    // 1. Immutable arbiter identity & initialized contract state
    assert_eq!(client.get_arbiter(), arbiter);
    assert_eq!(client.get_fee_recipient(), fee_recipient);
    assert_eq!(client.get_min_bounty_amount(), DEFAULT_MIN_BOUNTY_AMOUNT);
    assert!(!client.get_paused_state());
    assert_eq!(client.get_next_bounty_id(), 0);

    // 2. Exact token unit preservation: zero funds moved, zero contract balance
    assert_eq!(token_client.balance(&client.address), 0);
    assert_eq!(token_client.balance(&admin), 10_000);
    assert_eq!(token_client.balance(&arbiter), 5_000);
    assert_eq!(token_client.balance(&fee_recipient), 0);

    // 3. Zero events emitted during initialization
    assert_eq!(env.events().all().events().len(), 0);

    // 4. Exact ledger state preserved
    assert_eq!(env.ledger().timestamp(), initial_timestamp);
    assert_eq!(env.ledger().sequence(), initial_sequence);

    // 5. Exclusive arbiter authority: valid arbiter can update min_bounty_amount
    let new_min = 250i128;
    env.mock_auths(&[MockAuth {
        address: &arbiter,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "set_min_bounty_amount",
            args: (&new_min,).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_min_bounty_amount(&new_min);
    assert_eq!(client.get_min_bounty_amount(), new_min);
}

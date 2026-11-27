//! Regression coverage for contributor authorization on `dispute_bounty`.
//!
//! Asserts that `dispute_bounty` succeeds when signed by the legitimate contributor
//! and panics / is rejected with an authorization error when signed by any other role
//! (maintainer, arbiter, admin, outsider) or when the signature is missing.

use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Events, MockAuth, MockAuthInvoke},
    xdr::{ScErrorCode, ScErrorType},
    Address, Env, Error, FromVal, IntoVal, String,
};
use stellar_bounty_board::{
    BountyDisputed, BountyStatus, Error as ContractError, StellarBountyBoardContract,
    StellarBountyBoardContractClient,
};

#[contract]
struct PermissiveToken;

#[contractimpl]
impl PermissiveToken {
    pub fn transfer(env: Env, _from: Address, _to: Address, _amount: i128) {
        let key = symbol_short!("COUNT");
        let count = env.storage().instance().get::<_, u32>(&key).unwrap_or(0);
        env.storage().instance().set(&key, &(count + 1));
    }

    pub fn transfer_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&symbol_short!("COUNT"))
            .unwrap_or(0)
    }
}

#[soroban_sdk::contractclient(name = "PermissiveTokenClient")]
trait PermissiveTokenInterface {
    fn transfer(env: Env, from: Address, to: Address, amount: i128);
    fn transfer_count(env: Env) -> u32;
}

struct Fixture {
    env: Env,
    client: StellarBountyBoardContractClient<'static>,
    maintainer: Address,
    contributor: Address,
    arbiter: Address,
    admin: Address,
    token: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    let contract = env.register(StellarBountyBoardContract, ());
    let client = StellarBountyBoardContractClient::new(&env, &contract);
    let admin = Address::generate(&env);
    let maintainer = Address::generate(&env);
    let contributor = Address::generate(&env);
    let arbiter = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    client.initialize(&admin, &fee_recipient, &arbiter, &600);

    let token = env.register(PermissiveToken, ());

    Fixture {
        env,
        client,
        maintainer,
        contributor,
        arbiter,
        admin,
        token,
    }
}

fn create_submitted_bounty(f: &Fixture) -> u64 {
    let amount = 500i128;
    let repo = String::from_str(&f.env, "repo");
    let title = String::from_str(&f.env, "title");
    let deadline = f.env.ledger().timestamp() + 1_000;

    // 1. Create bounty as maintainer
    let create = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "create_bounty",
        args: (
            &f.maintainer,
            &f.token,
            &amount,
            &repo,
            &1u32,
            &title,
            &deadline,
            &0u32,
            &None::<u64>,
        )
            .into_val(&f.env),
        sub_invokes: &[],
    };
    f.env.mock_auths(&[MockAuth {
        address: &f.maintainer,
        invoke: &create,
    }]);
    let bounty_id = f.client.create_bounty(
        &f.maintainer,
        &f.token,
        &amount,
        &repo,
        &1,
        &title,
        &deadline,
        &0,
        &None,
    );

    // 2. Reserve bounty as contributor
    let reserve = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "reserve_bounty",
        args: (&bounty_id, &f.contributor).into_val(&f.env),
        sub_invokes: &[],
    };
    f.env.mock_auths(&[MockAuth {
        address: &f.contributor,
        invoke: &reserve,
    }]);
    f.client.reserve_bounty(&bounty_id, &f.contributor);

    // 3. Submit bounty as contributor
    let submit = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "submit_bounty",
        args: (&bounty_id, &f.contributor).into_val(&f.env),
        sub_invokes: &[],
    };
    f.env.mock_auths(&[MockAuth {
        address: &f.contributor,
        invoke: &submit,
    }]);
    f.client.submit_bounty(&bounty_id, &f.contributor);

    bounty_id
}

#[test]
fn only_the_contributor_can_dispute_a_bounty() {
    // ── 1. Correct caller path ────────────────────────────────────────────────
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let dispute_invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };

    f.env.mock_auths(&[MockAuth {
        address: &f.contributor,
        invoke: &dispute_invoke,
    }]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);

    // Verify BountyDisputed event was published
    let events = f.env.events().all().filter_by_contract(&f.client.address);
    let dispute_event = events
        .events()
        .last()
        .expect("dispute event should be emitted");
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &dispute_event.body;
    let t0 = soroban_sdk::Symbol::from_val(&f.env, &body.topics[0]);
    let t1 = soroban_sdk::Symbol::from_val(&f.env, &body.topics[1]);
    assert_eq!(t0, symbol_short!("Bounty"));
    assert_eq!(t1, symbol_short!("Dispt"));
    let event_payload = BountyDisputed::from_val(&f.env, &body.data);
    assert_eq!(
        event_payload,
        BountyDisputed {
            bounty_id,
            contributor: f.contributor.clone(),
            arbiter: f.arbiter.clone(),
            dispute_raised_at: f.env.ledger().timestamp(),
            deadline: f.env.ledger().timestamp() + 1_000,
        }
    );

    let bounty = f.client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Disputed);
    assert_eq!(bounty.dispute_raised_at, f.env.ledger().timestamp());
    assert_eq!(bounty.contributor, Some(f.contributor.clone()));

    // ── 2. Wrong signer cases (each incorrect role) ───────────────────────────
    // When someone else (maintainer, arbiter, admin, outsider) signs the
    // invocation on behalf of the contributor, the contract's
    // `contributor.require_auth()` must fail with an auth error.
    for role in ["maintainer", "arbiter", "admin", "outsider"] {
        let f = setup();
        let bounty_id = create_submitted_bounty(&f);

        let signer = match role {
            "maintainer" => f.maintainer.clone(),
            "arbiter" => f.arbiter.clone(),
            "admin" => f.admin.clone(),
            _ => Address::generate(&f.env),
        };

        let invoke = MockAuthInvoke {
            contract: &f.client.address,
            fn_name: "dispute_bounty",
            args: (&bounty_id, &f.arbiter).into_val(&f.env),
            sub_invokes: &[],
        };

        f.env.mock_auths(&[MockAuth {
            address: &signer,
            invoke: &invoke,
        }]);

        let result = f.client.try_dispute_bounty(&bounty_id, &f.arbiter);
        let expected = Error::from((ScErrorType::Context, ScErrorCode::InvalidAction));
        assert_eq!(
            result,
            Err(Ok(expected)),
            "{role} must not be allowed to dispute bounty on behalf of contributor"
        );

        // State must remain Submitted and not disputed
        let bounty = f.client.get_bounty(&bounty_id);
        assert_eq!(bounty.status, BountyStatus::Submitted);
        assert_eq!(bounty.dispute_raised_at, 0);

        // Assert that calling dispute_bounty directly panics for this incorrect role
        let panic_result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            f.client.dispute_bounty(&bounty_id, &f.arbiter);
        }));
        assert!(
            panic_result.is_err(),
            "{role} calling dispute_bounty directly must panic with authorization error"
        );
    }

    // ── 3. Missing signer case (no auth provided) ─────────────────────────────
    {
        let f = setup();
        let bounty_id = create_submitted_bounty(&f);

        f.env.mock_auths(&[]);

        let result = f.client.try_dispute_bounty(&bounty_id, &f.arbiter);
        let expected = Error::from((ScErrorType::Context, ScErrorCode::InvalidAction));
        assert_eq!(
            result,
            Err(Ok(expected)),
            "unauthenticated call must not dispute bounty"
        );

        let bounty = f.client.get_bounty(&bounty_id);
        assert_eq!(bounty.status, BountyStatus::Submitted);
        assert_eq!(bounty.dispute_raised_at, 0);

        // Assert that calling dispute_bounty directly panics with no auth
        let panic_result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            f.client.dispute_bounty(&bounty_id, &f.arbiter);
        }));
        assert!(
            panic_result.is_err(),
            "unauthenticated dispute_bounty call must panic"
        );
    }
}

#[test]
#[should_panic]
fn dispute_bounty_signed_by_maintainer_panics() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };

    f.env.mock_auths(&[MockAuth {
        address: &f.maintainer,
        invoke: &invoke,
    }]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);
}

#[test]
#[should_panic]
fn dispute_bounty_signed_by_arbiter_panics() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };

    f.env.mock_auths(&[MockAuth {
        address: &f.arbiter,
        invoke: &invoke,
    }]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);
}

#[test]
#[should_panic]
fn dispute_bounty_signed_by_admin_panics() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };

    f.env.mock_auths(&[MockAuth {
        address: &f.admin,
        invoke: &invoke,
    }]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);
}

#[test]
#[should_panic]
fn dispute_bounty_signed_by_outsider_panics() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let outsider = Address::generate(&f.env);
    let invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };

    f.env.mock_auths(&[MockAuth {
        address: &outsider,
        invoke: &invoke,
    }]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);
}

#[test]
#[should_panic]
fn dispute_bounty_unauthenticated_panics() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    f.env.mock_auths(&[]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);
}

/// Returns the number of `transfer` calls observed by the permissive token.
fn token_transfer_count(f: &Fixture) -> u32 {
    let token_client = PermissiveTokenClient::new(&f.env, &f.token);
    token_client.transfer_count()
}

/// Disputing at the last eligible ledger timestamp (`deadline`) must succeed,
/// commit exactly one `Disputed` state, emit exactly one `BountyDisputed` event
/// and leave token balances untouched (no transfers occur on dispute).
#[test]
fn dispute_at_last_eligible_timestamp_succeeds() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let bounty = f.client.get_bounty(&bounty_id);
    let deadline = bounty.deadline;

    // Move the ledger to the last eligible timestamp for disputing.
    f.env.ledger().set_timestamp(deadline);

    let transfers_before = token_transfer_count(&f);

    let invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };
    f.env.mock_auths(&[MockAuth {
        address: &f.contributor,
        invoke: &invoke,
    }]);

    f.client.dispute_bounty(&bounty_id, &f.arbiter);

    // Exactly one dispute event, with the committed schema.
    let events = f.env.events().all().filter_by_contract(&f.client.address);
    let dispute_events: Vec<_> = events
        .events()
        .iter()
        .filter(|e| {
            let soroban_sdk::xdr::ContractEventBody::V0(body) = &e.body;
            body.topics.len() == 2
                && soroban_sdk::Symbol::from_val(&f.env, &body.topics[0]) == symbol_short!("Bounty")
                && soroban_sdk::Symbol::from_val(&f.env, &body.topics[1]) == symbol_short!("Dispt")
        })
        .collect();
    assert_eq!(dispute_events.len(), 1, "exactly one dispute event");

    let soroban_sdk::xdr::ContractEventBody::V0(body) = &dispute_events[0].body;
    let payload = BountyDisputed::from_val(&f.env, &body.data);
    assert_eq!(
        payload,
        BountyDisputed {
            bounty_id,
            contributor: f.contributor.clone(),
            arbiter: f.arbiter.clone(),
            dispute_raised_at: deadline,
            deadline,
        }
    );

    // Single valid disputed state.
    let bounty = f.client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Disputed);
    assert_eq!(bounty.dispute_raised_at, deadline);
    assert_eq!(bounty.contributor, Some(f.contributor.clone()));

    // Funds intact: dispute performs no token transfers.
    assert_eq!(token_transfer_count(&f), transfers_before);
}

/// Disputing one ledger timestamp after `deadline` must be rejected with
/// `BountyExpired`, leaving the bounty `Submitted`, emitting no dispute event
/// and leaving token balances untouched.
#[test]
fn dispute_after_deadline_is_rejected() {
    let f = setup();
    let bounty_id = create_submitted_bounty(&f);

    let bounty = f.client.get_bounty(&bounty_id);
    let deadline = bounty.deadline;

    // One ledger past the last eligible timestamp.
    f.env.ledger().set_timestamp(deadline + 1);

    let transfers_before = token_transfer_count(&f);

    let invoke = MockAuthInvoke {
        contract: &f.client.address,
        fn_name: "dispute_bounty",
        args: (&bounty_id, &f.arbiter).into_val(&f.env),
        sub_invokes: &[],
    };
    f.env.mock_auths(&[MockAuth {
        address: &f.contributor,
        invoke: &invoke,
    }]);

    let result = f.client.try_dispute_bounty(&bounty_id, &f.arbiter);
    assert_eq!(result, Err(Ok(ContractError::BountyExpired)));

    // No dispute event was emitted.
    let events = f.env.events().all().filter_by_contract(&f.client.address);
    let dispute_events = events
        .events()
        .iter()
        .filter(|e| {
            let soroban_sdk::xdr::ContractEventBody::V0(body) = &e.body;
            body.topics.len() == 2
                && soroban_sdk::Symbol::from_val(&f.env, &body.topics[0]) == symbol_short!("Bounty")
                && soroban_sdk::Symbol::from_val(&f.env, &body.topics[1]) == symbol_short!("Dispt")
        })
        .count();
    assert_eq!(dispute_events, 0, "no dispute event after deadline");

    // State remains Submitted and not disputed.
    let bounty = f.client.get_bounty(&bounty_id);
    assert_eq!(bounty.status, BountyStatus::Submitted);
    assert_eq!(bounty.dispute_raised_at, 0);

    // Funds intact.
    assert_eq!(token_transfer_count(&f), transfers_before);
}

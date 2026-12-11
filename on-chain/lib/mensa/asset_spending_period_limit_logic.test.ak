use aiken/interval
use cardano/address.{Script, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use mensa/asset_spending_period_limit_logic.{
  SpendingPeriodState, carried_state_valid, initial_state_valid, params_valid,
  period_end, register_state_valid, validate_withdraw,
}

const own_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const usd_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const usd_name = "USDCx"

const other_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const other_name = "OTHER"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const interval_ms = 1_000

const max_spend = 100

const wallet_token = "wallet"

fn usd(amount: Int) -> Assets {
  assets.from_asset(usd_policy, usd_name, amount)
}

fn other(amount: Int) -> Assets {
  assets.from_asset(other_policy, other_name, amount)
}

fn nft() -> Assets {
  assets.from_asset(wallet_policy, wallet_token, 1)
}

fn state(period: Int, acc_spend: Int) -> SpendingPeriodState {
  SpendingPeriodState { period, acc_spend }
}

fn state_data(s: SpendingPeriodState) -> Data {
  let d: Data = s
  d
}

/// A wallet UTxO: the NFT, 2 ADA, `value`, and the period state in the datum.
fn wallet_output(value: Assets, s: SpendingPeriodState) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: assets.merge(
      assets.merge(value, nft()),
      assets.from_lovelace(2_000_000),
    ),
    datum: InlineDatum(
      WalletDatum { spenders: [Pair(own_hash, state_data(s))], depositors: [] },
    ),
    reference_script: None,
  }
}

fn wallet_input(value: Assets, s: SpendingPeriodState) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: wallet_output(value, s),
  }
}

fn payee_output(value: Assets) -> Output {
  Output {
    address: from_verification_key(
      #"11111111111111111111111111111111111111111111111111111111",
    ),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

/// An output at the wallet address WITHOUT the NFT: not wallet funds.
fn decoy_output(value: Assets) -> Output {
  Output {
    address: from_script(wallet_policy),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn run(tx: Transaction) -> Bool {
  validate_withdraw(
    tx,
    Script(wallet_policy),
    wallet_token,
    own_hash,
    usd_policy,
    usd_name,
    interval_ms,
    max_spend,
  )
}

/// A spend of `spent` USDCx from a wallet holding `held`, paid to a payee, at
/// time `at`, moving the state from `current` to `next`.
fn pay(
  held: Int,
  spent: Int,
  at: Int,
  current: SpendingPeriodState,
  next: SpendingPeriodState,
) -> Bool {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(held), current)],
      outputs: [
        wallet_output(usd(held - spent), next),
        payee_output(usd(spent)),
      ],
      validity_range: interval.between(at, at),
    },
  )
}

// ------------------------------------------------------------ pure helpers

test initial_state_zero_valid() {
  initial_state_valid(state_data(state(0, 0)))
}

test initial_state_nonzero_period_rejected() fail {
  initial_state_valid(state_data(state(1000, 0)))
}

test initial_state_nonzero_spend_rejected() fail {
  initial_state_valid(state_data(state(0, 5)))
}

// ----------------------------------------------- adding or replacing the script

const new_hash = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

/// The wallet being updated: `own_hash` (the old script) is listed with `old`
/// in the input datum, and `new_hash` (its replacement) with `next` in the output.
fn replacement_tx(
  old: SpendingPeriodState,
  next: SpendingPeriodState,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(usd(100), old)],
    outputs: [
      Output {
        address: from_script(wallet_policy),
        value: assets.merge(
          assets.merge(usd(100), nft()),
          assets.from_lovelace(2_000_000),
        ),
        datum: InlineDatum(
          WalletDatum {
            spenders: [Pair(new_hash, state_data(next))],
            depositors: [],
          },
        ),
        reference_script: None,
      },
    ],
  }
}

fn register(
  previous: Option<ByteArray>,
  old: SpendingPeriodState,
  next: SpendingPeriodState,
) -> Bool {
  register_state_valid(
    state_data(next),
    previous,
    replacement_tx(old, next),
    Script(wallet_policy),
    wallet_token,
  )
}

test carried_state_equal_valid() {
  carried_state_valid(state_data(state(2000, 30)), state_data(state(2000, 30)))
}

test carried_state_lower_spend_rejected() fail {
  carried_state_valid(state_data(state(2000, 0)), state_data(state(2000, 30)))
}

test carried_state_other_period_rejected() fail {
  carried_state_valid(state_data(state(3000, 30)), state_data(state(2000, 30)))
}

test first_registration_needs_the_initial_state() {
  register(None, state(0, 0), state(0, 0))
}

test first_registration_with_spend_rejected() fail {
  register(None, state(2000, 30), state(2000, 30))
}

test replacement_keeps_what_was_spent() {
  register(Some(own_hash), state(2000, 30), state(2000, 30))
}

test replacement_cannot_hand_back_the_budget() fail {
  register(Some(own_hash), state(2000, 30), state(0, 0))
}

test replacement_cannot_hand_back_part_of_the_budget() fail {
  register(Some(own_hash), state(2000, 30), state(2000, 10))
}

test replacement_cannot_start_from_a_different_state() {
  // the state must be exactly the predecessor's, in either direction
  !register(Some(own_hash), state(2000, 30), state(2000, 31))
}

test replacement_naming_an_unlisted_predecessor_fails() fail {
  register(
    Some(#"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"),
    state(2000, 30),
    state(2000, 30),
  )
}

test params_ok() {
  params_valid(1_000, 100) && params_valid(1, 0)
}

test params_reject_zero_interval() fail {
  params_valid(0, 100)
}

test params_reject_negative_budget() fail {
  params_valid(1_000, -1)
}

test period_end_is_next_multiple() {
  and {
    period_end(0, 1_000) == 1_000,
    period_end(999, 1_000) == 1_000,
    period_end(1_000, 1_000) == 2_000,
    period_end(2_500, 1_000) == 3_000,
  }
}

// ------------------------------------------------------- cap, same period

test spend_exactly_at_cap_passes() {
  pay(500, 100, 1_500, state(0, 0), state(2_000, 100))
}

test spend_one_unit_over_cap_fails() fail {
  pay(500, 101, 1_500, state(0, 0), state(2_000, 101))
}

test two_payments_within_cap_pass() {
  // 60 already spent in this period, 40 more reaches the cap exactly.
  pay(500, 40, 1_500, state(2_000, 60), state(2_000, 100))
}

test second_payment_pushing_over_cap_fails() fail {
  // 60 + 41 = 101 > 100.
  pay(500, 41, 1_500, state(2_000, 60), state(2_000, 101))
}

test zero_spend_keeps_state() {
  pay(500, 0, 1_500, state(2_000, 60), state(2_000, 60))
}

// ------------------------------------------------------------- rollover

test rollover_resets_accumulator() {
  // Cap exhausted in period 2000; a new period (3000) may spend again.
  pay(500, 100, 2_500, state(2_000, 100), state(3_000, 100))
}

test rollover_cannot_carry_old_total() fail {
  // The new period's total must be this payment only, not 100 + 100.
  pay(500, 100, 2_500, state(2_000, 100), state(3_000, 200))
}

test rollover_still_enforces_cap() fail {
  pay(500, 101, 2_500, state(2_000, 100), state(3_000, 101))
}

test boundary_instant_belongs_to_next_period() {
  // [start, end): 2000 is in the period ending 3000.
  pay(500, 10, 2_000, state(2_000, 100), state(3_000, 10))
}

test backdated_range_rejected() fail {
  // State already in period 3000; a range in period 2000 goes backwards.
  pay(500, 1, 1_500, state(3_000, 0), state(2_000, 1))
}

test unstarted_period_zero_not_reusable() fail {
  // period 0 can never be charged: period_end(time) is always > 0, so a
  // transaction cannot keep state(0, _) and skip accounting.
  pay(500, 50, 1_500, state(0, 0), state(0, 50))
}

// ------------------------------------------------------- validity range

test range_straddling_boundary_rejected() fail {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(450), state(2_000, 50)),
        payee_output(usd(50)),
      ],
      validity_range: interval.between(1_500, 2_500),
    },
  )
}

test range_ending_on_boundary_rejected() fail {
  // between() has an inclusive upper bound; 2000 is already the next period.
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(450), state(2_000, 50)),
        payee_output(usd(50)),
      ],
      validity_range: interval.between(1_500, 2_000),
    },
  )
}

test range_inside_one_period_passes() {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(450), state(2_000, 50)),
        payee_output(usd(50)),
      ],
      validity_range: interval.between(1_100, 1_900),
    },
  )
}

test missing_lower_bound_rejected() fail {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(450), state(2_000, 50)),
        payee_output(usd(50)),
      ],
      validity_range: interval.before(1_900),
    },
  )
}

test missing_upper_bound_rejected() fail {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(450), state(2_000, 50)),
        payee_output(usd(50)),
      ],
      validity_range: interval.after(1_100),
    },
  )
}

// --------------------------------------------- outputs, change and decoys

test payment_split_across_outputs_counted_in_full() fail {
  // 60 + 60 leave the wallet; recording only 60 as spent is rejected.
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(380), state(2_000, 60)),
        payee_output(usd(60)),
        payee_output(usd(60)),
      ],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

test payment_split_across_outputs_over_cap_fails() fail {
  // 60 + 60 = 120 > 100, recorded honestly.
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(380), state(2_000, 120)),
        payee_output(usd(60)),
        payee_output(usd(60)),
      ],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

test payment_split_across_outputs_within_cap_passes() {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [
        wallet_output(usd(420), state(2_000, 80)),
        payee_output(usd(40)),
        payee_output(usd(40)),
      ],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

test change_returned_to_wallet_not_counted() {
  // 500 in, 450 back as change, 50 paid: spend is 50.
  pay(500, 50, 1_500, state(0, 0), state(2_000, 50))
}

test decoy_output_at_wallet_address_does_not_hide_spend() fail {
  // 150 leaves the NFT-bearing wallet output; a NFT-less output at the same
  // address must not count as returned funds. True spend 150 > 100.
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(150), state(0, 0))],
      outputs: [wallet_output(usd(0), state(2_000, 0)), decoy_output(usd(150))],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

test wallet_gaining_asset_rejected() fail {
  // A negative outflow must not lower the accumulator.
  pay(500, -10, 1_500, state(2_000, 60), state(2_000, 50))
}

// ------------------------------------------------------ other assets

test other_token_movement_not_counted() {
  // 400 OTHER leaves, USDCx untouched: spend 0, accumulator unchanged.
  run(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(assets.merge(usd(100), other(500)), state(2_000, 30)),
      ],
      outputs: [
        wallet_output(assets.merge(usd(100), other(100)), state(2_000, 30)),
        payee_output(other(400)),
      ],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

test other_token_in_same_tx_does_not_change_usd_count() fail {
  // USDCx 50 leaves together with OTHER tokens; recording 0 is rejected.
  run(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(assets.merge(usd(100), other(500)), state(2_000, 0)),
      ],
      outputs: [
        wallet_output(assets.merge(usd(50), other(100)), state(2_000, 0)),
        payee_output(assets.merge(usd(50), other(400))),
      ],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

test same_name_different_policy_not_counted() {
  // A token named USDCx under another policy is a different asset.
  let fake = assets.from_asset(other_policy, usd_name, 300)
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(fake, state(2_000, 0))],
      outputs: [wallet_output(assets.zero, state(2_000, 0)), payee_output(fake)],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

// ------------------------------------------------------- state tampering

test accumulator_reset_rejected() fail {
  // 60 already spent; paying 30 more but writing back 0 is a reset.
  pay(500, 30, 1_500, state(2_000, 60), state(2_000, 0))
}

test accumulator_under_reported_rejected() fail {
  pay(500, 30, 1_500, state(2_000, 60), state(2_000, 70))
}

test accumulator_over_reported_rejected() fail {
  pay(500, 30, 1_500, state(2_000, 60), state(2_000, 100))
}

test next_period_wrong_rejected() fail {
  pay(500, 30, 1_500, state(2_000, 60), state(3_000, 90))
}

test missing_state_in_output_rejected() fail {
  run(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(2_000, 0))],
      outputs: [
        Output {
          address: from_script(wallet_policy),
          value: assets.merge(usd(450), nft()),
          datum: InlineDatum(WalletDatum { spenders: [], depositors: [] }),
          reference_script: None,
        },
        payee_output(usd(50)),
      ],
      validity_range: interval.between(1_500, 1_500),
    },
  )
}

// ------------------------------------------------------------- params

test invalid_params_reject_validation() fail {
  validate_withdraw(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(500), state(0, 0))],
      outputs: [wallet_output(usd(500), state(2_000, 0))],
      validity_range: interval.between(1_500, 1_500),
    },
    Script(wallet_policy),
    wallet_token,
    own_hash,
    usd_policy,
    usd_name,
    0,
    max_spend,
  )
}

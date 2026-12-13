use aiken/interval
use cardano/address.{
  Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use mensa/plan_fee_logic.{
  PlanState, initial_state_valid, params_valid, validate_withdraw,
}

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const usd_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const usd_name = "USDCx"

const wallet_token = "wallet"

const own_hash = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const treasury_key = #"22222222222222222222222222222222222222222222222222222222"

const payee_key = #"11111111111111111111111111111111111111111111111111111111"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

/// 10 bps = 0.1%.
const bps = 10

/// 149 units with 6 decimals.
const monthly = 149_000_000

/// 30 days.
const month = 2_592_000_000

const now = 1_800_000_000_000

const hour = 3_600_000

fn usd(amount: Int) -> Assets {
  assets.from_asset(usd_policy, usd_name, amount)
}

fn wallet_output(amount: Int, paid_until: Int) -> Output {
  let state: Data = PlanState { paid_until }
  Output {
    address: from_script(wallet_policy),
    value: assets.merge(
      assets.merge(
        usd(amount),
        assets.from_asset(wallet_policy, wallet_token, 1),
      ),
      assets.from_lovelace(2_000_000),
    ),
    datum: InlineDatum(
      WalletDatum { spenders: [Pair(own_hash, state)], depositors: [] },
    ),
    reference_script: None,
  }
}

fn at_key(key: ByteArray, amount: Int) -> Output {
  Output {
    address: from_verification_key(key),
    value: usd(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

/// The wallet holds 1000, pays `amount` and a `fee`; the state goes from
/// `before` to `after`. The range is one hour from `now`.
fn payment(amount: Int, fee: Int, before: Int, after: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: OutputReference {
          transaction_id: tx_id,
          output_index: 0,
        },
        output: wallet_output(1_000_000_000, before),
      },
    ],
    outputs: [
      wallet_output(1_000_000_000 - amount - fee, after),
      at_key(payee_key, amount),
      at_key(treasury_key, fee),
    ],
    validity_range: interval.between(now, now + hour),
  }
}

fn run(tx: Transaction) -> Bool {
  validate_withdraw(
    tx,
    Script(wallet_policy),
    wallet_token,
    own_hash,
    VerificationKey(treasury_key),
    usd_policy,
    usd_name,
    bps,
    monthly,
    month,
  )
}

test a_new_wallet_starts_unpaid() {
  let zero: Data = PlanState { paid_until: 0 }
  initial_state_valid(zero)
}

test a_new_wallet_cannot_start_prepaid() {
  let prepaid: Data = PlanState { paid_until: now + month }
  !initial_state_valid(prepaid)
}

test params_accept_the_business_plan() {
  params_valid(bps, monthly, month)
}

test params_reject_nonsense() {
  !params_valid(0, monthly, month) && !params_valid(10_000, monthly, month) && !params_valid(
    bps,
    0,
    month,
  ) && !params_valid(bps, monthly, 0)
}

// 0.1% of 100 is 0.1, so the first payment of a period owes 149.1.
test first_payment_pays_the_month_and_the_percentage() {
  run(payment(100_000_000, 149_100_000, 0, now + month))
}

test first_payment_one_unit_short_fails() {
  !run(payment(100_000_000, 149_099_999, 0, now + month))
}

test first_payment_without_the_monthly_charge_fails() {
  !run(payment(100_000_000, 100_000, 0, now + month))
}

test a_tiny_first_payment_still_owes_the_month() {
  !run(payment(100, 148_999_999, 0, now + month)) && run(
    payment(100, 149_000_000, 0, now + month),
  )
}

test within_a_paid_period_only_the_percentage_is_owed() {
  run(payment(100_000_000, 100_000, now + month, now + month))
}

test within_a_paid_period_the_percentage_is_still_owed() {
  !run(payment(100_000_000, 99_999, now + month, now + month))
}

test within_a_paid_period_the_date_cannot_move() {
  !run(payment(100_000_000, 100_000, now + month, now + month + 1))
}

test a_range_ending_after_the_paid_period_owes_the_month_again() {
  let until = now + hour - 1
  !run(payment(100_000_000, 100_000, until, until)) && run(
    payment(100_000_000, 149_100_000, until, now + month),
  )
}

test paying_without_recording_the_new_period_fails() {
  !run(payment(100_000_000, 149_100_000, 0, 0))
}

test the_new_period_cannot_run_longer_than_one_month() {
  !run(payment(100_000_000, 149_100_000, 0, now + month + 1))
}

test the_new_period_cannot_be_cut_short() {
  !run(payment(100_000_000, 149_100_000, 0, now + hour))
}

test the_new_period_allows_rounding_down() {
  run(payment(100_000_000, 149_100_000, 0, now + month - 1_000))
}

test a_spend_with_an_open_end_is_refused() fail {
  let tx = Transaction {
    ..payment(100_000_000, 149_100_000, 0, now + month),
    validity_range: interval.after(now),
  }
  run(tx)
}

test a_spend_that_moves_no_token_leaves_the_state_alone() {
  run(payment(0, 0, now + month, now + month)) && !run(
    payment(0, 0, 0, now + month),
  )
}

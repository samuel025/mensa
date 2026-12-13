use aiken/collection/list
use cardano/address.{Address, Script, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use mensa/virtual_account_logic.{sweep_allowed}

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const account_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const other_account =
  #"99999999999999999999999999999999999999999999999999999999"

const usd_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const other_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const treasury_key = #"22222222222222222222222222222222222222222222222222222222"

const sweeper = #"11111111111111111111111111111111111111111111111111111111"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

fn usd(amount: Int) -> Assets {
  assets.from_asset(usd_policy, "USDCx", amount)
}

fn ada(amount: Int) -> Assets {
  assets.from_lovelace(amount)
}

fn utxo(address: Address, value: Assets) -> Output {
  Output { address, value, datum: NoDatum, reference_script: None }
}

fn desk(value: Assets) -> Output {
  utxo(
    from_script(wallet_policy),
    assets.merge(value, assets.from_asset(wallet_policy, "wallet", 1)),
  )
}

fn key(hash: ByteArray, value: Assets) -> Output {
  utxo(from_verification_key(hash), value)
}

fn account(value: Assets) -> Output {
  utxo(from_script(account_hash), value)
}

fn input_of(o: Output, index: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: tx_id,
      output_index: index,
    },
    output: o,
  }
}

fn check(inputs: List<Output>, outputs: List<Output>) -> Bool {
  sweep_allowed(
    Transaction {
      ..placeholder,
      inputs: list.indexed_map(inputs, fn(n, o) { input_of(o, n) }),
      outputs,
    },
    Script(account_hash),
    Script(wallet_policy),
    "wallet",
    address.VerificationKey(treasury_key),
    usd_policy,
    "USDCx",
    50,
  )
}

// A payment of 100.000000 that arrived with 1.2 ADA.
fn paid() -> Output {
  account(assets.merge(usd(100_000_000), ada(1_200_000)))
}

fn before() -> Output {
  desk(assets.merge(usd(10), ada(5_000_000)))
}

fn after(money: Int, lovelace: Int) -> Output {
  desk(assets.merge(usd(10 + money), ada(lovelace)))
}

fn fee(amount: Int) -> Output {
  key(treasury_key, assets.merge(usd(amount), ada(1_200_000)))
}

test sweep_into_the_desk_less_the_fee() {
  check([before(), paid()], [after(99_500_000, 5_000_000), fee(500_000)])
}

test sweeper_cannot_keep_any_of_the_money() fail {
  check(
    [before(), paid()],
    [after(99_499_999, 5_000_000), fee(500_000), key(sweeper, usd(1))],
  )
}

test sweep_without_the_fee_is_refused() {
  !check([before(), paid()], [after(100_000_000, 5_000_000)])
}

test money_sent_elsewhere_is_refused() {
  !check([before(), paid()], [before(), key(sweeper, usd(100_000_000))])
}

test more_than_the_fee_cannot_go_to_the_treasury() {
  !check([before(), paid()], [after(90_000_000, 5_000_000), fee(10_000_000)])
}

test a_sweep_without_the_desk_is_refused() fail {
  check([paid()], [key(sweeper, usd(100_000_000))])
}

test the_collector_may_bring_their_own_money_and_take_it_back() {
  check(
    [before(), paid(), key(sweeper, usd(100_000_000))],
    [
      after(99_500_000, 5_000_000), fee(500_000),
      key(sweeper, usd(100_000_000)),
    ],
  )
}

test the_collectors_money_does_not_cover_a_shortfall() {
  !check(
    [before(), paid(), key(sweeper, usd(100_000_000))],
    [before(), fee(500_000), key(sweeper, usd(199_500_000))],
  )
}

test two_accounts_cannot_share_one_payment_to_the_desk() {
  !check(
    [before(), paid(), utxo(from_script(other_account), usd(100_000_000))],
    [after(99_500_000, 5_000_000), fee(500_000)],
  )
}

test another_token_must_reach_the_desk() {
  let junk = assets.from_asset(other_policy, "EUR", 7)
  !check(
    [before(), account(assets.merge(junk, ada(1_200_000)))],
    [after(0, 5_000_000), key(sweeper, junk)],
  )
}

test ada_above_the_allowance_must_reach_the_desk() {
  !check([before(), account(ada(10_000_000))], [after(0, 5_000_000)])
}

test ada_above_the_allowance_reaching_the_desk_is_fine() {
  check([before(), account(ada(10_000_000))], [after(0, 13_000_000)])
}

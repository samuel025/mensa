use cardano/address.{
  Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use mensa/treasury_fee_logic.{fee_sufficient, params_valid, treasury_received}

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const usd_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const usd_name = "USDCx"

const other_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const wallet_token = "wallet"

const treasury_key = #"22222222222222222222222222222222222222222222222222222222"

const payee_key = #"11111111111111111111111111111111111111111111111111111111"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

fn usd(amount: Int) -> Assets {
  assets.from_asset(usd_policy, usd_name, amount)
}

fn nft() -> Assets {
  assets.from_asset(wallet_policy, wallet_token, 1)
}

fn wallet_utxo(value: Assets) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: assets.merge(
      assets.merge(value, nft()),
      assets.from_lovelace(2_000_000),
    ),
    datum: InlineDatum(WalletDatum { spenders: [], depositors: [] }),
    reference_script: None,
  }
}

fn at_key(key: ByteArray, value: Assets) -> Output {
  Output {
    address: from_verification_key(key),
    value,
    datum: NoDatum,
    reference_script: None,
  }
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

/// Wallet holds 1000, pays `amount` to the payee and `fee` to the treasury.
fn payment(amount: Int, fee: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [
      wallet_utxo(usd(1_000_000_000 - amount - fee)),
      at_key(payee_key, usd(amount)),
      at_key(treasury_key, usd(fee)),
    ],
  }
}

fn run(tx: Transaction, bps: Int) -> Bool {
  fee_sufficient(
    tx,
    Script(wallet_policy),
    wallet_token,
    VerificationKey(treasury_key),
    usd_policy,
    usd_name,
    bps,
  )
}

test params_accept_sane_fee() {
  params_valid(50) && params_valid(1) && params_valid(9_999)
}

test params_reject_zero_negative_and_full() {
  !params_valid(0) && !params_valid(-1) && !params_valid(10_000)
}

test exact_fee_passes() {
  run(payment(50_000_000, 250_000), 50)
}

test larger_fee_passes() {
  run(payment(50_000_000, 900_000), 50)
}

test one_unit_short_fails() {
  !run(payment(50_000_000, 249_999), 50)
}

test missing_fee_output_fails() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [wallet_utxo(usd(950_000_000)), at_key(payee_key, usd(50_000_000))],
  }
  !run(tx, 50)
}

test rounding_is_floor_so_tiny_payment_owes_nothing() {
  // 100 units at 50 bps is 0.5, which floors to 0.
  run(payment(100, 0), 50)
}

test rounding_boundary_just_over_needs_one() {
  // 200 units at 50 bps is exactly 1.
  !run(payment(200, 0), 50) && run(payment(200, 1), 50)
}

test fee_paid_from_treasury_own_input_does_not_count() {
  // The treasury brings 5 in and takes 5 back out: net zero, no fee paid.
  let tx = Transaction {
    ..placeholder,
    inputs: [
      input_of(wallet_utxo(usd(1_000_000_000)), 0),
      input_of(at_key(treasury_key, usd(5_000_000)), 1),
    ],
    outputs: [
      wallet_utxo(usd(950_000_000)),
      at_key(payee_key, usd(50_000_000)),
      at_key(treasury_key, usd(5_000_000)),
    ],
  }
  treasury_received(tx, VerificationKey(treasury_key), usd_policy, usd_name) == 0 && !run(
    tx,
    50,
  )
}

test splitting_the_payment_across_payees_still_owes_the_fee() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [
      wallet_utxo(usd(949_750_000)),
      at_key(payee_key, usd(25_000_000)),
      at_key(payee_key, usd(25_000_000)),
      at_key(treasury_key, usd(250_000)),
    ],
  }
  run(tx, 50) && !run(
    Transaction {
      ..tx,
      outputs: [
        wallet_utxo(usd(950_000_000)),
        at_key(payee_key, usd(25_000_000)),
        at_key(payee_key, usd(25_000_000)),
      ],
    },
    50,
  )
}

test other_assets_do_not_count_as_fee() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [
      wallet_utxo(usd(950_000_000)),
      at_key(payee_key, usd(50_000_000)),
      at_key(treasury_key, assets.from_asset(other_policy, "OTHER", 999_999)),
    ],
  }
  !run(tx, 50)
}

test spend_that_moves_no_token_owes_no_fee() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [wallet_utxo(usd(1_000_000_000))],
  }
  run(tx, 50)
}

test a_decoy_output_at_the_wallet_address_does_not_hide_spend() {
  // Tokens sent to the wallet address WITHOUT the NFT are not wallet funds.
  let decoy = Output {
    address: from_script(wallet_policy),
    value: usd(50_000_000),
    datum: NoDatum,
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [wallet_utxo(usd(950_000_000)), decoy],
  }
  !run(tx, 50)
}

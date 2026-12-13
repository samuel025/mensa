use cardano/address.{
  Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use mensa/collection_fee_logic.{fee_sufficient}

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

const owner = #"33333333333333333333333333333333333333333333333333333333"

const stranger = #"44444444444444444444444444444444444444444444444444444444"

/// The wallet holds 1000 and receives `received`; the treasury gets `fee`.
fn deposit(received: Int, fee: Int, signers: List<ByteArray>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input_of(wallet_utxo(usd(1_000_000_000)), 0)],
    outputs: [
      wallet_utxo(usd(1_000_000_000 + received)),
      at_key(treasury_key, usd(fee)),
    ],
    extra_signatories: signers,
  }
}

fn run(tx: Transaction) -> Bool {
  fee_sufficient(
    tx,
    Script(wallet_policy),
    wallet_token,
    VerificationKey(treasury_key),
    usd_policy,
    usd_name,
    50,
    [owner],
  )
}

// 0.5% of the 1000 sent is 5: the desk gets 995.
test a_collected_payment_pays_its_share() {
  run(deposit(995_000_000, 5_000_000, []))
}

test one_unit_short_fails() {
  !run(deposit(995_000_001, 4_999_999, []))
}

test a_collected_payment_with_no_fee_fails() {
  !run(deposit(1_000_000_000, 0, []))
}

test a_stranger_signing_changes_nothing() {
  !run(deposit(1_000_000_000, 0, [stranger]))
}

test an_owner_tops_up_free() {
  run(deposit(1_000_000_000, 0, [owner]))
}

test an_owner_among_other_signers_is_still_free() {
  run(deposit(1_000_000_000, 0, [stranger, owner]))
}

test a_deposit_of_none_of_the_asset_owes_nothing() {
  run(deposit(0, 0, []))
}

test a_tiny_deposit_rounds_to_no_fee() {
  run(deposit(199, 0, [])) && !run(deposit(200, 0, []))
}

test the_treasury_cannot_pay_itself() {
  let tx = deposit(1_000_000_000, 5_000_000, [])
  !run(
    Transaction {
      ..tx,
      inputs: [
        input_of(wallet_utxo(usd(1_000_000_000)), 0),
        input_of(at_key(treasury_key, usd(5_000_000)), 1),
      ],
    },
  )
}

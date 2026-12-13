//// One address per order, for buyers who just send money. Parameterized by the
//// desk and an `account_id`, so every order has its own address that anyone can
//// recompute. Spending needs no key: the rule is where the money goes.
//// Logic: `mensa/virtual_account_logic`.

use aiken/primitive/bytearray
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction} as transaction
use mensa/virtual_account_logic.{sweep_allowed}

validator virtual_account(
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
  account_id: ByteArray,
) {
  // No datum: a plain send from any wallet must be collectable.
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(input) = transaction.find_input(self.inputs, own)
    bytearray.length(account_id) > 0 && sweep_allowed(
      self,
      input.output.address.payment_credential,
      wallet,
      wallet_token_name,
      treasury,
      asset_policy,
      asset_name,
      fee_bps,
    )
  }

  else(_) {
    fail
  }
}

//// A virtual account: an address for one order, whose money can only move into
//// one desk's wallet, less the collection fee. Anyone may move it, and doing so
//// gives them no claim on it.
////
//// New work for Mensa.

use aiken/collection/list
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Output, Transaction}
use mensa/treasury_fee_logic.{treasury_received}

/// The most ADA of an account that need not reach the desk. A payment arrives
/// with about this much ADA on it, which pays for the fee output.
pub const lovelace_allowance = 2_000_000

/// With `held` the account's money of the desk's currency and `fee` its
/// `fee_bps` share rounded down, the transaction must:
/// - add at least `held - fee` of it to the desk, and pay the treasury `fee`;
/// - add every other token in the account to the desk, and its ADA less the
///   allowance;
/// - spend no other script than the desk, so one payment to the desk cannot
///   settle two accounts. Ordinary wallets may add inputs: the desk and the
///   treasury still receive all of `held`, so nobody gets more than they bring.
pub fn sweep_allowed(
  self: Transaction,
  account: Credential,
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
) -> Bool {
  expect Script(wallet_policy) = wallet
  let is_desk = fn(o: Output) {
    o.address.payment_credential == wallet && assets.quantity_of(
      o.value,
      wallet_policy,
      wallet_token_name,
    ) == 1
  }
  expect Some(desk_in) = list.find(self.inputs, fn(i) { is_desk(i.output) })
  expect Some(desk_out) = list.find(self.outputs, is_desk)

  let others_are_plain = list.all(
    self.inputs,
    fn(i) {
      let from = i.output.address.payment_credential
      if from == account || is_desk(i.output) {
        True
      } else {
        when from is {
          VerificationKey(_) -> True
          Script(_) -> False
        }
      }
    },
  )

  let held: Assets = list.foldl(
    self.inputs,
    assets.zero,
    fn(i, acc) {
      if i.output.address.payment_credential == account {
        assets.merge(acc, i.output.value)
      } else {
        acc
      }
    },
  )
  let money = assets.quantity_of(held, asset_policy, asset_name)
  let fee = money * fee_bps / 10_000
  let gain = fn(policy, name) {
    assets.quantity_of(desk_out.value, policy, name) - assets.quantity_of(
      desk_in.output.value,
      policy,
      name,
    )
  }

  let all_tokens_arrive = list.all(
    assets.flatten(held),
    fn(token) {
      let (policy, name, quantity) = token
      let owed = if policy == assets.ada_policy_id {
        quantity - lovelace_allowance
      } else if policy == asset_policy && name == asset_name {
        quantity - fee
      } else {
        quantity
      }
      gain(policy, name) >= owed
    },
  )

  others_are_plain && all_tokens_arrive && treasury_received(
    self,
    treasury,
    asset_policy,
    asset_name,
  ) >= fee
}

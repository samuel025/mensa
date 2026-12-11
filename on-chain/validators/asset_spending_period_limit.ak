//// Smart wallet delegated script: caps the outflow of one native asset
//// (USDCx, USDM, ...) per fixed period. Logic and attribution:
//// `mensa/asset_spending_period_limit_logic`.

use aiken/crypto.{ScriptHash}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use mensa/asset_spending_period_limit_logic.{
  params_valid, register_state_valid, validate_withdraw,
}

validator asset_spending_period_limit(
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
  interval: Int,
  max_spend: Int,
  previous: Option<ScriptHash>,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) {
        params_valid(interval, max_spend) && register_state_valid(
          d,
          previous,
          self,
          wallet,
          wallet_token_name,
        )
      },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      asset_policy,
      asset_name,
      interval,
      max_spend,
    )
  }

  else(_) {
    fail
  }
}

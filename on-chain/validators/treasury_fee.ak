//// Smart wallet delegated script: every payment of `asset` out of the wallet
//// must carry a fee of at least `fee_bps` basis points to `treasury`.
//// Stateless (`Data = 0`). Logic: `mensa/treasury_fee_logic`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use mensa/treasury_fee_logic.{fee_sufficient, params_valid}

validator treasury_fee(
  wallet: Credential,
  wallet_token_name: AssetName,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) { params_valid(fee_bps) && withdrawal.stateless_data_valid(d) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(t) {
        fee_sufficient(
          t,
          wallet,
          wallet_token_name,
          treasury,
          asset_policy,
          asset_name,
          fee_bps,
        )
      },
    )
  }

  else(_) {
    fail
  }
}

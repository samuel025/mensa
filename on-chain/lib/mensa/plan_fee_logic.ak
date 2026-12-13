//// Smart wallet: stateful `plan_fee` withdrawal script, the fee rule of a
//// Business desk.
////
//// Every spend that moves the payment asset out of the wallet must pay the
//// treasury `fee_bps` basis points of what goes to everyone else, and the
//// first such spend of each paid period must also pay `monthly_fee` and record
//// when the period it paid for ends. A period with no payments costs nothing.
////
//// New work for Mensa. The state-in-the-wallet-datum design is the library's;
//// the outflow and treasury arithmetic are shared with the other Mensa rules.

use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use mensa/asset_spending_period_limit_logic.{net_outflow}
use mensa/treasury_fee_logic.{treasury_received}

/// Mutable state kept in the wallet datum: the POSIX ms time until which the
/// monthly charge has been paid. `0` means it has never been paid.
pub type PlanState {
  paid_until: Int,
}

/// How far short of `lower + period_ms` a new `paid_until` may fall. Room for
/// the builder's rounding to slots, too little to bring the next charge forward
/// in any way that matters.
pub const rounding_slack_ms = 120_000

/// A wallet adding this rule has paid for nothing yet.
pub fn initial_state_valid(data: Data) -> Bool {
  expect state: PlanState = data
  state.paid_until == 0
}

pub fn params_valid(fee_bps: Int, monthly_fee: Int, period_ms: Int) -> Bool {
  and {
    fee_bps > 0,
    fee_bps < 10_000,
    monthly_fee > 0,
    period_ms > rounding_slack_ms,
  }
}

/// Validate one `Spend`.
///
/// A spend that does not move the asset out owes nothing and leaves the state
/// alone. Otherwise, if the whole validity range falls before `paid_until`, only
/// the percentage is owed and the state stays. If it does not, the monthly
/// charge is owed too and `paid_until` moves to one period after the start of
/// the range, which the ledger guarantees is not in the future.
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  treasury: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  fee_bps: Int,
  monthly_fee: Int,
  period_ms: Int,
) -> Bool {
  expect current: PlanState = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect next: PlanState = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect params_valid(fee_bps, monthly_fee, period_ms)
  let spent = net_outflow(
    self,
    wallet,
    wallet_token_name,
    asset_policy,
    asset_name,
  )
  if spent <= 0 {
    next.paid_until == current.paid_until
  } else {
    expect Finite(lower) = self.validity_range.lower_bound.bound_type
    expect Finite(upper) = self.validity_range.upper_bound.bound_type
    let covered = if self.validity_range.upper_bound.is_inclusive {
      upper < current.paid_until
    } else {
      upper <= current.paid_until
    }
    let due = if covered {
      0
    } else {
      monthly_fee
    }
    let state_ok = if covered {
      next.paid_until == current.paid_until
    } else {
      next.paid_until <= lower + period_ms && next.paid_until >= lower + period_ms - rounding_slack_ms
    }
    let fee = treasury_received(self, treasury, asset_policy, asset_name)
    let amount = spent - fee
    and {
      state_ok,
      fee >= due,
      ( fee - due + 1 ) * 10_000 > amount * fee_bps,
    }
  }
}

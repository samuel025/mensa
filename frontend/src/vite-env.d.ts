/// <reference types="vite/client" />

declare const __INDEXER_URL__: string;

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_CHAIN_URL?: string;
  readonly VITE_CHAIN_KEY?: string;
  readonly VITE_PROVIDER?: string;
  readonly VITE_PROVIDER_KEY?: string;
  readonly VITE_WALLET_ADDRESS?: string;
  readonly VITE_TREASURY_ADDRESS?: string;
  readonly VITE_ASSET_UNIT?: string;
  readonly VITE_FEE_BPS?: string;
}

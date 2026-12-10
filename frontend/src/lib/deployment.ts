import type { DeploymentRecord } from "@mensa/deploy/record";

// The preprod deployment record is committed (it holds no secrets), so the app
// can find the desk without any setup. Absent file means "not deployed": the
// app falls back to the VITE_* settings and the builder stays off.
const found = import.meta.glob("../../../deployments/preprod.json", { eager: true, import: "default" }) as Record<string, DeploymentRecord>;

export const deployment: DeploymentRecord | null = Object.values(found)[0] ?? null;

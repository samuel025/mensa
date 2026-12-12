import { describe, expect, it } from "vitest";

import { DEPLOY_STEPS, stepOf } from "./browserDeploy";

describe("stepOf", () => {
  it("maps what the deploy reports onto the steps a person sees, in order", () => {
    const said = [
      "setting coins aside",
      "creating the Settings output",
      "deploying reference scripts, batch 1 of 3",
      "deploying reference scripts, batch 2 of 3",
      "deploying reference scripts, batch 3 of 3",
      "minting the wallet",
      "depositing into the wallet",
    ];
    expect(said.map(stepOf)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(DEPLOY_STEPS).toHaveLength(7);
  });
  it("ignores messages it does not know", () => expect(stepOf("something else")).toBeNull());
});

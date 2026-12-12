import { describe, expect, it } from "vitest";

import { deploySteps, stepOf } from "./browserDeploy";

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
    expect(said.map((m) => stepOf(m))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(deploySteps()).toHaveLength(7);
  });
  it("makes room for setting up a shared administrator", () => {
    const form = { sharedAdmin: { others: [], threshold: 2 } };
    expect(deploySteps(form)).toHaveLength(8);
    expect(["setting coins aside", "registering the shared administrator", "creating the Settings output", "minting the wallet", "depositing into the wallet"].map((m) => stepOf(m, true))).toEqual([0, 1, 2, 6, 7]);
  });
  it("ignores messages it does not know", () => expect(stepOf("something else")).toBeNull());
});

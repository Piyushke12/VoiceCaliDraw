import { describe, expect, it } from "vitest";
import { isTransient, retryTransient } from "../../server/intent";

describe("retryTransient", () => {
  it("retries Gemini's temporary 503 and then succeeds", async () => {
    let calls = 0;
    const out = await retryTransient(async () => {
      if (++calls < 3) throw new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}');
      return "ok";
    }, () => true, [1, 1]);
    expect(out).toBe("ok");
    expect(calls).toBe(3);
  });
  it("gives up after the retries and rethrows", async () => {
    let calls = 0;
    await expect(retryTransient(async () => { calls++; throw new Error("503 UNAVAILABLE"); }, () => true, [1, 1])).rejects.toThrow("503");
    expect(calls).toBe(3);
  });
  it("does not retry real errors or when told not to", async () => {
    let calls = 0;
    await expect(retryTransient(async () => { calls++; throw new Error("API key not valid"); }, () => true, [1])).rejects.toThrow();
    expect(calls).toBe(1);
    calls = 0;
    await expect(retryTransient(async () => { calls++; throw new Error("503"); }, () => false, [1])).rejects.toThrow();
    expect(calls).toBe(1);
    expect(isTransient(new Error("Model not found 404"))).toBe(false);
  });
});

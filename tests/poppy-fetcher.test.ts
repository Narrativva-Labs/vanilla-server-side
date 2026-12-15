import { expect, it } from "vitest";
import { defaultRegistry } from "visitor-verdict-server";
import { createPoppyVerifier, poppyFetcher } from "../src/server/agent-verification.js";

it("creates the production Poppy verifier without an injected fetcher", () => {
  const verifier = createPoppyVerifier(
    "https://tracker.example.com",
    "https://shop.example.com",
    {},
  );
  verifier.close();
});

it("allows only HTTPS requests to pinned Poppy hosts", async () => {
  const fetcher = poppyFetcher(defaultRegistry);
  await expect(fetcher("https://evil.example/agent.json", {})).rejects.toThrow(/not allowed/);
  await expect(fetcher("http://muse.ai/poppy/agent.json", {})).rejects.toThrow(/not allowed/);
  await expect(fetcher("https://127.0.0.1/poppy/agent.json", {})).rejects.toThrow(/not allowed/);
});

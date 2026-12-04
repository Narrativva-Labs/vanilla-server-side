import { expect, it } from "vitest";
import { defaultRegistry } from "visitor-verdict-server";

const ops = (name: string) => defaultRegistry.filter((x) => x.operator === name);

it("bundles APIs-Google as an IP-only Google fetcher (verifier 0.8.1+)", () => {
  const google = ops("google").find((x) => x.extraUaTokens?.includes("APIs-Google"));
  expect(google).toBeDefined();
  expect(google?.purposes?.uaTokens?.["APIs-Google"]).toBe("user_directed");
});

it("bundles Sofya-User with its own IP feed (verifier 0.8.2)", () => {
  const [sofya] = ops("sofya");
  expect(sofya?.ipLists?.map((l) => l.name)).toEqual(["sofyabot", "sofya-user"]);
  expect(sofya?.purposes?.ipLists?.["sofya-user"]).toBe("user_directed");
});

it("bundles both MiddleNetwork Web Bot Auth identities with their own purposes", () => {
  const purposes = ops("middlenetwork").map((x) => [x.signatureAgent, x.purposes?.signatureAgent]);
  expect(purposes).toEqual([
    ["https://user-bot.middle.network", "user_directed"],
    ["https://check-bot.middle.network", "crawler"],
  ]);
});

import { describe, expect, it } from "vitest";
import { createRedactor, redact } from "../src/core/redact.js";

// Every secret below is fake and shaped only to exercise a pattern.
describe("redact", () => {
  // Built at runtime so secret scanners do not mistake the test file for a leak.
  const j = (...parts: string[]) => parts.join("");
  it.each([
    ["anthropic key", `key ${j("sk-", "ant-", "api03-", "AbCdEfGhIjKlMnOpQrStUvWx")}`],
    ["openai key", `OPENAI ${j("sk-", "proj-", "abcdefghijklmnopqrstuvwxyz0123")}`],
    ["github token", j("gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789")],
    ["aws key", j("AK", "IA", "ABCDEFGHIJKLMNOP")],
    [
      "jwt",
      j("eyJ", "hbGciOiJIUzI1NiJ9", ".eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0", ".dGVzdHNpZ25hdHVyZQ"),
    ],
    [
      "private key",
      j("-----BEGIN RSA ", "PRIVATE KEY-----\nMIIEow\n-----END RSA ", "PRIVATE KEY-----"),
    ],
    ["stripe key", j("sk_", "live_", "abcdefghijklmnopqrstuv")],
  ])("removes %s", (_name, secret) => {
    const r = redact(`before ${secret} after`);
    expect(r.text).not.toContain(secret.trim());
    expect(r.text).toMatch(/\[REDACTED:/);
    expect(r.text.startsWith("before ")).toBe(true);
  });

  it("keeps the variable name of env-style secrets", () => {
    const r = redact("export NPM_TOKEN=npm_FAKEFAKEFAKEFAKE1234 && pnpm publish");
    expect(r.text).toBe("export NPM_TOKEN=[REDACTED:secret] && pnpm publish");
  });

  it("redacts password-like assignments in English and Chinese", () => {
    expect(redact('password: "hunter2hunter2"').text).toContain("[REDACTED:secret]");
    expect(redact("数据库密码是 Abc12345!").text).toContain("[REDACTED:secret]");
  });

  it("does not treat words like author as secrets", () => {
    expect(redact("author=someone-famous").text).toBe("author=someone-famous");
  });

  it("strips credentials from URLs but keeps the host", () => {
    const r = redact("postgres://analyst:S3cretPass@db.example.com:5432/dw");
    expect(r.text).toBe("postgres://[REDACTED:credentials]@db.example.com:5432/dw");
  });

  it("anonymises home directories", () => {
    expect(redact("/Users/alex/code/app and /home/sam/x").text).toBe("~/code/app and ~/x");
  });

  it("redacts emails and phone numbers by default, and can keep them", () => {
    const text = "mail a.b@example.org or call 13812345678";
    expect(redact(text).text).toBe("mail [REDACTED:email] or call [REDACTED:phone]");
    const lenient = createRedactor({ emails: false, phones: false });
    expect(lenient(text).text).toBe(text);
  });

  it("only redacts card-like numbers that pass the Luhn check", () => {
    expect(redact("card 4111 1111 1111 1111").text).toContain("[REDACTED:card]");
    expect(redact("order 4111 1111 1111 1112").text).toContain("4111 1111 1111 1112");
  });

  it("supports team-specific patterns without shipping them in the code", () => {
    const r = createRedactor({
      extraPatterns: [{ name: "customer", pattern: "CUST-\\d{6}" }],
    });
    expect(r("ticket for CUST-123456").text).toBe("ticket for [REDACTED:customer]");
  });

  it("reports what it found", () => {
    const r = redact("a@b.co and c@d.co");
    expect(r.findings).toEqual({ email: 2 });
  });
});

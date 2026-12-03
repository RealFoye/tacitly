/**
 * Redaction runs before anything leaves a transcript: before text is sent to a
 * model, before evidence is written to a card, and again (stricter) before a
 * card is promoted to a shared knowledge base.
 *
 * It is a safety net, not a guarantee. Teams should add their own patterns
 * (internal hostnames, project code names, customer identifiers) in the
 * knowledge base config instead of committing them to this repository.
 */

export interface CustomPattern {
  name: string;
  /** JavaScript regular expression source. */
  pattern: string;
  flags?: string;
  replacement?: string;
}

export interface RedactionOptions {
  emails?: boolean;
  phones?: boolean;
  ipAddresses?: boolean;
  homePaths?: boolean;
  extraPatterns?: CustomPattern[];
}

export interface RedactionResult {
  text: string;
  findings: Record<string, number>;
}

export type Redactor = (text: string) => RedactionResult;

type Replacer = string | ((match: string, ...groups: string[]) => string);

interface Rule {
  name: string;
  pattern: RegExp;
  replace: Replacer;
}

const tag = (name: string) => `[REDACTED:${name}]`;

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function plausibleCnId(id: string): boolean {
  const year = Number(id.slice(6, 10));
  const month = Number(id.slice(10, 12));
  const day = Number(id.slice(12, 14));
  return year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

const SECRET_NAMES =
  "password|passwd|pwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|cookie|session[_-]?id";

const BASE_RULES: Rule[] = [
  {
    name: "private_key",
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: tag("private_key"),
  },
  { name: "anthropic_key", pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, replace: tag("api_key") },
  {
    name: "openai_key",
    pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g,
    replace: tag("api_key"),
  },
  {
    name: "github_token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g,
    replace: tag("token"),
  },
  { name: "gitlab_token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g, replace: tag("token") },
  { name: "aws_access_key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: tag("aws_key") },
  { name: "google_api_key", pattern: /\bAIza[0-9A-Za-z_-]{35}/g, replace: tag("api_key") },
  { name: "slack_token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: tag("token") },
  {
    name: "stripe_key",
    pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
    replace: tag("api_key"),
  },
  {
    name: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    replace: tag("jwt"),
  },
  {
    name: "bearer_token",
    pattern: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/-]{16,}=*/g,
    replace: (_m, scheme) => `${scheme} ${tag("token")}`,
  },
  {
    name: "url_credentials",
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@/gi,
    replace: (_m, scheme) => `${scheme}${tag("credentials")}@`,
  },
  {
    name: "env_secret",
    pattern:
      /\b([A-Z][A-Z0-9_]*_(?:KEY|SECRET|TOKEN|PASSWORD|PASS|PWD))(\s*=\s*["']?)([^\s"']{6,})/g,
    replace: (_m, name, sep) => `${name}${sep}${tag("secret")}`,
  },
  {
    name: "secret_assignment",
    pattern: new RegExp(
      `\\b([A-Za-z0-9_.-]*(?:${SECRET_NAMES})[A-Za-z0-9_.-]*)(["']?\\s*[:=]\\s*["']?)([^\\s"',;{}]{6,})`,
      "gi",
    ),
    replace: (_m, name, sep) => `${name}${sep}${tag("secret")}`,
  },
  {
    name: "secret_assignment_zh",
    pattern: /(密码|口令|密钥|令牌|秘钥)(\s*(?:[:：=]|是|为)\s*)(\S{4,})/g,
    replace: (_m, name, sep) => `${name}${sep}${tag("secret")}`,
  },
  {
    name: "credit_card",
    pattern: /(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/g,
    replace: (m) => {
      const digits = m.replace(/[ -]/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits) ? tag("card") : m;
    },
  },
  {
    name: "cn_id_number",
    pattern: /(?<!\d)\d{17}[\dXx](?!\d)/g,
    replace: (m) => (plausibleCnId(m) ? tag("id_number") : m),
  },
];

const EMAIL_RULE: Rule = {
  name: "email",
  pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
  replace: tag("email"),
};

const PHONE_RULES: Rule[] = [
  {
    name: "phone",
    pattern: /(?<![\d+])(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g,
    replace: tag("phone"),
  },
  {
    name: "phone",
    pattern: /(?<![\w+])\+\d{1,3}[ -]\d{2,4}[ -]\d{3,4}[ -]?\d{3,4}(?!\d)/g,
    replace: tag("phone"),
  },
];

const IP_RULE: Rule = {
  name: "ip_address",
  pattern: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g,
  replace: tag("ip"),
};

const HOME_RULES: Rule[] = [
  { name: "home_path", pattern: /(?:\/Users|\/home)\/[^/\s"'`:]+/g, replace: "~" },
  { name: "home_path", pattern: /\b[A-Za-z]:\\Users\\[^\\\s"'`]+/g, replace: "~" },
];

function compileCustom(patterns: CustomPattern[]): Rule[] {
  return patterns.map((p) => {
    const flags = p.flags ?? "g";
    return {
      name: p.name,
      pattern: new RegExp(p.pattern, flags.includes("g") ? flags : `${flags}g`),
      replace: p.replacement ?? tag(p.name),
    };
  });
}

export function createRedactor(options: RedactionOptions = {}): Redactor {
  const rules: Rule[] = [
    // Custom rules run first so teams can catch identifiers before generic rules reshape them.
    ...compileCustom(options.extraPatterns ?? []),
    ...BASE_RULES,
  ];
  if (options.emails ?? true) rules.push(EMAIL_RULE);
  if (options.phones ?? true) rules.push(...PHONE_RULES);
  if (options.ipAddresses ?? false) rules.push(IP_RULE);
  if (options.homePaths ?? true) rules.push(...HOME_RULES);

  return (input: string): RedactionResult => {
    const findings: Record<string, number> = {};
    let text = input;
    for (const rule of rules) {
      rule.pattern.lastIndex = 0;
      text = text.replace(rule.pattern, (match: string, ...rest: unknown[]) => {
        const groups = rest.filter((g): g is string => typeof g === "string");
        const out =
          typeof rule.replace === "string" ? rule.replace : rule.replace(match, ...groups);
        if (out !== match) findings[rule.name] = (findings[rule.name] ?? 0) + 1;
        return out;
      });
    }
    return { text, findings };
  };
}

/** Convenience for one-off calls with default options. */
export const redact: Redactor = createRedactor();

export function mergeFindings(
  into: Record<string, number>,
  from: Record<string, number>,
): Record<string, number> {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
  return into;
}

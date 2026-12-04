import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { isAllowInsecureLocalhost, isSecureCookie } from "./insecure-localhost";

describe("insecure-localhost helper", () => {
  const originalEnv = { ...process.env };

  const setNodeEnv = (val: string | undefined) => {
    (process.env as Record<string, string | undefined>).NODE_ENV = val;
  };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("isAllowInsecureLocalhost()", () => {
    it("returns false when ALLOW_INSECURE_LOCALHOST is unset", () => {
      delete process.env.ALLOW_INSECURE_LOCALHOST;
      expect(isAllowInsecureLocalhost()).toBe(false);
    });

    it("returns false when ALLOW_INSECURE_LOCALHOST is 'false'", () => {
      process.env.ALLOW_INSECURE_LOCALHOST = "false";
      expect(isAllowInsecureLocalhost()).toBe(false);
    });

    it("returns false for arbitrary non-'true' values", () => {
      process.env.ALLOW_INSECURE_LOCALHOST = "1";
      expect(isAllowInsecureLocalhost()).toBe(false);
      process.env.ALLOW_INSECURE_LOCALHOST = "TRUE";
      expect(isAllowInsecureLocalhost()).toBe(false);
      process.env.ALLOW_INSECURE_LOCALHOST = "yes";
      expect(isAllowInsecureLocalhost()).toBe(false);
    });

    it("returns true strictly when ALLOW_INSECURE_LOCALHOST is 'true'", () => {
      process.env.ALLOW_INSECURE_LOCALHOST = "true";
      expect(isAllowInsecureLocalhost()).toBe(true);
    });
  });

  describe("isSecureCookie()", () => {
    it("returns true in production when flag is unset (default production behavior)", () => {
      setNodeEnv("production");
      delete process.env.ALLOW_INSECURE_LOCALHOST;
      expect(isSecureCookie()).toBe(true);
    });

    it("returns true in production when flag is 'false'", () => {
      setNodeEnv("production");
      process.env.ALLOW_INSECURE_LOCALHOST = "false";
      expect(isSecureCookie()).toBe(true);
    });

    it("returns false in production when ALLOW_INSECURE_LOCALHOST is 'true' (Docker HTTP mode)", () => {
      setNodeEnv("production");
      process.env.ALLOW_INSECURE_LOCALHOST = "true";
      expect(isSecureCookie()).toBe(false);
    });

    it("returns false in development regardless of flag", () => {
      setNodeEnv("development");
      delete process.env.ALLOW_INSECURE_LOCALHOST;
      expect(isSecureCookie()).toBe(false);

      process.env.ALLOW_INSECURE_LOCALHOST = "true";
      expect(isSecureCookie()).toBe(false);
    });

    it("returns false in test environment regardless of flag", () => {
      setNodeEnv("test");
      delete process.env.ALLOW_INSECURE_LOCALHOST;
      expect(isSecureCookie()).toBe(false);

      process.env.ALLOW_INSECURE_LOCALHOST = "true";
      expect(isSecureCookie()).toBe(false);
    });
  });
});

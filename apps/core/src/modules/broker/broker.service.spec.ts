// See identity.service.spec.ts's top-of-file comment for why this
// module path is mocked rather than imported for real.
jest.mock("../../common/prisma.service", () => ({ PrismaService: class {} }));
jest.mock("../../common/audit-log.service", () => ({ AuditLogService: class {} }));

import { BadRequestException } from "@nestjs/common";
import { BrokerService } from "./broker.service";
import { CompleteBrokerConnectionDto } from "./dto/broker.dto";

/**
 * buildAuthPayload is private and pure — it only reads its own two
 * arguments, never `this`. Every other constructor dependency
 * (PrismaService, EncryptionService, etc.) is irrelevant to this
 * specific method, so this suite stubs all of them with empty objects
 * rather than mocking each one's real shape — the `(service as
 * any).buildAuthPayload(...)` cast is deliberate: testing this
 * validation logic directly is more useful than exercising the full
 * completeConnection flow (which would need createBrokerAdapter, real
 * encryption, and a transaction mocked too) just to reach the same
 * branches.
 */
function makeService(): any {
  return new (BrokerService as any)({}, {}, {}, {}, {}, {});
}

function callBuildAuthPayload(broker: string, dto: Partial<CompleteBrokerConnectionDto>) {
  return makeService().buildAuthPayload(broker, dto);
}

describe("BrokerService.buildAuthPayload", () => {
  describe("ZERODHA / UPSTOX — oauth_code", () => {
    it.each(["ZERODHA", "UPSTOX"])("builds an oauth_code payload from requestToken for %s", (broker) => {
      const payload = callBuildAuthPayload(broker, { requestToken: "req-token-123" });
      expect(payload).toEqual({ kind: "oauth_code", code: "req-token-123" });
    });

    it.each(["ZERODHA", "UPSTOX"])("rejects %s with no requestToken", (broker) => {
      expect(() => callBuildAuthPayload(broker, {})).toThrow(BadRequestException);
      expect(() => callBuildAuthPayload(broker, {})).toThrow(/requestToken is required/);
    });

    it("does not accidentally accept clientCode/password/totp for an OAuth broker", () => {
      // Someone sending the wrong fields for the broker they picked
      // should get the SAME "requestToken is required" error, not a
      // payload silently built from the wrong fields.
      expect(() =>
        callBuildAuthPayload("ZERODHA", { clientCode: "X", password: "Y", totp: "123456" }),
      ).toThrow(/requestToken is required/);
    });
  });

  describe("ANGEL_ONE / FIVEPAISA — totp_login", () => {
    it.each(["ANGEL_ONE", "FIVEPAISA"])(
      "builds a totp_login payload from clientCode/password/totp for %s",
      (broker) => {
        const payload = callBuildAuthPayload(broker, {
          clientCode: "AB1234",
          password: "hunter2",
          totp: "123456",
        });
        expect(payload).toEqual({
          kind: "totp_login",
          clientCode: "AB1234",
          password: "hunter2",
          totp: "123456",
        });
      },
    );

    it.each(["ANGEL_ONE", "FIVEPAISA"])("rejects %s missing clientCode", (broker) => {
      expect(() => callBuildAuthPayload(broker, { password: "p", totp: "123456" })).toThrow(
        /clientCode, password, and totp are all required/,
      );
    });

    it.each(["ANGEL_ONE", "FIVEPAISA"])("rejects %s missing password", (broker) => {
      expect(() => callBuildAuthPayload(broker, { clientCode: "AB1234", totp: "123456" })).toThrow(
        BadRequestException,
      );
    });

    it.each(["ANGEL_ONE", "FIVEPAISA"])("rejects %s missing totp", (broker) => {
      expect(() => callBuildAuthPayload(broker, { clientCode: "AB1234", password: "p" })).toThrow(
        BadRequestException,
      );
    });
  });

  describe("IIFL — secret_key", () => {
    it("builds a secret_key payload from secretKey", () => {
      const payload = callBuildAuthPayload("IIFL", { secretKey: "sk-abc" });
      expect(payload).toEqual({ kind: "secret_key", secretKey: "sk-abc" });
    });

    it("rejects IIFL with no secretKey", () => {
      expect(() => callBuildAuthPayload("IIFL", {})).toThrow(/secretKey is required/);
    });
  });
});

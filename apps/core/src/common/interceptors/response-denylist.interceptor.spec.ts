import { Controller, Get, INestApplication } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ResponseDenylistInterceptor } from "./response-denylist.interceptor";

/**
 * A deliberately-buggy stand-in controller: exactly the mistake the
 * interceptor exists to catch — a service accidentally returning raw
 * broker-connection fields (encrypted token bytes, wrapped data key)
 * straight from the DB with no field selection. If this test ever fails,
 * it means the interceptor stopped doing its job, not that the fake
 * controller needs "fixing" — the whole point is that it's realistically
 * careless.
 */
@Controller("test-broker-connections")
class FakeBrokerConnectionsController {
  @Get()
  list() {
    return {
      data: [
        {
          id: "conn-1",
          broker: "ZERODHA",
          status: "ACTIVE",
          externalUserId: "AB1234",
          encryptedAccessToken: Buffer.from("ciphertext-bytes-here").toString("base64"),
          accessTokenIv: "some-iv-value",
          accessTokenAuthTag: "some-auth-tag",
          wrappedDataKey: "some-wrapped-key",
          kmsKeyId: "arn:aws:kms:ap-south-1:123456789012:key/abc-123",
        },
      ],
      pageInfo: { hasMore: false, nextCursor: null },
    };
  }

  @Get("single")
  single() {
    return { id: "conn-1", encryptedAccessToken: "raw-secret-token-value" };
  }
}

describe("ResponseDenylistInterceptor (HTTP-level)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakeBrokerConnectionsController],
      providers: [{ provide: APP_INTERCEPTOR, useClass: ResponseDenylistInterceptor }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("never includes a token/key/secret field in the actual HTTP response body", async () => {
    const response = await request(app.getHttpServer()).get("/test-broker-connections").expect(200);

    const rawBody = JSON.stringify(response.body);

    // Assert on the ACTUAL bytes that went over HTTP, not just the object
    // shape — this is the literal requirement (architecture doc §22):
    // "write a test asserting no token field ever appears in an HTTP
    // response body."
    expect(rawBody).not.toContain("ciphertext-bytes-here");
    expect(rawBody).not.toContain("some-iv-value");
    expect(rawBody).not.toContain("some-auth-tag");
    expect(rawBody).not.toContain("some-wrapped-key");
    expect(rawBody).not.toContain("arn:aws:kms");

    expect(response.body.data[0].encryptedAccessToken).toBe("[REDACTED]");
    expect(response.body.data[0].accessTokenIv).toBe("[REDACTED]");
    expect(response.body.data[0].wrappedDataKey).toBe("[REDACTED]");

    // Non-sensitive fields must still be usable — this isn't blanket-
    // stripping the whole response, only the specific denylisted fields.
    expect(response.body.data[0].id).toBe("conn-1");
    expect(response.body.data[0].externalUserId).toBe("AB1234");
  });

  it("redacts a token field on a non-list (single-object) response too", async () => {
    const response = await request(app.getHttpServer()).get("/test-broker-connections/single").expect(200);

    expect(JSON.stringify(response.body)).not.toContain("raw-secret-token-value");
    expect(response.body.encryptedAccessToken).toBe("[REDACTED]");
  });
});

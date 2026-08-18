import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { Request, Response } from "express";
import { Observable, from, of } from "rxjs";
import { switchMap, tap } from "rxjs/operators";
import { IDEMPOTENCY_KEY_HEADER } from "@stock-journal/shared";
import { RedisService } from "../redis.service";

interface AuthedRequest extends Request {
  user?: { userId: string };
}

const LOCK_TTL_SECONDS = 60; // guards against concurrent duplicate submits
const RESULT_TTL_SECONDS = 60 * 60 * 24; // replay window for the client

/**
 * Apply with @UseInterceptors(IdempotencyInterceptor) on mutating endpoints
 * that create money-relevant records (trade creation, CSV import commit).
 * Requires the Idempotency-Key header — architecture doc, API conventions.
 *
 * Without the header, the request proceeds unprotected: not every mutating
 * endpoint (e.g. updating a journal note's tags) carries enough risk from a
 * double-submit to justify pushing the header requirement onto every client
 * call site.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly redis: RedisService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const response = context.switchToHttp().getResponse<Response>();
    const idempotencyKey = request.header(IDEMPOTENCY_KEY_HEADER);

    if (!idempotencyKey) {
      return next.handle();
    }

    const userId = request.user?.userId ?? "anonymous";
    const redisKey = `idem:${userId}:${request.method}:${request.originalUrl}:${idempotencyKey}`;

    return from(
      this.redis.client.set(redisKey, "IN_PROGRESS", "EX", LOCK_TTL_SECONDS, "NX"),
    ).pipe(
      switchMap((setResult) => {
        if (setResult === "OK") {
          // We hold the lock — run the handler, then cache the outcome.
          return next.handle().pipe(
            tap({
              next: (body) => {
                void this.redis.client.set(
                  redisKey,
                  JSON.stringify({ status: response.statusCode, body }),
                  "EX",
                  RESULT_TTL_SECONDS,
                );
              },
              error: () => {
                // Don't cache failures — let the client retry the same key.
                void this.redis.client.del(redisKey);
              },
            }),
          );
        }

        // Key already exists: either still in flight, or a completed
        // result we can replay.
        return from(this.redis.client.get(redisKey)).pipe(
          switchMap((cached) => {
            if (!cached || cached === "IN_PROGRESS") {
              throw new ConflictException(
                "A request with this Idempotency-Key is already being processed.",
              );
            }
            const { status, body } = JSON.parse(cached) as {
              status: number;
              body: unknown;
            };
            response.status(status);
            return of(body);
          }),
        );
      }),
    );
  }
}

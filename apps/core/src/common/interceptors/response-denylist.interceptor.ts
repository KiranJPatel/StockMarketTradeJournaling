import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";
import { map } from "rxjs/operators";
import { redactSensitiveFields } from "../security/redact";

/**
 * Applied globally (see app.module.ts APP_INTERCEPTOR). Defense-in-depth
 * against a token/secret field ever reaching an HTTP response body — see
 * redact.ts for what's covered and why. Registered global order matters:
 * this runs on EVERY response, including error responses that pass
 * through Nest's normal success pipeline (thrown exceptions bypass
 * interceptors entirely and go through ProblemDetailsFilter instead,
 * which has its own responsibility not to leak internals — see that
 * filter's handling of Prisma error messages).
 */
@Injectable()
export class ResponseDenylistInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map((body) => redactSensitiveFields(body)));
  }
}

import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Request, Response } from "express";
import { ProblemDetails } from "@stock-journal/shared";
import { Prisma } from "../../../generated/prisma-client";

/**
 * Every error response from this API is application/problem+json
 * (architecture doc, API conventions). This is the single place that
 * shape gets constructed — controllers and services just throw normal
 * Nest HttpExceptions (or let Prisma errors bubble) and this filter maps
 * them consistently.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const problem = this.toProblemDetails(exception, request.url);

    if (problem.status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} -> ${problem.status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response
      .status(problem.status)
      .header("Content-Type", "application/problem+json")
      .json(problem);
  }

  private toProblemDetails(exception: unknown, instance: string): ProblemDetails {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();

      // class-validator's ValidationPipe throws a 400 whose response body
      // is { message: string[], error: string, statusCode: number } —
      // reshape that into problem+json's `errors` field.
      if (typeof body === "object" && body !== null && "message" in body) {
        const message = (body as { message: string | string[] }).message;
        if (Array.isArray(message)) {
          return {
            type: "validation-error",
            title: "One or more fields failed validation",
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            instance,
            errors: groupValidationMessages(message),
          };
        }
        return {
          type: slugFromStatus(status),
          title: message,
          status,
          instance,
        };
      }

      return {
        type: slugFromStatus(status),
        title: exception.message,
        status,
        instance,
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.fromPrismaError(exception, instance);
    }

    return {
      type: "internal-server-error",
      title: "Something went wrong. Please try again.",
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      instance,
    };
  }

  private fromPrismaError(
    exception: Prisma.PrismaClientKnownRequestError,
    instance: string,
  ): ProblemDetails {
    switch (exception.code) {
      case "P2002": // unique constraint
        return {
          type: "conflict",
          title: "A record with that value already exists.",
          status: HttpStatus.CONFLICT,
          instance,
        };
      case "P2025": // record not found
        return {
          type: "not-found",
          title: "The requested resource was not found.",
          status: HttpStatus.NOT_FOUND,
          instance,
        };
      default:
        this.logger.error(`Unhandled Prisma error code ${exception.code}`);
        return {
          type: "internal-server-error",
          title: "Something went wrong. Please try again.",
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          instance,
        };
    }
  }
}

function slugFromStatus(status: number): string {
  return (
    {
      400: "bad-request",
      401: "unauthorized",
      403: "forbidden",
      404: "not-found",
      409: "conflict",
      422: "validation-error",
      429: "rate-limited",
    }[status] ?? "error"
  );
}

/** class-validator messages look like "quantity must be a positive number".
 * Best-effort group by leading field name so the client can highlight the
 * right form field without us hand-writing a validator per DTO field. */
function groupValidationMessages(messages: string[]): Record<string, string[]> {
  const grouped: Record<string, string[]> = {};
  for (const message of messages) {
    const [field] = message.split(" ");
    grouped[field] = grouped[field] ? [...grouped[field], message] : [message];
  }
  return grouped;
}

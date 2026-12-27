import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const statusCode = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = exception instanceof HttpException ? exception.getResponse() : null;
    const detail = typeof body === 'string' ? body : (body as any)?.message;
    const message = Array.isArray(detail) ? detail.join('; ') : detail || 'An unexpected error occurred. Please try again.';
    if (statusCode >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    response.status(statusCode).json({ statusCode, message });
  }
}

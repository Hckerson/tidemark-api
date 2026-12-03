import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CSV_CONTENT_TYPE, CSV_MAX_BYTES } from '@common/enums/connections';
import { ConfigService } from '@nestjs/config';
import { API_PREFIX } from './openapi';
import {
    AUTHORIZATION_HEADER,
    CONTENT_TYPE_HEADER,
    REQUEST_ID_HEADER,
} from '@common/enums/observability';
import { requestIdMiddleware } from '@common/observability/request-id';
import { createMetricsMiddleware } from '@common/observability/metrics.middleware';
import { MetricsService } from '@common/observability/metrics.service';
import { HttpExceptionFilter } from '@common/filters/http-exception.filter';
import { ResponseInterceptor } from '@common/interceptors/response.interceptor';
import { validationPipe } from '@common/pipes/validation.pipe';

export const configureApp = (app: INestApplication): void => {
    const config = app.get(ConfigService);
    const metrics = app.get(MetricsService);

    app.use(requestIdMiddleware);
    app.use(createMetricsMiddleware(metrics));
    app.setGlobalPrefix(API_PREFIX);
    (app as NestExpressApplication).useBodyParser('text', {
        type: CSV_CONTENT_TYPE,
        limit: CSV_MAX_BYTES,
    });

    app.enableCors({
        origin: config.getOrThrow<string>('FRONTEND_URL'),
        credentials: true,
        methods: ['GET', 'POST', 'PATCH', 'DELETE'],
        allowedHeaders: [
            AUTHORIZATION_HEADER,
            CONTENT_TYPE_HEADER,
            REQUEST_ID_HEADER,
        ],
        exposedHeaders: [REQUEST_ID_HEADER],
    });

    app.useGlobalPipes(validationPipe);

    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new ResponseInterceptor());
};

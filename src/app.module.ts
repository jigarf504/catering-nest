import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ApiFeedbackInterceptor } from './common/api-feedback.interceptor';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { CategoryModule } from './category/category.module';
import { SubCategoryModule } from './sub-category/sub-category.module';
import { OrderModule } from './order/order.module';
import { AccessTokenGuard } from './auth/guards/access-token.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { CustomersModule } from './customers/customers.module';
import { MenusModule } from './menus/menus.module';
import { TermsAndConditionsModule } from './terms-and-conditions/terms-and-conditions.module';
import { PdfModule } from './pdf/pdf.module';

@Module({
  imports: [
    // Load .env globally
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    UsersModule,
    AuthModule,
    CategoryModule,
    SubCategoryModule,
    OrderModule,
    CustomersModule,
    MenusModule,
    TermsAndConditionsModule,
    PdfModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: ApiFeedbackInterceptor },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    // Global JWT guard — all routes require auth by default
    // Use @Public() decorator to exempt specific routes
    {
      provide: APP_GUARD,
      useClass: AccessTokenGuard,
    },
    // Global roles guard — checks @Roles() decorator
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
})
export class AppModule { }

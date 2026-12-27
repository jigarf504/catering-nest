import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { map, Observable } from 'rxjs';

const resources: Record<string, string> = {
  OrderController: 'Order', MenusController: 'Menu', CustomersController: 'Customer',
  CategoryController: 'Category', SubCategoryController: 'Subcategory', UsersController: 'User',
  TermsAndConditionsController: 'Terms and conditions',
};

@Injectable()
export class ApiFeedbackInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const controller = context.getClass().name;
    const action = context.getHandler().name;
    const request = context.switchToHttp().getRequest();
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) return next.handle();

    return next.handle().pipe(map((result: any) => {
      const resource = controller === 'OrderController' && result?.order_type === 'quotation'
        ? 'Quotation' : resources[controller];
      let message: string | undefined;
      if (controller === 'AuthController') {
        message = ({ login: 'Signed in successfully', register: 'Account created successfully', logout: 'Signed out successfully' } as Record<string, string>)[action];
      } else if (resource) {
        const messages: Record<string, string> = {
          create: `${resource} created successfully`,
          update: `${resource} updated successfully`,
          remove: `${resource} deleted successfully`,
          bulkImport: `${resource} import completed successfully`,
          setStatus: `${resource} status updated successfully`,
          toggleStatus: `${resource} status updated successfully`,
          confirmQuotation: 'Quotation confirmed and converted to an order',
          rejectQuotation: 'Quotation rejected successfully',
          addPayment: 'Payment recorded successfully',
        };
        message = messages[action];
        if (action === 'remove' && typeof result?.message === 'string') message = result.message;
        if (action === 'toggleStatus' && typeof request.body?.is_active === 'boolean') {
          message = `${resource} ${request.body.is_active ? 'activated' : 'deactivated'} successfully`;
        }
        if (action === 'setStatus' && typeof request.body?.status === 'string') {
          message = `${resource} status changed to ${request.body.status.toLowerCase().replace(/_/g, ' ')} successfully`;
        }
      }
      if (!message || !result || typeof result !== 'object' || Array.isArray(result)) return result;
      return { ...result, message };
    }));
  }
}

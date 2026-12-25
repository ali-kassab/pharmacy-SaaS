import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { CreditNoteView, PurchaseCreditNotesService } from './purchase-credit-notes.service';

/** Credit notes: the record that corrects a supplier invoice. */
@Controller('purchase-credit-notes')
@UseGuards(TenantContextGuard)
export class PurchaseCreditNotesController {
  constructor(private readonly creditNotes: PurchaseCreditNotesService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get()
  async list(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: CreditNoteView[] }> {
    return { data: await this.creditNotes.list(this.context(request).tenantId, query) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: CreditNoteView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    return { data: await this.creditNotes.get(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: CreditNoteView }> {
    const context = this.context(request);
    return { data: await this.creditNotes.create(context.tenantId, context.userId, body) };
  }
}

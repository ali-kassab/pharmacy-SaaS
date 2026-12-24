import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { BestPriceView, PriceQuoteView, PriceQuotesService } from './price-quotes.service';

/** What suppliers want for what this pharmacy buys. */
@Controller('price-quotes')
@UseGuards(TenantContextGuard)
export class PriceQuotesController {
  constructor(private readonly priceQuotes: PriceQuotesService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  private assertId(id: string): void {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
  }

  /** Cheapest first: with a productId this is the comparison section 8 asks for. */
  @Get()
  async list(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: PriceQuoteView[] }> {
    return { data: await this.priceQuotes.list(this.context(request).tenantId, query) };
  }

  /** The best current price for each product, which is the buying list. */
  @Get('best')
  async best(@Req() request: RequestWithTenantContext): Promise<{ data: BestPriceView[] }> {
    return { data: await this.priceQuotes.best(this.context(request).tenantId) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: PriceQuoteView }> {
    const context = this.context(request);
    return { data: await this.priceQuotes.create(context.tenantId, context.userId, body) };
  }

  @Patch(':id')
  async update(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: PriceQuoteView }> {
    this.assertId(id);
    const context = this.context(request);
    return { data: await this.priceQuotes.update(context.tenantId, context.userId, id, body) };
  }

  /** A quote commits nothing, so a wrong one is removed rather than reversed. */
  @Delete(':id')
  async remove(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: { id: string } }> {
    this.assertId(id);
    const context = this.context(request);
    return { data: await this.priceQuotes.remove(context.tenantId, context.userId, id) };
  }
}

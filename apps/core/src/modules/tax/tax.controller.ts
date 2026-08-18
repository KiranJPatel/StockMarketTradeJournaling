import { Body, Controller, Get, Header, Param, Post, Res, UseGuards, UseInterceptors } from "@nestjs/common";
import { Response } from "express";
import { AuthenticatedUser, CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor";
import { CreateContractNoteEntryDto, CreateTaxRulesetDto, GenerateTaxReportDto } from "./dto/tax.dto";
import { TaxService } from "./tax.service";

@Controller("tax")
@UseGuards(JwtAuthGuard)
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  @Post("reports")
  @UseInterceptors(IdempotencyInterceptor)
  generateReport(@CurrentUser() user: AuthenticatedUser, @Body() dto: GenerateTaxReportDto) {
    return this.tax.generateReport(user.userId, dto.assessmentYear);
  }

  @Get("reports")
  listReports(@CurrentUser() user: AuthenticatedUser) {
    return this.tax.listReports(user.userId);
  }

  @Get("reports/:id")
  getReport(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.tax.getReport(user.userId, id);
  }

  @Get("reports/:id/export.csv")
  @Header("Content-Type", "text/csv")
  async exportCsv(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res() res: Response,
  ): Promise<void> {
    const csv = await this.tax.exportCsv(user.userId, id);
    res.setHeader("Content-Disposition", `attachment; filename="tax-report-${id}.csv"`);
    res.send(csv);
  }

  @Get("reports/:id/export.pdf")
  @Header("Content-Type", "application/pdf")
  async exportPdf(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Res() res: Response,
  ): Promise<void> {
    const pdf = await this.tax.exportPdf(user.userId, id);
    res.setHeader("Content-Disposition", `attachment; filename="tax-report-${id}.pdf"`);
    res.send(pdf);
  }

  @Post("contract-notes")
  @UseInterceptors(IdempotencyInterceptor)
  addContractNoteEntry(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateContractNoteEntryDto) {
    return this.tax.addContractNoteEntry(user.userId, dto);
  }

  @Get("contract-notes")
  listContractNoteEntries(@CurrentUser() user: AuthenticatedUser) {
    return this.tax.listContractNoteEntries(user.userId);
  }

  @Post("contract-notes/reconcile")
  reconcile(@CurrentUser() user: AuthenticatedUser) {
    return this.tax.reconcile(user.userId);
  }

  /** Read-only visibility into a user's own carryforward ledger — see
   * TaxService.listLossCarryforwards' doc comment. */
  @Get("loss-carryforwards")
  listLossCarryforwards(@CurrentUser() user: AuthenticatedUser) {
    return this.tax.listLossCarryforwards(user.userId);
  }

  @Get("rulesets")
  listRulesets() {
    return this.tax.listRulesets();
  }

  /** Admin-only. See TaxService.createRuleset's doc comment — closes the
   * "generateReport 404s forever until someone hand-inserts a
   * TaxRuleset row" gap. */
  @Post("rulesets")
  @UseGuards(RolesGuard)
  @Roles("ADMIN")
  @UseInterceptors(IdempotencyInterceptor)
  createRuleset(@Body() dto: CreateTaxRulesetDto) {
    return this.tax.createRuleset(dto);
  }
}

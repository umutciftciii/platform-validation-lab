/**
 * ML-ADMIN-C (DP-438): routes of the AI translation bridge under /api/v1/admin/ai-translation
 * (@dream/contracts ai-translation.ts). Behind the AI switch like the AI Centre (404 while off).
 */
import { Body, Controller, HttpCode, Inject, Post, UseGuards } from "@nestjs/common";
import type {
  AiTranslationApply,
  AiTranslationBatchStarted,
  AiTranslationPlan,
} from "@dream/contracts";
import { AiGateGuard } from "../ai/ai-gate.guard.js";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { AiTranslationService } from "./ai-translation.service.js";

@Controller("api/v1/admin/ai-translation")
@UseGuards(AiGateGuard)
export class AiTranslationController {
  constructor(@Inject(AiTranslationService) private readonly translation: AiTranslationService) {}

  /** What a translation of the missing texts would send (export + dry run; nothing written). */
  @Post("plan")
  @HttpCode(200)
  plan(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiTranslationPlan> {
    return this.translation.plan(ctx, body);
  }

  /** Starts the TRANSLATION operation of one batch (202 like POST /ai/operations). */
  @Post("batches")
  @HttpCode(202)
  batch(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiTranslationBatchStarted> {
    return this.translation.batch(ctx, body);
  }

  /** Imports a finished batch's checked texts as AI drafts (or says it is still pending). */
  @Post("apply")
  @HttpCode(200)
  apply(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<AiTranslationApply> {
    return this.translation.apply(ctx, body);
  }
}
